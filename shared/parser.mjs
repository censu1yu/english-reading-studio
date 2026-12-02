const uuid = () => globalThis.crypto.randomUUID();
const headingRE = /^(?:Reading|Passage|Text|阅读(?:理解)?|篇章)\s*([A-Z]|\d+)(?:\s*[:：.、\-]\s*(.*))?\s*$/i;
// Normalize only for matching; slices below always retain the original text.
const matchText = text => text.replace(/[！-～]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xFEE0)).replace(/　/g, ' ');
const optionRE = /(?:^|\s)(?:\(([ABCD])\)|([ABCD])\s*[.)、:])\s*/g;
const questionLike = text => /[?？]|^(?:(?:what|why|which|how|where|when|who|whose|choose|select|complete)\b|according\b|the\s+(?:author|writer|passage|text)\b)|[＿_]{2,}/i.test(text);
function questionHeader(line) {
  const normalized = matchText(line);
  const prefixed = normalized.match(/^(?:Q\s*|Question\s+)(?:\((\d+)\)|(\d+))\s*[.)、:]?\s*(.*)$/i);
  const wrapped = normalized.match(/^\((\d+)\)\s*[.、:]?\s*(.*)$/);
  const plain = normalized.match(/^(\d+)(?:\s*([.)、:])\s*|\s+|$)(.*)$/);
  const match = prefixed || wrapped || plain;
  if (!match) return null;
  const number = Number(prefixed ? match[1] || match[2] : match[1]);
  const content = match[match.length - 1];
  // Unqualified four-digit years/long IDs and decimal prose are not question numbers.
  if (!Number.isSafeInteger(number) || (!prefixed && number > 999) || (plain?.[2] === '.' && /^\d/.test(content))) return null;
  return { number, content: line.slice(line.length - content.length), explicit: !!(prefixed || wrapped || plain?.[2]) };
}
function hasQuestionOptions(lines, index, header) {
  if ([...matchText(header.content).matchAll(optionRE)].length) return true;
  // Bound lookahead and stop at structural boundaries, rather than borrowing
  // options from a later question or passage to classify numbered prose.
  for (let next = index + 1; next < Math.min(lines.length, index + 25); next += 1) {
    const line = lines[next].trim();
    if (headingRE.test(matchText(line)) || keyHeadingRE.test(matchText(line)) || questionHeader(line)) break;
    if ([...matchText(line).matchAll(optionRE)].length) return true;
  }
  return false;
}
const keyHeadingRE = /^(?:参考答案|集中答案|答案(?:解析)?|Answer\s*keys?|Answers)\s*[:：]?\s*(.*)$/i;

