import React, { useId, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Download, Eye, MapPin, Printer, RotateCcw, Star } from 'lucide-react';
import Modal from './Modal.jsx';

const TYPES = new Set(['word', 'phrase', 'sentence']);
const TYPE_LABELS = { word: '词汇', phrase: '词组', sentence: '长难句' };
const DETAIL_FIELDS = [
  ['meaning', '语境义'], ['dictionaryMeaning', '常见释义'], ['examples', '例句'], ['translation', '翻译'], ['mainClause', '主干'],
  ['modifiers', '修饰成分'], ['clauses', '从句'], ['grammarTag', '语法标签'], ['note', '笔记'],
];
const TABS = [{ id: 'terms', label: '词汇词组' }, { id: 'sentences', label: '长难句' }, { id: 'cards', label: '复习卡' }];

function text(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join('；');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function sourceOf(article, note) {
  const passage = article?.passages?.find((item) => item.id === note.passageId);
  const stale = note.revision !== article?.revision;
  const hasParagraph = Number.isInteger(note.paragraph) && note.paragraph >= 1;
  const paragraph = !stale && hasParagraph ? passage?.paragraphs?.[note.paragraph - 1] : null;
  return {
    label: passage?.label || passage?.title || '未知篇目',
    location: `${passage?.label || passage?.title || '未知篇目'}${hasParagraph ? ` · 第 ${note.paragraph} 段` : ''}${stale ? ' · 旧版需重新关联（仅保留摘录）' : ''}`,
    original: text(paragraph) || text(note.quote),
    stale,
  };
}

function csvCell(value) {
  const raw = text(value);
  // Spreadsheet engines may ignore leading whitespace and control characters.
  const safe = /^[\s\u0000-\u001f\u007f]*[=+\-@]/.test(raw) || /^[\t\r\n]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

function filename(title) {
  return (title || '阅读收藏').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 100);
}

function download(content, mime, name) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatDate(value) {
  if (!value) return '未安排';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '未安排' : date.toLocaleDateString('zh-CN');
}

function NoteDetails({ note }) {
  const fields = DETAIL_FIELDS.filter(([key]) => text(note.body?.[key]));
  return fields.length ? <dl>{fields.map(([key, label]) => <React.Fragment key={key}><dt className="muted">{label}</dt><dd>{text(note.body[key])}</dd></React.Fragment>)}</dl> : <p className="muted">尚未填写释义或解析，可返回原文补充笔记。</p>;
}

function printCollection(article, notes, scopeLabel) {
  const popup = window.open('about:blank', '_blank');
  if (!popup) throw new Error('打印窗口被浏览器拦截，请允许此站点打开弹窗后重试。');
  try {
    popup.opener = null;
    const doc = popup.document;
    doc.documentElement.lang = 'zh-CN';
    doc.title = `${article?.title || '阅读材料'} · 收藏`;
    const style = doc.createElement('style');
    style.textContent = 'body{font:14px/1.65 system-ui,sans-serif;color:#172027;margin:32px}h1{font-size:24px}h2{font-size:18px;white-space:pre-wrap}p,dd,td{white-space:pre-wrap;overflow-wrap:anywhere}article{margin:24px 0;break-inside:avoid;border-top:1px solid #ccc;padding-top:16px}table{width:100%;border-collapse:collapse}th,td{text-align:left;vertical-align:top;border:1px solid #ccc;padding:8px}th{width:100px;background:#f5f5f5}button{padding:8px 16px;font:inherit;cursor:pointer}.muted{color:#56616b}@media print{body{margin:0}button{display:none}@page{margin:18mm}}';
    doc.head.append(style);
    const append = (parent, tag, content, className) => {
      const node = doc.createElement(tag);
      node.textContent = content;
      if (className) node.className = className;
      parent.append(node);
      return node;
    };
    append(doc.body, 'h1', `${article?.title || '阅读材料'} · 学习收藏`);
    append(doc.body, 'p', `${scopeLabel} · 共 ${notes.length} 条 · ${new Date().toLocaleDateString('zh-CN')}`, 'muted');
    const printButton = append(doc.body, 'button', '打印 / 保存为 PDF');
    printButton.type = 'button';
    printButton.addEventListener('click', () => { popup.focus(); popup.print(); });
    notes.forEach((note, index) => {
      const source = sourceOf(article, note);
      const section = doc.createElement('article');
      doc.body.append(section);
      append(section, 'h2', `${index + 1}. ${text(note.quote)}`);
      append(section, 'p', `${TYPE_LABELS[note.type]} · ${source.location}${note.starred ? ' · 已星标' : ''}`, 'muted');
      const table = doc.createElement('table');
      const tbody = doc.createElement('tbody');
      table.append(tbody);
      section.append(table);
      const rows = [['原文', source.original], ...DETAIL_FIELDS.map(([key, label]) => [label, text(note.body?.[key])]).filter(([, value]) => value)];
      rows.forEach(([label, value]) => {
        const row = doc.createElement('tr');
        const heading = append(row, 'th', label);
        heading.scope = 'row';
        append(row, 'td', value);
        tbody.append(row);
      });
    });
    popup.focus();
    // Real browser printing, with a persistent button available if cancelled.
    popup.print();
  } catch (cause) {
    popup.close();
    throw cause;
  }
}

export default function CollectionDialog({ article, notes, onClose, onLocate, onReview }) {
  const id = useId();
  const [tab, setTab] = useState('terms');
  const [starredOnly, setStarredOnly] = useState(false);
  const [passageId, setPassageId] = useState('');
  const [cardIndex, setCardIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [reviewBusy, setReviewBusy] = useState(false);
  const reviewPending = useRef(false);
  const collection = useMemo(() => (notes || []).filter((note) => TYPES.has(note.type)), [notes]);
  const filtered = useMemo(() => collection.filter((note) => (!starredOnly || note.starred) && (!passageId || note.passageId === passageId)), [collection, starredOnly, passageId]);
  const visible = filtered.filter((note) => tab === 'cards' || (tab === 'sentences' ? note.type === 'sentence' : note.type !== 'sentence'));
  const safeCardIndex = Math.min(cardIndex, Math.max(0, visible.length - 1));
  const selected = visible[safeCardIndex];
  const counts = {
    terms: filtered.filter((note) => note.type !== 'sentence').length,
    sentences: filtered.filter((note) => note.type === 'sentence').length,
    cards: filtered.length,
  };
  const scopeLabel = `${TABS.find((item) => item.id === tab).label}${starredOnly ? ' · 仅星标' : ''}${passageId ? ` · ${article?.passages?.find((item) => item.id === passageId)?.label || '所选篇目'}` : ' · 全部篇目'}`;
  const resetCard = () => { setCardIndex(0); setRevealed(false); setError(''); setMessage(''); };
  const exportData = (kind) => {
    setError('');
    setMessage('');
    try {
      if (kind === 'json') {
        download(JSON.stringify({ title: article?.title || '', exportedAt: new Date().toISOString(), scope: scopeLabel, notes: visible.map((note) => ({ ...note, original: sourceOf(article, note).original, sourceLabel: sourceOf(article, note).location })) }, null, 2), 'application/json;charset=utf-8', `${filename(article?.title)}_收藏.json`);
      } else {
        const rows = [
          ['类型', '摘录', '篇目', '段落', '原句', '语境义', '常见释义', '例句', '笔记', '主干', '修饰成分', '从句', '翻译', '语法标签', '星标', '复习日期', '复习间隔', '创建时间', '版本状态'],
          ...visible.map((note) => {
            const source = sourceOf(article, note);
            return [TYPE_LABELS[note.type], note.quote, source.label, Number.isInteger(note.paragraph) && note.paragraph >= 1 ? note.paragraph : '', source.original, note.body?.meaning, note.body?.dictionaryMeaning, note.body?.examples, note.body?.note, note.body?.mainClause, note.body?.modifiers, note.body?.clauses, note.body?.translation, note.body?.grammarTag, note.starred ? '是' : '否', note.review?.due || '', note.review?.interval ?? '', note.createdAt || '', source.stale ? '旧版需重新关联（仅保留摘录）' : '当前版本'];
          }),
        ];
        download(`\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}`, 'text/csv;charset=utf-8', `${filename(article?.title)}_收藏.csv`);
      }
      setMessage(`已生成当前筛选的 ${visible.length} 条收藏${kind === 'json' ? ' JSON' : ' CSV'}文件。`);
    } catch (cause) {
      setError(cause.message || '导出失败，请检查浏览器下载权限后重试。');
    }
  };
  const moveCard = (next) => { setCardIndex(next); setRevealed(false); setMessage(''); };
  const reviewCard = async (rating) => {
    if (!onReview || !selected || !revealed || reviewPending.current) return;
    reviewPending.current = true;
    setReviewBusy(true);
    setError('');
    setMessage('');
    try {
      await onReview(selected, rating);
      setMessage(rating === 'again' ? '已记录：还不熟。' : '已记录：记住了。');
      setRevealed(false);
    } catch (cause) {
      setError(cause?.message || '复习记录保存失败，请重试。');
    } finally {
      reviewPending.current = false;
      setReviewBusy(false);
    }
  };

  return (
    <Modal title="学习收藏" subtitle={`${article?.title || '当前阅读材料'} · 共 ${collection.length} 条收藏（不含高亮）`} onClose={onClose} wide footer={
      <>
        <span className="muted">导出与打印仅包含当前标签和筛选结果，共 {visible.length} 条</span>
        <button type="button" className="btn btn-secondary btn-sm" disabled={!visible.length} onClick={() => exportData('csv')}><Download size={16} aria-hidden="true" />导出 CSV</button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={!visible.length} onClick={() => exportData('json')}>导出 JSON</button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={!visible.length} onClick={() => {
          setError(''); setMessage('');
          try { printCollection(article, visible, scopeLabel); } catch (cause) { setError(cause.message || '无法打开打印窗口，请重试。'); }
        }}><Printer size={16} aria-hidden="true" />打印</button>
        <button type="button" className="btn btn-primary" onClick={onClose}>完成</button>
      </>
    }>
      <div className="tabs" role="tablist" aria-label="收藏类型">
        {TABS.map((item, index) => <button type="button" key={item.id} id={`${id}-tab-${item.id}`} role="tab" aria-selected={tab === item.id} aria-controls={`${id}-panel`} tabIndex={tab === item.id ? 0 : -1} className={`tab${tab === item.id ? ' active' : ''}`} onClick={() => { setTab(item.id); resetCard(); }} onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? TABS.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length;
          setTab(TABS[next].id); resetCard(); document.getElementById(`${id}-tab-${TABS[next].id}`)?.focus();
        }}>{item.label}<span className="chip">{counts[item.id]}</span></button>)}
      </div>
      <div className="collection-filters">
        <label className="field" htmlFor={`${id}-passage`}><span className="field-label">篇目</span><select className="select" id={`${id}-passage`} value={passageId} onChange={(event) => { setPassageId(event.target.value); resetCard(); }}><option value="">全部篇目</option>{article?.passages?.map((passage, index) => <option key={passage.id} value={passage.id}>{passage.label || passage.title || `第 ${index + 1} 篇`}</option>)}</select></label>
        <label className="field" htmlFor={`${id}-starred`}><span className="field-label">星标筛选</span><select className="select" id={`${id}-starred`} value={starredOnly ? 'starred' : 'all'} onChange={(event) => { setStarredOnly(event.target.value === 'starred'); resetCard(); }}><option value="all">全部收藏</option><option value="starred">仅星标</option></select></label>
      </div>
      {error && <p className="notice notice-warning" role="alert">{error}</p>}
      {message && <p className="notice notice-success" role="status">{message}</p>}
      <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-tab-${tab}`}>
        {!visible.length ? <div className="empty-state"><h3>{collection.length ? '当前筛选下没有收藏' : '还没有学习收藏'}</h3><p className="muted">{collection.length ? '尝试切换标签、篇目或星标筛选。' : '在原文中选中词汇、词组或句子并保存笔记后，可在这里整理和复习。普通高亮不计入收藏。'}</p></div> : tab === 'cards' ? <>
          <p className="notice notice-warning">{onReview ? '点击查看答案，自行核对后选择“还不熟”或“记住了”，由主应用保存复习记录并更新计划。' : '手动翻卡复习：点击查看答案，自行核对后切换下一张。不会自动评分或修改复习计划。'}</p>
          <article className="flashcard card" key={selected.id}>
            <div className="eyebrow" aria-live="polite">第 {safeCardIndex + 1} / {visible.length} 张 · {TYPE_LABELS[selected.type]}{selected.starred ? ' · 已星标' : ''}</div>
            <h3>{text(selected.quote)}</h3>
            <p className="muted">{sourceOf(article, selected).location}</p>
            <blockquote>{sourceOf(article, selected).original}</blockquote>
            {selected.review?.due && <p className="muted">已有复习记录：{formatDate(selected.review.due)}{!onReview && '（仅展示）'}</p>}
            <button type="button" className="btn btn-primary" disabled={reviewBusy} aria-expanded={revealed} aria-controls={`${id}-answer`} onClick={() => setRevealed((value) => !value)}><Eye size={16} aria-hidden="true" />{revealed ? '收起答案' : '查看答案'}</button>
            {revealed && <div id={`${id}-answer`}><NoteDetails note={selected} /></div>}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onLocate(selected)}><MapPin size={14} aria-hidden="true" />定位原文</button>
            {revealed && onReview && <div className="collection-pagination" aria-busy={reviewBusy}>
              <button type="button" className="btn btn-secondary" disabled={reviewBusy} onClick={() => reviewCard('again')}>还不熟</button>
              <button type="button" className="btn btn-primary" disabled={reviewBusy} onClick={() => reviewCard('good')}>记住了</button>
              {reviewBusy && <span className="muted" role="status">正在保存复习记录…</span>}
            </div>}
          </article>
          <div className="collection-pagination">
            <button type="button" className="btn btn-secondary" disabled={reviewBusy || safeCardIndex === 0} onClick={() => moveCard(safeCardIndex - 1)}><ArrowLeft size={16} aria-hidden="true" />上一张</button>
            <button type="button" className="btn btn-ghost" disabled={reviewBusy} onClick={() => moveCard(0)}><RotateCcw size={16} aria-hidden="true" />从头复习</button>
            <button type="button" className="btn btn-secondary" disabled={reviewBusy || safeCardIndex === visible.length - 1} onClick={() => moveCard(safeCardIndex + 1)}>下一张<ArrowRight size={16} aria-hidden="true" /></button>
          </div>
        </> : <div className="collection-list">{visible.map((note) => {
          const source = sourceOf(article, note);
          return <article key={note.id} className="collection-item card">
            <div className="eyebrow"><span className="chip">{TYPE_LABELS[note.type]}</span>{note.starred && <span className="chip"><Star size={14} aria-hidden="true" />已星标</span>}</div>
            <h3>{text(note.quote)}</h3>
            <p className="muted">{source.location}</p>
            <blockquote>{source.original}</blockquote>
            <NoteDetails note={note} />
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onLocate(note)}><MapPin size={14} aria-hidden="true" />定位原文</button>
          </article>;
        })}</div>}
      </div>
    </Modal>
  );
}
