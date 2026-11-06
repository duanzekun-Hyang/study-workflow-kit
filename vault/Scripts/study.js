/**
 * 学习助手（Templater 用户脚本）  快捷键建议：Ctrl+Shift+S
 * 这个文件只是一个「加载器」：每次按快捷键都重新读取 Scripts/lib_study.js（学习助手的主体）。
 * 好处：升级套件（双击 更新.cmd）后马上生效，不用重启 Obsidian。
 */
const path = require('path');

async function study(tp) {
  const app = tp.app || window.app;
  const tpl = app.plugins && app.plugins.plugins && app.plugins.plugins['templater-obsidian'];
  const folder = (tpl && tpl.settings && tpl.settings.user_scripts_folder) || 'Scripts';
  const file = path.join(app.vault.adapter.getBasePath(), folder, 'lib_study.js');
  let main;
  try {
    try { delete require.cache[require.resolve(file)]; } catch (_) {}
    main = require(file);
    try { window.__studyLib = main; } catch (_) {}
  } catch (e) {
    new tp.obsidian.Notice(`❌ 找不到或读不了 ${folder}/lib_study.js：${e.message}\n请在套件文件夹里重新双击「安装.cmd」`, 15000);
    return tp.file.selection ? tp.file.selection() || '' : '';
  }
  return main(tp);
}

module.exports = study;
