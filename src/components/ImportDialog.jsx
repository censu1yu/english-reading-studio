import React, { useId, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, FileText, Loader2, Plus, Save, Trash2 } from 'lucide-react';
import { parseReading } from '../../shared/parser.mjs';
import { SAMPLE_TEXT } from '../../shared/sample.mjs';
import Modal from './Modal.jsx';

function cloneArticle(article) {
  return {
    title: article.title || '',
    level: article.level || '高中',
    passages: (article.passages || []).map((passage) => ({
      ...passage,
      label: passage.label || '',
      title: passage.title || '',
      paragraphs: [...(passage.paragraphs || [])],
      questions: (passage.questions || []).map((question) => ({
        ...question,
        stem: question.stem || '',
        options: (question.options || []).map((option) => ({ ...option })),
        answer: question.answer || '',
        explanation: question.explanation || '',
        evidenceParagraph: question.evidenceParagraph ?? null,
      })),
    })),
  };
}

function questionIssues(question, paragraphCount) {
  const issues = [];
  if (!Number.isSafeInteger(question.number) || question.number < 0) issues.push('题号必须是非负安全整数');
  if (!question.stem.trim()) issues.push('题干不能为空');
  if (question.options.length < 2) issues.push('至少需要两个选项');
  if (question.options.some((option) => !option.text.trim())) issues.push('选项内容不能为空');
  if (new Set(question.options.map((option) => option.key)).size !== question.options.length) issues.push('选项标记不能重复');
  if (question.answer && !question.options.some((option) => option.key === question.answer)) issues.push('答案必须对应现有选项');
  if (question.evidenceParagraph !== null && (!Number.isInteger(question.evidenceParagraph) || question.evidenceParagraph < 1 || question.evidenceParagraph > paragraphCount)) issues.push('证据段落不存在，请重新选择');
  return issues;
}

function warningText(warning) {
  return typeof warning === 'string' ? warning : warning?.message || '部分内容需要人工核对。';
}

