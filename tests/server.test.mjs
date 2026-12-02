import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server/index.mjs';
import { createAI, ApiError } from '../server/ai.mjs';
import { SAMPLE_ARTICLE } from '../shared/sample.mjs';
import { annotationSchema, evidenceSchema, notebookSchema, backupSchema, emptyNotebook, ANNOTATION_COLORS, annotationAppearance, annotationHighlightStyle, bodySchema, mergeAnalysisBody } from '../shared/schema.mjs';

async function harness(t, options = {}) {
  const app = createApp({ dbPath: ':memory:', env: {}, serveStatic: false, ...options });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }); app.locals.close(); });
  const request = async (route, method = 'GET', body, headers = {}) => {
    const res = await fetch(base + route, { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: await res.json(), headers: res.headers };
  };
  return { app, request, base };
}
const input = () => structuredClone(SAMPLE_ARTICLE);
async function create(request) { const result = await request('/api/articles', 'POST', input()); assert.equal(result.status, 201); return result.body; }
const evidence = article => {
  const p = article.passages[0], quote = p.paragraphs[0].slice(0, 9);
  return { id: 'evidence-1', passageId: p.id, questionId: p.questions[0].id, quote, selectors: [{ quote, start: 0, end: quote.length }], revision: article.revision, paragraph: 1, createdAt: new Date().toISOString() };
};
const annotation = article => {
  const p = article.passages[0], quote = p.paragraphs[0].slice(0, 9);
  return { id: 'note-1', passageId: p.id, type: 'word', quote, selectors: [{ quote, start: 0, end: quote.length }], revision: article.revision, paragraph: 1, body: { meaning: '示例释义' }, starred: false, review: { due: null, interval: 0 }, createdAt: new Date().toISOString() };
};

test('annotation appearance separates transparent underlines from colored highlighters', () => {
  const note = annotation(SAMPLE_ARTICLE);
  assert.deepEqual(annotationAppearance(note), { markStyle: 'highlight', color: 'yellow' });
  assert.deepEqual(annotationAppearance({ ...note, type: 'sentence' }), { markStyle: 'underline', color: 'purple' });
  for (const color of Object.keys(ANNOTATION_COLORS)) {
    for (const state of [{}, { hovered: true }, { selected: true }]) {
      const underline = annotationHighlightStyle({ ...note, markStyle: 'underline', color }, state);
      assert.equal(underline.fillOpacity, 0);
      assert.equal(underline.underlineStyle, 'solid');
      assert.equal(underline.underlineColor, ANNOTATION_COLORS[color].value);
      assert.ok(underline.underlineThickness >= 2);
      const highlight = annotationHighlightStyle({ ...note, markStyle: 'highlight', color }, state);
      assert.ok(highlight.fillOpacity > 0);
      assert.equal(highlight.underlineThickness, undefined);
    }
  }
  for (const patch of [{ color: '#evil' }, { markStyle: 'gradient' }]) assert.equal(annotationSchema.safeParse({ ...note, ...patch }).success, false);
});
test('annotation appearance persists, updates and deletes without changing evidence', async t => {
  const { request } = await harness(t), article = await create(request);
  const route = `/api/articles/${article.id}/notebook?actor=teacher`;
  const note = { ...annotation(article), markStyle: 'underline', color: 'pink' }, item = evidence(article);
  let saved = await request(route, 'PUT', { ...emptyNotebook(), annotations: [note], evidence: [item] });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.annotations[0].markStyle, 'underline'); assert.equal(saved.body.annotations[0].color, 'pink');
  saved = await request(route, 'PUT', { ...saved.body, annotations: [{ ...saved.body.annotations[0], color: 'blue', markStyle: 'highlight' }] });
  assert.equal(saved.status, 200);
  const exported = (await request('/api/export')).body;
  const other = await harness(t);
  assert.equal((await other.request('/api/import', 'POST', exported)).status, 200);
  const restored = (await other.request(route)).body;
  assert.equal(restored.annotations[0].color, 'blue'); assert.equal(restored.annotations[0].markStyle, 'highlight');
  saved = await request(route, 'PUT', { ...saved.body, annotations: [] });
  assert.equal(saved.status, 200); assert.deepEqual(saved.body.annotations, []); assert.deepEqual(saved.body.evidence, [item]);
});

