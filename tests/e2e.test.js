const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const CORE = require('../vault/Scripts/lib_core.js');
const LINT = require('../vault/Scripts/lib_lint.js');
const CANVAS = require('../vault/Scripts/lib_canvas.js');
const INDEX = require('../vault/Scripts/lib_index.js');
const AI = require('../vault/Scripts/lib_ai.js');
const ASK = require('../vault/Scripts/ask_claude.js');

const REPO = path.join(__dirname, '..');

test('全局契约：根目录 VERSION 与 lib_study.js 内 VERSION 常量严格一致', () => {
  const rootVer = fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim();
  const studySrc = fs.readFileSync(path.join(REPO, 'vault', 'Scripts', 'lib_study.js'), 'utf8');
  const m = studySrc.match(/const VERSION\s*=\s*['"]v?([^'"]+)['"]/);
  assert.ok(m, 'lib_study.js must declare const VERSION');
  assert.equal(m[1], rootVer, `lib_study.js VERSION (${m[1]}) !== root VERSION (${rootVer})`);
});

test('全局契约：AI 模型切换、快速模型翻译与表格管道兜底正常', () => {
  const s = AI.readAISettings({
    AI后端: 'agy',
    agy路径: 'agy',
    agy模型: 'gemini-4-hydrogen-medium',
    agy快速模型: 'gemini-4-hydrogen-low',
  });
  assert.equal(AI.currentModelLabel(s), 'gemini-4-hydrogen-medium');
  const mainCall = AI.buildCall(s, { edit: true, model: '' });
  assert.ok(mainCall.args.includes('gemini-4-hydrogen-medium'));
  const fastCall = AI.buildCall(s, { edit: false, model: 'haiku' });
  assert.ok(fastCall.args.includes('gemini-4-hydrogen-low'));

  // 表格管道兜底：反引号内 | 转 <code>&#124;</code>，双链内 | 转 \|
  const tbl = '| 命令 | 链接 |\n|---|---|\n| `a | b` | [[学习/a|别名]] |';
  const fixed = AI.fixTablePipes(tbl);
  assert.equal(fixed.n, 2);
  assert.match(fixed.text, /<code>a &#124; b<\/code>/);
  assert.match(fixed.text, /\[\[学习\/a\\\|别名\]\]/);
});

test('答题意图分类 classifyAnswer：精准区分正常否定回答与真正求提示', () => {
  // 1. 真实踩坑场景：以「不会」开头的正常完整回答 → 必须是 normal！
  const realAns = [
    '1.',
    '```bash',
    'apt update',
    '```',
    '2. 不会导致线上正在运行的 Linux 或者 MySQL 被自动升级重启。它只是连接镜像站去算一下新安装包的依赖，不会对现有正在运行的程序造成影响。',
  ].join('\n');
  assert.deepEqual(CORE.classifyAnswer(realAns, '读后'), { answerKind: 'normal', stuckParts: [] });

  // 2. 其他正常否定回答
  assert.equal(CORE.classifyAnswer('不会，因为 apt update 只刷新本地索引缓存', '读后').answerKind, 'normal');
  assert.equal(CORE.classifyAnswer('不知道密码时依然可以用 SSH 公钥认证登录', '读后').answerKind, 'normal');
  assert.equal(CORE.classifyAnswer('1. 不会触发重启\n2. 因为它是只读操作', '读后').answerKind, 'normal');

  // 3. 真正求提示（整行/整小问仅写不会、不知道、?，或显式卡住了/没思路/看答案）
  assert.deepEqual(CORE.classifyAnswer('1. apt update\n2. 不会', '读后'), { answerKind: 'stuck', stuckParts: [2] });
  assert.deepEqual(CORE.classifyAnswer('1. ?\n2. 不知道。', '读后'), { answerKind: 'stuck', stuckParts: [1, 2] });
  assert.equal(CORE.classifyAnswer('卡住了，我只记得要先更新缓存', '读后').answerKind, 'stuck');
  assert.equal(CORE.classifyAnswer('看答案', '读后').answerKind, 'stuck');
  assert.equal(CORE.classifyAnswer('不会', '读后').answerKind, 'stuck');

  // 4. 提前结束 & 费曼模式
  assert.equal(CORE.classifyAnswer('结束。', '读后').answerKind, 'end');
  assert.equal(CORE.classifyAnswer('不会', '费曼').answerKind, 'normal');
});

test('全流程环环相扣端到端集成测试：讲义质检 → 划线提问 → 测验批改结算 → 进度/复习 → Canvas → 全库索引幂等', () => {
  const projectDir = '学习/e2e-demo';
  const projectName = 'e2e-demo';

  // Stage 1: 项目模式识别
  const claudeMd = '---\ntype: 学习项目\nmode: skill\nschema_version: 2\n---\n# 学习项目：e2e-demo\n';
  assert.equal(CORE.isSkillMode(claudeMd), true);

  // Stage 2: 讲义生成 + 0-Token 质检门禁（先教后考 + 新参数拆解 + 实操不空降）
  const lessonPath = `${projectDir}/章节/01-包管理基础.md`;
  let lessonMd = [
    '---', 'type: 章节', 'project: "e2e-demo"', 'unit: "01"', 'status: 读前', '---',
    '## 读前问题',
    '1. `apt update` 会升级软件吗？',
    '   - 我的猜测：不会',
    '## 讲义',
    '### 一、两层包管理架构',
    '`apt update` 只更新本地软件源索引；`dpkg -S /usr/bin/ss`（`-S` 按文件反查归属包）反查命令来源。',
    '> [!question]- ⏸ 停一下自测：怎么反查 `/usr/bin/ss` 属于哪个包？',
    '> 用 `dpkg -S /usr/bin/ss` 查询。',
    '## 实操任务',
    '1. 运行 `dpkg -S /usr/bin/ss` 并记录结果。',
    '## 排障与扩展附录',
    '> [!note]- 速查',
    '> 无',
    '## 我的总结',
    'apt 管联网依赖和索引，dpkg 管本地拆箱。',
  ].join('\n');
  const lintRes = LINT.lintSkillLesson(lessonMd, { knownCommands: new Set(LINT.BASE_SHELL_CMDS) });
  assert.equal(lintRes.ok, true, JSON.stringify(lintRes));
  assert.equal(CORE.summaryWritten(lessonMd), true);

  // Stage 3: 阅读模式在行内代码反引号内划线提问 → 合法无方括号文件名 + 跳出反引号回写
  const qaBase = ASK.buildQaBaseName('01', 'dpkg -S /usr/bin/ss', '20261219-120000');
  assert.ok(!/[\[\]]/.test(qaBase));
  const qaPath = `${projectDir}/问答/${qaBase}.md`;
  const qaLink = qaPath.replace(/\.md$/, '');
  const marked = ASK.insertInlineMark(lessonMd, 'dpkg -S', qaLink);
  assert.equal(marked.replaced, true);
  assert.ok(marked.content.includes(`\`dpkg -S /usr/bin/ss\` [[${qaLink}|❓]]`));
  lessonMd = marked.content;

  // Stage 4: 测验题库质检 → 剥离得分点 → 答题分类 → 批改算分 → 反肤浅卡片过滤
  const rawQ1 = [
    '## 第 1 题',
    '> [!question] 题型：排障场景',
    '> 1. `apt install` 报 404 怎么办？',
    '> 2. 该命令会不会自动重启线上 nginx？',
    '',
    '【得分点】',
    '- 先运行 apt update 刷新本地索引',
    '- 不会重启，apt update 仅更新清单不改已装软件',
    '【/得分点】',
    '',
    '**我的回答：**',
  ].join('\n');
  assert.equal(LINT.lintQuizBank([rawQ1], { knownCommands: new Set(LINT.BASE_SHELL_CMDS), lessonMd }).ok, true);
  const { clean: cleanQ1, rubric } = CORE.extractRubric(rawQ1);
  assert.ok(!cleanQ1.includes('【得分点】'));
  assert.ok(rubric.includes('apt update'));

  // 用户作答以「不会」开头 → 必须判 normal
  const userAns = '1. apt update\n2. 不会导致 nginx 自动重启，因为它只拉取索引清单。';
  assert.equal(CORE.classifyAnswer(userAns, '读后').answerKind, 'normal');

  const quizPath = `${projectDir}/测验/01-包管理基础 读后 20261219-1210.md`;
  const quizMd = [
    '---', 'type: 测验', 'kind: 读后', 'unit: "01"', `chapter: "[[${projectDir}/章节/01-包管理基础]]"`,
    'settled: 2026-12-19', 'status: 已完成', '---',
    cleanQ1,
    userAns,
    '',
    '把握：4/5',
    '',
    '> [!warning] ⚠️ 部分正确',
    '> 方向对，漏了 404 的原因是旧缓存版本已下架。',
  ].join('\n');
  const aiEndBody = [
    '### 暴露的薄弱点',
    '- `apt install` 报 404 往往是本地索引缓存过期，镜像站已下架旧版本',
    '### 卡片草稿',
    '- 第 01 课实操任务1 验收要求是什么？ :: 检查 ~/practice/01/out',
    '- 为什么 `apt install` 会报 404 Not Found，该怎么修？ :: 本地索引缓存过期、镜像站已下架旧版本；先执行 `apt update` 刷新索引',
  ].join('\n');
  const end = CORE.parseEndSections(aiEndBody);
  const cardFilter = LINT.lintCardDrafts(end.cards);
  assert.equal(cardFilter.rejected.length, 1);
  assert.equal(cardFilter.kept.length, 1);

  // Stage 5: 进度表结算 + D+3 到期复习筛查
  const progressBefore = [
    '# 学习进度',
    '## 课程进度',
    '| 课程 | 状态 | 学习日期 | 复习 D+1 | 复习 D+3 | 复习 D+7 | 复习 D+14 | 测验得分 |',
    '|---|---|---|---|---|---|---|---|',
    `| [[${projectDir}/章节/01-包管理基础]] | 读前 |  |  |  |  |  |  |`,
    '',
    '## 薄弱点',
    '| 知识点 | 来源 | 日期 | 状态 |',
    '|---|---|---|---|',
  ].join('\n');
  const settled = CORE.settleProgressText(progressBefore, {
    kind: '读后', chapter: `${projectDir}/章节/01-包管理基础`,
    today: '2026-12-19', scoreText: '0.5/1', reviewDays: [3, 14, 30],
    quizLink: quizPath.replace(/\.md$/, ''), weak: end.weak, consolidated: [],
  });
  assert.match(settled.text, /已测验 \| 2026-12-19 \| — \| 2026-12-22/);
  const dueOnD3 = CORE.dueReviews(settled.text, '2026-12-22');
  assert.equal(dueOnD3.length, 1);
  assert.equal(dueOnD3[0].which, 'D+3');

  // Stage 6: JSON Canvas 1.0 知识地图 & 费曼拓扑白板
  const roadmapText = '## M1 基础\n| 课 | 主题 |\n|---|---|\n| 01 | 包管理基础 |\n';
  const skillCanvas = CANVAS.buildSkillCanvas({
    projectDir, name: projectName, roadmapText,
    progressRows: CORE.parseProgressRows(settled.text),
    existingFiles: new Set([lessonPath]), weakUnits: new Set(['01']),
  });
  assert.equal(CANVAS.validateCanvas(skillCanvas).ok, true);
  const feynmanCanvas = CANVAS.buildFeynmanCanvas({
    projectName, chapterTitle: '01-包管理基础',
    concepts: ['apt update 索引缓存', 'dpkg -S 反查归属包', 'deb822 软件源', 'Signed-By 公钥隔离'],
    scenarios: ['生产报 404 Not Found 怎么排障？'],
  });
  assert.equal(CANVAS.validateCanvas(feynmanCanvas).ok, true);

  // Stage 7: 0-Token 全库索引引擎 + 严格幂等校验
  const dictText = '| 概念 | 匹配词 | 主讲课 | 一句话定义 |\n|---|---|---|---|\n| dpkg 与 apt | dpkg, apt, apt update | 01 | apt 解依赖拉索引，dpkg 本地拆箱 |\n';
  const files = [
    { path: lessonPath, content: lessonMd },
    { path: quizPath, content: quizMd },
    { path: qaPath, content: `---\ntype: 提问\nproject: "${projectName}"\n---\n## 原文\ndpkg -S /usr/bin/ss\n` },
  ];
  const idx1 = INDEX.buildProjectIndex({ projectDir, projectName, files, dictText, progressText: settled.text });
  assert.equal(idx1.stats.concepts, 1);
  assert.equal(idx1.stats.questions, 1);
  assert.equal(idx1.stats.wrong, 1);
  assert.equal(idx1.stats.unmatchedQuestions.length, 0);

  // 二次运行严格幂等
  const nextMap = new Map(files.map((f) => [f.path, f.content]));
  for (const w of idx1.writes) nextMap.set(w.path, w.content);
  const idx2 = INDEX.buildProjectIndex({
    projectDir, projectName,
    files: [...nextMap.entries()].map(([p, content]) => ({ path: p, content })),
    dictText, progressText: settled.text,
  });
  assert.equal(idx2.writes.length, 0);
  assert.equal(idx2.deletes.length, 0);
});
