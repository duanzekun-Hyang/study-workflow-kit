/**
 * AI 后端适配层（学习工作流 v3.2）——不是快捷键脚本，被 study.js / ask_claude.js / open_claude.js 共用。
 * 在库根目录「学习设置.md」里改「AI后端」即可切换：
 *   claude   = Claude Code（Claude 订阅登录）
 *   codex    = OpenAI Codex CLI（ChatGPT 账号登录）
 *   deepseek = Claude Code 程序 + DeepSeek 的 Anthropic 兼容接口（按量付费 API Key）
 *              （接口地址/模型可改，所以 Kimi、智谱等提供 Anthropic 兼容接口的服务也能用）
 *   dsh      = DeepSeek Harness 命令行（dsh headless，单次任务；读 DEEPSEEK_API_KEY）
 *   agy      = Antigravity CLI（agy，支持 Gemini 4 Neon 等模型，免 API Key 直接用已登录账号）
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
  agy: { label: 'Gemini (AGY)', terminal: 'Antigravity CLI' },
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
  agy路径: ['agyPath', 'agy'],
  agy模型: ['agyModel', 'gemini-4-hydrogen-medium'],
  agy快速模型: ['agyFastModel', 'gemini-4-hydrogen-low'],
  寻源后端: ['scoutBackend', ''],
  寻源模型: ['scoutModel', ''],
};
const AI_HELP = [
  '- **AI后端**：claude / codex / deepseek / dsh / agy 五选一，改完立即生效（不用重启 Obsidian）',
  '- **claude路径**：claude 程序的位置（PowerShell 里运行 `where.exe claude` 可查）。可以写 `%USERPROFILE%` 这样的环境变量；找不到时会自动在常见位置找。deepseek 后端也用它',
  '- **codex路径**：codex 程序的位置，一般保持 codex 即可（`where.exe codex` 可查）',
  '- **codex模型 / codex快速模型**：留空 = Codex 默认模型；快速模型用于划线提问等轻任务',
  '- **deepseek接口**：Anthropic 兼容接口地址。换成 Kimi、智谱等的兼容地址也能用',
  '- **deepseek密钥变量**：存 API Key 的 Windows 环境变量名（Key 本身不要写在这里，这个文件会被同步）',
  '- **deepseek模型 / deepseek快速模型**：想更强可把 deepseek模型 改成 deepseek-v4-pro（更贵）',
  '- **dsh路径**：DeepSeek Harness 命令行（`dsh.cmd`）的位置；留 `dsh` 表示在 PATH 里找（`where.exe dsh` 可查）。dsh 后端用一次性的 `dsh headless`，需要 DEEPSEEK_API_KEY 环境变量（和 deepseek 后端共用同一个变量）',
  '- **agy路径**：Antigravity CLI（`agy.exe`）的位置；留 `agy` 表示在 PATH 里找（`where.exe agy` 可查），找不到会自动试常见安装位置',
  '- **agy模型 / agy快速模型**：默认 `gemini-4-hydrogen-medium` / `gemini-4-hydrogen-low`（运行 `agy models` 查看可用模型，也可按 `Ctrl+Shift+S` →「🤖 切换 AI 模型」随时一键降档省额度）；快速模型用于划线提问等轻任务',
  '- **寻源后端 / 寻源模型**：用于「📚 模块探路寻源」。留空＝当前后端支持原生实时搜索（agy / claude / codex）就直接用，若当前是 deepseek / dsh 则自动借用本机已安装的 agy 或 claude，无需来回改 AI后端',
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
const NATIVE_SEARCH_BACKENDS = new Set(['agy', 'claude', 'codex']);
const hasNativeSearch = (backend) => NATIVE_SEARCH_BACKENDS.has(String(backend || '').toLowerCase());

/** 为「模块探路寻源」解析实际使用的后端配置：优先使用 寻源后端；留空且当前后端无原生搜索时自动借用本机已安装的强搜索后端。 */
function resolveScoutSettings(s) {
  const explicit = String(s.scoutBackend || '').toLowerCase().trim();
  let chosen = explicit && BACKENDS[explicit] ? explicit : s.backend;
  let autoSwitched = false;
  if (!explicit && !hasNativeSearch(chosen)) {
    for (const cand of ['agy', 'claude']) {
      const test = { ...s, backend: cand };
      if (!resolveProgram(test)) { chosen = cand; autoSwitched = true; break; }
    }
  }
  const scout = { ...s, backend: chosen };
  const model = String(s.scoutModel || '').trim();
  const nativeSearch = hasNativeSearch(chosen);
  return { settings: scout, model, nativeSearch, autoSwitched, label: label(scout) };
}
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
  if (s.backend === 'agy') {
    const p = findAgy(s);
    if (p) { s.agyPath = p; return null; }
    return `找不到 Antigravity CLI（学习设置里的 agy路径：${s.agyPath}）。在 PowerShell 运行 where.exe agy，把结果填进去`;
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

// Antigravity CLI（agy.exe）的位置：设置项优先，其次常见安装位置和 PATH
function findAgy(s) {
  const tried = [expandEnv(s.agyPath)];
  if (WIN && process.env.LOCALAPPDATA) tried.push(path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe'));
  for (const p of tried) { try { if (p && fs.existsSync(p) && fs.statSync(p).isFile()) return p; } catch (_) {} }
  try {
    const out = require('child_process').execFileSync(WIN ? 'where.exe' : 'which', ['agy'], { encoding: 'utf8', timeout: 3000, windowsHide: true });
    return out.split(/\r?\n/).map((x) => x.trim()).find((x) => x && fs.existsSync(x)) || null;
  } catch (_) { return null; }
}

function parseAgyStream(raw) {
  let result = null;
  let delta = '';
  for (const line of String(raw || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t[0] !== '{') continue;
    let obj;
    try { obj = JSON.parse(t); } catch (_) { continue; }
    if (obj.event === 'result' && obj.result) result = obj.result;
    else if (obj.event === 'step_update' && obj.step_update && obj.step_update.step_type === 'agent_response' && obj.step_update.text_delta) {
      delta += obj.step_update.text_delta;
    }
  }
  return { result, delta };
}

function shortPath(p) {
  const s = String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (!s) return '';
  const parts = s.split('/').filter(Boolean);
  const tail = parts.length > 2 ? parts.slice(-2).join('/') : parts.join('/');
  return tail.length > 42 ? '…' + tail.slice(-41) : tail;
}

function shortText(t, max = 44) {
  const s = String(t || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function describeAgyTool(name, params) {
  const n = String(name || '');
  const p = params && typeof params === 'object' ? params : {};
  const fp = shortPath(p.Path || p.AbsolutePath || p.TargetFile || p.File || p.DirectoryPath || p.SearchDirectory || '');
  if (/^(read_file|view_file|view_file_outline|view_code_item)$/i.test(n)) return `📖 读取 ${fp || '文件'}`;
  if (/^(write_file|write_to_file)$/i.test(n)) return `✏️ 写入 ${fp || '文件'}`;
  if (/^(edit_file|replace_file_content|multi_replace_file_content|sed_file)$/i.test(n)) return `📝 修改 ${fp || '文件'}`;
  if (/^(list_dir|find_by_name)$/i.test(n)) return `📂 查看目录 ${fp || '.'}`;
  if (/^grep_search$/i.test(n)) return `🔎 检索笔记：${shortText(p.Query || p.Pattern || '') || '关键词'}`;
  if (/^search_web$/i.test(n)) return `🌐 联网搜索：${shortText(p.query || p.Query || '') || '资料'}`;
  if (/^read_url_content$/i.test(n)) return `🌐 读取网页：${shortText(p.Url || p.url || '') || '页面'}`;
  if (/^run_command$/i.test(n)) return `💻 执行命令：${shortText(p.toolSummary || p.CommandLine || '') || '终端命令'}`;
  if (/^update_focus$/i.test(n)) return `🎯 ${shortText(p.focus || '') || '切换阶段'}`;
  if (/^update_steps$/i.test(n)) return '📋 更新执行步骤';
  return `🔧 调用工具：${n || '未知'}`;
}

function parseAgyEventLine(line, state) {
  const t = String(line || '').trim();
  if (!t || t[0] !== '{') return null;
  let obj;
  try { obj = JSON.parse(t); } catch (_) { return null; }
  if (obj.event === 'init') {
    const m = obj.init && obj.init.model;
    return { status: m ? `已启动（${m}），正在理解任务…` : '已启动，正在理解任务…', log: m ? `🚀 启动模型：${m}` : '🚀 已启动' };
  }
  if (obj.event === 'step_update' && obj.step_update) {
    const u = obj.step_update;
    if (u.step_type === 'tool') {
      const name = u.tool_name || (u.tool_info && u.tool_info.name) || '';
      const params = (u.tool_info && u.tool_info.parameters) || {};
      const desc = describeAgyTool(name, params);
      const key = `${u.step_index}:${name}`;
      if (u.state === 'ERROR') {
        return { status: `⚠️ ${desc}（失败，尝试继续）`, log: `⚠️ ${desc}（失败）` };
      }
      if (u.state === 'DONE') {
        const first = !state.seenTools.has(key);
        if (first) state.seenTools.add(key);
        return { status: '🧠 正在思考下一步…', log: first ? desc : null };
      }
      if (!state.seenTools.has(key)) {
        state.seenTools.add(key);
        return { status: desc, log: desc };
      }
      return { status: desc, log: null };
    }
    if (u.step_type === 'agent_response') {
      if (u.text_delta) {
        state.textLen += u.text_delta.length;
        const firstGen = !state.genLogged;
        if (firstGen) state.genLogged = true;
        return {
          status: `✍️ 正在生成内容（已输出 ${state.textLen} 字）…`,
          log: firstGen ? '✍️ 开始生成正文内容…' : null,
        };
      }
      if (u.state === 'DONE' && state.textLen === 0) {
        return { status: '🧠 思考完成，准备下一步操作…', log: null };
      }
    }
  }
  if (obj.event === 'result') {
    const err = obj.result && obj.result.status === 'ERROR';
    return { status: err ? '❌ 执行出错' : '✅ 已完成，正在整理结果…', log: err ? '❌ 执行出错' : '✅ 生成完成' };
  }
  return null;
}

function formatElapsed(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

/** 在 Obsidian 右下角显示实时进度浮窗（非阻塞，可折叠/关闭；无 DOM 环境自动退化为空实现）。 */
function createProgressBox(title, { minutes = 25 } = {}) {
  const noop = { update() {}, close() {} };
  if (typeof document === 'undefined' || !document.body) return noop;
  try {
    let stack = document.getElementById('study-ai-progress-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'study-ai-progress-stack';
      stack.style.cssText = 'position:fixed;right:18px;bottom:36px;z-index:9999;display:flex;flex-direction:column;gap:8px;width:348px;max-width:calc(100vw - 36px);pointer-events:none;font-family:var(--font-interface);';
      document.body.appendChild(stack);
    }
    const card = document.createElement('div');
    card.style.cssText = 'pointer-events:auto;background:var(--background-secondary);border:1px solid var(--background-modifier-border);border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,0.22);overflow:hidden;color:var(--text-normal);font-size:12px;line-height:1.45;';

    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;background:var(--background-secondary-alt,var(--background-primary-alt));border-bottom:1px solid var(--background-modifier-border);';
    const titleEl = document.createElement('div');
    titleEl.textContent = `⏳ ${title}`;
    titleEl.style.cssText = 'font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;';
    const right = document.createElement('div');
    right.style.cssText = 'display:flex;align-items:center;gap:6px;flex-shrink:0;color:var(--text-muted);font-variant-numeric:tabular-nums;';
    const timerEl = document.createElement('span');
    timerEl.textContent = `00:00 / ${minutes}m`;
    const toggleBtn = document.createElement('button');
    toggleBtn.textContent = '▾';
    toggleBtn.title = '折叠 / 展开进度详情';
    toggleBtn.style.cssText = 'border:none;background:transparent;color:var(--text-muted);cursor:pointer;padding:0 3px;font-size:12px;line-height:1;box-shadow:none;';
    const closeBtn = document.createElement('button');
    closeBtn.textContent = '×';
    closeBtn.title = '隐藏进度框（后台任务继续运行）';
    closeBtn.style.cssText = 'border:none;background:transparent;color:var(--text-muted);cursor:pointer;padding:0 3px;font-size:14px;line-height:1;box-shadow:none;';
    right.append(timerEl, toggleBtn, closeBtn);
    head.append(titleEl, right);

    const body = document.createElement('div');
    body.style.cssText = 'padding:8px 10px;display:flex;flex-direction:column;gap:6px;';
    const statusEl = document.createElement('div');
    statusEl.textContent = '🚀 正在启动 Antigravity…';
    statusEl.style.cssText = 'padding:5px 8px;border-radius:5px;background:var(--background-primary);border-left:3px solid var(--interactive-accent);color:var(--text-normal);word-break:break-word;user-select:text;';
    const logEl = document.createElement('div');
    logEl.style.cssText = 'max-height:112px;overflow-y:auto;padding:5px 7px;border-radius:5px;background:var(--background-primary-alt,var(--background-primary));color:var(--text-muted);font-family:var(--font-monospace);font-size:11px;line-height:1.45;white-space:pre-wrap;word-break:break-word;user-select:text;';
    body.append(statusEl, logEl);
    card.append(head, body);
    stack.appendChild(card);

    let collapsed = false;
    toggleBtn.addEventListener('click', () => {
      collapsed = !collapsed;
      body.style.display = collapsed ? 'none' : 'flex';
      toggleBtn.textContent = collapsed ? '▸' : '▾';
    });

    const startedAt = Date.now();
    let lastActivityAt = startedAt;
    let baseStatus = statusEl.textContent;
    const logs = [];
    let closed = false;

    const renderStatus = () => {
      const idleSec = Math.floor((Date.now() - lastActivityAt) / 1000);
      statusEl.textContent = idleSec >= 25 ? `${baseStatus}（等待响应 ${idleSec}s）` : baseStatus;
    };

    const tick = setInterval(() => {
      if (closed) return;
      timerEl.textContent = `${formatElapsed(Date.now() - startedAt)} / ${minutes}m`;
      renderStatus();
    }, 1000);

    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(tick);
      try {
        card.remove();
        if (stack && !stack.childElementCount) stack.remove();
      } catch (_) {}
    };
    closeBtn.addEventListener('click', close);

    const update = (status, logLine) => {
      if (closed) return;
      lastActivityAt = Date.now();
      if (status) baseStatus = status;
      renderStatus();
      if (logLine) {
        const line = `[${formatElapsed(lastActivityAt - startedAt)}] ${logLine}`;
        logs.push(line);
        if (logs.length > 30) logs.shift();
        logEl.textContent = logs.join('\n');
        logEl.scrollTop = logEl.scrollHeight;
      }
    };

    return { update, close };
  } catch (_) {
    return noop;
  }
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
  if (s.backend === 'agy') {
    // agy 后台非交互模式：用 stream-json 走 stdin/stdout（绕开 Windows 命令行长度限制和引号转义）。
    // 注意：agy headless 默认处于 request-review 模式，任何需要审批的工具（包括模型列目录用的 run_command）
    // 都会被自动拒绝，并导致 agy 以 exit code 0 + 空 response 直接中止。
    // 因此后台非交互调用统一加 --dangerously-skip-permissions，只读约束由各动作提示词保证。
    const m = FAST.test(model) ? (s.agyFastModel || s.agyModel) : CLAUDE_ALIAS.test(model) || !model ? s.agyModel : model;
    const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands', '--dangerously-skip-permissions'];
    if (m) args.push('--model', m);
    return { cmd: s.agyPath || 'agy', args, env: {} };
  }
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
  const { edit = true, minutes = 10, model = '', progressTitle = '', onProgress = null } = opts;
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
    const progressBox = s.backend === 'agy' && progressTitle ? createProgressBox(progressTitle, { minutes }) : null;
    const emitProgress = (status, logLine) => {
      if (progressBox) progressBox.update(status, logLine);
      if (typeof onProgress === 'function') { try { onProgress({ status, log: logLine }); } catch (_) {} }
    };
    const agyState = { buf: '', seenTools: new Set(), textLen: 0, genLogged: false, lastRetryLogAt: 0 };
    const cleanup = () => { clearTimeout(timer); if (progressBox) progressBox.close(); };
    const timer = setTimeout(() => { if (!done) { done = true; cleanup(); try { child.kill(); } catch (_) {} reject(new Error(`超过 ${minutes} 分钟没有完成，已停止`)); } }, minutes * 60 * 1000);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      out += d;
      if (s.backend === 'agy' && (progressBox || onProgress)) {
        agyState.buf += d;
        let idx;
        while ((idx = agyState.buf.indexOf('\n')) !== -1) {
          const line = agyState.buf.slice(0, idx);
          agyState.buf = agyState.buf.slice(idx + 1);
          const ev = parseAgyEventLine(line, agyState);
          if (ev) emitProgress(ev.status, ev.log);
        }
      }
    });
    child.stderr.on('data', (d) => {
      err += d;
      if (err.length > 200000) err = err.slice(-100000);
      if (s.backend === 'agy' && (progressBox || onProgress) && /retry|timeout|deadline exceeded|EOF|reset by peer/i.test(d)) {
        const now = Date.now();
        if (now - agyState.lastRetryLogAt > 15000) {
          agyState.lastRetryLogAt = now;
          emitProgress('⚠️ 网络波动，Antigravity 正在重试…', '⚠️ 网络波动，等待重试…');
        }
      }
    });
    child.on('error', (e) => {
      if (done) return; done = true; cleanup();
      const which = s.backend === 'codex' ? 'codex路径' : s.backend === 'dsh' ? 'dsh路径' : s.backend === 'agy' ? 'agy路径' : 'claude路径';
      reject(new Error(e.code === 'ENOENT' ? `找不到程序 ${call.cmd}，请检查「学习设置.md」里的 ${which}` : e.message));
    });
    child.on('close', (code) => {
      if (done) return; done = true; cleanup();
      if (s.backend === 'agy') {
        const { result, delta } = parseAgyStream(out);
        if (result && result.status === 'ERROR') {
          const msg = String(result.error || err.trim() || `${label(s)} 执行失败`);
          return reject(quotaError(s, msg) || new Error(msg));
        }
        const text = ((result && result.response) || delta || '').trim();
        if (code !== 0 && !text) {
          const tail = err.trim().split('\n').slice(-15).join('\n');
          return reject(quotaError(s, tail) || new Error(tail || `${label(s)} 退出码 ${code}`));
        }
        const q = code !== 0 ? quotaError(s, text) : text.length < 400 ? quotaError(s, text, true) : null;
        if (q) return reject(q);
        if (code !== 0 && text.length < 400) return reject(new Error(text));
        if (!text) {
          const denied = result && Array.isArray(result.denied_actions) && result.denied_actions.length
            ? `权限被拒：${result.denied_actions.map((a) => a.display_name || a.action).join(', ')}`
            : '';
          const tail = err.trim().split('\n').slice(-5).join(' ').trim();
          const detail = [denied, tail].filter(Boolean).join('；');
          return reject(new Error(detail ? `${label(s)} 没有返回内容（${detail}）` : `${label(s)} 没有返回内容`));
        }
        return resolve(cleanOutput(text));
      }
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
    child.stdin.end(s.backend === 'agy' ? JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n' : prompt, 'utf8');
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
  if (s.backend === 'agy') {
    const exe = findAgy(s) || s.agyPath || 'agy';
    const launch = needShell(exe) ? `call "${exe}"` : `"${exe}"`;
    lines.push(s.agyModel ? `${launch} --model ${s.agyModel}` : launch);
    const file = path.join(os.tmpdir(), 'study-ai-agy.cmd');
    fs.writeFileSync(file, lines.join('\r\n') + '\r\n', 'utf8');
    return file;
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

const MODEL_PRESETS = {
  agy: [
    { label: '🟢 省额度 · Gemini 4 Hydrogen (Low)', model: 'gemini-4-hydrogen-low', fast: 'gemini-4-hydrogen-low' },
    { label: '🔵 均衡推荐 · Gemini 4 Hydrogen (Medium)', model: 'gemini-4-hydrogen-medium', fast: 'gemini-4-hydrogen-low' },
    { label: '🟢 省额度 · Gemini 4 Carbon (Low)', model: 'gemini-4-carbon-low', fast: 'gemini-4-carbon-low' },
    { label: '🔵 均衡 · Gemini 4 Carbon (Medium)', model: 'gemini-4-carbon-medium', fast: 'gemini-4-carbon-low' },
    { label: '🟢 省额度 · Gemini 4 Neon (Low)', model: 'gemini-4-neon-low', fast: 'gemini-4-neon-low' },
    { label: '🔵 均衡 · Gemini 4 Neon (Medium)', model: 'gemini-4-neon-medium', fast: 'gemini-4-neon-low' },
    { label: '🔴 深度高耗 · Gemini 4 Hydrogen (High)', model: 'gemini-4-hydrogen-high', fast: 'gemini-4-hydrogen-low' },
    { label: '🔴 深度高耗 · Gemini 4 Neon (High)', model: 'gemini-4-neon-high', fast: 'gemini-4-neon-low' },
    { label: '🟣 省额度 · Claude Sonnet 5.5 (Low)', model: 'claude-sonnet-5-5-low', fast: 'claude-sonnet-5-5-low' },
    { label: '🟣 均衡 · Claude Sonnet 5.5 (Medium)', model: 'claude-sonnet-5-5-medium', fast: 'claude-sonnet-5-5-low' },
    { label: '🟣 深度高耗 · Claude Opus 5.5 (Medium)', model: 'claude-opus-5-5-medium', fast: 'claude-sonnet-5-5-low' },
  ],
  deepseek: [
    { label: '🟢 极省额度 · deepseek-flash（默认）', model: 'deepseek-flash', fast: 'deepseek-flash' },
    { label: '🔵 均衡 · deepseek-chat', model: 'deepseek-chat', fast: 'deepseek-flash' },
    { label: '🔴 深度推理 · deepseek-reasoner', model: 'deepseek-reasoner', fast: 'deepseek-flash' },
  ],
  claude: [
    { label: '🟢 省额度 · haiku（批改/提问均走快速模型）', model: 'haiku', fast: 'haiku' },
    { label: '🔵 均衡 · 默认模型（批改跟随默认，提问走 haiku）', model: '', fast: 'haiku' },
  ],
  codex: [
    { label: '🔵 默认模型（留空使用 Codex CLI 默认配置）', model: '', fast: '' },
    { label: '🟢 省额度 · gpt-5-mini', model: 'gpt-5-mini', fast: 'gpt-5-mini' },
  ],
  dsh: [
    { label: '🔵 默认模型（由 DeepSeek Harness 配置决定）', model: '', fast: '' },
  ],
};

function currentModelLabel(s) {
  if (!s) return '';
  if (s.backend === 'agy') return s.agyModel || '默认';
  if (s.backend === 'deepseek') return s.apiModel || 'deepseek-flash';
  if (s.backend === 'codex') return s.codexModel || 'Codex默认';
  if (s.backend === 'claude') return s.gradeModel || 'Claude默认';
  return label(s);
}

/** 实时调用 `agy models` 获取可用模型列表（失败返回空数组，调用方回退到 MODEL_PRESETS） */
function listAgyModels(s) {
  const exe = findAgy(s) || (s && s.agyPath) || 'agy';
  try {
    const out = require('child_process').execFileSync(exe, ['models'], {
      encoding: 'utf8', timeout: 6000, windowsHide: true,
    });
    const list = [];
    for (const line of String(out || '').split(/\r?\n/)) {
      const m = line.trim().match(/^([a-z0-9][a-z0-9._-]+)\s+(.+)$/i);
      if (m && !/^fetching$/i.test(m[1])) list.push({ model: m[1].trim(), title: m[2].trim() });
    }
    return list;
  } catch (_) { return []; }
}

// Templater 要求 Scripts 文件夹里每个文件都导出函数，所以导出一个函数并把工具挂在上面
function lib_ai() { return 'lib_ai 是学习工作流的内部模块，不用直接调用'; }
Object.assign(lib_ai, { AI_KEYS, AI_HELP, BACKENDS, MODEL_PRESETS, currentModelLabel, listAgyModels, readAISettings, buildCall, run, terminalLauncher, label, terminalName, resolveProgram, hasNativeSearch, resolveScoutSettings, cleanOutput, quotaError, fixTablePipes, parseAgyEventLine, createProgressBox });
module.exports = lib_ai;