test('health, article CRUD, unknown stripping, validation and revision conflicts', async t => {
  const { request } = await harness(t);
  assert.deepEqual((await request('/api/health')).body, { ok: true, aiConfigured: false });
  const article = await create(request);
  assert.notEqual(article.id, SAMPLE_ARTICLE.id); assert.equal(article.revision, 1);
  assert.equal((await request('/api/articles')).body.length, 1);
  const changed = await request(`/api/articles/${article.id}`, 'PUT', { ...article, expectedRevision: 1, title: 'Updated', surprise: '<script>bad</script>' });
  assert.equal(changed.status, 200); assert.equal(changed.body.revision, 2); assert.equal(changed.body.surprise, undefined);
  assert.equal((await request(`/api/articles/${article.id}`, 'PUT', { ...article, expectedRevision: 1 })).status, 409);
  assert.equal((await request('/api/articles', 'POST', { ...input(), title: '<script>alert(1)</script>' })).status, 400);
  const noQuestions = input(); noQuestions.passages[0].questions = [];
  assert.equal((await request('/api/articles', 'POST', noQuestions)).status, 201);
  const invalid = input(); invalid.passages[0].paragraphs = [];
  assert.equal((await request('/api/articles', 'POST', invalid)).status, 400);
  assert.equal((await request(`/api/articles/${article.id}`, 'DELETE')).status, 200);
  assert.equal((await request(`/api/articles/${article.id}`)).status, 404);
});
test('dual identities, default version, optimistic lock and required actor', async t => {
  const { request } = await harness(t); const article = await create(request);
  const route = `/api/articles/${article.id}/notebook`;
  assert.deepEqual((await request(`${route}?actor=teacher`)).body, emptyNotebook());
  assert.equal((await request(route)).status, 400);
  const notebook = { ...emptyNotebook(), answers: { [article.passages[0].questions[0].id]: 'B' } };
  const saved = await request(`${route}?actor=student`, 'PUT', notebook);
  assert.equal(saved.body.version, 1);
  assert.equal((await request(`${route}?actor=student`, 'PUT', notebook)).status, 409);
  assert.deepEqual((await request(`${route}?actor=teacher`)).body.answers, {});
  assert.equal((await request(`${route}?actor=teacher`, 'PUT', { annotations: [] })).status, 400);
  assert.equal((await request(`${route}?actor=teacher`, 'PUT', { ...emptyNotebook(), answers: { bad: 'E' } })).status, 400);
});
test('annotation alignment uses joined paragraphs and stale revisions are preserved', async t => {
  const { request } = await harness(t); const article = await create(request);
  const route = `/api/articles/${article.id}/notebook?actor=teacher`;
  const note = annotation(article), notebook = { ...emptyNotebook(), annotations: [note] };
  assert.ok(annotationSchema.safeParse(note).success);
  assert.equal((await request(route, 'PUT', { ...notebook, annotations: [{ ...note, selectors: [{ ...note.selectors[0], start: 1, end: note.quote.length + 1 }] }] })).status, 400);
  assert.equal((await request(route, 'PUT', { ...notebook, annotations: [{ ...note, passageId: undefined }] })).status, 400);
  const second = article.passages[0].paragraphs[1], start = article.passages[0].paragraphs[0].length;
  const across = { ...note, id: 'note-2', paragraph: 2, quote: second.slice(0, 12), selectors: [{ quote: second.slice(0, 12), start, end: start + 12 }] };
  const saved = await request(route, 'PUT', { ...notebook, annotations: [note, across] });
  assert.equal(saved.status, 200); assert.equal(saved.body.annotations[0].body.note, '');
  const update = structuredClone(article); update.passages[0].paragraphs[0] = 'Completely changed text.';
  assert.equal((await request(`/api/articles/${article.id}`, 'PUT', { ...update, expectedRevision: 1 })).status, 200);
  const old = (await request(route)).body;
  assert.equal(old.annotations[0].revision, 1); assert.equal(old.annotations[0].quote, note.quote);
  assert.equal((await request(route, 'PUT', old)).status, 200);
});
test('backups validate atomically, round-trip and skip existing articles without overwrite', async t => {
  const { request } = await harness(t); const article = await create(request);
  await request(`/api/articles/${article.id}/notebook?actor=student`, 'PUT', { ...emptyNotebook(), annotations: [annotation(article)] });
  const backup = (await request('/api/export')).body;
  assert.equal(backup.schemaVersion, 1); assert.equal(backup.notebooks[0].actor, 'student');
  const collision = await request('/api/import', 'POST', backup);
  assert.deepEqual(collision.body, { imported: 0, importedNotebooks: 0, skipped: 1 });
  const other = await harness(t);
  assert.equal((await other.request('/api/import', 'POST', backup)).body.imported, 1);
  assert.equal((await other.request(`/api/articles/${article.id}/notebook?actor=student`)).body.annotations.length, 1);
  const bad = structuredClone(backup); bad.articles[0].id = 'new-article'; bad.notebooks[0].articleId = 'missing';
  assert.equal((await other.request('/api/import', 'POST', bad)).status, 400);
  assert.equal((await other.request('/api/articles')).body.length, 1);
});
test('backups larger than 1MB round-trip below the 20MB bound', async t => {
  const { request } = await harness(t);
  const large = input();
  large.passages[0].paragraphs = Array(12).fill('阅读'.repeat(10000));
  const articles = [];
  for (let i = 0; i < 2; i++) {
    const result = await request('/api/articles', 'POST', large);
    assert.equal(result.status, 201);
    articles.push(result.body);
    for (const actor of ['teacher', 'student']) {
      const saved = await request(`/api/articles/${result.body.id}/notebook?actor=${actor}`, 'PUT', {
        ...emptyNotebook(), annotations: [annotation(result.body)],
      });
      assert.equal(saved.status, 200);
    }
  }
  const exported = await request('/api/export');
  assert.equal(exported.status, 200);
  const bytes = Buffer.byteLength(JSON.stringify(exported.body));
  assert.ok(bytes > 1024 * 1024 && bytes < 20 * 1024 * 1024);
  const restored = await harness(t);
  const imported = await restored.request('/api/import', 'POST', exported.body);
  assert.equal(imported.status, 200);
  assert.deepEqual(imported.body, { imported: 2, importedNotebooks: 4, skipped: 0 });
  assert.deepEqual((await restored.request('/api/export')).body, exported.body);
  assert.deepEqual((await restored.request(`/api/articles/${articles[0].id}`)).body, articles[0]);
});
test('single-article export includes both actors, defaults and no unrelated records', async t => {
  const { request } = await harness(t);
  const selected = await create(request), other = await create(request);
  const saved = await request(`/api/articles/${selected.id}/notebook?actor=student`, 'PUT', { ...emptyNotebook(), annotations: [annotation(selected)] });
  assert.equal(saved.status, 200);
  await request(`/api/articles/${other.id}/notebook?actor=teacher`, 'PUT', { ...emptyNotebook(), annotations: [annotation(other)] });
  const exported = await request(`/api/export?articleId=${encodeURIComponent(selected.id)}`);
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-disposition'), /attachment/);
  assert.deepEqual(exported.body, {
    schemaVersion: 1, articles: [selected], notebooks: [
      { articleId: selected.id, actor: 'teacher', ...emptyNotebook() },
      { articleId: selected.id, actor: 'student', ...saved.body },
    ],
  });
  const restored = await harness(t);
  assert.deepEqual((await restored.request('/api/import', 'POST', exported.body)).body, { imported: 1, importedNotebooks: 2, skipped: 0 });
  assert.deepEqual((await restored.request(`/api/export?articleId=${selected.id}`)).body, exported.body);
  assert.equal((await request('/api/export?articleId=missing')).status, 404);
  assert.equal((await request('/api/export?articleId=')).status, 400);
  assert.equal((await request(`/api/export?articleId=${selected.id}&articleId=${other.id}`)).status, 400);
});
test('20MB import/export bounds reject oversized backups and allow per-article recovery', async t => {
  const { app, request } = await harness(t);
  const oversized = await request('/api/import', 'POST', { padding: 'x'.repeat(20 * 1024 * 1024) });
  assert.equal(oversized.status, 413);
  assert.match(oversized.body.error, /20MB.*分批导入/);
  assert.deepEqual((await request('/api/articles')).body, []);
  const large = input();
  large.passages[0].paragraphs = Array(16).fill('阅读'.repeat(10000));
  const insert = app.locals.db.prepare('INSERT INTO articles (id, revision, document) VALUES (?, ?, ?)');
  for (let i = 0; i < 23; i++) {
    const article = { ...large, id: `large-${i}` };
    insert.run(article.id, article.revision, JSON.stringify(article));
  }
  const full = await request('/api/export');
  assert.equal(full.status, 413);
  assert.match(full.body.error, /20MB.*分批导出.*articleId/);
  assert.equal(full.headers.get('content-disposition'), null);
  const single = await request('/api/export?articleId=large-0');
  assert.equal(single.status, 200);
  assert.equal(single.body.articles.length, 1);
  assert.equal(single.body.notebooks.length, 2);
  const restored = await harness(t);
  assert.equal((await restored.request('/api/import', 'POST', single.body)).status, 200);
  // A single oversized article must not bypass the export bound either.
  const huge = { ...large, id: 'huge', passages: [{ ...large.passages[0], paragraphs: Array(420).fill('x'.repeat(50000)) }] };
  insert.run(huge.id, huge.revision, JSON.stringify(huge));
  assert.equal((await request('/api/export?articleId=huge')).status, 413);
});
test('host/origin checks, no permissive CORS, content type and 1MB bound', async t => {
  const { request, base } = await harness(t);
  // Node fetch owns the Host header; native HTTP is needed to send a hostile authority.
  const hostileStatus = await new Promise((resolve, reject) => {
    http.get(`${base}/api/health`, { headers: { Host: 'evil.example' } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(hostileStatus, 403);
  assert.equal((await request('/api/health', 'GET', undefined, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await request('/api/health', 'GET', undefined, { Origin: 'http://127.0.0.1:1' })).status, 403);
  const valid = await request('/api/health', 'GET', undefined, { Origin: base });
  assert.equal(valid.status, 200); assert.equal(valid.headers.get('access-control-allow-origin'), null);
  const plain = await fetch(`${base}/api/articles`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
  assert.equal(plain.status, 415);
  assert.equal((await request('/api/articles', 'POST', { title: 'x'.repeat(1024 * 1024) })).status, 413);
  const malformed = await fetch(`${base}/api/articles`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
  assert.equal(malformed.status, 400);
});
test('AI unconfigured is a real 503 and key/config never enters backups', async t => {
  const { request } = await harness(t);
  assert.deepEqual((await request('/api/ai/status')).body, { configured: false, baseUrl: '', model: '', source: '', connection: 'untested', checkedAt: null });
  const result = await request('/api/ai/analyze', 'POST', { text: 'garden', type: 'word' });
  assert.equal(result.status, 503); assert.match(result.body.error, /尚未配置/);
  assert.equal((await request('/api/ai/config', 'POST', { baseUrl: 'http://example.com/v1', model: 'test', apiKey: 'secret' })).status, 400);
  assert.equal((await request('/api/ai/config', 'POST', { baseUrl: 'https://192.168.1.2/v1', model: 'test', apiKey: 'secret' })).status, 400);
  const local = await request('/api/ai/config', 'POST', { baseUrl: 'http://127.0.0.1:11434/v1', model: 'test', apiKey: 'secret' });
  assert.equal(local.status, 200); assert.equal(local.body.apiKey, undefined);
  assert.equal(JSON.stringify((await request('/api/export')).body).includes('secret'), false);
  assert.equal((await request('/api/ai/config', 'DELETE')).body.configured, false);
});
test('AI structured responses are validated and malformed output is rejected', async t => {
  let content = JSON.stringify({ meaning: '花园', dictionaryMeaning: 'n. 花园；园地', examples: 'We planted flowers in the garden. 我们在花园里种花。', mainClause: '不应混入的句子主干', unknown: 'strip' });
  const { request } = await harness(t, { aiRequest: async () => ({ choices: [{ message: { content } }] }) });
  await request('/api/ai/config', 'POST', { baseUrl: 'http://localhost:11434/v1', model: 'test', apiKey: 'secret' });
  const result = await request('/api/ai/analyze', 'POST', { text: 'garden', type: 'word' });
  assert.equal(result.status, 200); assert.equal(result.body.body.meaning, '花园'); assert.equal(result.body.body.unknown, undefined); assert.equal(result.body.body.mainClause, undefined);
  assert.deepEqual(Object.keys(result.body.body), ['meaning', 'dictionaryMeaning', 'examples']);
  content = '{"meaning":"only"}';
  assert.equal((await request('/api/ai/analyze', 'POST', { text: 'garden', type: 'word' })).status, 502);
  assert.equal((await request('/api/ai/analyze', 'POST', { text: 'garden', type: 'invalid' })).status, 400);
});
test('AI integration sends a real bounded OpenAI-compatible HTTP request', async t => {
  let received;
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      received = { url: req.url, auth: req.headers.authorization, data: JSON.parse(Buffer.concat(chunks).toString()) };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ meaning: '花园', dictionaryMeaning: 'n. 花园；园地', examples: 'We planted a garden. 我们种了一座花园。' }) } }] }));
    });
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  t.after(() => new Promise(resolve => { upstream.close(resolve); upstream.closeAllConnections(); }));
  const { request } = await harness(t);
  await request('/api/ai/config', 'POST', { baseUrl: `http://localhost:${upstream.address().port}/v1`, model: 'local-test', apiKey: 'test-key' });
  const result = await request('/api/ai/analyze', 'POST', { text: 'garden', type: 'word', context: 'A school garden.' });
  assert.equal(result.status, 200); assert.equal(result.body.body.meaning, '花园');
  assert.equal(received.url, '/v1/chat/completions'); assert.equal(received.auth, 'Bearer test-key');
  assert.equal(received.data.model, 'local-test'); assert.equal(received.data.response_format.type, 'json_object');
});

