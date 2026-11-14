/**
 * AI 后端适配层（学习工作流 v3.2）——不是快捷键脚本，被 study.js / ask_claude.js / open_claude.js 共用。
 * 在库根目录「学习设置.md」里改「AI后端」即可切换：
 *   claude   = Claude Code（Claude 订阅登录）
 *   codex    = OpenAI Codex CLI（ChatGPT 账号登录）
 *   deepseek = Claude Code 程序 + DeepSeek 的 Anthropic 兼容接口（按量付费 API Key）
 *              （接口地址/模型可改，所以 Kimi、智谱等提供 Anthropic 兼容接口的服务也能用）
 *   dsh      = DeepSeek Harness 命令行（dsh headless，单次任务；读 DEEPSEEK_API_KEY）
 * 所有后端都读同一套项目说明书 CLAUDE.md / 进度.md，笔记格式完全一样，可以随时来回切换。
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const WIN = process.platform === 'win32';
const BACKENDS = {
  claude: { label: 'Claude', terminal: 'Claude Code' },
  codex: { label: 'Codex', terminal: 'Codex' },
  deepseek: { label: 'DeepSeek', terminal: 'Claude Code（DeepSeek）' },
  dsh: { label: 'DSH', terminal: 'DeepSeek Harness' },
};
// 设置项：中文键 → 内部名、默认值
const AI_KEYS = {
  AI后端: ['backend', 'claude'],
  claude路径: ['claudePath', WIN ? '%USERPROFILE%\\.local\\bin\\claude.exe' : path.join(os.homedir(), '.local', 'bin', 'claude')],
  codex路径: ['codexPath', 'codex'],
  codex模型: ['codexModel', ''],
  codex快速模型: ['codexFastModel', ''],
  deepseek接口: ['apiBase', 'https://api.deepseek.com/anthropic'],
  deepseek密钥变量: ['apiKeyVar', 'DEEPSEEK_API_KEY'],
  deepseek模型: ['apiModel', 'deepseek-flash'],
  deepseek快速模型: ['apiFastModel', 'deepseek-flash'],
  dsh路径: ['dshPath', 'dsh'],
};
const AI_HELP = [
  '- **AI后端**：claude / codex / deepseek / dsh 四选一，改完立即生效（不用重启 Obsidian）',
  '- **claude路径**：claude 程序的位置（PowerShell 里运行 `where.exe claude` 可查）。可以写 `%USERPROFILE%` 这样的环境变量；找不到时会自动在常见位置找。deepseek 后端也用它',
  '- **codex路径**：codex 程序的位置，一般保持 codex 即可（`where.exe codex` 可查）',
  '- **codex模型 / codex快速模型**：留空 = Codex 默认模型；快速模型用于划线提问等轻任务',
  '- **deepseek接口**：Anthropic 兼容接口地址。换成 Kimi、智谱等的兼容地址也能用',
  '- **deepseek密钥变量**：存 API Key 的 Windows 环境变量名（Key 本身不要写在这里，这个文件会被同步）',
  '- **deepseek模型 / deepseek快速模型**：想更强可把 deepseek模型 改成 deepseek-v4-pro（更贵）',
  '- **dsh路径**：DeepSeek Harness 命令行（`dsh.cmd`）的位置；留 `dsh` 表示在 PATH 里找（`where.exe dsh` 可查）。dsh 后端用一次性的 `dsh headless`，需要 DEEPSEEK_API_KEY 环境变量（和 deepseek 后端共用同一个变量）',
].join('\n');

function readAISettings(fm) {
  const s = {};
  for (const [k, [name, def]] of Object.entries(AI_KEYS)) {
    const v = fm ? fm[k] : undefined;
    s[name] = v === undefined || v === null ? def : String(v).trim();
  }
  s.backend = String(s.backend || 'claude').toLowerCase();
  if (!BACKENDS[s.backend]) s.backend = 'claude';
  return s;
}

const label = (s) => BACKENDS[s.backend].label;
const terminalName = (s) => BACKENDS[s.backend].terminal;
const FAST = /^(haiku|claude-haiku.*)$/i;
const CLAUDE_ALIAS = /^(haiku|sonnet|opus|claude-.*)$/i;

function apiEnv(s) {
  const key = process.env[s.apiKeyVar] || '';
  if (!key) throw new Error(`找不到环境变量 ${s.apiKeyVar}（DeepSeek API Key）。在 PowerShell 运行：setx ${s.apiKeyVar} "你的Key"，然后完全退出并重新打开 Obsidian`);
  return {
    ANTHROPIC_BASE_URL: s.apiBase,
    ANTHROPIC_AUTH_TOKEN: key,
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_MODEL: s.apiModel,
    ANTHROPIC_DEFAULT_OPUS_MODEL: s.apiModel,
    ANTHROPIC_DEFAULT_SONNET_MODEL: s.apiModel,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: s.apiFastModel || s.apiModel,
    CLAUDE_CODE_SUBAGENT_MODEL: s.apiFastModel || s.apiModel,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    API_TIMEOUT_MS: '600000',
  };
}

// ---------- 找程序：换电脑时用户名不同，写死的路径会失效（v3.6） ----------
// 路径里可以写 %USERPROFILE% 这样的环境变量；设置的路径找不到时，自动试几个常见位置和 where.exe
const expandEnv = (p) => String(p || '').replace(/%([^%]+)%/g, (m, k) => process.env[k] || process.env[k.toUpperCase()] || m);
function findClaude(s) {
  const tried = [expandEnv(s.claudePath), path.join(os.homedir(), '.local', 'bin', WIN ? 'claude.exe' : 'claude')];
  if (WIN && process.env.APPDATA) tried.push(path.join(process.env.APPDATA, 'npm', 'claude.cmd'));
  for (const p of tried) { try { if (p && fs.existsSync(p)) return p; } catch (_) {} }
  if (global.__studyClaudeWhere !== undefined) return global.__studyClaudeWhere;
  let found = null;
  try {
    const out = require('child_process').execFileSync(WIN ? 'where.exe' : 'which', ['claude'], { encoding: 'utf8', timeout: 3000, windowsHide: true });
    found = out.split(/\r?\n/).map((x) => x.trim()).find((x) => x && fs.existsSync(x)) || null;
  } catch (_) {}
  global.__studyClaudeWhere = found;
  return found;
}
/** 检查当前后端的程序能不能找到：找到返回 null（顺便把找到的路径写进 s），找不到返回一句说明 */
function resolveProgram(s) {
  if (s.backend === 'codex') return null;   // codex 一般在 PATH 里，找不到时调用会给出明确提示
  if (s.backend === 'dsh') {
    const p = findDsh(s);
    if (p) { s.dshPath = p; return null; }
    return `找不到 DeepSeek Harness 命令行（学习设置里的 dsh路径：${s.dshPath}）。在 PowerShell 运行 where.exe dsh，把结果填进去`;
  }
  const p = findClaude(s);
  if (p) { s.claudePath = p; return null; }
  return `找不到 Claude Code 程序（学习设置里的 claude路径：${s.claudePath}）。在 PowerShell 运行 where.exe claude，把结果填进去`;
}

