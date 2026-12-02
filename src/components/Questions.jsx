import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { Flag, Check, X, MapPin, Send, RotateCcw, Trash2 } from 'lucide-react';

const Questions = forwardRef(function Questions({ passage, revision, notebook, activeQuestionId, onQuestionChange, onUpdate, onEvidence, onLocateEvidence, onDeleteEvidence, onRebindEvidence }, ref) {
  const [message, setMessage] = useState('');
  const scroll = useRef(null), cards = useRef(new Map());
  const submitted = notebook.submitted.includes(passage.id);
  const total = passage.questions.length;
  const done = passage.questions.filter(q => notebook.answers[q.id]).length;
  const graded = passage.questions.filter(q => q.answer);
  const correct = graded.filter(q => notebook.answers[q.id] === q.answer).length;
  const evidence = (notebook.evidence || []).filter(item => item.passageId === passage.id);
  const orphaned = evidence.filter(item => !passage.questions.some(q => q.id === item.questionId));

  const locate = id => {
    const node = cards.current.get(id), container = scroll.current;
    if (node && container) container.scrollTo({ top: container.scrollTop + node.getBoundingClientRect().top - container.getBoundingClientRect().top - 8, behavior: 'smooth' });
  };
  useImperativeHandle(ref, () => ({ locate }));
  const choose = id => { onQuestionChange(id); locate(id); };
  const submit = () => {
    if (done < total && !window.confirm(`还有 ${total - done} 道题未作答，确定提交吗？`)) return;
    onUpdate(n => ({ ...n, submitted: [...new Set([...n.submitted, passage.id])] }));
    setMessage('已提交，参考答案已展开。可继续标记依据，也可切到精读记笔记。');
  };
  const restart = () => {
    if (!window.confirm('重新练习会清除本篇答案、排除项和存疑标记。答题依据与精读笔记都会保留，确定继续？')) return;
    const ids = new Set(passage.questions.map(q => q.id));
    onUpdate(n => ({ ...n, answers: Object.fromEntries(Object.entries(n.answers).filter(([id]) => !ids.has(id))), excluded: Object.fromEntries(Object.entries(n.excluded).filter(([id]) => !ids.has(id))), flags: n.flags.filter(id => !ids.has(id)), submitted: n.submitted.filter(id => id !== passage.id) }));
    setMessage('已开始新一轮练习，已有依据和笔记保留。');
  };
  const evidenceRow = item => <div className="evidence-item" key={item.id}>
    <button type="button" className="evidence-quote" disabled={item.revision !== revision} onClick={() => onLocateEvidence(item)} title="定位原文依据"><MapPin size={13} /><span>{item.quote}</span></button>
    {item.revision !== revision && <><span className="chip">旧版依据</span><button className="btn btn-ghost btn-sm" onClick={() => onRebindEvidence(item)}>重新关联</button></>}
    <button type="button" className="icon-btn" aria-label="删除答题依据" onClick={() => onDeleteEvidence(item)}><Trash2 size={13} /></button>
  </div>;

  return <aside className="questions-pane" aria-label="阅读答题区">
    <div className="questions-heading"><h2>阅读练习</h2><span className="chip">已答 {done} / {total}</span></div>
    {total > 0 && <div className="question-nav" aria-label="题号导航">{passage.questions.map(q => <button type="button" key={q.id} className={`${activeQuestionId === q.id ? 'active' : ''} ${notebook.answers[q.id] ? 'answered' : ''} ${notebook.flags.includes(q.id) ? 'flagged' : ''}`} aria-label={`第 ${q.number} 题${notebook.answers[q.id] ? '，已答' : ''}${notebook.flags.includes(q.id) ? '，存疑' : ''}`} aria-pressed={activeQuestionId === q.id} onClick={() => choose(q.id)}>{q.number}</button>)}</div>}
    <div className="questions-scroll" ref={scroll}>
      {!total && <div className="question-empty"><span className="chip">纯阅读</span><p className="muted">本篇没有题目，切到精读记录词汇与长难句。</p></div>}
      {total > 0 && <details className="question-hint"><summary>操作提示与标注规则</summary><p>点击选项作答；减号排除；旗帜标记存疑。点击题号或“为此题划依据”，再选中左侧原文保存。答题依据为蓝色下划线，不显示精读词汇与长难句标记。提交前不会显示参考答案。</p></details>}
      {message && <p className="notice notice-success" role="status">{message}</p>}
      {passage.questions.map(q => <article className={`question-card ${activeQuestionId === q.id ? 'active-question' : ''}`} key={q.id} ref={node => { if (node) cards.current.set(q.id, node); else cards.current.delete(q.id); }} onFocusCapture={() => onQuestionChange(q.id)} onClick={() => onQuestionChange(q.id)}>
        <div className="question-title"><span className="question-number">{q.number}</span><h3>{q.stem}</h3><button type="button" className={`icon-btn ${notebook.flags.includes(q.id) ? 'flagged' : ''}`} aria-label={notebook.flags.includes(q.id) ? '取消存疑' : '标记存疑'} onClick={() => onUpdate(n => ({ ...n, flags: n.flags.includes(q.id) ? n.flags.filter(id => id !== q.id) : [...n.flags, q.id] }))}><Flag size={16} fill={notebook.flags.includes(q.id) ? 'currentColor' : 'none'} /></button></div>
        <div className="question-options">{q.options.map(option => {
          const selected = notebook.answers[q.id] === option.key, excluded = notebook.excluded[q.id]?.includes(option.key), right = submitted && q.answer === option.key, wrong = submitted && selected && q.answer && !right;
          return <div className={`option-row ${selected ? 'selected' : ''} ${excluded ? 'excluded' : ''} ${right ? 'correct' : ''} ${wrong ? 'incorrect' : ''}`} key={option.key}>
            <button type="button" className="option-answer" aria-pressed={selected} disabled={submitted} onClick={() => onUpdate(n => ({ ...n, answers: { ...n.answers, [q.id]: option.key }, excluded: { ...n.excluded, [q.id]: (n.excluded[q.id] || []).filter(k => k !== option.key) } }))}><span className="option-key">{option.key}</span><span>{option.text}</span>{right ? <Check size={17} /> : wrong ? <X size={17} /> : null}</button>
            <button type="button" className="option-exclude" aria-label={`${excluded ? '取消排除' : '排除'}选项 ${option.key}`} disabled={submitted} onClick={() => onUpdate(n => ({ ...n, excluded: { ...n.excluded, [q.id]: excluded ? (n.excluded[q.id] || []).filter(k => k !== option.key) : [...(n.excluded[q.id] || []), option.key] }, answers: selected ? Object.fromEntries(Object.entries(n.answers).filter(([id]) => id !== q.id)) : n.answers }))}>{excluded ? '+' : '−'}</button>
          </div>;
        })}</div>
        <div className="evidence-list"><button type="button" className="btn btn-ghost btn-sm" aria-pressed={activeQuestionId === q.id} onClick={() => onQuestionChange(q.id)}><MapPin size={14} />{activeQuestionId === q.id ? `正在为第 ${q.number} 题划依据` : '为此题划依据'}</button>{evidence.filter(item => item.questionId === q.id).map(evidenceRow)}</div>
        {submitted && <div className="answer-explanation"><span className="answer-label">{q.answer ? `参考答案 ${q.answer}` : '未提供标准答案 · 不判分'}</span><p>{q.explanation || '原材料未提供解析。可在校对页面补充，不以 AI 猜测作为标准答案。'}</p>{q.evidenceParagraph && <button type="button" className="btn btn-ghost btn-sm" onClick={() => onEvidence(q.evidenceParagraph)}><MapPin size={14} />定位第 {q.evidenceParagraph} 段</button>}</div>}
      </article>)}
      {orphaned.length > 0 && <section className="evidence-list"><h3>题目已变更的旧版依据</h3><p className="muted">原题目被移除，摘录仍保留。可重新关联到本篇现有题目。</p>{orphaned.map(evidenceRow)}</section>}
    </div>
    {total > 0 && <div className="question-submit">{submitted ? <><span className="result-text">{graded.length ? `答对 ${correct} / ${graded.length} 道有答案的题` : '已记录作答 · 未提供标准答案'}</span><button type="button" className="btn btn-secondary" onClick={restart}><RotateCcw size={15} />重新练习</button></> : <><span className="muted">已答 {done} / {total}</span><button type="button" className="btn btn-primary" onClick={submit}><Send size={15} />提交本篇</button></>}</div>}
  </aside>;
});
export default Questions;