test('AI vocabulary and sentence requests have independent prompts and response fields', async t => {
  let payload, content = JSON.stringify({ meaning: '照顾；照料（动词短语）', dictionaryMeaning: 'look after sb/sth：照顾某人或某物', examples: 'I look after my little sister. 我照顾我的妹妹。' });
  const { request } = await harness(t, { aiRequest: async (_target, _key, input) => { payload = input; return { choices: [{ message: { content } }] }; } });
  await request('/api/ai/config', 'POST', { baseUrl: 'http://localhost:11434/v1', model: 'test', apiKey: '' });
  const phrase = await request('/api/ai/analyze', 'POST', { text: 'look after', type: 'phrase', context: 'I look after my little sister.' });
  assert.equal(phrase.status, 200); assert.deepEqual(Object.keys(phrase.body.body), ['meaning', 'dictionaryMeaning', 'examples']);
  assert.match(payload.messages[0].content, /phrase as a whole/); assert.match(payload.messages[0].content, /NOT the surrounding sentence structure/);
  assert.equal(JSON.parse(payload.messages[1].content).type, 'phrase');
  content = JSON.stringify({ mainClause: 'I look after my sister.', modifiers: 'little 修饰 sister', clauses: '无从句', translation: '我照顾我的妹妹。', grammarTag: '简单句', dictionaryMeaning: '不得混入' });
  const sentence = await request('/api/ai/analyze', 'POST', { text: 'I look after my little sister.', type: 'sentence' });
  assert.equal(sentence.status, 200); assert.equal(sentence.body.body.dictionaryMeaning, undefined);
  assert.deepEqual(Object.keys(sentence.body.body), ['mainClause', 'modifiers', 'clauses', 'translation', 'grammarTag']);
  assert.match(payload.messages[0].content, /sentence structure/);
  for (const invalid of [{ meaning: '含义', dictionaryMeaning: '释义' }, { meaning: '', dictionaryMeaning: '释义', examples: 'Example' }, { meaning: '含义', dictionaryMeaning: 123, examples: 'Example' }, { meaning: '含义', dictionaryMeaning: '释义', examples: '<script>alert(1)</script>' }]) {
    content = JSON.stringify(invalid);
    assert.equal((await request('/api/ai/analyze', 'POST', { text: 'word', type: 'word' })).status, 502);
  }
});
test('direct AI fill preserves personal notes and fields edited while generation was pending', () => {
  const original = bodySchema.parse({ meaning: '旧释义', note: '我的笔记', mainClause: '历史主干' });
  const generated = { meaning: 'AI语境义', dictionaryMeaning: 'AI常见义', examples: 'Example 例句', note: '不应替换', mainClause: '不应替换' };
  const initial = mergeAnalysisBody(original, original, generated, 'word');
  assert.equal(initial.body.meaning, 'AI语境义'); assert.equal(initial.body.dictionaryMeaning, 'AI常见义'); assert.equal(initial.body.examples, 'Example 例句');
  assert.equal(initial.body.note, '我的笔记'); assert.equal(initial.body.mainClause, '历史主干'); assert.deepEqual(initial.preserved, []);
  const edited = { ...original, meaning: '生成时手写', examples: '自己新增的例句', note: '我新写的笔记' };
  const merged = mergeAnalysisBody(edited, original, generated, 'phrase');
  assert.equal(merged.body.meaning, edited.meaning); assert.equal(merged.body.examples, edited.examples); assert.equal(merged.body.note, edited.note);
  assert.equal(merged.body.dictionaryMeaning, generated.dictionaryMeaning); assert.deepEqual(merged.preserved, ['meaning', 'examples']);
  const cleared = mergeAnalysisBody({ ...original, meaning: '' }, original, generated, 'word');
  assert.equal(cleared.body.meaning, '');
  const sentence = mergeAnalysisBody(original, original, { mainClause: 'AI主干', translation: 'AI翻译', meaning: '不得覆盖' }, 'sentence');
  assert.equal(sentence.body.mainClause, 'AI主干'); assert.equal(sentence.body.meaning, original.meaning); assert.equal(sentence.body.note, original.note);
});
test('vocabulary fields default for legacy notes and persist through notebook saves and backups', async t => {
  assert.equal(bodySchema.parse({ meaning: '旧释义' }).dictionaryMeaning, '');
  assert.equal(bodySchema.parse({}).examples, '');
  const { request } = await harness(t), article = await create(request);
  const route = `/api/articles/${article.id}/notebook?actor=teacher`;
  const note = annotation(article); note.body = { meaning: '语境义', dictionaryMeaning: '常见释义', examples: 'An example. 一个例句。', note: '自己的笔记' };
  const saved = await request(route, 'PUT', { ...emptyNotebook(), annotations: [note] });
  assert.equal(saved.status, 200); assert.equal(saved.body.annotations[0].body.dictionaryMeaning, '常见释义');
  const backup = (await request('/api/export')).body, restored = await harness(t);
  assert.equal((await restored.request('/api/import', 'POST', backup)).status, 200);
  assert.deepEqual((await restored.request(route)).body, saved.body);
});