// DSH 命令行（dsh.cmd）的位置：设置项优先，其次 PATH，最后是常见安装位置
function findDsh(s) {
  const tried = [expandEnv(s.dshPath), 'dsh'];
  if (WIN) {
    tried.push('D:\\deepseek_harness\\resources\\runtime\\cli\\bin\\dsh.cmd');
    if (process.env.LOCALAPPDATA) tried.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'));
  }
  for (const p of tried) { try { if (p && fs.existsSync(p) && fs.statSync(p).isFile()) return p; } catch (_) {} }
  try {
    const out = require('child_process').execFileSync(WIN ? 'where.exe' : 'which', ['dsh'], { encoding: 'utf8', timeout: 3000, windowsHide: true });
    return out.split(/\r?\n/).map((x) => x.trim()).find((x) => x && fs.existsSync(x)) || null;
  } catch (_) { return null; }
}

// ---------- 输出清理：去掉 Claude Code「讲解型输出风格」的 Insight 块（v3.6） ----------
function cleanOutput(text) {
  return fixTablePipes(String(text || '').replace(/^[ \t]*`?[★✶✻✦]\s*Insight[^\n]*\n[\s\S]*?\n[ \t]*`?[─━-]{8,}`?[ \t]*(?:\n|$)/gm, '').replace(/\n{3,}/g, '\n\n').trim()).text;
}

// ---------- 表格里的 | 会被当成列分隔符（v3.6.4，v3.6.5 改写法） ----------
// Markdown 表格先按 | 切列、再解析行内代码，所以 `a|b`、[[路径|别名]] 写在表格里会把单元格拆坏。
// 这里只改「确定不是列分隔符」的 |：
//   - 表格行里含 | 的反引号代码 → <code>…</code>，| 写成 &#124;（Obsidian 不认反引号代码里的 \|，会把反斜杠也显示出来）
//   - [[双链]] 里的 | → \|（Obsidian 官方支持的写法）
// 代码块（``` / ~~~）里的内容、表格外的文字、已经写成 \| 的都不动。返回 { text, n }，n = 改了几处。
const DELIM_RE = /^\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
// 放进 <code> 的字符全部写成实体：| 不再切列，* _ [ $ 等也不会被当成 Markdown 语法
const htmlCode = (s) => `<code>${s.replace(/[&<>|\\*_`\[\]$~=#^%!]/g, (c) => `&#${c.charCodeAt(0)};`)}</code>`;
function escapeRowPipes(row) {
  let out = '', n = 0, i = 0;
  while (i < row.length) {
    const ch = row[i];
    if (ch === '\\') { out += row.slice(i, i + 2); i += 2; continue; }
    if (ch === '`') {
      let k = i; while (row[k] === '`') k++;
      const fence = row.slice(i, k);
      const re = new RegExp(`(^|[^\`])${fence}(?!\`)`, 'g');
      re.lastIndex = k;
      const m = re.exec(row);
      if (!m) { out += fence; i = k; continue; }   // 没有配对的反引号：当普通字符
      const end = m.index + m[1].length;
      let code = row.slice(k, end);
      if (/(^|[^\\])\|/.test(code)) {   // 有没转义的 |：改成 <code>
        if (/^ .*[^ ].* $/.test(code)) code = code.slice(1, -1);   // 和 Markdown 一样去掉两头各一个空格
        out += htmlCode(code); n++;
      } else out += fence + code + fence;
      i = end + fence.length; continue;
    }
    if (ch === '[' && row[i + 1] === '[') {
      const end = row.indexOf(']]', i + 2);
      if (end > 0) { out += '[[' + row.slice(i + 2, end).replace(/\\?\|/g, (x) => (x === '|' ? (n++, '\\|') : x)) + ']]'; i = end + 2; continue; }
    }
    out += ch; i++;
  }
  return { row: out, n };
}
function fixTablePipes(text) {
  const src = String(text || '');
  const lines = src.split('\n');
  const bare = (l) => l.replace(/\r$/, '').replace(/^(\s*>)*\s*/, '');   // 去掉引用框前缀 > 再判断
  let fence = null, n = 0;
  const inTable = new Array(lines.length).fill(false);
  for (let i = 0; i < lines.length; i++) {
    const b = bare(lines[i]);
    const f = b.match(/^(`{3,}|~{3,})/);
    if (fence) { if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !b.slice(f[1].length).trim()) fence = null; continue; }
    if (f) { fence = f[1]; continue; }
    // 分隔行（|---|---|）上面一行是表头，下面连续含 | 的行是表格内容
    if (b.includes('|') && b.includes('-') && DELIM_RE.test(b) && i > 0 && bare(lines[i - 1]).includes('|')) {
      inTable[i - 1] = true;
      for (let j = i + 1; j < lines.length; j++) { const bj = bare(lines[j]); if (!bj.trim() || !bj.includes('|') || /^(`{3,}|~{3,})/.test(bj)) break; inTable[j] = true; }
    }
  }
  const out = lines.map((l, i) => {
    if (!inTable[i] || !l.includes('|')) return l;
    const r = escapeRowPipes(l);
    n += r.n;
    return r.row;
  });
  return { text: n ? out.join('\n') : src, n };
}

// ---------- 额度用完 / 限流：给出明确提示，不当成普通故障（v3.6） ----------
const QUOTA_RE = /usage limit|limit reached|rate.?limit|too many requests|\b429\b|quota|exceeded your|insufficient[_ ]?(balance|quota)|credit balance|余额不足|额度/i;
// 正常退出时只认很明确的额度提示（讲 Linux 磁盘配额 quota 的正常回答不能被误判）
const QUOTA_STRONG_RE = /usage limit reached|limit reached\s*[∙·|]|hour limit reached|weekly limit reached|\|\d{10}\s*$/i;
function quotaError(s, text, strong) {
  const t = String(text || '');
  if (!(strong ? QUOTA_STRONG_RE : QUOTA_RE).test(t)) return null;
  let when = '';
  const epoch = t.match(/\|(\d{10})\b/);
  if (epoch) { const d = new Date(Number(epoch[1]) * 1000); when = `大约 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} 恢复。`; }
  else { const r = t.match(/resets?\s+(?:at\s+)?([^\n.∙·]{1,40})/i); if (r) when = `恢复时间：${r[1].trim()}。`; }
  const e = new Error(`${label(s)} 的额度用完了（或请求太频繁）。${when}这段时间可以：① 先读讲义、写总结、做实操（不需要 AI）；② 在 学习设置.md 把 AI后端 临时换成别的。原始信息：${t.trim().slice(0, 160)}`);
  e.code = 'QUOTA';
  return e;
}

function quietSettingsFile() {
  try {
    const f = path.join(os.tmpdir(), 'study-ai-quiet-settings.json');
    if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify({ outputStyle: 'default' }), 'utf8');
    return f;
  } catch (_) { return null; }
}
/** 生成一次后台调用的命令行。model 用 Claude 的叫法（haiku = 快速；空 = 默认），这里翻译成各后端自己的模型。 */
function buildCall(s, { edit = true, model = '' } = {}) {
  if (s.backend === 'dsh') {
    // dsh headless：任务从标准输入进去（参数 - 表示读 stdin），最终回答从标准输出出来。
    // 必须带 --approval-policy never，否则无人值守时会停在「要不要允许」等确认。
    if (!process.env.DEEPSEEK_API_KEY) {
      throw new Error('dsh 后端需要环境变量 DEEPSEEK_API_KEY（DeepSeek API Key）。在 PowerShell 运行 setx DEEPSEEK_API_KEY "你的Key"，然后完全退出并重新打开 Obsidian');
    }
    const args = ['headless', '--approval-policy', 'never', '--permission-mode', edit ? 'workspace-write' : 'read-only', '-'];
    return { cmd: s.dshPath || 'dsh', args, env: {} };
  }
  if (s.backend === 'codex') {
    const m = FAST.test(model) ? s.codexFastModel : CLAUDE_ALIAS.test(model) || !model ? s.codexModel : model;
    const args = ['exec', '--skip-git-repo-check', '--color', 'never', '--sandbox', edit ? 'workspace-write' : 'read-only'];
    if (m) args.push('-m', m);
    if (edit) args.push('-c', 'web_search=live');
    args.push('-');
    return { cmd: s.codexPath || 'codex', args, env: {} };
  }
  const args = ['-p'];
  // 后台调用固定用默认输出风格：你在终端里设置的「讲解型」风格会在输出里加 Insight 块，写进笔记会打乱格式
  const st = quietSettingsFile();
  if (st) args.push('--settings', st);
  if (model) args.push('--model', model);
  if (edit) args.push('--permission-mode', 'acceptEdits', '--allowedTools', 'WebSearch', 'WebFetch');
  return { cmd: s.claudePath, args, env: s.backend === 'deepseek' ? apiEnv(s) : {} };
}

