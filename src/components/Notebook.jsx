import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, Braces, ChevronDown, ChevronUp, Highlighter, MapPin, Search, Sparkles, Star, Trash2, Unlink, Play, Languages } from 'lucide-react';
import { api } from '../api.js';
import { ANNOTATION_COLORS, annotationAppearance, mergeAnalysisBody } from '../../shared/schema.mjs';

export default function Notebook({ article, passage, notes, activeId, selectionVersion, onSelect, onChange, onDelete, onTeach, onRebind, aiConfigured, onAISettings, tab, onTabChange }) {
  const [filter, setFilter] = useState('all'), [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState(null), [error, setError] = useState(null), [feedback, setFeedback] = useState(null);
  const latest = useRef({ notes, revision: article.revision, onChange });
  const requestToken = useRef(0), scroll = useRef(null);
  useEffect(() => {
    const container = scroll.current, card = container?.querySelector('.note-card.active');
    if (card && container) container.scrollTo({ top: container.scrollTop + card.getBoundingClientRect().top - container.getBoundingClientRect().top - 8, behavior: 'smooth' });
  }, [activeId, tab, filter, search, selectionVersion]);
  useEffect(() => { if (activeId) { setSearch(''); setFilter('all'); } }, [activeId, tab, selectionVersion]);
  latest.current = { notes, revision: article.revision, onChange };
  const fingerprint = note => JSON.stringify([article.id, article.revision, note.id, note.revision, note.quote, note.type, note.selectors]);
  useEffect(() => { setFilter('all'); setError(null); setFeedback(null); }, [tab]);
  useEffect(() => () => { requestToken.current++; }, []);
  const counts = { terms: notes.filter(n => ['word', 'phrase'].includes(n.type)).length, sentences: notes.filter(n => n.type === 'sentence').length };
  const visible = notes.filter(n => (tab === 'sentences' ? n.type === 'sentence' : n.type !== 'sentence') && (filter === 'all' || (filter === 'starred' ? n.starred : n.type === filter)) && `${n.quote} ${n.body.meaning} ${n.body.dictionaryMeaning || ''} ${n.body.examples || ''} ${n.body.note}`.toLowerCase().includes(search.toLowerCase()));
  const updateBody = (note, key, value) => onChange({ ...note, body: { ...note.body, [key]: value } });
  const analyze = async note => {
    if (busyId) return;
    if (note.revision !== article.revision) { setError({ id: note.id, message: '请先重新关联当前原文，再使用 AI 辅助。' }); return; }
    if (!aiConfigured) { onAISettings(); return; }
    const token = ++requestToken.current, origin = fingerprint(note), originalBody = { ...note.body };
    const analysisType = note.type === 'highlight' ? (note.quote.trim().split(/\s+/).length > 1 ? 'phrase' : 'word') : note.type;
    setBusyId(note.id); setError(null); setFeedback(null);
    try {
      const result = await api('/api/ai/analyze', { method: 'POST', body: { text: note.quote, context: passage.paragraphs.join('\n\n'), type: analysisType, level: article.level } });
      const current = latest.current.notes.find(n => n.id === note.id);
      if (token !== requestToken.current) return;
      if (!current || latest.current.revision !== article.revision || fingerprint(current) !== origin) { setError({ id: note.id, message: '原文或笔记引用已变化，本次 AI 结果未填入。请重新分析。' }); return; }
      const { body, preserved } = mergeAnalysisBody(current.body, originalBody, result.body, analysisType);
      latest.current.onChange({ ...current, type: analysisType, body });
      setFeedback({ id: note.id, message: preserved.length ? 'AI 已填入未修改的字段；生成期间的手动编辑已保留。' : 'AI 已填入批注，可直接修改。内容请复核。' });
    } catch (e) { if (token === requestToken.current) setError({ id: note.id, message: e.message }); } finally { if (token === requestToken.current) setBusyId(null); }
  };
  const renderField = (note, key, label, placeholder, rows = 2) => <label className="field" key={key}><span className="field-label">{label}</span><textarea className="textarea note-input" rows={rows} value={note.body[key] ?? ''} placeholder={placeholder} onChange={e => updateBody(note, key, e.target.value)} /></label>;
  return <aside className="notebook-pane" aria-label="分类学习笔记">
    <div className="notebook-heading"><h2>精读笔记</h2><BookOpen size={18} /></div>
    <div className="tabs notebook-tabs" role="tablist" aria-label="笔记分类">
      <button className={`tab ${tab === 'terms' ? 'active' : ''}`} role="tab" aria-selected={tab === 'terms'} onClick={() => onTabChange('terms')}><Languages size={15} />词汇词组<span>{counts.terms}</span></button>
      <button className={`tab ${tab === 'sentences' ? 'active' : ''}`} role="tab" aria-selected={tab === 'sentences'} onClick={() => onTabChange('sentences')}><Braces size={15} />长难句<span>{counts.sentences}</span></button>
    </div>
    <div className="note-filters"><label className="note-search"><Search size={14} /><input aria-label="搜索笔记" value={search} onChange={e => setSearch(e.target.value)} placeholder="搜索本篇笔记" /></label><select aria-label="筛选笔记类型" value={filter} onChange={e => setFilter(e.target.value)}><option value="all">全部</option>{tab === 'terms' && <><option value="word">生词</option><option value="phrase">词组</option><option value="highlight">仅高亮</option></>}<option value="starred">星标</option></select></div>
    <div className="notebook-scroll" ref={scroll}>
      {!notes.length && <div className="notes-empty"><div className="notes-empty-icon"><Highlighter size={24} /></div><h3>从一个词、一句话开始</h3><p>在左侧原文选中文字，<br />添加释义，或拆解一个长难句。</p><div className="empty-example"><span>选中原文</span><span>→</span><span>写下理解</span><span>→</span><span>留下积累</span></div></div>}
      {notes.length > 0 && !visible.length && <div className="empty-state"><h3>这个分类里还没有笔记</h3><p className="muted">试试切换分类或筛选条件。</p></div>}
      {visible.map(note => {
        const open = activeId === note.id, stale = note.revision !== article.revision;
        const appearance = annotationAppearance(note);
        return <section className={`note-card ${open ? 'active' : ''} type-${note.type}`} key={note.id} data-note-id={note.id} style={{ borderLeftColor: ANNOTATION_COLORS[appearance.color].value }}>
          <div className="note-card-top"><span className={`note-type type-${note.type}`}>{({ word: '生词', phrase: '词组', sentence: '长难句', highlight: '高亮' })[note.type]}</span><span className="muted note-location">{stale ? '旧版 · 待关联' : note.paragraph ? `¶ ${note.paragraph}` : '跨段摘录'}</span><button className="icon-btn star-btn" aria-label={note.starred ? '取消星标' : '星标笔记'} aria-pressed={Boolean(note.starred)} onClick={() => onChange({ ...note, starred: !note.starred })}><Star size={15} fill={note.starred ? 'currentColor' : 'none'} /></button><button className="icon-btn delete-note" aria-label="删除这条标注和笔记" title="删除这条标注和笔记" onClick={() => onDelete(note)}><Trash2 size={15} /></button></div>
          <button className="note-quote" onClick={() => onSelect(open ? null : note)} aria-expanded={open}><span>{note.quote}</span>{open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}</button>
          {!open && <p className="note-preview">{note.body.meaning || note.body.mainClause || note.body.note || '点击补充解释与笔记'}</p>}
          {open && <div className="note-editor">
            {stale && <div className="notice notice-warning">正文已更新，此笔记不会挂到新版原文。<button className="btn btn-secondary btn-sm" onClick={() => onRebind(note)}><Unlink size={13} />重新关联</button></div>}
            <div className="note-edit-actions">
              <button className="btn btn-primary btn-sm ai-btn" disabled={Boolean(busyId) || stale} onClick={() => analyze(note)}><Sparkles size={14} />{busyId === note.id ? '生成中…' : 'AI 辅助'}</button>
              <details className="note-settings">
                <summary>标注设置</summary>
                <div className="note-mark-settings">
                  <label className="type-select">分类<select value={note.type} onChange={e => { onChange({ ...note, type: e.target.value }); onTabChange(e.target.value === 'sentence' ? 'sentences' : 'terms'); }}><option value="highlight">仅高亮</option><option value="word">生词</option><option value="phrase">词组</option><option value="sentence">长难句</option></select></label>
                  <label className="type-select">形式<select aria-label="标注形式" value={appearance.markStyle} onChange={e => onChange({ ...note, ...appearance, markStyle: e.target.value })}><option value="highlight">荧光笔（底色）</option><option value="underline">划线（无底色）</option></select></label>
                  <div className="note-color-setting"><span>颜色</span><div className="mark-colors" role="group" aria-label="笔记标注颜色">{Object.entries(ANNOTATION_COLORS).map(([key, color]) => <button key={key} className="mark-color" aria-label={`${color.label}标注`} aria-pressed={appearance.color === key} title={color.label} style={{ '--mark-color': color.value }} onClick={() => onChange({ ...note, ...appearance, color: key })} />)}</div></div>
                </div>
              </details>
            </div>
            {note.type === 'sentence' ? <>
              {renderField(note, 'mainClause', '① 句子主干', '先找出：谁，做了什么？')}
              {renderField(note, 'modifiers', '② 修饰成分', '哪些部分修饰主语、谓语或宾语？')}
              {renderField(note, 'clauses', '③ 从句与逻辑', '从句的边界、类型和连接关系')}
              {renderField(note, 'translation', '④ 整句理解', '写下你的理解或中文翻译')}
              <label className="field"><span className="field-label">语法标签</span><input className="input" value={note.body.grammarTag} onChange={e => updateBody(note, 'grammarTag', e.target.value)} placeholder="如：定语从句、非谓语" /></label>
            </> : note.type !== 'highlight' && <>
              {renderField(note, 'meaning', '① 语境义', '这个词或词组在原文中的意思', 2)}
              {renderField(note, 'dictionaryMeaning', '② 常见释义', '词性 + 常见词典义；词组可补充固定搭配', 3)}
              {renderField(note, 'examples', '③ 例句', '英文例句 + 中文翻译，帮助记住用法', 3)}
            </>}
            {renderField(note, 'note', '我的笔记', '自己的补充、易错点或记忆方法；AI 不会改写此处')}
            {error?.id === note.id && <p className="notice notice-warning" role="alert">{error.message}</p>}
            {feedback?.id === note.id && <p className="note-ai-feedback" role="status">{feedback.message}</p>}
            <div className="note-bottom"><button className="btn btn-ghost btn-sm" disabled={stale} onClick={() => onSelect(note)}><MapPin size={13} />原文</button>{note.type === 'sentence' && <button className="btn btn-secondary btn-sm" onClick={() => onTeach(note)}><Play size={13} />逐步讲解</button>}</div>
          </div>}
        </section>;
      })}
    </div>
    <div className="notebook-footer"><span className="status-dot" />输入后自动保存</div>
  </aside>;
}