test('Friday allows only the exact gateway, pins private DNS and retains same-service credentials', async () => {
  let received;
  const ai = createAI({ env: {}, resolve: async () => [{ address: '10.176.18.71', family: 4 }], request: async (target, key, payload) => {
    received = { target, key, payload };
    return { choices: [{ message: { content: 'OK' } }] };
  } });
  const baseUrl = 'https://aigc.sankuai.com/v1/openai/native';
  await ai.configure({ baseUrl: `${baseUrl}/chat/completions`, model: 'LongCat-Flash-Chat', apiKey: 'private-test-appid' });
  assert.equal(ai.status().baseUrl, baseUrl);
  await ai.configure({ baseUrl, model: 'LongCat-Flash-Chat', apiKey: '' });
  assert.equal((await ai.test()).connection, 'connected');
  assert.equal(received.key, 'private-test-appid');
  assert.equal(received.target.url.pathname, '/v1/openai/native/chat/completions');
  assert.equal(received.target.addresses[0].address, '10.176.18.71');
  assert.ok(ai.status().checkedAt);
  assert.equal(JSON.stringify(ai.status()).includes('private-test-appid'), false);
  for (const target of ['https://aigc.sankuai.com/other', 'https://aigc.sankuai.com:444/v1/openai/native', 'https://other.sankuai.com/v1/openai/native', 'http://aigc.sankuai.com/v1/openai/native', 'https://aigc.sankuai.com/v1/openai/native?x=1']) {
    await assert.rejects(ai.configure({ baseUrl: target, model: 'test', apiKey: 'test' }), ApiError);
  }
  await assert.rejects(ai.configure({ baseUrl: 'https://other.sankuai.com/v1', model: 'test', apiKey: '' }), /密钥/);
  assert.equal(ai.status().connection, 'connected');
});
test('Friday file config is loaded at startup without exposing AppId and connection errors are explicit', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'reading-friday-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'config.json');
  writeFileSync(filename, JSON.stringify({ friday_base_url: 'https://aigc.sankuai.com/v1/openai/native', friday_model: 'LongCat-Flash-Chat', friday_app_id: 'private-test-appid' }), { mode: 0o600 });
  const ai = createAI({ env: { FRIDAY_CONFIG_FILE: filename }, resolve: async () => [{ address: '10.176.18.71', family: 4 }], request: async () => { throw new ApiError(502, 'AI 服务认证失败'); } });
  assert.equal(ai.status().source, 'friday-file'); assert.equal(ai.status().configured, true);
  assert.equal(JSON.stringify(ai.status()).includes('private-test-appid'), false);
  await assert.rejects(ai.test(), /认证失败/);
  assert.equal(ai.status().connection, 'failed');
  assert.equal(ai.clear().configured, false);
  await assert.rejects(ai.test(), /尚未配置/);
  assert.throws(() => createAI({ env: { FRIDAY_CONFIG_FILE: path.join(dir, 'missing') } }), /无法读取 Friday/);
});
test('AI test endpoint verifies connection without article context and local services accept an empty key', async t => {
  let payload, key;
  const { request } = await harness(t, { aiRequest: async (_target, credential, input) => { key = credential; payload = input; return { choices: [{ message: { content: 'OK' } }] }; } });
  assert.equal((await request('/api/ai/test', 'POST', {})).status, 503);
  assert.equal((await request('/api/ai/config', 'POST', { baseUrl: 'http://localhost:11434/v1', model: 'local', apiKey: '' })).status, 200);
  const result = await request('/api/ai/test', 'POST', {});
  assert.equal(result.status, 200); assert.equal(result.body.connection, 'connected');
  assert.equal(key, ''); assert.equal(payload.messages.length, 1); assert.equal(payload.max_tokens, 32);
  assert.equal(result.body.apiKey, undefined);
});

