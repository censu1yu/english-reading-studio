import React, { useState } from 'react';
import { ArrowLeft, ArrowRight, RotateCcw } from 'lucide-react';
import Modal from './Modal.jsx';

export default function TeachingDialog({ note, onClose }) {
  const [step, setStep] = useState(0);
  const stages = [
    { label: '找主干', key: 'mainClause', hint: '先找出谁做了什么，暂时拿掉修饰部分。' },
    { label: '看修饰', key: 'modifiers', hint: '这些成分分别修饰什么？' },
    { label: '拆从句', key: 'clauses', hint: '找出从句边界和句子之间的逻辑。' },
    { label: '整句理解', key: 'translation', hint: '回到原句，把各部分串起来。' },
  ];
  return <Modal title="把一句话，读明白" subtitle="分步精读 · 由你决定什么时候揭示下一层" wide onClose={onClose} footer={<><button className="btn btn-ghost" onClick={() => setStep(0)}><RotateCcw size={15} />重新开始</button><span className="muted">{step} / 4 层</span><button className="btn btn-secondary" disabled={!step} onClick={() => setStep(step - 1)}><ArrowLeft size={15} />退一步</button><button className="btn btn-primary" disabled={step === 4} onClick={() => setStep(step + 1)}>揭示{step < 4 ? stages[step].label : '完成'}<ArrowRight size={15} /></button></>}>
    <div className="teaching-content"><div className="teaching-quote" lang="en">{note.quote}</div><div className="teaching-stages">{stages.map((stage,i) => <section className={`teaching-stage ${i < step ? 'revealed' : ''}`} key={stage.key}><span className="stage-number">0{i + 1}</span><div><h3>{stage.label}</h3>{i < step ? <p>{note.body[stage.key] || '还没有填写这一层的讲解。可回到右侧笔记补充。'}</p> : <p className="muted">{stage.hint}</p>}</div>{i >= step && <span className="chip">待揭示</span>}</section>)}</div>{step === 4 && note.body.grammarTag && <p className="notice">本句重点：{note.body.grammarTag}</p>}</div>
  </Modal>;
}
