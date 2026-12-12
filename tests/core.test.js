const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../vault/Scripts/lib_core.js');

test('Templater compatibility: default export is a function with attached helpers', () => {
  assert.equal(typeof core, 'function');
  assert.equal(core(), core);
  assert.equal(typeof core.getMode, 'function');
  assert.equal(typeof core.decideNext, 'function');
});

test('getMode & isSkillMode: prefers YAML frontmatter mode, falls back to legacy regex', () => {
  assert.equal(core.getMode('---\ntype: 学习项目\nmode: book\n---\n- 学习方式：技能模式\n'), 'book');
  assert.equal(core.getMode('---\ntype: 学习项目\nmode: skill\n---\n'), 'skill');
  assert.equal(core.isSkillMode('---\nmode: book\n---\n'), false);
  assert.equal(core.isSkillMode('- 学习方式：技能模式（项目驱动）\n'), true);
  assert.equal(core.isSkillMode('- 学习方式：读书模式\n- 技能模式下，不走这里'), false);
});

test('getBookMeta: parses book_profile, source_language, reading_language', () => {
  const m1 = core.getBookMeta('---\nmode: book\nbook_profile: theory\nsource_language: en\nreading_language: zh\n---\n');
  assert.deepEqual(m1, { bookProfile: 'theory', sourceLang: 'en', readingLang: 'zh', needsBilingual: true });

  const m2 = core.getBookMeta('---\nmode: book\n---\n');
  assert.deepEqual(m2, { bookProfile: 'humanities', sourceLang: '', readingLang: 'zh', needsBilingual: false });

  const m3 = core.getBookMeta('---\nmode: book\nsource_language: zh\nreading_language: zh\n---\n');
  assert.equal(m3.needsBilingual, false);
});

test('extractRubric: strips 【得分点】 block and preserves clean question', () => {
  const q = '## 第 2 题\n为什么用 systemd？\n> 【得分点】\n> 1. 守护进程托管\n> 2. 依赖与日志\n> 【/得分点】\n\n**我的回答**：\n';
  const r = core.extractRubric(q, 1);
  assert.equal(r.qno, '2');
  assert.match(r.rubric, /守护进程托管/);
  assert.doesNotMatch(r.clean, /得分点/);
  assert.match(r.clean, /为什么用 systemd/);
});

test('parseQuizResults & scoreOf: uses latest judgement per question', () => {
  const md = [
    '## 第 1 题',
    '> [!failure] ❌ 初次错误',
    '> [!success] ✅ 补答正确',
    '把握：4/5',
    '## 第 2 题',
    '> [!warning] ⚠️ 部分正确',
    '把握：3/5',
    '## 测验总结',
  ].join('\n');
  const res = core.parseQuizResults(md);
  assert.equal(res.length, 2);
  assert.deepEqual(res[0], { q: 1, judge: '✅', conf: 4 });
  assert.deepEqual(res[1], { q: 2, judge: '⚠️', conf: 3 });
  assert.deepEqual(core.scoreOf(res), { got: 1.5, total: 2, text: '1.5/2' });
});

test('parseEndSections: extracts weak points, consolidated items, and flashcards', () => {
  const body = '反馈正文\n## 测验总结\n### 暴露的薄弱点\n- 概念A\n- （无）\n### 已巩固\n- 概念B\n### 卡片草稿\n- 问题1 :: 答案1\n- 无效行\n';
  const sec = core.parseEndSections(body);
  assert.equal(sec.feedback, '反馈正文');
  assert.deepEqual(sec.weak, ['概念A']);
  assert.deepEqual(sec.solid, ['概念B']);
  assert.deepEqual(sec.cards, ['问题1 :: 答案1']);
});