test('evidence schema shares annotation reference rules without annotation-only fields', () => {
  const item = evidence(SAMPLE_ARTICLE);
  const { paragraph, ...withoutParagraph } = item;
  assert.equal(evidenceSchema.parse(withoutParagraph).paragraph, null);
  assert.deepEqual(evidenceSchema.parse({ ...item, type: 'word', body: {}, review: {}, starred: true }), item);
  assert.deepEqual(notebookSchema.parse({}).evidence, []);
  for (const patch of [
    { quote: '' }, { quote: 'different' }, { selectors: [] },
    { selectors: [{ quote: item.quote, start: -1, end: 8 }] },
    { selectors: [{ quote: item.quote, start: 0, end: 1 }] },
    { selectors: [{ quote: item.quote, start: 0.5, end: 9.5 }] },
    { selectors: [{ quote: item.quote, start: 9, end: 9 }] },
    { revision: 0 }, { revision: 1.5 }, { paragraph: 0 }, { createdAt: 'yesterday' }, { questionId: '' },
  ]) assert.equal(evidenceSchema.safeParse({ ...item, ...patch }).success, false, JSON.stringify(patch));
  assert.equal(evidenceSchema.safeParse({ ...item, selectors: Array(101).fill(item.selectors[0]), quote: item.quote.repeat(101) }).success, false);
  assert.equal(notebookSchema.safeParse({ evidence: Array.from({ length: 5001 }, (_, i) => ({ ...item, id: `e-${i}` })) }).success, false);
  assert.equal(notebookSchema.safeParse({ annotations: [annotation(SAMPLE_ARTICLE)], evidence: [{ ...item, id: 'note-1' }] }).success, false);
});

test('evidence saves independently and round-trips through full and scoped backups', async t => {
  const { request } = await harness(t), article = await create(request);
  const route = `/api/articles/${article.id}/notebook?actor=student`;
  const item = evidence(article), note = annotation(article);
  const saved = await request(route, 'PUT', { ...emptyNotebook(), annotations: [note], evidence: [item] });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.evidence, [item]);
  assert.deepEqual((await request(route)).body, saved.body);
  assert.deepEqual((await request(`/api/articles/${article.id}/notebook?actor=teacher`)).body.evidence, []);
  const independent = await request(route, 'PUT', { ...saved.body, annotations: [] });
  assert.equal(independent.status, 200);
  assert.deepEqual(independent.body.evidence, [item]);
  for (const exportRoute of ['/api/export', `/api/export?articleId=${article.id}`]) {
    const backup = (await request(exportRoute)).body;
    assert.equal(backup.schemaVersion, 1);
    assert.deepEqual(backup.notebooks.find(n => n.actor === 'student').evidence, [item]);
    const restored = await harness(t);
    assert.equal((await restored.request('/api/import', 'POST', backup)).status, 200);
    assert.deepEqual((await restored.request(route)).body, independent.body);
    assert.deepEqual((await restored.request(exportRoute)).body, backup);
  }
});

