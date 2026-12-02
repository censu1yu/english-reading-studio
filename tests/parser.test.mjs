import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReading } from '../shared/parser.mjs';
import { SAMPLE_TEXT, SAMPLE_ARTICLE } from '../shared/sample.mjs';
import { articleInputSchema, articleSchema } from '../shared/schema.mjs';
const opts = 'A. one B. two C. three D. four';
const section = (label, number = 1) => `Reading ${label}\nBody ${label}.\n${number}. Why? ${opts}`;

test('independent per-passage answer sections bind repeated number 1 to A/B', () => {
  for (const heading of ['答案：', 'Answer key:', '参考答案：']) {
    const parsed = parseReading(`${section('A')}\n${heading} 1 A\n${section('B')}\n${heading} 1 B`);
    assert.deepEqual(parsed.passages.map(p => p.questions[0].answer), ['A', 'B']);
    assert.deepEqual(parsed.warnings, []);
  }
});
test('three independent answer blocks support ranges and spaced lines', () => {
  const parsed = parseReading(['A', 'B', 'C'].map((label, i) => `${section(label)}\n2. Next? ${opts}\nAnswer key\n1-2 ${['AB', 'BC', 'CD'][i]}`).join('\n'));
  assert.deepEqual(parsed.passages.map(p => p.questions.map(q => q.answer)), [['A','B'], ['B','C'], ['C','D']]);
  assert.deepEqual(parsed.warnings, []);
});
test('unqualified central keys with repeated question numbers leave all answers blank', () => {
  for (const heading of ['答案：', '集中答案：', 'Answer key:']) {
    const parsed = parseReading(`${section('A')}\n${section('B')}\n${heading} 1 A`);
    assert.deepEqual(parsed.passages.map(p => p.questions[0].answer), ['', '']);
    assert.ok(parsed.warnings.some(w => w.includes('歧义')));
  }
});
test('central keys bind globally unique numbers across multiple passages', () => {
  const parsed = parseReading(`${section('A', 21)}\n${section('B', 22)}\n答案：21 A 22 B`);
  assert.deepEqual(parsed.passages.map(p => p.questions[0].answer), ['A', 'B']);
  assert.deepEqual(parsed.warnings, []);
});
test('conflicting answers remain blank even if the first answer is repeated later', () => {
  const parsed = parseReading(`${section('A')}\n答案：1 A\n1 B\n1 A`);
  assert.equal(parsed.passages[0].questions[0].answer, '');
  assert.ok(parsed.warnings.some(w => w.includes('冲突')));
});
test('conflicts across multiple answer sections cannot overwrite an earlier key', () => {
  const parsed = parseReading(`${section('A')}\n答案：1 A\n参考答案：1 B`);
  assert.equal(parsed.passages[0].questions[0].answer, '');
  assert.ok(parsed.warnings.some(w => w.includes('冲突')));
});
test('duplicate numbers within one passage are ambiguous even with a local answer block', () => {
  const parsed = parseReading(`${section('A')}\n1. Duplicate? ${opts}\n答案：1 A\n${section('B', 2)}\n答案：2 B`);
  assert.deepEqual(parsed.passages[0].questions.map(q => q.answer), ['', '']);
  assert.equal(parsed.passages[1].questions[0].answer, 'B');
  assert.ok(parsed.warnings.some(w => w.includes('重复')));
});
test('explicit central key cannot override independently resolved duplicate numbers', () => {
  const parsed = parseReading(`${section('A')}\n答案：1 A\n${section('B')}\n答案：1 B\n集中答案：1 A`);
  assert.deepEqual(parsed.passages.map(p => p.questions[0].answer), ['', '']);
  assert.ok(parsed.warnings.some(w => w.includes('歧义')));
});

