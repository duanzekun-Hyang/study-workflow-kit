#!/usr/bin/env node
/**
 * 批量重建学习库索引（概念页 / 题目页 / 错题本 / 章节与问答 concepts 属性）
 * 用法：node tools/reindex_vault.js [vault路径]
 * 注意：本文件位于 tools/，绝不放入 vault/Scripts/（避免 Templater 加载报错）。
 */
const fs = require('fs');
const path = require('path');
const INDEX = require('../vault/Scripts/lib_index.js');

const vaultRoot = path.resolve(process.argv[2] || 'E:\\Obsidian_files\\study-with-ai');
const studyRoot = path.join(vaultRoot, '学习');

function walkMd(dir, relPrefix = '') {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.')) continue;
    const full = path.join(dir, ent.name);
    const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
    if (ent.isDirectory()) out.push(...walkMd(full, rel));
    else if (ent.isFile() && ent.name.endsWith('.md')) {
      out.push({ path: rel.replace(/\\/g, '/'), content: fs.readFileSync(full, 'utf8') });
    }
  }
  return out;
}

if (!fs.existsSync(studyRoot)) {
  console.error(`找不到学习目录：${studyRoot}`);
  process.exit(1);
}

const projects = fs.readdirSync(studyRoot, { withFileTypes: true })
  .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
  .map((d) => d.name);

let totalWrites = 0;
let totalDeletes = 0;

for (const name of projects) {
  const projAbs = path.join(studyRoot, name);
  const dictAbs = path.join(projAbs, '概念词表.md');
  if (!fs.existsSync(dictAbs)) {
    console.log(`[跳过] ${name}：无 概念词表.md`);
    continue;
  }
  const projectDir = `学习/${name}`;
  const files = walkMd(projAbs, projectDir);
  const dictText = fs.readFileSync(dictAbs, 'utf8');
  const progressAbs = path.join(projAbs, '进度.md');
  const progressText = fs.existsSync(progressAbs) ? fs.readFileSync(progressAbs, 'utf8') : '';

  const res = INDEX.buildProjectIndex({ projectDir, projectName: name, files, dictText, progressText });
  for (const w of res.writes) {
    const abs = path.join(vaultRoot, ...w.path.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, w.content, 'utf8');
  }
  for (const d of res.deletes) {
    const abs = path.join(vaultRoot, ...d.split('/'));
    if (fs.existsSync(abs)) fs.unlinkSync(abs);
  }
  totalWrites += res.writes.length;
  totalDeletes += res.deletes.length;
  console.log(`\n=== ${name} ===`);
  console.log(`概念: ${res.stats.concepts} | 已批改题目: ${res.stats.questions} | 错/半对: ${res.stats.wrong}`);
  console.log(`写入: ${res.writes.length} | 清理过期: ${res.deletes.length}`);
  if (res.stats.unmatchedQuestions.length) {
    console.log(`⚠️ 未匹配到概念的题目 (${res.stats.unmatchedQuestions.length}):`);
    for (const u of res.stats.unmatchedQuestions) console.log(`  - ${u}`);
  }
  if (res.stats.conceptsWithoutChapter.length) {
    console.log(`⚠️ 未匹配到章节的概念 (${res.stats.conceptsWithoutChapter.length}):`);
    for (const c of res.stats.conceptsWithoutChapter) console.log(`  - ${c}`);
  }
}
console.log(`\n全部完成：共写入 ${totalWrites} 个文件，清理 ${totalDeletes} 个过期文件。`);
