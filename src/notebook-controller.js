export class NotebookContextChangedError extends Error {
  constructor() {
    super('阅读上下文已切换，本次操作已取消');
    this.name = 'NotebookContextChangedError';
  }
}

// One session owns its version, edit sequence and shared drain task. Transport is
// injected so concurrency can be tested without React, timers or a database.
export function createNotebookController({ request, onChange = () => {} }) {
  let generation = 0, session = null;
  let state = { notebook: null, status: 'loading', error: '' };
  const live = s => session === s && s.generation === generation;
  const check = s => { if (!live(s)) throw new NotebookContextChangedError(); };
  const publish = (s, changes) => {
    if (!live(s)) return;
    state = { ...state, ...changes };
    onChange(state);
  };
  const fail = (s, error) => publish(s, { status: 'error', error: error.message || '笔记操作失败，请重试' });
  const dirty = s => Boolean(s?.notebook) && s.edit !== s.savedEdit;
  const validateVersion = data => {
    if (!Number.isInteger(data?.version) || data.version < 0) throw new Error('笔记服务返回了无效版本，请重新加载');
  };

  function setContext(articleId, actor) {
    const s = {
      generation: ++generation, notebook: null, version: 0, edit: 0, savedEdit: 0,
      path: articleId ? `/api/articles/${encodeURIComponent(articleId)}/notebook?actor=${encodeURIComponent(actor)}` : null,
      loadTask: null, saveTask: null, reloadTask: null,
    };
    session = s;
    publish(s, { notebook: null, status: s.path ? 'loading' : 'saved', error: '' });
    if (!s.path) return Promise.resolve();
    s.loadTask = Promise.resolve().then(async () => {
      check(s);
      try {
        const data = await request(s.path);
        check(s); validateVersion(data);
        s.notebook = structuredClone(data); s.version = data.version;
        publish(s, { notebook: s.notebook, status: 'saved', error: '' });
      } catch (error) { check(s); fail(s, error); throw error; }
    });
    const loadTask = s.loadTask;
    const release = () => { if (s.loadTask === loadTask) s.loadTask = null; };
    loadTask.then(release, release);
    return loadTask;
  }

  function update(change) {
    const s = session;
    if (!s?.notebook) return;
    const draft = structuredClone(s.notebook);
    s.notebook = structuredClone(typeof change === 'function' ? change(draft) : change);
    s.notebook.version = s.version;
    s.edit++;
    publish(s, {
      notebook: s.notebook,
      // Editing must not conceal a failed save or trigger silent automatic retries.
      status: state.error ? 'error' : s.saveTask ? 'saving' : 'pending',
    });
  }

  function flush() {
    const s = session;
    if (!s) return Promise.resolve();
    if (s.saveTask) return s.saveTask;
    const reloadTask = s.reloadTask;
    // Assign before any await: all callers share the *whole* drain, not one PUT.
    const task = Promise.resolve().then(async () => {
      check(s);
      try {
        if (reloadTask) { await reloadTask; check(s); }
        else if (s.loadTask) { await s.loadTask; check(s); }
        if (s.path && !s.notebook) throw new Error(state.error || '笔记尚未加载，无法确认保存');
        while (dirty(s)) {
          // A confirmed reload owns the next read. Finish the current PUT, but do
          // not launch another write that could race with that read.
          if (s.reloadTask) throw new Error('重新加载已接管笔记，请等待加载完成后再切换');
          const seq = s.edit, version = s.version;
          const snapshot = structuredClone(s.notebook);
          publish(s, { status: 'saving', error: '' });
          const result = await request(s.path, { method: 'PUT', body: { ...snapshot, version } });
          check(s); validateVersion(result);
          if (result.version !== version + 1) throw new Error('笔记保存版本不匹配，请重新加载后再保存');
          s.version = result.version; s.savedEdit = seq;
          s.notebook = { ...s.notebook, version: result.version };
          publish(s, { notebook: s.notebook, status: s.reloadTask ? 'loading' : dirty(s) ? 'saving' : 'saved', error: '' });
        }
        if (s.reloadTask) throw new Error('重新加载已接管笔记，请等待加载完成后再切换');
        publish(s, { status: 'saved', error: '' });
      } catch (error) { check(s); fail(s, error); throw error; }
    });
    s.saveTask = task;
    const release = () => { if (s.saveTask === task) s.saveTask = null; };
    // Use a rejection handler rather than an ignored finally promise.
    task.then(release, release);
    return task;
  }

  function reload({ discard = false } = {}) {
    const s = session;
    if (!s?.path) return Promise.resolve();
    if (s.reloadTask) return s.reloadTask;
    if (dirty(s) && !discard) return Promise.reject(new Error('尚有未保存修改，重新加载前必须确认丢弃'));
    const seq = s.edit, saveTask = s.saveTask;
    const task = Promise.resolve().then(async () => {
      check(s);
      try {
        // A rejected PUT is allowed here: explicit reload is the recovery path
        // for conflicts. Its transport must still finish before the GET starts.
        if (saveTask) { await saveTask.catch(() => {}); check(s); }
        else if (s.loadTask) { await s.loadTask.catch(() => {}); check(s); }
        if (s.edit !== seq) throw new Error('重新加载期间有新修改，已取消加载并保留本窗口记录');
        publish(s, { status: 'loading', error: '' });
        const data = await request(s.path);
        check(s);
        if (s.edit !== seq) throw new Error('重新加载期间有新修改，已取消加载并保留本窗口记录');
        validateVersion(data);
        s.notebook = structuredClone(data); s.version = data.version;
        s.savedEdit = s.edit;
        publish(s, { notebook: s.notebook, status: 'saved', error: '' });
      } catch (error) { check(s); fail(s, error); throw error; }
    });
    s.reloadTask = task;
    const release = () => { if (s.reloadTask === task) s.reloadTask = null; };
    task.then(release, release);
    return task;
  }

  return {
    setContext, update, flush, reload,
    getState: () => state,
    isDirty: () => dirty(session),
    deactivate() { generation++; session = null; },
  };
}
