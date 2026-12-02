import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, BookOpen, Bookmark, Check, Download, Highlighter, LoaderCircle, MoreHorizontal, Pencil, Plus, Settings2, X, Braces, Languages, PanelLeftClose, PanelLeftOpen, ListChecks, MapPin } from 'lucide-react';
import { api, downloadJSON } from './api.js';
import useNotebook from './useNotebook.js';
import { SAMPLE_ARTICLE } from '../shared/sample.mjs';
import ImportDialog from './components/ImportDialog.jsx';
import AISettings from './components/AISettings.jsx';
import CollectionDialog from './components/CollectionDialog.jsx';
import TeachingDialog from './components/TeachingDialog.jsx';
import Reader from './components/Reader.jsx';
import Modal from './components/Modal.jsx';
import Notebook from './components/Notebook.jsx';
import Questions from './components/Questions.jsx';
import ReadingLibrary from './components/Library.jsx';

const EMPTY_BODY = { meaning: '', dictionaryMeaning: '', examples: '', note: '', mainClause: '', modifiers: '', clauses: '', translation: '', grammarTag: '' };
const STATUS_LABELS = { loading: '正在读取', pending: '待保存', saving: '保存中', saved: '已保存到本机', error: '保存失败' };
const parseHash = () => {
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  return { id: params.get('article'), passage: params.get('passage') };
};