test('original sample has three questions, answers and explanations', () => {
  const parsed = parseReading(SAMPLE_TEXT);
  assert.equal(parsed.passages.length, 1);
  assert.equal(parsed.passages[0].paragraphs.length, 3);
  assert.deepEqual(parsed.passages[0].questions.map(q => q.answer), ['B', 'C', 'A']);
  assert.deepEqual(parsed.warnings, []);
  assert.ok(articleSchema.safeParse(SAMPLE_ARTICLE).success);
  assert.ok(SAMPLE_ARTICLE.passages[0].questions.every(q => q.explanation));
});
test('Reading A through D are headings, never answer options', () => {
  const parsed = parseReading(['A', 'B', 'C', 'D'].map((key, i) => `Reading ${key}\nBody ${key}.\n${i + 21}. Question?\n${opts}`).join('\n'));
  assert.equal(parsed.passages.length, 4);
  assert.deepEqual(parsed.passages.map(p => p.label), ['Reading A', 'Reading B', 'Reading C', 'Reading D']);
  assert.ok(parsed.passages.every(p => p.questions[0].options.length === 4));
  const ids = parsed.passages.flatMap(p => [p.id, ...p.questions.map(q => q.id)]);
  assert.equal(new Set(ids).size, ids.length);
});
test('all required number formats work', () => {
  const parsed = parseReading(`Body.\n21. First? ${opts}\n22) Second? ${opts}\n23、Third? ${opts}\nQ24 Fourth? ${opts}\n答案：21 A 22 B 23 C 24 D`);
  assert.deepEqual(parsed.passages[0].questions.map(q => q.number), [21, 22, 23, 24]);
  assert.deepEqual(parsed.passages[0].questions.map(q => q.answer), ['A', 'B', 'C', 'D']);
});
test('multiline options and continuation retain text', () => {
  const parsed = parseReading('Body.\n21. Why\ndoes it matter?\nA. first\ncontinued first\nB) second\nC、third\nD: fourth\nAnswer key: 21 B');
  const q = parsed.passages[0].questions[0];
  assert.equal(q.stem, 'Why\ndoes it matter?');
  assert.equal(q.options[0].text, 'first\ncontinued first');
  assert.equal(q.answer, 'B');
});
test('compact and spaced answer ranges map to exact question numbers', () => {
  const questions = Array.from({ length: 5 }, (_, i) => `${21 + i}. Why? ${opts}`).join('\n');
  for (const key of ['21-25 ABCDA', 'Answer key\n21–25 A B C D A']) {
    const parsed = parseReading(`Body.\n${questions}\n${key}`);
    assert.deepEqual(parsed.passages[0].questions.map(q => q.answer), [...'ABCDA']);
  }
});
test('paragraph boundaries and soft wraps are retained; question-free articles save', () => {
  const parsed = parseReading('Reading A: A title\r\nFirst line\r\ncontinued.\r\n\r\nSecond paragraph.');
  assert.equal(parsed.passages[0].title, 'A title');
  assert.deepEqual(parsed.passages[0].paragraphs, ['First line\ncontinued.', 'Second paragraph.']);
  assert.ok(articleInputSchema.safeParse(parsed).success);
  assert.deepEqual(parsed.warnings, []);
});
test('missing body and incomplete options produce warnings', () => {
  const parsed = parseReading('Reading A\n21. Why?\nA. only');
  assert.ok(parsed.warnings.some(w => w.includes('缺少正文')));
  assert.ok(parsed.warnings.some(w => w.includes('ABCD')));
  assert.equal(articleInputSchema.safeParse(parsed).success, false);
  assert.ok(parseReading('').warnings.some(w => w.includes('正文')));
});
test('unrecognized keys, mismatched ranges and unmatched answers are not silently lost', () => {
  const parsed = parseReading(`Body.\n21. Why? ${opts}\n答案：21 A 22 B\n21-25 AB\nThis is unexpected.`);
  assert.equal(parsed.passages[0].questions[0].answer, 'A');
  assert.ok(parsed.warnings.some(w => w.includes('22 B')));
  assert.ok(parsed.warnings.some(w => w.includes('数量不一致')));
  assert.ok(parsed.passages[0].paragraphs.some(p => p.includes('21-25 AB')));
  assert.ok(parsed.passages[0].paragraphs.some(p => p.includes('This is unexpected')));
});
test('duplicate question numbers and conflicting answers warn without losing questions', () => {
  const parsed = parseReading(`Reading A\nBody.\n21. Why? ${opts}\nReading B\nOther body.\n21. Why else? ${opts}\n答案：21 A\n21 B`);
  assert.equal(parsed.passages.flatMap(p => p.questions).length, 2);
  assert.ok(parsed.warnings.some(w => w.includes('重复')));
  assert.ok(parsed.warnings.some(w => w.includes('冲突')));
});
test('duplicate options and unknown continuation are preserved', () => {
  const parsed = parseReading('Body.\n21. Why?\nA. first\nA. duplicated\nuncertain footer');
  assert.ok(parsed.passages[0].questions[0].options[0].text.includes('duplicated\nuncertain footer'));
  assert.ok(parsed.warnings.some(w => w.includes('重复')));
});