test('legacy stored notebooks and schemaVersion 1 backups default evidence to an empty array', async t => {
  const { app, request } = await harness(t), article = await create(request);
  const { evidence: omitted, ...legacy } = emptyNotebook();
  app.locals.db.prepare('INSERT INTO notebooks (article_id, actor, version, document) VALUES (?, ?, ?, ?)').run(article.id, 'teacher', legacy.version, JSON.stringify(legacy));
  const route = `/api/articles/${article.id}/notebook?actor=teacher`;
  assert.deepEqual((await request(route)).body, emptyNotebook());
  const backup = (await request('/api/export')).body;
  assert.deepEqual(backup.notebooks[0].evidence, []);
  delete backup.notebooks[0].evidence;
  assert.deepEqual(backupSchema.parse(backup).notebooks[0].evidence, []);
  const restored = await harness(t);
  assert.equal((await restored.request('/api/import', 'POST', backup)).status, 200);
  assert.deepEqual((await restored.request(route)).body, emptyNotebook());
  assert.equal((await request(route, 'PUT', legacy)).status, 200);
});

test('evidence rejects wrong questions, cross-passage references, offsets, duplicate IDs and future revisions on PUT and import', async t => {
  const { request } = await harness(t), article = await create(request);
  const route = `/api/articles/${article.id}/notebook?actor=student`, item = evidence(article);
  const otherPassage = { ...structuredClone(article.passages[0]), id: 'other-passage', questions: [{ ...structuredClone(article.passages[0].questions[0]), id: 'other-question' }] };
  const edited = await request(`/api/articles/${article.id}`, 'PUT', { ...article, passages: [...article.passages, otherPassage], expectedRevision: 1 });
  assert.equal(edited.status, 200);
  item.revision = edited.body.revision;
  const badItems = [
    { ...item, questionId: 'missing-question' },
    { ...item, questionId: 'other-question' },
    { ...item, passageId: 'missing-passage' },
    { ...item, selectors: [{ quote: item.quote, start: 1, end: item.quote.length + 1 }] },
    { ...item, selectors: [{ quote: item.quote, start: 100000, end: 100000 + item.quote.length }] },
    { ...item, paragraph: 2 },
    { ...item, paragraph: 1001 },
    { ...item, revision: edited.body.revision + 1 },
  ];
  const invalidNotebooks = badItems.map(e => ({ ...emptyNotebook(), evidence: [e] }));
  invalidNotebooks.push(
    { ...emptyNotebook(), evidence: [item, item] },
    { ...emptyNotebook(), annotations: [annotation(edited.body)], evidence: [{ ...item, id: 'note-1' }] },
    { ...emptyNotebook(), annotations: [annotation(edited.body), annotation(edited.body)] },
  );
  const restored = await harness(t);
  for (const notebook of invalidNotebooks) {
    assert.equal((await request(route, 'PUT', notebook)).status, 400, JSON.stringify(notebook));
    const backup = { schemaVersion: 1, articles: [edited.body], notebooks: [{ articleId: article.id, actor: 'student', ...notebook }] };
    assert.equal((await restored.request('/api/import', 'POST', backup)).status, 400, JSON.stringify(notebook));
    assert.deepEqual((await restored.request('/api/articles')).body, []);
  }
  assert.deepEqual((await request(route)).body, emptyNotebook());
  const p = edited.body.passages[0], start = p.paragraphs[0].length, quote = p.paragraphs[1].slice(0, 12);
  const secondParagraph = { ...item, id: 'second-paragraph', paragraph: 2, quote, selectors: [{ quote, start, end: start + quote.length }] };
  const multi = { ...item, id: 'multi-selector', quote: item.quote.slice(0, 3) + item.quote.slice(6), selectors: [
    { quote: item.quote.slice(0, 3), start: 0, end: 3 }, { quote: item.quote.slice(6), start: 6, end: item.quote.length },
  ] };
  assert.equal((await request(route, 'PUT', { ...emptyNotebook(), evidence: [item, secondParagraph, multi] })).status, 200);
});

test('stale evidence retains original question and reference after article edits but cannot be inserted or modified', async t => {
  const { request } = await harness(t), article = await create(request);
  const route = `/api/articles/${article.id}/notebook?actor=student`, item = evidence(article);
  assert.equal((await request(route, 'PUT', { ...emptyNotebook(), evidence: [item] })).status, 200);
  const update = structuredClone(article);
  update.passages[0].paragraphs = ['Completely changed text.'];
  update.passages[0].questions = [];
  update.passages[0].id = 'replacement-passage';
  assert.equal((await request(`/api/articles/${article.id}`, 'PUT', { ...update, expectedRevision: 1 })).status, 200);
  const old = (await request(route)).body;
  assert.deepEqual(old.evidence, [item]);
  for (const patch of [
    { id: 'new-old-evidence' }, { questionId: 'changed-question' }, { passageId: 'replacement-passage' },
    { paragraph: null }, { quote: 'Changed!!', selectors: [{ quote: 'Changed!!', start: 0, end: 9 }] },
    { selectors: [{ quote: item.quote, start: 1, end: item.quote.length + 1 }] },
    { revision: 2 },
  ]) {
    assert.equal((await request(route, 'PUT', { ...old, evidence: [{ ...item, ...patch }] })).status, 400, JSON.stringify(patch));
  }
  assert.equal((await request(`/api/articles/${article.id}/notebook?actor=teacher`, 'PUT', { ...emptyNotebook(), evidence: [item] })).status, 400);
  const retained = await request(route, 'PUT', old);
  assert.equal(retained.status, 200);
  const backup = (await request('/api/export')).body, restored = await harness(t);
  assert.equal((await restored.request('/api/import', 'POST', backup)).status, 200);
  assert.deepEqual((await restored.request(route)).body, retained.body);
  assert.equal((await restored.request(route, 'PUT', retained.body)).status, 200);
  assert.equal((await request(route, 'PUT', { ...retained.body, evidence: [] })).status, 200);
});

