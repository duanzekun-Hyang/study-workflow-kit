const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const lint = require('../vault/Scripts/lib_lint.js');
const backfill = require('../tools/backfill_props.js');

test('Templater Function() loader compatibility: EVERY vault/Scripts/*.js loads without __dirname or shebang errors', () => {
  const scriptsDir = path.join(__dirname, '..', 'vault', 'Scripts');
  for (const name of fs.readdirSync(scriptsDir).filter((f) => f.endsWith('.js'))) {
    const code = fs.readFileSync(path.join(scriptsDir, name), 'utf8');
    assert.ok(!code.startsWith('#!'), `${name} must not start with #! shebang`);
    const mod = { exports: {} };
    const fn = new Function('module', 'exports', 'require', code);
    fn(mod, mod.exports, require);
    assert.equal(typeof mod.exports, 'function', `${name} must export a function for Templater`);
  }
});

test('lintSkillLesson: passes a well-formed 3-part lesson', () => {
  const md = [
    '---', 'type: 章节', '---',
    '## 读前问题\n1. 问题\n   - 我的猜测：',
    '## 讲义\n类比与机制\n> [!question]- ⏸ 停一下自测\n> 答案',
    '## 实操任务\n1. 任务一',
    '## 排障与扩展附录\n> [!note]- 速查\n> 见 [[学习/linux运维/路线图]]',
  ].join('\n\n');
  const r = lint.lintSkillLesson(md, { vaultPaths: new Set(['学习/linux运维/路线图']) });
  assert.equal(r.ok, true);
  assert.equal(r.errors.length, 0);
  assert.equal(r.warnings.length, 0);
});

test('lintSkillLesson: catches missing sections, missing folded self-check, /mnt path, SEO URL, broken link', () => {
  const bad = [
    '## 讲义',
    '运行 /mnt/e/test.sh 参考 https://blog.csdn.net/foo/bar 和 [[不存在/文件]]',
  ].join('\n');
  const r = lint.lintSkillLesson(bad, { vaultPaths: new Set(['存在/文件']) });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('读前问题')));
  assert.ok(r.errors.some((e) => e.includes('停一下自测')));
  assert.ok(r.errors.some((e) => e.includes('/mnt/')));
  assert.ok(r.errors.some((e) => e.includes('csdn.net')));
  assert.ok(r.errors.some((e) => e.includes('失效双链')));
});

test('lintSkillLesson: warns when lesson exceeds 20KB budget', () => {
  const big = '## 读前问题\n## 讲义\n> [!question]- ⏸ 自测\n' + '字'.repeat(8000) + '\n## 实操任务\n## 排障与扩展附录\n';
  const r = lint.lintSkillLesson(big);
  assert.equal(r.ok, true);
  assert.ok(r.warnings.some((w) => w.includes('体积偏大')));
});

test('lintBookChapter: validates required sections and long-chapter reading blocks warning', () => {
  const good = '---\ntype: 章节\nsource: "[[书/01]]"\n---\n## 读前问题\n1. Q\n## 阅读过程记录\n## 我的总结\n';
  const r1 = lint.lintBookChapter(good, { sourceChars: 6000, sourceH2: 5 });
  assert.equal(r1.ok, true);
  assert.ok(r1.warnings.some((w) => w.includes('阅读块')));

  const bad = '## 读前问题\n1. Q\n';
  const r2 = lint.lintBookChapter(bad);
  assert.equal(r2.ok, false);
  assert.ok(r2.errors.some((e) => e.includes('原书来源')));
  assert.ok(r2.errors.some((e) => e.includes('我的总结')));
});

test('lintBilingual: passes aligned chapter and catches truncation or missing image', () => {
  const en = '[[目录]]\n\n# Intro\n\nP1 text.\n\nP2 text.\n\n> ![](img/a.jpg) Quote.\n\nP4 text.\n';
  const biOk = '[[目录]] · [[原文]]\n\n# Intro / 引言\n\nP1 text.\n\n第一段。\n\nP2 text.\n\n第二段。\n\n> ![](img/a.jpg) Quote.\n>\n> 引用。\n\nP4 text.\n\n第四段。\n';
  const rOk = lint.lintBilingual(en, biOk);
  assert.equal(rOk.ok, true);

  const biBad = '# Intro / 引言\n\nP1 text.\n\n第一段。\n';
  const rBad = lint.lintBilingual(en, biBad);
  assert.equal(rBad.ok, false);
  assert.ok(rBad.errors.some((e) => e.includes('遗漏了原文图片')));
  assert.ok(rBad.errors.some((e) => e.includes('段落数偏少')));
});

