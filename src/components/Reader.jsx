import React, { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { createTextAnnotator, rangeToSelector, splitAnnotatableRanges, trimRangeToContainer } from '@recogito/text-annotator';
import '@recogito/text-annotator/text-annotator.css';
import { Highlighter, Languages, Braces, X, MapPin, Underline } from 'lucide-react';
import { ANNOTATION_COLORS, annotationAppearance, annotationHighlightStyle } from '../../shared/schema.mjs';

// Plain <p> text is intentionally rendered without numbering inside the anchor root.
// The shared schema and Recogito both count paragraphs.join('') UTF-16 offsets.
const Reader = forwardRef(function Reader({ passage, revision, layer = 'reading', notes, activeId, activeQuestionId, onQuestionChange, onCreate, onSelect, onChange, fontSize, rebindId, onCancelRebind }, ref) {
  const root = useRef(null), toolbar = useRef(null), annotator = useRef(null), draft = useRef(null);
  const callbacks = useRef({ onCreate, onSelect, onChange }), notesRef = useRef(notes);
  const applying = useRef(false), selectedId = useRef(activeId), layerRef = useRef(layer);
  const [selection, setSelection] = useState(null);
  selectedId.current = activeId; layerRef.current = layer;
  callbacks.current = { onCreate, onSelect, onChange }; notesRef.current = notes;
  const anchorSignature = JSON.stringify(notes.map(n => [n.id, n.type, n.markStyle, n.color, n.questionId, n.revision, n.selectors]));
  const exercise = layer === 'exercise';

  const removeTemporaryAnnotations = (instance, keepId) => {
    const wasApplying = applying.current;
    applying.current = true;
    try {
      for (const annotation of instance.state.store.all()) {
        if (annotation.id !== keepId && !notesRef.current.some(note => note.id === annotation.id)) {
          instance.removeAnnotation(annotation.id);
        }
      }
    } finally { applying.current = wasApplying; }
  };
  const clearDraft = (clearNative = true) => {
    draft.current = null;
    const instance = annotator.current;
    if (instance) {
      // Reset the library's private selection target before clearing the native
      // range: otherwise its delayed selectionchange can delete a saved ID.
      instance.setAnnotatingEnabled(false);
      removeTemporaryAnnotations(instance);
      if (clearNative) window.getSelection()?.removeAllRanges();
      instance.setAnnotatingEnabled(true);
    } else if (clearNative) window.getSelection()?.removeAllRanges();
  };
  const dismiss = () => { clearDraft(); setSelection(null); };
  const showExisting = (note, event) => {
    dismiss();
    const origin = root.current.getBoundingClientRect(), pane = root.current.closest('.reading-pane').getBoundingClientRect();
    const rects = annotator.current.state.store.getAnnotationRects(note.id);
    const box = rects.find(rect => rect.y + origin.top >= pane.top && rect.y + origin.top < pane.bottom) || rects[0];
    setSelection({ id: note.id, quote: note.quote, ...annotationAppearance(note), x: event?.clientX ?? origin.left + (box?.x || 0), y: (event?.clientY ?? origin.top + (box?.y || 0)) - 100 });
    selectedId.current = note.id;
    callbacks.current.onSelect(note);
  };

  useImperativeHandle(ref, () => ({
    locate(id) {
      const instance = annotator.current;
      if (!instance || !notesRef.current.some(note => note.id === id && note.revision === revision)) return;
      applying.current = true;
      try {
        if (instance.getSelected()[0]?.id !== id) instance.setSelected(id);
        instance.scrollIntoView(id, root.current.closest('.reading-pane'));
      } finally { applying.current = false; }
    },
    paragraph(number) {
      const p = root.current?.children[number - 1];
      if (p) { p.scrollIntoView({ behavior: 'smooth', block: 'center' }); p.classList.add('evidence-pulse'); setTimeout(() => p.classList.remove('evidence-pulse'), 1800); }
    },
  }), [revision]);

  useEffect(() => {
    setSelection(null);
    let disposed = false;
    const instance = createTextAnnotator(root.current, {
      style: (annotation, state) => {
        const note = notesRef.current.find(note => note.id === annotation.id && note.revision === revision);
        // Recogito creates empty annotations for selections. Never render these
        // as marks, including selected/hovered drafts and the exercise layer.
        if (!note) return { fillOpacity: 0, underlineThickness: 0 };
        return layerRef.current === 'exercise'
          ? { fill: '#408bc2', fillOpacity: 0, underlineColor: '#408bc2', underlineStyle: 'solid', underlineThickness: state.selected ? 3 : 2 }
          : annotationHighlightStyle(note, state);
      },
      selectionMode: 'shortest',
    });
    annotator.current = instance;
    const selected = annotations => {
      if (disposed || applying.current) return;
      const annotation = annotations[0];
      // Core events are dispatched with setTimeout. Ignore obsolete deselection
      // events; an in-progress native selection must not be cleared here.
      if (!annotation) {
        const native = window.getSelection();
        if (instance.getSelected().length || (native && !native.isCollapsed && native.rangeCount && native.getRangeAt(0).intersectsNode(root.current))) return;
        draft.current = null; setSelection(null);
        removeTemporaryAnnotations(instance);
        return;
      }
      if (instance.getSelected()[0]?.id !== annotation.id) return;
      const live = instance.state.store.getAnnotation(annotation.id);
      if (!live) return;
      const existing = notesRef.current.find(note => note.id === annotation.id && note.revision === revision);
      if (existing) { showExisting(existing); return; }
      const selectors = live.target.selector.map(({ quote, start, end }) => ({ quote, start, end }));
      if (!selectors.length || !selectors.some(s => s.quote.trim())) { dismiss(); return; }
      removeTemporaryAnnotations(instance, annotation.id);
      draft.current = { annotation: live, selectors };
      const range = window.getSelection()?.rangeCount ? window.getSelection().getRangeAt(0) : null;
      const box = range?.getBoundingClientRect();
      setSelection({ quote: selectors.map(s => s.quote).join(''), markStyle: 'highlight', color: 'yellow', x: box?.left || 160, y: (box?.top || 150) - 100 });
    };
    const created = annotation => { if (!notesRef.current.some(note => note.id === annotation.id)) selected([annotation]); };
    instance.on('selectionChanged', selected); instance.on('createAnnotation', created);
    // Recogito finalizes mouse/keyboard gestures, but not a programmatic Range.
    // Wait for its own pointerup handler first; never finalize mid-drag.
    let selecting = false, nativeTimer;
    const finishNativeSelection = () => {
      clearTimeout(nativeTimer);
      nativeTimer = setTimeout(() => {
        if (disposed || applying.current || selecting) return;
        const native = window.getSelection();
        if (!native || native.isCollapsed || !native.rangeCount) return;
        const range = native.getRangeAt(0);
        if (!range.intersectsNode(root.current)) return;
        const ranges = splitAnnotatableRanges(root.current, trimRangeToContainer(range.cloneRange(), root.current));
        const selectors = ranges.map(range => rangeToSelector(range, root.current)).filter(s => s.quote.trim());
        if (!selectors.length) return;
        const current = draft.current;
        if (current && JSON.stringify(current.selectors) === JSON.stringify(selectors.map(({ quote, start, end }) => ({ quote, start, end })))) return;
        const id = crypto.randomUUID();
        removeTemporaryAnnotations(instance);
        instance.addAnnotation({ id, bodies: [], target: { annotation: id, selector: selectors } });
        instance.setSelected(id);
        selected([instance.state.store.getAnnotation(id)]);
      }, 30);
    };
    const pointerDown = event => {
      if (event.button === 0 && root.current.contains(event.target)) { selecting = true; clearTimeout(nativeTimer); }
    };
    const pointerUp = () => { selecting = false; finishNativeSelection(); };
    document.addEventListener('selectionchange', finishNativeSelection);
    document.addEventListener('pointerdown', pointerDown);
    document.addEventListener('pointerup', pointerUp);
    return () => {
      disposed = true; clearTimeout(nativeTimer);
      document.removeEventListener('selectionchange', finishNativeSelection);
      document.removeEventListener('pointerdown', pointerDown);
      document.removeEventListener('pointerup', pointerUp);
      instance.off('selectionChanged', selected); instance.off('createAnnotation', created);
      instance.destroy(); annotator.current = null; draft.current = null;
    };
  }, [passage.id, revision]);

  useEffect(() => {
    const instance = annotator.current;
    if (!instance) return;
    applying.current = true;
    // Synchronization may run after the user has already started selecting.
    // Reset library drafts, not the browser's live Range.
    clearDraft(false);
    try {
      instance.setAnnotations(notesRef.current.filter(n => n.revision === revision).map(n => ({ id: n.id, bodies: [{ id: `${n.id}-type`, annotation: n.id, purpose: 'tagging', value: n.type || 'evidence' }], target: { annotation: n.id, selector: n.selectors } })));
      const active = notesRef.current.find(n => n.id === selectedId.current && n.revision === revision);
      if (active) instance.setSelected(active.id);
      setSelection(current => {
        const existing = current?.id && notesRef.current.find(n => n.id === current.id && n.revision === revision);
        return existing ? { ...current, ...annotationAppearance(existing) } : null;
      });
    } finally { applying.current = false; }
    if (!window.getSelection()?.isCollapsed) document.dispatchEvent(new Event('selectionchange'));
  }, [anchorSignature, revision, layer]);

  useEffect(() => {
    const instance = annotator.current;
    if (!instance) return;
    applying.current = true;
    try {
      if (activeId && notesRef.current.some(n => n.id === activeId && n.revision === revision)) {
        if (instance.getSelected()[0]?.id !== activeId) instance.setSelected(activeId);
      } else instance.cancelSelected();
    } finally { applying.current = false; }
  }, [activeId, revision, layer]);

  useLayoutEffect(() => {
    const node = toolbar.current;
    if (!node || !selection) return;
    const box = node.getBoundingClientRect();
    node.style.left = `${Math.max(12, Math.min(selection.x, window.innerWidth - box.width - 12))}px`;
    node.style.top = `${Math.max(12, Math.min(selection.y, window.innerHeight - box.height - 12))}px`;
  }, [selection, exercise]);

  useEffect(() => {
    const pane = root.current?.closest('.reading-pane');
    // Layout notifications are not user cancellation. In particular, observe()
    // immediately reports an initial size, even when nothing has resized.
    const hideToolbar = () => setSelection(null);
    let size;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const next = [entry.contentRect.width, entry.contentRect.height];
      if (size && (size[0] !== next[0] || size[1] !== next[1])) hideToolbar();
      size = next;
    });
    observer.observe(root.current);
    pane?.addEventListener('scroll', hideToolbar, { passive: true });
    window.addEventListener('resize', hideToolbar);
    const escape = event => { if (event.key === 'Escape') dismiss(); };
    window.addEventListener('keydown', escape);
    return () => { observer.disconnect(); pane?.removeEventListener('scroll', hideToolbar); window.removeEventListener('resize', hideToolbar); window.removeEventListener('keydown', escape); };
  }, []);

  const clickExisting = event => {
    // The library emits no selectionChanged event for an already-selected mark.
    // Hit-test a collapsed click as well, so its toolbar can always be reopened.
    if (!window.getSelection()?.isCollapsed || !annotator.current) return;
    const box = root.current.getBoundingClientRect();
    const annotation = annotator.current.state.store.getAt(event.clientX - box.left, event.clientY - box.top, false);
    const note = annotation && notesRef.current.find(n => n.id === annotation.id);
    if (note) showExisting(note, event);
    else { dismiss(); callbacks.current.onSelect(null); }
  };
  const changeAppearance = patch => {
    if (!selection) return;
    setSelection(current => current ? { ...current, ...patch, styleTouched: current.styleTouched || Boolean(patch.markStyle), colorTouched: current.colorTouched || Boolean(patch.color) } : null);
    const existing = selection.id && notesRef.current.find(note => note.id === selection.id);
    if (existing) callbacks.current.onChange({ ...existing, ...annotationAppearance(existing), ...patch });
  };
  const create = (type, appearance = {}) => {
    if (!selection) return;
    const existing = selection.id && notesRef.current.find(note => note.id === selection.id);
    if (existing) {
      if (!exercise) callbacks.current.onChange({ ...existing, type, ...annotationAppearance(existing) });
      dismiss(); return;
    }
    const value = draft.current;
    if (!value || (exercise && !activeQuestionId)) return;
    let offset = 0, paragraph = null;
    for (let i = 0; i < passage.paragraphs.length; i++) {
      const end = offset + passage.paragraphs[i].length;
      if (value.selectors.every(s => s.start >= offset && s.end <= end)) { paragraph = i + 1; break; }
      offset = end;
    }
    const markStyle = appearance.markStyle ?? (selection.styleTouched ? selection.markStyle : type === 'sentence' ? 'underline' : 'highlight');
    const color = selection.colorTouched ? selection.color : type === 'sentence' ? 'purple' : type === 'phrase' ? 'green' : 'yellow';
    const note = { id: value.annotation.id, passageId: passage.id, selectors: value.selectors, quote: value.selectors.map(s => s.quote).join(''), paragraph, revision, ...(exercise ? { questionId: activeQuestionId } : { type, markStyle, color }) };
    // Retire the empty library object BEFORE handing off its ID. Notebook sync
    // owns the saved mark (and may use another ID for duplicates/rebinding).
    dismiss();
    callbacks.current.onCreate(note);
  };
  const applyMarkStyle = markStyle => {
    if (selection?.id) changeAppearance({ markStyle });
    else create('highlight', { markStyle });
  };

  return <>
    {rebindId && <div className="notice notice-warning rebind-notice">{exercise ? '请重新选中原文，选择题号，保存后替换这条旧版依据。' : '请重新选中原文，再点任一分类，将旧笔记关联到此处。'}<button className="btn btn-ghost btn-sm" onClick={onCancelRebind}>取消</button></div>}
    <div className="reading-prose" ref={root} lang="en" style={{ fontSize: `${fontSize}px` }} aria-label="阅读原文" onClick={clickExisting}>
      {passage.paragraphs.map((paragraph, i) => <p key={`${revision}-${i}`} data-paragraph={i + 1}>{paragraph}</p>)}
    </div>
    {selection && <div ref={toolbar} className="selection-tools" style={{ left: selection.x, top: selection.y }} role="toolbar" aria-label={selection.id ? '修改已有标注' : '选中文字的操作'} onPointerDown={e => { if (!e.target.closest('select')) e.preventDefault(); }}>
      {exercise ? <div className="selection-action-row">
        {!selection.id && <><select className="evidence-target" aria-label="依据关联题目" value={activeQuestionId || ''} onChange={e => onQuestionChange(e.target.value)}>
          {!passage.questions.length && <option value="">没有题目</option>}
          {passage.questions.map(q => <option key={q.id} value={q.id}>第 {q.number} 题</option>)}
        </select><button disabled={!activeQuestionId} onClick={() => create()}><MapPin size={15} />保存答题依据</button></>}
        {selection.id && <span className="selection-hint">已定位右侧题目 · 可在右侧删除依据</span>}
        <button className="selection-close" aria-label="关闭标注工具" onClick={dismiss}><X size={14} /></button>
      </div> : <>
        <div className="selection-appearance-row"><div className="mark-style-toggle" role="group" aria-label="标注形式">
          <button aria-pressed={Boolean(selection.id) && selection.markStyle === 'highlight'} title={selection.id ? '修改为荧光笔并保存' : '保存为荧光笔标记'} onClick={() => applyMarkStyle('highlight')}><Highlighter size={14} />荧光笔</button>
          <button aria-pressed={Boolean(selection.id) && selection.markStyle === 'underline'} title={selection.id ? '修改为划线并保存' : '保存为划线标记'} onClick={() => applyMarkStyle('underline')}><Underline size={14} />划线</button>
        </div><div className="mark-colors" role="group" aria-label="标注颜色">{Object.entries(ANNOTATION_COLORS).map(([key, color]) => <button key={key} className="mark-color" aria-label={`${color.label}标注`} aria-pressed={selection.color === key} title={color.label} style={{ '--mark-color': color.value }} onClick={() => changeAppearance({ color: key })} />)}</div>
          <button className="selection-close" aria-label="关闭标注工具" onClick={dismiss}><X size={14} /></button>
        </div>
        <div className="selection-action-row"><button onClick={() => create('highlight')}><Highlighter size={15} />{selection.id ? '仅作标记' : '保存标记'}</button>
          <button onClick={() => create(selection.quote.trim().split(/\s+/).length > 1 ? 'phrase' : 'word')}><Languages size={15} />词汇词组</button>
          <button onClick={() => create('sentence')}><Braces size={15} />长难句</button>
        </div>
        <span className="selection-hint">{selection.id ? '修改即时保存 · 删除请到右侧笔记卡片' : '荧光笔 / 划线点击即保存 · 选颜色不会生成标注'}</span>
      </>}
    </div>}
  </>;
});
export default Reader;
