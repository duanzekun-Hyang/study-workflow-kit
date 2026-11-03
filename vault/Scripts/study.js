/**
 * 学习助手 v3（Templater 用户脚本）  快捷键建议：Ctrl+Shift+S
 * 在 Obsidian 里完成整个学习流程：今日学习 → 开始新一课/章 → 实操验收 → 写总结 → 测验 → 复习 → 知识地图。
 * 菜单会根据当前打开的笔记，把最可能要做的操作排在第一位。
 * AI（Claude / Codex / DeepSeek，在「学习设置.md」里切换）在后台运行，只能修改当前学习项目文件夹里的文件。
 */
const { execFile, spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { Buffer } = require('buffer');

// 个人设置在库根目录的「学习设置.md」（第一次运行时自动生成，升级套件不会覆盖它）
const SETTINGS_FILE = '学习设置.md';
const os = require('os');
const DEFAULTS = { studyRoot: '学习', quizQuestions: 5, gradeModel: '', askModel: 'haiku', autoSnapshot: true, checkMode: '粘贴', sshHost: '' };
const KEYS = { 项目文件夹: 'studyRoot', 测验题数: 'quizQuestions', 批改模型: 'gradeModel', 划线提问模型: 'askModel', 自动快照: 'autoSnapshot', 验收方式: 'checkMode', SSH主机: 'sshHost' };
const S = { ...DEFAULTS };
let AI = null;
// 共用的 AI 后端模块（Scripts/lib_ai.js），每次重新加载，改了设置或升级套件后立即生效
function loadAI(app) {
  const tpl = app.plugins && app.plugins.plugins && app.plugins.plugins['templater-obsidian'];
  const folder = (tpl && tpl.settings && tpl.settings.user_scripts_folder) || 'Scripts';
  const file = path.join(app.vault.adapter.getBasePath(), folder, 'lib_ai.js');
  try { delete require.cache[require.resolve(file)]; } catch (_) {}
  return require(file);
}
// 技能模式的实操验收怎么运行（学习设置.md 的「验收方式」）
const CHECK_HELP = [
  '- **验收方式**：实操验收脚本在哪里运行。三选一：',
  '  - `粘贴`（默认）：复制一条自带脚本内容的命令，粘贴到练习环境的任意 Linux 终端（阿里云 Workbench、SSH 会话、虚拟机、WSL 都行）；跑完把输出复制回来，选「📥 粘贴验收结果」',
  '  - `ssh`：按一下就从 Windows 通过 SSH 在服务器上跑，结果自动写回笔记。需要先配好密钥免密登录，并填 SSH主机',
  '  - `wsl`：练习环境是本机 WSL 时用，命令直接读写库里的文件',
  '- **SSH主机**：验收方式为 ssh 时用，例如 `ops@47.x.x.x`，或 `~/.ssh/config` 里的 Host 别名',
].join('\n');
function normCheckMode(v) {
  const m = String(v || '').trim().toLowerCase();
  if (m === 'ssh') return 'ssh';
  if (m === 'wsl') return 'wsl';
  return 'paste';   // 粘贴 / paste / 空 / 写错了
}
const yamlLine = (k, v) => `${k}: ${typeof v === 'string' ? JSON.stringify(v) : v}`;
async function loadSettings(app) {
  AI = loadAI(app);
  const all = [...Object.entries(AI.AI_KEYS).map(([k, [, d]]) => [k, d]), ...Object.entries(KEYS).map(([k, v]) => [k, DEFAULTS[v]])];
  let f = app.vault.getAbstractFileByPath(SETTINGS_FILE);
  if (!f) {
    f = await app.vault.create(SETTINGS_FILE, `---\n${all.map(([k, d]) => yamlLine(k, d)).join('\n')}\n---\n# 学习设置\n\n${AI.AI_HELP}\n- **项目文件夹**：新建的学习项目放在哪个文件夹下\n- **测验题数**：读后测验出几道题\n- **批改模型**：留空 = 默认模型；填 haiku = 用快速模型（各后端自动换成对应的快速模型）\n- **划线提问模型**：haiku = 快速模型；觉得回答不够好就改成 sonnet 或留空（= 默认模型）\n- **自动快照**：装了 Obsidian Git 时，AI 改文件前先自动提交一次\n${CHECK_HELP}\n\n升级学习工作流套件时不会覆盖这个文件；新版本增加的设置项会自动补到上面。\n`);
  }
  let fm = (app.metadataCache.getFileCache(f) || {}).frontmatter || {};
  const missing = all.filter(([k]) => !(k in fm));
  if (missing.length) {   // 老版本的设置文件：补上新设置项，已有的值不动
    await app.fileManager.processFrontMatter(f, (o) => { for (const [k, d] of missing) if (!(k in o)) o[k] = d; });
    fm = { ...Object.fromEntries(missing), ...fm };
  }
  Object.assign(S, DEFAULTS, AI.readAISettings(fm));
  for (const [k, v] of Object.entries(KEYS)) if (fm[k] !== undefined && fm[k] !== null) S[v] = fm[k];
  S.quizQuestions = Number(S.quizQuestions) || 5;
  S.gradeModel = S.gradeModel || ''; S.askModel = S.askModel || '';
  S.checkMode = normCheckMode(S.checkMode); S.sshHost = String(S.sshHost || '').trim();
  S.ai = AI.label(S);
  return S;
}

const PROJECT_MARK = 'CLAUDE.md';
const VERSION = 'v3.2';
const ANSWER_RE = /\*\*我的回答[^*\n]*\*\*/g;
const SPLIT_RE = /^\s*===第\s*\d+\s*题===\s*$/m;
const STUCK_RE = /^(卡住了|卡住|不会|没思路|看答案)/;
const END_RE = /^结束[。.!！]?$/;

// ---------- 工具函数 ----------
function findProjectDir(app, startDir) {
  let dir = !startDir || startDir === '/' ? '' : startDir;
  for (;;) {
    const mark = dir ? `${dir}/${PROJECT_MARK}` : PROJECT_MARK;
    if (app.vault.getAbstractFileByPath(mark)) return dir;
    if (!dir) return null;
    const i = dir.lastIndexOf('/');
    dir = i === -1 ? '' : dir.slice(0, i);
  }
}

function safeName(text) {
  const s = String(text).replace(/[\\/:*?"<>|#^\[\]$`%\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40).replace(/[. ]+$/, '');
  return s || '未命名';
}

function runClaude(prompt, cwd, opts = {}) {
  return AI.run(S, prompt, cwd, opts);
}

function parseOutput(out) {
  const ctl = {};
  const body = [];
  for (const line of out.split('\n')) {
    const m = line.trim().match(/^(OPEN|STOP|NONE|STATUS)[:：]\s*(.+)$/);
    if (m) ctl[m[1]] = m[2].trim().replace(/^`|`$/g, '');
    else body.push(line);
  }
  return { ctl, body: body.join('\n').trim() };
}

// 在文件里替换/追加文字：文件正在编辑器里打开时走编辑器（不会吞掉你正在打的字）
function editorsOf(app, file) {
  return app.workspace.getLeavesOfType ? app.workspace.getLeavesOfType('markdown')
    .filter((l) => l.view && l.view.file && l.view.file.path === file.path && l.view.editor) : [];
}
async function replaceInFile(app, file, oldStr, newStr) {
  for (const l of editorsOf(app, file)) {
    const ed = l.view.editor; const v = ed.getValue(); const i = v.indexOf(oldStr);
    if (i >= 0) { ed.replaceRange(newStr, ed.offsetToPos(i), ed.offsetToPos(i + oldStr.length)); return true; }
  }
  let ok = false;
  await app.vault.process(file, (c) => { const i = c.indexOf(oldStr); if (i < 0) return c; ok = true; return c.slice(0, i) + newStr + c.slice(i + oldStr.length); });
  return ok;
}
async function appendToFile(app, file, text) {
  const eds = editorsOf(app, file);
  if (eds.length) { const ed = eds[0].view.editor; const v = ed.getValue(); ed.replaceRange(text, ed.offsetToPos(v.length)); return; }
  await app.vault.process(file, (c) => c + text);
}
async function replaceOrAppend(app, file, oldStr, newStr) {
  if (!(await replaceInFile(app, file, oldStr, newStr))) await appendToFile(app, file, `\n\n${newStr}\n`);
}

async function writeFile(app, p, content) {
  const f = app.vault.getAbstractFileByPath(p);
  if (f) await app.vault.modify(f, content); else await app.vault.create(p, content);
  return app.vault.getAbstractFileByPath(p);
}

function snapshot(app) {
  if (!S.autoSnapshot || !app.commands || !app.commands.commands) return;
  if (app.commands.commands['obsidian-git:commit']) { try { app.commands.executeCommandById('obsidian-git:commit'); } catch (_) {} }
}

const bankPath = (quizPath) => quizPath.replace(/([^/]+)\.md$/, '.题库/$1.json');
async function readBank(app, quizPath) {
  try { return JSON.parse(await app.vault.adapter.read(bankPath(quizPath))); } catch (_) { return []; }
}
async function writeBank(app, quizPath, arr) {
  const p = bankPath(quizPath); const dir = p.slice(0, p.lastIndexOf('/'));
  if (!(await app.vault.adapter.exists(dir))) await app.vault.adapter.mkdir(dir);
  await app.vault.adapter.write(p, JSON.stringify(arr, null, 1));
}

function toWslPath(winPath) {
  const p = winPath.replace(/\\/g, '/');
  const m = p.match(/^([A-Za-z]):\/(.*)$/);
  return m ? `/mnt/${m[1].toLowerCase()}/${m[2]}` : p;
}
const sq = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

// ---------- 卡片和把握校准 ----------
const tagName = (name) => String(name).replace(/[^\p{L}\p{N}_\-]/gu, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || '卡片';
async function ensureCardFiles(app, projectDir, name) {
  const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
  if (!app.vault.getAbstractFileByPath(rel('卡片'))) await app.vault.createFolder(rel('卡片'));
  const deck = rel(`卡片/${safeName(name)}.md`);
  if (!app.vault.getAbstractFileByPath(deck)) await app.vault.create(deck,
    `#flashcards/${tagName(name)}\n\n> [!tip] 正式复习卡片（Spaced Repetition 插件排期）\n> 从 [[${rel('卡片/待审')}]] 把改好的卡片**剪切**到下面。一行一张：\`问题::答案\`。卡片后面自动出现的 \`<!--SR:...-->\` 是复习记录，不要删。\n\n`);
  const draft = rel('卡片/待审.md');
  if (!app.vault.getAbstractFileByPath(draft)) await app.vault.create(draft,
    `# 待审卡片\n\n> [!tip] 怎么审\n> AI 在每次测验结束后，把答错和高把握错误的知识点写成卡片草稿追加在这里。\n> 你来：改成自己的话 → 删掉不需要的 → 把认可的**剪切**到 [[${deck.replace(/\.md$/, '')}]]。这个文件没有复习标签，放在这里的卡片不会被排期。\n\n`);
}

const CAL_START = '<!-- 把握校准：脚本自动生成，不要手动修改 -->';
const CAL_END = '<!-- 把握校准结束 -->';
const EXPECT = { 5: 0.95, 4: 0.8, 3: 0.6, 2: 0.4, 1: 0.2 };
async function updateCalibration(app, projectDir) {
  const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
  const prog = app.vault.getAbstractFileByPath(rel('进度.md'));
  if (!prog) return;
  const stat = { 1: [], 2: [], 3: [], 4: [], 5: [] };
  const files = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(rel('测验/')));
  for (const f of files) {
    const c = await app.vault.cachedRead(f);
    const re = /^把握：([1-5])\/5\s*$/gm; let m;
    while ((m = re.exec(c))) {
      const rest = c.slice(m.index);
      const v = rest.match(/>\s*\[!(success|warning|failure)\]/);
      if (!v) continue;
      const nextQ = rest.slice(1).search(/^把握：/m);
      if (nextQ !== -1 && v.index > nextQ + 1) continue;     // 反馈还没写上
      stat[m[1]].push(v[1] === 'success' ? 1 : v[1] === 'warning' ? 0.5 : 0);
    }
  }
  const rows = [5, 4, 3, 2, 1].filter((k) => stat[k].length).map((k) => {
    const n = stat[k].length; const acc = stat[k].reduce((a, b) => a + b, 0) / n;
    const gap = acc - EXPECT[k];
    const verdict = n < 5 ? '样本太少' : gap < -0.15 ? '⚠️ 过度自信' : gap > 0.2 ? '偏保守（可以更相信自己）' : '✅ 校准良好';
    return `| ${k} | ${n} | ${Math.round(acc * 100)}% | ${Math.round(EXPECT[k] * 100)}% | ${verdict} |`;
  });
  const hi = [...stat[4], ...stat[5]]; const hiWrong = hi.filter((x) => x === 0).length;
  const section = [CAL_START, '## 把握校准', '',
    rows.length ? '| 把握 | 题数 | 实际正确率 | 合理正确率 | 判断 |\n|---|---|---|---|---|\n' + rows.join('\n') : '（还没有带把握的已批改题目）',
    '', hi.length ? `> 把握 4～5 的题共 ${hi.length} 道，实际正确率 ${Math.round(hi.reduce((a, b) => a + b, 0) / hi.length * 100)}%，其中高把握错误 ${hiWrong} 道。` : '',
    '> 正确率：✅=1、⚠️=0.5、❌=0。某一档的实际正确率明显低于合理正确率，说明这一档你过度自信了。', CAL_END].join('\n');
  await app.vault.process(prog, (c) => {
    const i = c.indexOf(CAL_START), j = c.indexOf(CAL_END);
    if (i !== -1 && j !== -1) return c.slice(0, i) + section + c.slice(j + CAL_END.length);
    const k = c.indexOf('\n## 学习日志');
    return k === -1 ? c.trimEnd() + '\n\n' + section + '\n' : c.slice(0, k) + '\n' + section + '\n' + c.slice(k);
  });
}

function runCardsReview(app, Notice) {
  const ids = Object.keys((app.commands && app.commands.commands) || {}).filter((id) => id.includes('spaced-repetition') && /review/i.test(id) && /flashcard/i.test(id));
  const id = ids.find((x) => !/note/i.test(x)) || ids[0];
  if (!id) { new Notice('没找到 Spaced Repetition 插件。请在 设置 → 第三方插件 里安装并启用它', 8000); return; }
  app.commands.executeCommandById(id);
}

// ---------- 项目文件模板 ----------
function buildClaudeMd({ name, kind, intro, projectDir, today }) {
  const skill = kind === 'skill';
  const about = `## 关于我和这个项目
- 学习方式：${skill ? '技能模式（没有教材，由 AI 按 路线图.md 编写讲义）' : '读书模式（以 资料/ 里的书或网页为准）'}
- 开始日期：${today}
- 我的介绍（目标、为什么学、已有基础、每天时间${skill ? '、练习环境' : ''}）：
${intro.split('\n').map((l) => '  > ' + l).join('\n')}
`;
  return buildClaudeMdFromAbout({ name, skill, about, projectDir });
}

function buildClaudeMdFromAbout({ name, skill, about, projectDir }) {
  const P = projectDir;
  return `# 学习项目：${name}

> 本文件是这个学习项目的说明书（学习工作流 ${VERSION}）。AI 助手（Claude Code / Codex / DeepSeek 等）每次在本文件夹运行时都会先读它。

${about.trim()}

## 核心原则
- 动脑的部分（回忆、解释、做题、${skill ? '动手操作、' : ''}写总结、写卡片）由我完成；你负责${skill ? '编写讲义、实操任务和验收脚本、' : ''}出题、找漏洞、给反馈。
- 除非我明确要求，不直接给答案，不替我写总结、实操记录或卡片。
- 我卡住时，先让我写出思路，再给由浅入深的提示。
- 读前问题下面我会先写「我的猜测」（猜错也没关系），检查总结时帮我对照猜测和读后的理解。
- 测验时我会给每个回答标「把握 1～5」。把握 ≥4 却答错的是最危险的薄弱点，记入薄弱点时标「高把握错误」，复习时优先考。
${skill ? `- 如果 \`资料/\` 里有参考书：规划路线图和编写讲义时以参考书为主要依据，每课注明参考章节，用 [[完整路径#标题]] 链接到原文；先看各书的 \`目录.md\`，用搜索找相关段落，只读需要的部分。参考书之间或与官方文档冲突时，用 \`> [!note]\` 说明差异。
- 讲义里的命令和配置必须准确：拿不准时联网搜索官方文档核对，在「参考资料」里列出链接；会造成破坏的命令用 \`> [!warning]\` 标出。
` : ''}
## 文件夹约定
| 位置 | 内容 | 谁来写 |
|---|---|---|
${skill ? '| `路线图.md` | 模块和课程安排、每课的目标与完成标准 | 你写，我提意见后你改 |\n| `实操/` | 每课的自动验收脚本 `<序号>-check.sh` 和验收结果 `<序号>-验收结果.md` | 脚本你写；结果由脚本在我的练习环境里生成 |\n' : ''}| \`资料/原书/\` | ${skill ? '（可选）参考书' : ''}原始 EPUB / PDF / 照片 | 只读，不要修改 |
| \`资料/<书名>/\` | ${skill ? '（可选）参考书' : ''}转换后的 Markdown，按章拆分，含 \`目录.md\` | 转换时由你生成，之后只修正转换错误 |
| \`章节/\` | 每${skill ? '课' : '章'}一篇学习笔记 | 「我的总结」${skill ? '「我的实操记录」' : ''}由我写，其余由你写 |
| \`测验/\` | 每次读后测验或复习一篇，我在里面一题一题作答 | 题目和反馈由学习助手脚本追加 |
| \`测验/.题库/\` | 预先出好、还没展示给我的题 | 只供脚本使用，**任何输出里都不要泄露其中的题目** |
| \`问答/\` | 我划线提问的记录（脚本自动生成） | 你只能把 \`reviewed: false\` 改成 \`true\` |
| \`卡片/待审.md\` | 你根据错题写的卡片草稿（\`问题::答案\`） | 你只能在文件末尾追加，我修改后移到正式卡片文件 |
| \`卡片/<项目名>.md\` | 正式复习卡片，Spaced Repetition 插件排期 | 只有我能改；你**绝对不要修改**，尤其是卡片后面的 \`<!--SR:...-->\` 复习记录 |
| \`进度.md\` | ${skill ? '课程' : '章节'}进度、复习计划、薄弱点、学习日志 | 你维护；其中「把握校准」一节由脚本自动统计，不要修改 |
| \`今日.md\` | 今天的学习计划 | 学习助手生成 |
| \`知识地图.canvas\` | 知识结构和掌握程度（Obsidian Canvas） | 学习助手生成 |
| \`助手消息.md\` | 学习助手每次运行的回复记录 | 脚本写入 |
${skill ? `
## 自动验收脚本规范（实操/<序号>-check.sh）
- bash 脚本，在我的练习环境（路线图.md「练习环境」写的那台 Linux：云服务器、虚拟机或 WSL）里运行。第一个参数是写结果的文件夹（学习助手会传一个已存在的临时文件夹，脚本不用自己创建）；脚本内容可能通过 stdin 传入，所以脚本里的命令不要读 stdin。
- 学习助手负责把脚本送到练习环境、把结果写回 \`实操/<序号>-验收结果.md\`（方式由「学习设置.md」的「验收方式」决定）。讲义里不要写本机路径（如 \`/mnt/e/...\`、\`E:\\...\`）的运行命令，只写「Ctrl+Shift+S →「🧪 验收」」。
- **只做只读检查**（查看文件、配置、进程、端口、命令输出），绝不修改、删除、安装任何东西，不用 sudo（确实需要时在结果里提示我手动检查）。
- 每个实操任务一项检查，在终端打印 ✅/❌，并把 Markdown 结果覆盖写入 \`<结果文件夹>/<序号>-验收结果.md\`：时间、一行「通过：X / Y」、每项 ✅/❌、没通过时的提示（不要直接给答案命令）。
- 用 \`#!/usr/bin/env bash\`，不要用 \`set -e\`（一项失败也要继续检查下一项），换行符用 LF。
` : ''}
## 编辑规则
- 本项目在 Obsidian 库里的路径是 \`${P}\`。链接一律写从库根目录开始的完整路径，例如 [[${P}/章节/01-xxx]]。
- 表格里的链接不要用 \`|\` 别名（会把表格拆坏），直接写 [[完整路径]]。
- 使用 Obsidian 语法：[[双链]]、\`> [!note]\` 提示框、\`$公式$\`、代码块，流程和结构可以用 \`\`\`mermaid 画图。
- 保留所有指向 \`问答/\`、\`测验/\`、\`实操/\` 的链接，不要删除或改写。
- 不要删除我写的内容；需要大改时先说明再改。
- 出复习题时，先看这个知识点以前在 测验/ 里考过的题，换角度出变式题（换场景、反过来问、改成应用或排障），不要重复原题。
- 文件名不要用 \\ / : * ? " < > | # ^ [ ] $ % 这些字符。
- 日期一律用 YYYY-MM-DD。

## 三种调用方式
- 【学习助手：…】开头：来自 Obsidian 里的学习助手脚本，你在无人值守模式下运行，不能向我提问；严格按其中的步骤和输出格式执行，信息不足时做合理假设并在输出里说明。
- 【划线提问】开头：只按其中要求回答，不读写进度，不修改任何文件。
- 终端会话：正常对话，但仍遵守核心原则。
`;
}

function buildProgressMd(kind) {
  const unit = kind === 'skill' ? '课程' : '章节';
  return `# 学习进度

- 上次同步问答：（尚未同步）

## ${unit}进度
| ${unit} | 状态 | 学习日期 | 复习 D+1 | 复习 D+3 | 复习 D+7 | 测验得分 |
|---|---|---|---|---|---|---|

> 状态：未开始 → 读前 → 已测验 → 复习中 → 已掌握。
> 学习日期 = 完成读后测验的日期；复习列填计划日期，完成后在日期后加 ✅。

## 薄弱点
| 知识点 | 来源 | 发现日期 | 状态 |
|---|---|---|---|

> 状态：待巩固 / 已巩固。来源写 [[问答/...]]、[[章节/...]] 或 [[测验/...]] 的完整路径。高把握却答错的，在知识点后标「（高把握错误）」。

## 学习日志
`;
}

const CHAPTER_TEMPLATE_BOOK = `---
type: 章节
source: "[[<原文完整路径>]]"
status: 读前
---
原文：[[<原文完整路径>]]

## 读前问题
1. <问题>
   - 我的猜测：

## 我的总结
%% 读之前先在每个读前问题下写一句「我的猜测」（猜错也没关系）。读完后合上书，自己写 5 行左右。不要复制原文。写完按 Ctrl+Shift+S →「总结写好了」。 %%

## AI 反馈

## 测验记录
`;

const CHAPTER_TEMPLATE_SKILL = `---
type: 章节
lesson: "<序号>"
status: 读前
---
所属：[[<项目路径>/路线图]] · 本课目标：<一句话目标>

## 完成标准
- [ ] <可验证的标准 1>
- [ ] <可验证的标准 2>

## 读前问题
1. <问题>
   - 我的猜测：

## 讲义
（先给一个完整的例子示范，再讲背后的规律；命令给出完整写法和预期输出；最后「参考资料」列官方文档链接）

## 实操任务
1. 任务：…… 
   验收标准：……

### 自动验收
做完实操任务后：在 Obsidian 里按 Ctrl+Shift+S →「🧪 验收」（按「学习设置.md」的验收方式运行；粘贴方式跑完后再选「📥 粘贴验收结果」）。结果会出现在下面：

![[<项目路径>/实操/<序号>-验收结果]]

### 我的实操记录
%% 遇到的报错、自己的发现贴在这里（用代码块）。 %%

## 我的总结
%% 学之前先在每个读前问题下写一句「我的猜测」。学完合上讲义，自己写 5 行左右。写完按 Ctrl+Shift+S →「总结写好了」。 %%

## AI 反馈

## 测验记录
`;

const QUESTION_FORMAT = `## 第 N 题
> [!question] 题型：（概念解释 / 举例 / 应用 / 辨析 / 命令 / 排障场景，选一个）
> 题目内容（可以多行，每行以 > 开头）

**我的回答：**`;

// ---------- 发给 Claude 的指令 ----------
function header(action, ctx) {
  return [
    `【学习助手：${action}】`,
    `今天：${ctx.today}`,
    `项目在库内的路径：${ctx.projectDir}（当前工作目录就是项目根目录）`,
    `我当前打开的笔记：${ctx.filePath || '（无）'}`,
    '你在无人值守模式下运行，不能向我提问。先读 CLAUDE.md 和 进度.md，再按下面的步骤执行。',
    '最终输出（标准输出）的内容会被学习助手脚本直接写进 Obsidian，所以只输出要求的内容，不要寒暄，不要描述你调用了哪些工具。',
    '',
  ].join('\n');
}

const bankFormat = (n, first) => `${first}然后输出全部 ${n} 道题（第 1 题到第 ${n} 题），每道题前面单独一行写分隔符 ===第N题===（N 是题号），每道题严格用这个格式：
${QUESTION_FORMAT}
题目会一道一道展示给我，所以题目之间不要互相泄露答案；后面的题可以比前面的难一点。`;

const ACTIONS = {
  today: (ctx) => header('今日学习', ctx) + `我今天的状态：${ctx.state}
步骤：
1. 查看：进度.md（到期复习、各${ctx.unit}状态、薄弱点、学习日志）、测验/ 里 status: 进行中 的测验、章节/ 里还没完成的笔记（读前问题写了但总结没写、${ctx.skill ? '实操没验收、' : ''}总结写了但没测验）、问答/ 里 reviewed: false 的数量、卡片/待审.md 里还没处理的卡片草稿数量。
2. 按我今天的状态排一个现实的计划，顺序：① 没做完的测验 ② 刷到期卡片（只要正式卡片文件里有卡片就加这一项，菜单「Ctrl+Shift+S → 🃏 刷到期卡片」，约 5 分钟）③ 到期（含过期）的复习 ④ 有待审卡片时加「审卡片」（打开 [[卡片/待审.md 的完整路径]]，改好后剪切到正式卡片文件） ⑤ 正在学的${ctx.unit}的下一步 ⑥ 时间够才开始新的${ctx.unit}。很累时只安排复习和最轻的一步；只有 15 分钟时最多 2 项。
3. 不要修改任何文件。
输出 今日.md 的全部内容（Markdown）：
- 第一行：# 今日学习 ${ctx.today}
- 一行概况（连续学习了几天、待复习几项、待审卡片几张、未同步提问几条，从学习日志推算，算不出就省略）；
- 「## 计划」：用 - [ ] 任务清单，每项写：要做什么（带完整路径的 [[链接]]）、预计几分钟、具体按哪个菜单（例如「Ctrl+Shift+S → 🔁 今日复习」）；
- 「## 今天的重点」：1～2 条最该注意的薄弱点（没有就省略）。`,

  roadmap: (ctx) => header('生成路线图', ctx) + `步骤：
1. 根据 CLAUDE.md「关于我」设计 \`路线图.md\`（如果 资料/ 下已有参考书，先读各书的 目录.md，以参考书的内容和顺序为主要依据，结合我的目标取舍）：
   - 分 3～6 个模块，从基础到进阶；每个模块 3～8 课，每课 30～60 分钟能学完；
   - 每个模块最后一课是综合实战（真实场景的小项目或排障任务）；
   - 每课写：序号、课名、一句话目标、可验证的完成标准、前置课；有参考书时再写「参考：[[书的章节完整路径]]」；
   - 已经有 路线图.md 和学习记录时：保留已学过的课（进度表里状态不是「未开始」的），只调整后面的课，进度表同步增删对应行；
   - 开头写「学完后你能做到什么」，结尾写「练习环境准备」（按我的介绍里写的练习环境，例如云服务器的登录方式、虚拟机或 WSL 的安装步骤）。
   - 课程内容以当前主流、官方推荐的做法为准，拿不准时联网搜索核对。
2. 在 进度.md 的进度表里为每课加一行，第一列写 [[${ctx.projectDir}/章节/<两位序号>-<课名>]]，状态「未开始」（笔记稍后才会创建）。
3. 学习日志加一行。
输出：3～6 行简短说明（几个模块几课、建议每周学几课、从哪里开始），最后一行单独写：
OPEN: 路线图.md`,

  next: (ctx) => header('开始新一课', ctx) + `步骤：
1. 确定这次学哪一${ctx.unit}：如果我当前打开的笔记是 资料/ 里某一章的原文或 章节/ 里的笔记，就学它；否则取进度表里第一个「未开始」的。
2. 如果 章节/ 里已经有这一${ctx.unit}的笔记且「读前问题」已经写好，不要重写，直接输出 OPEN。
3. 新建 章节/<两位序号>-<名称>.md：
   - 读书模式：用「读书模式模板」。只看该章的标题结构和开头导读，写 3～5 个读前问题，只写问题，不写答案和提示；每个问题下面留一行「   - 我的猜测：」给我填。
   - 技能模式：用「技能模式模板」，按 路线图.md 里这一课的目标和完成标准编写：
     · 「完成标准」照抄路线图里这一课的标准，写成任务清单；
     · 读前问题 3～5 个（只写问题，每个下面留一行「   - 我的猜测：」给我填）；
     · 如果 资料/ 里有参考书：按路线图里这一课的「参考」找到对应章节，以它为主要依据，讲义开头写「参考：[[章节完整路径]]」；
     · 讲义：通俗、循序渐进；新内容先给一个完整的例子示范，再讲规律；命令写完整并给出预期输出；危险操作用 \`> [!warning]\`；适合画图的流程或结构用 mermaid 画；末尾「参考资料」列官方文档链接（用 WebSearch/WebFetch 核对关键命令和参数）；
     · 实操任务 2～4 个，每个都有明确的验收标准，在 路线图.md 写的练习环境里能完成；
     · 按 CLAUDE.md 的「自动验收脚本规范」写 实操/<两位序号>-check.sh，对每个实操任务做只读检查；
     · 不要写「我的实操记录」「我的总结」的内容。
   - 读前问题里至少一个要覆盖进度.md 中和本${ctx.unit}相关的「待巩固」薄弱点（如果有）。
4. 进度.md：这一${ctx.unit}状态改为「读前」，学习日志加一行。
输出：2～4 行说明（这一${ctx.unit}学什么、先花 2 分钟在读前问题下写猜测、读的时候不懂就划线按 Ctrl+Shift+A），最后一行单独写：
OPEN: 章节/<文件名>.md

读书模式模板：
\`\`\`\`markdown
${CHAPTER_TEMPLATE_BOOK}\`\`\`\`

技能模式模板（<项目路径> 写 ${ctx.projectDir}）：
\`\`\`\`markdown
${CHAPTER_TEMPLATE_SKILL}\`\`\`\``,

  review: (ctx) => header('总结写好了，检查并开始测验', ctx) + `当前笔记 ${ctx.filePath} 是要检查的${ctx.unit}笔记。测验文件由脚本创建，路径是：${ctx.quizPath}
步骤：
1. 读这篇笔记和它对应的原文（读书模式看 资料/ 里的原文；技能模式看笔记里的「讲义」、路线图.md，以及 实操/ 里这一课的验收结果，没有验收结果就以「我的实操记录」为准）。
2. 如果「我的总结」是空的或只有 %% 注释 %%，不要做任何修改，只输出一行：
STOP: 请先在「我的总结」里自己写 5 行左右，再提交
3. 读 问答/ 里 reviewed: false 且来源属于这一${ctx.unit}的提问，了解我卡在哪里。
4. 把检查结果写进这篇笔记的「AI 反馈」一节（覆盖该节原有内容，不要改「我的总结」和「我的实操记录」）：
   - 🔮 猜测对照（如果我写了「我的猜测」：哪些猜对了，哪些「你原来以为……，其实是……」；没写就省略这一项）
   - ✅ 抓住的要点
   - ❌ 理解错误（引用原文说明错在哪）
   - ⚠️ 遗漏的重要内容（按重要性排序，最多 5 条）
   ${ctx.skill ? '- 🛠 实操检查（对照验收结果和每个任务的验收标准，指出没通过的项和原因；已达标的「完成标准」在笔记里勾选为 - [x]）\n   ' : ''}- 🔗 和我划线提问相关的点（链接到对应的 [[问答/...]] 完整路径）
5. 在「测验记录」一节追加一行：- ${ctx.today} 读后测验：[[${ctx.quizPath.replace(/\.md$/, '')}]]（进行中）
6. 把第 3 步读过的问答的 reviewed 改成 true。
7. 设计 ${S.quizQuestions} 道测验题，优先考：总结里的错误和遗漏、我划线提问过的点、读前问题${ctx.kindHint}。题型混合。
输出：${bankFormat(S.quizQuestions, '先用 1～3 句话概括总结的检查结论（以 > [!summary] 总结检查 开头的提示框，并提示我详细反馈在笔记「AI 反馈」里）。')}`,

  recall: (ctx) => header('今日复习', ctx) + `复习测验文件由脚本创建，路径是：${ctx.quizPath}
步骤：
1. 在进度表里找出所有「复习日期 ≤ 今天、且还没打 ✅」的复习项（包括过期的）。
2. 如果没有，不要修改任何文件，只输出一行：
NONE: 今天没有要复习的。下一次复习：<日期> <${ctx.unit}名>
3. 如果有：设计复习题。每个到期${ctx.unit}先有一道「不看书，用自己的话说出本${ctx.unit} 3 个要点」，再加 1～2 道题，优先考它的「待巩固」薄弱点（标了「高把握错误」的最优先）${ctx.kindHint}。多个${ctx.unit}的题交错排列，不要一个${ctx.unit}考完再考下一个。
   **出题前先读 测验/ 里这些${ctx.unit}以前的测验和复习文件**，同一个知识点换角度出变式题（换场景、换数据、反过来问、改成应用或排障），不要重复或只改几个字。
输出：${bankFormat('N', `先写一个提示框：
> [!info] 本次复习：[[到期${ctx.unit}1完整路径]]、[[...]]
> 计划：共 N 题。
`)}`,

  grade: (ctx) => header('批改', ctx) + `我正在测验文件 ${ctx.filePath} 里答题，下面是这个文件的全部内容。不要修改这个测验文件，你的输出会被脚本放到第 ${ctx.qno} 题我的回答下面。
"""
${ctx.content}
"""

${ctx.kind === '费曼' ? ACTIONS_FEYNMAN(ctx) : `请批改第 ${ctx.qno} 题最后一次「**我的回答…**」下面的内容（「把握：x/5」是我对这次回答的自评）。
${ctx.answerKind === 'stuck' ? `我写的是「卡住了 / 不会 / 看答案」之类：
- 还没写任何思路 → 请我先写出现在的思路（哪怕不完整），给一句方向性的引导；
- 已经写了思路 → 给下一级提示（第一次给方向，第二次给关键步骤）；
- 只有我明确写「看答案」时才给完整答案（这道题判为 ❌）。
输出最后单独一行写：**我的回答（补充）：**` : ctx.answerKind === 'end' ? '我写了「结束」，要提前结束测验：不再批改，直接按下面的「结束时」处理。' : `用 \`> [!success] ✅ 正确\`、\`> [!warning] ⚠️ 部分正确\` 或 \`> [!failure] ❌ 不正确\` 提示框给反馈：指出对的地方和问题，简短、具体、鼓励但不放水；把握 ≥4 却答错时，在反馈里点明「高把握错误」。
${ctx.hasNext ? '下一题脚本已经展示给我了，你只输出这道题的反馈，不要出新题。' : `题库里已经没有预先出好的题了：
- 如果这次测验已答题数还不够（读后测验约 ${S.quizQuestions} 题；复习按文件开头的计划），在反馈后空一行，再出一道新题，格式：
${QUESTION_FORMAT}
- 否则在反馈后按下面的「结束时」处理。`}`}

结束时：
a. 输出「## 测验总结」：每题的判定和把握表格、得分（✅=1、⚠️=0.5、❌=0，写成 x/总题数）、高把握错误、暴露出的薄弱点、新增了几张待审卡片（提醒我去 卡片/待审.md 修改后移到正式卡片文件）；
b. 修改文件（只能改这些）：
   - 对应${ctx.unit}笔记的「测验记录」：读后测验把这次测验那一行的「进行中」改成得分；复习测验追加一行「- 日期 复习：[[测验文件完整路径]] 得分」；
   - 进度.md：读后测验 → 该${ctx.unit}状态「已测验」，学习日期 = 今天，复习 D+1 / D+3 / D+7 填具体日期，填得分；复习测验 → 到期的复习日期后加 ✅，三次都完成且没有待巩固薄弱点时改为「已掌握」，否则「复习中」；
   - 进度.md 的薄弱点：新增这次暴露的问题（来源链接到这个测验文件，高把握错误要标出），答好的改为「已巩固」；学习日志加一行；不要碰「把握校准」一节；
   - 卡片/待审.md：为这次 ❌、⚠️ 和高把握错误的每个**知识点**（不是照抄题目）在文件末尾追加一张卡片草稿，格式是单独一行 \`问题::答案\`（问题只问一个点、答案一句话说完，不能换行，不要加标签），在这批卡片前面加一行 \`### ${ctx.today} 来自 [[测验文件完整路径]]\`；全对就不追加。绝对不要修改 卡片/ 里的其他文件；
c. 输出的最后一行单独写：STATUS: 已完成`}`,

  sync: (ctx) => header('同步提问', ctx) + `步骤：
1. 找出 问答/ 里所有 reviewed: false 的笔记。没有就只输出：NONE: 没有新的划线提问
2. 按来源${ctx.unit}归类，分析：我主要卡在哪些知识点；有没有反复出现的同类问题（说明缺某个前置知识）；有没有回答失败（含「调用 AI 失败」）需要我重新提问的。
3. 把反映出的问题加到 进度.md 的「薄弱点」（已有的就更新，不要重复），来源链接到对应问答的完整路径。
4. 把这些问答的 reviewed 改成 true，更新「上次同步问答」，学习日志加一行。
5. 不要修改章节笔记。
输出：分析结果（用小标题和列表），最后给 1～3 条调整建议，每条编号，并告诉我：同意的话按 Ctrl+Shift+S →「给 AI 留言」写「按建议 1 修改」。`,

  map: (ctx) => header('更新知识地图', ctx) + `步骤：
1. 读 进度.md${ctx.skill ? '、路线图.md' : '、资料/ 里各书的 目录.md'}、薄弱点，了解所有${ctx.unit}、模块、前置关系和掌握情况。
2. 不要修改任何文件。
输出：只输出一个 JSON Canvas 对象（不要代码块标记，不要任何其他文字），格式：
{"nodes":[...],"edges":[...]}
- 每个模块（读书模式按书或大的部分）一个 group 节点：{"id":"g1","type":"group","label":"模块名","x":..,"y":..,"width":..,"height":..}
- 每个${ctx.unit}一个 text 节点，放在所属 group 的范围里：{"id":"u01","type":"text","text":"[[${ctx.projectDir}/章节/01-xxx]]\\n状态 · 得分","x":..,"y":..,"width":260,"height":90,"color":"…"}
  （笔记还不存在时也照样写链接）。
- 颜色按掌握程度：未开始 不写 color；学习中（读前/已测验）"3"；有待巩固薄弱点 "1"；复习中 "5"；已掌握 "4"。
- 每个待巩固的薄弱点一个小 text 节点（"color":"1"），用边连到所属${ctx.unit}。
- 前置关系用边：{"id":"e1","fromNode":"u01","toNode":"u02","fromSide":"right","toSide":"left"}（课程按顺序也连起来）。
- 左上角放一个图例 text 节点（颜色含义），坐标整齐、互不重叠，group 从左到右或从上到下排列。`,

  message: (ctx) => header('给 AI 留言', ctx) + `我的留言：
"""
${ctx.message}
"""
按我的留言执行（可以修改本项目里的文件，但遵守 CLAUDE.md 的核心原则和编辑规则；涉及删除或大改我写的内容时不要执行，在输出里说明原因并让我确认）。
输出：简要说明你做了什么、改了哪些文件（用完整路径的 [[链接]]）。如果有一篇最值得我马上看的笔记，最后一行单独写：
OPEN: <相对项目根目录的路径>.md`,
};

function ACTIONS_FEYNMAN(ctx) {
  return `这是一次「费曼讲解」：我在向一个完全不懂的新手讲解这一${ctx.unit}。你扮演这个新手学生：聪明、好奇，但不懂任何术语。
- 数一数文件里我已经回答了几轮（第一轮是「我的讲解」，之后每轮是「我的回答（补充）」）。
- 还不到 4 轮（讲解 + 3 次追问）：用学生的口吻提**一个**追问，专挑我讲得含糊、跳步、用了没解释的术语、或者因果没讲清的地方；语气自然，像真的没听懂（例如「等一下，你说的 X 是什么意思？为什么会 Y？」）。不要纠正我，也不要给答案。输出格式：
> [!question] 🙋 学生追问
> （追问内容）

**我的回答（补充）：**
- 已经满 4 轮，或者我写了「结束」：跳出学生角色，输出「## 讲解总结」：讲清楚了的地方、没讲清或讲错的地方（对照原文/讲义）、建议我回去重读的段落（用完整路径链接）；然后修改文件（只能改这些）：在对应${ctx.unit}笔记的「测验记录」追加一行「- ${ctx.today} 费曼讲解：[[测验文件完整路径]]」，把没讲清的点加进 进度.md 的薄弱点（来源链接到这个文件），学习日志加一行，不要碰「把握校准」；最后一行单独写：STATUS: 已完成`;
}