test('lintQuizBank: enforces 【得分点】, blocks Insight leakage, warns on >2 sub-questions', () => {
  const qGood = '## 第 1 题\n> [!question] 概念\n> 1. 问一？\n> 2. 问二？\n\n【得分点】\n- 要点1\n【/得分点】\n\n**我的回答：**';
  assert.equal(lint.lintQuizBank([qGood]).ok, true);

  const qBad = '## 第 1 题\n> 1. A？\n> 2. B？\n> 3. C？\n★ Insight 杂块\n**我的回答：**';
  const r = lint.lintQuizBank([qBad]);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('得分点')));
  assert.ok(r.errors.some((e) => e.includes('Insight')));
  assert.ok(r.warnings.some((w) => w.includes('3 个编号小问')));
});

test('backfill patchFrontmatter: adds missing keys without touching a single byte of body', () => {
  const orig = '---\ntype: 章节\nstatus: 读前\n---\n# 正文\n- 我的猜测：原封不动\n';
  const res = backfill.patchFrontmatter(orig, { type: 'ignored', project: 'linux运维', unit: '05' });
  assert.equal(res.changed, true);
  assert.match(res.content, /project: "linux运维"/);
  assert.match(res.content, /unit: "05"/);
  assert.equal(res.content.split('---\n')[2], '# 正文\n- 我的猜测：原封不动\n');

  // Idempotent on second run
  const res2 = backfill.patchFrontmatter(res.content, { project: 'linux运维', unit: '05' });
  assert.equal(res2.changed, false);
});

test('Obsidian Bases (.base) schema: every filters block uses and/or/not (never bare YAML array)', () => {
  const viewsDir = path.join(__dirname, '..', 'vault', '视图');
  const files = fs.readdirSync(viewsDir).filter((f) => f.endsWith('.base'));
  assert.ok(files.length >= 4, 'expected 4 .base files');
  for (const name of files) {
    const lines = fs.readFileSync(path.join(viewsDir, name), 'utf8').replace(/\r/g, '').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^(\s*)filters:\s*$/);
      if (!m) continue;
      const baseIndent = m[1].length;
      const next = lines.slice(i + 1).find((l) => l.trim() && !l.trim().startsWith('#')) || '';
      const nm = next.match(/^(\s*)(.*)$/);
      assert.ok(nm && nm[1].length > baseIndent, `${name}:${i + 1} filters block is empty`);
      assert.match(nm[2], /^(and|or|not):/, `${name}:${i + 1} filters must use and/or/not key, got: ${nm[2]}`);
    }
    for (let i = 0; i < lines.length; i++) {
      const sm = lines[i].match(/^(\s*)sort:\s*$/);
      if (!sm) continue;
      const baseIndent = sm[1].length;
      const next = lines.slice(i + 1).find((l) => l.trim() && !l.trim().startsWith('#')) || '';
      const nm = next.match(/^(\s*)(.*)$/);
      assert.ok(nm && nm[1].length > baseIndent, `${name}:${i + 1} sort block is empty`);
      assert.match(nm[2], /^-\s+property:\s+\S+/, `${name}:${i + 1} sort items must start with "- property:", got: ${nm[2]}`);
    }
  }
});

test('real vault regression: Chapter 00 bilingual passes lintBilingual', () => {
  const enPath = 'E:/Obsidian_files/study-with-ai/学习/读书-《共智 co-intelligence》/资料/Co-Intelligence Living and Working with AI (Ethan Mollick)/00-Introduction Three Sleepless Nights.md';
  const biPath = 'E:/Obsidian_files/study-with-ai/学习/读书-《共智 co-intelligence》/资料/Co-Intelligence Living and Working with AI (Ethan Mollick)/00-Introduction Three Sleepless Nights-双语.md';
  if (!fs.existsSync(enPath) || !fs.existsSync(biPath)) return;
  const r = lint.lintBilingual(fs.readFileSync(enPath, 'utf8'), fs.readFileSync(biPath, 'utf8'));
  assert.equal(r.ok, true, JSON.stringify(r));
});