export default function ImportDialog({ onClose, onImport, initialArticle = null }) {
  const id = useId();
  const [step, setStep] = useState(initialArticle ? 'preview' : 'paste');
  const [sourceText, setSourceText] = useState('');
  const [title, setTitle] = useState(initialArticle?.title || '');
  const [level, setLevel] = useState(initialArticle?.level || '高中');
  const [draft, setDraft] = useState(() => initialArticle ? cloneArticle(initialArticle) : null);
  const [activePassage, setActivePassage] = useState(0);
  const [warnings, setWarnings] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [replaceConfirmed, setReplaceConfirmed] = useState(false);
  const [questionText, setQuestionText] = useState('');
  const [questionNotice, setQuestionNotice] = useState('');
  const actionRef = useRef(false);

  const updatePassage = (index, changes) => {
    setDraft((current) => ({ ...current, passages: current.passages.map((passage, i) => i === index ? { ...passage, ...changes } : passage) }));
  };
  const updateQuestion = (passageIndex, questionIndex, changes) => {
    setDraft((current) => ({ ...current, passages: current.passages.map((passage, i) => i !== passageIndex ? passage : {
      ...passage,
      questions: passage.questions.map((question, j) => j === questionIndex ? { ...question, ...changes } : question),
    }) }));
  };

  const parse = async () => {
    if (actionRef.current) return;
    setError('');
    if (!sourceText.trim()) { setError('请先粘贴阅读材料，或直接进入手动编辑。'); return; }
    if (draft && !replaceConfirmed) { setError('请先确认重新解析会替换已有草稿，或返回预览继续编辑。'); return; }
    actionRef.current = true;
    setBusy(true);
    try {
      const parsed = await parseReading(sourceText);
      if (!parsed || !Array.isArray(parsed.passages) || !parsed.passages.length) throw new Error('未识别到阅读正文，请检查粘贴内容的格式。');
      const next = cloneArticle(parsed);
      next.title = title.trim() || next.title || '未命名阅读材料';
      next.level = level;
      setDraft(next);
      setReplaceConfirmed(false);
      setTitle(next.title);
      setWarnings(Array.isArray(parsed.warnings) ? parsed.warnings : []);
      setActivePassage(0);
      setStep('preview');
    } catch (cause) {
      setError(cause.message || '解析失败，请检查正文与题目格式后重试。');
    } finally {
      actionRef.current = false;
      setBusy(false);
    }
  };

  const openManualPreview = () => {
    if (!draft) {
      setDraft({ title, level, passages: [{ id: crypto.randomUUID(), label: 'Reading A', title: '', paragraphs: [sourceText], questions: [] }] });
      setWarnings(['原始粘贴内容已保留在正文中，请手动拆分正文与题目。']);
      setActivePassage(0);
    }
    setStep('preview');
    setError('');
  };

  const addQuestion = () => {
    setDraft(current => ({ ...current, passages: current.passages.map((item, index) => {
      if (index !== activePassage) return item;
      const number = Math.max(0, ...item.questions.map(q => Number.isSafeInteger(q.number) ? q.number : 0)) + 1;
      return { ...item, questions: [...item.questions, { id: crypto.randomUUID(), number, stem: '', options: [...'ABCD'].map(key => ({ key, text: '' })), answer: '', explanation: '', evidenceParagraph: null }] };
    }) }));
  };

  const appendQuestions = () => {
    setQuestionNotice('');
    try {
      if (!questionText.trim()) throw new Error('请先粘贴题目。');
      const parsed = parseReading(questionText);
      const questions = parsed.passages.flatMap(item => item.questions);
      if (!questions.length) throw new Error('未识别到题目，粘贴内容仍保留；可点击添加新题手动填写。');
      if (draft.passages[activePassage].questions.length + questions.length > 500) throw new Error('每篇最多 500 题，请减少追加数量。');
      setDraft(current => ({ ...current, passages: current.passages.map((item, index) => index === activePassage ? { ...item, questions: [...item.questions, ...questions] } : item) }));
      const notes = parsed.warnings.filter(warning => !warning.includes('缺少正文'));
      if (parsed.passages.some(item => item.paragraphs.some(value => value.trim()))) notes.push('有未归入题目的文本；仍保留在粘贴框中，请手动核对。');
      setQuestionNotice(`已追加 ${questions.length} 题，原正文和既有题目未修改。${notes.join('；')} 粘贴内容保留，再次点击会重复追加。`);
    } catch (cause) {
      setQuestionNotice(cause.message || '题目解析失败，粘贴内容仍保留，可手动添加。');
    }
  };

  const save = async () => {
    if (actionRef.current || !draft) return;
    setError('');
    if (!title.trim()) { setError('请填写材料标题。'); return; }
    if (!draft.passages.length) { setError('至少需要一篇阅读正文。'); return; }
    for (let index = 0; index < draft.passages.length; index += 1) {
      const passage = draft.passages[index];
      if (!passage.paragraphs.length || passage.paragraphs.some((paragraph) => !paragraph.trim())) {
        setActivePassage(index);
        setError(`第 ${index + 1} 篇正文不能为空，也不能包含空段落。段落间请使用空行分隔。`);
        return;
      }
      for (let questionIndex = 0; questionIndex < passage.questions.length; questionIndex += 1) {
        const issues = questionIssues(passage.questions[questionIndex], passage.paragraphs.length);
        if (issues.length) {
          setActivePassage(index);
          setError(`第 ${index + 1} 篇，第 ${questionIndex + 1} 题：${issues.join('；')}。`);
          return;
        }
      }
    }
    const passages = draft.passages.map((passage) => ({
      ...passage,
      label: passage.label.trim(),
      title: passage.title.trim(),
      paragraphs: passage.paragraphs.map((paragraph) => paragraph.trim()),
      questions: passage.questions.map((question) => ({
        ...question,
        stem: question.stem.trim(),
        options: question.options.map((option) => ({ ...option, text: option.text.trim() })),
        explanation: question.explanation.trim(),
      })),
    }));
    const payload = {
      title: title.trim(), level, source: '粘贴导入', passages,
      ...(initialArticle ? { expectedRevision: initialArticle.revision, expectedLibraryVersion: initialArticle.library?.version ?? 0 } : {}),
    };
    actionRef.current = true;
    setBusy(true);
    try {
      await onImport(payload);
      // The parent owns closing after a successful import.
    } catch (cause) {
      setError(cause.message || '保存失败，草稿仍保留在此处，请重试。');
    } finally {
      actionRef.current = false;
      setBusy(false);
    }
  };

  const passage = draft?.passages[activePassage];
  const setTab = (event) => {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const count = draft.passages.length;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : (activePassage + (event.key === 'ArrowRight' ? 1 : -1) + count) % count;
    setActivePassage(next);
    document.getElementById(`${id}-tab-${next}`)?.focus();
  };

  return (
    <Modal title={initialArticle ? '编辑阅读材料' : '导入阅读材料'} subtitle={step === 'paste' ? '第一步：粘贴正文与题目' : '第二步：预览、核对并编辑'} onClose={busy ? () => {} : onClose} wide footer={
      <>
        {step === 'preview' && !initialArticle && <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { setStep('paste'); setError(''); }}><ArrowLeft size={16} aria-hidden="true" />返回粘贴</button>}
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>取消</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={step === 'paste' ? parse : save}>
          {busy ? <Loader2 size={16} aria-hidden="true" /> : step === 'paste' ? <ArrowRight size={16} aria-hidden="true" /> : <Save size={16} aria-hidden="true" />}
          {busy ? '正在处理…' : step === 'paste' ? '解析并预览' : initialArticle ? '保存新版本' : '确认导入'}
        </button>
      </>
    }>
      <div className={`import-layout${step === 'paste' ? ' paste-step' : ''}`} aria-busy={busy}>
        {initialArticle && <div className="notice notice-warning">修改正文会产生新版本，旧笔记需要确认后重新关联，不会默默覆盖。请核对题目和证据段落是否仍与正文对应。</div>}
        {error && <div className="notice notice-warning" role="alert">{error}</div>}
        <fieldset disabled={busy} className="import-source">
          <legend className="eyebrow">材料信息</legend>
          <label className="field" htmlFor={`${id}-title`}><span className="field-label">材料标题</span><input id={`${id}-title`} className="input" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="例如：高中英语阅读训练" /></label>
          <label className="field" htmlFor={`${id}-level`}><span className="field-label">学段</span><select id={`${id}-level`} className="select" value={level} onChange={(event) => setLevel(event.target.value)}><option value="初中">初中</option><option value="高中">高中</option></select></label>
          {step === 'paste' && <>
            <label className="field" htmlFor={`${id}-source`}><span className="field-label">阅读正文与题目</span><textarea id={`${id}-source`} className="textarea" rows={18} value={sourceText} onChange={(event) => setSourceText(event.target.value)} placeholder="粘贴英文正文、题目和选项；支持多篇阅读材料。" spellCheck={false} /></label>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setSourceText(SAMPLE_TEXT); setError(''); }}><FileText size={16} aria-hidden="true" />填入示例</button>
            <p className="muted">支持 21.、(21)、21：、21 题干、全角题号与题号单独一行。无法识别时可手动编辑。</p>
            {draft && <label className="field"><span><input type="checkbox" checked={replaceConfirmed} onChange={event => setReplaceConfirmed(event.target.checked)} />我确认重新解析会替换已有正文和题目编辑</span></label>}
            <button type="button" className="btn btn-secondary btn-sm" onClick={openManualPreview}>{draft ? '返回预览（保留编辑）' : '跳过解析，手动编辑'}</button>
          </>}
        </fieldset>
        {step === 'preview' && draft && <div className="import-preview">
          {warnings.length > 0 && <div className="notice notice-warning"><p>解析提示，请核对：</p><ul>{warnings.map((warning, index) => <li key={index}>{warningText(warning)}</li>)}</ul></div>}
          <div className="tabs" role="tablist" aria-label="阅读篇目">
            {draft.passages.map((item, index) => <button key={item.id || index} type="button" id={`${id}-tab-${index}`} className={`tab${activePassage === index ? ' active' : ''}`} role="tab" aria-selected={activePassage === index} aria-controls={`${id}-panel-${index}`} tabIndex={activePassage === index ? 0 : -1} onKeyDown={setTab} onClick={() => setActivePassage(index)}>{item.label || `第 ${index + 1} 篇`}<span className="chip">{item.questions.length} 题</span></button>)}
          </div>
          {passage && <fieldset disabled={busy} className="preview-passage card" role="tabpanel" id={`${id}-panel-${activePassage}`} aria-labelledby={`${id}-tab-${activePassage}`}>
            <legend className="eyebrow">篇目与正文</legend>
            <label className="field"><span className="field-label">篇目标记</span><input className="input" value={passage.label} onChange={(event) => updatePassage(activePassage, { label: event.target.value })} placeholder="例如：阅读 A" /></label>
            <label className="field"><span className="field-label">篇目标题</span><input className="input" value={passage.title} onChange={(event) => updatePassage(activePassage, { title: event.target.value })} placeholder="可选" /></label>
            <label className="field"><span className="field-label">正文段落</span><textarea className="textarea" rows={12} value={passage.paragraphs.join('\n\n')} onChange={(event) => updatePassage(activePassage, { paragraphs: event.target.value.replace(/\r\n?/g, '\n').split(/\n[\t ]*\n/) })} spellCheck={false} /><span className="muted">用一个空行分隔段落。当前 {passage.paragraphs.length} 段；证据段落从第 1 段开始显示。修改段落后请重新核对证据位置。</span></label>
            <h3>题目核对 <span className="chip">{passage.questions.length} 题</span></h3>
            <button type="button" className="btn btn-secondary btn-sm" disabled={passage.questions.length >= 500} onClick={addQuestion}><Plus size={14} aria-hidden="true" />添加新题</button>
            <label className="field"><span className="field-label">单独粘贴题目（追加到当前篇）</span><textarea className="textarea" rows={5} value={questionText} onChange={event => { setQuestionText(event.target.value); setQuestionNotice(''); }} placeholder="粘贴带题号的题干、选项及答案；不会替换已有编辑。" spellCheck={false} /></label>
            <button type="button" className="btn btn-secondary btn-sm" onClick={appendQuestions}>解析并追加题目</button>
            {questionNotice && <p className="notice notice-warning" role="status">{questionNotice}</p>}
            {!passage.questions.length && <p className="empty-state">本篇没有题目，可添加新题、单独粘贴题目，或仅保存阅读正文。</p>}
            {passage.questions.map((question, questionIndex) => {
              const issues = questionIssues(question, passage.paragraphs.length);
              const questionId = `${id}-question-${activePassage}-${questionIndex}`;
              return <section className="question-editor card" key={question.id || questionIndex} aria-labelledby={`${questionId}-heading`}>
                <h4 id={`${questionId}-heading`}>第 {question.number ?? questionIndex + 1} 题</h4>
                <label className="field"><span className="field-label">题号</span><input className="input" type="number" min="0" step="1" value={question.number ?? ''} aria-invalid={!Number.isSafeInteger(question.number) || question.number < 0} onChange={event => updateQuestion(activePassage, questionIndex, { number: event.target.value === '' ? null : Number(event.target.value) })} /></label>
                {issues.length > 0 && <p className="notice notice-warning" id={`${questionId}-errors`}>题目不完整：{issues.join('；')}。修正后才能保存。</p>}
                <label className="field"><span className="field-label">题干</span><textarea className="textarea" rows={3} value={question.stem} aria-invalid={!question.stem.trim()} aria-describedby={issues.length ? `${questionId}-errors` : undefined} onChange={(event) => updateQuestion(activePassage, questionIndex, { stem: event.target.value })} /></label>
                {question.options.map((option, optionIndex) => <div className="field" key={`${option.key}-${optionIndex}`}>
                  <label htmlFor={`${questionId}-option-${optionIndex}`} className="field-label">选项 {option.key}</label>
                  <div className="import-option-input">
                    <input id={`${questionId}-option-${optionIndex}`} className="input" value={option.text} aria-invalid={!option.text.trim()} onChange={(event) => updateQuestion(activePassage, questionIndex, { options: question.options.map((item, index) => index === optionIndex ? { ...item, text: event.target.value } : item) })} />
                    <button type="button" className="icon-btn import-option-delete" title={`删除选项 ${option.key}`} aria-label={`删除第 ${question.number ?? questionIndex + 1} 题选项 ${option.key}`} onClick={() => updateQuestion(activePassage, questionIndex, { options: question.options.filter((_, index) => index !== optionIndex), answer: question.answer === option.key ? '' : question.answer })}><Trash2 size={14} aria-hidden="true" /></button>
                  </div>
                </div>)}
                <button type="button" className="btn btn-secondary btn-sm" disabled={question.options.length >= 4} onClick={() => {
                  const key = 'ABCD'.split('').find((letter) => !question.options.some((option) => option.key === letter));
                  if (key) updateQuestion(activePassage, questionIndex, { options: [...question.options, { key, text: '' }] });
                }}><Plus size={14} aria-hidden="true" />添加选项</button>
                <label className="field"><span className="field-label">参考答案</span><select className="select" value={question.answer} onChange={(event) => updateQuestion(activePassage, questionIndex, { answer: event.target.value })}><option value="">暂不填写</option>{question.answer && !question.options.some((option) => option.key === question.answer) && <option value={question.answer}>原答案 {question.answer}（请重新选择）</option>}{question.options.map((option, index) => <option key={`${option.key}-${index}`} value={option.key}>{option.key}</option>)}</select></label>
                <label className="field"><span className="field-label">答案解析</span><textarea className="textarea" rows={3} value={question.explanation} onChange={(event) => updateQuestion(activePassage, questionIndex, { explanation: event.target.value })} /></label>
                <label className="field"><span className="field-label">证据段落</span><select className="select" value={question.evidenceParagraph ?? ''} onChange={(event) => updateQuestion(activePassage, questionIndex, { evidenceParagraph: event.target.value === '' ? null : Number(event.target.value) })}><option value="">暂不指定</option>{question.evidenceParagraph !== null && (question.evidenceParagraph < 1 || question.evidenceParagraph > passage.paragraphs.length || !Number.isInteger(question.evidenceParagraph)) && <option value={question.evidenceParagraph}>原段落无效，请重新选择</option>}{passage.paragraphs.map((_, index) => <option key={index} value={index + 1}>第 {index + 1} 段</option>)}</select></label>
                <button type="button" className="btn btn-danger btn-sm" onClick={() => updatePassage(activePassage, { questions: passage.questions.filter((_, index) => index !== questionIndex) })}><Trash2 size={14} aria-hidden="true" />删除此题</button>
              </section>;
            })}
          </fieldset>}
        </div>}
      </div>
    </Modal>
  );
}
