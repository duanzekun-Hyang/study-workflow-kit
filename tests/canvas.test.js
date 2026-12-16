const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const core = require('../vault/Scripts/lib_core.js');
const canvasLib = require('../vault/Scripts/lib_canvas.js');

test('lib_canvas exports a Templater-compatible function', () => {
  assert.equal(typeof canvasLib, 'function');
  assert.equal(canvasLib(), canvasLib);
  assert.equal(typeof canvasLib.buildSkillCanvas, 'function');
});

test('buildSkillCanvas: lays out modules as bottom z-index groups with status colors and passes JSON Canvas 1.0 schema', () => {
  const roadmap = [
    '## 模块一：基础',
    '| 序号 | 课名 | 一句话目标 |',
    '|---|---|---|',
    '| 01 | 目录结构 | 学会目录 |',
    '| 02 | 文本处理 | 学会三剑客 |',
    '## 模块二：进阶',
    '| 序号 | 课名 | 一句话目标 |',
    '|---|---|---|',
    '| 03 | 权限 | 学会权限 |',
  ].join('\n');
  const rows = [
    { link: '学习/demo/章节/01-目录结构', status: '已掌握', no: 1, base: '01-目录结构' },
    { link: '学习/demo/章节/02-文本处理', status: '读前', no: 2, base: '02-文本处理' },
    { link: '学习/demo/章节/03-权限', status: '未开始', no: 3, base: '03-权限' },
  ];
  const existing = new Set(['学习/demo/章节/01-目录结构.md', '学习/demo/章节/02-文本处理.md']);
  const c = canvasLib.buildSkillCanvas({
    projectDir: '学习/demo', name: 'demo', roadmapText: roadmap,
    progressRows: rows, existingFiles: existing, weakUnits: new Set(['02']),
  });
  const v = canvasLib.validateCanvas(c);
  assert.equal(v.ok, true, JSON.stringify(v.errors));

  const n1 = c.nodes.find((n) => n.id === 'unit-01');
  const n2 = c.nodes.find((n) => n.id === 'unit-02');
  const n3 = c.nodes.find((n) => n.id === 'unit-03');
  assert.equal(n1.type, 'file');
  assert.equal(n1.color, '4'); // 已掌握=绿
  assert.equal(n2.color, '1'); // 有薄弱点=红优先
  assert.equal(n3.type, 'text'); // 尚未建文件
});

test('buildBookCanvas: generates valid JSON Canvas 1.0 for book projects', () => {
  const rows = [
    { link: '学习/书/章节/00-引言', status: '读前', no: 0, base: '00-引言' },
    { link: '学习/书/章节/01-第一章', status: '未开始', no: 1, base: '01-第一章' },
  ];
  const c = canvasLib.buildBookCanvas({
    projectDir: '学习/书', name: '共智',
    blueprintMap: { 0: { plan: '精读' }, 1: { plan: '略读' } },
    progressRows: rows, existingFiles: new Set(['学习/书/章节/00-引言.md']),
  });
  const v = canvasLib.validateCanvas(c);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.equal(c.nodes.find((n) => n.id === 'chap-00').type, 'file');
  assert.equal(c.nodes.find((n) => n.id === 'chap-01').type, 'text');
});

test('validateCanvas catches non-integer coordinates, broken edge endpoints, and wrong group z-index', () => {
  const bad = {
    nodes: [
      { id: 't1', type: 'text', text: 'hi', x: 0.5, y: 0, width: 100, height: 100 },
      { id: 'g1', type: 'group', x: 0, y: 0, width: 200, height: 200 },
    ],
    edges: [{ id: 'e1', fromNode: 't1', toNode: 'missing' }],
  };
  const v = canvasLib.validateCanvas(bad);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.includes('整数')));
  assert.ok(v.errors.some((e) => e.includes('z-index')));
  assert.ok(v.errors.some((e) => e.includes('toNode')));
});

test('real vault regression: linux运维 (32 lessons) builds a valid JSON Canvas 1.0', () => {
  const base = 'E:/Obsidian_files/study-with-ai/学习/linux运维';
  if (!fs.existsSync(path.join(base, '进度.md'))) return;
  const roadmap = fs.readFileSync(path.join(base, '路线图.md'), 'utf8');
  const prog = fs.readFileSync(path.join(base, '进度.md'), 'utf8');
  const rows = core.parseProgressRows(prog);
  const existing = new Set(
    fs.readdirSync(path.join(base, '章节')).filter((f) => f.endsWith('.md')).map((f) => `学习/linux运维/章节/${f}`)
  );
  const c = canvasLib.buildSkillCanvas({
    projectDir: '学习/linux运维', name: 'linux运维', roadmapText: roadmap,
    progressRows: rows, existingFiles: existing,
  });
  const v = canvasLib.validateCanvas(c);
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.ok(c.nodes.filter((n) => n.type === 'group').length >= 4, 'should detect multiple modules');
  assert.ok(c.nodes.filter((n) => n.type === 'file').length >= 20, 'should link existing lesson files');
});