test('library organization persists without changing text revision or learning records', async t => {
  const { request } = await harness(t), article = await create(request);
  assert.deepEqual(article.library, { group: '', pinned: false, archived: false, version: 0 });
  const routes = ['teacher', 'student'].map(actor => `/api/articles/${article.id}/notebook?actor=${actor}`);
  const savedNotes = [];
  for (const route of routes) savedNotes.push((await request(route, 'PUT', { ...emptyNotebook(), annotations: [annotation(article)], answers: { [article.passages[0].questions[0].id]: 'A' } })).body);
  let current = article;
  for (const patch of [{ group: '  每日精读  ', pinned: true }, { title: '整理后的阅读标题' }, { archived: true }, { archived: false }]) {
    const result = await request(`/api/articles/${article.id}/library`, 'PATCH', { ...patch, expectedRevision: current.revision, expectedLibraryVersion: current.library.version });
    assert.equal(result.status, 200); assert.equal(result.body.revision, article.revision);
    assert.deepEqual(result.body.passages, article.passages); current = result.body;
  }
  assert.equal(current.library.group, '每日精读'); assert.equal(current.library.pinned, true); assert.equal(current.library.archived, false);
  assert.equal(current.library.version, 4); assert.equal(current.title, '整理后的阅读标题');
  assert.deepEqual((await request(`/api/articles/${article.id}`)).body, current);
  for (let i = 0; i < routes.length; i++) assert.deepEqual((await request(routes[i])).body, savedNotes[i]);
  const backup = (await request('/api/export')).body, restored = await harness(t);
  assert.equal((await restored.request('/api/import', 'POST', backup)).status, 200);
  assert.deepEqual((await restored.request(`/api/articles/${article.id}`)).body, current);
  const edit = await request(`/api/articles/${article.id}`, 'PUT', { ...input(), expectedRevision: current.revision, expectedLibraryVersion: current.library.version });
  assert.equal(edit.status, 200); assert.deepEqual(edit.body.library, current.library);
});
test('library metadata defaults for legacy SQLite records and legacy backups', async t => {
  const { app, request } = await harness(t), article = await create(request);
  const legacy = { ...article }; delete legacy.library;
  app.locals.db.prepare('UPDATE articles SET document = ? WHERE id = ?').run(JSON.stringify(legacy), legacy.id);
  const expected = { group: '', pinned: false, archived: false, version: 0 };
  assert.deepEqual((await request(`/api/articles/${article.id}`)).body.library, expected);
  assert.deepEqual((await request('/api/articles')).body[0].library, expected);
  const restored = await harness(t);
  assert.equal((await restored.request('/api/import', 'POST', { schemaVersion: 1, articles: [legacy], notebooks: [] })).status, 200);
  assert.deepEqual((await restored.request(`/api/articles/${article.id}`)).body.library, expected);
});
test('library operations reject malformed input and concurrent text or directory changes', async t => {
  const { request } = await harness(t), article = await create(request);
  const route = `/api/articles/${article.id}/library`, versions = { expectedRevision: article.revision, expectedLibraryVersion: 0 };
  for (const patch of [{}, { title: '   ' }, { group: 'x'.repeat(81) }, { group: '<script>alert(1)</script>' }, { pinned: 'yes' }, { archived: null }, { passages: [] }]) assert.equal((await request(route, 'PATCH', { ...versions, ...patch })).status, 400);
  assert.equal((await request(route, 'PATCH', { pinned: true })).status, 400);
  const organized = await request(route, 'PATCH', { ...versions, pinned: true, unknown: 'strip' });
  assert.equal(organized.status, 200); assert.equal(organized.body.unknown, undefined);
  assert.equal((await request(route, 'PATCH', { ...versions, archived: true })).status, 409);
  assert.equal((await request(`/api/articles/${article.id}`, 'PUT', { ...input(), ...versions })).status, 409);
  const edited = await request(`/api/articles/${article.id}`, 'PUT', { ...input(), expectedRevision: 1, expectedLibraryVersion: 1 });
  assert.equal(edited.status, 200);
  assert.equal((await request(route, 'PATCH', { expectedRevision: 1, expectedLibraryVersion: 1, archived: true })).status, 409);
  assert.equal((await request('/api/articles/does-not-exist/library', 'PATCH', { ...versions, pinned: true })).status, 404);
});
test('confirmed library deletion protects versions and cascades only the selected learning records', async t => {
  const { app, request } = await harness(t), article = await create(request), other = await create(request);
  for (const item of [article, other]) for (const actor of ['teacher', 'student']) assert.equal((await request(`/api/articles/${item.id}/notebook?actor=${actor}`, 'PUT', { ...emptyNotebook(), annotations: [annotation(item)], evidence: [evidence(item)] })).status, 200);
  const route = `/api/articles/${article.id}`;
  assert.equal((await request(`${route}?expectedRevision=2&expectedLibraryVersion=0`, 'DELETE')).status, 409);
  assert.equal((await request(`${route}?expectedRevision=1&expectedLibraryVersion=1`, 'DELETE')).status, 409);
  assert.equal((await request(`${route}?expectedRevision=wrong`, 'DELETE')).status, 400);
  assert.equal((await request(`${route}?expectedRevision=1&expectedLibraryVersion=0`, 'DELETE')).status, 200);
  assert.equal((await request(route)).status, 404);
  assert.equal(app.locals.db.prepare('SELECT count(*) AS count FROM notebooks WHERE article_id = ?').get(article.id).count, 0);
  assert.equal((await request('/api/articles')).body.length, 1);
  for (const actor of ['teacher', 'student']) assert.equal((await request(`/api/articles/${other.id}/notebook?actor=${actor}`)).body.annotations.length, 1);
});

