#!/usr/bin/env node
/**
 * backfill_props.js — 幂等无损回填历史笔记 YAML Properties（仅增补缺失属性，绝不修改正文一字）
 * 用法：
 *   node vault/Scripts/backfill_props.js --vault "E:\Obsidian_files\study-with-ai" --dry-run
 *   node vault/Scripts/backfill_props.js --vault "E:\Obsidian_files\study-with-ai"
 */
const fs = require('fs');
const path = require('path');
let _core = null;
const getCore = () => (_core || (_core = require(path.join(__dirname, '..', 'vault', 'Scripts', 'lib_core.js'))));

function yamlVal(v) {
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(String(v));
}

// 仅向 frontmatter 追加缺失键；正文部分原字节保留
function patchFrontmatter(content, additions) {
  const keys = Object.keys(additions).filter((k) => additions[k] !== undefined && additions[k] !== '');
  if (!keys.length) return { changed: false, content };
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const m = content.match(/^---(\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/);
  if (!m) {
    const block = ['---', ...keys.map((k) => `${k}: ${yamlVal(additions[k])}`), '---', ''].join(eol);
    return { changed: true, content: block + content };
  }
  const existingKeys = new Set();
  for (const line of m[2].split(/\r?\n/)) {
    const kv = line.match(/^([^:#\s][^:]*):/);
    if (kv) existingKeys.add(kv[1].trim());
  }
  const toAdd = keys.filter((k) => !existingKeys.has(k));
  if (!toAdd.length) return { changed: false, content };
  const body = content.slice(m[0].length);
  const newFm = m[2] + eol + toAdd.map((k) => `${k}: ${yamlVal(additions[k])}`).join(eol);
  return { changed: true, content: `---${m[1]}${newFm}${m[3]}${body}` };
}

function walkMd(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name.startsWith('.')) continue;
      out.push(...walkMd(full));
    } else if (ent.isFile() && ent.name.endsWith('.md')) {
      out.push(full);
    }
  }
  return out;
}

function parseProgressDetails(progressText) {
  const map = {};
  for (const line of String(progressText || '').split(/\r?\n/)) {
    if (!/^\|\s*\[\[/.test(line)) continue;
    const cells = line.split('|').map((x) => x.trim());
    const link = (line.match(/\[\[([^\]|]+)/) || [])[1] || '';
    const base = link.split('/').pop();
    const no = (base.match(/^(\d+)/) || [])[1];
    if (!no) continue;
    const status = cells[2] || '';
    let nextReview = '';
    for (let k = 4; k <= 7; k++) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(cells[k] || '')) { nextReview = cells[k]; break; }
    }
    const score = cells[8] && cells[8] !== '—' ? cells[8] : '';
    map[no.padStart(2, '0')] = { status, nextReview, score };
  }
  return map;
}

function runBackfill(vaultPath, { dryRun = true } = {}) {
  const studyRoot = path.join(vaultPath, '学习');
  if (!fs.existsSync(studyRoot)) throw new Error(`找不到学习目录: ${studyRoot}`);
  const stats = { scanned: 0, updated: 0, files: [] };

  for (const ent of fs.readdirSync(studyRoot, { withFileTypes: true })) {
    if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
    const projPath = path.join(studyRoot, ent.name);
    const claudePath = path.join(projPath, 'CLAUDE.md');
    if (!fs.existsSync(claudePath)) continue;
    const claudeMd = fs.readFileSync(claudePath, 'utf8');
    const core = getCore();
    const mode = core.getMode(claudeMd);
    const project = ent.name;
    const progText = fs.existsSync(path.join(projPath, '进度.md'))
      ? fs.readFileSync(path.join(projPath, '进度.md'), 'utf8') : '';
    const progMap = parseProgressDetails(progText);

    // 1. 章节/*.md
    for (const f of walkMd(path.join(projPath, '章节'))) {
      stats.scanned++;
      const raw = fs.readFileSync(f, 'utf8');
      const base = path.basename(f, '.md');
      const unit = ((base.match(/^(\d+)/) || [])[1] || '').padStart(2, '0');
      const pInfo = unit && progMap[unit] ? progMap[unit] : {};
      const add = {
        type: '章节',
        project,
        mode,
        ...(unit && /^\d+$/.test(unit) ? { unit } : {}),
        ...(pInfo.score ? { quiz_score: pInfo.score } : {}),
        ...(pInfo.nextReview ? { next_review: pInfo.nextReview } : {}),
      };
      const res = patchFrontmatter(raw, add);
      if (res.changed) {
        stats.updated++;
        stats.files.push(path.relative(vaultPath, f));
        if (!dryRun) fs.writeFileSync(f, res.content, 'utf8');
      }
    }

    // 2. 问答/*.md
    for (const f of walkMd(path.join(projPath, '问答'))) {
      stats.scanned++;
      const raw = fs.readFileSync(f, 'utf8');
      const fm = getCore().parseFrontmatter(raw);
      const src = String(fm.source || '');
      const unitMatch = src.match(/\/(\d+)-/) || path.basename(f).match(/^\[(\d+)\]/);
      const unit = unitMatch ? unitMatch[1].padStart(2, '0') : '';
      const add = {
        type: '提问',
        project,
        ...(unit ? { unit } : {}),
      };
      const res = patchFrontmatter(raw, add);
      if (res.changed) {
        stats.updated++;
        stats.files.push(path.relative(vaultPath, f));
        if (!dryRun) fs.writeFileSync(f, res.content, 'utf8');
      }
    }

    // 3. 测验/*.md
    for (const f of walkMd(path.join(projPath, '测验'))) {
      stats.scanned++;
      const raw = fs.readFileSync(f, 'utf8');
      const fm = getCore().parseFrontmatter(raw);
      const ch = String(fm.chapter || '');
      const unitMatch = ch.match(/\/(\d+)-/) || path.basename(f).match(/^(\d+)-/);
      const unit = unitMatch ? unitMatch[1].padStart(2, '0') : '';
      const results = getCore().parseQuizResults(raw);
      const hiWrong = results.filter((r) => r.judge === '❌' && r.conf >= 4).length;
      const add = {
        type: '测验',
        project,
        ...(unit ? { unit } : {}),
        high_conf_wrong: hiWrong,
      };
      const res = patchFrontmatter(raw, add);
      if (res.changed) {
        stats.updated++;
        stats.files.push(path.relative(vaultPath, f));
        if (!dryRun) fs.writeFileSync(f, res.content, 'utf8');
      }
    }
  }
  return stats;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const vi = args.indexOf('--vault');
  const vaultPath = vi !== -1 ? args[vi + 1] : '';
  const dryRun = args.includes('--dry-run');
  if (!vaultPath) {
    console.error('Usage: node backfill_props.js --vault <path> [--dry-run]');
    process.exit(1);
  }
  const r = runBackfill(vaultPath, { dryRun });
  console.log(`${dryRun ? '[DRY-RUN] ' : ''}Scanned: ${r.scanned}, Updated: ${r.updated}`);
}

function backfill_props() { return backfill_props; }
Object.assign(backfill_props, { patchFrontmatter, runBackfill });
module.exports = backfill_props;
