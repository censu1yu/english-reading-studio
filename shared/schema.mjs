import { z } from 'zod';

// All object schemas strip unknown fields. Text remains plain text, never HTML.
// Zod 4 prefault preserves Zod 3's parsing of defaults (nested fields and transforms).
const safeText = (max = 50000) => z.string().max(max).refine(value => !/<\s*script\b|javascript\s*:|<[^>]+\bon\w+\s*=/i.test(value), '不允许脚本或可执行 HTML');
const id = safeText(200).refine(v => v.length > 0, 'ID 不能为空');
export const answerSchema = z.enum(['A', 'B', 'C', 'D']);
export const bodySchema = z.object({
  meaning: safeText(10000).prefault(''), note: safeText(10000).prefault(''),
  dictionaryMeaning: safeText(10000).prefault(''), examples: safeText(10000).prefault(''),
  mainClause: safeText(10000).prefault(''), modifiers: safeText(10000).prefault(''),
  clauses: safeText(10000).prefault(''), translation: safeText(10000).prefault(''),
  grammarTag: safeText(1000).prefault(''),
});
export const VOCABULARY_FIELDS = ['meaning', 'dictionaryMeaning', 'examples'];
export const SENTENCE_FIELDS = ['mainClause', 'modifiers', 'clauses', 'translation', 'grammarTag'];
export function mergeAnalysisBody(currentBody, originalBody, generatedBody, type) {
  const body = { ...currentBody }, preserved = [];
  for (const key of type === 'sentence' ? SENTENCE_FIELDS : VOCABULARY_FIELDS) {
    if ((currentBody[key] ?? '') !== (originalBody[key] ?? '')) { preserved.push(key); continue; }
    if (typeof generatedBody[key] === 'string' && generatedBody[key].trim()) body[key] = generatedBody[key];
  }
  return { body, preserved };
}
export const questionSchema = z.object({
  id, number: z.number().int().nonnegative(), stem: safeText().prefault(''),
  options: z.array(z.object({ key: answerSchema, text: safeText() })).max(4),
  answer: z.union([z.literal(''), answerSchema]).prefault(''),
  explanation: safeText().prefault(''), evidenceParagraph: z.number().int().positive().nullable().prefault(null),
}).superRefine((q, ctx) => {
  if (new Set(q.options.map(o => o.key)).size !== q.options.length) ctx.addIssue({ code: 'custom', message: '选项键不能重复' });
});
export const passageSchema = z.object({
  id, label: safeText(200).prefault(''), title: safeText(500).prefault(''),
  paragraphs: z.array(safeText()).min(1).max(1000).refine(p => p.some(s => s.trim()), '文章缺少正文'),
  questions: z.array(questionSchema).max(500).prefault([]),
}).superRefine((p, ctx) => {
  for (const q of p.questions) if (q.evidenceParagraph !== null && q.evidenceParagraph > p.paragraphs.length) ctx.addIssue({ code: 'custom', message: '依据段落超出范围' });
});
export const articleInputSchema = z.object({
  title: safeText(500).transform(v => v.trim()).refine(v => v.length > 0, '标题不能为空'), level: safeText(100).prefault('高中'),
  source: safeText(200).prefault('粘贴导入'), passages: z.array(passageSchema).min(1).max(100),
}).superRefine((a, ctx) => {
  const ids = [...a.passages.map(p => p.id), ...a.passages.flatMap(p => p.questions.map(q => q.id))];
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: '篇章和题目 ID 必须全局唯一' });
});
const timestamp = z.string().datetime({ offset: true });
export const articleLibrarySchema = z.object({
  group: safeText(80).transform(value => value.trim()).prefault(''),
  pinned: z.boolean().prefault(false), archived: z.boolean().prefault(false),
  version: z.number().int().nonnegative().prefault(0),
});
export const articleLibraryPatchSchema = z.object({
  expectedRevision: z.number().int().min(1), expectedLibraryVersion: z.number().int().nonnegative(),
  title: safeText(500).transform(value => value.trim()).refine(value => value.length > 0, '标题不能为空').optional(),
  group: safeText(80).transform(value => value.trim()).optional(),
  pinned: z.boolean().optional(), archived: z.boolean().optional(),
}).refine(value => ['title', 'group', 'pinned', 'archived'].some(key => value[key] !== undefined), '至少选择一项整理操作');
export const articleSchema = z.object({
  id, title: safeText(500).transform(v => v.trim()).refine(v => v.length > 0, '标题不能为空'), level: safeText(100), source: safeText(200),
  revision: z.number().int().min(1), passages: z.array(passageSchema).min(1).max(100),
  createdAt: timestamp, updatedAt: timestamp, library: articleLibrarySchema.prefault({}),
}).superRefine((a, ctx) => {
  const result = articleInputSchema.safeParse(a);
  if (!result.success) for (const issue of result.error.issues) ctx.addIssue(issue);
});
export const ANNOTATION_COLORS = {
  yellow: { label: '黄色', value: '#f6d36b' },
  green: { label: '绿色', value: '#67b69b' },
  purple: { label: '紫色', value: '#9b88d5' },
  blue: { label: '蓝色', value: '#408bc2' },
  pink: { label: '粉色', value: '#dd8cab' },
};
export function annotationAppearance(note) {
  return {
    markStyle: note.markStyle || (note.type === 'sentence' ? 'underline' : 'highlight'),
    color: note.color || ({ phrase: 'green', sentence: 'purple' })[note.type] || 'yellow',
  };
}
export function annotationHighlightStyle(note, state = {}) {
  const { markStyle, color } = annotationAppearance(note);
  const value = ANNOTATION_COLORS[color].value;
  return markStyle === 'underline'
    ? { fill: value, fillOpacity: 0, underlineColor: value, underlineStyle: 'solid', underlineThickness: state.selected ? 3 : 2 }
    : { fill: value, fillOpacity: state.selected ? 0.55 : state.hovered ? 0.42 : 0.3 };
}
const annotationObjectSchema = z.object({
  id, passageId: id, type: z.enum(['highlight', 'word', 'phrase', 'sentence']),
  markStyle: z.enum(['highlight', 'underline']).optional(),
  color: z.enum(['yellow', 'green', 'purple', 'blue', 'pink']).optional(),
  quote: safeText().refine(v => v.length > 0, '引用不能为空'),
  selectors: z.array(z.object({ quote: safeText().refine(v => v.length > 0, '引用不能为空'), start: z.number().int().nonnegative(), end: z.number().int().positive() }).superRefine((s, ctx) => {
    if (s.end <= s.start || s.end - s.start !== s.quote.length) ctx.addIssue({ code: 'custom', message: '选区长度与引用不一致' });
  })).min(1).max(100),
  revision: z.number().int().min(1), paragraph: z.number().int().positive().nullable().prefault(null),
  body: bodySchema.prefault({}), starred: z.boolean().prefault(false),
  review: z.object({ due: timestamp.nullable().prefault(null), interval: z.number().finite().nonnegative().prefault(0) }).prefault({}),
  createdAt: timestamp,
});
export const annotationSchema = annotationObjectSchema.superRefine((n, ctx) => {
  if (n.selectors.map(s => s.quote).join('') !== n.quote) ctx.addIssue({ code: 'custom', message: '引用与选区文本不一致' });
});
export const evidenceSchema = annotationObjectSchema.pick({
  id: true, passageId: true, quote: true, selectors: true, revision: true, paragraph: true, createdAt: true,
}).extend({ questionId: id }).superRefine((e, ctx) => {
  if (e.selectors.map(s => s.quote).join('') !== e.quote) ctx.addIssue({ code: 'custom', message: '引用与选区文本不一致' });
});
const validateNotebookIds = (n, ctx) => {
  const ids = [...n.annotations, ...n.evidence].map(item => item.id);
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: '笔记和依据 ID 不能重复' });
};
const notebookObjectSchema = z.object({
  annotations: z.array(annotationSchema).max(5000).prefault([]),
  evidence: z.array(evidenceSchema).max(5000).prefault([]),
  answers: z.record(id, answerSchema).prefault({}),
  excluded: z.record(id, z.array(answerSchema).max(4).transform(keys => [...new Set(keys)])).prefault({}),
  flags: z.array(id).max(5000).transform(v => [...new Set(v)]).prefault([]),
  submitted: z.array(id).max(100).transform(v => [...new Set(v)]).prefault([]),
  version: z.number().int().nonnegative().prefault(0),
});
export const notebookSchema = notebookObjectSchema.superRefine(validateNotebookIds);
export const actorSchema = z.enum(['teacher', 'student']);
export const backupSchema = z.object({
  schemaVersion: z.literal(1), articles: z.array(articleSchema).max(10000),
  notebooks: z.array(z.object({ articleId: id, actor: actorSchema }).merge(notebookObjectSchema).superRefine(validateNotebookIds)).max(20000),
});
export function emptyNotebook() { return notebookSchema.parse({}); }

