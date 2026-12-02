import express from 'express';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { articleInputSchema, articleSchema, articleLibraryPatchSchema, notebookSchema, actorSchema, backupSchema, emptyNotebook, validateNotebookAlignment } from '../shared/schema.mjs';
import { createAI, ApiError } from './ai.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const loopbacks = new Set(['localhost', '127.0.0.1', '[::1]']);
function authority(raw) {
  if (typeof raw !== 'string' || !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(raw)) return null;
  try { const u = new URL(`http://${raw}`); return { hostname: u.hostname.toLowerCase(), port: u.port || '80' }; } catch { return null; }
}
export function createApp({ dbPath = path.join(root, 'data', 'reading.sqlite'), env = process.env, aiRequest, serveStatic = true } = {}) {
  if (dbPath !== ':memory:') {
    mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
    chmodSync(path.dirname(dbPath), 0o700);
  }
  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') chmodSync(dbPath, 0o600);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS articles (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, document TEXT NOT NULL); CREATE TABLE IF NOT EXISTS notebooks (article_id TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE, actor TEXT NOT NULL, version INTEGER NOT NULL, document TEXT NOT NULL, PRIMARY KEY(article_id, actor));');
  const ai = createAI({ env, ...(aiRequest ? { request: aiRequest } : {}) });
  const app = express();
  app.disable('x-powered-by');
  app.locals.db = db;
  app.locals.close = () => db.close();
  app.use((req, res, next) => {
    const host = authority(req.headers.host);
    if (!host || !loopbacks.has(host.hostname)) return res.status(403).json({ error: '只允许本机访问（Host 不合法）' });
    if (req.headers.origin) {
      try {
        const origin = new URL(req.headers.origin);
        const originPort = origin.port || (origin.protocol === 'https:' ? '443' : '80');
        if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash || origin.hostname.toLowerCase() !== host.hostname || originPort !== host.port) throw new Error('origin');
      } catch { return res.status(403).json({ error: '请求来源不匹配，请通过本机同源页面访问' }); }
    }
    if (req.headers['sec-fetch-site'] === 'cross-site') return res.status(403).json({ error: '不允许跨站请求' });
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('Cross-Origin-Resource-Policy', 'same-origin');
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
    next();
  });
  app.use('/api', (req, res, next) => {
    if (['POST', 'PUT', 'PATCH'].includes(req.method) && !req.is('application/json')) return res.status(415).json({ error: '请求必须使用 application/json' });
    next();
  });
  app.use('/api/import', express.json({ limit: '20mb', strict: true }));
  app.use(express.json({ limit: '1mb', strict: true }));
  const getArticle = id => {
    const row = db.prepare('SELECT document FROM articles WHERE id = ?').get(id);
    if (!row) throw new ApiError(404, '文章不存在');
    return articleSchema.parse(JSON.parse(row.document));
  };
  const getNotebook = (id, actor) => {
    const row = db.prepare('SELECT document FROM notebooks WHERE article_id = ? AND actor = ?').get(id, actor);
    return row ? notebookSchema.parse(JSON.parse(row.document)) : emptyNotebook();
  };
  const transaction = action => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = action(); db.exec('COMMIT'); return result; } catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const validateReferences = (notebook, article, previous) => {
    validateNotebookAlignment(notebook, article);
    for (const collection of ['annotations', 'evidence']) {
      for (const note of notebook[collection]) {
        if (note.revision === article.revision) continue;
        const old = previous[collection].find(n => n.id === note.id);
        if (!old || old.revision !== note.revision || old.passageId !== note.passageId || old.questionId !== note.questionId || old.quote !== note.quote || old.paragraph !== note.paragraph || JSON.stringify(old.selectors) !== JSON.stringify(note.selectors)) {
          throw new ApiError(400, '过期笔记或依据只能保留原始引用，新增或修改选区请使用当前文章版本');
        }
      }
    }
    const questions = new Set(article.passages.flatMap(p => p.questions.map(q => q.id)));
    const passages = new Set(article.passages.map(p => p.id));
    // Old answer/flag IDs are retained on article edits; reference revision controls quote validity.
    if (notebook.submitted.some(id => !passages.has(id) && !previous.submitted.includes(id))) throw new ApiError(400, '提交的篇章不存在');
    const historical = new Set([...Object.keys(previous.answers), ...Object.keys(previous.excluded), ...previous.flags]);
    for (const key of [...Object.keys(notebook.answers), ...Object.keys(notebook.excluded), ...notebook.flags]) {
      if (!questions.has(key) && !historical.has(key)) throw new ApiError(400, '作答或标记引用了不存在的题目');
    }
  };
  app.get('/api/health', (_req, res) => res.json({ ok: true, aiConfigured: ai.status().configured }));
  app.get('/api/articles', (_req, res) => res.json(db.prepare('SELECT document FROM articles ORDER BY rowid DESC').all().map(r => articleSchema.parse(JSON.parse(r.document)))));
  app.post('/api/articles', (req, res) => {
    const input = articleInputSchema.parse(req.body), now = new Date().toISOString();
    const article = articleSchema.parse({ id: randomUUID(), ...input, revision: 1, createdAt: now, updatedAt: now });
    db.prepare('INSERT INTO articles (id, revision, document) VALUES (?, ?, ?)').run(article.id, 1, JSON.stringify(article));
    res.status(201).json(article);
  });
  app.get('/api/articles/:id', (req, res) => res.json(getArticle(req.params.id)));
  app.patch('/api/articles/:id/library', (req, res) => {
    const { expectedRevision, expectedLibraryVersion, title, ...changes } = articleLibraryPatchSchema.parse(req.body);
    const article = transaction(() => {
      const previous = getArticle(req.params.id);
      if (previous.revision !== expectedRevision || previous.library.version !== expectedLibraryVersion) throw new ApiError(409, '目录或材料已在其他窗口修改，请刷新目录后重试');
      const next = articleSchema.parse({ ...previous, ...(title === undefined ? {} : { title }), library: { ...previous.library, ...changes, version: previous.library.version + 1 }, updatedAt: new Date().toISOString() });
      db.prepare('UPDATE articles SET document = ? WHERE id = ?').run(JSON.stringify(next), next.id);
      return next;
    });
    res.json(article);
  });
  app.put('/api/articles/:id', (req, res) => {
    const expectedRevision = z.number().int().min(1).parse(req.body?.expectedRevision);
    const input = articleInputSchema.parse(req.body);
    const expectedLibraryVersion = z.number().int().nonnegative().optional().parse(req.body?.expectedLibraryVersion);
    const article = transaction(() => {
      const previous = getArticle(req.params.id);
      if (previous.revision !== expectedRevision || (expectedLibraryVersion !== undefined && previous.library.version !== expectedLibraryVersion)) throw new ApiError(409, '文章或目录已被修改，请重新加载后校对');
      const next = { ...previous, ...input, revision: previous.revision + 1, updatedAt: new Date().toISOString() };
      db.prepare('UPDATE articles SET revision = ?, document = ? WHERE id = ? AND revision = ?').run(next.revision, JSON.stringify(next), next.id, expectedRevision);
      return next;
    });
    res.json(article);
  });
  app.delete('/api/articles/:id', (req, res) => {
    const expectedRevision = z.coerce.number().int().min(1).optional().parse(req.query.expectedRevision);
    const expectedLibraryVersion = z.coerce.number().int().nonnegative().optional().parse(req.query.expectedLibraryVersion);
    transaction(() => {
      const previous = getArticle(req.params.id);
      if ((expectedRevision !== undefined && previous.revision !== expectedRevision) || (expectedLibraryVersion !== undefined && previous.library.version !== expectedLibraryVersion)) throw new ApiError(409, '材料已在其他窗口修改，请刷新目录后再确认删除');
      db.prepare('DELETE FROM articles WHERE id = ?').run(req.params.id);
    });
    res.json({ ok: true });
  });
  app.get('/api/articles/:id/notebook', (req, res) => {
    getArticle(req.params.id); const actor = actorSchema.parse(req.query.actor);
    res.json(getNotebook(req.params.id, actor));
  });
  app.put('/api/articles/:id/notebook', (req, res) => {
    const actor = actorSchema.parse(req.query.actor);
    // PUT must explicitly supply a version even though defaults are useful on GET.
    z.number().int().nonnegative().parse(req.body?.version);
    const notebook = notebookSchema.parse(req.body);
    const next = transaction(() => {
      const article = getArticle(req.params.id), previous = getNotebook(article.id, actor);
      if (previous.version !== notebook.version) throw new ApiError(409, '笔记已在其他窗口更新，请重新加载后再保存');
      try { validateReferences(notebook, article, previous); } catch (e) { throw new ApiError(400, e.message); }
      const saved = { ...notebook, version: notebook.version + 1 };
      db.prepare('INSERT INTO notebooks (article_id, actor, version, document) VALUES (?, ?, ?, ?) ON CONFLICT(article_id, actor) DO UPDATE SET version = excluded.version, document = excluded.document').run(article.id, actor, saved.version, JSON.stringify(saved));
      return saved;
    });
    res.json(next);
  });
  app.get('/api/export', (req, res) => {
    const articleId = z.string().min(1).max(200).optional().parse(req.query.articleId);
    const articles = [], notebooks = [];
    let bytes = Buffer.byteLength('{"schemaVersion":1,"articles":[],"notebooks":[]}');
    const append = (items, record) => {
      const json = JSON.stringify(record);
      bytes += Buffer.byteLength(json) + (items.length ? 1 : 0);
      if (bytes > 20 * 1024 * 1024) throw new ApiError(413, '备份超过 20MB 限制，请分批导出（使用 /api/export?articleId=... 按文章导出）；若单篇仍超限，请先拆分文章或减少笔记');
      items.push(json);
    };
    if (articleId !== undefined) {
      append(articles, getArticle(articleId));
      for (const actor of actorSchema.options) append(notebooks, { articleId, actor, ...getNotebook(articleId, actor) });
    } else {
      // Iterate and stop at the byte bound instead of loading the entire database backup.
      for (const row of db.prepare('SELECT document FROM articles').iterate()) append(articles, articleSchema.parse(JSON.parse(row.document)));
      for (const row of db.prepare('SELECT article_id, actor, document FROM notebooks').iterate()) append(notebooks, { articleId: row.article_id, actor: row.actor, ...notebookSchema.parse(JSON.parse(row.document)) });
    }
    res.set('Content-Disposition', 'attachment; filename="reading-studio-backup.json"');
    res.type('json').send(`{"schemaVersion":1,"articles":[${articles.join(',')}],"notebooks":[${notebooks.join(',')}]}`);
  });
  app.post('/api/import', (req, res) => {
    const backup = backupSchema.parse(req.body), ids = new Set(), notebookIds = new Set();
    for (const article of backup.articles) {
      if (ids.has(article.id)) throw new ApiError(400, '备份中存在重复文章 ID'); ids.add(article.id);
    }
    for (const record of backup.notebooks) {
      const key = JSON.stringify([record.articleId, record.actor]);
      if (notebookIds.has(key)) throw new ApiError(400, '备份中存在重复身份笔记'); notebookIds.add(key);
      const article = backup.articles.find(a => a.id === record.articleId);
      if (!article) throw new ApiError(400, '备份笔记缺少对应文章');
      const normalized = notebookSchema.parse(record);
      try { validateNotebookAlignment(normalized, article); } catch (e) { throw new ApiError(400, e.message); }
    }
    const result = transaction(() => {
      let imported = 0, importedNotebooks = 0, skipped = 0; const inserted = new Set();
      for (const article of backup.articles) {
        if (db.prepare('SELECT id FROM articles WHERE id = ?').get(article.id)) { skipped++; continue; }
        db.prepare('INSERT INTO articles (id, revision, document) VALUES (?, ?, ?)').run(article.id, article.revision, JSON.stringify(articleSchema.parse(article)));
        inserted.add(article.id); imported++;
      }
      for (const record of backup.notebooks) {
        if (!inserted.has(record.articleId)) continue;
        const notebook = notebookSchema.parse(record);
        db.prepare('INSERT INTO notebooks (article_id, actor, version, document) VALUES (?, ?, ?, ?)').run(record.articleId, record.actor, notebook.version, JSON.stringify(notebook)); importedNotebooks++;
      }
      return { imported, importedNotebooks, skipped };
    });
    res.json(result);
  });
  app.get('/api/ai/status', (_req, res) => res.json(ai.status()));
  app.post('/api/ai/config', async (req, res) => res.json(await ai.configure(req.body)));
  app.delete('/api/ai/config', (_req, res) => res.json(ai.clear()));
  app.post('/api/ai/test', async (_req, res) => res.json(await ai.test()));
  app.post('/api/ai/analyze', async (req, res) => res.json(await ai.analyze(req.body)));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'API 不存在' }));
  const dist = path.join(root, 'dist');
  if (serveStatic && existsSync(path.join(dist, 'index.html'))) {
    app.use(express.static(dist));
    app.get('/{*path}', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  } else app.get('/', (_req, res) => res.status(200).type('text').send('阅读工作室 API 已就绪。开发时请打开 Vite 前端。'));
  app.use((error, req, res, _next) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: '数据格式不正确，请检查输入', details: error.issues.map(i => ({ path: i.path.join('.'), message: i.message })) });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: /^\/api\/import(?:\/|$)/i.test(req.path) ? '备份超过 20MB 限制，请分批导入' : '请求超过 1MB 限制' });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: '请求 JSON 格式不正确' });
    res.status(error instanceof ApiError ? error.status : 500).json({ error: error instanceof ApiError ? error.message : '本地服务处理失败，请稍后重试' });
  });
  return app;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const envFile = path.join(root, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const port = Number(process.env.PORT || 3188);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须为 1–65535');
  const app = createApp();
  const server = app.listen(port, '127.0.0.1', () => console.log(`Reading Studio API: http://127.0.0.1:${port}`));
  const shutdown = () => server.close(() => { app.locals.close(); process.exit(0); });
  process.once('SIGINT', shutdown); process.once('SIGTERM', shutdown);
}