// Windows 上 npm 装的 codex / claude 是 .cmd 文件，必须经过 cmd 才能启动
const needShell = (cmd) => WIN && !/\.exe$/i.test(cmd);
const q = (a) => (/[\s"&|<>^()]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);

/** 后台运行 AI：prompt 走标准输入，返回最终回答文本。 */
function run(s, prompt, cwd, opts = {}) {
  const { edit = true, minutes = 10, model = '' } = opts;
  const once = () => new Promise((resolve, reject) => {
    let call;
    if (s.backend !== 'codex') { const miss = resolveProgram(s); if (miss) return reject(new Error(miss)); }
    try { call = buildCall(s, { edit, model }); } catch (e) { return reject(e); }
    const shell = needShell(call.cmd);
    let child;
    try {
      child = shell
        ? spawn([q(call.cmd), ...call.args.map(q)].join(' '), { cwd, env: { ...process.env, ...call.env }, shell: true, windowsHide: true })
        : spawn(call.cmd, call.args, { cwd, env: { ...process.env, ...call.env }, windowsHide: true });
    } catch (e) { return reject(e); }
    let out = '', err = '', done = false;
    const timer = setTimeout(() => { if (!done) { done = true; try { child.kill(); } catch (_) {} reject(new Error(`超过 ${minutes} 分钟没有完成，已停止`)); } }, minutes * 60 * 1000);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; if (err.length > 200000) err = err.slice(-100000); });
    child.on('error', (e) => {
      if (done) return; done = true; clearTimeout(timer);
      const which = s.backend === 'codex' ? 'codex路径' : s.backend === 'dsh' ? 'dsh路径' : 'claude路径';
      reject(new Error(e.code === 'ENOENT' ? `找不到程序 ${call.cmd}，请检查「学习设置.md」里的 ${which}` : e.message));
    });
    child.on('close', (code) => {
      if (done) return; done = true; clearTimeout(timer);
      const text = out.trim();
      if (code !== 0 && !text) {
        const tail = err.trim().split('\n').slice(-15).join('\n');
        if (s.backend === 'dsh' && /MISSING_CREDENTIAL|no API key for provider/i.test(tail)) {
          return reject(new Error('dsh 找不到 DeepSeek API Key：在 PowerShell 运行 setx DEEPSEEK_API_KEY "你的Key"，然后完全退出并重新打开 Obsidian。原始信息：' + tail.slice(0, 200)));
        }
        if (s.backend === 'dsh' && /\bAUTH\b|Authentication Fails/i.test(tail)) {
          return reject(new Error('DeepSeek API Key 无效或余额不足（dsh 后端）。去 platform.deepseek.com 检查 Key 和余额。原始信息：' + tail.slice(0, 200)));
        }
        return reject(quotaError(s, tail) || new Error(tail || `${label(s)} 退出码 ${code}`));
      }
      // 额度用完时 Claude Code 会把提示打印在标准输出里，不能当成回答写进笔记
      const q = code !== 0 ? quotaError(s, text) : text.length < 400 ? quotaError(s, text, true) : null;
      if (q) return reject(q);
      if (code !== 0 && text.length < 400) return reject(new Error(text));
      if (!text) return reject(new Error(`${label(s)} 没有返回内容`));
      resolve(cleanOutput(text));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt, 'utf8');
  });

  if (s.backend !== 'dsh') return once();
  // dsh 与桌面端共用 ~/.dsh：并发调用时偶尔会在保存会话/配置时抛 null.saving 或 EPERM。
  // 用一个全局链把 dsh 调用串起来，失败再重试一次。
  const g = (typeof window !== 'undefined' ? window : globalThis);
  g.__dshChain = g.__dshChain || Promise.resolve();
  const job = g.__dshChain.then(() => once()).catch((e) => {
    const msg = String((e && e.message) || '');
    if (!/reading 'saving'|Cannot read propert|EPERM.*profiles/i.test(msg)) throw e;
    return new Promise((r) => setTimeout(r, 1500)).then(once);
  });
  g.__dshChain = job.then(() => {}, () => {});
  return job;
}

/** 打开交互终端用的 .cmd 启动文件（放在系统临时目录，不进笔记库；不含 API Key，只引用环境变量）。 */
function terminalLauncher(s) {
  const lines = ['@echo off', 'chcp 65001 >nul'];
  if (s.backend === 'dsh') {
    // DSH 没有交互式 TUI 配置：终端里要用的「AI」就是 DeepSeek Harness 应用本身
    const root = s.dshPath ? path.resolve(path.dirname(s.dshPath), '..', '..', '..', '..') : '';
    const exe = root ? path.join(root, 'DeepSeek Harness.exe') : '';
    lines.push(exe && fs.existsSync(exe) ? `start "" "${exe}"` : `echo 找不到 DeepSeek Harness 应用${exe ? '（' + exe + '）' : ''}，请从开始菜单打开`);
    lines.push('exit /b 0');
    const f = path.join(os.tmpdir(), 'study-ai-dsh.cmd');
    fs.writeFileSync(f, lines.join('\r\n') + '\r\n', 'utf8');
    return f;
  }
  let cmd;
  if (s.backend === 'codex') cmd = `"${s.codexPath || 'codex'}"`;
  else {
    if (s.backend === 'deepseek') {
      lines.push(`if "%${s.apiKeyVar}%"=="" echo 找不到环境变量 ${s.apiKeyVar}，请先 setx ${s.apiKeyVar} "你的Key" 并重开终端`);
      lines.push(`set "ANTHROPIC_BASE_URL=${s.apiBase}"`, `set "ANTHROPIC_AUTH_TOKEN=%${s.apiKeyVar}%"`, 'set "ANTHROPIC_API_KEY="',
        `set "ANTHROPIC_MODEL=${s.apiModel}"`, `set "ANTHROPIC_DEFAULT_OPUS_MODEL=${s.apiModel}"`, `set "ANTHROPIC_DEFAULT_SONNET_MODEL=${s.apiModel}"`,
        `set "ANTHROPIC_DEFAULT_HAIKU_MODEL=${s.apiFastModel || s.apiModel}"`, `set "CLAUDE_CODE_SUBAGENT_MODEL=${s.apiFastModel || s.apiModel}"`,
        'set "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1"');
    }
    cmd = `"${s.claudePath}"`;
  }
  lines.push(needShell(cmd.replace(/"/g, '')) ? `call ${cmd}` : cmd);
  const file = path.join(os.tmpdir(), `study-ai-${s.backend}.cmd`);
  fs.writeFileSync(file, lines.join('\r\n') + '\r\n', 'utf8');
  return file;
}

// Templater 要求 Scripts 文件夹里每个文件都导出函数，所以导出一个函数并把工具挂在上面
function lib_ai() { return 'lib_ai 是学习工作流的内部模块，不用直接调用'; }
Object.assign(lib_ai, { AI_KEYS, AI_HELP, BACKENDS, readAISettings, buildCall, run, terminalLauncher, label, terminalName, resolveProgram, cleanOutput, quotaError, fixTablePipes });
module.exports = lib_ai;