test('pasted number variants support options lookahead and preserve fullwidth content', () => {
  for (const prefix of ['21.', '21．', '21)', '21）', '(21)', '（21）', '21:', '21：', '21、', '21 ', '２１．', '（２１）', '２１　', 'Q21', 'Question 21']) {
    const parsed = parseReading(`Body.\n${prefix} The best title is\nＡ．ｏｎｅ\n（Ｂ）two\nC) three\nD：four\n答案：２１ Ｂ`);
    const [question] = parsed.passages[0].questions;
    assert.ok(question, prefix);
    assert.equal(question.number, 21, prefix);
    assert.equal(question.stem, 'The best title is', prefix);
    assert.deepEqual(question.options.map(option => option.key), [...'ABCD'], prefix);
    assert.equal(question.options[0].text, 'ｏｎｅ', prefix);
    assert.equal(question.answer, 'B', prefix);
    assert.ok(articleInputSchema.safeParse(parsed).success, prefix);
  }
});

test('standalone numbers allow blank lines, wrapped stems and empty stems', () => {
  for (const prefix of ['21', '21.', '(21)', '（２１）', '２１：']) {
    const parsed = parseReading(`Body.\n${prefix}\n\nThe best title\nfor this passage is\n${opts}`);
    assert.equal(parsed.passages[0].questions[0].stem, 'The best title\nfor this passage is', prefix);
    assert.equal(parsed.passages[0].questions[0].options.length, 4, prefix);
  }
  const parsed = parseReading(`Body.\n21\n${opts}`);
  assert.equal(parsed.passages[0].questions[0].stem, '');
  assert.ok(parsed.warnings.some(warning => warning.includes('缺少题干')));
});

test('incomplete question drafts survive with missing options, answers or stems', () => {
  const parsed = parseReading('Body.\n21 Why does this matter?\n22. Choose the best title\nA. Only option\n23.\n24');
  const questions = parsed.passages[0].questions;
  assert.deepEqual(questions.map(question => question.number), [21, 22, 23, 24]);
  assert.deepEqual(questions.map(question => question.options.length), [0, 1, 0, 0]);
  assert.deepEqual(questions.map(question => question.stem), ['Why does this matter?', 'Choose the best title', '', '']);
  assert.ok(questions.every(question => question.answer === ''));
  assert.ok(articleInputSchema.safeParse(parsed).success);
  assert.ok(parsed.warnings.some(warning => warning.includes('缺少题干')));
  assert.ok(parsed.warnings.some(warning => warning.includes('ABCD')));
});

test('years, long IDs, decimals and ordinary numbered prose remain body text', () => {
  const body = '2024 was an important year.\n2025. The project expanded.\n123456: Reference ID.\n3.14 is a decimal.\n12 workers arrived.\n13. The warehouse opened.\n14) Inventory record.';
  const parsed = parseReading(`${body}\n21 What happened?\n${opts}`);
  assert.deepEqual(parsed.passages[0].paragraphs, [body]);
  assert.deepEqual(parsed.passages[0].questions.map(question => question.number), [21]);
  const prose = parseReading('12 workers arrived.\n13. The warehouse opened.');
  assert.deepEqual(prose.passages[0].questions, []);
});

test('lookahead cannot borrow options across passage, answer or distant boundaries', () => {
  for (const boundary of ['Reading B\nBody B.', 'Answer key: 21 A', Array(26).fill('Ordinary continuation.').join('\n')]) {
    const parsed = parseReading(`Body.\n12 workers arrived.\n${boundary}\n${opts}`);
    assert.ok(!parsed.passages.flatMap(passage => passage.questions).some(question => question.number === 12));
  }
});

test('numbered years and decimal option continuations do not create new questions', () => {
  const parsed = parseReading('Body.\n21. Why?\nA. first\n2024. annual record\n3.14 is a decimal\nB. second\nC. third\nD. fourth');
  assert.deepEqual(parsed.passages[0].questions.map(question => question.number), [21]);
  assert.equal(parsed.passages[0].questions[0].options[0].text, 'first\n2024. annual record\n3.14 is a decimal');
});

test('question-only parsing yields editable drafts without invented body', () => {
  const parsed = parseReading(`（２１）Why?\n${opts}\n22 What else?\n答案：21 A 22 B`);
  assert.deepEqual(parsed.passages[0].paragraphs, []);
  assert.deepEqual(parsed.passages[0].questions.map(question => question.number), [21, 22]);
  assert.deepEqual(parsed.passages[0].questions.map(question => question.answer), ['A', 'B']);
  assert.equal(articleInputSchema.safeParse(parsed).success, false);
});
