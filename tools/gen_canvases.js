/**
 * tools/gen_canvases.js — 命令行一次性为库内所有学习项目生成并校验 知识地图.canvas
 * 用法：node tools/gen_canvases.js --vault "E:\Obsidian_files\study-with-ai"
 */
const fs = require('fs');
const path = require('path');
const core = require('../vault/Scripts/lib_core.js');
const canvasLib = require('../vault/Scripts/lib_canvas.js');

const args = process.argv.slice(2);
const vi = args.indexOf('--vault');
const vault = vi !== -1 ? args[vi + 1] : '';
if (!vault) { console.error('Usage: node tools/gen_canvases.js --vault <path>'); process.exit(1); }

const studyRoot = path.join(vault, '学习');
for (const ent of fs.readdirSync(studyRoot, { withFileTypes: true })) {
  if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
  const projPath = path.join(studyRoot, ent.name);
  const claudePath = path.join(projPath, 'CLAUDE.md');
  const progPath = path.join(projPath, '进度.md');
  if (!fs.existsSync(claudePath) || !fs.existsSync(progPath)) continue;

  const projectDir = `学习/${ent.name}`;
  const claudeMd = fs.readFileSync(claudePath, 'utf8');
  const skill = core.isSkillMode(claudeMd);
  const progress = fs.readFileSync(progPath, 'utf8');
  const progressRows = core.parseProgressRows(progress);
  const chDir = path.join(projPath, '章节');
  const existingFiles = new Set(
    fs.existsSync(chDir) ? fs.readdirSync(chDir).filter((f) => f.endsWith('.md')).map((f) => `${projectDir}/章节/${f}`) : []
  );
  const weakUnits = new Set();
  const weakSec = (progress.match(/## 薄弱点\n([\s\S]*?)(?=\n## |$)/) || [])[1] || '';
  for (const line of weakSec.split('\n')) {
    if (!/^\|/.test(line) || !/待巩固/.test(line)) continue;
    const m = line.match(/\/(\d+)-/);
    if (m) weakUnits.add(m[1].padStart(2, '0'));
  }

  let canvas;
  if (skill) {
    const roadmapText = fs.existsSync(path.join(projPath, '路线图.md')) ? fs.readFileSync(path.join(projPath, '路线图.md'), 'utf8') : '';
    canvas = canvasLib.buildSkillCanvas({ projectDir, name: ent.name, roadmapText, progressRows, existingFiles, weakUnits });
  } else {
    const bpText = fs.existsSync(path.join(projPath, '阅读蓝图.md')) ? fs.readFileSync(path.join(projPath, '阅读蓝图.md'), 'utf8') : '';
    canvas = canvasLib.buildBookCanvas({ projectDir, name: ent.name, blueprintMap: core.parseBlueprintRows(bpText), progressRows, existingFiles, weakUnits });
  }
  const v = canvasLib.validateCanvas(canvas);
  if (!v.ok) { console.error(`INVALID canvas for ${ent.name}:`, v.errors); process.exit(1); }
  fs.writeFileSync(path.join(projPath, '知识地图.canvas'), JSON.stringify(canvas, null, 2), 'utf8');
  console.log(`OK ${projectDir}/知识地图.canvas (${canvas.nodes.length} nodes, ${canvas.edges.length} edges)`);
}
