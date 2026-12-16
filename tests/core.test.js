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

  // Milestone Feynman trigger: book mode every 3 completed chapters
  const threeDone = [
    { link: '章节/00', status: '已测验', no: 0 },
    { link: '章节/01', status: '已掌握', no: 1 },
    { link: '章节/02', status: '复习中', no: 2 },
    { link: '章节/03', status: '未开始', no: 3 },
  ];
  assert.equal(core.decideNext({
    prep: basePrep, skill: false, rows: threeDone, hasBlueprint: true,
    current: null, nextNo: 3, due: [], quizzes: [], feynmanDoneStage: 0,
  }).kind, 'feynmanMilestone');
  assert.equal(core.decideNext({
    prep: basePrep, skill: false, rows: threeDone, hasBlueprint: true,
    current: null, nextNo: 3, due: [], quizzes: [], feynmanDoneStage: 1,
  }).kind, 'next');
});

test('splitCardAnswer: handles explicit ||| separator and legacy single-line cards', () => {
  const s1 = core.splitCardAnswer('`-name` 选项 ||| 不加 `-name` 会被 find 当成起点路径报错');
  assert.equal(s1.answer, '`-name` 选项');
  assert.match(s1.explain, /起点路径/);

  const s2 = core.splitCardAnswer('`/var/lib/app/log`：每个 `..` 退回上一级，`../` 退到 `/var/lib/app`，再进入 `log`。');
  assert.equal(s2.answer, '`/var/lib/app/log`');
  assert.match(s2.explain, /退回上一级/);

  const s3 = core.splitCardAnswer('次数在前、内容在后');
  assert.equal(s3.answer, '次数在前、内容在后');
  assert.equal(s3.explain, '');
});

test('parseReviewDays & settleProgressText: supports low-frequency D+3/D+14/D+30 schedule', () => {
  assert.deepEqual(core.parseReviewDays('3,14,30'), [3, 14, 30]);
  const prog = [
    '| 课程 | 状态 | 学习日期 | 复习 D+1 | 复习 D+3 | 复习 D+7 | 复习 D+14 | 测验得分 |',
    '|---|---|---|---|---|---|---|---|',
    '| [[章节/08-进程]] | 读前 |  |  |  |  |  |  |',
    '',
    '## 薄弱点',
    '| 知识点 | 来源 | 发现日期 | 状态 |',
    '|---|---|---|---|',
  ].join('\n');
  const r = core.settleProgressText(prog, {
    kind: '读后', chapter: '章节/08-进程', today: '2026-12-16', score: '4/5',
    weak: [], solid: [], quiz: '测验/08', reviewDays: [3, 14, 30],
  });
  assert.match(r.text, /\[\[章节\/08-进程\]\] \| 已测验 \| 2026-12-16 \| — \| 2026-12-19 \| 2026-12-30 \| 2027-01-15 \| 4\/5 \|/);
  // D+1 slot is —, so dueReviews on 2026-12-17 returns empty, and on 2026-12-19 returns D+3
  assert.deepEqual(core.dueReviews(r.text, '2026-12-17'), []);
  assert.deepEqual(core.dueReviews(r.text, '2026-12-19'), [{ link: '章节/08-进程', date: '2026-12-19', which: 'D+3' }]);
});

test('skipDueReviews & parseSkippedReviews: marks cell with ⏭ and records into pending table', () => {
  const prog = [
    '| 课程 | 状态 | 学习日期 | 复习 D+1 | 复习 D+3 | 复习 D+7 | 复习 D+14 | 测验得分 |',
    '|---|---|---|---|---|---|---|---|',
    '| [[章节/02-文本]] | 复习中 | 2026-11-06 | 2026-11-07 ✅ | 2026-11-16 ✅ | 2026-12-13 | 2026-12-20 | 2/4 |',
    '',
    '## 学习日志',
  ].join('\n');
  const res = core.skipDueReviews(prog, [{ link: '章节/02-文本', which: 'D+7' }], '2026-12-16');
  assert.equal(res.skipped.length, 1);
  assert.match(res.text, /2026-12-13 ⏭/);
  assert.match(res.text, /## 跳过的复习（有空补回）/);
  // Marked ⏭ is no longer returned by dueReviews
  assert.deepEqual(core.dueReviews(res.text, '2026-12-16'), []);
  const pending = core.parseSkippedReviews(res.text);
  assert.deepEqual(pending, [{ link: '章节/02-文本', which: 'D+7', date: '2026-12-13', skippedDate: '2026-12-16' }]);
});

test('extractCheckMistakes & collectLessonWeakness: extracts failed tasks and aggregates 4 sources', () => {
  const checkMd = [
    '# 第 07 课验收结果',
    '- ❌ 任务2：findmnt --verify 校验通过',
    '  - 提示：SwapSource 应为 /swapfile',
  ].join('\n');
  const mistakes = core.extractCheckMistakes(checkMd, 7);
  assert.equal(mistakes.length, 1);
  assert.equal(mistakes[0].key, '[L07-任务2]');
  assert.match(mistakes[0].cardDraft, /\|\|\|/);

  const progress = [
    '## 薄弱点',
    '| 知识点 | 来源 | 发现日期 | 状态 |',
    '|---|---|---|---|',
    '| [L07-任务2] SwapSource 写错（高把握错误） | [[学习/linux运维/实操/07-验收结果]] | 2026-12-16 | 待巩固 |',
  ].join('\n');
  const w = core.collectLessonWeakness(7, {
    lessonTitle: '07-磁盘分区与挂载',
    progress,
    checkMd,
    qaEntries: [{ title: '07-fstab 问题', source: '学习/linux运维/章节/07-磁盘分区与挂载' }],
    deckCards: [{ q: '07课 swapfile 权限是多少？', a: '600', ease: 210, ivl: 2 }],
  });
  assert.equal(w.weakPoints.length, 1);
  assert.equal(w.weakPoints[0].highConf, true);
  assert.equal(w.failedChecks.length, 1);
  assert.equal(w.qaTopics.length, 1);
  assert.equal(w.hardCards.length, 1);
  assert.equal(w.totalSignals, 4);
});