const LABELS = { today: '排今日计划', roadmap: '生成路线图', next: '准备新一课', review: '检查总结', grade: '批改',
  recall: '准备复习', sync: '同步提问', map: '更新知识地图', message: '处理留言' };

// ---------- 主流程 ----------
async function study(tp) {
  const app = tp.app || window.app;
  const { Notice, MarkdownView } = tp.obsidian;
  const selection = tp.file.selection ? tp.file.selection() || '' : '';
  window.__studyBusy = window.__studyBusy || new Set();
  try { await loadSettings(app); } catch (e) { new Notice('❌ 读取设置或 Scripts/lib_ai.js 失败：' + e.message, 12000); return selection; }

  const view = app.workspace.getActiveViewOfType(MarkdownView);
  if (view && view.save) { try { await view.save(); } catch (_) {} }

  const file = tp.config && tp.config.target_file ? tp.config.target_file : app.workspace.getActiveFile();
  const filePath = file ? file.path : '';
  const folder = file && file.parent ? file.parent.path : '';
  const projectDir = findProjectDir(app, folder);
  const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
  const fm = (file && app.metadataCache.getFileCache(file) || {}).frontmatter || {};
  const isQuiz = fm.type === '测验';
  const isChapter = fm.type === '章节' || (projectDir !== null && filePath.startsWith(rel('章节/')));
  const claudeMd = projectDir !== null ? await app.vault.adapter.read(rel('CLAUDE.md')).catch(() => '') : '';
  const skill = claudeMd.includes('技能模式');
  const oldVersion = projectDir !== null && !claudeMd.includes(`学习工作流 ${VERSION}`);

  const items = [];
  if (projectDir !== null) {
    if (isQuiz && fm.status !== '已完成') items.push(['✅ 提交回答', 'submit']);
    items.push(['☀️ 今日学习（排好今天的计划）', 'today']);
    if (isChapter && skill) {
      items.push([CHECK_LABEL[S.checkMode](S), 'check']);
      if (S.checkMode !== 'wsl') items.push(['📥 粘贴验收结果（把终端输出写回笔记）', 'checkPaste']);
    }
    if (isChapter) items.push(['📝 总结写好了 → 检查并开始测验', 'review']);
    if (isChapter) items.push(['🎓 费曼讲解（可选：讲给新手听，AI 追问 3 次）', 'feynman']);
    items.push(['▶️ 开始新一课 / 新一章', 'next']);
    items.push(['🔁 今日复习', 'recall']);
    items.push(['🃏 刷到期卡片', 'cards']);
    items.push(['🔄 同步划线提问（分析卡点、更新薄弱点）', 'sync']);
    items.push(['🗺️ 更新知识地图（Canvas）', 'map']);
    items.push(['💬 给 AI 留言（让它修改笔记、调整计划…）', 'message']);
    if (skill) items.push(['🧭 重新生成路线图', 'roadmap']);
    items.push(['📊 打开进度表', 'progress']);
    if (oldVersion) items.unshift([`🔧 升级本项目到 ${VERSION}（更新 CLAUDE.md）`, 'upgrade']);
  }
  items.push(['🆕 新建学习项目', 'new']);
  if (projectDir !== null) items.push(['📥 导入书籍（EPUB / PDF → 按章 Markdown，在终端里完成）', 'import']);
  items.push([`💻 打开终端里的 ${AI.terminalName(S)}`, 'terminal']);
  const action = await tp.system.suggester(items.map((i) => i[0]), items.map((i) => i[1]), false, '学习助手：选择操作（Esc 取消）');
  if (!action) return selection;

  if (action === 'terminal') {
    if (tp.user && tp.user.open_claude) return tp.user.open_claude(tp);
    new Notice('找不到 open_claude 脚本'); return selection;
  }
  if (action === 'import') { await importBook(tp, app, Notice, projectDir); return selection; }
  if (action === 'progress') {
    const p = app.vault.getAbstractFileByPath(rel('进度.md'));
    if (p) await app.workspace.getLeaf(true).openFile(p); else new Notice('找不到 进度.md');
    return selection;
  }
  if (action === 'new') { await newProject(tp, app, Notice); return selection; }
  if (action === 'upgrade') { await upgradeProject(app, Notice, projectDir, claudeMd, skill); return selection; }
  if (action === 'cards') { runCardsReview(app, Notice); return selection; }
  if (action === 'feynman') { await startFeynman(tp, app, Notice, projectDir, file); return selection; }
  if (action === 'check') { await runCheck(app, Notice, projectDir, file); return selection; }
  if (action === 'checkPaste') { await pasteCheckResult(app, Notice, projectDir, file); return selection; }

  if (window.__studyBusy.has(projectDir)) { new Notice('⏳ 这个项目上一个请求还在处理，请稍等几秒再试'); return selection; }

  const ctx = {
    today: tp.date.now('YYYY-MM-DD'), projectDir, filePath, skill, unit: skill ? '课' : '章',
    kindHint: skill ? '；技能模式要包含命令题和排障场景题（例如「服务启动失败，你会依次检查什么？」）' : '',
  };

  if (action === 'today') {
    await updateCalibration(app, projectDir).catch(() => {});
    const st = await tp.system.suggester(['💪 时间充足（45 分钟以上）', '⏱ 只有 15 分钟左右', '😴 有点累，轻松一点'],
      ['时间充足，45 分钟以上', '只有 15 分钟左右', '有点累，只想做轻松的'], false, '今天的状态');
    if (!st) return selection;
    ctx.state = st;
  }
  if (action === 'submit') {
    const prep = await prepareSubmit(tp, app, Notice, file);
    if (!prep) return selection;
    Object.assign(ctx, prep);
  }
  if (action === 'review') {
    if (!isChapter) { new Notice('请先打开要检查的章节笔记'); return selection; }
    ctx.quizPath = rel(`测验/${safeName(file.basename)} 读后 ${tp.date.now('YYYYMMDD-HHmm')}.md`);
  }
  if (action === 'recall') ctx.quizPath = rel(`测验/复习 ${tp.date.now('YYYYMMDD-HHmm')}.md`);
  if (action === 'message') {
    const msg = await tp.system.prompt('想让 AI 做什么？（可以多行）', '', false, true);
    if (!msg || !msg.trim()) return selection;
    ctx.message = msg.trim();
  }

  window.__studyBusy.add(projectDir);
  setTimeout(() => {
    const job = action === 'submit' ? runSubmit(app, Notice, ctx, file) : runAction(app, Notice, tp, action, ctx, file);
    job.catch((e) => new Notice('❌ 出错：' + e.message, 10000)).finally(() => window.__studyBusy.delete(projectDir));
  }, 300);
  return selection;
}

