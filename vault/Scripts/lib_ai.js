/**
 * AI 后端适配层（学习工作流 v3.2）——不是快捷键脚本，被 study.js / ask_claude.js / open_claude.js 共用。
 * 在库根目录「学习设置.md」里改「AI后端」即可切换：
 *   claude   = Claude Code（Claude 订阅登录）
 *   codex    = OpenAI Codex CLI（ChatGPT 账号登录）
 *   deepseek = Claude Code 程序 + DeepSeek 的 Anthropic 兼容接口（按量付费 API Key）
 *              （接口地址/模型可改，所以 Kimi、智谱等提供 Anthropic 兼容接口的服务也能用）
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
};
// 设置项：中文键 → 内部名、默认值
const AI_KEYS = {
  AI后端: ['backend', 'claude'],
  claude路径: ['claudePath', path.join(os.homedir(), '.local', 'bin', WIN ? 'claude.exe' : 'claude')],
  codex路径: ['codexPath', 'codex'],
  codex模型: ['codexModel', ''],
  codex快速模型: ['codexFastModel', ''],
  deepseek接口: ['apiBase', 'https://api.deepseek.com/anthropic'],
  deepseek密钥变量: ['apiKeyVar', 'DEEPSEEK_API_KEY'],
  deepseek模型: ['apiModel', 'deepseek-flash'],
  deepseek快速模型: ['apiFastModel', 'deepseek-flash'],
};
const AI_HELP = [
  '- **AI后端**：claude / codex / deepseek 三选一，改完立即生效（不用重启 Obsidian）',
  '- **claude路径**：claude 程序的位置（PowerShell 里运行 `where.exe claude` 可查）。deepseek 后端也用它',
  '- **codex路径**：codex 程序的位置，一般保持 codex 即可（`where.exe codex` 可查）',
  '- **codex模型 / codex快速模型**：留空 = Codex 默认模型；快速模型用于划线提问等轻任务',
  '- **deepseek接口**：Anthropic 兼容接口地址。换成 Kimi、智谱等的兼容地址也能用',
  '- **deepseek密钥变量**：存 API Key 的 Windows 环境变量名（Key 本身不要写在这里，这个文件会被同步）',
  '- **deepseek模型 / deepseek快速模型**：想更强可把 deepseek模型 改成 deepseek-v4-pro（更贵）',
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

/** 生成一次后台调用的命令行。model 用 Claude 的叫法（haiku = 快速；空 = 默认），这里翻译成各后端自己的模型。 */
function buildCall(s, { edit = true, model = '' } = {}) {
  if (s.backend === 'codex') {
    const m = FAST.test(model) ? s.codexFastModel : CLAUDE_ALIAS.test(model) || !model ? s.codexModel : model;
    const args = ['exec', '--skip-git-repo-check', '--color', 'never', '--sandbox', edit ? 'workspace-write' : 'read-only'];
    if (m) args.push('-m', m);
    if (edit) args.push('-c', 'web_search=live');
    args.push('-');
    return { cmd: s.codexPath || 'codex', args, env: {} };
  }
  const args = ['-p'];
  if (model) args.push('--model', model);
  if (edit) args.push('--permission-mode', 'acceptEdits', '--allowedTools', 'WebSearch', 'WebFetch');
  return { cmd: s.claudePath, args, env: s.backend === 'deepseek' ? apiEnv(s) : {} };
}

// Windows 上 npm 装的 codex / claude 是 .cmd 文件，必须经过 cmd 才能启动
const needShell = (cmd) => WIN && !/\.exe$/i.test(cmd);
const q = (a) => (/[\s"&|<>^()]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);

/** 后台运行 AI：prompt 走标准输入，返回最终回答文本。 */
function run(s, prompt, cwd, { edit = true, minutes = 10, model = '' } = {}) {
  return new Promise((resolve, reject) => {
    let call;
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
      const which = s.backend === 'codex' ? 'codex路径' : 'claude路径';
      reject(new Error(e.code === 'ENOENT' ? `找不到程序 ${call.cmd}，请检查「学习设置.md」里的 ${which}` : e.message));
    });
    child.on('close', (code) => {
      if (done) return; done = true; clearTimeout(timer);
      const text = out.trim();
      if (code !== 0 && !text) {
        const tail = err.trim().split('\n').slice(-15).join('\n');
        return reject(new Error(tail || `${label(s)} 退出码 ${code}`));
      }
      if (!text) return reject(new Error(`${label(s)} 没有返回内容`));
      resolve(text);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt, 'utf8');
  });
}

/** 打开交互终端用的 .cmd 启动文件（放在系统临时目录，不进笔记库；不含 API Key，只引用环境变量）。 */
function terminalLauncher(s) {
  const lines = ['@echo off', 'chcp 65001 >nul'];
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
Object.assign(lib_ai, { AI_KEYS, AI_HELP, BACKENDS, readAISettings, buildCall, run, terminalLauncher, label, terminalName });
module.exports = lib_ai;
