import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotebookController, NotebookContextChangedError } from '../src/notebook-controller.js';
import { once } from 'node:events';
import { createApp } from '../server/index.mjs';
import { SAMPLE_ARTICLE } from '../shared/sample.mjs';

test('controller drain honors real backend optimistic versions and persists edits', async t => {
  const app = createApp({ dbPath: ':memory:', env: {}, serveStatic: false });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    app.locals.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = async (path, options = {}) => {
    const response = await fetch(base + path, {
      ...options,
      ...(options.body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options.body) } : {}),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    return data;
  };
  const article = await request('/api/articles', { method: 'POST', body: SAMPLE_ARTICLE });
  const first = article.passages[0].questions[0].id, second = article.passages[0].questions[1].id;
  const versions = [], gate = deferred();
  const controller = createNotebookController({ request: async (path, options = {}) => {
    if (options.method === 'PUT') {
      versions.push(options.body.version);
      if (versions.length === 1) await gate.promise;
    }
    return request(path, options);
  } });
  await controller.setContext(article.id, 'student'); edit(controller, first);
  const save = controller.flush(); await tick(); edit(controller, second);
  assert.equal(controller.flush(), save); gate.resolve(); await save;
  assert.deepEqual(versions, [0, 1]);
  const persisted = await request(`/api/articles/${article.id}/notebook?actor=student`);
  assert.deepEqual(persisted.flags, [first, second]); assert.equal(persisted.version, 2);
  assert.equal(controller.getState().notebook.version, 2);
});

const blank = (version = 0) => ({ annotations: [], answers: {}, excluded: {}, flags: [], submitted: [], version });
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
function harness() {
  const calls = [];
  const controller = createNotebookController({ request: (path, options = {}) => {
    const d = deferred(); calls.push({ path, ...options, ...d }); return d.promise;
  } });
  return { controller, calls };
}
async function loaded(h, id = 'article', actor = 'teacher', version = 0) {
  const task = h.controller.setContext(id, actor); await tick(); h.calls.at(-1).resolve(blank(version)); await task;
}
const edit = (c, value) => c.update(n => ({ ...n, flags: [...n.flags, value] }));

test('duplicate flush shares one drain promise and serially saves all edits during PUTs', async () => {
  const h = harness(), c = h.controller; await loaded(h);
  edit(c, 'first'); const task = c.flush(); assert.equal(c.flush(), task);
  await tick(); edit(c, 'second'); assert.equal(c.flush(), task);
  assert.equal(h.calls.length, 2); assert.deepEqual(h.calls[1].body.flags, ['first']);
  h.calls[1].resolve(blank(1)); await tick();
  assert.equal(h.calls.length, 3); assert.equal(h.calls[2].body.version, 1);
  edit(c, 'third'); h.calls[2].resolve(blank(2)); await tick();
  assert.equal(h.calls[3].body.version, 2); assert.deepEqual(h.calls[3].body.flags, ['first', 'second', 'third']);
  h.calls[3].resolve(blank(3)); await task;
  assert.equal(c.isDirty(), false); assert.equal(c.getState().status, 'saved'); assert.equal(c.getState().notebook.version, 3);
});

test('save errors retain edits/version and stay visible through more edits; explicit retry recovers', async () => {
  const h = harness(), c = h.controller; await loaded(h, 'a', 'teacher', 7);
  edit(c, 'first'); const task = c.flush(); const rejected = assert.rejects(task, /conflict/);
  await tick(); h.calls[1].reject(new Error('conflict')); await rejected;
  edit(c, 'second'); assert.equal(c.getState().status, 'error'); assert.equal(c.getState().error, 'conflict');
  assert.equal(c.getState().notebook.version, 7); assert.equal(c.isDirty(), true);
  const retry = c.flush(); await tick(); assert.equal(h.calls[2].body.version, 7);
  assert.deepEqual(h.calls[2].body.flags, ['first', 'second']); h.calls[2].resolve(blank(8)); await retry;
  assert.equal(c.getState().error, ''); assert.equal(c.isDirty(), false);
});

test('reload aborts on edits during GET and never marks discarded local edits saved', async () => {
  const h = harness(), c = h.controller; await loaded(h);
  const task = c.reload(); const rejected = assert.rejects(task, /新修改/); await tick();
  edit(c, 'keep'); h.calls[1].resolve(blank(4)); await rejected;
  assert.deepEqual(c.getState().notebook.flags, ['keep']); assert.equal(c.isDirty(), true);
  assert.equal(c.getState().status, 'error'); assert.equal(c.getState().notebook.version, 0);
});

test('reload waits for PUT completion and can recover from a rejected save', async () => {
  const h = harness(), c = h.controller; await loaded(h); edit(c, 'local');
  const save = c.flush(); const failed = assert.rejects(save, /conflict/); await tick();
  const load = c.reload({ discard: true }); assert.equal(c.reload({ discard: true }), load);
  await tick(); assert.equal(h.calls.length, 2);
  h.calls[1].reject(new Error('conflict')); await failed; await tick(); assert.equal(h.calls[2].method, undefined);
  h.calls[2].resolve(blank(9)); await load; assert.equal(c.getState().notebook.version, 9); assert.equal(c.isDirty(), false);
});