// Recogito's container.textContent concatenates <p> text without delimiters.
// Stale notes/evidence retain original references; revision signals mismatch.
export function validateNotebookAlignment(notebook, article) {
  for (const note of [...notebook.annotations, ...(notebook.evidence ?? [])]) {
    if (note.revision > article.revision) throw new Error('笔记或依据版本不能高于文章版本');
    if (note.revision !== article.revision) continue;
    const passage = article.passages.find(p => p.id === note.passageId);
    if (!passage) throw new Error('笔记或依据所属篇章不存在');
    if ('questionId' in note && !passage.questions.some(q => q.id === note.questionId)) throw new Error('依据题目不属于当前篇章');
    const flat = passage.paragraphs.join('');
    if (note.selectors.some(s => flat.slice(s.start, s.end) !== s.quote || s.end > flat.length)) throw new Error('笔记选区与文章正文不一致');
    if (note.paragraph !== null) {
      if (note.paragraph > passage.paragraphs.length) throw new Error('笔记段落超出范围');
      const start = passage.paragraphs.slice(0, note.paragraph - 1).join('').length;
      const end = start + passage.paragraphs[note.paragraph - 1].length;
      if (note.selectors.some(s => s.start < start || s.end > end)) throw new Error('笔记选区不属于指定段落');
    }
  }
}