// ---------- 提交回答：下一题立刻出现，批改在后台补上 ----------
async function prepareSubmit(tp, app, Notice, file) {
  const content = await app.vault.read(file);
  const marks = [...content.matchAll(ANSWER_RE)];
  const last = marks[marks.length - 1];
  if (!last) { new Notice('这个测验文件里找不到「我的回答」'); return null; }
  const after = content.slice(last.index + last[0].length);
  if (/⏳ (第 \d+ 题批改中|学生正在想问题)/.test(after)) { new Notice('这一题已经提交过了，正在批改'); return null; }
  const answer = after.trim();
  if (!answer) { new Notice('先在最后一个「我的回答」下面写好回答（卡住了就写“卡住了”+思路）'); return null; }
  const heads = [...content.slice(0, last.index).matchAll(/^## 第\s*(\d+)\s*题/gm)];
  const qno = heads.length ? heads[heads.length - 1][1] : String(heads.length + 1);
  const firstLine = answer.split('\n')[0].trim();
  const kind = ((app.metadataCache.getFileCache(file) || {}).frontmatter || {}).kind || '';
  const answerKind = END_RE.test(answer) ? 'end' : (kind !== '费曼' && STUCK_RE.test(firstLine)) ? 'stuck' : 'normal';
  let confidence = '';
  if (answerKind === 'normal' && kind !== '费曼') {
    confidence = await tp.system.suggester(['5 · 非常有把握', '4 · 比较有把握', '3 · 一半一半', '2 · 不太确定', '1 · 基本靠猜'],
      ['5', '4', '3', '2', '1'], false, `第 ${qno} 题：你对这个回答有多大把握？`);
    if (!confidence) return null;
  }
  const bank = await readBank(app, file.path);
  return { qno, answerKind, confidence, bank, kind, answerEnd: content.length };
}

async function runSubmit(app, Notice, ctx, file) {
  const ph = ctx.kind === '费曼' ? '> [!abstract] ⏳ 学生正在想问题……' : `> [!abstract] ⏳ 第 ${ctx.qno} 题批改中……（可以先做下一题）`;
  const insert = (ctx.confidence ? `\n\n把握：${ctx.confidence}/5` : '') + `\n\n${ph}\n`;
  await appendToFile(app, file, insert);
  let hasNext = false;
  if (ctx.answerKind === 'normal' && ctx.bank.length) {
    const next = ctx.bank.shift();
    await writeBank(app, file.path, ctx.bank);
    await appendToFile(app, file, `\n---\n${next.trim()}\n\n`);
    hasNext = true;
    new Notice('➡️ 下一题已出现，这一题的反馈稍后自动补上', 4000);
  } else new Notice(`⏳ ${S.ai} 正在批改…`, 4000);

  ctx.hasNext = hasNext;
  ctx.content = await app.vault.read(file);
  const cwd = path.join(app.vault.adapter.getBasePath(), ctx.projectDir);
  let out;
  try {
    snapshot(app);
    out = await runClaude(ACTIONS.grade(ctx), cwd, { edit: true, minutes: 5, model: S.gradeModel });
  } catch (e) {
    await replaceOrAppend(app, file, ph, `> [!error] 第 ${ctx.qno} 题批改失败：${String(e.message).split('\n')[0]}\n> 删掉这个提示框后，可以把光标放回这一题再提交一次。`);
    new Notice(`❌ 调用 ${S.ai} 失败：` + e.message, 12000);
    return;
  }
  const { ctl, body } = parseOutput(out);
  await replaceOrAppend(app, file, ph, body);
  if (ctl.STATUS && ctl.STATUS.includes('完成')) {
    await app.fileManager.processFrontMatter(file, (f) => { f.status = '已完成'; });
    await app.vault.adapter.remove(bankPath(file.path)).catch(() => {});
    await updateCalibration(app, ctx.projectDir).catch(() => {});
    new Notice(ctx.kind === '费曼' ? '🎓 讲解完成！看看「讲解总结」' : '🎉 测验完成！结果已记入进度表；错题卡片草稿在 卡片/待审.md', 8000);
    await log(app, ctx, '测验完成', `[[${file.path.replace(/\.md$/, '')}]]`);
  } else new Notice(`✅ 第 ${ctx.qno} 题已批改`, 4000);
}

// ---------- 其他动作 ----------
async function runAction(app, Notice, tp, action, ctx, file) {
  const rel = (p) => (ctx.projectDir ? `${ctx.projectDir}/${p}` : p);
  const cwd = path.join(app.vault.adapter.getBasePath(), ctx.projectDir);
  const open = async (p) => {
    const f = app.vault.getAbstractFileByPath(ctx.projectDir && p.startsWith(ctx.projectDir + '/') ? p : rel(p));
    if (f) await app.workspace.getLeaf(true).openFile(f);
  };
  const waitNotice = new Notice(`⏳ ${S.ai} 正在${LABELS[action]}…（可以继续看别的笔记）`, 0);
  const readOnly = action === 'today' || action === 'map';
  let out;
  try {
    if (!readOnly) snapshot(app);
    out = await runClaude(ACTIONS[action](ctx), cwd, { edit: !readOnly, minutes: 12 });
  } catch (e) {
    waitNotice.hide();
    new Notice(`❌ 调用 ${S.ai} 失败：` + e.message, 12000);
    await log(app, ctx, LABELS[action], `> [!error] 调用 ${S.ai} 失败\n> ${String(e.message).replace(/\n/g, '\n> ')}`);
    return;
  }
  waitNotice.hide();
  const { ctl, body } = parseOutput(out);

  if (ctl.STOP || ctl.NONE) {
    new Notice((ctl.STOP ? '⚠️ ' : 'ℹ️ ') + (ctl.STOP || ctl.NONE), 10000);
    await log(app, ctx, LABELS[action], ctl.STOP || ctl.NONE);
    return;
  }

  if (action === 'today') {
    const f = await writeFile(app, rel('今日.md'), body + '\n');
    await app.workspace.getLeaf(true).openFile(f);
    new Notice('☀️ 今日计划已排好', 5000);
    return;
  }

  if (action === 'map') {
    let canvas;
    try {
      canvas = JSON.parse(body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1));
      if (!Array.isArray(canvas.nodes)) throw new Error('缺少 nodes');
      canvas.edges = Array.isArray(canvas.edges) ? canvas.edges : [];
    } catch (e) {
      new Notice('❌ 知识地图格式有误，请再试一次', 8000);
      await log(app, ctx, LABELS[action], '> [!error] 知识地图 JSON 无法解析：' + e.message);
      return;
    }
    const f = await writeFile(app, rel('知识地图.canvas'), JSON.stringify(canvas, null, 1));
    await app.workspace.getLeaf(true).openFile(f);
    new Notice('🗺️ 知识地图已更新', 5000);
    return;
  }

  if (action === 'review' || action === 'recall') {
    const kind = action === 'review' ? '读后' : '复习';
    const parts = body.split(SPLIT_RE).map((s) => s.trim()).filter(Boolean);
    let intro = '', questions = parts;
    if (parts.length && !/^## 第/.test(parts[0])) { intro = parts[0]; questions = parts.slice(1); }
    if (!questions.length) { questions = [intro]; intro = ''; }   // 没按格式分隔：整段当作第 1 题
    const folder = rel('测验');
    if (!app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
    const fmLines = ['---', 'type: 测验', `kind: ${kind}`];
    if (file && action === 'review') fmLines.push(`chapter: "[[${file.path.replace(/\.md$/, '')}]]"`);
    fmLines.push(`created: ${tp.date.now('YYYY-MM-DD HH:mm')}`, 'status: 进行中', '---');
    const guide = ['> [!tip] 怎么答题', '> 在最后一个「我的回答」下面写答案，写完按 **Ctrl+Shift+S → 提交回答**，再选一下把握程度。下一题会立刻出现，上一题的反馈稍后自动补上。',
      '> 卡住了就写「卡住了」+ 你现在的思路；想看答案写「看答案」；想提前结束写「结束」。'];
    const quiz = await app.vault.create(ctx.quizPath, [...fmLines, ...guide, '', intro, intro ? '' : null, questions[0], '', ''].filter((x) => x !== null).join('\n'));
    await writeBank(app, ctx.quizPath, questions.slice(1));
    await app.workspace.getLeaf(true).openFile(quiz);
    new Notice(`📝 ${kind}测验已开始（共 ${questions.length} 题）`, 5000);
    await log(app, ctx, LABELS[action], `[[${ctx.quizPath.replace(/\.md$/, '')}]]`);
    return;
  }

  await log(app, ctx, LABELS[action], body);
  new Notice(`✅ ${LABELS[action]}完成` + (body ? '：' + body.split('\n')[0].slice(0, 60) : ''), 8000);
  if (ctl.OPEN) await open(ctl.OPEN);
  else if (action === 'sync' || action === 'message') await open('助手消息.md');
}

async function startFeynman(tp, app, Notice, projectDir, file) {
  const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
  if (!app.vault.getAbstractFileByPath(rel('测验'))) await app.vault.createFolder(rel('测验'));
  const p = rel(`测验/${safeName(file.basename)} 费曼 ${tp.date.now('YYYYMMDD-HHmm')}.md`);
  const f = await app.vault.create(p, ['---', 'type: 测验', 'kind: 费曼', `chapter: "[[${file.path.replace(/\.md$/, '')}]]"`,
    `created: ${tp.date.now('YYYY-MM-DD HH:mm')}`, 'status: 进行中', '---',
    '> [!tip] 费曼讲解', `> 假设你要把 [[${file.path.replace(/\.md$/, '')}]] 讲给一个完全不懂的朋友听：不看材料，用大白话，讲清「是什么、为什么、怎么用」，可以举例子。`,
    '> 写完按 **Ctrl+Shift+S → 提交回答**。AI 会扮演这个朋友追问 3 次，最后告诉你哪里没讲清。写「结束」可提前结束。',
    '', '## 我的讲解', '', '**我的回答：**', '', ''].join('\n'));
  await app.workspace.getLeaf(true).openFile(f);
}

// ---------- 实操验收 ----------
// 验收脚本在「练习环境」（服务器 / 虚拟机 / WSL）里运行，检查的是那台机器上的状态。
// 结果夹在两行标记之间输出，方便从终端整段复制回来（或由 ssh 方式自动截取）。
const CHECK_BEGIN = '=====STUDY-CHECK-RESULT-BEGIN=====';
const CHECK_END = '=====STUDY-CHECK-RESULT-END=====';
const CHECK_LABEL = {
  paste: () => '🧪 复制验收命令（粘贴到练习环境的终端运行）',
  ssh: (s) => `🧪 运行验收（通过 SSH 在 ${s.sshHost || '服务器'} 上运行）`,
  wsl: () => '🧪 复制验收命令（粘贴到 WSL 运行）',
};

async function checkTarget(app, Notice, projectDir, file) {
  const no = (file.basename.match(/^(\d+)/) || [])[1];
  if (!no) { new Notice('这篇笔记的文件名不是以序号开头，找不到对应的验收脚本'); return null; }
  const dir = `${projectDir ? projectDir + '/' : ''}实操`;
  const scriptRel = `${dir}/${no}-check.sh`;
  if (!(await app.vault.adapter.exists(scriptRel))) {
    new Notice(`还没有验收脚本 ${scriptRel}。可以用「给 AI 留言」让它补写`, 8000); return null;
  }
  const text = (await app.vault.adapter.read(scriptRel)).replace(/\r\n?/g, '\n');   // Windows 换行符会让 bash 报错
  return { no, dir, scriptRel, text, resultRel: `${dir}/${no}-验收结果.md` };
}

// 自带脚本内容的一行命令：脚本用 base64 编码嵌进去，所以不依赖任何文件路径，粘贴到哪台 Linux 都能跑。
// 只用 POSIX sh 语法（不用 bash 的 <(...)），因为阿里云 Workbench 等终端的默认 shell 可能是 sh（dash）。
function pasteCommand(text) {
  const b64 = Buffer.from(text, 'utf8').toString('base64');
  return `(d=$(mktemp -d); echo ${b64} | base64 -d > "$d/check.sh"; bash "$d/check.sh" "$d"; echo; echo '${CHECK_BEGIN}'; cat "$d"/*.md 2>/dev/null; echo '${CHECK_END}'; rm -rf "$d")`;
}

function extractResult(out) {
  const t = String(out || '').replace(/\r/g, '');
  const a = t.lastIndexOf(CHECK_BEGIN);
  if (a < 0) return null;
  const b = t.indexOf(CHECK_END, a);
  const body = t.slice(a + CHECK_BEGIN.length, b < 0 ? undefined : b).split('\n').map((l) => l.replace(/\s+$/, '')).join('\n').trim();
  return body || null;
}

async function saveResult(app, Notice, t, body) {
  await writeFile(app, t.resultRel, body + '\n');
  const sum = (body.match(/通过[：:]?\s*\d+\s*\/\s*\d+/) || [])[0];
  new Notice(`🧪 验收结果已写入 ${t.resultRel}` + (sum ? `（${sum}）` : ''), 8000);
}

async function runCheck(app, Notice, projectDir, file) {
  const t = await checkTarget(app, Notice, projectDir, file);
  if (!t) return;
  if (S.checkMode === 'wsl') {
    const base = app.vault.adapter.getBasePath();
    const cmd = `sed 's/\\r$//' ${sq(toWslPath(path.join(base, t.scriptRel)))} | bash -s -- ${sq(toWslPath(path.join(base, t.dir)))}`;
    await navigator.clipboard.writeText(cmd);
    new Notice('🧪 验收命令已复制。打开 WSL 终端，右键粘贴并回车，结果会出现在笔记的「自动验收」里', 8000);
    return;
  }
  if (S.checkMode === 'ssh') {
    if (!S.sshHost) { new Notice('「学习设置.md」里的 SSH主机 还没填（例如 ops@47.x.x.x）。先改成粘贴方式也可以', 10000); return; }
    new Notice(`🧪 正在通过 SSH 在 ${S.sshHost} 上运行验收…`, 4000);
    const r = await sshRun(S.sshHost, t.text);
    const body = extractResult(r.stdout);
    if (body) { await saveResult(app, Notice, t, body); return; }
    await navigator.clipboard.writeText(pasteCommand(t.text));
    const why = (r.stderr || r.error || '').trim().split('\n').slice(-2).join(' ').slice(0, 160);
    new Notice(`❌ SSH 验收失败${why ? '：' + why : ''}\n已改为复制粘贴用的验收命令：在服务器终端里粘贴运行，再选「📥 粘贴验收结果」。` +
      '\n常见原因：还没配好密钥免密登录，或第一次连接这台服务器（先在 PowerShell 里手动 ssh 登录一次）。', 15000);
    return;
  }
  await navigator.clipboard.writeText(pasteCommand(t.text));
  new Notice('🧪 验收命令已复制（脚本内容已包含在命令里）。\n① 在练习服务器的终端（例如阿里云 Workbench）里粘贴并回车\n② 把输出全部复制（至少包含 =====STUDY-CHECK-RESULT 两行之间的内容）\n③ 回到这篇笔记，Ctrl+Shift+S →「📥 粘贴验收结果」', 15000);
}

async function pasteCheckResult(app, Notice, projectDir, file) {
  const t = await checkTarget(app, Notice, projectDir, file);
  if (!t) return;
  let clip = '';
  try { clip = await navigator.clipboard.readText(); } catch (_) {}
  const body = extractResult(clip);
  if (!body) { new Notice('剪贴板里没找到验收结果。请在终端里把输出复制下来（要包含 =====STUDY-CHECK-RESULT-BEGIN===== 这一行和后面的内容），再选一次', 10000); return; }
  await saveResult(app, Notice, t, body);
}

function sshExe() {
  const p = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe');
  try { if (fs.existsSync(p)) return p; } catch (_) {}
  return 'ssh';
}
// 用本机的 ssh 在服务器上运行脚本：脚本内容从 stdin 传过去，不需要先拷到服务器。
// BatchMode=yes：不弹密码提示（Obsidian 里没有终端可以输入），没配好密钥会直接失败，而不是卡住。
function sshRun(host, text) {
  const remote = `d=$(mktemp -d) && bash -s -- "$d"; echo; echo '${CHECK_BEGIN}'; cat "$d"/*.md 2>/dev/null; echo '${CHECK_END}'; rm -rf "$d"`;
  return new Promise((resolve) => {
    const out = [], err = [];
    let done = false;
    const text2 = (a) => Buffer.concat(a).toString('utf8');   // 整段再解码，避免中文被切成两半
    const finish = (r) => { if (!done) { done = true; resolve({ stdout: text2(out), stderr: text2(err), ...r }); } };
    let p;
    try {
      p = spawn(sshExe(), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, remote], { windowsHide: true });
    } catch (e) { finish({ code: -1, error: e.message }); return; }
    const timer = setTimeout(() => { try { p.kill(); } catch (_) {} finish({ code: -1, error: '超过 2 分钟没有结束' }); }, 120000);
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => err.push(d));
    p.on('error', (e) => { clearTimeout(timer); finish({ code: -1, error: e.message }); });
    p.on('close', (code) => { clearTimeout(timer); finish({ code }); });
    p.stdin.on('error', () => {});
    p.stdin.end(Buffer.from(text, 'utf8'));
  });
}

// Codex 等工具默认读 AGENTS.md，这里只放一句指向 CLAUDE.md，规则只维护一份
const AGENTS_MD = '# 说明\n\n本学习项目的全部规则写在同一文件夹的 `CLAUDE.md` 里。开始任何工作前，先完整阅读 `CLAUDE.md` 和 `进度.md`，并严格遵守。\n';
const INSTR_FILE = '学习工作流指令/导入书籍.md';

async function importBook(tp, app, Notice, projectDir) {
  const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
  if (!app.vault.getAbstractFileByPath(INSTR_FILE)) { new Notice(`找不到 ${INSTR_FILE}，请重新安装学习工作流套件`, 8000); return; }
  let files = [];
  try { files = ((await app.vault.adapter.list(rel('资料/原书'))).files || []).map((f) => f.split('/').pop()).filter((f) => /\.(epub|pdf)$/i.test(f)); } catch (_) {}
  if (!files.length) { new Notice('「资料/原书」里还没有 EPUB 或 PDF。先在系统文件管理器里把书复制进去', 8000); return; }
  const book = await tp.system.suggester(files, files, false, '导入哪本书？');
  if (!book) return;
  const up = projectDir ? '../'.repeat(projectDir.split('/').length) : '';
  const text = `请先完整阅读 ${up}${INSTR_FILE}，然后严格按里面的步骤导入这本书：资料/原书/${book}`;
  await navigator.clipboard.writeText(text);
  new Notice('📋 导入指令已复制。终端打开后：右键粘贴 → 回车（全程约 5～20 分钟，按提示操作）', 10000);
  if (tp.user && tp.user.open_claude) await tp.user.open_claude(tp);
}

async function upgradeProject(app, Notice, projectDir, claudeMd, skill) {
  const m = claudeMd.match(/## 关于我和这个项目[\s\S]*?(?=\n## )/);
  const name = (claudeMd.match(/^# 学习项目：(.+)$/m) || [])[1] || projectDir.split('/').pop();
  if (!m) { new Notice('CLAUDE.md 里找不到「关于我和这个项目」，无法自动升级，请用「给 AI 留言」处理'); return; }
  const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
  await writeFile(app, rel('CLAUDE.旧版备份.txt'), claudeMd);
  await writeFile(app, rel('CLAUDE.md'), buildClaudeMdFromAbout({ name, skill, about: m[0], projectDir }));
  for (const d of ['测验', '资料', '资料/原书'].concat(skill ? ['实操'] : [])) if (!app.vault.getAbstractFileByPath(rel(d))) await app.vault.createFolder(rel(d));
  await writeFile(app, rel('AGENTS.md'), AGENTS_MD);
  await ensureCardFiles(app, projectDir, name);
  await updateCalibration(app, projectDir).catch(() => {});
  new Notice(`🔧 已升级到 ${VERSION}。旧说明书备份为 CLAUDE.旧版备份.txt` + (skill ? '。已学过的课没有验收脚本，需要的话用「给 AI 留言」让它补写' : ''), 10000);
}

async function log(app, ctx, title, text) {
  const p = ctx.projectDir ? `${ctx.projectDir}/助手消息.md` : '助手消息.md';
  const time = window.moment ? window.moment().format('YYYY-MM-DD HH:mm') : ctx.today;
  const entry = `## ${time} · ${title}\n${text}\n\n---\n`;
  const head = '# 助手消息\n\n> 学习助手每次运行的回复，最新的在最上面。\n\n';
  const f = app.vault.getAbstractFileByPath(p);
  if (!f) { await app.vault.create(p, head + entry); return; }
  await app.vault.process(f, (c) => (c.startsWith(head) ? head + entry + c.slice(head.length) : head + entry + c));
}

async function newProject(tp, app, Notice) {
  const nameIn = await tp.system.prompt('学习项目名称（例如 Linux运维）', '');
  if (!nameIn || !nameIn.trim()) return;
  const name = safeName(nameIn);
  const kind = await tp.system.suggester(
    ['🛠 学技能（没有教材或只有参考书，由 AI 规划课程、编写讲义）', '📘 读书（按一本书的章节学）'], ['skill', 'book'], false, '学习方式');
  if (!kind) return;
  const tips = kind === 'skill'
    ? '介绍一下：为什么学、学到什么程度算完成、已有基础、每天能用多少时间、练习环境（例如 云服务器 / 虚拟机 / Windows 上的 WSL Ubuntu）'
    : '介绍一下：读哪本书、为什么学、学到什么程度算完成、已有基础、每天能用多少时间';
  const intro = await tp.system.prompt(tips, '', false, true);
  if (intro === null || intro === undefined) return;

  const projectDir = S.studyRoot ? `${S.studyRoot}/${name}` : name;
  if (app.vault.getAbstractFileByPath(projectDir)) { new Notice(`「${projectDir}」已经存在，换个名字`); return; }
  const dirs = [...(S.studyRoot ? [S.studyRoot] : []), projectDir, ...['章节', '测验', '问答', '卡片', '资料', '资料/原书'].map((d) => `${projectDir}/${d}`)];
  if (kind === 'skill') dirs.push(`${projectDir}/实操`);
  for (const d of dirs) if (!app.vault.getAbstractFileByPath(d)) await app.vault.createFolder(d);
  const today = tp.date.now('YYYY-MM-DD');
  await app.vault.create(`${projectDir}/CLAUDE.md`, buildClaudeMd({ name, kind, intro: intro.trim() || '（未填写）', projectDir, today }));
  await app.vault.create(`${projectDir}/进度.md`, buildProgressMd(kind));
  await writeFile(app, `${projectDir}/AGENTS.md`, AGENTS_MD);
  await ensureCardFiles(app, projectDir, name);
  const ctx = { today, projectDir, filePath: `${projectDir}/CLAUDE.md`, skill: kind === 'skill', unit: kind === 'skill' ? '课' : '章', kindHint: '' };

  const bookSteps = [
    `1. 把 EPUB 或 PDF 放进 [[${projectDir}/资料/原书]] 文件夹（在系统文件管理器里复制进去）。`,
    '2. 按 Ctrl+Shift+S →「📥 导入书籍」选择这本书，终端打开后右键粘贴、回车（每本书一次）。',
  ];
  if (kind === 'book') {
    await log(app, ctx, '新建项目', ['项目已建好。下一步导入书籍（只需在终端做一次）：', ...bookSteps,
      '3. 导入完成后回到 Obsidian，按 Ctrl+Shift+S →「☀️ 今日学习」或「▶️ 开始新一课 / 新一章」。',
      '网页教程：用 Obsidian Web Clipper 存成 Markdown 放进 资料/ 即可，不用导入。'].join('\n'));
    await app.workspace.getLeaf(true).openFile(app.vault.getAbstractFileByPath(`${projectDir}/助手消息.md`));
    new Notice('✅ 项目已建好，请按 助手消息 里的步骤导入书籍', 8000);
    return;
  }
  await log(app, ctx, '新建项目', ['项目已建好，AI 正在规划路线图。', '想让它参考几本书：', ...bookSteps,
    '3. 回到 Obsidian 按 Ctrl+Shift+S →「🧭 重新生成路线图」。'].join('\n'));
  window.__studyBusy = window.__studyBusy || new Set();
  window.__studyBusy.add(projectDir);
  new Notice(`✅ 项目已建好，${S.ai} 正在规划路线图（1～3 分钟）…`, 6000);
  await runAction(app, Notice, tp, 'roadmap', ctx, null).finally(() => window.__studyBusy.delete(projectDir));
}

study.buildClaudeMd = buildClaudeMd;
study.buildProgressMd = buildProgressMd;
module.exports = study;