test('reload aborts if new edit arrives while it waits for save', async () => {
  const h = harness(), c = h.controller; await loaded(h); edit(c, 'first');
  const save = c.flush(); const saveRejected = assert.rejects(save, /接管/); await tick();
  const load = c.reload({ discard: true }); const loadRejected = assert.rejects(load, /新修改/);
  edit(c, 'second'); h.calls[1].resolve(blank(1)); await saveRejected; await loadRejected;
  assert.equal(h.calls.length, 2); assert.deepEqual(c.getState().notebook.flags, ['first', 'second']); assert.equal(c.isDirty(), true);
});

test('flush started during reload waits for reload without deadlock or duplicate PUT', async () => {
  const h = harness(), c = h.controller; await loaded(h); const load = c.reload();
  const save = c.flush(); assert.equal(c.flush(), save); await tick(); h.calls[1].resolve(blank(2));
  await Promise.all([load, save]); assert.equal(h.calls.length, 2); assert.equal(c.getState().status, 'saved');
});

test('flush and reload in the same turn do not mutually wait or falsely allow navigation', async () => {
  const h = harness(), c = h.controller; await loaded(h); edit(c, 'first');
  const save = c.flush(); const failed = assert.rejects(save, /接管/); const load = c.reload({ discard: true });
  await failed; await tick(); assert.equal(h.calls.length, 2); assert.equal(h.calls[1].method, undefined);
  h.calls[1].resolve(blank(0)); await load; assert.equal(c.isDirty(), false);
});

test('context token isolates old successful PUT even after returning to the same article', async () => {
  const h = harness(), c = h.controller; await loaded(h); edit(c, 'old');
  const save = c.flush(); const failed = assert.rejects(save, NotebookContextChangedError); await tick();
  await loaded(h, 'other'); await loaded(h, 'article', 'teacher', 8);
  edit(c, 'new'); const next = c.flush(); await tick();
  h.calls[1].resolve(blank(1)); await failed; assert.equal(c.flush(), next);
  assert.deepEqual(c.getState().notebook.flags, ['new']); h.calls.at(-1).resolve(blank(9)); await next;
  assert.equal(c.getState().notebook.version, 9);
});

test('old load rejection cannot publish errors to a new identity', async () => {
  const h = harness(), c = h.controller;
  const old = c.setContext('a', 'teacher'); const failed = assert.rejects(old, NotebookContextChangedError); await tick();
  await loaded(h, 'a', 'student', 3); h.calls[0].reject(new Error('old failure')); await failed;
  assert.equal(c.getState().status, 'saved'); assert.equal(c.getState().error, ''); assert.equal(c.getState().notebook.version, 3);
});

test('old reload response cannot overwrite a new context and deactivation cancels publication', async () => {
  const h = harness(), c = h.controller; await loaded(h);
  const old = c.reload(); const failed = assert.rejects(old, NotebookContextChangedError); await tick();
  await loaded(h, 'new', 'student', 5); h.calls[1].resolve(blank(99)); await failed;
  assert.equal(c.getState().notebook.version, 5);
  const load = c.reload(); const cancelled = assert.rejects(load, NotebookContextChangedError); await tick();
  c.deactivate(); h.calls.at(-1).resolve(blank(100)); await cancelled; assert.equal(c.getState().notebook.version, 5);
});

test('all load/save/reload paths encode imported article ID', async () => {
  const h = harness(), c = h.controller; await loaded(h, 'a/b?# 中文'); edit(c, 'x');
  const save = c.flush(); await tick(); h.calls[1].resolve(blank(1)); await save;
  const reload = c.reload(); await tick(); h.calls[2].resolve(blank(1)); await reload;
  for (const call of h.calls) assert.equal(call.path, `/api/articles/${encodeURIComponent('a/b?# 中文')}/notebook?actor=teacher`);
});

test('failed initial load blocks navigation flush; reload can recover', async () => {
  const h = harness(), c = h.controller; const load = c.setContext('a', 'teacher');
  const failed = assert.rejects(load, /offline/); await tick(); h.calls[0].reject(new Error('offline')); await failed;
  await assert.rejects(c.flush(), /offline/); assert.equal(c.getState().status, 'error');
  const recovery = c.reload(); await tick(); h.calls[1].resolve(blank(2)); await recovery;
  await c.flush(); assert.equal(c.getState().status, 'saved');
});

test('invalid save version never acknowledges local edits', async () => {
  const h = harness(), c = h.controller; await loaded(h); edit(c, 'x');
  const save = c.flush(); const failed = assert.rejects(save, /版本不匹配/); await tick();
  h.calls[1].resolve(blank(0)); await failed; assert.equal(c.isDirty(), true); assert.equal(c.getState().status, 'error');
});
