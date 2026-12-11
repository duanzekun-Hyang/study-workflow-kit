/**
 * 一键打开 AI 终端（Templater 用户脚本）
 * 在当前笔记所属的学习项目文件夹（向上找到 CLAUDE.md 的文件夹）里打开终端，
 * 按「学习设置.md」里的 AI后端 启动 Claude Code / Codex / Claude Code（DeepSeek）/ DeepSeek Harness / Antigravity CLI。
 * 只在需要终端时使用，例如导入书籍。
 */
const { spawn } = require('child_process');
const path = require('path');

// 个人设置在库根目录的「学习设置.md」（学习助手第一次运行时自动生成），这里只读取；调用 AI 的部分在 Scripts/lib_ai.js
const os = require('os');
function loadAI(app) {
  const tpl = app.plugins && app.plugins.plugins && app.plugins.plugins['templater-obsidian'];
  const folder = (tpl && tpl.settings && tpl.settings.user_scripts_folder) || 'Scripts';
  const file = path.join(app.vault.adapter.getBasePath(), folder, 'lib_ai.js');
  try { delete require.cache[require.resolve(file)]; } catch (_) {}
  return require(file);
}
function loadSettings(app) {
  const AI = loadAI(app);
  const f = app.vault.getAbstractFileByPath('学习设置.md');
  const fm = f ? ((app.metadataCache.getFileCache(f) || {}).frontmatter || {}) : {};
  const s = { ...AI.readAISettings(fm), askModel: 'haiku', AI };
  if (fm['划线提问模型'] !== undefined) s.askModel = fm['划线提问模型'] || '';
  return s;
}

const PROJECT_MARK = 'CLAUDE.md';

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

function launch(cmd, args, cwd) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(cmd, args, { cwd, detached: true, stdio: 'ignore' }); } catch (_) { return resolve(false); }
    child.on('error', () => resolve(false));
    child.on('spawn', () => { child.unref(); resolve(true); });
  });
}

async function open_claude(tp) {
  const app = tp.app || window.app;
  const { Notice } = tp.obsidian;
  const selection = tp.file.selection() || '';
  const noteDir = tp.file.folder(true);
  let projectDir = findProjectDir(app, noteDir);
  if (projectDir === null) {
    projectDir = !noteDir || noteDir === '/' ? '' : noteDir;
    new Notice('这里还不是学习项目（找不到 CLAUDE.md），已在当前文件夹打开', 6000);
  }
  const cwd = path.join(app.vault.adapter.getBasePath(), projectDir);
  let S, launcher;
  try { S = loadSettings(app); launcher = S.AI.terminalLauncher(S); }
  catch (e) { new Notice('❌ 读取设置或 Scripts/lib_ai.js 失败：' + e.message, 10000); return selection; }
  let ok = await launch('wt.exe', ['-d', cwd, 'cmd', '/k', launcher], cwd);
  if (!ok) ok = await launch('cmd.exe', ['/c', 'start', '', 'cmd', '/k', launcher], cwd);
  const name = S.AI.terminalName(S);
  new Notice(ok ? `已在「${projectDir || '库根目录'}」打开 ${name}` : `❌ 打开终端失败，请检查「学习设置.md」里的 ${S.backend === 'codex' ? 'codex路径' : S.backend === 'dsh' ? 'dsh路径' : S.backend === 'agy' ? 'agy路径' : 'claude路径'}`, 5000);
  return selection;
}

module.exports = open_claude;