export function parseReading(text, { title = '英文阅读练习', level = '高中' } = {}) {
  if (typeof text !== 'string') throw new TypeError('阅读内容必须是字符串');
  const warnings = [], passages = [], keyBlocks = [];
  let passage = null, question = null, option = null, paragraph = [], inKeys = false, keyBlock = null;
  const warn = message => { if (!warnings.includes(message)) warnings.push(message); };
  const flushParagraph = () => {
    if (paragraph.length) { passage.paragraphs.push(paragraph.join('\n')); paragraph = []; }
  };
  const ensurePassage = () => {
    if (!passage) { passage = { id: uuid(), label: 'Reading A', title: '', paragraphs: [], questions: [] }; passages.push(passage); }
  };
  const startKeys = (central = false) => {
    keyBlock = { passage, central, followedByPassage: false, keys: new Map() };
    keyBlocks.push(keyBlock); inKeys = true;
  };
  const addKey = (n, value) => {
    if (!keyBlock) startKeys();
    n = Number(n); value = value.toUpperCase();
    const values = keyBlock.keys.get(n) || new Set();
    values.add(value); keyBlock.keys.set(n, values);
    if (values.size > 1) warn(`第 ${n} 题有冲突答案，请校对`);
  };
  const readKeys = line => {
    let rest = matchText(line);
    rest = rest.replace(/(\d+)\s*[-–—~～至]\s*(\d+)\s*[:：.、]?\s*([ABCD](?:[\s,，]*[ABCD])*)/gi, (full, a, b, letters) => {
      const values = letters.replace(/[^ABCD]/gi, '').toUpperCase();
      if (+b < +a || +b - +a + 1 !== values.length) { warn(`答案范围 ${a}-${b} 与答案数量不一致，已保留原文：${full}`); return full; }
      [...values].forEach((v, i) => addKey(+a + i, v)); return '';
    });
    rest = rest.replace(/(?:Q\s*)?(\d+)\s*[.．)、:：-]?\s*([ABCD])\b/gi, (_, n, a) => { addKey(n, a); return ''; });
    rest = rest.replace(/[\s,，;；|]+/g, '').trim();
    if (rest) { warn(`未识别答案信息，已保留：${line}`); ensurePassage(); passage.paragraphs.push(`[未识别答案信息] ${line}`); }
  };
  const lines = text.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '').split('\n');
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line) { if (passage) flushParagraph(); continue; }
    const normalized = matchText(line);
    const heading = normalized.match(headingRE);
    if (heading) {
      if (passage) flushParagraph();
      if (keyBlock) keyBlock.followedByPassage = true;
      keyBlock = null;
      passage = { id: uuid(), label: `Reading ${heading[1].toUpperCase()}`, title: heading[2] || '', paragraphs: [], questions: [] };
      passages.push(passage); question = null; option = null; inKeys = false; continue;
    }
    const keyHeading = normalized.match(keyHeadingRE);
    if (keyHeading) { if (passage) flushParagraph(); startKeys(/^集中答案/.test(line)); if (keyHeading[1]) readKeys(keyHeading[1]); continue; }
    if (inKeys || /^(?:Q\s*)?\d+\s*[-–—~～至]\s*\d+\s*[:：]?\s*[ABCD]{2,}\s*$/i.test(normalized) || /^(?:\d+\s*[.．)、:：]?\s*[ABCD]\s*[,，;；]?\s*){2,}$/i.test(normalized)) {
      if (passage) flushParagraph(); readKeys(line); continue;
    }
    ensurePassage();
    const header = questionHeader(line);
    const nextLine = lines.slice(index + 1, index + 25).find(value => value.trim())?.trim() || '';
    const qmatch = header && (hasQuestionOptions(lines, index, header)
      || questionLike(matchText(header.content))
      || (!header.content && (!nextLine || questionLike(matchText(nextLine)) || questionHeader(nextLine)))
      || (/^(?:Q\s*|Question\s+)/i.test(matchText(line)))
      || (header.explicit && question && header.number === question.number + 1));
    let content = line;
    if (qmatch) {
      flushParagraph();
      question = { id: uuid(), number: header.number, stem: '', options: [], answer: '', explanation: '', evidenceParagraph: null };
      passage.questions.push(question); option = null; content = header.content;
    }
    if (question) {
      // Explicit punctuation is mandatory: Reading A and prose containing "a" are not options.
      const markers = [...matchText(content).matchAll(optionRE)];
      if (markers.length) {
        const prefix = content.slice(0, markers[0].index).trim();
        if (prefix) {
          if (option && !qmatch) option.text += `\n${prefix}`;
          else question.stem += (question.stem ? '\n' : '') + prefix;
        }
        markers.forEach((m, i) => {
          const value = content.slice(m.index + m[0].length, markers[i + 1]?.index ?? content.length).trim();
          const key = m[1] || m[2];
          const existing = question.options.find(o => o.key === key);
          if (existing) { existing.text += `\n${key}. ${value}`; option = existing; warn(`第 ${question.number} 题选项 ${key} 重复，原文已保留`); }
          else { option = { key, text: value }; question.options.push(option); }
        });
      } else if (content) {
        if (option && !qmatch) option.text += `\n${content}`;
        else question.stem += (question.stem ? '\n' : '') + content;
        if (!qmatch && !option) warn(`第 ${question.number} 题包含续行，请检查题干`);
      }
    } else paragraph.push(line);
  }
  if (passage) flushParagraph();
  if (!passages.length) warn('未识别正文，请粘贴文章内容');
  const numbers = new Map(), candidates = new Map(), ambiguous = new Set();
  for (const p of passages) for (const q of p.questions) {
    const matches = numbers.get(q.number) || [];
    matches.push(q); numbers.set(q.number, matches);
  }
  const localPassages = new Set(keyBlocks.filter(b => !b.central && b.followedByPassage).map(b => b.passage));
  for (const block of keyBlocks) {
    // An answer section closed by the next Reading heading belongs to that
    // passage. The final section also belongs locally when earlier passages
    // have their own sections. Otherwise it is an unqualified central key.
    const local = !block.central && (block.followedByPassage || (
      block.passage && passages.filter(p => p !== block.passage).every(p => localPassages.has(p))
      && [...block.keys.keys()].every(n => block.passage.questions.some(q => q.number === n))
    ));
    for (const [number, values] of block.keys) {
      const matches = local ? block.passage?.questions.filter(q => q.number === number) || [] : numbers.get(number) || [];
      if (!matches.length) warn(`答案 ${number} ${[...values].join('/')} 没有对应题目`);
      if (matches.length > 1) {
        warn(`题号 ${number} 重复，答案归属有歧义，请逐题校对`);
        matches.forEach(q => ambiguous.add(q));
        continue;
      }
      for (const q of matches) {
        const combined = candidates.get(q) || new Set();
        values.forEach(v => combined.add(v)); candidates.set(q, combined);
        if (combined.size > 1) warn(`第 ${number} 题有冲突答案，请校对`);
      }
    }
  }
  for (const p of passages) {
    if (!p.paragraphs.some(s => s.trim())) warn(`${p.label} 缺少正文`);
    for (const q of p.questions) {
      if (!q.stem.trim()) warn(`第 ${q.number} 题缺少题干`);
      if (q.options.length !== 4 || q.options.some(o => !o.text.trim())) warn(`第 ${q.number} 题缺少完整 ABCD 选项`);
      const values = candidates.get(q);
      if (!ambiguous.has(q) && values?.size === 1) q.answer = [...values][0];
      else warn(`第 ${q.number} 题未识别唯一答案，请校对`);
    }
  }
  return { title, level, source: '粘贴导入', passages, warnings };
}