export default function App() {
  const [articles, setArticles] = useState([]), [article, setArticle] = useState(null), [passageId, setPassageId] = useState(null);
  const [workspaceMode, setWorkspaceMode] = useState(() => localStorage.getItem('reading-workspace-mode') === 'reading' ? 'reading' : 'exercise');
  const [activeQuestionId, setActiveQuestionId] = useState(null), [activeEvidenceId, setActiveEvidenceId] = useState(null);
  const [evidenceRebindId, setEvidenceRebindId] = useState(null);
  // Keep the previously selected notebook for compatibility; display mode never changes its storage key.
  const [notebookActor] = useState(() => localStorage.getItem('reading-actor') === 'student' ? 'student' : 'teacher');
  const [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [dialog, setDialog] = useState(null), [teaching, setTeaching] = useState(null), [activeId, setActiveId] = useState(null), [tab, setTab] = useState('terms');
  const [fontSize, setFontSize] = useState(21), [showNotes, setShowNotes] = useState(true);
  const [splitRatio, setSplitRatio] = useState(() => {
    const saved = Number(localStorage.getItem('reading-split-ratio'));
    return saved >= 30 && saved <= 75 ? saved : 62;
  });
  const [resizing, setResizing] = useState(false);
  const workspace = useRef(null), drag = useRef(null);
  const [libraryCollapsed, setLibraryCollapsed] = useState(() => localStorage.getItem('reading-library-collapsed') === 'true');
  const [aiConfigured, setAIConfigured] = useState(false), [rebindId, setRebindId] = useState(null);
  const [toast, setToast] = useState(''), [working, setWorking] = useState(false);
  const [pendingDelete, setPendingDelete] = useState(null), [noteSelectionVersion, setNoteSelectionVersion] = useState(0);
  const reader = useRef(null), questions = useRef(null), fileInput = useRef(null), toastTimer = useRef(null);
  const { notebook, update, flush, reload, status, error: saveError } = useNotebook(article?.id, notebookActor);
  const passage = article?.passages.find(p => p.id === passageId) || article?.passages[0];
  const notes = notebook?.annotations.filter(n => n.passageId === passage?.id) || [];
  const evidence = notebook?.evidence?.filter(n => n.passageId === passage?.id) || [];
  const currentQuestionId = passage?.questions.some(q => q.id === activeQuestionId) ? activeQuestionId : passage?.questions[0]?.id;
  const currentQuestion = passage?.questions.find(q => q.id === currentQuestionId);
  const collectionCount = notebook?.annotations.filter(n => n.type !== 'highlight').length || 0;
  const notify = message => { clearTimeout(toastTimer.current); setToast(message); toastTimer.current = setTimeout(() => setToast(''), 4500); };
  useEffect(() => {
    Promise.all([api('/api/articles'), api('/api/ai/status')]).then(([list, ai]) => {
      setArticles(list); setAIConfigured(ai.configured);
      const route = parseHash();
      const found = list.find(a => a.id === route.id);
      if (found) { setArticle(found); setPassageId(found.passages.find(p => p.id === route.passage)?.id || found.passages[0].id); }
    }).catch(e => setError(e.message)).finally(() => setLoading(false));
    return () => clearTimeout(toastTimer.current);
  }, []);
  useEffect(() => {
    if (loading) return;
    const params = new URLSearchParams();
    if (article) { params.set('article', article.id); if (passage) params.set('passage', passage.id); }
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${params.size ? `#${params}` : ''}`);
    document.title = article ? `${article.title} · 句读` : '句读 · 英语阅读工作台';
  }, [article?.id, passage?.id, loading]);
  useEffect(() => {
    setActiveQuestionId(null); setActiveEvidenceId(null); setEvidenceRebindId(null);
  }, [article?.id, passage?.id]);

  useEffect(() => { localStorage.setItem('reading-split-ratio', String(splitRatio)); }, [splitRatio]);
  const splitBounds = () => {
    const node = workspace.current;
    if (!node) return [30, 75];
    const styles = getComputedStyle(node);
    const width = node.clientWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight) - 14;
    const minimum = Math.min(45, 260 / width * 100);
    return [Math.max(30, minimum), Math.min(75, 100 - minimum)];
  };
  const resizeSplit = ratio => {
    const [min, max] = splitBounds();
    setSplitRatio(Math.max(min, Math.min(max, ratio)));
  };
  const startResize = event => {
    if (event.button !== 0 || window.matchMedia('(max-width: 760px)').matches) return;
    event.preventDefault();
    const styles = getComputedStyle(workspace.current), box = workspace.current.getBoundingClientRect();
    drag.current = { id: event.pointerId, left: box.left + parseFloat(styles.paddingLeft), width: workspace.current.clientWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight) - 14 };
    event.currentTarget.setPointerCapture(event.pointerId); setResizing(true);
  };
  const moveResize = event => {
    if (drag.current?.id === event.pointerId) resizeSplit((event.clientX - drag.current.left - 7) / drag.current.width * 100);
  };
  const endResize = event => {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null; setResizing(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const resizeByKey = event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const [min, max] = splitBounds();
    resizeSplit(event.key === 'Home' ? min : event.key === 'End' ? max : splitRatio + (event.key === 'ArrowLeft' ? -2 : 2));
  };

  const safeAction = async action => {
    try { await flush(); await action(); } catch (e) { notify(e.message || '操作未完成，请先处理保存错误。'); }
  };
  const openArticle = item => safeAction(() => { setArticle(item); setPassageId(item.passages[0].id); setActiveId(null); setRebindId(null); });
  const updateLibraryArticle = async (item, patch) => {
    await flush();
    try {
      const saved = await api(`/api/articles/${encodeURIComponent(item.id)}/library`, { method: 'PATCH', body: { ...patch, expectedRevision: item.revision, expectedLibraryVersion: item.library?.version ?? 0 } });
      setArticles(list => list.map(previous => previous.id === saved.id ? saved : previous));
      setArticle(current => current?.id === saved.id ? saved : current);
      notify(patch.archived === true ? '已存档，原文、批注和作答记录都已保留。' : patch.archived === false ? '已恢复到原分组。' : '目录已更新。');
      return saved;
    } catch (cause) {
      if (cause.status === 409) setArticles(await api('/api/articles'));
      throw cause;
    }
  };
  const deleteLibraryArticle = async item => {
    await flush();
    try {
      await api(`/api/articles/${encodeURIComponent(item.id)}?expectedRevision=${item.revision}&expectedLibraryVersion=${item.library?.version ?? 0}`, { method: 'DELETE' });
      setArticles(list => list.filter(previous => previous.id !== item.id));
      if (article?.id === item.id) {
        setArticle(null); setPassageId(null); setActiveId(null); setRebindId(null); setTeaching(null);
        setActiveEvidenceId(null); setEvidenceRebindId(null);
      }
      notify('已删除资料及对应的笔记、标注和作答记录。');
    } catch (cause) {
      if (cause.status === 409) setArticles(await api('/api/articles'));
      throw cause;
    }
  };
  const chooseMode = value => {
    setWorkspaceMode(value); setShowNotes(true);
    if (value !== workspaceMode) { setRebindId(null); setEvidenceRebindId(null); }
    localStorage.setItem('reading-workspace-mode', value);
  };
  const selectPassage = p => { setPassageId(p.id); setActiveId(null); setRebindId(null); reader.current?.paragraph(1); };
  const toggleLibrary = () => {
    const collapsed = !libraryCollapsed;
    setLibraryCollapsed(collapsed);
    localStorage.setItem('reading-library-collapsed', String(collapsed));
  };
  const importArticle = async input => {
    await flush();
    const edited = dialog === 'edit';
    const saved = await api(edited ? `/api/articles/${encodeURIComponent(article.id)}` : '/api/articles', { method: edited ? 'PUT' : 'POST', body: input });
    setArticles(list => edited ? list.map(a => a.id === saved.id ? saved : a) : [saved, ...list]);
    setArticle(saved); setPassageId(saved.passages[0].id); setDialog(null); setActiveId(null); setRebindId(null);
    notify(edited ? '已保存新版材料，旧笔记保留并标记为待关联。' : '材料已整理，开始阅读吧。');
  };
  const loadSample = async () => {
    setWorking(true);
    try {
      const existing = articles.find(a => a.source === '原创示例');
      if (existing) { await openArticle(existing); return; }
      const saved = await api('/api/articles', { method: 'POST', body: { ...SAMPLE_ARTICLE, source: '原创示例' } });
      const p = saved.passages[0], quote = p.paragraphs[1];
      const start = p.paragraphs[0].length;
      const note = { id: crypto.randomUUID(), passageId: p.id, type: 'sentence', quote, selectors: [{ quote, start, end: start + quote.length }], revision: saved.revision, paragraph: 2, body: { ...EMPTY_BODY, mainClause: 'The students shared their results with younger children.\n学生们与低年级的孩子分享了结果。', modifiers: 'who had designed … 修饰 The students；\nwho were learning … 修饰 younger children。', clauses: '第一层：who had designed a simple sensor（非限制性定语从句）。\n第二层：that measured … 修饰 sensor。\nhow much water remained … 是 measured 的宾语从句。\n末尾：why plants need … 是 learning 的宾语从句。', translation: '这些学生设计了一个简单的传感器，用来测量土壤中还剩多少水。他们把结果分享给正在学习植物为什么需要不同水量的低年级孩子。随后他们每天检查传感器，也触摸土壤，因为屏幕数字无法说明一切。', grammarTag: '定语从句 · 宾语从句', note: '人工编写的示例解析，不是 AI 生成结果。先找出 shared，再拆开两个 who 引导的修饰。' }, starred: true, review: { due: null, interval: 0 }, createdAt: new Date().toISOString() };
      await api(`/api/articles/${encodeURIComponent(saved.id)}/notebook?actor=${encodeURIComponent(notebookActor)}`, { method: 'PUT', body: { annotations: [note], answers: {}, excluded: {}, flags: [], submitted: [], version: 0 } });
      setArticles(list => [saved, ...list]); setArticle(saved); setPassageId(p.id); setTab('sentences'); setActiveId(note.id); chooseMode('reading'); notify('已打开原创示例。精读区有人工编写的拆解笔记，可切到答题开始练习。');
    } catch (e) { notify(e.message); } finally { setWorking(false); }
  };
  const locate = (note, scrollToText = true) => {
    if (!note) { setActiveId(null); return; }
    chooseMode('reading'); setActiveId(note.id); setNoteSelectionVersion(value => value + 1); setTab(note.type === 'sentence' ? 'sentences' : 'terms');
    if (note.revision !== article.revision) { notify('这是旧版笔记，请先重新关联原文。'); return; }
    if (note.passageId !== passage.id) setPassageId(note.passageId);
    if (scrollToText) requestAnimationFrame(() => reader.current?.locate(note.id));
  };
  const createNote = value => {
    if (rebindId) {
      update(n => ({ ...n, annotations: n.annotations.map(note => note.id === rebindId ? { ...note, ...value, id: note.id } : note) }));
      setActiveId(rebindId); setRebindId(null); notify('笔记已重新关联，原解释保留。');
    } else {
      const duplicate = notes.find(n => n.revision === value.revision && n.type === value.type && JSON.stringify(n.selectors) === JSON.stringify(value.selectors));
      if (duplicate) { locate(duplicate); return; }
      const note = { ...value, body: { ...EMPTY_BODY }, starred: false, review: { due: null, interval: 0 }, createdAt: new Date().toISOString() };
      update(n => ({ ...n, annotations: [...n.annotations, note] })); setActiveId(note.id);
    }
    setTab(value.type === 'sentence' ? 'sentences' : 'terms'); setShowNotes(true);
  };
  const changeNote = note => {
    update(n => ({ ...n, annotations: n.annotations.map(item => item.id === note.id ? note : item) }));
    if (activeId === note.id) setTab(note.type === 'sentence' ? 'sentences' : 'terms');
  };
  const deleteNote = note => setPendingDelete({ layer: 'reading', item: note });
  const confirmDeleteNote = note => {
    update(n => ({ ...n, annotations: n.annotations.filter(item => item.id !== note.id) }));
    if (activeId === note.id) setActiveId(null);
    if (rebindId === note.id) setRebindId(null);
    notify('已删除标注与笔记，原文标记同步移除。');
  };
  const locateEvidence = (item, scrollToText = true) => {
    if (!item) { setActiveEvidenceId(null); return; }
    if (item.revision !== article.revision) { notify('这是旧版依据，需要重新关联原文。'); return; }
    setActiveQuestionId(item.questionId); setActiveEvidenceId(item.id); setShowNotes(true);
    requestAnimationFrame(() => { if (scrollToText) reader.current?.locate(item.id); questions.current?.locate(item.questionId); });
  };
  const createEvidence = ({ type, ...value }) => {
    if (!passage.questions.some(q => q.id === value.questionId)) { notify('请先选择要关联的题目。'); return; }
    const duplicate = evidence.find(item => item.id !== evidenceRebindId && item.revision === value.revision && item.questionId === value.questionId && JSON.stringify(item.selectors) === JSON.stringify(value.selectors));
    if (duplicate && !evidenceRebindId) { locateEvidence(duplicate); return; }
    const item = { ...value, createdAt: new Date().toISOString() };
    if (evidenceRebindId) {
      update(n => ({ ...n, evidence: n.evidence.map(old => old.id === evidenceRebindId ? { ...old, ...value, id: old.id } : old) }));
      setActiveEvidenceId(evidenceRebindId); setEvidenceRebindId(null);
    } else {
      update(n => ({ ...n, evidence: [...(n.evidence || []), item] })); setActiveEvidenceId(item.id);
    }
    setActiveQuestionId(item.questionId); setShowNotes(true);
    requestAnimationFrame(() => questions.current?.locate(item.questionId));
    notify(`已保存为第 ${passage.questions.find(q => q.id === item.questionId).number} 题依据，与精读笔记分开保存。`);
  };
  const deleteEvidence = item => setPendingDelete({ layer: 'exercise', item });
  const confirmDeleteEvidence = item => {
    update(n => ({ ...n, evidence: n.evidence.filter(old => old.id !== item.id) }));
    if (activeEvidenceId === item.id) setActiveEvidenceId(null);
    if (evidenceRebindId === item.id) setEvidenceRebindId(null);
  };
  const backup = () => safeAction(async () => {
    try {
      const data = await api('/api/export');
      downloadJSON(data, `句读_完整备份_${new Date().toISOString().slice(0,10)}.json`);
      notify('已下载阅读资料、个人笔记与作答记录。');
    } catch (e) {
      if (e.status !== 413 || !article || !window.confirm('全部资料超过单文件 20MB 上限。改为备份当前文章的笔记与作答？其他文章可逐篇切换后备份。')) throw e;
      const data = await api(`/api/export?articleId=${encodeURIComponent(article.id)}`);
      downloadJSON(data, `句读_单篇备份_${article.id}.json`);
      notify('已下载当前文章的完整备份。');
    }
  });
  const restore = async event => {
    const file = event.target.files?.[0]; event.target.value = '';
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) { notify('备份文件超过 20MB 限制，请按篇分批恢复。'); return; }
    try {
      const data = JSON.parse(await file.text());
      if (!window.confirm('将导入此备份中的新文章。已存在的文章会跳过，不会覆盖。继续？')) return;
      await flush(); const result = await api('/api/import', { method: 'POST', body: data }); setArticles(await api('/api/articles')); notify(`已导入 ${result.imported} 篇资料，跳过 ${result.skipped} 篇重复资料。`);
    } catch (e) { notify(e.message || '备份格式不正确。'); }
  };
  const review = async (note, rating) => {
    const interval = rating === 'again' ? 0 : Math.min(365, Math.max(1, (note.review?.interval || 0) * 2));
    const due = new Date(Date.now() + (rating === 'again' ? 10 * 60 * 1000 : interval * 86400000)).toISOString();
    changeNote({ ...note, review: { interval, due } }); await flush(); notify(rating === 'again' ? '已安排 10 分钟后复习。' : `已安排 ${interval} 天后复习。`);
  };

  return <div className="app-shell">
    <a className="skip-link" href="#reading-area">跳到阅读正文</a>
    <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={restore} />
    <header className="app-header"><div className="header-brand"><button className="icon-btn library-toggle" onClick={toggleLibrary} aria-label={libraryCollapsed ? '展开资料栏' : '收起资料栏'} title={libraryCollapsed ? '展开资料栏' : '收起资料栏'} aria-expanded={!libraryCollapsed} aria-controls="reading-library">{libraryCollapsed ? <PanelLeftOpen size={19} /> : <PanelLeftClose size={19} />}</button><button className="brand" onClick={() => safeAction(() => { setArticle(null); setPassageId(null); })}><span className="brand-symbol"><BookOpen size={23} /></span><span className="brand-word">句读<span>READING STUDIO</span></span></button></div><div className="header-center"><span className="local-pill"><span className="status-dot" />本地学习空间</span></div><div className="header-actions"><button className="btn btn-ghost btn-sm" aria-label="AI 设置" onClick={() => setDialog('ai')}><Settings2 size={16} /><span>AI 设置</span></button><button className="btn btn-primary btn-sm" onClick={() => safeAction(() => setDialog('import'))}><Plus size={16} />导入阅读</button></div></header>
    <div className="app-body"><ReadingLibrary articles={articles} activeId={article?.id} collapsed={libraryCollapsed} loading={loading} onOpen={openArticle} onUpdate={updateLibraryArticle} onDelete={deleteLibraryArticle} onBackup={backup} onRestore={() => fileInput.current?.click()} />
    <main className={`main-area${article ? ' workspace-open' : ''}`} id="reading-area">
      {loading ? <div className="loading-state"><LoaderCircle className="spin" size={28} /><p>正在打开你的阅读空间…</p></div> : error ? <div className="empty-state"><h2>暂时无法连接本地服务</h2><p>{error}</p><button className="btn btn-primary" onClick={() => window.location.reload()}>重试</button></div> : !article ? <div className="welcome-page"><div className="welcome-top"><span className="eyebrow">LESS COPYING. MORE UNDERSTANDING.</span><h1>把一篇阅读，<br />变成你的学习工作台。</h1><p>粘贴材料，开始作答。把生词、短语和长难句的理解<br className="desktop-break" />留在原文旁边，读完便是一份属于你的积累。</p><div className="welcome-actions"><button className="btn btn-primary btn-large" onClick={() => setDialog('import')}><Plus size={19} />粘贴我的阅读</button><button className="btn btn-secondary btn-large" disabled={working} onClick={loadSample}>{working ? <LoaderCircle className="spin" size={17} /> : <ArrowRight size={17} />}体验一篇示例</button></div><span className="welcome-footnote">无需 Word · 无需注册 · 数据保存在本机</span></div><div className="welcome-preview"><div className="preview-top"><span className="preview-dots"><i /><i /><i /></span><span>READ · NOTE · UNDERSTAND</span><span className="chip">精读工作台</span></div><div className="preview-inner"><div className="preview-text"><span className="eyebrow">A GARDEN THAT TEACHES</span><h3>A small garden.<br />A bigger lesson.</h3><p>Useful technology does not replace <mark>careful observation</mark>; it helps people ask better questions.</p><div className="preview-answer"><span>A</span>Technology supports observation.<Check size={16} /></div></div><div className="preview-notes"><span className="preview-note-label"><Languages size={14} />词汇词组</span><div className="preview-note-card"><strong>careful observation</strong><p>仔细观察</p><small>保留语境，理解而非只背释义。</small></div><span className="preview-note-label"><Braces size={14} />长难句</span><div className="preview-note-card purple"><strong>先找主干，再拆修饰</strong><p>每一层解释，都能回到原文。</p></div></div></div></div><div className="welcome-features"><div><Highlighter size={20} /><h3>标记，就是笔记的起点</h3><p>原文与解释双向关联</p></div><div><ListChecks size={20} /><h3>原文和题目，并排看</h3><p>答题依据与精读笔记分层保存</p></div><div><Bookmark size={20} /><h3>读完，不再抄一遍</h3><p>笔记直接成为复习资料</p></div></div></div> : <>
      <div className="workspace-heading"><details className="material-details"><summary title="展开材料信息与工具"><h1 title={article.title}>{article.title}</h1><span className={`save-status ${status}`} role="status">{status === 'saving' ? <LoaderCircle size={12} className="spin" /> : status === 'saved' ? <Check size={12} /> : <span className="status-dot" />}{STATUS_LABELS[status]}</span></summary><div className="material-details-body"><div className="workspace-meta"><span>{article.level}</span><span>{article.passages.length} 篇阅读</span><span>{article.passages.reduce((n,p) => n+p.questions.length,0)} 道练习</span><span>版本 {article.revision}</span></div><div className="workspace-actions"><button className="btn btn-secondary btn-sm" onClick={() => safeAction(() => setDialog('edit'))}><Pencil size={14} />校对材料</button><button className="btn btn-secondary btn-sm" onClick={() => safeAction(() => setDialog('collection'))}><Bookmark size={14} />学习积累<span className="button-count">{collectionCount}</span></button></div></div></details></div>
      <div className="workspace-toolbar"><div className="passage-tabs" aria-label="切换阅读篇目">{article.passages.map((p,i) => <button className={passage.id === p.id ? 'active' : ''} key={p.id} onClick={() => selectPassage(p)}>{p.label || String.fromCharCode(65+i)}<span>篇</span></button>)}</div><div className="reading-controls"><details className="reader-options"><summary><MoreHorizontal size={16} />更多</summary><div><div className="font-control"><button aria-label="减小原文字号" disabled={fontSize <= 16} onClick={() => setFontSize(fontSize - 2)}>A−</button><span>{fontSize}</span><button aria-label="增大原文字号" disabled={fontSize >= 48} onClick={() => setFontSize(fontSize + 2)}>A+</button></div><button className="btn btn-ghost btn-sm" onClick={() => setShowNotes(!showNotes)}>{showNotes ? '收起右栏' : '展开右栏'}</button><button className="btn btn-ghost btn-sm" onClick={backup}>备份</button><button className="btn btn-ghost btn-sm" onClick={() => fileInput.current?.click()}>恢复</button></div></details></div></div>
      {saveError && <div className="save-error notice notice-warning" role="alert">{saveError}<button className="btn btn-secondary btn-sm" onClick={() => flush().catch(e => notify(e.message))}>重试保存</button><button className="btn btn-secondary btn-sm" onClick={() => downloadJSON(notebook, '句读_本窗口未保存记录.json')}>下载本窗口记录</button><button className="btn btn-ghost btn-sm" onClick={() => reload().catch(e => notify(e.message))}>重新加载</button></div>}
      {!notebook ? <div className="loading-state"><LoaderCircle className="spin" size={25} /><p>读取笔记与作答…</p></div> : <div ref={workspace} className={`workspace-grid ${!showNotes ? 'notes-hidden' : ''}${resizing ? ' is-resizing' : ''}`} style={{ '--reading-track': `${splitRatio}fr`, '--study-track': `${100 - splitRatio}fr` }}>
        <div className="reading-pane" id="reading-text-pane"><div className="reading-document">
          <div className="passage-heading"><span className="passage-label">阅读 {passage.label.replace(/^reading\s*/i, '')}</span><span className="muted">{passage.paragraphs.join(' ').split(/\s+/).length} 词 · {passage.paragraphs.length} 段</span></div>
          {passage.title && passage.title.trim() !== article.title.trim() && <h2 className="passage-title">{passage.title}</h2>}
          <details className="reading-guide"><summary>标注提示</summary><p className="reading-tip">{workspaceMode === 'exercise' ? <><MapPin size={14} />{currentQuestion ? `选中原文，保存为第 ${currentQuestion.number} 题依据。蓝色下划线仅属于答题层。` : '本篇无题目，切到精读记录词汇与长难句。'}</> : <><Highlighter size={14} />荧光笔保留底色，长难句默认纯划线。点击标注修改，右侧可删除。</>}</p></details>
          <Reader key={`${article.id}:${passage.id}`} ref={reader} passage={passage} revision={article.revision}
            layer={workspaceMode} notes={workspaceMode === 'exercise' ? evidence : notes}
            activeId={workspaceMode === 'exercise' ? activeEvidenceId : activeId} activeQuestionId={currentQuestionId}
            onQuestionChange={id => { setActiveQuestionId(id); questions.current?.locate(id); }} onCreate={workspaceMode === 'exercise' ? createEvidence : createNote}
            onSelect={item => workspaceMode === 'exercise' ? locateEvidence(item, false) : locate(item, false)} onChange={changeNote} fontSize={fontSize}
            rebindId={workspaceMode === 'exercise' ? evidenceRebindId : rebindId}
            onCancelRebind={() => { setRebindId(null); setEvidenceRebindId(null); }} />
          <div className="reading-end"><span /><BookOpen size={15} /><span /></div>
        </div></div>
        {showNotes && <div className="workspace-divider" role="separator" tabIndex={0} aria-label="调整正文与右栏比例" aria-orientation="vertical" aria-controls="reading-text-pane study-panel" aria-valuemin={30} aria-valuemax={75} aria-valuenow={Math.round(splitRatio)} aria-valuetext={`正文 ${Math.round(splitRatio)}%，右栏 ${Math.round(100 - splitRatio)}%`} title="拖动调整比例 · 双击恢复默认 · 方向键微调" onPointerDown={startResize} onPointerMove={moveResize} onPointerUp={endResize} onPointerCancel={endResize} onLostPointerCapture={endResize} onDoubleClick={() => resizeSplit(62)} onKeyDown={resizeByKey}><span /></div>}
        {showNotes && <div className="study-pane" id="study-panel">
          <div className="study-tabs" role="group" aria-label="右侧学习区">
            <button className={workspaceMode === 'exercise' ? 'active' : ''} aria-pressed={workspaceMode === 'exercise'} onClick={() => chooseMode('exercise')}><ListChecks size={15} />答题区</button>
            <button className={workspaceMode === 'reading' ? 'active' : ''} aria-pressed={workspaceMode === 'reading'} onClick={() => chooseMode('reading')}><BookOpen size={15} />精读笔记</button>
          </div>
          {workspaceMode === 'exercise' ? <Questions key={`${article.id}:${passage.id}`} ref={questions} passage={passage} revision={article.revision} notebook={notebook}
            activeQuestionId={currentQuestionId} onQuestionChange={setActiveQuestionId} onUpdate={update}
            onEvidence={number => reader.current?.paragraph(number)} onLocateEvidence={locateEvidence} onDeleteEvidence={deleteEvidence}
            onRebindEvidence={item => { setEvidenceRebindId(item.id); setActiveQuestionId(passage.questions.some(q => q.id === item.questionId) ? item.questionId : currentQuestionId); notify('重新选择原文并选择题号，替换旧版依据。'); }} />
            : <Notebook key={`${article.id}:${passage.id}`} article={article} passage={passage} notes={notes} activeId={activeId} selectionVersion={noteSelectionVersion} onSelect={locate} onChange={changeNote} onDelete={deleteNote} onTeach={setTeaching} onRebind={note => { setRebindId(note.id); notify('在原文中重新选择该词或句子。'); }} aiConfigured={aiConfigured} onAISettings={() => setDialog('ai')} tab={tab} onTabChange={setTab} />}
        </div>}
      </div>}
      </>}
    </main></div>
    {(dialog === 'import' || dialog === 'edit') && <ImportDialog onClose={() => setDialog(null)} onImport={importArticle} initialArticle={dialog === 'edit' ? article : null} />}
    {dialog === 'ai' && <AISettings onClose={() => setDialog(null)} onSaved={result => { setAIConfigured(result.configured); notify(result.configured ? 'AI 服务已配置，仅点击辅助解释时发送材料。' : '已清除 AI 配置。'); }} />}
    {dialog === 'collection' && article && <CollectionDialog article={article} notes={notebook?.annotations || []} onClose={() => setDialog(null)} onLocate={note => { setDialog(null); locate(note); }} onReview={review} />}
    {teaching && <TeachingDialog note={teaching} onClose={() => setTeaching(null)} />}
    {pendingDelete && <Modal title={pendingDelete.layer === 'reading' ? '删除这条标注？' : '删除这条答题依据？'} subtitle={pendingDelete.layer === 'reading' ? '原文标记和对应笔记将一起删除，答题依据不受影响。此操作不能撤销。' : '仅删除这条依据，作答与精读笔记不受影响。'} onClose={() => setPendingDelete(null)} footer={<><button className="btn btn-secondary" onClick={() => setPendingDelete(null)}>保留标注</button><button className="btn btn-secondary delete-note" onClick={() => { if (pendingDelete.layer === 'reading') confirmDeleteNote(pendingDelete.item); else confirmDeleteEvidence(pendingDelete.item); setPendingDelete(null); }}>确认删除</button></>}><blockquote className="delete-quote">{pendingDelete.item.quote}</blockquote></Modal>}
    {toast && <div className="toast" role="status"><Check size={16} />{toast}<button aria-label="关闭提示" onClick={() => setToast('')}><X size={14} /></button></div>}
  </div>;
}