test('legacy nested defaults are parsed on SQLite reads and schemaVersion 1 imports', async t => {
  const { app, request } = await harness(t), article = await create(request);
  const note = annotation(article);
  for (const key of ['body', 'review', 'starred', 'paragraph']) delete note[key];
  const legacy = { annotations: [note] };
  const expected = { ...emptyNotebook(), annotations: [{ ...note, body: bodySchema.parse({}), review: { due: null, interval: 0 }, starred: false, paragraph: null }] };
  app.locals.db.prepare('INSERT INTO notebooks (article_id, actor, version, document) VALUES (?, ?, ?, ?)').run(article.id, 'teacher', 0, JSON.stringify(legacy));
  const route = `/api/articles/${article.id}/notebook?actor=teacher`;
  assert.deepEqual((await request(route)).body, expected);
  const backup = { schemaVersion: 1, articles: [article], notebooks: [{ articleId: article.id, actor: 'teacher', ...legacy }] };
  const restored = await harness(t);
  assert.equal((await restored.request('/api/import', 'POST', backup)).status, 200);
  assert.deepEqual((await restored.request(route)).body, expected);
  const first = emptyNotebook(); first.annotations.push(note); first.answers.changed = 'A';
  assert.deepEqual(emptyNotebook(), { annotations: [], evidence: [], answers: {}, excluded: {}, flags: [], submitted: [], version: 0 });
});

test('invalid and oversized notebook mutations keep the 400 details contract and never persist', async t => {
  const { request } = await harness(t), article = await create(request);
  const route = `/api/articles/${article.id}/notebook?actor=student`, questionId = article.passages[0].questions[0].id;
  const invalid = [
    { answers: { '': 'A' } }, { answers: { [questionId]: 'E' } },
    { excluded: { [questionId]: ['E'] } }, { excluded: { [questionId]: Array(5).fill('A') } },
    { flags: Array(5001).fill(questionId) }, { submitted: Array(101).fill(article.passages[0].id) },
    { annotations: Array(5001).fill({ id: 'n', passageId: 'p', type: 'word', quote: 'a', selectors: [{ quote: 'a', start: 0, end: 1 }], revision: 1, createdAt: article.createdAt }) },
    { evidence: Array(5001).fill({ id: 'e', passageId: 'p', questionId: 'q', quote: 'a', selectors: [{ quote: 'a', start: 0, end: 1 }], revision: 1, createdAt: article.createdAt }) },
    { annotations: [null] }, { evidence: [{ ...evidence(article), selectors: null }] },
  ];
  for (const patch of invalid) {
    const result = await request(route, 'PUT', { ...emptyNotebook(), ...patch });
    assert.equal(result.status, 400);
    assert.equal(result.body.error, '数据格式不正确，请检查输入');
    assert.ok(result.body.details.length > 0);
    for (const detail of result.body.details) {
      assert.deepEqual(Object.keys(detail), ['path', 'message']);
      assert.equal(typeof detail.path, 'string'); assert.equal(typeof detail.message, 'string');
    }
    assert.deepEqual((await request(route)).body, emptyNotebook());
  }
  const saved = await request(route, 'PUT', { ...emptyNotebook(), excluded: { [questionId]: ['A', 'A', 'B'] }, flags: [questionId, questionId], submitted: [article.passages[0].id, article.passages[0].id] });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.excluded, { [questionId]: ['A', 'B'] });
  assert.deepEqual(saved.body.flags, [questionId]); assert.deepEqual(saved.body.submitted, [article.passages[0].id]);
});

test('SQLite persists and has private directory/file permissions', async t => {
  const temp = mkdtempSync(path.join(tmpdir(), 'reading-studio-test-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const dbPath = path.join(temp, 'data', 'reading.sqlite');
  const app = createApp({ dbPath, env: {}, serveStatic: false });
  app.locals.db.prepare('INSERT INTO articles (id, revision, document) VALUES (?, ?, ?)').run(SAMPLE_ARTICLE.id, 1, JSON.stringify(SAMPLE_ARTICLE));
  app.locals.close();
  assert.equal(statSync(path.dirname(dbPath)).mode & 0o777, 0o700);
  assert.equal(statSync(dbPath).mode & 0o777, 0o600);
  const reopened = createApp({ dbPath, env: {}, serveStatic: false });
  assert.equal(reopened.locals.db.prepare('SELECT id FROM articles').get().id, SAMPLE_ARTICLE.id);
  reopened.locals.close();
});

test('pasted question variants import after manual completion and preserve editable fields', async t => {
  const { parseReading } = await import('../shared/parser.mjs');
  const { request } = await harness(t);
  const parsed = parseReading('Body for import.\n（２１）Why?\nＡ．one\nＢ．two\n22 What else?\n答案：２１ Ｂ');
  assert.deepEqual(parsed.passages[0].questions.map(question => question.number), [21, 22]);
  const question = parsed.passages[0].questions[1];
  Object.assign(question, { number: 23, stem: 'Manually completed stem', options: [{ key: 'A', text: 'First' }, { key: 'B', text: 'Second' }], answer: 'A', explanation: 'Manual explanation', evidenceParagraph: 1 });
  const saved = await request('/api/articles', 'POST', parsed);
  assert.equal(saved.status, 201);
  assert.equal(saved.body.passages[0].questions[0].answer, 'B');
  assert.deepEqual(saved.body.passages[0].questions[1], question);
  const restored = await request(`/api/articles/${saved.body.id}`);
  assert.deepEqual(restored.body.passages, saved.body.passages);
});

test('question-only drafts require body before import and invalid edited numbers are rejected', async t => {
  const { parseReading } = await import('../shared/parser.mjs');
  const { request } = await harness(t);
  const parsed = parseReading('21 Why?\nA. one\nB. two');
  assert.equal((await request('/api/articles', 'POST', parsed)).status, 400);
  parsed.passages[0].paragraphs = ['Manually supplied body.'];
  assert.equal((await request('/api/articles', 'POST', parsed)).status, 201);
  for (const number of [null, -1, 1.5]) {
    const edited = structuredClone(parsed);
    edited.passages[0].questions[0].number = number;
    assert.equal((await request('/api/articles', 'POST', edited)).status, 400);
  }
});
