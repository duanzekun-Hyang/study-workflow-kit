/**
 * 学习助手的主体（v3.4 起放在这里，由 study.js 每次重新加载：升级套件后不用重启 Obsidian 就生效）
 * 在 Obsidian 里完成整个学习流程：学习准备 → 路线图 → 开始新一课/章 → 实操验收 → 写总结 → 测验 → 复习 → 知识地图。
 * 每一步都依赖前一步：开始之前先做「前置检查」，必须的条件没满足就拦下（🛑），建议的条件没满足就提醒（⚠️）。
 * 练习环境（在哪台机器、怎么登录、用什么 shell、怎么验收）记在每个项目的「准备.md」里，脚本和 AI 都从那里读，不写死。
 * 菜单会根据当前打开的笔记，把最可能要做的操作排在第一位。
 * AI（Claude / Codex / DeepSeek / DSH / Antigravity，在「学习设置.md」里切换）在后台运行，只能修改当前学习项目文件夹里的文件。
 */
const { execFile, spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { Buffer } = require('buffer');

// 个人设置在库根目录的「学习设置.md」（第一次运行时自动生成，升级套件不会覆盖它）
const SETTINGS_FILE = '学习设置.md';
const os = require('os');
let CORE = null;
let LINT = null;
let CANVAS = null;
let INDEX = null;
let JUDGE, JUDGE_SCORE, isNone, isEmpty, notShellEnv, addDays, daysBetween, fmtScore,
  parseFrontmatter, getMode, isSkillMode, getBookMeta, extractRubric, judgeOf,
  parseQuizResults, scoreOf, parseEndSections, parseReviewDays, settleProgressText,
  skipDueReviews, parseSkippedReviews, splitCardAnswer, extractCheckMistakes,
  collectLessonWeakness, parseProgressRows, parseBlueprintRows, targetUnitNo,
  dueReviews, summaryWritten, decideNext;
function loadCore(app) {
  const tpl = app && app.plugins && app.plugins.plugins && app.plugins.plugins['templater-obsidian'];
  const folder = (tpl && tpl.settings && tpl.settings.user_scripts_folder) || 'Scripts';
  const base = app && app.vault && app.vault.adapter ? app.vault.adapter.getBasePath() : null;
  const file = base ? path.join(base, folder, 'lib_core.js') : path.join(__dirname, 'lib_core.js');
  try { delete require.cache[require.resolve(file)]; } catch (_) {}
  CORE = require(file);
  ({
    JUDGE, JUDGE_SCORE, isNone, isEmpty, notShellEnv, addDays, daysBetween, fmtScore,
    parseFrontmatter, getMode, isSkillMode, getBookMeta, extractRubric, judgeOf,
    parseQuizResults, scoreOf, parseEndSections, parseReviewDays, settleProgressText,
    skipDueReviews, parseSkippedReviews, splitCardAnswer, extractCheckMistakes,
    collectLessonWeakness, parseProgressRows, parseBlueprintRows, targetUnitNo,
    dueReviews, summaryWritten, decideNext,
  } = CORE);
  return CORE;
}
function loadLint(app) {
  const tpl = app && app.plugins && app.plugins.plugins && app.plugins.plugins['templater-obsidian'];
  const folder = (tpl && tpl.settings && tpl.settings.user_scripts_folder) || 'Scripts';
  const base = app && app.vault && app.vault.adapter ? app.vault.adapter.getBasePath() : null;
  const file = base ? path.join(base, folder, 'lib_lint.js') : path.join(__dirname, 'lib_lint.js');
  try { delete require.cache[require.resolve(file)]; } catch (_) {}
  LINT = require(file);
  return LINT;
}
function loadCanvas(app) {
  const tpl = app && app.plugins && app.plugins.plugins && app.plugins.plugins['templater-obsidian'];
  const folder = (tpl && tpl.settings && tpl.settings.user_scripts_folder) || 'Scripts';
  const base = app && app.vault && app.vault.adapter ? app.vault.adapter.getBasePath() : null;
  const file = base ? path.join(base, folder, 'lib_canvas.js') : path.join(__dirname, 'lib_canvas.js');
  try { delete require.cache[require.resolve(file)]; } catch (_) {}
  CANVAS = require(file);
  return CANVAS;
}
function loadIndex(app) {
  const tpl = app && app.plugins && app.plugins.plugins && app.plugins.plugins['templater-obsidian'];
  const folder = (tpl && tpl.settings && tpl.settings.user_scripts_folder) || 'Scripts';
  const base = app && app.vault && app.vault.adapter ? app.vault.adapter.getBasePath() : null;
  const file = base ? path.join(base, folder, 'lib_index.js') : path.join(__dirname, 'lib_index.js');
  try { delete require.cache[require.resolve(file)]; } catch (_) {}
  INDEX = require(file);
  return INDEX;
}
if (typeof __dirname !== 'undefined') { try { loadCore(null); loadLint(null); loadCanvas(null); loadIndex(null); } catch (_) {} }
const DEFAULTS = { studyRoot: '学习', quizQuestions: 5, gradeModel: '', askModel: 'haiku', autoSnapshot: true, checkMode: '粘贴', sshHost: '', checkShell: 'bash', reviewCap: 6, reviewIntervals: '3,14,30', resumeDays: 3, auditBatch: 8, lastProject: '' };
const KEYS = { 项目文件夹: 'studyRoot', 测验题数: 'quizQuestions', 批改模型: 'gradeModel', 划线提问模型: 'askModel', 自动快照: 'autoSnapshot', 验收方式: 'checkMode', SSH主机: 'sshHost', 每日复习上限: 'reviewCap', 复习周期: 'reviewIntervals', 中断提醒天数: 'resumeDays', 审卡每批: 'auditBatch', 上次项目: 'lastProject' };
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
  '- 这两项是**默认值**。每个学习项目的 `准备.md` 里也有「验收方式」「SSH主机」，填了就以项目里的为准（不同项目可以在不同的机器上练习）',
].join('\n');
function normCheckMode(v) {
  const m = String(v || '').trim().toLowerCase();
  if (m === 'ssh') return 'ssh';
  if (m === 'wsl') return 'wsl';
  if (m === '无' || m === 'none' || m === '不验收') return 'none';
  return 'paste';   // 粘贴 / paste / 空 / 写错了
}
const yamlLine = (k, v) => `${k}: ${typeof v === 'string' ? JSON.stringify(v) : v}`;
async function loadSettings(app) {
  loadCore(app);
  try { loadLint(app); } catch (_) {}
  try { loadCanvas(app); } catch (_) {}
  try { loadIndex(app); } catch (_) {}
  AI = loadAI(app);
  const all = [...Object.entries(AI.AI_KEYS).map(([k, [, d]]) => [k, d]), ...Object.entries(KEYS).map(([k, v]) => [k, DEFAULTS[v]])];
  let f = app.vault.getAbstractFileByPath(SETTINGS_FILE);
  if (!f) {
    f = await app.vault.create(SETTINGS_FILE, `---\n${all.map(([k, d]) => yamlLine(k, d)).join('\n')}\n---\n# 学习设置\n\n${AI.AI_HELP}\n- **项目文件夹**：新建的学习项目放在哪个文件夹下\n- **测验题数**：读后测验出几道题\n- **批改模型**：留空 = 默认模型；填 haiku = 用快速模型（各后端自动换成对应的快速模型）\n- **划线提问模型**：haiku = 快速模型；觉得回答不够好就改成 sonnet 或留空（= 默认模型）\n- **自动快照**：装了 Obsidian Git 时，AI 改文件前先自动提交一次\n- **每日复习上限**：到期复习堆积时，一次「今日复习」最多复习几项（最早到期的先做，其余顺延到明天）
- **审卡每批**：一次审卡片最多显示几张，其余下次再审（默认 8）\n- **中断提醒天数**：隔了几天没学，菜单最上面会出现「🧭 接上次的进度」\n- **上次项目**：脚本自动记住；当前打开的笔记不在任何学习项目里时，「▶ 继续学习」就接着这个项目\n${CHECK_HELP}\n\n升级学习工作流套件时不会覆盖这个文件；新版本增加的设置项会自动补到上面。\n`);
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
  S.reviewCap = Math.max(1, Number(S.reviewCap) || 6); S.resumeDays = Math.max(1, Number(S.resumeDays) || 3);
  S.auditBatch = Math.max(1, Number(S.auditBatch) || 8);
  S.gradeModel = S.gradeModel || ''; S.askModel = S.askModel || '';
  S.checkMode = normCheckMode(S.checkMode); S.sshHost = String(S.sshHost || '').trim();
  S.ai = AI.label(S);
  return S;
}

const PROJECT_MARK = 'CLAUDE.md';
const VERSION = 'v3.18.1';
const PREP_FILE = '准备.md';
const BRIEF_FILE = '项目/任务书.md';
const ANSWER_RE = /\*\*我的回答[^*\n]*\*\*/g;
const SPLIT_RE = /^\s*===第\s*\d+\s*题===\s*$/m;
const STUCK_RE = /^(卡住了|卡住|不会|没思路|看答案)/;
const END_RE = /^结束[。.!！]?$/;
// ---------- 回答模板 ----------
// 题目有编号小问（> 1. …？）→ 放上同号的 1. 2. 序号：
//   要写命令的小问 → 序号下面放一个代码块（粘贴进去不会被 Markdown 改成斜体）；
//   既要命令又问「为什么」的小问 → 代码块下面再留一行「说明：」；
//   其余小问 → 序号后面直接写文字。
// 没有小问、但题目要写命令 → 「我的回答」下面放一个「命令：」代码块。
// 小问里都不要命令、但题干要写命令（「写出这条命令，并回答两个问题」）→ 先放「命令：」代码块，再放序号。
const EMPTY_CODE_RE = /^[ \t]*```[\w-]*[ \t]*\n(?:[ \t]*\n)*[ \t]*```[ \t]*$/gm;
const EMPTY_SLOT_RE = /^[ \t]*(\d+)[.、)）][ \t]*$/gm;
const EMPTY_LABEL_RE = /^[ \t]*(命令|说明)[：:][ \t]*$/gm;
const SUB_CMD_RE = /命令[^？?。，,]{0,6}[？?]|(写出|给出|用|哪条|什么|哪个|一条)[^？?\n]{0,12}(命令|脚本)/;
function answerTemplate(question, onlyParts) {
  const q = String(question);
  const fence = '```' + (S.checkShell || 'sh');
  const subs = [];
  for (const m of q.matchAll(/^>\s*(\d+)[.、)）]\s+(.+)$/gm)) {
    if (!/[？?]/.test(m[2]) || subs.some((x) => x.n === m[1])) continue;
    const cmd = SUB_CMD_RE.test(m[2]);
    subs.push({ n: m[1], cmd, why: cmd && (m[2].match(/[？?]/g) || []).length >= 2 });
  }
  const stem = q.split('\n').filter((l) => !/^>\s*\d+[.、)）]\s/.test(l)).join('\n');
  const stemCmd = /题型[：:]\s*命令/.test(q) || /(写出|给出|用)[^\n。]{0,10}(一条|这条|完整的?)?(命令|脚本)/.test(stem);
  const pick = (n) => !onlyParts || !onlyParts.length || onlyParts.includes(Number(n));
  const parts = [];
  if (stemCmd && (!onlyParts || !onlyParts.length) && !subs.some((x) => x.cmd)) parts.push('命令：', fence, '', '```');
  if (subs.length && parts.length) parts.push('');
  for (const x of subs) {
    if (!pick(x.n)) continue;
    if (!x.cmd) { parts.push(`${x.n}. `); continue; }
    parts.push(`${x.n}. `, '   ' + fence, '   ', '   ```');
    if (x.why) parts.push('   说明：');
  }
  return parts.join('\n');
}
// 回答里哪些小问（或「命令」）还空着：按序号切开，去掉没填的模板后看还剩不剩内容
function blankParts(text) {
  const t = String(text);
  const items = [...t.matchAll(/^[ \t]*(\d+)[.、)）][ \t]*(.*)$/gm)];
  const out = [];
  const head = items.length ? t.slice(0, items[0].index) : t;
  if (/^[ \t]*命令[：:][ \t]*$/m.test(head) && head.search(EMPTY_CODE_RE) !== -1) out.push('命令');
  items.forEach((m, k) => {
    const body = t.slice(m.index + m[0].length, k + 1 < items.length ? items[k + 1].index : undefined);
    if (!m[2].trim() && !stripTemplate(body)) out.push(`第 ${m[1]} 小问`);
    else if (/^[ \t]*```/m.test(body) && body.search(EMPTY_CODE_RE) !== -1) out.push(`第 ${m[1]} 小问的命令`);
  });
  return out;
}
// 最后一道题下面没有「**我的回答：**」（AI 出新题时漏写了）→ 补在题目提示框后面。
// 少了它，提交时会找到上一题的「我的回答」，把这一题的回答当成上一题去批改，作答模板也放不上。
function ensureAnswerMark(text) {
  const t = String(text).trimEnd();
  const heads = [...t.matchAll(/^## 第\s*\d+\s*题.*$/gm)];
  if (!heads.length) return t;
  const h = heads[heads.length - 1];
  const tail = t.slice(h.index);
  if (/\*\*我的回答[^*\n]*\*\*/.test(tail)) return t;
  const lines = tail.split('\n');
  let i = 1;
  while (i < lines.length && (!lines[i].trim() || /^>/.test(lines[i]))) i++;
  const q = lines.slice(0, i).filter((l) => !/^>\s*请在回答(后|完)?.{0,6}标注?把握/.test(l)).join('\n').trimEnd().replace(/(\n>[ \t]*)+$/, '').trimEnd();
  const rest = lines.slice(i).join('\n');
  return t.slice(0, h.index) + q + '\n\n**我的回答：**' + (rest.trim() ? '\n' + rest : '');
}
// 文本以空的「**我的回答：**」结尾时，按最后一道题补上回答模板
function withTemplate(text, onlyParts) {
  const t = ensureAnswerMark(text);
  if (!/\*\*我的回答(?:（补充）)?：\*\*$/.test(t)) return t;
  const heads = [...t.matchAll(/^## 第\s*\d+\s*题/gm)];
  const tpl = answerTemplate(heads.length ? t.slice(heads[heads.length - 1].index) : t, onlyParts);
  return tpl ? `${t}\n\n${tpl}` : t;
}
// 去掉没填的模板（空代码块、「命令：」、空的序号），剩下的才是真正写了的回答
function stripTemplate(text) {
  return String(text).replace(EMPTY_CODE_RE, '').replace(EMPTY_LABEL_RE, '').replace(EMPTY_SLOT_RE, '').trim();
}
// 最后一个「我的回答」下面写了内容、还没提交（后面没有把握、批改中提示、反馈框或总结）
function hasPendingAnswer(content) {
  content = ensureAnswerMark(content);
  const marks = [...content.matchAll(ANSWER_RE)];
  const last = marks[marks.length - 1];
  if (!last) return false;
  const after = content.slice(last.index + last[0].length);
  return !!stripTemplate(after) && !/^把握：[1-5]\/5\s*$/m.test(after) && !/⏳/.test(after) && !/^>\s*\[!/m.test(after) && !/^## /m.test(after);
}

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
async function readLatest(app, file) {
  const eds = editorsOf(app, file);
  if (eds.length && eds[0].view && eds[0].view.editor) return eds[0].view.editor.getValue();
  return app.vault.read(file);
}
async function flushEditors(app, file) {
  for (const l of editorsOf(app, file)) {
    if (l.view && typeof l.view.save === 'function') { try { await l.view.save(); } catch (_) {} }
  }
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
const rubricPath = (quizPath) => quizPath.replace(/([^/]+)\.md$/, '.题库/$1.rubrics.json');
async function readBank(app, quizPath) {
  try { return JSON.parse(await app.vault.adapter.read(bankPath(quizPath))); } catch (_) { return []; }
}
async function writeBank(app, quizPath, arr) {
  const p = bankPath(quizPath); const dir = p.slice(0, p.lastIndexOf('/'));
  if (!(await app.vault.adapter.exists(dir))) await app.vault.adapter.mkdir(dir);
  await app.vault.adapter.write(p, JSON.stringify(arr, null, 1));
}
async function readRubrics(app, quizPath) {
  try { return JSON.parse(await app.vault.adapter.read(rubricPath(quizPath))) || {}; } catch (_) { return {}; }
}
async function writeRubrics(app, quizPath, obj) {
  const p = rubricPath(quizPath); const dir = p.slice(0, p.lastIndexOf('/'));
  if (!(await app.vault.adapter.exists(dir))) await app.vault.adapter.mkdir(dir);
  await app.vault.adapter.write(p, JSON.stringify(obj, null, 1));
}
function sliceQuestion(content, qno) {
  const text = String(content || '').replace(/\r/g, '');
  const heads = [...text.matchAll(/^## 第\s*(\d+)\s*题.*$/gm)];
  const idx = heads.findIndex((h) => String(Number(h[1])) === String(Number(qno)));
  if (idx === -1) return '';
  const start = heads[idx].index;
  const end = idx + 1 < heads.length ? heads[idx + 1].index : text.length;
  return text.slice(start, end).split(/^## 测验总结/m)[0].replace(/\n---\s*$/, '').trim();
}

function toWslPath(winPath) {
  const p = winPath.replace(/\\/g, '/');
  const m = p.match(/^([A-Za-z]):\/(.*)$/);
  return m ? `/mnt/${m[1].toLowerCase()}/${m[2]}` : p;
}
const sq = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

// ---------- 待修清单：工具出问题不打断学习 ----------
// 原则：学习者只管学。AI 调用失败、SSH 连不上、格式解析出错……都先降级成能继续学的做法，把问题记进库根目录的「待修清单.md」，
// 攒到有空时统一修（可以把这个文件交给终端里的 AI：「按待修清单修」）。
const FIX_FILE = '待修清单.md';
async function logIssue(app, ctx, what, err, fallback) {
  try {
    const time = window.moment ? window.moment().format('YYYY-MM-DD HH:mm') : (ctx && ctx.today) || '';
    const proj = ctx && ctx.projectDir ? ctx.projectDir.split('/').pop() : '（库根目录）';
    const msg = String((err && err.message) || err || '').replace(/\s+/g, ' ').slice(0, 300);
    const line = `- [ ] ${time} · ${proj} · ${what}：${msg}${fallback ? ` → 已改为：${fallback}` : ''}\n`;
    const head = '# 待修清单\n\n> 学习时遇到的工具问题记在这里，**不用当场处理**，先继续学。\n> 攒几条后统一修：在终端里打开 AI，说「请按 待修清单.md 逐条排查并修复，修好的打勾」。\n\n';
    const f = app.vault.getAbstractFileByPath(FIX_FILE);
    if (!f) await app.vault.create(FIX_FILE, head + line);
    else await app.vault.process(f, (c) => c.replace(/\s*$/, '\n') + line);
  } catch (_) { /* 记录失败也不能打断学习 */ }
}
const openFixList = async (app) => { const f = app.vault.getAbstractFileByPath(FIX_FILE); if (f) await app.workspace.getLeaf(true).openFile(f); };
const fixCount = async (app) => {
  const t = await app.vault.adapter.read(FIX_FILE).catch(() => '');
  return (t.match(/^- \[ \]/gm) || []).length;
};

// ---------- 剪贴板：复制一次输出就自动写回 ----------
// 复制命令后开始监视剪贴板：你在终端里把输出复制一下，脚本发现结果标记就自动写回，不用再回 Obsidian 点「粘贴」。
function clipText() {
  try { const { clipboard } = require('electron'); if (clipboard) return Promise.resolve(clipboard.readText()); } catch (_) {}
  return navigator.clipboard.readText().catch(() => '');
}
function watchClipboard(test, onFound, minutes = 20) {
  if (window.__studyWatch) clearInterval(window.__studyWatch);
  const start = Date.now();
  window.__studyWatch = setInterval(async () => {
    if (Date.now() - start > minutes * 60000) { clearInterval(window.__studyWatch); window.__studyWatch = null; return; }
    let t = ''; try { t = await clipText(); } catch (_) {}
    if (!t || !test(t)) return;
    clearInterval(window.__studyWatch); window.__studyWatch = null;
    try { await onFound(t); } catch (_) {}
  }, 1500);
}
// 结果标记必须单独成行（复制的命令里也有标记文字，但前面有 echo，不会误判）
const hasLine = (t, marker) => new RegExp(`^\\s*${marker}\\s*$`, 'm').test(String(t).replace(/\r/g, ''));

// ---------- 卡片：审卡片、刷卡片（套件自带，不需要 Spaced Repetition 插件） ----------
// 卡片格式和 Spaced Repetition 插件一样：一行一张 `问题::答案`，复习记录写在行尾 `<!--SR:!下次日期,间隔天数,难度系数-->`。
// 所以以后想改用插件，已有的卡片和复习记录都能接着用。
const tagName = (name) => String(name).replace(/[^\p{L}\p{N}_\-]/gu, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || '卡片';
const DRAFT_TIP = (deck) => `> [!tip] 怎么审\n> AI 在每次测验结束后，把答错和高把握错误的知识点写成卡片草稿追加在这里。\n> 按 Ctrl+Shift+S →「▶ 继续学习」或「⋯ 更多 → 🃏 审卡片」，弹窗里一张一张改成自己的话，点「收下」就自动存进 [[${deck}]]，不用手动剪切。`;
const DECK_TIP = (draft) => `> [!tip] 正式复习卡片\n> 按 Ctrl+Shift+S →「▶ 继续学习」或「⋯ 更多 → 🃏 刷卡片」复习。新卡片从 [[${draft}]] 审过后自动加到下面。\n> 一行一张：问题和答案之间用两个英文冒号隔开。行尾的 \`<!--SR:...-->\` 是复习记录（下次日期、间隔、难度），不要删。`;
const cardPaths = (projectDir, name) => {
  const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
  return { dir: rel('卡片'), deck: rel(`卡片/${safeName(name)}.md`), draft: rel('卡片/待审.md'), pool: rel('卡片/预备卡池.md') };
};
async function ensureCardFiles(app, projectDir, name) {
  const P = cardPaths(projectDir, name);
  if (!app.vault.getAbstractFileByPath(P.dir)) await app.vault.createFolder(P.dir);
  if (!app.vault.getAbstractFileByPath(P.deck)) await app.vault.create(P.deck, `#flashcards/${tagName(name)}\n\n${DECK_TIP(P.draft.replace(/\.md$/, ''))}\n\n`);
  if (!app.vault.getAbstractFileByPath(P.draft)) await app.vault.create(P.draft, `# 待审卡片\n\n${DRAFT_TIP(P.deck.replace(/\.md$/, ''))}\n\n`);
  // 旧版的说明写的是「手动剪切 / 装插件」，换成新说法（只换说明框，卡片不动）
  const swapTip = async (p, tip) => {
    const f = app.vault.getAbstractFileByPath(p);
    if (f) await app.vault.process(f, (c) => c.replace(/> \[!tip\][^\n]*\n(?:>[^\n]*\n?)*/, (old) => (/剪切|Spaced Repetition 插件排期/.test(old) ? tip + '\n' : old)));
  };
  await swapTip(P.deck, DECK_TIP(P.draft.replace(/\.md$/, '')));
  await swapTip(P.draft, DRAFT_TIP(P.deck.replace(/\.md$/, '')));
}

// 一行是不是卡片：有 `::`，且不是标题、引用、列表外的说明
const SR_RE = /\s*<!--SR:!(\d{4}-\d{2}-\d{2}),(\d+),(\d+)-->\s*$/;
function parseCardLine(line) {
  const raw = String(line).replace(/\r$/, '');
  if (!raw.includes('::') || /^\s*(#|>|```|%%)/.test(raw)) return null;
  const sr = raw.match(SR_RE);
  const body = sr ? raw.slice(0, sr.index) : raw;
  const i = body.indexOf('::');
  const q = body.slice(0, i).trim(), a = body.slice(i + 2).trim();
  if (!q || !a) return null;
  return { q, a, due: sr ? sr[1] : null, ivl: sr ? Number(sr[2]) : 0, ease: sr ? Number(sr[3]) : 250, raw };
}
// 卡片里不能换行：弹窗里的换行存成 <br>
const oneLine = (s) => String(s || '').replace(/\r/g, '').trim().split('\n').map((x) => x.trim()).filter(Boolean).join('<br>');
const cardText = (q, a) => `${oneLine(q)}::${oneLine(a)}`;

async function readDrafts(app, P) {
  const text = await app.vault.adapter.read(P.draft).catch(() => '');
  const out = []; let source = '';
  text.replace(/\r/g, '').split('\n').forEach((l) => {
    const h = l.match(/^###\s+(.*)$/);
    if (h) { source = h[1].trim(); return; }
    const c = parseCardLine(l);
    if (c) out.push({ ...c, source });
  });
  return out;
}
async function readDeckCards(app, P) {
  const files = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(P.dir + '/') && f.path !== P.draft && f.path !== P.pool);
  const out = [];
  for (const f of files) {
    const t = await app.vault.cachedRead(f);
    t.split('\n').forEach((l) => { const c = parseCardLine(l); if (c) out.push({ ...c, file: f }); });
  }
  return out;
}

// 从「卡片/预备卡池.md」解锁某一课的预备卡片到「卡片/待审.md」（仅在真正开课/测验时触发，绝不提前轰炸）
async function unlockPoolCards(app, projectDir, name, lessonNo, today) {
  const nn = String(lessonNo || '').padStart(2, '0');
  const P = cardPaths(projectDir, name || '');
  const poolFile = app.vault.getAbstractFileByPath(P.pool);
  if (!poolFile) return 0;
  const raw = (await app.vault.read(poolFile)).replace(/\r/g, '');
  const re = new RegExp(`(^###\\s+第\\s*${nn}\\s*课[^\\n]*\\n)([\\s\\S]*?)(?=\\n###\\s+第\\s*\\d+\\s*课|$(?![\\s\\S]))`, 'm');
  const m = raw.match(re);
  if (!m) return 0;
  const cards = m[2].split('\n').map((l) => l.trim()).filter((l) => !!parseCardLine(l));
  if (!cards.length) return 0;
  await ensureCardFiles(app, projectDir, name || '');
  const draftFile = app.vault.getAbstractFileByPath(P.draft);
  const existingDraft = await app.vault.adapter.read(P.draft).catch(() => '');
  const existingDeck = await app.vault.adapter.read(P.deck).catch(() => '');
  const fresh = cards.filter((c) => {
    const q = c.split('::')[0].trim().slice(0, 24);
    return q && !existingDraft.includes(q) && !existingDeck.includes(q);
  });
  if (fresh.length && draftFile) {
    await app.vault.process(draftFile, (c) => c.replace(/\s*$/, '') + `\n\n### ${today} 第 ${nn} 课预备核心卡\n${fresh.join('\n')}\n`);
  }
  await app.vault.process(poolFile, (c) => c.replace(/\r/g, '').replace(re, '').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n');
  return fresh.length;
}
async function cardCounts(app, projectDir, name, today) {
  const P = cardPaths(projectDir, name);
  const drafts = (await readDrafts(app, P)).length;
  const cards = await readDeckCards(app, P);
  return { drafts, total: cards.length, due: cards.filter((c) => !c.due || c.due <= today).length };
}

// 把 old 那一行换成 next（next 为 null 就删掉）；按整行文字找，找不到就不动
async function replaceCardLine(app, file, oldRaw, next) {
  let hit = false;
  await app.vault.process(file, (c) => {
    const lines = c.split('\n');
    const i = lines.findIndex((l) => l.replace(/\r$/, '') === oldRaw);
    if (i === -1) return c;
    hit = true;
    if (next === null) lines.splice(i, 1); else lines[i] = next;
    return lines.join('\n');
  });
  return hit;
}
// 删掉下面已经没有卡片的「### 日期 来自 …」标题
async function tidyDrafts(app, P) {
  const f = app.vault.getAbstractFileByPath(P.draft);
  if (!f) return;
  await app.vault.process(f, (c) => {
    const lines = c.replace(/\r/g, '').split('\n');
    const keep = [];
    for (let i = 0; i < lines.length; i++) {
      if (/^###\s/.test(lines[i])) {
        let j = i + 1, has = false;
        while (j < lines.length && !/^#{1,3}\s/.test(lines[j])) { if (parseCardLine(lines[j]) || lines[j].trim()) has = true; j++; }
        if (!has) { i = j - 1; continue; }
      }
      keep.push(lines[i]);
    }
    return keep.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n\n';
  });
}

// 间隔重复（和 Spaced Repetition 插件同一套规则的简化版）：
//   忘了 → 明天再来，难度系数 -20；记得 → 间隔 × 系数；很轻松 → 间隔 × 系数 × 1.3，系数 +20
function schedule(card, grade, today) {
  let { ivl, ease } = card;
  const isNew = !card.due;
  if (grade === 'again') { ease = Math.max(130, ease - 20); ivl = 1; }
  else if (grade === 'good') ivl = isNew ? 3 : Math.max(ivl + 1, Math.round(ivl * ease / 100));
  else { ease += 20; ivl = isNew ? 4 : Math.max(ivl + 2, Math.round(ivl * ease / 100 * 1.3)); }
  const d = new Date(Date.parse(today) + ivl * 86400000).toISOString().slice(0, 10);
  return { ivl, ease, due: d };
}

// 弹窗的公共部分：Obsidian 自带的 Modal，关闭时返回结果
function cardModal(tp, title, build) {
  const { Modal } = tp.obsidian;
  const app = tp.app || window.app;
  return new Promise((resolve) => {
    const m = new Modal(app);
    let result = null;
    m.titleEl.setText(title);
    m.modalEl.style.width = 'min(640px, 92vw)';
    m.onOpen = () => build(m, (r) => { result = r; m.close(); });
    m.onClose = () => { m.contentEl.empty(); if (m.__comp) m.__comp.unload(); resolve(result); };
    m.open();
  });
}
function renderMd(tp, m, el, md, sourcePath) {
  const O = tp.obsidian; const app = tp.app || window.app;
  if (!m.__comp) { m.__comp = new O.Component(); m.__comp.load(); }
  const text = String(md).replace(/<br>/g, '\n\n');
  try {
    if (O.MarkdownRenderer.render) O.MarkdownRenderer.render(app, text, el, sourcePath || '', m.__comp);
    else O.MarkdownRenderer.renderMarkdown(text, el, sourcePath || '', m.__comp);
  } catch (_) { el.setText(text); }
}
const btn = (parent, text, cls, onClick) => {
  const b = parent.createEl('button', { text });
  if (cls) b.addClass(cls);
  b.style.marginRight = '8px'; b.style.marginTop = '6px';
  b.onclick = onClick;
  return b;
};
const box = (parent, label) => {
  parent.createEl('div', { text: label }).style.cssText = 'font-size:var(--font-ui-small);color:var(--text-muted);margin-top:12px;margin-bottom:4px';
  const d = parent.createEl('div');
  d.style.cssText = 'padding:8px 12px;border:1px solid var(--background-modifier-border);border-radius:6px;background:var(--background-secondary)';
  return d;
};
const area = (parent, label, value, rows) => {
  parent.createEl('div', { text: label }).style.cssText = 'font-size:var(--font-ui-small);color:var(--text-muted);margin-top:12px;margin-bottom:4px';
  const t = parent.createEl('textarea');
  t.value = String(value || '').replace(/<br>/g, '\n');
  t.rows = rows || 2;
  t.style.cssText = 'width:100%;resize:vertical;font-size:var(--font-text-size)';
  return t;
};

// 审卡片：一屏列出全部草稿，逐张改或一键收下（v3.10.1）
async function auditCards(tp, app, Notice, projectDir, name) {
  await ensureCardFiles(app, projectDir, name);
  const P = cardPaths(projectDir, name);
  const drafts = await readDrafts(app, P);
  if (!drafts.length) { new Notice('ℹ️ 没有待审的卡片草稿。测验结束后，AI 会把错题的知识点写成草稿放进来', 8000); return; }
  const deckFile = app.vault.getAbstractFileByPath(P.deck);
  const draftFile = app.vault.getAbstractFileByPath(P.draft);
  const batch = Math.max(1, Number(S.auditBatch) || 8);
  const shown = drafts.slice(0, batch);
  const rest = drafts.length - shown.length;
  const decisions = shown.map(() => null);
  const result = await cardModal(tp, `🃏 审卡片（本批 ${shown.length} 张 / 共 ${drafts.length} 张）`, (m, done) => {
    m.modalEl.style.width = 'min(780px, 94vw)';
    const el = m.contentEl;
    el.style.maxHeight = '72vh';
    el.style.overflow = 'auto';
    const tip = el.createEl('div');
    tip.setText(`本批显示前 ${shown.length} 张${rest ? `，还有 ${rest} 张下次再审` : ''}。改好文字后点「收下」；不想要点「不要」；没决定的会留在待审里。Ctrl+Enter 保存。`);
    tip.style.cssText = 'color:var(--text-muted);font-size:var(--font-ui-small);margin-bottom:8px';
    const cards = [];
    const setState = (i, act) => {
      decisions[i] = act;
      const c = cards[i];
      c.wrap.style.opacity = '0.55';
      c.state.setText(act === 'keep' ? '✅ 收下' : act === 'drop' ? '🗑 不要' : '⏭ 跳过');
    };
    shown.forEach((d, i) => {
      const wrap = el.createEl('div');
      wrap.style.cssText = 'border:1px solid var(--background-modifier-border);border-radius:6px;padding:8px 10px;margin-bottom:10px';
      const head = wrap.createEl('div');
      head.style.cssText = 'font-size:var(--font-ui-small);color:var(--text-muted);margin-bottom:4px;display:flex;justify-content:space-between;gap:8px';
      head.createEl('span', { text: `第 ${i + 1}/${drafts.length} 张${d.source ? ' · ' + d.source.replace(/^.*?来自\s*/, '') : ''}` });
      const state = head.createEl('span');
      state.setText('');
      const q = area(wrap, '问题（正面）', d.q, 2);
      const a = area(wrap, '答案（背面）', d.a, 2);
      const row = wrap.createEl('div');
      btn(row, '✅ 收下', 'mod-cta', () => setState(i, 'keep'));
      btn(row, '🗑 不要', 'mod-warning', () => setState(i, 'drop'));
      btn(row, '⏭ 跳过', '', () => setState(i, 'skip'));
      cards.push({ wrap, q, a, state });
    });
    const save = () => {
      for (let i = 0; i < cards.length; i++) {
        if (decisions[i] !== 'keep') continue;
        const q = cards[i].q.value, a = cards[i].a.value;
        if (!q.trim() || !a.trim() || q.includes('::')) { new Notice(`第 ${i + 1} 张：问题和答案不能空，问题里不能有 ::`); return; }
      }
      done(cards.map((c, i) => ({ act: decisions[i] || 'skip', q: c.q.value, a: c.a.value })));
    };
    const foot = el.createEl('div');
    foot.style.cssText = 'position:sticky;bottom:0;background:var(--background-primary);padding:8px 0;display:flex;gap:8px;flex-wrap:wrap';
    btn(foot, '💾 保存（Ctrl+Enter）', 'mod-cta', save);
    btn(foot, '✅ 全部原样收下', '', () => { cards.forEach((c, i) => { if (!decisions[i]) setState(i, 'keep'); }); new Notice('已标记为全部收下，再点「保存」'); });
    btn(foot, '⏹ 取消', '', () => done(null));
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); } });
  });
  if (!result) return;
  let keep = 0, drop = 0, skip = 0;
  for (let i = 0; i < shown.length; i++) {
    const d = result[i];
    if (!d || d.act === 'skip') { skip++; continue; }
    if (d.act === 'drop') { drop++; await replaceCardLine(app, draftFile, shown[i].raw, null); continue; }
    keep++;
    await app.vault.process(deckFile, (c) => c.replace(/\s*$/, '\n') + cardText(d.q, d.a) + '\n');
    await replaceCardLine(app, draftFile, shown[i].raw, null);
  }
  await tidyDrafts(app, P);
  const left = (await readDrafts(app, P)).length;
  new Notice(`🃏 本批收下 ${keep} 张，不要 ${drop} 张，跳过 ${skip} 张${left ? `，待审还剩 ${left} 张` : '，待审清空了'}。` + (keep ? '收下的卡片现在就能在「🃏 刷卡片」里复习' : ''), 10000);
}

// 刷卡片：先自己回忆，再看答案，自己评分；忘了的这一轮最后再考一次
async function reviewCards(tp, app, Notice, projectDir, name, today) {
  await ensureCardFiles(app, projectDir, name);
  const P = cardPaths(projectDir, name);
  const all = await readDeckCards(app, P);
  if (!all.length) { new Notice(`ℹ️ 还没有正式卡片。先「🃏 审卡片」收下几张（${(await readDrafts(app, P)).length} 张待审）`, 8000); return; }
  const queue = all.filter((c) => !c.due || c.due <= today).sort((a, b) => (a.due || '0000') < (b.due || '0000') ? -1 : 1);
  if (!queue.length) {
    const next = all.map((c) => c.due).filter(Boolean).sort()[0];
    new Notice(`🎉 今天没有到期的卡片${next ? `，下一张在 ${next}` : ''}`, 8000); return;
  }
  const total = queue.length; const stat = { again: 0, good: 0, easy: 0 }; const retry = new Set();
  let k = 0;
  while (queue.length) {
    const c = queue.shift(); k++;
    const again = retry.has(c);
    const r = await cardModal(tp, `🃏 刷卡片 ${Math.min(k, total)}/${total}${again ? '（再考一次）' : ''}`, (m, done) => {
      m.modalEl.style.width = 'min(680px, 92vw)';
      const el = m.contentEl;
      el.style.maxHeight = '76vh';
      el.style.overflow = 'auto';
      renderMd(tp, m, box(el, '问题'), c.q, c.file.path);
      const mine = area(el, '先自己回忆，可以写在这里（不写也行）', '', 2);
      const ansWrap = el.createEl('div');
      const row = el.createEl('div'); row.style.marginTop = '12px';
      const explainWrap = el.createEl('div'); explainWrap.style.marginTop = '10px';
      let shown = false;
      const rate = (g) => done({ grade: g });
      const show = () => {
        if (shown) return; shown = true;
        mine.blur();   // 显示答案后把焦点移出回忆框，1/2/3 直接生效
        const { answer, explain } = splitCardAnswer(c.a);
        renderMd(tp, m, box(ansWrap, '✅ 核心答案'), answer, c.file.path);
        row.empty();
        const hint = row.createEl('div', { text: '对照答案，你刚才想起来了吗？（懂了直接按键盘 1 / 2 / 3 切下一张；不懂往下看讲解）' });
        hint.style.cssText = 'color:var(--text-muted);font-size:var(--font-ui-small);margin-bottom:6px';
        btn(row, '1 😵 忘了 / 想错了', 'mod-warning', () => rate('again'));
        btn(row, '2 🙂 想起来了', 'mod-cta', () => rate('good'));
        btn(row, '3 😎 很轻松', '', () => rate('easy'));
        const more = row.createEl('div'); more.style.marginTop = '8px';
        btn(more, '✏️ 这张卡写得不好，改一下', '', () => done({ edit: true }));
        btn(more, '🗑 移出归档', '', () => done({ archive: true }));
        btn(more, '⏹ 结束', '', () => done(null));
        if (explain) {
          const exBox = box(explainWrap, '📖 详细讲解（不理解时往下看）');
          exBox.style.opacity = '0.92';
          renderMd(tp, m, exBox, explain, c.file.path);
        }
      };
      btn(row, '👀 显示答案（空格 / Ctrl+Enter）', 'mod-cta', show);
      btn(row, '⏹ 结束', '', () => done(null));
      m.scope.register([], ' ', (e) => { if (!shown && e.target.tagName !== 'TEXTAREA') { e.preventDefault(); show(); return false; } });
      m.scope.register([], '1', (e) => { if (shown && e.target.tagName !== 'TEXTAREA') { rate('again'); return false; } });
      m.scope.register([], '2', (e) => { if (shown && e.target.tagName !== 'TEXTAREA') { rate('good'); return false; } });
      m.scope.register([], '3', (e) => { if (shown && e.target.tagName !== 'TEXTAREA') { rate('easy'); return false; } });
      m.scope.register(['Ctrl'], 'Enter', (e) => { e.preventDefault(); show(); });
      el.addEventListener('keydown', (e) => {
        if (e.key === ' ' && !shown && e.target.tagName !== 'TEXTAREA') { e.preventDefault(); show(); return; }
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); show(); }
      });
      // Modal 默认会把焦点放到第一个 textarea；这里主动 blur，打开后按空格才能显示答案
      setTimeout(() => {
        try {
          const ae = document.activeElement;
          if (ae && ae.tagName === 'TEXTAREA') ae.blur();
          if (m.contentEl) { m.contentEl.tabIndex = -1; m.contentEl.focus(); }
        } catch (_) {}
      }, 80);
    });
    if (!r) break;
    if (r.archive) {
      await replaceCardLine(app, c.file, c.raw, null);
      const archPath = `${P.dir}/归档.md`;
      let af = app.vault.getAbstractFileByPath(archPath);
      if (!af) af = await app.vault.create(archPath, '# 归档卡片\n\n> 已移出日常复习队列的卡片，随时可复制回正式卡库。\n\n');
      await app.vault.process(af, (txt) => `${txt.trimEnd()}\n- ${today} ${c.raw.replace(SR_RE, '').trim()}\n`);
      new Notice('🗑 已移出复习队列并归档到 卡片/归档.md', 4000);
      continue;
    }
    if (r.edit) {
      const e = await cardModal(tp, '✏️ 改这张卡', (m, done) => {
        const q = area(m.contentEl, '问题（正面）', c.q, 2);
        const a = area(m.contentEl, '答案（背面）', c.a, 3);
        const row = m.contentEl.createEl('div'); row.style.marginTop = '12px';
        btn(row, '💾 保存', 'mod-cta', () => { if (q.value.trim() && a.value.trim() && !q.value.includes('::')) done({ q: q.value, a: a.value }); else new Notice('问题和答案都不能空，问题里不能有 ::'); });
        btn(row, '🗑 删掉这张卡', 'mod-warning', () => done({ del: true }));
        btn(row, '取消', '', () => done(null));
      });
      if (e && e.del) { await replaceCardLine(app, c.file, c.raw, null); continue; }
      if (e) {
        const keepSr = c.due ? ` <!--SR:!${c.due},${c.ivl},${c.ease}-->` : '';
        const raw = cardText(e.q, e.a) + keepSr;
        await replaceCardLine(app, c.file, c.raw, raw);
        Object.assign(c, parseCardLine(raw));
      }
      queue.unshift(c); k--; continue;   // 改完马上考这张
    }
    stat[r.grade]++;
    if (again) { if (r.grade === 'again') queue.push(c); else retry.delete(c); continue; }   // 再考只为巩固，不再改排期
    const s = schedule(c, r.grade, today);
    const raw = `${cardText(c.q, c.a)} <!--SR:!${s.due},${s.ivl},${s.ease}-->`;
    await replaceCardLine(app, c.file, c.raw, raw);
    Object.assign(c, s, { raw });
    if (r.grade === 'again') { retry.add(c); queue.push(c); }
  }
  const done = stat.again + stat.good + stat.easy;
  if (done) {
    const ctx = { projectDir };
    await appendLearningLog(app, projectDir, `${today} · 刷卡片 ${done} 次：忘了 ${stat.again}、想起来 ${stat.good}、很轻松 ${stat.easy}`).catch((e) => logIssue(app, ctx, '刷卡片写学习日志', e, '卡片排期已保存'));
  }
  const left = (await cardCounts(app, projectDir, name, today)).due;
  new Notice(`🃏 刷完 ${done} 次（忘了 ${stat.again}、想起来 ${stat.good}、很轻松 ${stat.easy}）${left ? `，还有 ${left} 张到期，下次接着刷` : '，今天的卡片刷完了 🎉'}`, 10000);
}

// ---------- 把握校准 ----------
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

// ---------- 测验结算：数字由脚本算，AI 只写薄弱点和卡片草稿（v3.6） ----------
// 以前得分、复习日期、状态都由 AI 在「结束时」写进 进度.md，AI 一出错（例如提前结束）数据就悄悄坏掉。
// 现在：每题的判定从批改反馈框的类型（success / warning / failure）读出，把握从「把握：x/5」读出，全部由脚本记账和结算（纯函数见 lib_core.js）。

// 旧版进度表（7 列，没有 D+14）：补一列表头和空单元格，旧数据原样保留
async function addD14Column(app, projectDir) {
  const f = app.vault.getAbstractFileByPath(projectDir ? `${projectDir}/进度.md` : '进度.md');
  if (!f) return 0;
  let n = 0;
  await app.vault.process(f, (c) => {
    const lines = c.split('\n');
    const hi = lines.findIndex((l) => /^\|\s*(课程|章节)\s*\|/.test(l));
    if (hi === -1 || /D\+14/.test(lines[hi])) return c;
    lines[hi] = lines[hi].replace(/\|\s*复习 D\+7\s*\|/, '| 复习 D+7 | 复习 D+14 |');
    if (hi + 1 < lines.length && /^\|[\s\-|]+\|$/.test(lines[hi + 1])) lines[hi + 1] = lines[hi + 1].replace(/\|$/, '---|');
    for (let i = hi + 2; i < lines.length; i++) {
      if (!/^\|\s*\[\[/.test(lines[i])) continue;
      const cs = lines[i].split('|');
      if (cs.length === 9) { cs.splice(7, 0, '  '); lines[i] = cs.join('|'); n++; }
    }
    return lines.join('\n');
  });
  return n;
}

// 测验结束时由脚本结算：写测验总结、进度表、章节笔记的测验记录、薄弱点、卡片草稿、学习日志
async function settleQuiz(app, ctx, file, aiBody) {
  const rel = (p) => (ctx.projectDir ? `${ctx.projectDir}/${p}` : p);
  const fm = (app.metadataCache.getFileCache(file) || {}).frontmatter || {};
  const content = await readLatest(app, file);
  const results = parseQuizResults(content);
  const sc = scoreOf(results);
  const end = parseEndSections(aiBody);
  // 硬限额：每道非 ✅ 的题最多记 1 条概念级薄弱点与 1 张卡片；全 ✅ 时新增为 0
  if (results.length) {
    const cap = results.filter((r) => r.judge !== '✅').length;
    end.weak = end.weak.slice(0, cap);
    end.cards = end.cards.slice(0, cap);
  }
  // 0-Token 反肤浅卡片门禁：拦截作业壳子/原始报错词，只留可迁移知识点卡片
  if (LINT && typeof LINT.lintCardDrafts === 'function' && end.cards.length) {
    const cr = LINT.lintCardDrafts(end.cards);
    end.cards = cr.kept;
  }
  const kind = fm.kind === '复习' ? '复习' : '读后';
  const quizLink = file.path.replace(/\.md$/, '');
  const chapter = String(fm.chapter || '').replace(/^"?\[\[|\]\]"?$/g, '').split('|')[0];
  const review = (Array.isArray(fm.review) ? fm.review : []).map((x) => { const [link, which, date] = String(x).split('|'); return { link, which, date }; });
  const today = ctx.today;
  // 1. 进度表（数字由脚本算，支持学习设置里的自定义「复习周期」）
  const reviewDays = parseReviewDays(S.reviewIntervals) || [3, 14, 30];
  const prog = app.vault.getAbstractFileByPath(rel('进度.md'));
  let changed = [];
  if (prog && sc.total) {
    await app.vault.process(prog, (c) => {
      const r = settleProgressText(c, { kind, chapter, review, today, score: sc.text, weak: end.weak, solid: end.solid, quiz: quizLink, reviewDays });
      changed = r.changed;
      let nextText = r.text;
      if (kind === '复习' && review.length) {
        for (const rev of review) {
          const sig = `| [[${String(rev.link || '').replace(/\.md$/, '')}]] | ${rev.which} |`;
          nextText = nextText.split('\n').map((l) => (l.includes(sig) ? l.replace(/\|\s*待补\s*\|\s*$/, '| 已补回 |') : l)).join('\n');
        }
      }
      return nextText;
    });
  }
  // 2. 章节笔记的「测验记录」
  if (kind === '读后' && chapter) {
    const note = app.vault.getAbstractFileByPath(chapter + '.md');
    if (note) await app.vault.process(note, (c) => c.split('\n').map((l) => (l.includes(quizLink) ? l.replace(/（进行中）|\(进行中\)|（[\d.]+\/\d+[^）]*）\s*$/, `（${sc.text}）`) : l)).join('\n'));
  } else {
    for (const r of review) {
      const note = app.vault.getAbstractFileByPath(r.link + '.md');
      if (note) await app.vault.process(note, (c) => (c.includes(quizLink) ? c : c.replace(/\s*$/, '') + `\n- ${today} 复习（${r.which}）：[[${quizLink}]] ${sc.text}\n`));
    }
  }
  // 3. 卡片草稿
  if (end.cards.length) {
    await ensureCardFiles(app, ctx.projectDir, ctx.name || '');
    const P = cardPaths(ctx.projectDir, ctx.name || '');
    const df = app.vault.getAbstractFileByPath(P.draft);
    if (df) await app.vault.process(df, (c) => c.replace(/\s*$/, '') + `\n\n### ${today} 来自 [[${quizLink}]]\n${end.cards.join('\n')}\n`);
  }
  // 4. 测验总结（写在测验文件里，表格由脚本生成）
  const hiWrong = results.filter((r) => r.judge === '❌' && r.conf >= 4).map((r) => `第 ${r.q} 题`);
  const summary = ['## 测验总结', '', '| 题号 | 判定 | 把握 |', '|---|---|---|', ...results.map((r) => `| 第 ${r.q} 题 | ${r.judge} | ${r.conf ? r.conf + '/5' : '—'} |`), '',
    `- **得分**：${sc.text}（✅=1、⚠️=0.5、❌=0）`,
    `- **高把握错误**：${hiWrong.length ? hiWrong.join('、') : '无'}`,
    `- **暴露的薄弱点**：${end.weak.length ? '\n' + end.weak.map((w) => `  - ${w}`).join('\n') : '无'}`,
    end.cards.length ? `- **新增待审卡片**：${end.cards.length} 张。按 Ctrl+Shift+S →「▶ 继续学习」审卡片，改成自己的话再收下` : '- **新增待审卡片**：无',
    kind === '读后' && changed.length ? `- **复习日期**：${reviewDays.map((d) => `${addDays(today, d)}(D+${d})`).join('、')}（已写进进度表）` : null,
  ].filter((x) => x !== null).join('\n');
  await appendToFile(app, file, `\n\n${summary}\n`);
  await flushEditors(app, file);
  await app.fileManager.processFrontMatter(file, (f) => {
    f.status = '已完成';
    f.score = sc.text;
    f.settled = today;
    f.project = ctx.name || (ctx.projectDir || '').split('/').pop();
    f.high_conf_wrong = hiWrong.length;
  });
  if (kind === '读后' && chapter) {
    const note = app.vault.getAbstractFileByPath(chapter + '.md');
    if (note) {
      await app.fileManager.processFrontMatter(note, (f) => {
        f.project = f.project || ctx.name || (ctx.projectDir || '').split('/').pop();
        f.mode = f.mode || (ctx.skill ? 'skill' : 'book');
        f.status = '已测验';
        f.quiz_score = sc.text;
        f.weak_count = end.weak.length;
        if (reviewDays.length) f.next_review = addDays(today, reviewDays[0]);
      }).catch(() => {});
    }
  }
  await app.vault.adapter.remove(bankPath(file.path)).catch(() => {});
  await app.vault.adapter.remove(rubricPath(file.path)).catch(() => {});
  await appendLearningLog(app, ctx.projectDir, `${today} · ${kind}测验完成：[[${quizLink}]] 得分 ${sc.text}${end.weak.length ? `，新薄弱点 ${end.weak.length} 个` : ''}${end.cards.length ? `，待审卡片 ${end.cards.length} 张` : ''}（脚本结算）`);
  await updateCalibration(app, ctx.projectDir).catch(() => {});
  await generateProjectCanvas(app, null, ctx, false).catch(() => {});
  await reindexProject(app, null, ctx, true).catch(() => {});
  return { ...sc, newCards: end.cards.length };
}

// ---------- 🩺 体检：发现「静默错误」并由脚本修好（v3.6） ----------
// AI 没按要求做、批改到一半关了 Obsidian……这类问题不会报错，所以也进不了待修清单。
// 每次按快捷键时只读扫描一遍（几十毫秒），有问题就在菜单最上面显示「🩺」；修复前先问你，修复由脚本完成，不让 AI 改。
const grading = () => (window.__studyGrading = window.__studyGrading || new Set());   // 正在批改的「文件#题号」，用来区分「还在批」和「中断了」
async function healthCheck(app, ctx) {
  const rel = (p) => (ctx.projectDir ? `${ctx.projectDir}/${p}` : p);
  const issues = [];
  const quizzes = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(rel('测验/')));
  const progress = await app.vault.adapter.read(rel('进度.md')).catch(() => '');
  const rows = parseProgressRows(progress);
  for (const f of quizzes) {
    const fm = (app.metadataCache.getFileCache(f) || {}).frontmatter || {};
    if (fm.type !== '测验' || fm.status !== '进行中') continue;
    const c = await app.vault.cachedRead(f);
    // ① 测验还没做完，进度表却已经结算过（旧版本 AI 提前结束留下的）
    const chapter = String(fm.chapter || '').replace(/^"?\[\[|\]\]"?$/g, '').split('|')[0];
    const row = chapter && rows.find((r) => r.link.replace(/\.md$/, '') === chapter);
    if (fm.kind === '读后' && row && /已测验|复习中|已掌握/.test(row.status)) {
      issues.push({ label: `「${chapter.split('/').pop()}」的测验还没做完，进度表却已经写成「${row.status}」并排了复习日期（旧版本提前结算留下的）`,
        fixLabel: '把进度表这一行改回「读前」，删掉测验里提前出现的「测验总结」；做完剩下的题后由脚本重新结算',
        fix: () => unsettleQuiz(app, ctx, f, chapter) });
    }
    // ② 批改中断：⏳ 一直没换成反馈，或者批改失败留下的提示
    for (const m of c.matchAll(/⏳ 第 (\d+) 题批改中|第 (\d+) 题这次没批改上/g)) {
      const qno = m[1] || m[2];
      if (grading().has(`${f.path}#${qno}`)) continue;
      issues.push({ label: `「${f.basename}」第 ${qno} 题没批改完（${m[1] ? '批改时 Obsidian 关了或中断了' : '上次调用 AI 失败'}）`,
        fixLabel: `重新批改第 ${qno} 题`, regrade: { file: f, qno } });
    }
  }
  // ③ 待审卡片里只剩日期标题、没有卡片
  const P = cardPaths(ctx.projectDir, ctx.name || '');
  const draft = await app.vault.adapter.read(P.draft).catch(() => '');
  const empties = draft.replace(/\r/g, '').split(/(?=^###\s)/m).filter((b) => /^###\s/.test(b) && !b.split('\n').slice(1).some((l) => l.trim()));
  if (empties.length) issues.push({ label: `待审卡片里有 ${empties.length} 个空的日期标题`, fixLabel: '删掉空标题', fix: async () => { await tidyDrafts(app, P); return '已删掉空标题'; } });
  // ④ 找不到 AI 程序
  if (AI.resolveProgram) {
    const miss = AI.resolveProgram(S);
    if (miss) issues.push({ label: miss, fixLabel: '打开 学习设置.md 改路径', fix: async () => { const s = app.vault.getAbstractFileByPath(SETTINGS_FILE); if (s) await app.workspace.getLeaf(true).openFile(s); return '已打开学习设置'; } });
  }
  // ⑤ 表格里有会把单元格拆开的 |（反引号代码或 [[链接|别名]] 里的，v3.6.4）
  const broken = [];
  for (const f of projectNotes(app, ctx.projectDir)) if (AI.fixTablePipes(await app.vault.cachedRead(f)).n) broken.push(f);
  if (broken.length) issues.push({ label: `${broken.length} 篇笔记的表格被 | 拆坏了（${broken.slice(0, 3).map((f) => f.basename).join('、')}${broken.length > 3 ? ' 等' : ''}）`,
    fixLabel: '把表格里代码和链接中的 | 换成不会切列的写法（显示不变，不再多出一列）',
    fix: async () => { const n = await fixTablesIn(app, broken); return `已修好 ${n} 处表格里的 |`; } });
  // ⑥ 助手消息里有重复的「# 助手消息」标题（v3.7 及以前写入位置不对留下的）
  const assistantPath = rel('助手消息.md');
  const assistant = await app.vault.adapter.read(assistantPath).catch(() => '');
  const dupHead = (assistant.match(/^# 助手消息\s*$/gm) || []).length;
  if (dupHead > 1) issues.push({ label: `助手消息.md 里有 ${dupHead} 个重复标题（旧版本留下的）`, fixLabel: '只保留第一个「# 助手消息」标题，删掉多余的',
    fix: async () => { const af = app.vault.getAbstractFileByPath(assistantPath); if (af) await app.vault.process(af, (c) => { let seen = false; return c.split('\n').filter((l) => { if (/^# 助手消息\s*$/.test(l)) { if (seen) return false; seen = true; } return true; }).join('\n'); }); return `已删掉多余的标题（原 ${dupHead} 个）`; } });
  // ⑦ 进度表还是旧版（7 列，没有 D+14）
  const progHead = progress.split('\n').find((l) => /^\|\s*(课程|章节)\s*\|/.test(l));
  if (progHead && !/D\+14/.test(progHead)) issues.push({ label: '进度表还是旧版（没有 D+14 复习列）', fixLabel: '补上 D+14 列（旧数据保留，D+14 留空）',
    fix: async () => { const n = await addD14Column(app, ctx.projectDir); return n ? `已给 ${n} 行补上 D+14 列` : '进度表已经是新版'; } });
  return issues;
}

// ---------- 表格里的 |（v3.6.4）：AI 写的表格里，代码或链接中的 | 会被当成列分隔符 ----------
// 规则写在 CLAUDE.md 里；AI 仍写错时由脚本兜底：AI 的输出在 lib_ai 里自动修，AI 直接改过的笔记在调用结束后修，旧笔记由「🩺 体检」修。
function projectNotes(app, projectDir) {
  const pre = projectDir ? `${projectDir}/` : '';
  return app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(pre) && !/^(资料|卡片)\//.test(f.path.slice(pre.length)));
}
async function fixTablesIn(app, files) {
  let n = 0;
  for (const f of files) {
    if (!AI.fixTablePipes(await app.vault.read(f)).n) continue;
    await app.vault.process(f, (c) => { const r = AI.fixTablePipes(c); n += r.n; return r.text; });
  }
  return n;
}
async function fixChangedTables(app, ctx, since) {
  try {
    const n = await fixTablesIn(app, projectNotes(app, ctx.projectDir).filter((f) => f.stat && f.stat.mtime >= since - 2000));
    if (n) await log(app, ctx, '修正表格', `AI 写的表格里有 ${n} 处 | 会拆坏单元格，已改成不会切列的写法`);
  } catch (e) { await logIssue(app, ctx, '修正表格里的 |', e, '下次按 Ctrl+Shift+S 时「🩺 体检」会再提示'); }
}

// 把提前结算的测验恢复成「进行中」：进度表这一行改回读前、清空日期和得分；章节笔记的测验记录改回（进行中）；删掉测验里夹在题目中间的「测验总结」
async function unsettleQuiz(app, ctx, file, chapter) {
  const rel = (p) => (ctx.projectDir ? `${ctx.projectDir}/${p}` : p);
  const prog = app.vault.getAbstractFileByPath(rel('进度.md'));
  if (prog) await app.vault.process(prog, (c) => c.split('\n').map((l) => {
    if (!/^\|\s*\[\[/.test(l) || ((l.match(/\[\[([^\]|]+)/) || [])[1] || '').replace(/\.md$/, '') !== chapter) return l;
    const cs = l.split('|'); cs[2] = ' 读前 '; for (let k = 3; k <= 7 && k < cs.length - 1; k++) cs[k] = '  '; return cs.join('|');
  }).join('\n'));
  const quizLink = file.path.replace(/\.md$/, '');
  const note = app.vault.getAbstractFileByPath(chapter + '.md');
  if (note) await app.vault.process(note, (c) => c.split('\n').map((l) => (l.includes(quizLink) ? l.replace(/（[\d.]+\/\d+[^）]*）\s*$/, '（进行中）') : l)).join('\n'));
  await app.vault.process(file, (c) => c.replace(/\n## 测验总结\n[\s\S]*?(?=\n---\n## 第\s*\d+\s*题)/g, '\n'));
  await app.fileManager.processFrontMatter(file, (f) => { delete f.score; delete f.settled; });
  await appendLearningLog(app, ctx.projectDir, `${ctx.today} · 🩺 体检：[[${quizLink}]] 还没做完却被提前结算，进度表已改回「读前」，做完后由脚本重新结算`);
  return '进度表已改回「读前」，测验里提前出现的总结已删掉。把剩下的题答完就会重新结算';
}

// 中断后重新批改第 qno 题
async function regradeQuestion(app, Notice, ctx, file, qno) {
  const c = await app.vault.read(file);
  const fm = (app.metadataCache.getFileCache(file) || {}).frontmatter || {};
  const ph = `> [!abstract] ⏳ 第 ${qno} 题批改中……（可以先做下一题）`;
  const failRe = new RegExp(`> \\[!warning\\] 第 ${qno} 题这次没批改上[^\\n]*\\n(?:>[^\\n]*\\n?)*`);
  if (!c.includes(ph)) {
    if (!failRe.test(c)) { new Notice(`第 ${qno} 题看起来已经批改好了`); return; }
    await app.vault.process(file, (x) => x.replace(failRe, ph + '\n'));
  }
  const heads = [...c.matchAll(/^## 第\s*(\d+)\s*题/gm)];
  const h = heads.find((x) => x[1] === String(qno));
  const sec = h ? c.slice(h.index, (heads.find((x) => Number(x[1]) > Number(qno)) || { index: undefined }).index) : '';
  const conf = [...sec.matchAll(/^把握：([1-5])\/5\s*$/gm)].pop();
  const hasNext = heads.some((x) => Number(x[1]) > Number(qno));
  const gctx = { ...ctx, qno: String(qno), confidence: conf ? conf[1] : '', answerKind: 'normal', kind: fm.kind || '', bank: await readBank(app, file.path), hasNext, filePath: file.path, stuckParts: [] };
  new Notice(`⏳ 正在重新批改第 ${qno} 题…`, 4000);
  return gradeQuestion(app, Notice, gctx, file, ph);
}

async function healthMenu(tp, app, Notice, ctx, issues) {
  if (!issues.length) { new Notice('🩺 体检没发现问题', 5000); return; }
  for (const it of issues) {
    const go = await tp.system.suggester([`✅ ${it.fixLabel}`, '⏭ 先不管'], [true, false], false, `🩺 ${it.label}`);
    if (go === null || go === undefined) return;
    if (!go) continue;
    try {
      if (it.regrade) {
        if (window.__studyBusy.has(ctx.projectDir)) { new Notice('⏳ 这个项目上一个请求还在处理，稍后再试'); return; }
        window.__studyBusy.add(ctx.projectDir);
        regradeQuestion(app, Notice, ctx, it.regrade.file, it.regrade.qno)
          .catch((e) => logIssue(app, ctx, '重新批改', e, '稍后再试'))
          .finally(() => window.__studyBusy.delete(ctx.projectDir));
        continue;
      }
      const msg = await it.fix();
      new Notice(`🩺 ${msg}`, 8000);
    } catch (e) { await logIssue(app, ctx, `体检修复：${it.label}`, e, '先不管它'); new Notice('⚠️ 这一项没修好，已记进待修清单', 8000); }
  }
}

// ---------- 记住上次的项目、切换项目（v3.6） ----------
async function saveLastProject(app, dir) {
  const f = app.vault.getAbstractFileByPath(SETTINGS_FILE);
  if (!f) return;
  await app.fileManager.processFrontMatter(f, (o) => { o['上次项目'] = dir; });
  S.lastProject = dir;
}
function listProjects(app) {
  return app.vault.getMarkdownFiles().filter((f) => f.name === PROJECT_MARK && f.parent && f.parent.path !== '/')
    .map((f) => f.parent.path).filter((p) => !p.split('/').some((x) => x.startsWith('.'))).sort();
}
async function switchProject(tp, app, Notice) {
  const ps = listProjects(app);
  if (!ps.length) { new Notice('还没有学习项目，先「🆕 新建学习项目」'); return; }
  const p = await tp.system.suggester(ps.map((x) => `${x === S.lastProject ? '● ' : ''}${x.split('/').pop()}（${x}）`), ps, false, '切换到哪个学习项目？');
  if (!p) return;
  await saveLastProject(app, p);
  const f = app.vault.getAbstractFileByPath(`${p}/进度.md`) || app.vault.getAbstractFileByPath(`${p}/${PROJECT_MARK}`);
  if (f) await app.workspace.getLeaf(false).openFile(f);
  new Notice(`🔀 已切换到「${p.split('/').pop()}」，按 Ctrl+Shift+S →「▶ 继续学习」`, 8000);
}

// ---------- 学习准备与前置检查 ----------
// 学习流程是一条有依赖的链：准备（资料 + 练习环境）→ 路线图 → 新一课 → 实操验收 → 总结和测验 → 复习。
// 后一步要用前一步的产出，前一步没做完就开始后一步，错误会被一路带下去（例如没记录终端是 sh，讲义和验收命令就会按 bash 写）。
// 所以在关键的入口先做前置检查：
//   🛑 必须（blocks）：不满足时后一步一定会出错 → 拦下，打开 准备.md 告诉你差什么
//   ⚠️ 建议（warns）：不满足时能继续，但效果会打折 → 让你选「先补上」还是「继续」，选继续会记进学习日志，方便以后追溯
const PREP_FIELDS = ['练习环境', '访问方式', '终端shell', '系统', '验收方式', '验收解释器', 'SSH主机', 'AI能否直接访问', '环境探测日期'];
const PROBE_BEGIN = '=====STUDY-ENV-BEGIN=====';
const PROBE_END = '=====STUDY-ENV-END=====';
const PROBE_START = '<!-- 环境探测结果 -->';
const PROBE_STOP = '<!-- 环境探测结果结束 -->';
function buildPrepMd({ name, kind }) {
  const skill = kind === 'skill';
  const fm = {
    练习环境: skill ? '' : '无', 访问方式: '', 终端shell: '', 系统: '', 验收方式: '', 验收解释器: 'bash',
    SSH主机: '', AI能否直接访问: '否', 环境探测日期: '',
  };
  const items = skill
    ? ['- [ ] 能用「访问方式」进入练习机器的终端 · 确认方法：在那个终端里执行 `whoami`，输出你的用户名']
    : ['- [ ] 抽查导入质量（随便打开两章，看公式、表格、图片是否正常）· 可选'];
  return `---
type: 准备
${Object.entries(fm).map(([k, v]) => yamlLine(k, v)).join('\n')}
---
# 学习准备：${name}

> [!important] 为什么要先做这一步
> 后面每一步都建立在这里的信息上：路线图按这个环境设计课程，讲义按这里记录的 shell 写命令，验收命令按这里的方式送到练习机器上运行。
> 这里没写或写错，后面会一路错下去（例如以为终端是 bash，其实是 sh，命令就会报语法错误）。
> 学习助手在「生成路线图」「开始新一课」之前会检查这个文件：🛑 必填的没填、到期的准备项没勾，就不让开始。

## 一、环境档案（填在最上面的属性里）
| 属性 | 填什么 | 例子 |
|---|---|---|
| 练习环境 | 在哪台机器上动手练习；纯读书、不需要动手就填「无」 | 阿里云 Ubuntu 26.04 服务器 / 本机 WSL Ubuntu / 无 |
| 访问方式 | 你怎么进入这台机器的终端 | 阿里云 Workbench（浏览器终端）/ PowerShell 里 ssh / 本机终端 |
| 终端shell | 那个终端默认的 shell。不确定就做「环境探测」，会自动填 | bash / sh（dash）/ zsh / powershell |
| 系统 | 环境探测自动填 | Ubuntu 26.04 LTS |
| 验收方式 | 技能模式的实操验收怎么跑：粘贴 / ssh / wsl / 无；留空 = 用 学习设置.md 里的 | 粘贴 |
| 验收解释器 | 验收脚本用哪个 shell 运行，一般是 bash；练习机器上没有 bash 时填 sh | bash |
| SSH主机 | 验收方式为 ssh 时填 | ops@47.x.x.x |
| AI能否直接访问 | AI 能不能自己登录这台机器。不能的话，它只能根据你贴回来的输出判断 | 否 |
| 环境探测日期 | 环境探测自动填；换了机器或登录方式后重新探测一次 | 2026-11-03 |

## 二、环境探测（练习环境不是「无」时必做，约 1 分钟）
1. Ctrl+Shift+S →「🧰 学习准备」→「🔍 复制环境探测命令」
2. 在你**平时练习用的那个终端**里粘贴、回车（命令只读，不改任何东西）
3. 把输出全部复制 → 回到 Obsidian，Ctrl+Shift+S →「🧰 学习准备」→「📥 粘贴环境探测结果」

结果会写在下面，并自动填好 终端shell、系统、环境探测日期。探测的是**真实情况**，比凭印象填更可靠。

${PROBE_START}
（还没有探测）
${PROBE_STOP}

## 资料与版本
> 资料（书、课程、视频、官方文档）是按某个软件版本写的，你练习用的环境可能是另一个版本，命令、界面、默认值就会对不上。
> 每份资料一行；「一致吗」写 ✅ / ⚠️ 不一致 / ？ 不确定。⚠️ 的行，AI 写讲义时会按**你的环境版本**讲，并标出和资料不一样的地方；开始新一${skill ? '课' : '章'}前也会提醒你。
> 导入书籍、生成路线图时 AI 会帮你补这张表，你确认后改。

| 资料 | 资料的版本（版次 / 出版年 / 录制时间） | 资料基于的软件版本 | 我环境里的版本 | 一致吗 |
|---|---|---|---|---|

## 三、准备清单
> 写法：\`- [ ] 要做什么 · 第 NN ${skill ? '课' : '章'}前 · 确认方法：……\`
> - 没写「第 NN ${skill ? '课' : '章'}前」的项，开始第一${skill ? '课' : '章'}前就要完成；写了的，开始那一${skill ? '课' : '章'}前要完成。写了「可选」的项不会拦你。
> - 做完、并按「确认方法」确认过，再勾上。${skill ? '生成路线图时，AI 会把课程需要的准备（要装的软件、要开的端口等）追加到这里。' : ''}

${items.join('\n')}

## 四、备注
（环境的限制、不能动的服务、换过机器等写在这里。AI 写讲义和验收脚本时会参考。）
`;
}

// 准备清单：- [ ] / - [x]；「第 NN 课前 / 章前」= 开始第 NN 课前要完成；没写 = 开始第一课前；「可选」不拦
function parsePrepItems(text) {
  return String(text || '').replace(/\r/g, '').split('\n').map((l) => l.match(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/)).filter(Boolean)
    .map((m) => {
      const due = m[2].match(/第\s*(\d+)\s*[课章节]前/);
      return { done: m[1] !== ' ', text: m[2].trim(), due: due ? Number(due[1]) : 0, optional: /可选/.test(m[2]) };
    });
}

async function readPrep(app, projectDir) {
  const p = projectDir ? `${projectDir}/${PREP_FILE}` : PREP_FILE;
  const text = await app.vault.adapter.read(p).catch(() => null);
  if (text === null) return { exists: false, path: p, fm: {}, items: [] };
  return { exists: true, path: p, text, fm: parseFrontmatter(text), items: parsePrepItems(text) };
}

// 给 AI 的一行环境说明（每个指令的开头都带上，AI 不用猜）
function envLine(prep) {
  if (!prep.exists) return '练习环境：本项目还没有 准备.md，不清楚练习环境。涉及命令时不要假设 shell 和机器，提醒我先完成「🧰 学习准备」。';
  const f = prep.fm;
  if (isNone(f.练习环境)) return '练习环境：无（纯阅读，不需要动手操作）。以 准备.md 为准。';
  const v = (k) => (isEmpty(f[k]) ? '（未填）' : f[k]);
  return `练习环境（以 准备.md「环境档案」为准）：${v('练习环境')}；访问方式：${v('访问方式')}；终端 shell：${v('终端shell')}；系统：${v('系统')}；验收方式：${v('验收方式') === '（未填）' ? '用学习设置里的默认值' : f.验收方式}；验收解释器：${f.验收解释器 || 'bash'}；AI 能否直接访问：${v('AI能否直接访问')}。`;
}

async function checkResultOf(app, projectDir, no) {
  const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
  const nn = String(no).padStart(2, '0');
  if (!(await app.vault.adapter.exists(rel(`实操/${nn}-check.sh`)))) return { hasScript: false };
  const r = await app.vault.adapter.read(rel(`实操/${nn}-验收结果.md`)).catch(() => null);
  if (r === null) return { hasScript: true, ran: false };
  const m = r.match(/通过[：:]?\s*(\d+)\s*\/\s*(\d+)/);
  return { hasScript: true, ran: true, pass: m ? Number(m[1]) : null, total: m ? Number(m[2]) : null };
}

// stage：'roadmap'（生成路线图前）、'next'（开始新一课前）、'check'（实操验收前）、'review'（总结→测验前）、'status'（只看）
async function readiness(app, ctx, stage, opts = {}) {
  const { projectDir, skill } = ctx;
  const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
  const U = skill ? '课' : '章';
  const prep = ctx.prep || await readPrep(app, projectDir);
  const blocks = [], warns = [];
  const progress = await app.vault.adapter.read(rel('进度.md')).catch(() => '');
  const rows = parseProgressRows(progress);
  const unitNo = opts.unitNo !== undefined ? opts.unitNo : targetUnitNo(projectDir, ctx.filePath, rows);

  // 第 1 层：准备（资料 + 练习环境）。路线图、讲义、验收都依赖它（检查总结只看笔记，不需要）
  if (stage === 'review') { /* 跳过 */ } else if (!prep.exists) {
    blocks.push(`还没有 [[${rel('准备')}]]：先选「🧰 学习准备 → 📋 打开准备清单」，会自动创建，然后填好环境档案`);
  } else {
    const f = prep.fm;
    if (isEmpty(f.练习环境)) blocks.push(`环境档案的「练习环境」还没填（在哪台机器上练；纯读书填「无」）`);
    else if (!isNone(f.练习环境)) {
      if (isEmpty(f.访问方式)) blocks.push('环境档案的「访问方式」还没填（你怎么进入那台机器的终端，例如 Workbench 浏览器终端 / ssh）');
      if (isEmpty(f.终端shell)) blocks.push('环境档案的「终端shell」还没填：做一次「🧰 学习准备 → 🔍 复制环境探测命令」，会自动填');
      else if (isEmpty(f.环境探测日期) && !notShellEnv(f.终端shell)) blocks.push('还没做环境探测：「终端shell」是凭印象填的，没有核实过。做一次「🧰 学习准备 → 🔍 复制环境探测命令」');
    }
    if (stage === 'next' || stage === 'status') {
      const due = prep.items.filter((i) => !i.done && !i.optional && (unitNo === null ? i.due === 0 : i.due <= unitNo));
      for (const i of due) blocks.push(`准备清单没勾：${i.text.replace(/\s*·\s*确认方法[：:].*$/, '')}${i.due ? '' : '（开始第一' + U + '前要完成）'}`);
    }
  }

  // 第 2 层：学习内容的来源。技能模式靠路线图，读书模式靠导入的书
  if (stage === 'next') {
    if (skill && !(await app.vault.adapter.exists(rel('路线图.md')))) blocks.push('还没有 路线图.md：先选「🧭 生成路线图」');
    if (!skill && !rows.length) blocks.push('进度表里还没有章节：先把书放进 资料/原书，选「📥 导入书籍」');
    if (rows.length && unitNo === null) warns.push(`进度表里没有「未开始」的${U}了。要加新内容可以用「💬 给 AI 留言」`);
  }

  // 资料版本和环境版本对不上（建议先确认讲义按哪个版本讲）
  if ((stage === 'next' || stage === 'status') && prep.exists) for (const v of versionMismatches(prep.text)) warns.push(`资料版本和环境不一致：${v}。确认讲义要按你的环境版本讲（准备.md「资料与版本」）`);
  // 隔了很久没学：先接上次的进度，确认环境还在
  if ((stage === 'next' || stage === 'status') && opts.today && opts.gapDays >= S.resumeDays) warns.push(`已经 ${opts.gapDays} 天没学了：先选「🧭 接上次的进度」，看看停在哪、环境还在不在、到期复习有多少`);

  // 第 3 层：前面的课 / 章是否学完（建议，不强制）
  if (stage === 'next' && unitNo !== null) {
    for (const r of rows.filter((x) => x.no !== null && x.no < unitNo && x.status === '读前')) {
      warns.push(`第 ${String(r.no).padStart(2, '0')} ${U}还停在「读前」：总结和测验还没做（[[${r.link}]]）`);
      if (skill) {
        const c = await checkResultOf(app, projectDir, r.no);
        if (c.hasScript && !c.ran) warns.push(`第 ${String(r.no).padStart(2, '0')} 课的实操还没验收`);
        else if (c.hasScript && c.pass !== null && c.pass < c.total) warns.push(`第 ${String(r.no).padStart(2, '0')} 课的验收没全部通过（${c.pass} / ${c.total}）`);
      }
    }
    const today = opts.today || '';
    if (today) {
      const late = dueReviews(progress, today).map((d) => d.link.split('/').pop());
      if (late.length) warns.push(`有 ${late.length} 项到期的复习没做（${late.slice(0, 3).join('、')}${late.length > 3 ? '…' : ''}）：先复习再学新的，记得更牢${late.length > S.reviewCap ? `。堆得多也不用一次做完：每次「🔁 今日复习」最多 ${S.reviewCap} 项，最早到期的先做` : ''}`);
    }
  }

  // 实操验收：要知道去哪台机器、用什么方式跑
  if (stage === 'check' && prep.exists && isNone(prep.fm.练习环境)) blocks.push('准备.md 写的练习环境是「无」，这个项目没有实操验收');
  if (stage === 'review' && skill && opts.unitNo) {
    const c = await checkResultOf(app, projectDir, opts.unitNo);
    if (c.hasScript && !c.ran) warns.push('这一课的实操还没验收：AI 只能按「我的实操记录」判断，实操检查会不准');
    else if (c.hasScript && c.pass !== null && c.pass < c.total) warns.push(`这一课的验收没全部通过（${c.pass} / ${c.total}）：建议先修好再测验`);
  }
  return { blocks, warns, unitNo, prep, rows, U };
}

// ---------- 中断后的恢复入口 ----------
// 最近一次学习的日期：学习日志里最大的日期，和 测验/ 文件名里的日期（YYYYMMDD）取较晚的
function lastStudyDate(progress, quizNames, today) {
  const dates = [];
  const logPart = String(progress || '').split(/\n## 学习日志/)[1] || '';
  for (const m of logPart.matchAll(/(\d{4}-\d{2}-\d{2})/g)) dates.push(m[1]);
  for (const n of quizNames || []) { const m = n.match(/(\d{4})(\d{2})(\d{2})-\d{4}/); if (m) dates.push(`${m[1]}-${m[2]}-${m[3]}`); }
  const ok = dates.filter((d) => d <= today).sort();
  return ok.length ? ok[ok.length - 1] : null;
}

// ---------- 资料版本 ----------
// 准备.md「资料与版本」表：| 资料 | 资料的版本 | 资料基于的软件版本 | 我环境里的版本 | 一致吗 |。一致吗 写 ⚠️ 或「不一致」时提醒
function versionMismatches(prepText) {
  const sec = (String(prepText || '').replace(/\r/g, '').match(/## 资料与版本\n([\s\S]*?)(?=\n## |$)/) || [])[1] || '';
  return sec.split('\n').filter((l) => /^\|/.test(l) && !/^\|\s*-/.test(l) && !/^\|\s*资料\s*\|/.test(l))
    .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()))
    .filter((c) => c.length >= 5 && /⚠️|不一致|❌/.test(c[4]))
    .map((c) => `${c[0]}：资料按 ${c[2] || '?'}，你的环境是 ${c[3] || '?'}`);
}

function readinessReport(r, title) {
  const lines = [`**${title}**`];
  if (r.blocks.length) lines.push('', '🛑 必须先完成（不完成的话后面会出错）：', ...r.blocks.map((b) => `- ${b}`));
  if (r.warns.length) lines.push('', '⚠️ 建议先完成：', ...r.warns.map((w) => `- ${w}`));
  if (!r.blocks.length && !r.warns.length) lines.push('', '✅ 前置条件都满足了');
  return lines.join('\n');
}

// 拦截或提醒。返回 true = 可以继续
async function gate(tp, app, Notice, ctx, stage, opts = {}) {
  const r = await readiness(app, ctx, stage, { ...opts, today: ctx.today });
  const what = { roadmap: '生成路线图', next: `开始第 ${r.unitNo === null ? '?' : String(r.unitNo).padStart(2, '0')} ${r.U}`, check: '实操验收', review: '检查总结、开始测验' }[stage];
  if (r.blocks.length) {
    await log(app, ctx, `前置检查没通过：${what}`, readinessReport(r, `${what}之前的检查`));
    new Notice(`🛑 还不能${what}：\n` + r.blocks.map((b) => '· ' + b.replace(/\[\[([^\]]+)\]\]/g, '$1')).join('\n') + '\n\n详情在「助手消息」，准备.md 已打开', 20000);
    await openPrep(app, ctx.projectDir, ctx.skill, ctx.name);
    return false;
  }
  if (r.warns.length && !opts.silentWarn) {
    new Notice(`⚠️ ${what}之前，建议先处理：\n` + r.warns.map((w) => '· ' + w.replace(/\[\[([^\]]+)\]\]/g, '$1')).join('\n'), 20000);
    const go = await tp.system.suggester(['↩️ 先回去补上（推荐）', `➡️ 我知道，仍然${what}（会记进学习日志）`], ['back', 'go'], false, `${what}：有 ${r.warns.length} 项建议没完成`);
    if (go !== 'go') return false;
    await appendLearningLog(app, ctx.projectDir, `${ctx.today} · ⚠️ 跳过建议的前置条件，${what}：${r.warns.map((w) => w.replace(/\[\[([^\]]+)\]\]/g, '$1')).join('；')}`);
  }
  ctx.unitNo = r.unitNo;
  return true;
}

async function appendLearningLog(app, projectDir, line) {
  const f = app.vault.getAbstractFileByPath(projectDir ? `${projectDir}/进度.md` : '进度.md');
  if (!f) return;
  await app.vault.process(f, (c) => c.replace(/\s*$/, '') + `\n- ${line}\n`);
}

async function openPrep(app, projectDir, skill, name) {
  const p = projectDir ? `${projectDir}/${PREP_FILE}` : PREP_FILE;
  let f = app.vault.getAbstractFileByPath(p);
  if (!f) f = await app.vault.create(p, buildPrepMd({ name: name || (projectDir || '').split('/').pop(), kind: skill ? 'skill' : 'book' }));
  await app.workspace.getLeaf(true).openFile(f);
  return f;
}

// 环境探测：一条只读命令，只用 POSIX sh 语法（sh、dash、bash、zsh 都能直接粘贴运行）
function probeCommand() {
  return [
    `(echo '${PROBE_BEGIN}'`,
    'echo "主机=$(hostname 2>/dev/null)"',
    'echo "用户=$(id -un 2>/dev/null)"',
    'echo "系统=$( (. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME") || uname -sr)"',
    'echo "内核=$(uname -sr)"',
    'echo "当前shell=$(ps -p $$ -o comm= 2>/dev/null)"',
    'echo "登录shell=${SHELL:-}"',
    'echo "sh指向=$(readlink -f /bin/sh 2>/dev/null)"',
    'echo "bash=$(command -v bash 2>/dev/null)"',
    'echo "sudo=$(command -v sudo 2>/dev/null)"',
    'echo "家目录=$HOME"',
    `echo "内存=$(free -h 2>/dev/null | awk '/^Mem/{print $2" 总 / "$7" 可用"}')"`,
    `echo "磁盘=$(df -h / 2>/dev/null | awk 'NR==2{print $2" 总 / "$4" 剩余"}')"`,
    `echo '${PROBE_END}')`,
  ].join('; ');
}
const PROBE_EXPLAIN = {
  主机: 'hostname：这台机器的名字。用来确认你粘贴到的是练习机器，而不是自己的电脑',
  用户: 'id -un：当前登录的用户名',
  系统: '/etc/os-release：发行版和版本号',
  内核: 'uname -sr：内核名和版本',
  当前shell: 'ps -p $$：这个终端里正在运行的 shell（$$ 是当前 shell 的进程号）。讲义和命令按它来写',
  登录shell: '$SHELL：账号登录时默认用的 shell。和「当前shell」不一样时，说明这个终端（例如 Workbench）启动的是别的 shell',
  sh指向: 'readlink -f /bin/sh：sh 实际是哪个程序。Ubuntu 上是 dash，它不支持 bash 专有语法',
  bash: 'command -v bash：有没有 bash。验收脚本默认用 bash 运行',
  sudo: 'command -v sudo：有没有 sudo',
  家目录: '$HOME：你的家目录，练习文件通常放在这下面',
  内存: 'free -h：总内存和可用内存，决定能同时跑几个服务',
  磁盘: 'df -h /：根分区的大小和剩余空间',
};

function parseProbe(out) {
  const t = String(out || '').replace(/\r/g, '');
  const a = t.lastIndexOf(PROBE_BEGIN);
  if (a < 0) return null;
  const b = t.indexOf(PROBE_END, a);
  const kv = {};
  for (const line of t.slice(a + PROBE_BEGIN.length, b < 0 ? undefined : b).split('\n')) {
    const m = line.match(/^\s*([^=\s]+)=(.*)$/);
    if (m) kv[m[1]] = m[2].trim();
  }
  return Object.keys(kv).length ? kv : null;
}

function shellLabel(kv) {
  const cur = String(kv.当前shell || '').replace(/^-/, '').split('/').pop();
  const shTarget = String(kv.sh指向 || '').split('/').pop();
  const name = cur || String(kv.登录shell || '').split('/').pop();
  if (!name) return '';
  if (name === 'dash') return 'sh（dash）';
  if (name === 'sh' && shTarget && shTarget !== 'sh') return `sh（${shTarget}）`;
  return name;
}

async function pasteProbe(app, Notice, ctx) {
  return applyProbe(app, Notice, ctx, await clipText());
}
// 做一次环境探测：配好了 SSH 就直接在服务器上跑；否则复制命令，你在终端里运行、把输出复制一下，脚本自动写回
async function autoProbe(app, Notice, ctx) {
  const f = (ctx.prep && ctx.prep.fm) || {};
  const host = String(f.SSH主机 || S.sshHost || '').trim();
  if (host && S.checkMode === 'ssh') {
    new Notice(`🔍 正在通过 SSH 在 ${host} 上做环境探测…`, 4000);
    const r = await sshRun(host, '', probeCommand());
    if (parseProbe(r.stdout)) { await applyProbe(app, Notice, ctx, r.stdout); return true; }
    await logIssue(app, ctx, '环境探测（SSH）', r.stderr || r.error || '没有拿到结果', '改为复制命令到终端运行');
  }
  await navigator.clipboard.writeText(probeCommand());
  watchClipboard((t) => hasLine(t, PROBE_END) && !!parseProbe(t), (t) => applyProbe(app, Notice, ctx, t));
  new Notice('🔍 环境探测命令已复制（只读）。\n在你平时练习的终端里粘贴、回车，然后把输出全部选中复制一下就行，结果会自动写回 准备.md。', 20000);
  return false;
}
async function applyProbe(app, Notice, ctx, clip) {
  const kv = parseProbe(clip);
  if (!kv) { new Notice(`剪贴板里没找到探测结果。在终端里把输出复制下来（要包含 ${PROBE_BEGIN} 这一行和后面的内容），再选一次`, 12000); return; }
  const f = await openPrep(app, ctx.projectDir, ctx.skill, ctx.name);
  const shell = shellLabel(kv);
  const noBash = !kv.bash;
  const table = ['| 项目 | 结果 | 这一项是什么 |', '|---|---|---|',
    ...Object.entries(kv).map(([k, v]) => `| ${k} | ${String(v || '（空）').replace(/\|/g, '\\|')} | ${PROBE_EXPLAIN[k] || ''} |`)].join('\n');
  const hints = [];
  if (/dash|^sh/.test(shell)) hints.push('> [!warning] 这个终端默认是 sh（dash），不是 bash\n> `<(...)`、`[[ ]]`、数组、`{1..5}` 这类 bash 专有写法在这里会报语法错误。讲义里用到它们时，先输入 `bash` 回车进入 bash 再运行。学习助手复制的验收命令已经兼容 sh。');
  if (noBash) hints.push('> [!warning] 这台机器上没有 bash\n> 已把「验收解释器」改成 sh，验收脚本要只用 POSIX sh 语法写。');
  const base = (x) => String(x || '').replace(/^-/, '').split('/').pop();
  if (kv.当前shell && kv.登录shell && base(kv.当前shell) !== base(kv.登录shell)) hints.push(`> [!note] 当前 shell（${kv.当前shell}）和账号的登录 shell（${kv.登录shell}）不一样\n> 通常是因为这个终端工具自己启动了另一个 shell。以「当前shell」为准，换一种方式登录（例如 ssh）后再探测一次。`);
  const block = [PROBE_START, `探测时间：${ctx.today}（在「${(kv.主机 || '?')}」上，用户 ${kv.用户 || '?'}）`, '', table, '', ...hints, PROBE_STOP].join('\n');
  await app.vault.process(f, (c) => {
    const i = c.indexOf(PROBE_START), j = c.indexOf(PROBE_STOP);
    return i !== -1 && j !== -1 ? c.slice(0, i) + block + c.slice(j + PROBE_STOP.length) : c.trimEnd() + '\n\n' + block + '\n';
  });
  await app.fileManager.processFrontMatter(f, (o) => {
    if (shell) o['终端shell'] = shell;
    if (kv.系统) o['系统'] = kv.系统;
    o['环境探测日期'] = ctx.today;
    if (noBash) o['验收解释器'] = 'sh';
  });
  new Notice(`🔍 环境探测结果已写入 准备.md：终端 shell = ${shell || '未知'}，系统 = ${kv.系统 || '未知'}` + (noBash ? '\n⚠️ 没有 bash，验收解释器已改成 sh' : ''), 12000);
}

async function prepMenu(tp, app, Notice, ctx) {
  const r = await readiness(app, ctx, 'next', { today: ctx.today });
  const env = ctx.prep && ctx.prep.exists && !isNone(ctx.prep.fm.练习环境);
  const items = [['📋 打开准备清单（准备.md）', 'open'], ['✅ 检查准备情况（下一步还差什么）', 'status']];
  if (!ctx.prep || !ctx.prep.exists || env) items.push(['🔍 环境探测（有 SSH 自动跑；否则复制命令，输出复制一下就自动写回）', 'probe'], ['📥 手动粘贴环境探测结果（自动写回没成功时用）', 'probePaste']);
  const sub = await tp.system.suggester(items.map((i) => i[0]), items.map((i) => i[1]), false, `学习准备${r.blocks.length ? `：还差 ${r.blocks.length} 项必须完成` : '：必须项都完成了'}`);
  if (!sub) return;
  if (sub === 'open') { await openPrep(app, ctx.projectDir, ctx.skill, ctx.name); return; }
  if (sub === 'status') {
    const title = `开始第 ${r.unitNo === null ? '?' : String(r.unitNo).padStart(2, '0')} ${r.U}之前的检查`;
    await log(app, ctx, '检查准备情况', readinessReport(r, title));
    new Notice(r.blocks.length || r.warns.length ? `🧰 ${title}：🛑 ${r.blocks.length} 项、⚠️ ${r.warns.length} 项，详情在「助手消息」` : '✅ 前置条件都满足了，可以开始下一步', 10000);
    await app.workspace.getLeaf(true).openFile(app.vault.getAbstractFileByPath(ctx.projectDir ? `${ctx.projectDir}/助手消息.md` : '助手消息.md'));
    return;
  }
  if (sub === 'probe') { await autoProbe(app, Notice, ctx); return; }
  if (sub === 'probePaste') await pasteProbe(app, Notice, ctx);
}

// ---------- 项目文件模板 ----------
// 项目任务书：PBL 的“目标锚点”。脚本先建骨架，生成路线图时由 AI 补全（不覆盖已有内容）。
function buildProjectBrief({ name, goal, today }) {
  return `# 项目任务书：${name}

> 版本：v0.1（${today} 由学习助手生成，**待补全**）
> 这是项目的目标锚点：AI 生成讲义、验收脚本、测验题前先读它；你可以直接改。

## 一、项目是什么
- 项目名：${name}
- 一句话目标：${goal || '（待补全：给谁、解决什么、做成什么样）'}
- 为什么做 / 给谁看：（待补全）

## 二、最终交付物
| 交付物 | 放在哪 | 怎样算合格 |
|---|---|---|
| （待补全） | <code>项目/</code> | |

## 三、项目级验收标准
1. （待补全：可检查、可演示）

## 四、里程碑
| 里程碑 | 目标 | 产出物 | 支撑课 | 验收 |
|---|---|---|---|---|
| M1 | （待补全） | | | |

## 五、约束与风险
（沿用 准备.md 里的端口、内存、地域、访问方式；破坏性操作只在练习对象上做）
`;
}
async function ensureProjectBrief(app, projectDir, name, goal, today) {
  if (!projectDir) return null;
  const p = `${projectDir}/${BRIEF_FILE}`;
  const f = app.vault.getAbstractFileByPath(p);
  if (f) return f;
  const dir = `${projectDir}/项目`;
  for (const d of [dir, `${dir}/里程碑`, `${dir}/证据`, `${dir}/scripts`]) {
    if (!app.vault.getAbstractFileByPath(d)) await app.vault.createFolder(d);
  }
  return app.vault.create(p, buildProjectBrief({ name, goal, today }));
}

function buildClaudeMd({ name, kind, intro, projectDir, today, projectGoal, bookProfile, sourceLang, readingLang }) {
  const skill = kind === 'skill';
  const about = `## 关于我和这个项目
- 学习方式：${skill ? '技能模式（项目驱动：以 项目/任务书.md 为目标，路线图按里程碑组织，每课产出项目增量）' : '读书模式（以 资料/ 里的书或网页为准）'}
- 开始日期：${today}
${projectGoal ? `- 项目目标（要做出什么）：${projectGoal}\n` : ''}- 我的介绍（目标、为什么学、已有基础、每天时间）：
${intro.split('\n').map((l) => '  > ' + l).join('\n')}
`;
  return buildClaudeMdFromAbout({ name, skill, about, projectDir, bookProfile, sourceLang, readingLang });
}

function buildClaudeMdFromAbout({ name, skill, about, projectDir, bookProfile = 'humanities', sourceLang = '', readingLang = 'zh' }) {
  const P = projectDir;
  const fmLines = [
    '---',
    'type: 学习项目',
    'schema_version: 2',
    `mode: ${skill ? 'skill' : 'book'}`,
    ...(skill ? [] : [
      `book_profile: ${/^(theory|engineering|humanities)$/.test(bookProfile) ? bookProfile : 'humanities'}`,
      `source_language: ${JSON.stringify(sourceLang || '')}`,
      `reading_language: ${readingLang || 'zh'}`,
    ]),
    '---',
    '',
  ].join('\n');
  const skillPrinciples = `- 每课优先产出项目增量：动手任务和验收要落到 \`项目/\`（scripts、里程碑、证据），不要只写笔记；讲义开头写清这一课服务的里程碑。
- 讲课顺序与三分分层：每个新概念先给「生活类比 / 直觉图景」，再讲「为什么存在 + 核心机制因果链」（凡是要考的机制必须在正文讲透，不能只留结论），每个主要小节末放一个折叠的 \`> [!question]- ⏸ 停一下自测\`；**禁止在讲义开头提前把末尾的全套实操步骤抄一遍**；版本差异、次要命令速查和历史排错记录一律收进文末默认折叠的「排障与扩展附录」。`;
  const bookPrinciples = `- 伴读原则：以原书为准，不替我读书；读前只提问题引导猜测，读后对照我的猜测与总结找理解断层；引用原文用 [[完整路径#标题]]；有「双语对照」文件时优先对照它出题与讲解。`;
  const teachingSpec = skill
    ? `## 教学规范
> 讲课、出题、批改必须遵守（完整版见库根目录的 教学规范.md）：
- 讲解与分层：直觉类比先行，必考机制在正文讲透因果链，不首尾重复全套实操代码；每个核心小节末配 1 个折叠「⏸ 停一下自测」；版本差异、速查表、排错记录一律收进文末折叠附录。
- 顺序与渐撤：先定目标与前置知识；高危操作给完整规程+预测，安全沙箱练习渐撤挖空促成主动提取；缺前置知识时先补，不直接判没掌握。
- 出题：严格对应正文已讲透的核心内容；一题一考点（最多 1～2 小问），每题预设 2～3 条【得分点】；按「机制理解→应用/命令→排障/迁移」递进。
- 批改：严格对照【得分点】判档（全中必判 ✅，拓展放「💡 补充」不扣分）；反馈限 150～250 字，直指推理断环；每道非 ✅ 题最多记 1 条概念级薄弱点并与已有待巩固项语义去重。
- 双轨参考与准确：重要技术知识以环境实测与轨 A 事实裁决源为准，轨 B 教学源只借讲法与防坑骨架且不突破项目约束；留言处理的报错与误操作记录归档进折叠附录，不打断正文主线；发现旧解释有误主动纠正。
- 效果：以理解、独立提取和迁移为目标；保留我的主动思考权，鼓励我用自己的话复述与验证。`
    : `## 教学规范
> 读书模式下的伴读、出题与批改规范：
- 分流阅读：按 \`阅读蓝图.md\` 区分「精读 / 略读 / 跳过」，核心章深挖论证与迁移，略读章只做 3 句收获核对，不制造无谓负担。
- 读前与读中：只看目录与开头导读出读前问题，不剧透正文结论；长章拆成 2～3 个阅读块给出微问题，帮助边读边思考。
- 出题：严格对照原文核心论点、推导链或边界条件；一题一考点（最多 1～2 小问），每题预设 2～3 条【得分点】；按「机制/论点理解→反例/迁移」递进。
- 批改：严格对照【得分点】判档（全中必判 ✅，拓展放「💡 补充」不扣分）；反馈限 150～250 字，直指理解断环；每道非 ✅ 题最多记 1 条概念级薄弱点并与已有待巩固项语义去重。
- 效果：保留我的主动思考权，用我的「我的猜测」「阅读过程记录」「我的总结」作主要对话材料。`;
  return `${fmLines}# 学习项目：${name}

> 本文件是这个学习项目的说明书（学习工作流 ${VERSION}）。AI 助手（Claude Code / Codex / DeepSeek / DeepSeek Harness / Antigravity 等）每次在本文件夹运行时都会先读它。

${about.trim()}

## 核心原则
- 动脑的部分（回忆、解释、做题、${skill ? '动手操作、' : ''}写总结、写卡片）由我完成；你负责${skill ? '编写讲义、实操任务和验收脚本、' : ''}出题、找漏洞、给反馈。
${skill ? skillPrinciples : bookPrinciples}
- 出题纪律（教学与测评对齐 + 预设得分点）：只考${skill ? '正文已讲透的核心机制与高频用法' : '原文核心论点、结构与关键例证'}，查手册级细节不闭卷考；每题聚焦 1 个主考点（最多 1～2 小问），并预设 2～3 条【得分点】作为唯一判分标尺；全部得分点意思答对即判 ✅，拓展内容放「💡 补充」绝不扣分。
- 除非我明确要求，不直接给答案，不替我写总结${skill ? '、实操记录' : ''}或卡片。
- 我卡住时，先让我写出思路，再给由浅入深的提示。
- 读前问题下面我会先写「我的猜测」（猜错也没关系），检查总结时帮我对照猜测和读后的理解。
- 测验时我会给每个回答标「把握 1～5」。把握 ≥4 却答错（❌）的是最危险的薄弱点，记入薄弱点时标「高把握错误」，复习时优先考；每道非 ✅ 题最多提炼 1 条概念级薄弱点并与已有待巩固项去重。
${skill ? `- 实操渐撤与安全边界：高危系统变更（如可能锁死登录或破坏服务的配置）给完整验证步骤 + 执行前预测问题；只读查询与 \`~/practice/\` 沙箱练习隐去关键参数让我自己拼命令；**每个实操任务末尾附带默认折叠的 \`> [!example]- 🔑 标准答案与逐行解析\`**，防长时间卡死，同时验收脚本失败项会自动提取进薄弱点与待审卡片。
- 首轮高质量红线与大脚本渐进拼装：严禁因后续有多轮复习而简略编写第 1 轮讲义；超过 20 行的核心脚本或配置按「V1 极简骨架 → V2 防御/调优 → V3 完整版」逐步拆解；卡片背面统一采用 \`简短核心答案 ||| 详细讲解\` 双段格式。
- 螺旋式多轮靶向补强：对已学章节开启第 N 轮靶向学习时，只针对该课历史暴露的薄弱点、实操失败项、划线提问与难记卡片，在 \`## 讲义\` 正上方插入独立的 \`## 🔁 第 N 轮靶向补强\` 专节，绝不覆盖第 1 轮原始讲义与我手写的内容。
- 如果 \`资料/\` 里有参考书：规划路线图和编写讲义时以参考书为主要依据，每课注明参考章节，用 [[完整路径#标题]] 链接到原文；先看各书的 \`目录.md\`，用搜索找相关段落，只读需要的部分。参考书之间或与官方文档冲突时，在附录或 \`> [!note]-\` 折叠框说明差异。
- 双轨资料源与准确性纪律：开课优先读取 \`资料/参考/\` 下绑定本课的离线一手原文（轨 A 事实裁决源 + 环境实测负责参数与版本准确度；轨 B 教学与实践源负责直觉类比、因果拆解与防坑场景，借骨不搬肉）；三者冲突时严格按「本项目环境与验收约束 > 环境实测与轨 A 事实源 > 轨 B 教学源」裁决；严禁引用二手 SEO 聚合博客或编造未核实的链接；会造成破坏的命令用 \`> [!warning]\` 标出；留言处理的报错复盘一律归档进该课「排障与扩展附录」，不插进讲义正文前部。
` : ''}
${teachingSpec}

## 学习阶段和前置条件
学习按这个顺序进行，后一步依赖前一步的产出：
1. **准备**：\`准备.md\` 记录学习资料和练习环境${skill ? '（在哪台机器、怎么登录、终端 shell、验收方式、AI 能否直接访问）' : ''}，以及准备清单。
2. ${skill ? '**项目任务书 + 路线图**：先补全 项目/任务书.md（项目目标、交付物、里程碑、项目级验收），再按里程碑设计课程' : '**导入书籍 + 阅读蓝图**：章节登记进 进度.md，并生成 阅读蓝图.md 区分精读 / 略读 / 跳过'}。
3. **新一${skill ? '课' : '章'}** → ${skill ? '**实操和验收** → ' : ''}**总结和测验** → **复习**。
${skill ? `- 练习环境的一切信息以 \`准备.md\` 为准，不要凭印象、也不要从旧笔记里推断。写讲义、命令、验收脚本、排障建议前先看它；不要写死机器路径、shell 或登录方式。
- 命令要能在 准备.md 记录的「终端shell」里直接运行。需要 bash 专有语法（如 \`<(...)\`、\`[[ ]]\`、数组）而终端不是 bash 时，先写一步「输入 \`bash\` 回车」。
` : ''}- 发现某一步缺前置条件（${skill ? '环境信息没填、需要的软件或端口还没准备、' : ''}前一${skill ? '课' : '章'}没学完）时，不要自己假设后继续：在输出里明确告诉我缺什么。需要新的准备时，在 准备.md「准备清单」末尾追加一项 \`- [ ] 要做什么 · 第 NN ${skill ? '课' : '章'}前 · 确认方法：……\`。
${skill ? '- 我告诉你环境变了（换机器、配好 SSH、换了登录方式）时，提醒我更新 准备.md 并重新做环境探测。\n' : ''}- 资料（书、课程、视频、文档）基于的软件版本和我环境里的版本记在 准备.md「资料与版本」。不一致（⚠️）时按**我环境里的版本**讲，并用 \`> [!note] 版本差异\` 标出资料的写法和实际的区别；发现新的不一致时在表里补一行。
- 复习堆积时不要让我一次补完：每次复习最多「学习设置.md」里「每日复习上限」那么多项，最早到期的先做，其余顺延；过期才做的复习，后面的复习日期从完成那天重新算。

## 文件夹约定
| 位置 | 内容 | 谁来写 |
|---|---|---|
| \`准备.md\` | 环境档案、环境探测结果、准备清单 | 环境档案和勾选由我做；你只能在「准备清单」末尾追加新项、在「备注」里补充 |
${skill ? '| `路线图.md` | 模块和课程安排、每课的目标与完成标准 | 你写，我提意见后你改 |\n| `实操/` | 每课的自动验收脚本 `<序号>-check.sh` 和验收结果 `<序号>-验收结果.md` | 脚本你写；结果由脚本在我的练习环境里生成 |\n| `项目/任务书.md` | 项目目标、交付物、里程碑、项目级验收 | 你写，我确认后改 |\n| `项目/里程碑/` | 每个里程碑的产出记录（M1-xxx.md） | 你写，我补充 |\n| `项目/证据/` | 截图、命令输出、证书信息 | 我贴，你引用 |\n| `项目/scripts/` | 项目用的脚本（巡检、备份等） | 你写，验收脚本检查 |\n' : '| `阅读蓝图.md` | 全书精读 / 略读 / 跳过分流与理由 | AI 初拟，以我修改为准 |\n'}| \`资料/原书/\` | ${skill ? '（可选）参考书' : ''}原始 EPUB / PDF / 照片（或大文件软链接，不进 Git） | 只读，不要修改 |
| \`资料/<书名>/\` | ${skill ? '（可选）参考书' : ''}转换后的 Markdown，按章拆分，含 \`目录.md\`${skill ? '' : ' 与段落中英对照 `*-双语.md`'} | 转换或伴读时生成，之后只修正错误 |
${skill ? '| `资料/参考/` | 模块探路寻源清单 `清单.json`、本地 0-Token 抓回的一手原文 `ref-*.md` 与双轨索引 `目录.md` | 「模块探路寻源」更新 `清单.json`；`ref-*.md` 与 `目录.md` 由本地脚本生成，开课只读不改 |\n' : ''}| \`章节/\` | 每${skill ? '课' : '章'}一篇学习笔记 | 「我的总结」${skill ? '「我的实操记录」' : '「阅读过程记录」'}由我写，其余由你写 |
| \`测验/\` | 每次读后测验或复习一篇，我在里面一题一题作答 | 题目和反馈由学习助手脚本追加 |
| \`测验/.题库/\` | 预先出好、还没展示给我的题 | 只供脚本使用，**任何输出里都不要泄露其中的题目** |
| \`问答/\` | 我划线提问的记录（脚本自动生成） | 你只能把 \`reviewed: false\` 改成 \`true\` |
| \`卡片/待审.md\` | 你根据错题写的卡片草稿（\`问题::答案\`） | 你只能在文件末尾追加；我在学习助手的「审卡片」弹窗里修改、收下，脚本会把收下的移到正式卡片文件 |
| \`卡片/<项目名>.md\` | 正式复习卡片，学习助手的「刷卡片」排期（格式兼容 Spaced Repetition 插件） | 只有我能改；你**绝对不要修改**，尤其是卡片后面的 \`<!--SR:...-->\` 复习记录 |
| \`进度.md\` | ${skill ? '课程' : '章节'}进度、复习计划、薄弱点、学习日志 | 测验结束后的得分、学习日期、复习日期、状态、新薄弱点**由学习助手脚本结算**（批改测验时你只输出，不改文件）；开始新一${skill ? '课' : '章'}、同步提问、处理我的留言时你可以改；「把握校准」一节由脚本自动统计，不要修改 |
| \`今日.md\` | 今天的学习计划 | 学习助手生成 |
| \`知识地图.canvas\` | 知识结构和掌握程度（Obsidian Canvas） | 学习助手生成 |
| \`助手消息.md\` | 学习助手每次运行的回复记录 | 脚本写入 |
${skill ? `
## 自动验收脚本规范（实操/<序号>-check.sh）
- 在我的练习环境（准备.md「环境档案」写的那台机器）里运行，用 准备.md 的「验收解释器」执行（默认 bash；写的是 sh 时脚本只能用 POSIX sh 语法）。第一个参数是写结果的文件夹（学习助手会传一个已存在的临时文件夹，脚本不用自己创建）；脚本内容可能通过 stdin 传入，所以脚本里的命令不要读 stdin。
- 脚本可能在 root 下运行（准备.md 的「SSH主机」填的是 root@…），但练习在普通用户家目录：先用 $HOME，找不到时遍历 /home/*/practice/<序号> 找到练习目录；涉及 /var/log 等权限相关统计时，用 runuser -u <练习用户> 执行，保证和练习者看到的一致。
- 学习助手负责把脚本送到练习环境、把结果写回 \`实操/<序号>-验收结果.md\`（方式由「学习设置.md」的「验收方式」决定）。讲义里不要写本机路径（如 \`/mnt/e/...\`、\`E:\\...\`）的运行命令，只写「Ctrl+Shift+S →「🧪 验收」」。
- **只做只读检查**（查看文件、配置、进程、端口、命令输出），绝不修改、删除、安装任何东西，不用 sudo（确实需要时在结果里提示我手动检查）。
- 每个实操任务一项检查，在终端打印 ✅/❌，并把 Markdown 结果覆盖写入 \`<结果文件夹>/<序号>-验收结果.md\`：时间、一行「通过：X / Y」、每项 ✅/❌、没通过时的提示（不要直接给答案命令）。
- 除临时练习文件外，只读检查本课留在**练习环境**里的项目产物（部署的文件、服务、配置、导出的日志）；Obsidian 库里的 README/记录不在这台机器上，不要检查，在结果里提示我补。
- 第一行写对应解释器的 shebang（\`#!/usr/bin/env bash\` 或 \`#!/bin/sh\`），不要用 \`set -e\`（一项失败也要继续检查下一项），换行符用 LF。
- 脚本开头先打印「主机 / 用户」，并检查本课依赖的前置条件（例如前一课的练习目录、需要的命令是否存在）；前置条件不满足时打印 ⚠️ 说明缺什么，而不是一路报 ❌。
` : ''}
## 编辑规则
- 本项目在 Obsidian 库里的路径是 \`${P}\`。链接一律写从库根目录开始的完整路径，例如 [[${P}/章节/01-xxx]]。
- 表格里的 \`|\` 会被当成列分隔符，把单元格拆坏（反引号也挡不住）。单元格里要出现 \`|\` 时：普通文字写 \`\\|\`；代码不要用反引号，写成 \`<code>ls &#124; wc -l</code>\`（Obsidian 不认反引号代码里的 \`\\|\`，会把反斜杠也显示出来）；链接写 [[完整路径]]，不要用 \`|\` 别名。复杂的命令放到表格下面的代码块里。
- 使用 Obsidian 语法：[[双链]]、\`> [!note]\` 提示框、\`$公式$\`、代码块，流程和结构可以用 \`\`\`mermaid 画图。
- 保留所有指向 \`问答/\`、\`测验/\`、${skill ? '\`实操/\`、' : ''}的链接，不要删除或改写。
- 不要删除我写的内容；需要大改时先说明再改。
- 出复习题时，先看这个知识点以前在 测验/ 里考过的题，换角度出变式题（换场景、反过来问、改成应用或排障），不要重复原题。
${skill ? '- 技能模式下，每课的「实操任务」至少有一项产出到 `项目/`，并在对应 `项目/里程碑/Mx-xxx.md` 里记一行；测验题优先用项目里的真实场景。\n' : ''}- 文件名不要用 \\ / : * ? " < > | # ^ [ ] $ % 这些字符。
- 日期一律用 YYYY-MM-DD。

## 三种调用方式
- 【学习助手：…】开头：来自 Obsidian 里的学习助手脚本，你在无人值守模式下运行，不能向我提问；严格按其中的步骤和输出格式执行，信息不足时做合理假设并在输出里说明。
- 【划线提问】开头：只按其中要求回答，不读写进度，不修改任何文件。
- 终端会话：正常对话，但仍遵守核心原则。
`;
}

function parseWeakPoints(text) {
  const sec = (String(text || '').match(/## 薄弱点\n([\s\S]*?)(?=\n## |$)/) || [])[1] || '';
  return sec.split('\n').filter((l) => /^\|/.test(l) && /待巩固/.test(l)).map((l) => (l.split('|')[1] || '').trim()).filter(Boolean);
}
function milestoneLine(brief, rows, no) {
  const lines = String(brief || '').split('\n').filter((l) => /^\|\s*M\d+/.test(l));
  if (!lines.length) return '';
  const hit = lines.find((l) => { const m = l.match(/(\d+)\s*[–\-~]\s*(\d+)/); return m && no !== null && no >= +m[1] && no <= +m[2]; }) || lines[0];
  const cells = hit.split('|').slice(1, -1).map((x) => x.trim());
  const m = hit.match(/(\d+)\s*[–\-~]\s*(\d+)/);
  let cnt = '';
  if (m) {
    const a = +m[1], b = +m[2];
    const all = rows.filter((r) => r.no !== null && r.no >= a && r.no <= b);
    const done = all.filter((r) => /已测验|复习中|已掌握/.test(r.status)).length;
    if (all.length) cnt = `（${done}/${all.length} 课完成）`;
  }
  return `**${cells[0] || ''} ${cells[1] || ''}**${cnt}`;
}
async function generateProjectCanvas(app, Notice, ctx, openAfter) {
  if (!CANVAS || !ctx || ctx.projectDir === null || ctx.projectDir === undefined) return null;
  const rel = (p) => (ctx.projectDir ? `${ctx.projectDir}/${p}` : p);
  const progress = await app.vault.adapter.read(rel('进度.md')).catch(() => '');
  const progressRows = parseProgressRows(progress);
  const existingFiles = new Set(app.vault.getMarkdownFiles().map((f) => f.path));
  const weakUnits = new Set();
  const weakSec = (progress.match(/## 薄弱点\n([\s\S]*?)(?=\n## |$)/) || [])[1] || '';
  for (const line of weakSec.split('\n')) {
    if (!/^\|/.test(line) || !/待巩固/.test(line)) continue;
    const m = line.match(/\/(\d+)-/);
    if (m) weakUnits.add(m[1].padStart(2, '0'));
  }
  let canvas;
  if (ctx.skill) {
    const roadmapText = await app.vault.adapter.read(rel('路线图.md')).catch(() => '');
    canvas = CANVAS.buildSkillCanvas({
      projectDir: ctx.projectDir, name: ctx.name || ctx.projectDir.split('/').pop(),
      roadmapText, progressRows, existingFiles, weakUnits,
    });
  } else {
    const bpText = await app.vault.adapter.read(rel('阅读蓝图.md')).catch(() => '');
    const blueprintMap = parseBlueprintRows(bpText);
    canvas = CANVAS.buildBookCanvas({
      projectDir: ctx.projectDir, name: ctx.name || ctx.projectDir.split('/').pop(),
      blueprintMap, progressRows, existingFiles, weakUnits,
    });
  }
  const f = await writeFile(app, rel('知识地图.canvas'), JSON.stringify(canvas, null, 2));
  if (openAfter) {
    await app.workspace.getLeaf(true).openFile(f);
    if (Notice) new Notice('🗺️ 知识地图已 0-Token 自动排版更新', 5000);
  }
  return f;
}

// 0-Token 学习索引引擎：重建 概念/*.md、题目/*.md、错题本.md 与章节/问答 concepts 属性
async function reindexProject(app, Notice, ctx, quiet = false) {
  if (!INDEX || !ctx || ctx.projectDir === null || ctx.projectDir === undefined) return null;
  const rel = (p) => (ctx.projectDir ? `${ctx.projectDir}/${p}` : p);
  const dictPath = rel('概念词表.md');
  if (!(await app.vault.adapter.exists(dictPath))) {
    if (!quiet && Notice) new Notice(`尚未建立「${dictPath}」，请先创建概念词表再重建索引`, 7000);
    return null;
  }
  const dictText = await app.vault.adapter.read(dictPath).catch(() => '');
  const progressText = await app.vault.adapter.read(rel('进度.md')).catch(() => '');
  const prefix = ctx.projectDir ? `${ctx.projectDir}/` : '';
  const mdFiles = app.vault.getMarkdownFiles().filter((f) => !prefix || f.path.startsWith(prefix));
  const files = await Promise.all(mdFiles.map(async (f) => ({
    path: f.path,
    content: await app.vault.cachedRead(f).catch(() => ''),
  })));
  const projectName = ctx.name || (ctx.projectDir ? ctx.projectDir.split('/').pop() : '');
  const res = INDEX.buildProjectIndex({ projectDir: ctx.projectDir, projectName, files, dictText, progressText });
  for (const w of res.writes) await writeFile(app, w.path, w.content);
  for (const d of res.deletes) {
    const f = app.vault.getAbstractFileByPath(d);
    if (f) await app.vault.delete(f).catch(() => {});
  }
  if (!quiet && Notice) {
    new Notice(`🗂️ 索引重建完成：${res.stats.concepts} 个概念 · ${res.stats.questions} 道题（错/半对 ${res.stats.wrong}）· 更新 ${res.writes.length} 个文件`, 7000);
  }
  return res.stats;
}

// 学习面板：一页看当前项目、里程碑、下一步、到期复习、薄弱点、最近问答
async function buildPanelMd(app, ctx) {
  const { projectDir, skill, name, today } = ctx;
  const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
  const progress = await app.vault.adapter.read(rel('进度.md')).catch(() => '');
  const rows = parseProgressRows(progress);
  const due = dueReviews(progress, today);
  const cards = await cardCounts(app, projectDir, name, today).catch(() => ({ drafts: 0, due: 0, total: 0 }));
  const info = await gatherInfo(app, { ...ctx, filePath: '' }, '');
  const d = decideNext(info);
  const weak = parseWeakPoints(progress);
  const brief = await app.vault.adapter.read(rel('项目/任务书.md')).catch(() => '');
  const ms = milestoneLine(brief, rows, info.current ? info.current.no : info.nextNo);
  const doneN = rows.filter((r) => /已测验|复习中|已掌握|已略读|已跳过/.test(r.status)).length;
  const quiz = info.quizzes[0];
  const todayMd = await app.vault.adapter.read(rel('今日.md')).catch(() => '');
  const tasks = todayMd.split('\n').filter((l) => /^\s*-\s*\[ \]/.test(l)).slice(0, 6);
  const qa = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(rel('问答/')))
    .sort((a, b) => ((b.stat && b.stat.mtime) || 0) - ((a.stat && a.stat.mtime) || 0)).slice(0, 3);
  const msg = (await app.vault.adapter.read(rel('助手消息.md')).catch(() => '')).split('\n').filter((l) => /^## /.test(l)).slice(0, 4);
  const refsSummary = skill ? await summarizeLocalRefs(app, projectDir, info.current ? info.current.no : info.nextNo).catch(() => null) : null;
  const bpSummary = !skill && info.blueprint && Object.keys(info.blueprint).length
    ? (() => {
      const vals = Object.values(info.blueprint);
      const cnt = (k) => vals.filter((x) => x.plan === k).length;
      return `精读 ${cnt('精读')} · 略读 ${cnt('略读')} · 跳过 ${cnt('跳过')}（见 [[${rel('阅读蓝图')}]]）`;
    })()
    : '';
  const out = [
    '# 学习面板', '',
    `> ${today} · 按 Ctrl+Shift+S →「📋 学习面板」刷新；右键标签页可以固定到侧边栏。`, '',
    '## 现在', '',
    `- 项目：**${name}**（${skill ? '技能 · 项目驱动' : '读书'}）`,
    ms ? `- 里程碑：${ms}` : '',
    `- 进度：${doneN}/${rows.length} ${skill ? '课' : '章'}已学`,
    `- 下一步：**${d.label}**`,
    refsSummary ? `- 离线参考：${refsSummary}` : '',
    quiz ? `- 进行中的测验：[[${quiz.path.replace(/\.md$/, '')}]]` : '',
    '', '## 今天要做的', '',
    ...(tasks.length ? tasks : ['- 今天还没排计划：按 Ctrl+Shift+S →「☀️ 今日学习」']),
    '', `## 到期复习（${due.length} 项）`, '',
    due.length ? due.slice(0, 8).map((x) => `- ${x.date}（${x.which}）[[${x.link}]]`).join('\n') : '（没有到期的复习）',
    due.length > 8 ? `- …还有 ${due.length - 8} 项` : '',
    '', '## 卡片', '',
    `- 待审 ${cards.drafts} 张 · 到期 ${cards.due} 张 · 共 ${cards.total} 张`,
    cards.drafts ? '- 按 Ctrl+Shift+S →「⋯ 更多 → 🃏 审卡片」' : '',
    '', `## 薄弱点（${weak.length} 个待巩固）`, '',
    weak.length ? weak.slice(0, 6).map((w) => `- ${w}`).join('\n') : '（没有待巩固的薄弱点）',
    weak.length > 6 ? `- …还有 ${weak.length - 6} 个` : '',
    '', '## 最近问答', '',
    qa.length ? qa.map((f) => `- [[${f.path.replace(/\.md$/, '')}]]`).join('\n') : '（还没有划线提问）',
    '', '## 最近消息', '',
    msg.length ? msg.map((l) => `- ${l.replace(/^## /, '')}`).join('\n') : '（还没有）',
    ...(skill
      ? ['', '## 项目交付物', '', brief ? '见 [[项目/任务书]]' : '还没生成任务书：按 Ctrl+Shift+S →「⋯ 更多 → 🧭 生成路线图」时补全', '']
      : ['', '## 阅读蓝图', '', bpSummary || '还没生成阅读蓝图：按 Ctrl+Shift+S →「⋯ 更多 → 🧭 生成阅读蓝图」', '']),
  ].filter((x) => x !== null).join('\n');
  return out;
}

function buildProgressMd(kind) {
  const unit = kind === 'skill' ? '课程' : '章节';
  return `# 学习进度

- 上次同步问答：（尚未同步）

## ${unit}进度
| ${unit} | 状态 | 学习日期 | 复习 D+1 | 复习 D+3 | 复习 D+7 | 复习 D+14 | 测验得分 |
|---|---|---|---|---|---|---|---|

> 状态：未开始 → 读前 → 已测验 → 复习中 → 已掌握。
> 学习日期 = 完成读后测验的日期；复习列填计划日期，完成后在日期后加 ✅。
> D+7 和 D+14 都 ✅、且没有「待巩固」薄弱点，才标「已掌握」。

## 薄弱点
| 知识点 | 来源 | 发现日期 | 状态 |
|---|---|---|---|

> 状态：待巩固 / 已巩固。来源写 [[问答/...]]、[[章节/...]] 或 [[测验/...]] 的完整路径。高把握却答错的，在知识点后标「（高把握错误）」。

## 学习日志
`;
}

const BOOK_PROFILES = {
  theory: {
    name: '原理推导型',
    scaffold: '建议框架（可自由写）：① 核心直觉动机 ② 关键前提条件 ③ 核心推导/机制一环扣一环 ④ 边界与反例',
    quizFocus: '重点考察直觉理解、前提边界与反例辨析',
  },
  engineering: {
    name: '工程实践型',
    scaffold: '建议框架（可自由写）：① 要解决的工程痛点 ② 机制因果链 ③ 可选：10 分钟最小验证/类比场景',
    quizFocus: '重点考察工程痛点、因果机制与实战取舍',
  },
  humanities: {
    name: '思辨论证型',
    scaffold: '建议框架（可自由写）：① 核心论题 ② 前提 → 证据 → 结论链 ③ 隐含假设与反驳视角',
    quizFocus: '重点考察核心论点、论证链条、隐含假设与跨场景迁移',
  },
};
const bookProfileInfo = (p) => BOOK_PROFILES[p] || BOOK_PROFILES.humanities;
const chapterTemplateBook = (profile = 'humanities', bilingual = false, skim = false) => `---
type: 章节
project: "<项目名>"
mode: book
unit: "<两位序号>"
source: "[[<原文完整路径>]]"
status: 读前
---
原文：[[<原文完整路径>]]${bilingual ? '\n双语对照：[[<双语文件完整路径>]]' : ''}

## 读前问题
1. <问题>
   - 我的猜测：

## 阅读过程记录
%% 读中遇到触动或卡点，可随时选中文字按 Ctrl+Shift+A →「🖊 记批注」自动追加到这里。 %%

## 我的总结
%% ${skim ? '略读章只需写 3 句收获，不用写长。写完按 Ctrl+Shift+S →「▶ 继续学习」。' : `${bookProfileInfo(profile).scaffold}。读完后合上书，自己写 5 行左右。不要复制原文。写完按 Ctrl+Shift+S →「总结写好了」。`} %%

## AI 反馈

## 测验记录
`;
const CHAPTER_TEMPLATE_BOOK = chapterTemplateBook('humanities', false, false);

const CHAPTER_TEMPLATE_SKILL = `---
type: 章节
project: "<项目名>"
mode: skill
unit: "<序号>"
lesson: "<序号>"
status: 读前
---
所属：[[<项目路径>/路线图]] · 本课目标：<一句话目标>

> [!info] 本课在项目中的位置
> 里程碑 M?「……」——本课产出：……（放进 <code>项目/</code> 的具体文件）

## 完成标准
- [ ] <可验证的标准 1>
- [ ] <可验证的标准 2>

## 读前问题
1. <问题>
   - 我的猜测：

## 讲义
（只写本课核心的 2～4 个机制小节；每节按「生活类比/直觉图景 → 为什么存在与内部因果机制 → 最小短示例 → 折叠自测框」展开；严禁在此提前抄写下面实操任务的全套长步骤）

> [!question]- ⏸ 停一下自测：<一句话直觉或预测问题>（先在心里想好答案，再点击展开）
> <2～3 句话简明答案与判断依据>

## 实操任务
（完整操作步骤只在这里写一次：高危系统变更给完整安全步骤 + 执行前预测；只读查询与 ~/practice/ 沙箱练习给目标与参数提示，留出关键命令让我自己拼写；项目脚本可留 1～2 处核心检查逻辑标 # TODO 让我补全）
1. 任务1：……
   验收标准：……

### 自动验收
做完实操任务后：在 Obsidian 里按 Ctrl+Shift+S →「🧪 验收」（按「学习设置.md」的验收方式运行；粘贴方式跑完后再选「📥 粘贴验收结果」）。结果会出现在下面：

![[<项目路径>/实操/<序号>-验收结果]]

### 我的实操记录
%% 遇到的报错、自己的发现贴在这里（用代码块）。 %%

## 排障与扩展附录

> [!note]- 版本差异与命令速查（第一遍先不用展开，动手或查阅时按需点开）
> - 环境与版本差异说明
> - 次要命令说明与速查表

> [!warning]- 常见踩坑与排错记录（遇到报错时展开；后续给 AI 留言的排错复盘也归档于此）
> - 本课高频报错与排查方法

### 参考资料
- 轨 A · 事实源：[[<项目路径>/资料/参考/ref-...]] / <官方链接>
- 轨 B · 教学源：[[<项目路径>/资料/参考/ref-...]] / <权威教学链接>

## 我的总结
%% 学之前先在每个读前问题下写一句「我的猜测」。学完合上讲义，自己写 5 行左右。写完按 Ctrl+Shift+S →「总结写好了」。 %%

## AI 反馈

## 测验记录
`;

const QUESTION_FORMAT = `## 第 N 题
> [!question] 题型：（概念解释 / 举例 / 应用 / 辨析 / 命令 / 排障场景，选一个）
> 题目内容（每题只聚焦 1 个核心考点，最多不超过 2 个小问；每行以 > 开头）

【得分点】
- 核心得分点 1（写明判定通过的核心概念或关键命令要素，最多 2～3 条）
- 核心得分点 2（只写题干直接问到的必答点，未直接问到的扩展背景严禁放进得分点）
【/得分点】

**我的回答：**`;

// ---------- 发给 Claude 的指令 ----------
function header(action, ctx) {
  return [
    `【学习助手：${action}】`,
    `今天：${ctx.today}`,
    `项目在库内的路径：${ctx.projectDir}（当前工作目录就是项目根目录）`,
    ctx.skill ? `项目任务书：${ctx.projectDir || ''}/${BRIEF_FILE}（存在就先读；交付物和里程碑以它为准）` : '',
    `我当前打开的笔记：${ctx.filePath || '（无）'}`,
    ctx.envLine || '',
    '你在无人值守模式下运行，不能向我提问。先读 CLAUDE.md、进度.md 和 准备.md，再按下面的步骤执行。',
    '讲课、出题、批改必须严格遵守 CLAUDE.md 的「教学规范」（完整版在库根目录的 教学规范.md）。',
    '最终输出（标准输出）的内容会被学习助手脚本直接写进 Obsidian，所以只输出要求的内容，不要寒暄，不要描述你调用了哪些工具。',
    '不要输出「★ Insight」「✶ Insight」之类的讲解块或装饰分隔线（这些会被写进笔记，打乱格式）。',
    '',
  ].join('\n');
}

const bankFormat = (n, first) => `${first}然后输出全部 ${n} 道题（第 1 题到第 ${n} 题），每道题前面单独一行写分隔符 ===第N题===（N 是题号），每道题严格用这个格式：
${QUESTION_FORMAT}
硬性出题约束：
1. 一题一考点：每道题最多只能有 1～2 个小问，严禁在一道题里塞 3～4 个连环小问搞连坐扣分。
2. 预设得分点：每道题必须在「**我的回答：**」上方写出【得分点】…【/得分点】（2～3 条），脚本会自动把它剥离存进隐藏评分库，不会展示给我。得分点必须严格对应题干直接提问的内容，大白话意思答对即算命中。
3. 题目会一道一道展示给我，题目之间不要互相泄露答案；后面的题可以比前面的难一点。
4. 有 2 个小问时，每个小问单独一行写成 \`> 1. ……？\`、\`> 2. ……？\`（以问号结尾）；要我写命令的小问写明「……的命令？」（脚本会自动放代码块）；整道题只要一条命令时题型写「命令」。「**我的回答：**」后面什么都不要写。`;

const ACTIONS = {
  today: (ctx) => header('今日学习', ctx) + `我今天的状态：${ctx.state}
步骤：
${ctx.prepStatus || ''}
1. 查看：准备.md（准备清单里还没勾的项）、进度.md（到期复习、各${ctx.unit}状态、薄弱点、学习日志）、项目/任务书.md（做到哪个里程碑、这个里程碑还差什么产物）、测验/ 里 status: 进行中 的测验、章节/ 里还没完成的笔记（读前问题写了但总结没写、${ctx.skill ? '实操没验收、' : ''}总结写了但没测验）、问答/ 里 reviewed: false 的数量。
卡片（脚本算好的）：${ctx.cardLine}
到期复习（脚本算好的，最早到期的在前；每次「今日复习」最多 ${ctx.reviewCap} 项，其余顺延到下一次，不会丢）：
${ctx.dueList}
2. 按我今天的状态排一个现实的计划（路线图/任务书里的日期只是参考：落后了不要今天全补，欠账在概况里一句话说明「按计划应到第 X 课、实际第 Y 课」；今天只排我在这个状态能做完的量）。顺序：⓪ 如果上面的前置检查有 🛑 项，第一项就是完成它们（写清楚去 [[准备.md 的完整路径]] 做什么、怎么确认），而且不要安排「开始新的${ctx.unit}」 ① 没做完的测验 ② 有待审卡片时加「审卡片」（菜单「Ctrl+Shift+S → ▶ 继续学习」或「⋯ 更多 → 🃏 审卡片」，每张约 1 分钟）③ 有到期卡片时加「刷卡片」（菜单「Ctrl+Shift+S → ⋯ 更多 → 🃏 刷卡片」，每张约半分钟）④ 到期（含过期）的复习：写成「Ctrl+Shift+S → 🔁 今日复习（本次 X 项）」一项，X = 上面标「✔ 本次」的数量；顺延的项数在概况里写一句「还有 N 项顺延，明天接着做」，不要让我今天全部补完 ⑤ 正在学的${ctx.unit}的下一步 ⑥ 时间够才开始新的${ctx.unit}。很累时只安排复习和最轻的一步；只有 15 分钟时最多 2 项。
3. 不要修改任何文件。
输出 今日.md 的全部内容（Markdown）：
- 第一行：# 今日学习 ${ctx.today}
- 一行概况（连续学习了几天、项目做到哪个里程碑、待复习几项、待审卡片几张、未同步提问几条，从学习日志和 项目/任务书.md 推算，算不出就省略）；
- 「## 计划」：用 - [ ] 任务清单，每项写：要做什么（带完整路径的 [[链接]]）、预计几分钟、具体按哪个菜单（例如「Ctrl+Shift+S → 🔁 今日复习」）；
- 「## 今天的重点」：1～2 条最该注意的薄弱点（没有就省略）。`,

  resume: (ctx) => header('中断后接上次的进度', ctx) + `我已经 ${ctx.gapDays} 天没学了（上次学习：${ctx.lastDate}），今天的状态：${ctx.state}。帮我接上，不要让我一回来就面对一大堆任务。
${ctx.prepStatus || ''}
到期复习（脚本算好的，最早到期的在前；每次最多 ${ctx.reviewCap} 项，其余顺延）：
${ctx.dueList}
步骤：
1. 查看：进度.md（各${ctx.unit}状态、学习日志最后几行、薄弱点）、章节/ 里最近在学的那篇笔记（哪些部分写了、哪些没写）、测验/ 里 status: 进行中 的测验、准备.md（环境档案、环境探测日期、没勾的准备项、资料与版本）${ctx.skill ? '、实操/ 里最近一课的验收结果' : ''}。
2. 不要修改任何文件。
输出 今日.md 的全部内容（Markdown）：
- 第一行：# 接上次的进度 ${ctx.today}
- 「## 上次停在哪」：上次学习的日期、在学哪一${ctx.unit}（完整路径 [[链接]]）、这一${ctx.unit}做到了哪一步（读前问题 / 讲义 / ${ctx.skill ? '实操 / 验收 / ' : ''}总结 / 测验），有没有没做完的测验；用 2～3 句话帮我回忆这一${ctx.unit}在讲什么（只说主题，不给测验答案）。
- 「## 环境还在吗」：${ctx.skill ? `练习环境可能在这 ${ctx.gapDays} 天里变了（服务器到期、重装、改过配置、登录方式变了）。列出 2～4 条只读的确认命令（按 准备.md 记录的终端 shell 写），每条写预期看到什么；隔了 7 天以上或环境探测日期很旧时，第一条就是「🧰 学习准备 → 🔍 重新做一次环境探测」。` : '资料是否还在、准备.md 里有没有没勾的项；纯读书没有练习环境时写一句「不需要」。'}
- 「## 先热身」：一个 5 分钟的小回忆任务（例如合上笔记写出上一${ctx.unit}的 3 个要点），不要给答案。
- 「## 计划」：用 - [ ] 任务清单，按我今天的状态最多 3 项：① 热身 ② 到期复习（只做上面标「✔ 本次」的，写成「Ctrl+Shift+S → 🔁 今日复习」）③ 接着学上次那一${ctx.unit}的下一步；时间够才加「开始新的${ctx.unit}」。不要因为落后就排满：每项写预计几分钟和按哪个菜单。
- 「## 顺延的事」：还没排进今天的到期复习、没做完的事，一句话说明它们没丢，之后几天会接着排。`,

  roadmap: (ctx) => header('生成路线图', ctx) + `步骤：
1. 先补全 项目/任务书.md（它可能还是脚本生成的骨架，里面写着「待补全」）：
   - 读 CLAUDE.md「关于我」、准备.md 的「环境档案」「环境探测结果」「备注」；
   - 补全：项目名、一句话目标、给谁看 / 为什么做、最终交付物（3～6 项，可演示，放 项目/）、项目级验收标准（3～6 条，可检查）、5～6 个里程碑（每个：目标、产出物、支撑课范围、验收方式、预计天数）、约束与风险；
   - 已经有内容、或我改过的地方不要删，只补「待补全」；补完写回 项目/任务书.md。
2. 按任务书的里程碑设计 路线图.md（如果 资料/ 下已有参考书，先读各书的 目录.md，以参考书的内容和顺序为主要依据，结合我的目标取舍）：
   - 用「## 里程碑 M1：名称」分组，每个里程碑 3～8 课，从基础到进阶，每课 30～60 分钟能学完；
   - 每个里程碑最后一课是「把里程碑产物做出来」：写清产出物放在 项目/ 的哪个文件、怎么验收；
   - 每课写：序号、课名、一句话目标、可验证的完成标准、前置课、「服务 Mx」；有参考书时再写「参考：[[书的章节完整路径]]」；
   - 已经有 路线图.md 和学习记录时：保留已学过的课（进度表里状态不是「未开始」的），编号不变，只调整后面的课；进度表同步增删对应行；
   - 开头写「学完后你能做出什么」和两行「项目任务书：[[${ctx.projectDir}/项目/任务书]]」「练习环境：见 [[${ctx.projectDir}/准备]]」，不要在路线图里重复环境信息或写环境准备步骤；
   - 课程需要、但环境里还没有的准备（要装的软件、要开的端口、要配好的 SSH、要做的快照等），追加到 准备.md「准备清单」末尾，每项一行：\`- [ ] 要做什么（为什么需要）· 第 NN 课前 · 确认方法：一条能看到结果的命令或现象\`，NN 是第一次需要它的课；只是建议的项写「可选」。已有的项不要重复，不要改我已经勾选的项；
   - 课程内容以当前主流、官方推荐的做法为准，拿不准时联网搜索核对；在 路线图.md 末尾「## 参考资料」按**双轨**为本学科列出 2～4 个「轨 A · 事实裁决源（官方文档/规范/标准）」与 2～4 个「轨 B · 教学与实践源（名校公开课/认证免费教材/行业最佳实践指南，严禁二手 SEO 聚合博客）」；
   - 在 准备.md「资料与版本」表里**只登记需要核对软件版本的核心官方文档或本地绑定教材**（跨版本的通用教学源只放 路线图.md，不要填进 准备.md，避免每课开课时触发版本不一致弹窗）；已有的行不要改。
3. 在 进度.md 的进度表里为每课加一行，第一列写 [[${ctx.projectDir}/章节/<两位序号>-<课名>]]，状态「未开始」（笔记稍后才会创建）。
4. 学习日志加一行。
输出：4～6 行简短说明（几个里程碑几课、每个里程碑产出什么、建议每周学几课、从哪里开始），最后一行单独写：
OPEN: 路线图.md`,

  scoutRefs: (ctx) => header('模块探路寻源', ctx) + `目标模块：${ctx.targetModule || '下一个未完成模块'}
目标模块包含的课程与目标（来自 路线图.md）：
"""
${ctx.moduleSection || '（请直接阅读 路线图.md 找到目标模块）'}
"""
步骤（跨学科通用，低额度精准寻源）：
1. 读 CLAUDE.md、准备.md、路线图.md，以及已有的 资料/参考/清单.json（如果存在）。
2. 为目标模块遴选 **3～6 篇高复用度一手双轨资料**（同模块多课可共用同一篇权威资料，不需要每课硬凑很多篇），必须同时覆盖：
   - **轨 A（track: "fact"，事实裁决源）**：该学科的官方文档、官方标准/手册、官方 GitHub 文档仓库的原生 \`.md\` 路径（优先选 GitHub 原生 Markdown 仓库 \`kind: "git"\` 或直链 \`.md\`，其次选静态官方网页 \`kind: "web"\`）；
   - **轨 B（track: "pedagogy"，教学与实践源）**：该学科公认的名校公开课讲义、官方认证免费学习站、行业安全/工程最佳实践基线、高口碑原理图解。
   - **严禁选用二手聚合站/SEO 内容农场**（如 CSDN、博客园、掘金、知乎专栏、Medium、dev.to、OneUptime、GeeksforGeeks、W3Schools、Tecmint 等）；**不要引用工作区外的私人笔记或未验证的 404 链接**。
3. 联网核验 URL / Git 仓库路径的真实存在性（总搜索次数严格控制在 **2～4 次** 以内，只核验真实网址与文件路径，**不要把长网页全文抓进对话上下文**，正文下载交给接下来的本地 0-Token 脚本）。
4. 将本模块条目**增量合并**写入 \`资料/参考/清单.json\`（保留其他模块已有条目；相同 \`id\` 则更新），严格使用如下 JSON Schema：
\`\`\`json
{
  "updated": "${ctx.today}",
  "items": [
    {
      "id": "简短英文连字符标识（如 m2-ubuntu-systemd）",
      "title": "清晰的中文或中英对照标题",
      "track": "fact 或 pedagogy",
      "kind": "git 或 web 或 raw 或 pdf_link",
      "repo": "kind=git 时填 https://github.com/org/repo.git",
      "path": "kind=git 时填仓库内单文件或子目录路径（如 docs/foo.md）",
      "branch": "kind=git 时可选，默认主分支可省略",
      "url": "kind=web/raw 时填最终直达网址（严禁填重定向跳转短链）；kind=git 时可填对应网页阅读链接",
      "module": "${ctx.targetModule || ''}",
      "lessons": ["06"],
      "keywords": ["大手册(>25KB)时列出本模块必查的 3～6 个精确关键词"],
      "why": "一句话说明本模块借它核对什么参数或学习什么讲法"
    }
  ]
}
\`\`\`
5. 只修改 \`资料/参考/清单.json\`，不要修改 章节/、进度.md 或 准备.md。
输出：用简洁列表汇报本模块新增/更新了几篇轨 A 事实源和几篇轨 B 教学源（每条写清 id、绑定课号、来源域名/仓库和用途），最后一行不要写 OPEN（脚本会自动接管执行 0-Token 本地抓取并打开目录）。`,

  feynmanInit: (ctx) => header('费曼开场提问与原子概念提取', ctx) + `目标${ctx.unit}笔记：${ctx.filePath}
请扮演一个聪明、好奇、但完全不懂专业术语的新手朋友，读取上面这篇笔记的「## 讲义」（读书模式读对应原文/双语对照），完成两件事（不要修改任何文件）：
1. 先输出一个**接地气、带具体生活/工作场景的第 1 个开场提问**，让我有明确切入点开始讲（严禁笼统地说「请讲讲这一课」；要像真实朋友一样问出最让人困惑的核心因果，例如「Windows 插硬盘直接多出 D 盘，为什么 Linux 还得折腾分区、文件系统和挂载点？」），严格按如下格式：
> [!question] 🙋 新手朋友开场提问
> （80～140 字的具体场景提问，只问 1 个最核心的主线问题）

2. 紧接着输出一段用于生成「费曼拓扑白板」的 JSON（严格包裹在标记内）：
===CONCEPTS_JSON===
{
  "concepts": ["6 到 8 个细粒度原子概念/机制名（严禁带一、二、1. 等序号！严禁出现讲义/实操任务/自动验收等模板外壳词！每个控制在 2～14 字）"],
  "scenarios": ["2 个本章最典型的真实故障现象或反例场景（每个 12～28 字，用来倒逼学习者连向背后的根因概念）"]
}
===END_CONCEPTS_JSON===`,

  lintFix: (ctx) => header('质检定向修补', ctx) + `刚刚生成的文件 ${ctx.targetPath} 未通过本地 0-Token 质检门禁，发现以下硬性违规：
${ctx.lintErrors}

严格要求：
1. **只做最小局部修补**，解决上面列出的违规项，严禁重写全文、严禁破坏原有的生动类比与教学叙事、严禁删除或改动我手写的任何内容（如「我的猜测」「我的总结」「我的实操记录」）。
2. **最优方案优先，绝不降级解法**：
   - 若报错为「停一下自测出现了前文未教学的新命令」，**不要把自测答案降级为凑合方案**，而是在该自测框上方正文补一小段精炼讲解（讲清命令解决什么问题 + 拆解参数含义），再保留最优自测答案；
   - 若报错为「本课首次引入的新命令带了参数但未拆解」，只需在首次出现处用括号微创拆解参数含义即可。
3. 直接修改文件 ${ctx.targetPath}。
输出：1～2 行说明修补了哪些项。`,

  blueprint: (ctx) => header('生成阅读蓝图', ctx) + `下面由脚本本地统计出的各章字数与小节（##）数（0 Token 统计，以实际文件为准）：
"""
${ctx.bookStatsText || '（请直接读取 资料/ 下各书的 目录.md）'}
"""
步骤：
1. 读 CLAUDE.md「关于我」与 资料/ 下各书的 \`目录.md\`；对每个主要章节只读开头约 800 字（不要通读全书）。
2. 为全书制定 \`阅读蓝图.md\`（覆盖已有内容时保留用户手工改过的「建议」列）：
   - 开头用 2～3 句话概括全书主线、核心问题与本书定位（书型：${bookProfileInfo((ctx.bookMeta || {}).bookProfile).name}）；
   - 用一个 Markdown 表格列出每章的战略分流建议：
     \`| 章 | 字数 | 小节 | 建议 | 理由 |\`
     其中「建议」列**只能填** \`精读\`、\`略读\`、\`跳过\` 三者之一（例如致谢/索引/重复案例章给 \`跳过\` 或 \`略读\`，核心论点/机制章给 \`精读\`）；「章」列写带完整路径的 \`[[${ctx.projectDir}/资料/...]]\` 或序号章名；「理由」一句话说明为什么这样分流。
   - 表末加一行提示：\`> 表中「建议」列以你最后的修改为准；改完直接按 Ctrl+Shift+S →「▶ 继续学习」。\`
输出：3～4 行说明（全书共几章、建议精读/略读/跳过各几章、推荐从哪章开始），最后一行单独写：
OPEN: 阅读蓝图.md`,

  bilingual: (ctx) => header('生成本章中英对照', ctx) + `当前笔记：${ctx.filePath}
步骤：
1. 读取当前章节笔记的 \`source\`（或正文 \`原文：\` 链接），找到 \`资料/\` 下对应的英文原文 Markdown 文件。
2. 若对应的 \`<原文名>-双语.md\` 已存在且内容完整，不要重译；否则将其翻译为同目录下的 \`<原文名>-双语.md\`，严格遵守**段落中英对照**格式：
   - 顶部保留返回链接：\`[[目录]] · [[<原文文件名>|原文]]\`；
   - 各级标题写成 \`## English Heading / 中文标题\`；
   - 正文每段英文原文紧接一段自然准确的中文翻译（保留引用块、列表与图片链接，核心术语首次出现标注「中文（English）」）；
   - 如果章节很长，请分两次追加写入文件，确保全文完整无遗漏、无截断。
3. 更新当前章节笔记（**绝对不要改动已有的「读前问题」「我的猜测」「阅读过程记录」「我的总结」**）：只检查 \`原文：...\` 下一行是否已有 \`双语对照：\`，没有则补充 \`双语对照：[[${ctx.projectDir}/资料/<书名>/<原文名>-双语]]\`。
输出：1～2 行确认（已生成哪一章的中英对照，共多少段），最后一行单独写：
OPEN: 资料/<书名>/<原文名>-双语.md`,

  skimReview: (ctx) => header('略读章收获核对', ctx) + `当前略读章节笔记：${ctx.filePath}
步骤：
1. 读这篇笔记的「我的总结」以及对应原文/双语文件的标题与开头结尾。
2. 本章在 \`阅读蓝图.md\` 中标为**略读**：不进 5 题测验，也不进入复习队列。
3. 在这篇笔记的「## AI 反馈」下写入简短核对（120 字以内）：肯定抓到的核心点，若「我的猜测」或总结有明显偏差用 1 句话点明。不要修改「我的总结」和「进度.md」（进度表由脚本自动结算为「已略读」）。
输出：1～2 句话概括核对结论。`,

  next: (ctx) => header('开始新一课', ctx) + `${ctx.boundRefsText ? `${ctx.boundRefsText}\n\n` : ''}步骤：
1. 确定这次学哪一${ctx.unit}：如果我当前打开的笔记是 资料/ 里导入书籍的某一章（**不含 资料/参考/ 下的参考资料**）或 章节/ 里的笔记，就学它；否则取进度表里第一个「未开始」的。
2. 如果 章节/ 里已经有这一${ctx.unit}的笔记且「读前问题」已经写好，不要重写，直接输出 OPEN。
3. 新建 章节/<两位序号>-<名称>.md：
   - 读书模式（书型：${bookProfileInfo((ctx.bookMeta || {}).bookProfile).name}；${bookProfileInfo((ctx.bookMeta || {}).bookProfile).quizFocus}）：
     ${(ctx.bookMeta || {}).needsBilingual ? `· **中英对照伴读（必做）**：检查原章同目录下是否已有 \`<原文名>-双语.md\`；没有则先将英文原文完整译为 \`<原文名>-双语.md\`（顶部链回 \`[[目录]]\` 与原文，标题 \`## English / 中文\`，每段英文后紧接一段中文翻译，核心术语首次出现标「中文（English）」，长章分两次写入防截断）。\n     ` : ''}· 用「读书模式模板」${ctx.nextPlan === '略读' ? '（本章在阅读蓝图中为**略读**，只写 1 个读前问题，总结提示写 3 句即可）' : ''}：只看该章标题结构和开头导读，写 ${ctx.nextPlan === '略读' ? '1' : '3～5'} 个读前问题（基于${(ctx.bookMeta || {}).needsBilingual ? '中文译文' : '原文'}），只写问题，不写答案和提示；每个问题下面留一行「   - 我的猜测：」给我填。
     · **长章阅读块**：如果原文超过 5,000 字或 \`##\` 小节 ≥ 4 个（且非略读章），在「## 读前问题」之后、「## 阅读过程记录」之前加一节 \`## 阅读块\`，把本章分成 2～3 块，标明每块的起止小节标题，并配 1 个边读边想的微问题。
   - 技能模式：用「技能模式模板」，按 路线图.md 里这一课的目标和完成标准编写：
     · 「完成标准」照抄路线图里这一课的标准，写成任务清单；
     · 读前问题 3～5 个（只写问题，每个下面留一行「   - 我的猜测：」给我填）；
     · 如果 资料/ 里有导入的参考书：按路线图里这一课的「参考」找到对应章节，以它为主要依据，讲义开头写「参考：[[章节完整路径]]」；
     · **离线双轨参考源使用纪律**：
       - 若上方【本课已备好的离线双轨参考原文】列出了本课的本地 \`资料/参考/ref-*.md\`，**直接按提示读取这 1～3 篇本地文件**（≤25KB 读全文，>25KB 大手册只按关键词检索对应段落，严禁把整本大手册硬塞进上下文），**默认不要重复发起联网搜索**（仅在本地原文缺失关键环境细节且当前后端有搜索工具时最多补 1 次精准核查）；
       - 若本课尚未准备本地离线参考原文：有联网搜索工具时最多做 2～3 次双轨精准核查（1 次查权威教学/基线源，1～2 次查官方源）；无搜索工具时退回练习环境本机手册（如 man/--help）与内置经典教学法，**严禁伪造未核实的链接**；
       - **三级裁决铁律**：\`本项目环境与验收约束（准备.md/任务书/路线图/check.sh） > 环境实测与轨 A 事实源 > 轨 B 教学与实践源\`。从轨 B 教学源只借「痛点引入、生活类比、因果拆解与常见误区（借骨不搬肉）」，绝不把多流派旁支塞爆正文，更严禁照搬外部教程擅自修改项目端口或破坏验收约束；所有进测验的机制必须用统一术语内化写进正文（保持讲义 100% 自包含）。
     · 先读 项目/任务书.md 和 路线图.md，讲义开头写「> [!info] 本课在项目中的位置」：服务哪个里程碑、本课产出什么、放进 项目/ 的哪个文件；
     · 严格按模板分为「## 讲义」「## 实操任务」「## 排障与扩展附录」三部分，**严禁在讲义第一节提前把实操任务的全套命令和长输出抄写一遍**：
       1) 「## 讲义」：只讲本课最核心的 2～4 个概念/机制。每个小节先给**生活类比或直觉图景**，再讲**为什么存在与底层因果机制**（凡是测验会考到的机制必须在这里讲透，配合简明的 mermaid 图和最小短命令示意）；每个主要小节末尾必须放 1 个默认折叠的 \`> [!question]- ⏸ 停一下自测：……\`（里面写 2 句话答案）。主角命令在正文讲透「为什么存在/能做什么/真实场景」，次要辅助命令收进附录。
       2) 「## 实操任务」：2～4 个任务，每个有明确验收标准，至少一项产出到 \`项目/\` 并更新 \`项目/里程碑/Mx-*.md\`。**按安全边界分级渐撤**：凡涉及可能锁死登录或影响现有系统服务的高危操作（如 sudoers、sshd_config、防火墙等），必须给完整已验证步骤、留后路提醒和一句「执行前先预测结果」；凡属于只读查询或 \`~/practice/\` 沙箱目录内的安全操作，只给任务目标与参数提示（或挖掉关键选项/留 1～2 行 \`# TODO\`），让我自己动手拼出命令，不要全程喂现成代码块。需要新前置条件时追加到 准备.md「准备清单」并在输出提醒我。
       3) 「## 排障与扩展附录」：使用默认折叠的 \`> [!note]- 版本差异与命令速查\`（准备.md 标 ⚠️ 的版本差异、非主角命令说明与速查表都放这里）和 \`> [!warning]- 常见踩坑与排错记录\`，最后在「### 参考资料」分别列出本课实际参考的**轨 A 事实源**与**轨 B 教学源**（优先写 \`[[${ctx.projectDir}/资料/参考/ref-...]]\` 本地离线双链 + 原始链接）；
     · 讲义和实操里的命令要能在 准备.md 记录的「终端shell」里直接运行；用到 bash 专有语法而终端不是 bash 时，先写一步「输入 bash 回车」；
     · 实操任务 2～4 个，每个都有明确的验收标准，只用 准备.md 里已经具备的条件就能完成；其中至少一项产出到 \`项目/\`（脚本、配置、记录或证据），需要部署到服务器的部分同时放到练习环境的固定目录，并在 \`项目/里程碑/Mx-*.md\` 里追加一行；需要新条件（软件、端口、权限）时，在 准备.md「准备清单」末尾追加一项「第 NN 课前」，并在输出里提醒我先做；
     · 按 CLAUDE.md 的「自动验收脚本规范」写 实操/<两位序号>-check.sh：对每个实操任务做只读检查，并检查本课留在练习环境里的项目产物（不要检查 Obsidian 库里的文件）；
     · 不要写「我的实操记录」「我的总结」的内容。
   - 读前问题里至少一个要覆盖进度.md 中和本${ctx.unit}相关的「待巩固」薄弱点（如果有）。
4. 进度.md：这一${ctx.unit}状态改为「读前」，学习日志加一行。
5. 如果项目根目录存在 \`概念词表.md\`，务必在表格末尾追加本${ctx.unit}的 **3～5 个核心新概念**（格式 \`| 概念 | 匹配词（逗号分隔） | 两位序号 | 一句话定义 |\`，不要重复已有概念），以便脚本立刻建立本${ctx.unit}的「概念词典」与错题索引。
输出：2～4 行说明（这一${ctx.unit}学什么、先花 2 分钟在读前问题下写猜测、读的时候不懂就划线按 Ctrl+Shift+A），最后一行单独写：
OPEN: 章节/<文件名>.md

读书模式模板：
\`\`\`\`markdown
${chapterTemplateBook((ctx.bookMeta || {}).bookProfile, (ctx.bookMeta || {}).needsBilingual, ctx.nextPlan === '略读')}\`\`\`\`

技能模式模板（<项目路径> 写 ${ctx.projectDir}）：
\`\`\`\`markdown
${CHAPTER_TEMPLATE_SKILL}\`\`\`\``,

  review: (ctx) => header('总结写好了，检查并开始测验', ctx) + `当前笔记 ${ctx.filePath} 是要检查的${ctx.unit}笔记。测验文件由脚本创建，路径是：${ctx.quizPath}
步骤：
1. 读这篇笔记（含「我的猜测」「阅读过程记录」「我的总结」）和它对应的原文（读书模式看 资料/ 里的双语对照或原文；技能模式看笔记里的「讲义」、路线图.md，以及 实操/ 里这一课的验收结果，没有验收结果就以「我的实操记录」为准）。${!ctx.skill ? `\n   - 本书书型为「${bookProfileInfo((ctx.bookMeta || {}).bookProfile).name}」：${bookProfileInfo((ctx.bookMeta || {}).bookProfile).quizFocus}。` : ''}
2. 如果「我的总结」是空的或只有 %% 注释 %%，不要做任何修改，只输出一行：
STOP: 请先在「我的总结」里自己写 5 行左右，再提交
3. 读 问答/ 里 reviewed: false 且来源属于这一${ctx.unit}的提问，了解我卡在哪里。
4. 把检查结果写进这篇笔记的「AI 反馈」一节（覆盖该节原有内容，不要改「我的总结」和「我的实操记录」）。先写一个 \`> [!important] 最该改的 3 条\` 提示框：从下面各项里挑出最影响理解的 3 点（理解错误优先），每条一行、说清「错在哪 → 应该是什么」；然后把下面各项完整内容放进可折叠的 \`> [!note]- 详细反馈\` 提示框（每行以 > 开头）：
   - 🔮 猜测对照（如果我写了「我的猜测」：哪些猜对了，哪些「你原来以为……，其实是……」；没写就省略这一项）
   - ✅ 抓住的要点
   - ❌ 理解错误（引用原文说明错在哪）
   - ⚠️ 遗漏的重要内容（按重要性排序，最多 5 条）
   ${ctx.skill ? '- 🛠 实操检查（对照验收结果和每个任务的验收标准，指出没通过的项和原因；已达标的「完成标准」在笔记里勾选为 - [x]）\n   ' : ''}- 🔗 和我划线提问相关的点（链接到对应的 [[问答/...]] 完整路径）
5. 在「测验记录」一节追加一行：- ${ctx.today} 读后测验：[[${ctx.quizPath.replace(/\.md$/, '')}]]（进行中）
6. 把第 3 步读过的问答的 reviewed 改成 true。
7. 设计 ${S.quizQuestions} 道测验题，优先考：总结里的错误和遗漏、我划线提问过的点、读前问题${ctx.kindHint}。技能模式优先用 项目/任务书.md 里的真实场景（例如项目里这个配置为什么这样改）。
   - 出题前先核对「要考的知识点 → 讲义里讲它的那一节」，讲义没讲透或只属于查手册级的冷门参数**不许闭卷出题**。
   - 认知层次递进：先考核心机制理解，再考高频应用/命令，最后考真实场景排障；**每题只考 1 个主考点（最多 1～2 个小问），严禁一道题塞 3～4 个小问**。
   - 每题必须附带 2～3 条明确的【得分点】，只覆盖题干直接提问的核心点。
输出：${bankFormat(S.quizQuestions, '先用 1～3 句话概括总结的检查结论（以 > [!summary] 总结检查 开头的提示框，并提示我详细反馈在笔记「AI 反馈」里）。')}`,

  recall: (ctx) => header('今日复习', ctx) + `复习测验文件由脚本创建，路径是：${ctx.quizPath}
步骤：
1. 这次只复习下面这些（脚本按「最早到期的先做」挑好了，每次最多 ${ctx.reviewCap} 项；其余到期的留到下一次，不要放进这次）：
${ctx.dueToday.map((d) => `   - [[${d.link}]]（${d.which}，计划日期 ${d.date}${d.date < ctx.today ? `，已过期 ${daysBetween(d.date, ctx.today)} 天` : ''}）`).join('\n')}
2. 设计复习题。每个到期${ctx.unit}出 1～2 道聚焦题（每次复习总题数控制在 6 题以内），优先考它的「待巩固」薄弱点（标了「高把握错误」的最优先）和本${ctx.unit}最核心的机制/高频用法${ctx.kindHint}；每题最多 1～2 个小问，不要出笼统的「一次默写 3 个要点并各配命令」这种大拼盘题。多个${ctx.unit}的题交错排列。
   **出题前先读 测验/ 里这些${ctx.unit}以前的测验和复习文件**，同一个知识点换角度出变式题（换场景、换数据、反过来问、改成应用或排障），不要重复原题。
输出：${bankFormat('N', `先写一个提示框：
> [!info] 本次复习：[[到期${ctx.unit}1完整路径]]、[[...]]
> 计划：共 N 题。${ctx.dueList.includes('… 顺延') ? '还有到期复习顺延到下一次（每次最多 ' + ctx.reviewCap + ' 项，最早到期的先做）。' : ''}
`)}`,

  grade: (ctx) => header('批改', ctx) + `${ctx.kind === '费曼' ? '' : `【当前待批改单题切片（第 ${ctx.qno} 题）——请只针对这一题判分，严禁把其他题的回答或把握度串到本题】
"""
${ctx.questionSlice || '（见下方全文最后一题）'}
"""
- 本题我的自评把握度：${ctx.confidence ? `${ctx.confidence}/5` : '未标注'}（以这里脚本传入的值为唯一依据，不要从其他题推断）
- 本题预设【得分点】（判分的唯一标尺）：
${ctx.rubric ? ctx.rubric : '（无单独得分点文件：请仅按题干直接提问的 1～2 个核心要点判分，题干未直接问到的延伸背景绝不扣分）'}

`}测验文件 ${ctx.filePath} 完整上文参考（不要修改这个测验文件，你的输出会被脚本放到第 ${ctx.qno} 题我的回答下面）：
"""
${ctx.content}
"""

${ctx.kind === '费曼' ? ACTIONS_FEYNMAN(ctx) : `请批改第 ${ctx.qno} 题最后一次「**我的回答…**」下面的内容。回答可能带着脚本生成的模板：1. 2. 等序号对应题目里的同号小问，序号下面的代码块是那一小问的命令，「说明：」后面是解释；「命令：」代码块是题干要的命令；空着表示没答。
${ctx.answerKind === 'stuck' && ctx.stuckParts && ctx.stuckParts.length ? `第 ${ctx.stuckParts.join('、')} 小问我只写了「?」「不会」「卡住了」之类，其他小问写了回答。这次先不判对错，也不要用 success / warning / failure 提示框：
- 用 \`> [!tip] 💡 提示\` 提示框，对卡住的小问各给一句方向性提示（不给答案，我还没写思路的，先请我写出现在的想法）；
- 对已经写了的小问，只用一句话说「方向对 / 有问题，再想想 X」，不给答案；
输出最后单独一行写：**我的回答（补充）：**` : ctx.answerKind === 'stuck' ? `我写的是「卡住了 / 不会 / 看答案」之类：
- 还没写任何思路 → 请我先写出现在的思路（哪怕不完整），给一句方向性的引导；
- 已经写了思路 → 给下一级提示（第一次给方向，第二次给关键步骤）；
- 只有我明确写「看答案」时才给完整答案（这道题判为 ❌）。
输出最后单独一行写：**我的回答（补充）：**` : ctx.answerKind === 'end' ? '我写了「结束」，要提前结束测验：不再批改，直接按下面的「结束时」处理。' : `严格对照上方【得分点】输出判定提示框：
- **全部得分点核心意思答对**（允许用自己的大白话同义表达，命令可执行且语义等价）→ **必须判 \`> [!success] ✅ 正确\`**；禁止因为没主动展开题干未问的延伸机制而降为 ⚠️！
- **命中部分得分点，或命令主体选对但漏了影响执行的关键参数** → 判 \`> [!warning] ⚠️ 部分正确\`；
- **核心得分点答错、因果相反或命令完全不可用** → 判 \`> [!failure] ❌ 不正确\`（只有本题自评把握 ≥4 且判 ❌ 时，才点明「高把握错误」）。
反馈格式与字数硬约束（整题反馈控制在 **150～250 字** 以内，简明直接，禁止写长篇大论）：
1. 直接指出哪些得分点答对了、哪一环出错或遗漏（标注错误类型：事实错误 / 概念混淆 / 因果推理错误 / 前提遗漏 / 知识迁移错误，并给出一句正确写法/思考路径）；我若有合理的不同解释，先说明成立条件，不机械判错。
2. 得分点之外若有一句值得提醒的延伸细节，单独放在提示框最后一行 \`> 💡 补充：……\`，**绝不影响判定档位**。
${ctx.hasNext ? '下一题脚本已经展示给我了，测验还没结束：你只输出这道题的反馈，不要出新题，不要写「测验总结」，不要修改任何文件，也不要输出 STATUS 行。' : `题库里已经没有预先出好的题了：
- 如果这次测验已答题数还不够（读后测验约 ${S.quizQuestions} 题；复习按文件开头的计划），在反馈后空一行，再出一道新题，格式：
${QUESTION_FORMAT}
  （新题最后一行必须是单独的「**我的回答：**」，后面什么都不写；不要让我标把握，脚本会问。）
- 否则在反馈后按下面的「结束时」处理。`}`}
${ctx.hasNext || ctx.kind === '费曼' || ctx.answerKind === 'stuck' ? (ctx.answerKind === 'stuck' && ctx.kind !== '费曼' ? '\n这道题还没答完（我只是要提示），测验没有结束：不要写「测验总结」，不要出新题，也不要输出 STATUS 行。' : '') : `
结束时（只输出，不要修改任何文件；得分、复习日期、进度表、章节笔记、卡片文件都由脚本根据每题的判定自动写入，你不要写得分和日期）：
【进度.md 现有的待巩固薄弱点（请先逐条对照，用于语义去重与核销）】
${ctx.existingWeakText || '（当前没有待巩固薄弱点）'}

在这道题的反馈后面单独输出下面这几段（小标题一字不改，每条一行，以 - 开头；没有就写「- 无」）：
## 测验总结
### 暴露的薄弱点
- 只针对本次判为 ❌ 或 ⚠️ 的题提炼，**每道非 ✅ 题最多 1 条**；必须写成**概念/机制级规律**（例如「sudoers.d 片段语法错误同样会导致全局 sudo 锁死」），严禁写「第 2 题没写出某某词」；**凡与上方【现有的待巩固薄弱点】属于同一知识点的，严禁重复输出**（全部答 ✅ 或均已存在时写「- 无」；高把握且判 ❌ 的末尾标「（高把握错误）」）
### 已巩固
- 上方【现有的待巩固薄弱点】中，本次测验已经真正答对掌握的条目：原样照抄该条开头的 20 个字以上（没有就写「- 无」）
### 卡片草稿
- 只为上面「暴露的薄弱点」里**本次新增**的每一条各写 1 张：问题::核心答案 ||| 详细讲解（问题只问一个可迁移的底层知识点、命令选项语义或实操技巧，严禁写成「第 NN 课实操任务 X 易错点是什么 / 忘了删 TODO / 缺某输出行」这类作业流水账；换一台服务器依然成立的真知识才配制卡；不能换行，不要加标签；暴露的薄弱点为「- 无」时这里也写「- 无」）
最后一行单独写：STATUS: 已完成`}`}`,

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

  roundBoost: (ctx) => header(`开启第 ${ctx.nextRound} 轮靶向补强`, ctx) + `目标章节：${ctx.filePath}（当前已完成第 ${ctx.curRound} 轮，本次生成第 ${ctx.nextRound} 轮靶向补强）。
下面是脚本从「进度.md 薄弱点」「实操验收失败记录」「问答/ 划线提问」「低 ease 难记卡片」四个源头自动聚合出的本课历史短板档案：
"""
${ctx.weaknessReport}
"""
请严格按以下要求修改 ${ctx.filePath}（只改这一个文件，不要碰「进度.md」的表格行，也不要删除或改写我手写的「我的猜测」「我的实操记录」「我的总结」与原始「## 讲义」）：
1. 把文件顶部 frontmatter 的 \`round\` 更新为 ${ctx.nextRound}（如果没有 \`round\` 字段就补上 \`round: ${ctx.nextRound}\`）。
2. 在 \`## 讲义\` 这一行**正上方**插入一个独立专节：\`## 🔁 第 ${ctx.nextRound} 轮靶向补强（${ctx.today}）\`，内容包含：
   - **本轮诊断清单**：逐条列出上面聚合出的真实短板（若历史 0 错题，则明确写「第 1 轮表现扎实，本轮升级为面试深挖与生产边界强化」）；
   - **逐个短板换角度深挖**：严禁照抄旧讲义！用全新的生活类比、底层因果链、3～8 行正反对比最小命令（命令块与预期输出块严格分开写）与易错边界把每个短板彻底打穿；
   - **本轮靶向自测（2～3 题）**：每题放在默认折叠的 \`> [!question]- ⏸ 第 ${ctx.nextRound} 轮校验\` 框内，专门狙击旧错点。
3. 如果本轮有新提炼的关键知识点，在 \`卡片/待审.md\` 末尾追加 1～3 张新卡片，**必须使用双段格式 \`问题::简短核心答案 ||| 详细因果讲解\`**。
4. 在 \`进度.md\` 的「## 学习日志」末尾追加一行：\`- ${ctx.today} · 开启 [[${ctx.filePath.replace(/\.md$/, '')}]] 第 ${ctx.nextRound} 轮靶向补强\`。
输出：简明列出本轮攻克的薄弱点清单，最后一行单独写：
OPEN: ${ctx.filePath.replace(ctx.projectDir ? ctx.projectDir + '/' : '', '')}`,

  message: (ctx) => header('给 AI 留言', ctx) + `我的留言：
"""
${ctx.message}
"""
按我的留言执行（可以修改本项目里的文件，但遵守 CLAUDE.md 的核心原则和编辑规则；涉及删除或大改我写的内容时不要执行，在输出里说明原因并让我确认）。
【重要防膨胀规则】：如果我的留言是在询问某次实操报错、粘贴失误或一次性环境事故，需要把排查结论/防坑提醒补进章节笔记时，**必须归档到该课的「## 排障与扩展附录」（默认折叠的 \`> [!warning]-\` 框）内**，严禁把大段事故警告直接插进「## 讲义」正文开头打断概念阅读主线（除非讲义正文原本存在事实性错误需要直接订正）。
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

// AI 失败时，学习者先怎么继续（不需要修工具）
const FALLBACK = {
  next: (c) => c.skill ? '打开路线图，按这一课的「一句话目标」先自己查资料、动手试，晚点再生成讲义' : '直接打开原文读这一章，读前先自己写 3 个问题',
  review: () => '先把「我的总结」再看一遍、补充完整，稍后再提交',
  recall: () => '合上笔记，口头说出到期那几课的 3 个要点，再翻笔记对照',
  today: () => '看进度表：有没做完的测验就先做，然后到期复习，再继续正在学的那一课',
  resume: () => '打开进度表，找到状态是「读前」的那一课接着学',
  roadmap: () => '稍后再生成；可以先读参考书目录，想想自己最想先学哪部分',
  sync: () => '下次再同步，划线提问的记录都在 问答/ 里，不会丢',
  map: () => '暂时不用知识地图',
  message: () => '稍后再留言一次',
  scoutRefs: () => '可直接手工编辑 资料/参考/清单.json 后运行「仅运行本地抓取脚本（0 Token）」，或晚点再探路',
  blueprint: () => '可以先看 资料/ 下各书的 目录.md，自己决定精读哪些章',
  bilingual: () => '可稍后按 Ctrl+Shift+S →「⋯ 更多 → 🌐 生成本章中英对照」重试',
  skimReview: () => '略读收获已写在笔记里，可直接在 进度.md 把这章改成「已略读」',
};
const LABELS = { today: '排今日计划', roadmap: '生成路线图', next: '准备新一课', review: '检查总结', grade: '批改',
  recall: '准备复习', resume: '整理上次的进度', sync: '同步提问', map: '更新知识地图', message: '处理留言', scoutRefs: '模块探路寻源',
  blueprint: '生成阅读蓝图', bilingual: '生成本章中英对照', skimReview: '核对略读收获', roundBoost: '生成第N轮靶向补强' };

// ---------- 离线双轨参考资料：按课确定性喂料 + 本地 0-Token 抓取（v3.12.0） ----------
const REF_DIR_REL = '资料/参考';
const REF_MANIFEST_REL = '资料/参考/清单.json';
const REF_INDEX_REL = '资料/参考/目录.md';
const safeRefId = (raw) => String(raw || '').trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-{2,}/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 64) || 'untitled';
const normLessonNo = (x) => (/^\d+$/.test(String(x || '').trim()) ? String(Number(x)).padStart(2, '0') : String(x || '').trim());

async function readRefManifest(app, projectDir) {
  const p = projectDir ? `${projectDir}/${REF_MANIFEST_REL}` : REF_MANIFEST_REL;
  try {
    const raw = await app.vault.adapter.read(p);
    const obj = JSON.parse(String(raw || '').replace(/^\uFEFF/, ''));
    return Array.isArray(obj && obj.items) ? obj.items : [];
  } catch (_) { return []; }
}

/** 脚本级确定性解析：为当前课号筛选本地已落盘的 资料/参考/ref-*.md，拼出防错位注入提示块。 */
async function loadBoundRefs(app, projectDir, unitNo) {
  if (unitNo === null || unitNo === undefined) return '';
  const items = await readRefManifest(app, projectDir);
  if (!items.length) return '';
  const target = normLessonNo(unitNo);
  const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
  const base = app.vault.adapter.getBasePath ? app.vault.adapter.getBasePath() : '';
  const matched = [];
  for (const it of items) {
    const ls = (Array.isArray(it.lessons) ? it.lessons : []).map(normLessonNo);
    if (!ls.includes(target)) continue;
    const rid = safeRefId(it.id || it.title);
    const refRel = `${REF_DIR_REL}/ref-${rid}.md`;
    const vaultRel = rel(refRel);
    let sizeBytes = 0;
    try {
      const full = base ? path.join(base, vaultRel) : '';
      if (full && fs.existsSync(full)) sizeBytes = fs.statSync(full).size;
      else if (await app.vault.adapter.exists(vaultRel)) {
        const st = await app.vault.adapter.stat(vaultRel).catch(() => null);
        sizeBytes = (st && st.size) || 1024;
      } else continue;
    } catch (_) { continue; }
    const kb = Math.round((sizeBytes / 1024) * 10) / 10;
    const isFact = /^(fact|official|事实源|事实|轨a|a)$/i.test(String(it.track || ''));
    const kws = Array.isArray(it.keywords) ? it.keywords.filter(Boolean).slice(0, 6) : [];
    const readHint = kb > 25
      ? `大手册（${kb} KB）：严禁整篇通读撑爆上下文，请只按关键词${kws.length ? `（${kws.join(' / ')}）` : ''}检索并读取相关段落`
      : `${kb} KB，全文可读`;
    matched.push(`- [${isFact ? '轨A·事实裁决源' : '轨B·教学与实践源'}] \`${refRel}\`（${readHint}）— ${it.title || rid}${it.why ? `；用途：${it.why}` : ''}`);
  }
  if (!matched.length) return '';
  return [
    `【本课（第 ${target} 课）已备好的离线双轨参考原文——由脚本按 清单.json 确定性匹配，请直接读取以下本地文件，默认无需重复联网盲搜】`,
    ...matched,
    `（完整双轨索引见 \`${REF_INDEX_REL}\`；若某篇为轨 B 教学源，只借直觉、因果与防坑骨架，严禁突破本项目 准备.md / 路线图.md / check.sh 约束）`,
  ].join('\n');
}

async function summarizeLocalRefs(app, projectDir, unitNo) {
  const items = await readRefManifest(app, projectDir);
  if (!items.length) return '';
  const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
  let cached = 0, cur = 0;
  const target = unitNo !== null && unitNo !== undefined ? normLessonNo(unitNo) : '';
  for (const it of items) {
    const rid = safeRefId(it.id || it.title);
    if (await app.vault.adapter.exists(rel(`${REF_DIR_REL}/ref-${rid}.md`))) {
      cached++;
      if (target && (Array.isArray(it.lessons) ? it.lessons : []).map(normLessonNo).includes(target)) cur++;
    }
  }
  const idx = rel('资料/参考/目录');
  return `已离线缓存 ${cached}/${items.length} 篇${target ? `（下一课第 ${target} 课已绑定 ${cur} 篇）` : ''} · [[${idx}]]`;
}

function parseRoadmapModules(roadmapText) {
  const text = String(roadmapText || '').replace(/\r/g, '');
  const heads = [...text.matchAll(/^##\s+((?:模块|里程碑)[^\n]+)$/gm)];
  return heads.map((h, i) => {
    const start = h.index;
    const end = i + 1 < heads.length ? heads[i + 1].index : text.length;
    const sec = text.slice(start, end).trim();
    const lessons = [...sec.matchAll(/^\|\s*(\d{2})\s*\|/gm)].map((m) => m[1]);
    return { title: h[1].trim(), section: sec, lessons };
  });
}

function findPythonForRefs() {
  if (process.platform === 'win32') {
    const py312 = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Python', 'Python312', 'python.exe') : '';
    if (py312 && fs.existsSync(py312)) return { cmd: py312, preArgs: [] };
    if (fs.existsSync('C:\\Windows\\py.exe')) return { cmd: 'C:\\Windows\\py.exe', preArgs: ['-3.12'] };
  }
  return { cmd: 'python', preArgs: [] };
}

async function runFetchRefs(app, Notice, ctx, opts = {}) {
  const vaultBase = app.vault.adapter.getBasePath();
  const tpl = app.plugins && app.plugins.plugins && app.plugins.plugins['templater-obsidian'];
  const folder = (tpl && tpl.settings && tpl.settings.user_scripts_folder) || 'Scripts';
  const scriptPath = path.join(vaultBase, folder, 'fetch_refs.py');
  if (!fs.existsSync(scriptPath)) {
    new Notice(`找不到本地抓取脚本 ${folder}/fetch_refs.py，请先运行套件 install.ps1`, 10000);
    return null;
  }
  const rel = (p) => (ctx.projectDir ? `${ctx.projectDir}/${p}` : p);
  if (!(await app.vault.adapter.exists(rel(REF_MANIFEST_REL)))) {
    new Notice(`还没有 ${REF_MANIFEST_REL}，请先运行「🧭 为某模块探路寻源」生成清单`, 10000);
    return null;
  }
  const py = findPythonForRefs();
  const args = [...py.preArgs, scriptPath, '--vault', vaultBase, '--project', path.join(vaultBase, ctx.projectDir || '')];
  if (opts.module) args.push('--module', opts.module);
  if (opts.force) args.push('--force');
  new Notice('⬇️ 正在运行本地 0-Token 三引擎抓取与质量体检…', 5000);
  const res = await new Promise((resolve) => {
    let stdout = '', stderr = '', done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    let child;
    try { child = spawn(py.cmd, args, { cwd: vaultBase, windowsHide: true }); } catch (e) { finish({ code: -1, stdout: '', stderr: e.message }); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch (_) {} finish({ code: -1, stdout, stderr: stderr + '\n超过 5 分钟未完成，已停止' }); }, 300000);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { clearTimeout(timer); finish({ code: -1, stdout, stderr: e.message }); });
    child.on('close', (code) => { clearTimeout(timer); finish({ code, stdout, stderr }); });
  });
  const m = res.stdout.match(/FETCH_REFS_JSON:(\{.*\})/);
  let summary = null;
  if (m) { try { summary = JSON.parse(m[1]); } catch (_) {} }
  if (!summary && res.code !== 0) {
    const errText = (res.stderr || res.stdout || `退出码 ${res.code}`).trim().slice(0, 300);
    await logIssue(app, ctx, '本地抓取参考资料（0 Token）', errText, '检查 Python 3.12 依赖或稍后重试');
    new Notice(`⚠️ 本地抓取失败（已记进待修清单）：${errText.slice(0, 140)}`, 12000);
    return null;
  }
  const s = summary || { ok: 0, skipped: 0, warn: 0, failed: 0, index_rel: rel(REF_INDEX_REL) };
  const msg = `✅ 本地 0-Token 抓取与体检完成：新抓 ${s.ok} 篇、跳过已缓存 ${s.skipped} 篇${s.warn ? `、⚠️ 黄牌提醒 ${s.warn} 篇` : ''}${s.failed ? `、❌ 失败 ${s.failed} 篇` : ''}。已打开 资料/参考/目录.md`;
  new Notice(msg, 12000);
  await log(app, ctx, '本地抓取参考资料（0 Token）', `${msg}\n\n目录：[[${String(s.index_rel || rel(REF_INDEX_REL)).replace(/\.md$/, '')}]]`);
  const idxFile = app.vault.getAbstractFileByPath(s.index_rel || rel(REF_INDEX_REL));
  if (idxFile) await app.workspace.getLeaf(true).openFile(idxFile);
  return s;
}

async function refsMenu(tp, app, Notice, ctx, perform) {
  const rel = (p) => (ctx.projectDir ? `${ctx.projectDir}/${p}` : p);
  const scout = AI.resolveScoutSettings ? AI.resolveScoutSettings(S) : { settings: S, model: '', nativeSearch: true, autoSwitched: false, label: S.ai };
  const badge = scout.nativeSearch ? '✅ 原生实时搜索' : '⚠️ 无原生搜索索引';
  const modelTag = scout.model ? ` · ${scout.model}` : '';
  const items = [
    [`🧭 为某模块探路寻源并离线抓取（${scout.label}${modelTag} [${badge}] → 0-Token 抓取）`, 'scout'],
    ['⬇️ 仅运行本地抓取脚本（0 Token，按 清单.json 更新离线原文与体检目录）', 'fetch'],
    ['🔄 强制重抓全部已登记资料（0 Token，覆盖已有 ref-*.md）', 'force'],
    ['📖 打开参考资料目录（资料/参考/目录.md）', 'openIndex'],
    ['📝 编辑参考清单（资料/参考/清单.json）', 'openManifest'],
  ];
  const choice = await tp.system.suggester(items.map((x) => x[0]), items.map((x) => x[1]), false, '离线双轨参考资料（Esc 取消）');
  if (!choice) return;
  if (choice === 'openIndex') {
    const f = app.vault.getAbstractFileByPath(rel(REF_INDEX_REL));
    if (f) await app.workspace.getLeaf(true).openFile(f);
    else new Notice('还没有 资料/参考/目录.md，先选第一项探路寻源并抓取', 8000);
    return;
  }
  if (choice === 'openManifest') {
    const f = app.vault.getAbstractFileByPath(rel(REF_MANIFEST_REL));
    if (f) await app.workspace.getLeaf(true).openFile(f);
    else new Notice('还没有 资料/参考/清单.json，先选第一项生成清单', 8000);
    return;
  }
  if (choice === 'fetch' || choice === 'force') {
    await runFetchRefs(app, Notice, ctx, { force: choice === 'force' });
    return;
  }
  if (!scout.nativeSearch) {
    const go = await tp.system.suggester(
      ['↩️ 先去 学习设置.md 配置 寻源后端（推荐 agy 或 claude）', '➡️ 我知道当前后端无原生搜索，仍继续生成清单（后续由本地脚本验真）'],
      ['cancel', 'go'], false, `当前寻源后端 ${scout.label} 没有原生实时搜索索引，容易出现旧链接`,
    );
    if (go !== 'go') return;
  }
  const roadmap = await app.vault.adapter.read(rel('路线图.md')).catch(() => '');
  const mods = parseRoadmapModules(roadmap);
  let targetModule = '', moduleSection = '';
  if (mods.length) {
    const progress = await app.vault.adapter.read(rel('进度.md')).catch(() => '');
    const rows = parseProgressRows(progress);
    const nextRow = rows.find((r) => r.status === '未开始' && r.no !== null);
    const nextStr = nextRow ? String(nextRow.no).padStart(2, '0') : '';
    const ordered = [...mods].sort((a, b) => (b.lessons.includes(nextStr) ? 1 : 0) - (a.lessons.includes(nextStr) ? 1 : 0));
    const picked = await tp.system.suggester(
      ordered.map((m) => `${m.lessons.includes(nextStr) ? '⭐ ' : ''}${m.title}${m.lessons.length ? `（第 ${m.lessons[0]}～${m.lessons[m.lessons.length - 1]} 课）` : ''}`),
      ordered, false, '为哪个模块探路寻源？',
    );
    if (!picked) return;
    targetModule = picked.title;
    moduleSection = picked.section;
  } else {
    const mName = await tp.system.prompt('要为哪个主题/模块探路寻源？（例如：模块二 磁盘与进程）', '');
    if (!mName || !mName.trim()) return;
    targetModule = mName.trim();
  }
  return perform('scoutRefs', null, { targetModule, moduleSection });
}

// ---------- ▶ 继续学习：脚本判断下一步，学习者只管学 ----------
// 顺序就是学习流程的依赖关系：准备 → 路线图 / 导入 → （隔太久先接上）→ 没做完的测验 → 到期复习 → 正在学的那一课 → 新的一课。
// 能替你做的自动做（建 准备.md、生成路线图、跑环境探测），只有必须你亲自做的事才停下来，而且一次只说一件。
async function collectBookStats(app, projectDir) {
  const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
  const files = app.vault.getMarkdownFiles()
    .filter((f) => f.path.startsWith(rel('资料/')) && !f.path.startsWith(rel('资料/参考/')) && f.basename !== '目录' && !f.basename.endsWith('-双语'))
    .sort((a, b) => a.path.localeCompare(b.path, 'zh-CN'));
  if (!files.length) return '';
  const lines = ['| 章节文件 | 字数 | 小节(##)数 |', '|---|---|---|'];
  for (const f of files) {
    const t = await app.vault.cachedRead(f).catch(() => '');
    const h2 = (t.match(/^##\s+/gm) || []).length;
    const chars = t.replace(/^---[\s\S]*?---\r?\n/, '').replace(/\s+/g, '').length;
    lines.push(`| ${f.path} | ${chars} | ${h2} |`);
  }
  return lines.join('\n');
}

async function gatherInfo(app, ctx, filePath) {
  const { projectDir, skill, today } = ctx;
  const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
  const progress = await app.vault.adapter.read(rel('进度.md')).catch(() => '');
  const rows = parseProgressRows(progress);
  const blueprintMd = !skill ? await app.vault.adapter.read(rel('阅读蓝图.md')).catch(() => '') : '';
  const blueprint = !skill ? parseBlueprintRows(blueprintMd) : {};
  const hasBlueprint = Object.keys(blueprint).length > 0;
  const md = app.vault.getMarkdownFiles();
  const quizzes = md.filter((f) => f.path.startsWith(rel('测验/'))).filter((f) => {
    const fm = (app.metadataCache.getFileCache(f) || {}).frontmatter || {};
    return fm.type === '测验' && fm.status === '进行中';
  }).sort((a, b) => ((b.stat && b.stat.mtime) || 0) - ((a.stat && a.stat.mtime) || 0));
  let books = [];
  try { books = ((await app.vault.adapter.list(rel('资料/原书'))).files || []).map((f) => f.split('/').pop()).filter((f) => /\.(epub|pdf)$/i.test(f)); } catch (_) {}
  const openNo = (String(filePath || '').startsWith(rel('章节/')) && (String(filePath).split('/').pop().match(/^(\d+)/) || [])[1]) || null;
  const reading = rows.filter((r) => r.status === '读前' && r.no !== null);
  const cur = reading.find((r) => openNo && r.no === Number(openNo)) || reading[0] || null;
  let current = null;
  if (cur) {
    const nn = String(cur.no).padStart(2, '0');
    const note = md.find((f) => f.path.startsWith(rel('章节/')) && f.basename.startsWith(nn + '-')) || null;
    current = {
      no: cur.no, note, plan: blueprint[cur.no] ? blueprint[cur.no].plan : '精读',
      summary: note ? summaryWritten(await app.vault.cachedRead(note)) : false,
      check: skill ? await checkResultOf(app, projectDir, cur.no) : { hasScript: false },
    };
  }
  const next = rows.find((r) => r.status === '未开始' && r.no !== null);
  const feynmanDoneStage = (progress.match(/阶段费曼/g) || []).length;
  return {
    prep: ctx.prep, skill, rows, due: dueReviews(progress, today), gapDays: ctx.gapDays || 0, resumeDays: S.resumeDays, reviewCap: S.reviewCap,
    todayHead: (await app.vault.adapter.read(rel('今日.md')).catch(() => '')).split('\n')[0], today, quizzes, books,
    hasRoadmap: await app.vault.adapter.exists(rel('路线图.md')),
    blueprint, hasBlueprint,
    feynmanDoneStage,
    current, nextNo: next ? next.no : (rows.length ? null : 1),
    nextPlan: next && blueprint[next.no] ? blueprint[next.no].plan : '精读',
    cards: { ...(await cardCounts(app, projectDir, ctx.name, today).catch(() => ({ drafts: 0, due: 0, total: 0 }))), seen: cardsSeen(projectDir, today) },
  };
}

async function setPrepField(app, ctx, key, value) {
  const f = await openPrep(app, ctx.projectDir, ctx.skill, ctx.name);
  await app.fileManager.processFrontMatter(f, (o) => { o[key] = value; });
  ctx.prep = await readPrep(app, ctx.projectDir);
  ctx.prep.fm[key] = value;   // 元数据缓存可能还没刷新
}
async function tickPrepItem(app, ctx, item, mark) {
  const f = app.vault.getAbstractFileByPath(ctx.prep.path);
  if (!f) return;
  await app.vault.process(f, (c) => c.split('\n').map((l) => {
    const m = l.match(/^(\s*[-*]\s+\[)( )(\]\s+)(.+)$/);
    if (!m || m[4].trim() !== item.text) return l;
    return mark === 'done' ? `${m[1]}x${m[3]}${m[4]}` : `${m[1]} ${m[3]}${m[4]} · 可选`;
  }).join('\n'));
}

// 今天已经审过 / 刷过卡片（点了「结束」也算），「继续学习」就不再把它排在前面，免得卡住
const cardsSeen = (projectDir, today) => ((window.__studyCardsSeen || {})[`${projectDir}|${today}`]) || {};
function markCardsSeen(projectDir, today, which) {
  window.__studyCardsSeen = window.__studyCardsSeen || {};
  const k = `${projectDir}|${today}`;
  window.__studyCardsSeen[k] = { ...(window.__studyCardsSeen[k] || {}), [which]: true };
}

// 按 decideNext 的结论做下一步；需要你做的事只说一件
async function continueLearning(tp, app, Notice, ctx, perform) {
  for (let guard = 0; guard < 6; guard++) {
    const info = await gatherInfo(app, ctx, ctx.filePath);
    const d = decideNext(info);
    const rel = (p) => (ctx.projectDir ? `${ctx.projectDir}/${p}` : p);
    switch (d.kind) {
      case 'prepCreate': await openPrep(app, ctx.projectDir, ctx.skill, ctx.name); ctx.prep = await readPrep(app, ctx.projectDir); continue;
      case 'prepEnv': {
        const v = await tp.system.prompt(`在哪台机器上动手练习？（例如「阿里云 Ubuntu 服务器」「本机 WSL」；${ctx.skill ? '' : '纯读书、'}不需要动手就填「无」）`, ctx.skill ? '' : '无');
        if (!v || !v.trim()) return;
        await setPrepField(app, ctx, '练习环境', v.trim()); continue;
      }
      case 'prepAccess': {
        const opts = ['云服务器的网页终端（如阿里云 Workbench）', '在 PowerShell 里用 ssh 登录', '本机 WSL 终端', '本机终端（macOS / Linux）', '其他（自己写）'];
        let v = await tp.system.suggester(opts, opts, false, '你怎么进入练习机器的终端？');
        if (!v) return;
        if (v.startsWith('其他')) { v = await tp.system.prompt('怎么进入练习机器的终端？'); if (!v) return; }
        await setPrepField(app, ctx, '访问方式', v.trim());
        if (/WSL/.test(v) && isEmpty(ctx.prep.fm.验收方式)) await setPrepField(app, ctx, '验收方式', 'wsl');
        continue;
      }
      case 'probe': await autoProbe(app, Notice, ctx); return;   // SSH 成功会直接写好；否则等你复制输出
      case 'prepItem': {
        const ans = await tp.system.suggester(['✅ 已经做好了，勾上', '📄 不知道怎么做，打开说明', '⏭ 这项不需要，改成可选'], ['done', 'open', 'optional'], false, d.label);
        if (!ans) return;
        if (ans === 'open') { await openPrep(app, ctx.projectDir, ctx.skill, ctx.name); new Notice(`做完「${d.item.text.replace(/\s*·.*$/, '')}」后，再按「▶ 继续学习」`, 10000); return; }
        await tickPrepItem(app, ctx, d.item, ans); ctx.prep = await readPrep(app, ctx.projectDir); continue;
      }
      case 'roadmap': return perform('roadmap', null, { fromContinue: true });
      case 'blueprint': return perform('blueprint', null, { fromContinue: true });
      case 'skip': {
        const pf = app.vault.getAbstractFileByPath(rel('进度.md'));
        const row = info.rows.find((r) => r.no === d.no);
        if (pf && row) {
          const curProg = await app.vault.read(pf);
          const { text } = settleProgressText(curProg, { kind: '已跳过', chapter: row.link, today: ctx.today });
          await app.vault.modify(pf, text);
          await log(app, ctx, '跳过章节', `[[${row.link}]]（按阅读蓝图自动跳过）`);
          new Notice(`⏭ 第 ${String(d.no).padStart(2, '0')} 章已按阅读蓝图跳过`, 5000);
          continue;
        }
        return;
      }
      case 'skimReview': return perform('skimReview', d.file, { fromContinue: true });
      case 'import': return importBook(tp, app, Notice, ctx.projectDir);
      case 'addBook': {
        const dir = path.join(app.vault.adapter.getBasePath(), rel('资料/原书'));
        try { require('electron').shell.openPath(dir); } catch (_) {}
        new Notice('📘 只差一件事：把书（EPUB 或 PDF）复制到刚打开的「资料/原书」文件夹，然后再按「▶ 继续学习」。导入由 AI 完成：会自动打开终端，你只要右键粘贴、回车。', 15000);
        return;
      }
      case 'resume': return perform('resume', null, { fromContinue: true });
      case 'quiz': await app.workspace.getLeaf(true).openFile(d.file); new Notice('📝 接着答最后一题：写在「我的回答」下面，写完按 Ctrl+Shift+S →「✅ 提交回答」', 8000); return;
      case 'cardAudit': return perform('cardAudit', null, { fromContinue: true });
      case 'cards': return perform('cards', null, { fromContinue: true });
      case 'recall': return perform('recall', null, { fromContinue: true });
      case 'feynmanMilestone': {
        const ans = await tp.system.suggester(
          ['🧠 开始阶段费曼复述（含费曼拓扑白板，约 10 分钟）', '⏭ 本阶段先跳过（不阻塞下一课/章）'],
          ['start', 'skip'], false, d.label,
        );
        if (!ans) return;
        if (ans === 'skip') {
          await appendLearningLog(app, ctx.projectDir, `${ctx.today} · 阶段费曼第 ${d.stage} 阶段（跳过）`);
          new Notice('⏭ 已跳过本阶段费曼，继续推进下一课/章', 4000);
          continue;
        }
        const doneRows = info.rows.filter((r) => /已测验|复习中|已掌握/.test(r.status));
        const lastRow = doneRows[doneRows.length - 1];
        const target = lastRow ? app.vault.getAbstractFileByPath(`${lastRow.link}.md`) : null;
        await appendLearningLog(app, ctx.projectDir, `${ctx.today} · 阶段费曼第 ${d.stage} 阶段（开始）`);
        if (target) return startFeynman(tp, app, Notice, ctx.projectDir, target, ctx.name);
        new Notice('找不到最近已学章节笔记，请在章节笔记内手动触发费曼讲解', 6000);
        return;
      }
      case 'practice': {
        await app.workspace.getLeaf(true).openFile(d.file);
        const detail = d.check && d.check.ran && d.check.pass !== null ? `（验收 ${d.check.pass}/${d.check.total}）` : '';
        const ans = await tp.system.suggester(['🧪 都过了，继续', '📖 还有没过的，回去做'], ['check', 'read'], false, `${d.label}${detail}`);
        if (ans === 'check') return perform('check', d.file, { fromContinue: true });
        new Notice(`📖 验收结果里 ❌ 的项就是还没过的${detail}。讲义末尾有对应任务，做完再回来验收`, 10000); return;
      }
      case 'summary': await app.workspace.getLeaf(true).openFile(d.file); new Notice('✍️ 学完后合上讲义，在「我的总结」里用自己的话写 5 行左右，写完再按「▶ 继续学习」', 10000); return;
      case 'review': return perform('review', d.file, { fromContinue: true });
      case 'next': return perform('next', null, { fromContinue: true });
      default: new Notice(`🎉 ${d.label}。可以「💬 给 AI 留言」加新内容，或者只做到期复习`, 10000); return;
    }
  }
}

// ---------- 自动升级：装好新版本后，旧项目第一次使用时自动升级（每次打开 Obsidian 只检查一次） ----------
async function autoUpgradeAll(app, Notice) {
  if (window.__studyUpgraded === VERSION) return;
  window.__studyUpgraded = VERSION;
  const done = [];
  for (const f of app.vault.getMarkdownFiles().filter((x) => x.name === PROJECT_MARK)) {
    try {
      const c = await app.vault.read(f);
      if (!/学习工作流 v\d/.test(c) || c.includes(`学习工作流 ${VERSION}`)) continue;
      const dir = f.parent ? f.parent.path : '';
      await upgradeProject(app, Notice, dir === '/' ? '' : dir, c, isSkillMode(c), true);
      done.push(dir.split('/').pop());
    } catch (e) { await logIssue(app, { projectDir: f.parent && f.parent.path }, '自动升级项目', e, '旧版说明书继续能用'); }
  }
  if (done.length) new Notice(`🔧 已自动把 ${done.join('、')} 升级到 ${VERSION}（旧说明书备份在各项目的 CLAUDE.旧版备份.txt）`, 8000);
}

// ---------- 主流程 ----------
async function study(tp, presetAction) {
  const app = tp.app || window.app;
  const { Notice, MarkdownView } = tp.obsidian;
  const selection = tp.file.selection ? tp.file.selection() || '' : '';
  window.__studyBusy = window.__studyBusy || new Set();
  try { await loadSettings(app); } catch (e) { new Notice('❌ 读取设置或 Scripts/lib_ai.js 失败：' + e.message, 12000); return selection; }
  try { await autoUpgradeAll(app, Notice); } catch (_) {}

  const view = app.workspace.getActiveViewOfType(MarkdownView);
  if (view && view.save) { try { await view.save(); } catch (_) {} }

  const active = tp.config && tp.config.target_file ? tp.config.target_file : app.workspace.getActiveFile();
  const folder = active && active.parent ? active.parent.path : '';
  let projectDir = findProjectDir(app, folder);
  // 当前笔记不在任何项目里（例如打开的是学习设置、使用说明）：接着上次的项目
  let viaLast = false;
  if (projectDir === null && S.lastProject && app.vault.getAbstractFileByPath(`${S.lastProject}/${PROJECT_MARK}`)) { projectDir = String(S.lastProject); viaLast = true; }
  else if (projectDir && projectDir !== S.lastProject) await saveLastProject(app, projectDir).catch(() => {});
  const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
  const claudeMd = projectDir !== null ? await app.vault.adapter.read(rel('CLAUDE.md')).catch(() => '') : '';
  const skill = isSkillMode(claudeMd);
  const name = (claudeMd.match(/^# 学习项目：(.+)$/m) || [])[1] || (projectDir || '').split('/').pop();
  const today = tp.date.now('YYYY-MM-DD');
  const fmOf = (f) => (f && app.metadataCache.getFileCache(f) || {}).frontmatter || {};
  const isChapterFile = (f) => !!f && (fmOf(f).type === '章节' || (projectDir !== null && f.path.startsWith(rel('章节/'))));

  // 项目的 准备.md：环境档案覆盖全局的验收设置，并给 AI 一行环境说明
  let prep = { exists: false, fm: {}, items: [] };
  let ready = { blocks: [], warns: [] };
  let progress = '', lastDate = null, gapDays = 0, due = [];
  if (projectDir !== null) {
    try {
      progress = await app.vault.adapter.read(rel('进度.md')).catch(() => '');
      const quizNames = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(rel('测验/'))).map((f) => f.basename);
      lastDate = lastStudyDate(progress, quizNames, today);
      gapDays = lastDate ? daysBetween(lastDate, today) : 0;
      due = dueReviews(progress, today);
      prep = await readPrep(app, projectDir);
      if (!isEmpty(prep.fm.验收方式)) S.checkMode = normCheckMode(prep.fm.验收方式);
      if (!isEmpty(prep.fm.SSH主机)) S.sshHost = String(prep.fm.SSH主机).trim();
      S.checkShell = /^(bash|sh|dash|zsh|ksh|ash)$/.test(String(prep.fm.验收解释器 || '').trim()) ? String(prep.fm.验收解释器).trim() : 'bash';
      ready = await readiness(app, { projectDir, skill, filePath: active ? active.path : '', prep }, 'next', { today, gapDays });
    } catch (e) { await logIssue(app, { projectDir, today }, '读取项目状态', e, '照常显示菜单'); }
  }
  const bookMeta = skill ? { bookProfile: 'humanities', sourceLang: '', readingLang: 'zh', needsBilingual: false } : getBookMeta(claudeMd);
  const baseCtx = {
    today, projectDir, skill, unit: skill ? '课' : '章', name, prep, envLine: projectDir !== null ? envLine(prep) : '', gapDays, lastDate, bookMeta,
    kindHint: skill ? '；技能模式要包含命令题和排障场景题（例如「服务启动失败，你会依次检查什么？」）' : '',
  };

  // 执行一个动作。file = 这个动作针对的笔记（继续学习会把它换成正在学的那一课）
  const perform = async (action, target, opt = {}) => {
    const file = target || active;
    const filePath = file ? file.path : '';
    const fm = fmOf(file);
    const isChapter = isChapterFile(file);
    const ctx = { ...baseCtx, filePath };
    if (projectDir !== null && opt.fromContinue !== undefined) { ctx.prep = await readPrep(app, projectDir); ctx.envLine = envLine(ctx.prep); }
    if (action === 'continue') return continueLearning(tp, app, Notice, ctx, perform);
    if (action === 'session') {
      window.__studySession = { projectDir, left: 3, started: Date.now() };
      new Notice('⏱ 学习会话开始：会自动推进 3 步，遇到要你动手（写总结、答题、实操）的步骤会停', 6000);
      return perform('continue');
    }
    if (action === 'sessionEnd') { window.__studySession = null; new Notice('⏹ 学习会话已结束', 4000); return; }
    if (action === 'more') {
      const more = [];
      if (isChapter && skill && S.checkMode !== 'none') { more.push([CHECK_LABEL[S.checkMode](S), 'check']); if (S.checkMode !== 'wsl') more.push(['📥 手动粘贴验收结果（自动写回没成功时用）', 'checkPaste']); }
      if (isChapter) more.push(['📝 总结写好了 → 检查并开始测验', 'review'], ['🎓 费曼讲解（可选：讲给新手听，AI 追问 3 次）', 'feynman']);
      const cc = await cardCounts(app, projectDir, name, today).catch(() => ({ drafts: 0, due: 0, total: 0 }));
      const skippedRevs = parseSkippedReviews(progress);
      if (isChapter) {
        const curRound = Number(fm.round) || 1;
        more.push([`🔄 开启本课第 ${curRound + 1} 轮靶向补强（按历史错题扩充讲义）`, 'roundBoost']);
      }
      more.push(['▶️ 开始新一课 / 新一章（跳过「继续学习」的判断）', 'next'], ['🔁 今日复习', 'recall']);
      if (skippedRevs.length) more.push([`⏭ 补做跳过的复习（${skippedRevs.length} 项待补，有空再做）`, 'recallSkipped']);
      more.push(
        [`🃏 刷卡片（${cc.due} 张到期 / 共 ${cc.total} 张）`, 'cards'], [`🃏 审卡片（${cc.drafts} 张待审）`, 'cardAudit'],
        ['🧭 接上次的进度', 'resume'], ['🔄 同步划线提问（分析卡点、更新薄弱点）', 'sync'], ['🗺️ 更新知识地图（Canvas）', 'map'], ['🗂️ 重建学习索引（概念词典 / 题目 / 错题本）', 'reindex'],
        ['📋 学习面板（一页看进度）', 'panel'],
        [window.__studySession ? '⏹ 结束学习会话' : '⏱ 学习会话（beta：自动推进 3 步）', window.__studySession ? 'sessionEnd' : 'session'],
        ['🧰 学习准备（环境档案、环境探测、准备清单）', 'prep']);
      if (skill) more.push([await app.vault.adapter.exists(rel('路线图.md')) ? '🧭 重新生成路线图' : '🧭 生成路线图', 'roadmap']);
      if (!skill) more.push([await app.vault.adapter.exists(rel('阅读蓝图.md')) ? '🧭 重新生成阅读蓝图' : '🧭 生成阅读蓝图', 'blueprint']);
      if (!skill && isChapter) more.push(['🌐 生成本章中英对照', 'bilingual']);
      more.push(['📊 打开进度表', 'progress'], [`🔧 重新升级本项目到 ${VERSION}（一般不用，会自动升级）`, 'upgrade'],
        ['📚 模块探路寻源与抓取（按模块备好离线双轨参考资料）', 'refs'],
        ['📥 导入书籍（EPUB / PDF → 按章 Markdown，在终端里完成）', 'import'],
        ['🆕 新建学习项目', 'new'], ['🔀 切换学习项目', 'switch'], ['🩺 体检本项目（进度对不上、批改中断、空标题、表格拆坏）', 'health'], [`💻 打开终端里的 ${AI.terminalName(S)}`, 'terminal'], ['🛠 待修清单（工具问题，有空再处理）', 'fixlist']);
      const a = await tp.system.suggester(more.map((i) => i[0]), more.map((i) => i[1]), false, '更多操作（Esc 取消）');
      return a ? perform(a, target) : undefined;
    }
    if (action === 'terminal') { if (tp.user && tp.user.open_claude) return tp.user.open_claude(tp); new Notice('找不到 open_claude 脚本'); return; }
    if (action === 'fixlist') { await openFixList(app); return; }
    if (action === 'import') return importBook(tp, app, Notice, projectDir);
    if (action === 'refs') return refsMenu(tp, app, Notice, ctx, perform);
    if (action === 'progress') { const p = app.vault.getAbstractFileByPath(rel('进度.md')); if (p) await app.workspace.getLeaf(true).openFile(p); else new Notice('找不到 进度.md'); return; }
    if (action === 'panel') { const f = await writeFile(app, rel('学习面板.md'), await buildPanelMd(app, ctx)); await app.workspace.getLeaf(true).openFile(f); return; }
    if (action === 'scene') {
      const sp = app.plugins && app.plugins.plugins && app.plugins.plugins['study-panel'];
      if (!sp || typeof sp.applySceneLayout !== 'function') {
        new Notice('请先在「设置 → 第三方插件」启用并重载「学习面板（study-panel）」插件', 8000);
        return;
      }
      const picked = await tp.system.suggester(
        ['📖 读书沉浸（收起左栏 + 右侧分屏对照）', '🛠 技能实战（展开双栏 + 学习面板）', '🎯 极简复习（收起双栏，全屏专注）'],
        ['reading', 'skill', 'focus'], false, '选择场景布局（Esc 取消）',
      );
      if (picked) await sp.applySceneLayout(picked);
      return;
    }
    if (action === 'model') return switchAIModel(tp, app, Notice);
    if (action === 'map') { await generateProjectCanvas(app, Notice, ctx, true); return; }
    if (action === 'reindex') { await reindexProject(app, Notice, ctx, false); return; }
    if (action === 'new') return newProject(tp, app, Notice);
    if (action === 'upgrade') return upgradeProject(app, Notice, projectDir, claudeMd, skill);
    if (action === 'cards') { markCardsSeen(projectDir, today, 'review'); return reviewCards(tp, app, Notice, projectDir, name, today); }
    if (action === 'cardAudit') { markCardsSeen(projectDir, today, 'audit'); return auditCards(tp, app, Notice, projectDir, name); }
    if (action === 'feynman') return startFeynman(tp, app, Notice, projectDir, file);
    if (action === 'prep') return prepMenu(tp, app, Notice, ctx);
    if (action === 'health') return healthMenu(tp, app, Notice, ctx, await healthCheck(app, ctx));
    if (action === 'switch') return switchProject(tp, app, Notice);
    if (action === 'check' || action === 'checkPaste') {
      if (!(await gate(tp, app, Notice, ctx, 'check', { silentWarn: true }))) return;
      return action === 'check' ? runCheck(app, Notice, projectDir, file, name, today) : pasteCheckResult(app, Notice, projectDir, file, name, today);
    }
    if (action === 'roundBoost') {
      if (!isChapter) { new Notice('请先打开要进行新一轮靶向补强的章节笔记'); return; }
      const no = (file.basename.match(/^(\d+)/) || [])[1];
      const curRound = Number(fm.round) || 1;
      const checkMd = no ? await app.vault.adapter.read(rel(`实操/${no}-验收结果.md`)).catch(() => '') : '';
      const qaFiles = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(rel('问答/')));
      const qaEntries = [];
      for (const qf of qaFiles) {
        const qfm = fmOf(qf);
        qaEntries.push({ title: qf.basename, source: String(qfm.source || qfm.chapter || '') });
      }
      const deckCards = await readDeckCards(app, cardPaths(projectDir, name)).catch(() => []);
      const w = collectLessonWeakness(no || 0, { lessonTitle: file.basename, progress, checkMd, qaEntries, deckCards });
      const lines = [];
      if (w.weakPoints.length) lines.push('【进度.md 待巩固薄弱点】\n' + w.weakPoints.map((x) => `- ${x.highConf ? '[高把握错误] ' : ''}${x.text}`).join('\n'));
      if (w.failedChecks.length) lines.push('【历史实操验收失败项】\n' + w.failedChecks.map((x) => `- ${x.taskId}（${x.taskDesc}）：${x.hint}`).join('\n'));
      if (w.qaTopics.length) lines.push('【本课划线提问记录】\n' + w.qaTopics.map((x) => `- ${x.title}`).join('\n'));
      if (w.hardCards.length) lines.push('【反复遗忘/难记卡片】\n' + w.hardCards.map((x) => `- ${x.q}（ease=${x.ease}, ivl=${x.ivl}）`).join('\n'));
      ctx.curRound = curRound;
      ctx.nextRound = curRound + 1;
      ctx.weaknessReport = lines.length ? lines.join('\n\n') : '（本课暂无历史错题或薄弱点记录，请按面试高频深挖与生产边界迁移视角生成进阶补强）';
      new Notice(`🔄 正在汇总第 ${no || '?'} 课 ${w.totalSignals} 条历史薄弱信号，生成第 ${ctx.nextRound} 轮靶向补强…`, 6000);
    }
    if (window.__studyBusy.has(projectDir)) { new Notice('⏳ 这个项目上一个请求还在处理，请稍等几秒再试'); return; }

    // 前置检查：前一步没完成就开始后一步，会把错误带下去
    if (action === 'roadmap' && !(await gate(tp, app, Notice, ctx, 'roadmap'))) return;
    if (action === 'next') {
      if (!(await gate(tp, app, Notice, ctx, 'next', { gapDays: opt.fromContinue ? 0 : gapDays }))) return;
      // 预生成课程零覆盖秒开：若目标课笔记已存在且含「## 讲义」，直接置为读前、解锁预备卡片并打开（0 Token）
      if (ctx.unitNo !== null) {
        const nn = String(ctx.unitNo).padStart(2, '0');
        const existing = app.vault.getMarkdownFiles().find((f) => f.path.startsWith(rel('章节/')) && f.basename.startsWith(nn + '-'));
        if (existing) {
          const txt = await app.vault.read(existing);
          if (/^## 讲义\s*$/m.test(txt)) {
            const pf = app.vault.getAbstractFileByPath(rel('进度.md'));
            if (pf) {
              const linkNoExt = existing.path.replace(/\.md$/, '');
              await app.vault.process(pf, (c) => c.split('\n').map((l) => (l.includes(`[[${linkNoExt}]]`) ? l.replace(/\|\s*未开始\s*\|/, '| 读前 |') : l)).join('\n'));
            }
            if ((fmOf(existing).status || '') === '未开始') {
              await app.fileManager.processFrontMatter(existing, (o) => { o.status = '读前'; });
            }
            const unlocked = await unlockPoolCards(app, projectDir, name, ctx.unitNo, today).catch(() => 0);
            await app.workspace.getLeaf(true).openFile(existing);
            new Notice(`📖 第 ${nn} 课已预先生成就位，已切为「读前」并为你打开${unlocked ? `（同步解锁 ${unlocked} 张本课核心卡到待审）` : ''}！`, 9000);
            return;
          }
        }
      }
      ctx.boundRefsText = skill ? await loadBoundRefs(app, projectDir, ctx.unitNo).catch(() => '') : '';
      if (!skill) {
        const bp = parseBlueprintRows(await app.vault.adapter.read(rel('阅读蓝图.md')).catch(() => ''));
        ctx.nextPlan = ctx.unitNo !== null && bp[ctx.unitNo] ? bp[ctx.unitNo].plan : '精读';
      }
    }
    if (action === 'blueprint') {
      ctx.bookStatsText = await collectBookStats(app, projectDir).catch(() => '');
    }
    if (action === 'scoutRefs') {
      ctx.targetModule = opt.targetModule || '';
      ctx.moduleSection = opt.moduleSection || '';
    }
    if (action === 'review') {
      if (!isChapter) { new Notice('请先打开要检查的章节笔记'); return; }
      const no = (file.basename.match(/^(\d+)/) || [])[1];
      if (!(await gate(tp, app, Notice, ctx, 'review', { unitNo: no ? Number(no) : null }))) return;
      if (!summaryWritten(await app.vault.read(file))) { await app.workspace.getLeaf(true).openFile(file); new Notice('「我的总结」还是空的：合上讲义，用自己的话写 5 行左右再提交', 8000); return; }
    }
    if (action === 'today' || action === 'resume') ctx.prepStatus = '前置检查（脚本算好的，开始新内容前要满足）：\n' + readinessReport(ready, '准备情况').replace(/\*\*/g, '');
    if (action === 'today' || action === 'resume' || action === 'recall') {
      ctx.reviewCap = S.reviewCap;
      ctx.dueList = due.length ? due.map((d, i) => `${i < S.reviewCap ? '✔ 本次' : '… 顺延'} ${d.date}（${d.which}）[[${d.link}]]`).join('\n') : '（没有到期的复习）';
      ctx.dueToday = due.slice(0, S.reviewCap);
      const cc = await cardCounts(app, projectDir, name, today).catch(() => null);
      ctx.cardLine = cc ? `待审草稿 ${cc.drafts} 张，到期卡片 ${cc.due} 张（共 ${cc.total} 张）` : '（读不到卡片文件，省略卡片相关的计划）';
    }
    if (action === 'recall' && !due.length) { new Notice('ℹ️ 今天没有要复习的', 6000); return; }
    if (action === 'recall') {
      const batchDue = due.slice(0, S.reviewCap);
      const choice = await tp.system.suggester(
        [
          `🔁 开始本次复习（${batchDue.length} 项）`,
          `⏭ 本次先跳过（记入「跳过的复习」，以后有空再提醒）`,
          `🃏 改为只刷到期卡片`,
        ],
        ['go', 'skip', 'cards'],
        false,
        `到期复习（共 ${due.length} 项）—— 时间紧张可先跳过或改刷卡片`
      );
      if (!choice) return;
      if (choice === 'cards') { markCardsSeen(projectDir, today, 'review'); return reviewCards(tp, app, Notice, projectDir, name, today); }
      if (choice === 'skip') {
        const pf = app.vault.getAbstractFileByPath(rel('进度.md'));
        let cnt = 0;
        if (pf) {
          await app.vault.process(pf, (c) => {
            const r = skipDueReviews(c, batchDue, today);
            cnt = r.skipped.length;
            return r.text;
          });
        }
        await appendLearningLog(app, projectDir, `${today} · ⏭ 跳过本次 ${cnt} 项到期复习（已记入「跳过的复习」待有空补回）`);
        new Notice(`⏭ 已跳过 ${cnt} 项复习并记录到「进度.md → 跳过的复习」，以后有空时可在「⋯ 更多 → ⏭ 补做跳过的复习」随时补回`, 10000);
        return;
      }
    }
    if (action === 'recallSkipped') {
      const skippedList = parseSkippedReviews(progress);
      if (!skippedList.length) { new Notice('🎉 没有待补回的跳过复习！', 6000); return; }
      ctx.reviewCap = S.reviewCap;
      ctx.dueToday = skippedList.slice(0, S.reviewCap);
      ctx.dueList = ctx.dueToday.map((d) => `✔ 本次补回 ${d.date}（${d.which}）[[${d.link}]]`).join('\n');
      ctx.quizPath = rel(`测验/复习 ${tp.date.now('YYYYMMDD-HHmm')}.md`);
      action = 'recall';
    }
    if (action === 'today' || action === 'resume') {
      if (action === 'today') await updateCalibration(app, projectDir).catch(() => {});
      const st = await tp.system.suggester(['💪 时间充足（45 分钟以上）', '⏱ 只有 15 分钟左右', '😴 有点累，轻松一点'],
        ['时间充足，45 分钟以上', '只有 15 分钟左右', '有点累，只想做轻松的'], false, '今天的状态');
      if (!st) return;
      ctx.state = st;
    }
    if (action === 'submit') {
      const sub = await prepareSubmit(tp, app, Notice, file);
      if (!sub) return;
      Object.assign(ctx, sub);
    }
    if (action === 'review') ctx.quizPath = rel(`测验/${safeName(file.basename)} 读后 ${tp.date.now('YYYYMMDD-HHmm')}.md`);
    if (action === 'recall') ctx.quizPath = rel(`测验/复习 ${tp.date.now('YYYYMMDD-HHmm')}.md`);
    if (action === 'message') {
      const msg = await tp.system.prompt('想让 AI 做什么？（可以多行）', '', false, true);
      if (!msg || !msg.trim()) return;
      ctx.message = msg.trim();
    }
    window.__studyBusy.add(projectDir);
    setTimeout(() => {
      const job = action === 'submit' ? runSubmit(app, Notice, ctx, file) : runAction(app, Notice, tp, action, ctx, file);
      job.catch((e) => logIssue(app, ctx, LABELS[action] || action, e, '先继续学，稍后再试').then(() => new Notice('⚠️ 出了点工具问题，已记进「待修清单」，可以先继续学', 8000)))
        .finally(() => { window.__studyBusy.delete(projectDir); sessionTick(); });
    }, 300);
  };

  // 学习会话：一个动作完成后自动推进下一步，直到遇到要你动手的步骤（continueLearning 会停在那里）
  const sessionTick = () => {
    const s = window.__studySession;
    if (!s || s.projectDir !== projectDir) return;
    if (Date.now() - s.started > 90 * 60000) { window.__studySession = null; return; }
    s.left--;
    if (s.left <= 0) { window.__studySession = null; new Notice('⏱ 学习会话结束：自动推进到要你动手的地方了。', 8000); return; }
    setTimeout(() => { perform('continue').catch(() => {}); }, 800);
  };

  // 已经生成过学习面板的，每次按快捷键时静默刷新（不抢焦点；固定到侧边栏就能一直看）
  if (projectDir !== null) {
    const pf = app.vault.getAbstractFileByPath(rel('学习面板.md'));
    if (pf) buildPanelMd(app, baseCtx).then((md) => writeFile(app, rel('学习面板.md'), md)).catch(() => {});
  }

  // 菜单只放「学习本身」的几项，其余收进「⋯ 更多」
  const items = [];
  if (projectDir !== null) {
    let issues = [];
    try { issues = await healthCheck(app, baseCtx); } catch (e) { await logIssue(app, baseCtx, '体检', e, '跳过体检'); }
    if (issues.length) items.push([`🩺 发现 ${issues.length} 个问题，选这里处理（${issues[0].label.slice(0, 30)}…）`, 'health']);
    if (fmOf(active).type === '测验') {
      let pending = fmOf(active).status !== '已完成';
      if (!pending) { try { pending = hasPendingAnswer(await app.vault.read(active)); } catch (_) {} }
      if (pending) items.push(['✅ 提交回答', 'submit']);
    }
    let hint = '';
    try { hint = decideNext(await gatherInfo(app, { ...baseCtx, filePath: active ? active.path : '' }, active ? active.path : '')).label; } catch (_) {}
    items.push([`▶ 继续学习${viaLast ? `「${name}」` : ''}${hint ? `（下一步：${hint}）` : ''}`, 'continue']);
    if (isChapterFile(active) && /已测验|复习中|已掌握/.test((parseProgressRows(progress).find((r) => active && r.link.replace(/\.md$/, '') === active.path.replace(/\.md$/, '')) || {}).status || '')) {
      const nr = (Number(fmOf(active).round) || 1) + 1;
      items.push([`🔄 开启本课第 ${nr} 轮靶向补强（按历史错题扩充讲义）`, 'roundBoost']);
    }
    items.push(['☀️ 今日学习（排好今天的计划）', 'today']);
    items.push(['💬 给 AI 留言（让它修改笔记、调整计划…）', 'message']);
    items.push(['🖥️ 切换场景布局（读书沉浸 / 技能实战 / 极简复习）', 'scene']);
    items.push([`🤖 切换 AI 模型（当前：${AI.label(S)} · ${AI.currentModelLabel(S)}）`, 'model']);
    const nFix = await fixCount(app);
    items.push([`⋯ 更多${nFix ? `（待修清单 ${nFix} 条，有空再看）` : ''}`, 'more']);
  } else {
    items.push(['🆕 新建学习项目', 'new'], ['🔀 打开一个学习项目', 'switch'], [`💻 打开终端里的 ${AI.terminalName(S)}`, 'terminal']);
  }
  const action = presetAction && projectDir !== null ? presetAction : await tp.system.suggester(items.map((i) => i[0]), items.map((i) => i[1]), false, '学习助手（Esc 取消）');
  if (!action) return selection;
  try { await perform(action, null); }
  catch (e) { await logIssue(app, baseCtx, `菜单「${action}」`, e, '先继续学'); new Notice('⚠️ 出了点工具问题，已记进「待修清单」，可以先继续学', 8000); }
  return selection;
}

// ---------- 一键切换当前 AI 模型 / 后端（应对额度紧张时快速降档） ----------
async function switchAIModel(tp, app, Notice) {
  const sf = app.vault.getAbstractFileByPath(SETTINGS_FILE);
  if (!sf) { new Notice(`找不到 ${SETTINGS_FILE}`); return; }
  const cur = AI.currentModelLabel(S);
  const presets = (AI.MODEL_PRESETS && AI.MODEL_PRESETS[S.backend]) || [];
  const opts = presets.map((p) => {
    const active = p.model === (S.backend === 'agy' ? S.agyModel : S.backend === 'deepseek' ? S.apiModel : S.backend === 'codex' ? S.codexModel : S.gradeModel);
    return [`${active ? '✓ ' : '  '}${p.label}`, { kind: 'preset', ...p }];
  });
  if (S.backend === 'agy') {
    opts.push(['📋 实时拉取 agy models 全部可用模型', { kind: 'fetchAgy' }]);
  }
  opts.push(['✏️ 手动输入模型 ID（自定义）', { kind: 'custom' }]);
  opts.push([`🔀 切换 AI 后端（当前：${AI.label(S)} → 可切 deepseek / claude / codex / dsh / agy）`, { kind: 'backend' }]);

  const choice = await tp.system.suggester(
    opts.map((x) => x[0]),
    opts.map((x) => x[1]),
    false,
    `当前：${AI.label(S)} · ${cur}（选更低档模型可省额度，立即生效）`,
  );
  if (!choice) return;

  if (choice.kind === 'backend') {
    const entries = Object.entries(AI.BACKENDS);
    const bk = await tp.system.suggester(
      entries.map(([k, v]) => `${k === S.backend ? '✓ ' : '  '}${v.label}（${k}）`),
      entries.map(([k]) => k),
      false,
      '选择 AI 后端（立即生效，不用重启 Obsidian）',
    );
    if (!bk) return;
    await app.fileManager.processFrontMatter(sf, (o) => { o.AI后端 = bk; });
    S.backend = bk;
    S.ai = AI.label(S);
    new Notice(`✅ 已切换 AI 后端为：${AI.label(S)}（${bk}），立即生效`, 6000);
    return;
  }

  let newModel = choice.model;
  let newFast = choice.fast;

  if (choice.kind === 'fetchAgy') {
    new Notice('⏳ 正在实时查询 agy models…', 3000);
    const live = AI.listAgyModels(S);
    if (!live.length) { new Notice('⚠️ 未获取到 agy models 列表，请直接从预设或手动输入选择', 6000); return; }
    const picked = await tp.system.suggester(
      live.map((m) => `${m.model === S.agyModel ? '✓ ' : '  '}${m.title}（${m.model}）`),
      live.map((m) => m.model),
      false,
      '选择 Antigravity 模型（实时列表）',
    );
    if (!picked) return;
    newModel = picked;
    newFast = picked.replace(/-(x?high|medium)$/i, '-low');
  } else if (choice.kind === 'custom') {
    const typed = await tp.system.prompt(`输入 ${AI.label(S)} 模型 ID（留空取消）`, cur === '默认' ? '' : cur);
    if (typed === null || typed === undefined || !String(typed).trim()) return;
    newModel = String(typed).trim();
    newFast = S.backend === 'agy' ? newModel.replace(/-(x?high|medium)$/i, '-low') : newModel;
  }

  await app.fileManager.processFrontMatter(sf, (o) => {
    if (S.backend === 'agy') { o.agy模型 = newModel; if (newFast) o.agy快速模型 = newFast; }
    else if (S.backend === 'deepseek') { o.deepseek模型 = newModel; if (newFast) o.deepseek快速模型 = newFast; }
    else if (S.backend === 'codex') { o.codex模型 = newModel; o.codex快速模型 = newFast || ''; }
    else if (S.backend === 'claude') { o.批改模型 = newModel; if (newFast) o.划线提问模型 = newFast; }
  });
  if (S.backend === 'agy') { S.agyModel = newModel; if (newFast) S.agy快速模型 = newFast; }
  else if (S.backend === 'deepseek') { S.apiModel = newModel; if (newFast) S.apiFastModel = newFast; }
  else if (S.backend === 'codex') { S.codexModel = newModel; S.codexFastModel = newFast || ''; }
  else if (S.backend === 'claude') { S.gradeModel = newModel; if (newFast) S.askModel = newFast; }
  new Notice(`🤖 已切换模型：${AI.label(S)} → ${newModel || '默认'}${newFast && newFast !== newModel ? `（快速：${newFast}）` : ''}，立即生效`, 7000);
}

// ---------- 提交回答：下一题立刻出现，批改在后台补上 ----------
// 把握选择：键盘 1～5 直接选，回车用上次的选择（记在 localStorage），比下拉菜单少点两次
async function pickConfidence(tp, qno) {
  const last = (window.localStorage && window.localStorage.getItem('study-confidence')) || '';
  const r = await cardModal(tp, `第 ${qno} 题：你对这个回答有多大把握？`, (m, done) => {
    const el = m.contentEl;
    const tip = el.createEl('div');
    tip.setText(`按键盘 1～5 直接选；回车 = 上次的 ${last || '3'}（5 = 非常有把握，1 = 基本靠猜）`);
    tip.style.cssText = 'color:var(--text-muted);font-size:var(--font-ui-small);margin-bottom:10px';
    const row = el.createEl('div');
    const opts = [['5', '非常有把握'], ['4', '比较有把握'], ['3', '一半一半'], ['2', '不太确定'], ['1', '基本靠猜']];
    for (const [k, label] of opts) btn(row, `${k} · ${label}`, k === last ? 'mod-cta' : '', () => done(k));
    for (const [k] of opts) m.scope.register([], k, (e) => { if (e.target.tagName !== 'TEXTAREA') { done(k); return false; } });
    m.scope.register([], 'Enter', (e) => { if (e.target.tagName !== 'TEXTAREA') { done(last || '3'); return false; } });
  });
  if (r && window.localStorage) window.localStorage.setItem('study-confidence', r);
  return r;
}

async function prepareSubmit(tp, app, Notice, file) {
  let content = await readLatest(app, file);
  const fixed = ensureAnswerMark(content);
  if (fixed !== content.trimEnd()) {      // 最后一题缺「我的回答」：先补上，再按这一题提交
    await flushEditors(app, file);
    await app.vault.process(file, (c) => ensureAnswerMark(c) + '\n');
    content = await readLatest(app, file);
  }
  const marks = [...content.matchAll(ANSWER_RE)];
  const last = marks[marks.length - 1];
  if (!last) { new Notice('这个测验文件里找不到「我的回答」'); return null; }
  const after = content.slice(last.index + last[0].length);
  if (/⏳ (第 \d+ 题批改中|学生正在想问题)/.test(after)) { new Notice('这一题已经提交过了，正在批改'); return null; }
  const answer = stripTemplate(after);
  if (!answer) { new Notice('先在最后一个「我的回答」下面写好回答（卡住了就写“卡住了”+思路）'); return null; }
  const blanks = blankParts(after);
  if (blanks.length && !END_RE.test(answer) && !STUCK_RE.test(answer.replace(/^\d+[.、)）]\s*/, ''))) {
    const go = await tp.system.suggester([`还有 ${blanks.join('、')} 没写，回去补`, '就这样提交（没写的算没答）'], [false, true], false, `${blanks.join('、')} 还空着`);
    if (!go) return null;
  }
  const heads = [...content.slice(0, last.index).matchAll(/^## 第\s*(\d+)\s*题/gm)];
  const qno = heads.length ? heads[heads.length - 1][1] : String(heads.length + 1);
  const firstLine = answer.split('\n')[0].trim().replace(/^\d+[.、)）]\s*/, '');
  const kind = ((app.metadataCache.getFileCache(file) || {}).frontmatter || {}).kind || '';
  // 某个小问后面只写了「?」「不会」「卡住了」：这一小问求提示，整题先不判
  const stuckParts = kind === '费曼' ? [] : answer.split('\n').map((l) => l.trim().match(/^(\d+)[.、)）]\s*(.*)$/))
    .filter((m) => m && /^(?:[?？]+|不会|不知道|卡住了?|没思路)/.test(m[2].trim())).map((m) => Number(m[1]));
  const answerKind = END_RE.test(answer) ? 'end' : (kind !== '费曼' && (STUCK_RE.test(firstLine) || stuckParts.length)) ? 'stuck' : 'normal';
  let confidence = '';
  if (answerKind === 'normal' && kind !== '费曼') {
    confidence = await pickConfidence(tp, qno);
    if (!confidence) return null;
  }
  const bank = await readBank(app, file.path);
  return { qno, answerKind, confidence, bank, kind, answerEnd: content.length, stuckParts };
}

async function runSubmit(app, Notice, ctx, file) {
  if ((((app.metadataCache.getFileCache(file) || {}).frontmatter) || {}).status === '已完成')
    await app.fileManager.processFrontMatter(file, (f) => { f.status = '进行中'; });
  const ph = ctx.kind === '费曼' ? '> [!abstract] ⏳ 学生正在想问题……' : `> [!abstract] ⏳ 第 ${ctx.qno} 题批改中……（可以先做下一题）`;
  const insert = (ctx.confidence ? `\n\n把握：${ctx.confidence}/5` : '') + `\n\n${ph}\n`;
  await appendToFile(app, file, insert);
  let hasNext = false;
  if (ctx.answerKind === 'normal' && ctx.bank.length) {
    const next = ctx.bank.shift();
    await writeBank(app, file.path, ctx.bank);
    await appendToFile(app, file, `\n---\n${withTemplate(next.trim())}\n\n`);
    hasNext = true;
    new Notice('➡️ 下一题已出现，这一题的反馈稍后自动补上', 4000);
  } else new Notice(`⏳ ${S.ai} 正在批改…`, 4000);
  ctx.hasNext = hasNext;
  return gradeQuestion(app, Notice, ctx, file, ph);
}

// 批改一道题（提交时调用；中断后「🔁 重新批改」也走这里）。占位框 ph 会被替换成反馈
async function gradeQuestion(app, Notice, ctx, file, ph) {
  const key = `${file.path}#${ctx.qno}`;
  grading().add(key);
  try { return await gradeQuestionInner(app, Notice, ctx, file, ph); } finally { grading().delete(key); }
}
async function gradeQuestionInner(app, Notice, ctx, file, ph) {
  ctx.content = await readLatest(app, file);
  const cwd = path.join(app.vault.adapter.getBasePath(), ctx.projectDir);
  const feynman = ctx.kind === '费曼';
  if (!feynman) {
    ctx.questionSlice = sliceQuestion(ctx.content, ctx.qno);
    const rubrics = await readRubrics(app, file.path);
    ctx.rubric = rubrics[String(Number(ctx.qno))] || rubrics[String(ctx.qno)] || '';
    if (!ctx.hasNext) {
      const rel = (p) => (ctx.projectDir ? `${ctx.projectDir}/${p}` : p);
      const progText = await app.vault.adapter.read(rel('进度.md')).catch(() => '');
      const weakList = parseWeakPoints(progText);
      ctx.existingWeakText = weakList.length ? weakList.map((w) => `- ${w}`).join('\n') : '（当前没有待巩固薄弱点）';
    }
  }
  let out;
  const started = Date.now();
  try {
    if (feynman) snapshot(app);
    // 普通测验的批改只读：结算（得分、日期、进度表、卡片）由脚本做，AI 不再改文件
    out = await runClaude(ACTIONS.grade(ctx), cwd, { edit: feynman, minutes: 5, model: S.gradeModel, progressTitle: `${S.ai} · 批改第 ${ctx.qno} 题` });
  } catch (e) {
    const quota = e && e.code === 'QUOTA';
    await replaceOrAppend(app, file, ph, `> [!warning] 第 ${ctx.qno} 题这次没批改上（${quota ? 'AI 额度用完了' : '工具问题，已记进待修清单'}）\n> 不影响继续答题：${ctx.hasNext ? '直接答下一题' : '先做别的'}。之后按 Ctrl+Shift+S，菜单最上面会出现「🩺」，选它重新批改这一题。`);
    new Notice(quota ? `⏸ ${e.message}` : `⚠️ 第 ${ctx.qno} 题批改失败，已记进「待修清单」。${ctx.hasNext ? '继续答下一题就行' : '稍后在「🩺」里重新批改'}`, 15000);
    if (!quota) await logIssue(app, ctx, `批改第 ${ctx.qno} 题（调用 ${S.ai}）`, e, ctx.hasNext ? '继续答下一题' : '稍后重新批改');
    return;
  }
  if (feynman) await fixChangedTables(app, ctx, started);
  const parsed = parseOutput(out);
  const ctl = parsed.ctl;
  let body = parsed.body;
  const finished = ctl.STATUS && ctl.STATUS.includes('完成');
  // 动态追加新题时，同样剥离并保存【得分点】
  if (!feynman && !finished && /【得分点】/.test(body)) {
    const ex = extractRubric(body, Number(ctx.qno) + 1);
    body = ex.clean;
    if (ex.qno && ex.rubric) {
      const rubrics = await readRubrics(app, file.path);
      rubrics[ex.qno] = ex.rubric;
      await writeRubrics(app, file.path, rubrics).catch(() => {});
    }
  }
  const end = feynman ? null : parseEndSections(body);
  // 高把握错误（把握 ≥4 且判 ❌）：脚本确定性追加 1 句话错因归因，打断浅层浏览
  const hiWrongNote = (!feynman && ctx.answerKind === 'normal' && judgeOf(body) === '❌' && Number(ctx.confidence) >= 4 && !body.includes('高把握错因归因'))
    ? '\n\n> [!warning] ✍️ 高把握错因归因（用 1 句话写下，打断浅层浏览）\n> 我刚才为什么以为自己是对的？\n> - 我的错因：'
    : '';
  // 结束时 AI 输出的「测验总结 / 薄弱点 / 卡片」不直接放进文件，由脚本整理后写入
  const mainFeedback = (feynman || !finished ? body : end.feedback || (ctx.answerKind === 'end' ? '> [!info] 测验提前结束' : '（这一题没有单独的反馈）')) + hiWrongNote;
  await replaceOrAppend(app, file, ph, withTemplate(mainFeedback, ctx.stuckParts));
  await flushEditors(app, file);
  if (!feynman && ctx.answerKind === 'normal') {
    const j = judgeOf(body);
    const t = window.moment ? window.moment().format('YYYY-MM-DD HH:mm') : ctx.today;
    await app.fileManager.processFrontMatter(file, (f) => {
      const rs = Array.isArray(f.results) ? f.results.filter((r) => String(r).split('|')[0] !== String(ctx.qno)) : [];
      rs.push(`${ctx.qno}|${j || '?'}|${ctx.confidence || ''}|${t}`);
      f.results = rs;
    }).catch(() => {});
  }
  if (finished && !feynman && (ctx.hasNext || ctx.answerKind === 'stuck')) {
    new Notice(ctx.hasNext ? `✅ 第 ${ctx.qno} 题已批改（后面还有题，测验继续）` : `💡 第 ${ctx.qno} 题的提示已给出，补充回答后再提交`, 5000);
    await logIssue(app, ctx, `批改第 ${ctx.qno} 题`, new Error(ctx.hasNext ? '后面还有题，AI 却提前结束了测验；脚本已忽略这次结束' : '这一题只是要提示，AI 却结束了测验；脚本已忽略这次结束'), ctx.hasNext ? '继续答下一题' : '补充回答后再提交');
  } else if (finished && feynman) {
    await app.fileManager.processFrontMatter(file, (f) => { f.status = '已完成'; });
    new Notice('🎓 讲解完成！看看「讲解总结」', 8000);
    await log(app, ctx, '费曼讲解完成', `[[${file.path.replace(/\.md$/, '')}]]`);
  } else if (finished) {
    let sc = null;
    try { sc = await settleQuiz(app, ctx, file, body); }
    catch (e) { await logIssue(app, ctx, '测验结算', e, '测验内容都在，稍后用「🩺 体检」重新结算'); }
    const nCards = sc && typeof sc.newCards === 'number' ? sc.newCards : end.cards.length;
    new Notice(sc ? `🎉 测验完成！得分 ${sc.text}，复习日期已排好。${nCards ? `有 ${nCards} 张新卡片，按「▶ 继续学习」审一下` : ''}` : '⚠️ 测验结算出了点问题，已记进待修清单', 10000);
    await log(app, ctx, '测验完成', `[[${file.path.replace(/\.md$/, '')}]]${sc ? ` 得分 ${sc.text}` : ''}`);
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
  const scout = action === 'scoutRefs' && AI.resolveScoutSettings ? AI.resolveScoutSettings(S) : null;
  const runSettings = scout ? scout.settings : S;
  const runLabel = scout ? scout.label : S.ai;
  const waitNotice = runSettings.backend === 'agy' ? null : new Notice(`⏳ ${runLabel} 正在${LABELS[action]}…（可以继续看别的笔记）`, 0);
  const readOnly = action === 'today' || action === 'map' || action === 'resume';
  let out;
  const started = Date.now();
  try {
    if (!readOnly) snapshot(app);
    out = await AI.run(runSettings, ACTIONS[action](ctx), cwd, {
      edit: !readOnly,
      minutes: action === 'scoutRefs' ? 15 : 25,
      model: scout ? scout.model : '',
      progressTitle: `${runLabel} · ${LABELS[action]}`,
    });
  } catch (e) {
    if (waitNotice) waitNotice.hide();
    const fb = FALLBACK[action] ? FALLBACK[action](ctx) : '稍后再试一次';
    if (e && e.code === 'QUOTA') new Notice(`⏸ ${e.message}\n\n先这样继续：${fb}`, 20000);
    else {
      new Notice(`⚠️ ${S.ai} 这次没能${LABELS[action]}，已记进「待修清单」，不用现在处理。\n先这样继续：${fb}`, 15000);
      await logIssue(app, ctx, `${LABELS[action]}（调用 ${S.ai}）`, e, fb);
    }
    await log(app, ctx, LABELS[action], `> [!warning] 调用 ${S.ai} 失败，已记进 [[${FIX_FILE.replace(/\.md$/, '')}]]\n> 先这样继续：${fb}`);
    if (action === 'next' || action === 'resume' || action === 'today') { const f = app.vault.getAbstractFileByPath(rel(ctx.skill ? '路线图.md' : '进度.md')); if (f) await app.workspace.getLeaf(true).openFile(f); }
    return;
  }
  if (waitNotice) waitNotice.hide();
  if (!readOnly) await fixChangedTables(app, ctx, started);
  const { ctl, body } = parseOutput(out);

  if (ctl.STOP || ctl.NONE) {
    new Notice((ctl.STOP ? '⚠️ ' : 'ℹ️ ') + (ctl.STOP || ctl.NONE), 10000);
    await log(app, ctx, LABELS[action], ctl.STOP || ctl.NONE);
    return;
  }

  if (action === 'today' || action === 'resume') {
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
      new Notice('⚠️ 知识地图这次没生成好，已记进「待修清单」，不影响学习', 8000);
      await logIssue(app, ctx, '更新知识地图（JSON 解析）', e, '暂时不用知识地图');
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
    let intro = '', rawQuestions = parts;
    if (parts.length && !/^## 第/.test(parts[0])) { intro = parts[0]; rawQuestions = parts.slice(1); }
    if (!rawQuestions.length) { rawQuestions = [intro]; intro = ''; }   // 没按格式分隔：整段当作第 1 题
    if (LINT && LINT.lintQuizBank) {
      const qLint = LINT.lintQuizBank(rawQuestions);
      if (!qLint.ok || qLint.warnings.length) {
        await log(app, ctx, `${LABELS[action]} · 质检报告`, LINT.formatLintReport(qLint));
        if (!qLint.ok) new Notice(`⚠️ 测验题库质检提醒：${qLint.errors[0]}（详情见助手消息）`, 8000);
      }
    }
    const rubrics = {};
    const questions = rawQuestions.map((q, idx) => {
      const ex = extractRubric(q, idx + 1);
      if (ex.qno && ex.rubric) rubrics[ex.qno] = ex.rubric;
      return ex.clean;
    });
    const folder = rel('测验');
    if (!app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
    const fmLines = ['---', 'type: 测验', `kind: ${kind}`];
    if (file && action === 'review') fmLines.push(`chapter: "[[${file.path.replace(/\.md$/, '')}]]"`);
    if (action === 'recall') fmLines.push('review:', ...(ctx.dueToday || []).map((d) => `  - ${JSON.stringify(`${d.link}|${d.which}|${d.date}`)}`));
    fmLines.push(`created: ${tp.date.now('YYYY-MM-DD HH:mm')}`, 'status: 进行中', '---');
    const guide = ['> [!tip] 怎么答题', '> 在最后一个「我的回答」下面写答案，写完按 **Ctrl+Shift+S → 提交回答**，再选一下把握程度。下一题会立刻出现，上一题的反馈稍后自动补上。',
      '> 要写命令的题下面有「命令：」代码块，把命令粘贴进去；有编号小问的题，在对应的 1. 2. 后面作答。',
      '> 卡住了就写「卡住了」+ 你现在的思路；想看答案写「看答案」；想提前结束写「结束」。'];
    const quiz = await app.vault.create(ctx.quizPath, [...fmLines, ...guide, '', intro, intro ? '' : null, withTemplate(questions[0]), '', ''].filter((x) => x !== null).join('\n'));
    await writeBank(app, ctx.quizPath, questions.slice(1));
    if (Object.keys(rubrics).length) await writeRubrics(app, ctx.quizPath, rubrics);
    await app.workspace.getLeaf(true).openFile(quiz);
    new Notice(`📝 ${kind}测验已开始（共 ${questions.length} 题）`, 5000);
    await log(app, ctx, LABELS[action], `[[${ctx.quizPath.replace(/\.md$/, '')}]]`);
    return;
  }

  await log(app, ctx, LABELS[action], body);
  if (action === 'skimReview' && file) {
    const pf = app.vault.getAbstractFileByPath(rel('进度.md'));
    if (pf) {
      const { text } = settleProgressText(await app.vault.read(pf), { kind: '已略读', chapter: file.path.replace(/\.md$/, ''), today: ctx.today });
      await app.vault.modify(pf, text);
    }
    new Notice('⚡ 略读章已核对并结算为「已略读」（不进测验与复习）', 8000);
    return;
  }
  if (action === 'scoutRefs') {
    new Notice('✅ 探路清单已写入 资料/参考/清单.json，正在自动执行本地 0-Token 抓取与体检…', 6000);
    await runFetchRefs(app, Notice, ctx, { module: ctx.targetModule || '' });
    return;
  }
  if (ctl.OPEN && LINT && (action === 'next' || action === 'bilingual')) {
    const targetRel = ctx.projectDir && ctl.OPEN.startsWith(ctx.projectDir + '/') ? ctl.OPEN : rel(ctl.OPEN);
    const lintOnce = async () => {
      const md = await app.vault.adapter.read(targetRel).catch(() => null);
      if (md === null) return null;
      const vaultPaths = new Set();
      for (const f of app.vault.getFiles()) {
        vaultPaths.add(f.path.replace(/\.md$/i, ''));
        vaultPaths.add(f.basename);
      }
      if (action === 'bilingual') {
        const enRel = targetRel.replace(/-双语\.md$/i, '.md');
        const enMd = await app.vault.adapter.read(enRel).catch(() => '');
        return enMd ? LINT.lintBilingual(enMd, md) : null;
      }
      if (ctx.skill) {
        const curUnit = Number((targetRel.split('/').pop().match(/^(\d+)/) || [])[1]) || 999;
        const chPrefix = rel('章节/');
        const prevFiles = app.vault.getMarkdownFiles().filter((f) => {
          if (!f.path.startsWith(chPrefix) || f.path === targetRel) return false;
          const u = Number((f.basename.match(/^(\d+)/) || [])[1]);
          return Number.isFinite(u) && u < curUnit;
        });
        const prevMds = await Promise.all(prevFiles.map((f) => app.vault.cachedRead(f).catch(() => '')));
        const knownCommands = typeof LINT.collectKnownCommands === 'function' ? LINT.collectKnownCommands(prevMds) : undefined;
        const res = LINT.lintSkillLesson(md, { vaultPaths, knownCommands });
        // 0-Token 概念词表完备性门禁：若存在 概念词表.md，确保新课已录入本课核心概念（防主角缺席、配角霸榜）
        const dictRel = rel('概念词表.md');
        if (INDEX && Number.isFinite(curUnit) && curUnit < 999 && await app.vault.adapter.exists(dictRel)) {
          const dt = await app.vault.adapter.read(dictRel).catch(() => '');
          const u2 = String(curUnit).padStart(2, '0');
          const hasHome = INDEX.parseDictionary(dt).some((c) => c.unit === u2);
          if (!hasHome) {
            res.errors.push(`「${dictRel}」尚未录入第 ${u2} 课的 3～5 个核心概念（请在 ${dictRel} 表格末尾追加本课主讲概念，格式 | 概念 | 匹配词 | ${u2} | 一句话定义 |）`);
            res.ok = false;
          }
        }
        return res;
      }
      return LINT.lintBookChapter(md, { vaultPaths, isSkim: ctx.nextPlan === '略读' });
    };
    let lr = await lintOnce();
    if (lr && !lr.ok) {
      new Notice(`🔍 发现 ${lr.errors.length} 项质检违规，正在自动定向修补（最多 1 次）…`, 6000);
      try {
        await AI.run(runSettings, ACTIONS.lintFix({
          ...ctx, targetPath: targetRel, lintErrors: lr.errors.map((e, i) => `${i + 1}. ${e}`).join('\n'),
        }), cwd, { edit: true, minutes: 8, model: '', progressTitle: `${runLabel} · 质检定向修补` });
        await fixChangedTables(app, ctx, Date.now() - 60000);
        lr = await lintOnce();
      } catch (e) {
        await logIssue(app, ctx, '质检定向修补', e, '已保留原生成文件，可手动补齐');
      }
    }
    if (lr) {
      if (!lr.ok) {
        await log(app, ctx, `${LABELS[action]} · 质检未通过`, LINT.formatLintReport(lr));
        await logIssue(app, ctx, `${LABELS[action]} 质检门禁`, new Error(lr.errors.join('；')), '文件已生成，可按助手消息补齐');
        new Notice(`⚠️ 质检仍有 ${lr.errors.length} 项未过（已记入助手消息与待修清单，不阻塞学习）`, 9000);
      } else if (lr.warnings.length) {
        await log(app, ctx, `${LABELS[action]} · 质检通过（含提醒）`, LINT.formatLintReport(lr));
      }
    }
  }
  if (action === 'next' || action === 'blueprint') {
    await generateProjectCanvas(app, null, ctx, false).catch(() => {});
  }
  if (action === 'next' || action === 'blueprint' || action === 'sync') {
    await reindexProject(app, null, ctx, true).catch(() => {});
  }
  new Notice(`✅ ${LABELS[action]}完成` + (body ? '：' + body.split('\n')[0].slice(0, 60) : ''), 8000);
  if (ctl.OPEN) await open(ctl.OPEN);
  else if (action === 'sync' || action === 'message') await open('助手消息.md');
}

async function startFeynman(tp, app, Notice, projectDir, file, projectName) {
  const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
  if (!app.vault.getAbstractFileByPath(rel('测验'))) await app.vault.createFolder(rel('测验'));
  const stamp = tp.date.now('YYYYMMDD-HHmm');
  const baseName = `${safeName(file.basename)} 费曼 ${stamp}`;
  const cp = rel(`测验/${baseName}-拓扑.canvas`);
  const ph = '> [!abstract] ⏳ 新手朋友正在构思第 1 个开场提问与原子概念白板……（几秒钟就好）';
  const p = rel(`测验/${baseName}.md`);
  const f = await app.vault.create(p, ['---', 'type: 测验', 'kind: 费曼', `chapter: "[[${file.path.replace(/\.md$/, '')}]]"`,
    `created: ${tp.date.now('YYYY-MM-DD HH:mm')}`, 'status: 进行中', '---',
    '> [!tip] 费曼讲解', `> 假设你要把 [[${file.path.replace(/\.md$/, '')}]] 讲给一个完全不懂的朋友听：不看材料，用大白话，讲清「是什么、为什么、怎么用」，可以举例子。`,
    `> 🗺️ **费曼拓扑白板（打乱的原子概念 + 故障场景）**：[[${cp}]]（可先拉线建构因果关系，再回来回答下方开场提问）`,
    '> 回答完按 **Ctrl+Shift+S → ✅ 提交回答**。AI 会扮演这个朋友继续追问 3 轮，最后给出讲解总结。写「结束」可提前结束。',
    '', '## 第 1 轮：新手开场提问', '', ph, '', '**我的回答：**', '', ''].join('\n'));
  await app.workspace.getLeaf(true).openFile(f);

  const cwd = path.join(app.vault.adapter.getBasePath(), projectDir || '');
  const srcText = await app.vault.cachedRead(file).catch(() => '');
  const claudeMd = await app.vault.adapter.read(rel('CLAUDE.md')).catch(() => '');
  const skill = isSkillMode(claudeMd);
  const initCtx = {
    today: tp.date.now('YYYY-MM-DD'),
    projectDir: projectDir || '',
    skill,
    unit: skill ? '课' : '章',
    filePath: file.path,
    envLine: '',
  };

  let opening = `> [!question] 🙋 新手朋友开场提问\n> 我刚听说你在学「${file.basename}」，但我完全是外行——你能用大白话先告诉我，这一${initCtx.unit}到底在解决什么真实痛点、核心机制是怎么串起来的吗？`;
  let concepts = [];
  let scenarios = [];
  try {
    const out = await runClaude(ACTIONS.feynmanInit(initCtx), cwd, {
      edit: false, minutes: 3, model: S.gradeModel, progressTitle: `${S.ai} · 构思费曼开场提问与白板`,
    });
    const raw = parseOutput(out).body || '';
    const jm = raw.match(/===CONCEPTS_JSON===([\s\S]*?)===END_CONCEPTS_JSON===/);
    if (jm) {
      const jsonStr = jm[1].trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
      const parsed = JSON.parse(jsonStr);
      if (Array.isArray(parsed.concepts)) concepts = parsed.concepts;
      if (Array.isArray(parsed.scenarios)) scenarios = parsed.scenarios;
    }
    const cleanOpening = raw.replace(/===CONCEPTS_JSON===[\s\S]*?===END_CONCEPTS_JSON===/g, '').trim();
    if (cleanOpening) opening = cleanOpening;
  } catch (_) {}

  if (!concepts.length && CANVAS && CANVAS.extractFallbackConcepts) {
    const fb = CANVAS.extractFallbackConcepts(srcText);
    concepts = fb.concepts;
    if (!scenarios.length) scenarios = fb.scenarios;
  }
  if (CANVAS && CANVAS.buildFeynmanCanvas) {
    const fc = CANVAS.buildFeynmanCanvas({
      name: projectName || (projectDir || '').split('/').pop() || '学习',
      unitTitle: file.basename,
      concepts,
      scenarios,
      seed: `${file.basename}-${stamp}`,
    });
    if (!CANVAS.validateCanvas || CANVAS.validateCanvas(fc).ok) {
      await writeFile(app, cp, JSON.stringify(fc, null, 2));
    }
  }
  await replaceOrAppend(app, f, ph, opening);
  new Notice('🙋 新手朋友已经发问，原子概念拓扑白板也已就绪', 6000);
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
  return `(d=$(mktemp -d); echo ${b64} | base64 -d > "$d/check.sh"; ${S.checkShell || 'bash'} "$d/check.sh" "$d"; echo; echo '${CHECK_BEGIN}'; cat "$d"/*.md 2>/dev/null; echo '${CHECK_END}'; rm -rf "$d")`;
}

function extractResult(out) {
  const t = String(out || '').replace(/\r/g, '');
  const a = t.lastIndexOf(CHECK_BEGIN);
  if (a < 0) return null;
  const b = t.indexOf(CHECK_END, a);
  const body = t.slice(a + CHECK_BEGIN.length, b < 0 ? undefined : b).split('\n').map((l) => l.replace(/\s+$/, '')).join('\n').trim();
  return body || null;
}

async function saveResult(app, Notice, t, body, projectDir, name, today) {
  await writeFile(app, t.resultRel, body + '\n');
  const sum = (body.match(/通过[：:]?\s*\d+\s*\/\s*\d+/) || [])[0];
  let captured = 0;
  try {
    const mistakes = extractCheckMistakes(body, t.no);
    if (mistakes.length && projectDir !== undefined) {
      const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
      const pf = app.vault.getAbstractFileByPath(rel('进度.md'));
      const srcLink = `[[${t.resultRel.replace(/\.md$/, '')}]]`;
      const day = today || new Date().toISOString().slice(0, 10);
      if (pf) {
        await app.vault.process(pf, (c) => {
          const wk = c.match(/## 薄弱点\n(?:[^|\n#][^\n]*\n|\n)*(\|[^\n]*\n\|[-| ]+\|(?:\n(?:\|[^\n]*\n?)*)?)/);
          if (!wk) return c;
          let rows = wk[1].replace(/\n?$/, '').split('\n');
          for (const m of mistakes) {
            const safeW = m.weakPoint.replace(/\|/g, '/');
            const idx = rows.findIndex((l) => l.includes(m.key));
            const newRow = `| ${safeW} | ${srcLink} | ${day} | 待巩固 |`;
            if (idx !== -1) rows[idx] = newRow;
            else { rows.push(newRow); captured++; }
          }
          return c.replace(wk[1], () => rows.join('\n') + '\n');
        });
      }
      // 注意：绝不把原始 check.sh 报错日志机械拼成「实操任务X易错点是什么::没删TODO」这类肤浅卡片写入待审库！
      // 实操失败仅记入 进度.md 薄弱点供后续 AI 提炼底层可迁移知识点与实操技巧。
    }
  } catch (_) {}
  new Notice(`🧪 验收结果已写入 ${t.resultRel}` + (sum ? `（${sum}）` : '') + (captured ? `\n📌 已自动提取 ${captured} 条实操错题到「进度.md 薄弱点」与「卡片/待审.md」` : ''), 10000);
}

async function runCheck(app, Notice, projectDir, file, name, today) {
  const t = await checkTarget(app, Notice, projectDir, file);
  if (!t) return;
  if (S.checkMode === 'wsl') {
    const base = app.vault.adapter.getBasePath();
    const cmd = `sed 's/\\r$//' ${sq(toWslPath(path.join(base, t.scriptRel)))} | ${S.checkShell || 'bash'} -s -- ${sq(toWslPath(path.join(base, t.dir)))}`;
    await navigator.clipboard.writeText(cmd);
    new Notice('🧪 验收命令已复制。打开 WSL 终端，右键粘贴并回车，结果会出现在笔记的「自动验收」里', 8000);
    return;
  }
  if (S.checkMode === 'ssh') {
    if (!S.sshHost) { new Notice('「学习设置.md」里的 SSH主机 还没填（例如 ops@47.x.x.x）。先改成粘贴方式也可以', 10000); return; }
    new Notice(`🧪 正在通过 SSH 在 ${S.sshHost} 上运行验收…`, 4000);
    const r = await sshRun(S.sshHost, t.text);
    const body = extractResult(r.stdout);
    if (body) { await saveResult(app, Notice, t, body, projectDir, name, today); return; }
    await navigator.clipboard.writeText(pasteCommand(t.text));
    watchClipboard((x) => hasLine(x, CHECK_END) && !!extractResult(x), (x) => saveResult(app, Notice, t, extractResult(x), projectDir, name, today));
    await logIssue(app, { projectDir, today: today || '' }, `SSH 验收（${S.sshHost}）`, r.stderr || r.error || '没有拿到结果', '改为复制命令到终端运行');
    new Notice('⚠️ 这次 SSH 没连上（已记进「待修清单」），先用老办法：验收命令已复制，在服务器终端里粘贴运行，再把输出复制一下，结果会自动写回。', 15000);
    return;
  }
  await navigator.clipboard.writeText(pasteCommand(t.text));
  watchClipboard((x) => hasLine(x, CHECK_END) && !!extractResult(x), (x) => saveResult(app, Notice, t, extractResult(x), projectDir, name, today));
  new Notice('🧪 验收命令已复制。\n在练习机器的终端里粘贴、回车，然后把输出全部选中复制一下就行，结果会自动写回笔记。\n（配好 SSH 密钥后，把 准备.md 的验收方式改成 ssh，连这一步也省了）', 20000);
}

async function pasteCheckResult(app, Notice, projectDir, file, name, today) {
  const t = await checkTarget(app, Notice, projectDir, file);
  if (!t) return;
  let clip = '';
  try { clip = await navigator.clipboard.readText(); } catch (_) {}
  const body = extractResult(clip);
  if (!body) { new Notice('剪贴板里没找到验收结果。请在终端里把输出复制下来（要包含 =====STUDY-CHECK-RESULT-BEGIN===== 这一行和后面的内容），再选一次', 10000); return; }
  await saveResult(app, Notice, t, body, projectDir, name, today);
}

function sshExe() {
  const p = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe');
  try { if (fs.existsSync(p)) return p; } catch (_) {}
  return 'ssh';
}
// 用本机的 ssh 在服务器上运行脚本：脚本内容从 stdin 传过去，不需要先拷到服务器。
// BatchMode=yes：不弹密码提示（Obsidian 里没有终端可以输入），没配好密钥会直接失败，而不是卡住。
function sshRun(host, text, remoteCmd) {
  const remote = remoteCmd || `d=$(mktemp -d) && ${S.checkShell || 'bash'} -s -- "$d"; echo; echo '${CHECK_BEGIN}'; cat "$d"/*.md 2>/dev/null; echo '${CHECK_END}'; rm -rf "$d"`;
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

async function upgradeProject(app, Notice, projectDir, claudeMd, skill, quiet) {
  const m = claudeMd.match(/## 关于我和这个项目[\s\S]*?(?=\n## )/);
  const name = (claudeMd.match(/^# 学习项目：(.+)$/m) || [])[1] || projectDir.split('/').pop();
  if (!m) { if (quiet) throw new Error('CLAUDE.md 里找不到「关于我和这个项目」'); new Notice('CLAUDE.md 里找不到「关于我和这个项目」，无法自动升级，请用「给 AI 留言」处理'); return; }
  const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
  await writeFile(app, rel('CLAUDE.旧版备份.txt'), claudeMd);
  const oldMeta = getBookMeta(claudeMd);
  let next = buildClaudeMdFromAbout({
    name, skill, about: m[0], projectDir,
    bookProfile: oldMeta.bookProfile, sourceLang: oldMeta.sourceLang, readingLang: oldMeta.readingLang,
  });
  // 保留你自己加进「核心原则」的条目（例如给 AI 的讲课偏好），同时过滤掉旧版本自带的内置原则，防止升级后新旧内置原则重复并存
  const BUILTIN_PRINCIPLE_RE = /^- (动脑的部分（|每课优先产出项目增量：|讲课顺序[：与]|伴读原则：|出题纪律（|除非我明确要求，|我卡住时，|读前问题下面我会先写|测验时我会给每个回答标|实操渐撤与安全边界：|如果 `资料\/` 里有参考书：|讲义里的命令和配置必须准确：|双轨资料源与准确性纪律：)/;
  const principles = (t) => ((t.replace(/\r/g, '').match(/## 核心原则\n([\s\S]*?)(?=\n## )/) || [])[1] || '').split('\n').filter((l) => /^- /.test(l));
  const fresh = new Set(principles(next));
  const mine = principles(claudeMd).filter((l) => !fresh.has(l) && !BUILTIN_PRINCIPLE_RE.test(l));
  if (mine.length) next = next.replace(/(## 核心原则\n[\s\S]*?)(\n+## )/, (all, a, b) => `${a.trimEnd()}\n${mine.join('\n')}\n${b.replace(/^\n+/, '\n')}`);
  await writeFile(app, rel('CLAUDE.md'), next);
  const hadPrep = !!app.vault.getAbstractFileByPath(rel(PREP_FILE));
  if (!hadPrep) await app.vault.create(rel(PREP_FILE), buildPrepMd({ name, kind: skill ? 'skill' : 'book' }));
  for (const d of ['测验', '资料', '资料/原书'].concat(skill ? ['实操'] : [])) if (!app.vault.getAbstractFileByPath(rel(d))) await app.vault.createFolder(rel(d));
  if (skill) {
    const goal = (claudeMd.match(/- 项目目标（要做出什么）：(.+)/) || [])[1] || '';
    await ensureProjectBrief(app, projectDir, name, goal, window.moment ? window.moment().format('YYYY-MM-DD') : '');
  }
  await writeFile(app, rel('AGENTS.md'), AGENTS_MD);
  await ensureCardFiles(app, projectDir, name);
  await updateCalibration(app, projectDir).catch(() => {});
  if (quiet) return;
  new Notice(`🔧 已升级到 ${VERSION}。旧说明书备份为 CLAUDE.旧版备份.txt` + (mine.length ? `（你加的 ${mine.length} 条核心原则已保留）` : '') +
    (hadPrep ? '' : '\n新增了 准备.md：请填好环境档案并做一次环境探测，否则「开始新一课」会被拦下') , 15000);
  if (!hadPrep) await openPrep(app, projectDir, skill, name);
}

async function log(app, ctx, title, text) {
  const p = ctx.projectDir ? `${ctx.projectDir}/助手消息.md` : '助手消息.md';
  const time = window.moment ? window.moment().format('YYYY-MM-DD HH:mm') : ctx.today;
  const entry = `## ${time} · ${title}\n${text}\n\n---\n`;
  const head = '# 助手消息\n\n> 学习助手每次运行的回复，最新的在最上面。\n\n';
  const f = app.vault.getAbstractFileByPath(p);
  if (!f) { await app.vault.create(p, head + entry); return; }
  await app.vault.process(f, (c) => {
    if (c.startsWith(head)) return head + entry + c.slice(head.length);
    // 旧文件开头被改过、或早先版本写重了标题：把新记录插到第一个 ## 之前，不再重复加标题
    const i = c.indexOf('\n## ');
    if (/^# 助手消息/m.test(c)) return i === -1 ? c.trimEnd() + '\n\n' + entry : c.slice(0, i + 1) + entry + c.slice(i + 1);
    return head + entry + c;
  });
}

async function newProject(tp, app, Notice) {
  const nameIn = await tp.system.prompt('学习项目名称（例如 Linux运维）', '');
  if (!nameIn || !nameIn.trim()) return;
  const name = safeName(nameIn);
  const kind = await tp.system.suggester(
    ['🛠 学技能（没有教材或只有参考书，由 AI 规划课程、编写讲义）', '📘 读书（按一本书的章节学）'], ['skill', 'book'], false, '学习方式');
  if (!kind) return;
  let projectGoal = '', bookProfile = 'humanities', sourceLang = '';
  if (kind === 'skill') {
    const g = await tp.system.prompt('这个项目要做出什么？（一句话，可留空）\n例如：把一台云服务器做成有 HTTPS 站点的可演示运维作品', '');
    projectGoal = (g || '').trim();
  } else {
    bookProfile = await tp.system.suggester(
      ['💬 思辨论证型（社科/商业/通识：核心论题 + 论证链 + 反驳）', '📐 原理推导型（数学/理论/底层：直觉 + 前提 + 推导 + 反例）', '🔧 工程实践型（架构/工具书：痛点 + 机制因果 + 最小验证）'],
      ['humanities', 'theory', 'engineering'], false, '本书类型（决定总结框架与出题侧重）') || 'humanities';
    sourceLang = await tp.system.suggester(
      ['🇨🇳 中文书（直接读原文）', '🌐 英文书（自动开启段落中英对照伴读）'],
      ['zh', 'en'], false, '原书语言') || 'zh';
  }
  const tips = kind === 'skill'
    ? '介绍一下：为什么学、学到什么程度算完成、已有基础、每天能用多少时间（练习环境下一步在 准备.md 里填）'
    : '介绍一下：读哪本书、为什么学、学到什么程度算完成、已有基础、每天能用多少时间';
  const intro = await tp.system.prompt(tips, '', false, true);
  if (intro === null || intro === undefined) return;

  const projectDir = S.studyRoot ? `${S.studyRoot}/${name}` : name;
  if (app.vault.getAbstractFileByPath(projectDir)) { new Notice(`「${projectDir}」已经存在，换个名字`); return; }
  const dirs = [...(S.studyRoot ? [S.studyRoot] : []), projectDir, ...['章节', '测验', '问答', '卡片', '资料', '资料/原书'].map((d) => `${projectDir}/${d}`)];
  if (kind === 'skill') dirs.push(`${projectDir}/实操`, `${projectDir}/项目`, `${projectDir}/项目/里程碑`, `${projectDir}/项目/证据`, `${projectDir}/项目/scripts`);
  for (const d of dirs) if (!app.vault.getAbstractFileByPath(d)) await app.vault.createFolder(d);
  const today = tp.date.now('YYYY-MM-DD');
  await app.vault.create(`${projectDir}/CLAUDE.md`, buildClaudeMd({
    name, kind, intro: intro.trim() || '（未填写）', projectDir, today, projectGoal,
    bookProfile, sourceLang, readingLang: 'zh',
  }));
  if (kind === 'skill') await ensureProjectBrief(app, projectDir, name, projectGoal, today);
  await app.vault.create(`${projectDir}/进度.md`, buildProgressMd(kind));
  await writeFile(app, `${projectDir}/AGENTS.md`, AGENTS_MD);
  await app.vault.create(`${projectDir}/${PREP_FILE}`, buildPrepMd({ name, kind }));
  await ensureCardFiles(app, projectDir, name);
  const ctx = { today, projectDir, filePath: `${projectDir}/CLAUDE.md`, skill: kind === 'skill', unit: kind === 'skill' ? '课' : '章', kindHint: '' };

  // 新项目先停在「准备」这一步：准备好了再规划路线图 / 开始第一章。具体做什么由「▶ 继续学习」一步步带
  await log(app, ctx, '新建项目', ['项目已建好。接下来只要反复按 **Ctrl+Shift+S →「▶ 继续学习」**，它会一步步带你：',
    kind === 'book' ? '先说明在哪练习（纯读书就是「无」）→ 把书放进 资料/原书（AI 导入）→ 开始第一章。' : '先说明在哪台机器练习、怎么登录 → 做一次环境探测 → AI 生成路线图（同时补全 项目/任务书.md）→ 开始第一课。',
    '能替你做的会自动做，只有必须你做的事才停下来，而且一次只说一件。'].join('\n'));
  await openPrep(app, projectDir, kind === 'skill', name);
  new Notice('✅ 项目已建好。按 Ctrl+Shift+S →「▶ 继续学习」，一步步带你做准备', 12000);
}

study.buildClaudeMd = buildClaudeMd;
study.buildProgressMd = buildProgressMd;
module.exports = study;
