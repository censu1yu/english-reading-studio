import { parseReading } from './parser.mjs';

export const SAMPLE_TEXT = `Reading A: A Garden That Teaches
When Maya joined her school's garden club, she expected to learn only how to grow vegetables. Instead, she discovered that a small garden could connect science, technology, and everyday life.

The students, who had designed a simple sensor that measured how much water remained in the soil, shared their results with younger children who were learning why plants need different amounts of water. They checked the sensor each morning, but they also touched the soil because a number on a screen could not tell the whole story.

After several weeks, the club used less water without harming the plants. Maya learned that useful technology does not replace careful observation; it helps people ask better questions.

21. What did Maya expect to learn at first?
A. How to build computers. B. How to grow vegetables. C. How to teach art. D. How to sell flowers.
22) Why did the students touch the soil?
A. To clean the sensor. B. To make the garden larger. C. To check information beyond the screen. D. To remove all the water.
Q23 What is the main lesson of the passage?
A. Technology can support careful observation. B. Screens always provide complete answers. C. Gardens need no water. D. Younger children should not use sensors.
答案：21 B 22 C 23 A`;

const parsed = parseReading(SAMPLE_TEXT, { title: 'A Garden That Teaches', level: '高中' });
const explanations = [
  '第一段明确写道，她最初只期待学习种植蔬菜。',
  '第二段说明屏幕上的数字不能说明全部情况，因此学生也用手触摸土壤进行观察。',
  '末段总结：实用技术不是替代仔细观察，而是帮助人们提出更好的问题。',
];
const now = '2026-01-01T00:00:00.000Z';
export const SAMPLE_ARTICLE = {
  id: 'sample-garden-article', title: parsed.title, level: parsed.level, source: parsed.source,
  revision: 1, createdAt: now, updatedAt: now,
  passages: parsed.passages.map((p, i) => ({ ...p, id: `sample-garden-passage-${i + 1}`,
    questions: p.questions.map((q, j) => ({ ...q, id: `sample-garden-question-${q.number}`, explanation: explanations[j], evidenceParagraph: j + 1 })),
  })),
};