test('settleProgressText: handles 读后 quiz, overdue review, and 已略读/已跳过', () => {
  const prog = [
    '| 章节 | 状态 | 学习日期 | 复习 D+1 | 复习 D+3 | 复习 D+7 | 复习 D+14 | 测验得分 |',
    '|---|---|---|---|---|---|---|---|',
    '| [[章节/00-引言]] | 读前 |  |  |  |  |  |  |',
    '| [[章节/01-概述]] | 未开始 |  |  |  |  |  |  |',
    '| [[章节/02-附录]] | 未开始 |  |  |  |  |  |  |',
    '',
    '## 薄弱点',
    '| 知识点 | 来源 | 发现日期 | 状态 |',
    '|---|---|---|---|',
  ].join('\n');

  const r1 = core.settleProgressText(prog, {
    kind: '读后', chapter: '章节/00-引言', today: '2026-12-12', score: '4/5',
    weak: ['外星共智边界'], solid: [], quiz: '测验/00-测验',
  });
  assert.match(r1.text, /\[\[章节\/00-引言\]\] \| 已测验 \| 2026-12-12 \| 2026-12-13 \| 2026-12-15 \| 2026-12-19 \| 2026-12-26 \| 4\/5 \|/);
  assert.match(r1.text, /\| 外星共智边界 \| \[\[测验\/00-测验\]\] \| 2026-12-12 \| 待巩固 \|/);

  const r2 = core.settleProgressText(r1.text, { kind: '已略读', chapter: '章节/01-概述', today: '2026-12-12' });
  assert.match(r2.text, /\[\[章节\/01-概述\]\] \| 已略读 \| 2026-12-12 \| — \| — \| — \| — \| 略读 \|/);

  const r3 = core.settleProgressText(r2.text, { kind: '已跳过', chapter: '章节/02-附录', today: '2026-12-12' });
  assert.match(r3.text, /\[\[章节\/02-附录\]\] \| 已跳过 \| 2026-12-12 \| — \| — \| — \| — \| 跳过 \|/);

  // dueReviews ignores 已略读 / 已跳过 and picks due D+1
  const due = core.dueReviews(r3.text, '2026-12-13');
  assert.deepEqual(due, [{ link: '章节/00-引言', date: '2026-12-13', which: 'D+1' }]);
});

test('parseBlueprintRows: extracts 精读 / 略读 / 跳过 recommendations', () => {
  const bp = [
    '| 章 | 字数 | 小节 | 建议 | 理由 |',
    '|---|---|---|---|---|',
    '| [[00-Introduction]] | 4210 | 3 | 精读 | 核心论点 |',
    '| 01-Background | 2100 | 2 | 略读 | 背景铺垫 |',
    '| 09-Acknowledgements | 500 | 1 | 跳过 | 致谢 |',
  ].join('\n');
  const map = core.parseBlueprintRows(bp);
  assert.equal(map[0].plan, '精读');
  assert.equal(map[1].plan, '略读');
  assert.equal(map[9].plan, '跳过');
});

test('targetUnitNo: ignores 资料/参考/ and picks first 未开始', () => {
  const rows = [
    { link: '章节/01-a', status: '已测验', no: 1 },
    { link: '章节/02-b', status: '未开始', no: 2 },
  ];
  assert.equal(core.targetUnitNo('学习/linux', '学习/linux/资料/参考/ref-06.md', rows), 2);
  assert.equal(core.targetUnitNo('学习/linux', '学习/linux/章节/01-a.md', rows), 1);
});

test('decideNext: covers prep, roadmap, blueprint, skimReview, skip, cards, done', () => {
  const basePrep = { exists: true, fm: { 练习环境: '无' }, items: [] };
  assert.equal(core.decideNext({ prep: { exists: false }, skill: true }).kind, 'prepCreate');
  assert.equal(core.decideNext({ prep: basePrep, skill: true, hasRoadmap: false, rows: [], due: [] }).kind, 'roadmap');
  assert.equal(core.decideNext({ prep: basePrep, skill: false, rows: [], books: ['book.epub'], due: [] }).kind, 'import');

  // Blueprint recommended before starting any chapter in book mode
  const unstarted = [{ link: '章节/00', status: '未开始', no: 0 }];
  assert.equal(core.decideNext({
    prep: basePrep, skill: false, rows: unstarted, hasBlueprint: false, current: null, due: [], quizzes: [],
  }).kind, 'blueprint');

  // Skim chapter branch
  assert.equal(core.decideNext({
    prep: basePrep, skill: false, rows: [{ link: '章节/01', status: '读前', no: 1 }],
    hasBlueprint: true, current: { no: 1, note: {}, summary: true, plan: '略读' }, due: [], quizzes: [],
  }).kind, 'skimReview');

  // Skip chapter branch
  assert.equal(core.decideNext({
    prep: basePrep, skill: false, rows: [{ link: '章节/09', status: '未开始', no: 9 }],
    hasBlueprint: true, current: null, nextNo: 9, nextPlan: '跳过', due: [], quizzes: [],
  }).kind, 'skip');
});
