/**
 * 纯函数核心模块（Scripts/lib_core.js）—— 不依赖 Obsidian API，可直接用 `node --test` 运行单测。
 * 注意：Templater 会把 Scripts/ 下的每个 .js 都当成用户函数加载，所以 module.exports 必须是函数。
 */

const JUDGE = { success: '✅', warning: '⚠️', failure: '❌' };
const JUDGE_SCORE = { '✅': 1, '⚠️': 0.5, '❌': 0 };
const RUBRIC_RE = /\n*(?:>\s*)?【得分点】[^\n]*\n([\s\S]*?)(?:\n(?:>\s*)?【\/得分点】[^\n]*|(?=\n\*\*我的回答)|\s*$)/g;

const isNone = (v) => /^(无|没有|不需要|none|-)?$/i.test(String(v || '').trim()) && String(v || '').trim() !== '';
const isEmpty = (v) => !String(v === undefined || v === null ? '' : v).trim();
const notShellEnv = (shell) => /powershell|pwsh|cmd/i.test(String(shell || ''));

const addDays = (d, n) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const fmtScore = (x) => (Number.isInteger(x) ? String(x) : x.toFixed(1).replace(/\.0$/, ''));

function parseFrontmatter(text) {
  const m = String(text || '').replace(/\r/g, '').match(/^---\n([\s\S]*?)\n---/);
  const fm = {};
  if (!m) return fm;
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([^:#\s][^:]*):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if (/^".*"$/.test(v)) { try { v = JSON.parse(v); } catch (_) { v = v.slice(1, -1); } }
    else if (/^'.*'$/.test(v)) v = v.slice(1, -1).replace(/''/g, "'");
    fm[kv[1].trim()] = v;
  }
  return fm;
}

// 优先读 CLAUDE.md 顶部 YAML frontmatter 的 mode，老项目无 frontmatter 时回退正则匹配
function getMode(claudeMd) {
  const fm = parseFrontmatter(claudeMd);
  const m = String(fm.mode || '').trim().toLowerCase();
  if (m === 'skill' || m === 'book') return m;
  return /^-\s*学习方式[：:]\s*技能模式/m.test(String(claudeMd || '')) ? 'skill' : 'book';
}

const isSkillMode = (claudeMd) => getMode(claudeMd) === 'skill';

function getBookMeta(claudeMd) {
  const fm = parseFrontmatter(claudeMd);
  const profile = /^(theory|engineering|humanities)$/.test(String(fm.book_profile || '').trim())
    ? String(fm.book_profile).trim() : 'humanities';
  const sourceLang = String(fm.source_language || '').trim().toLowerCase();
  const readingLang = String(fm.reading_language || 'zh').trim().toLowerCase();
  return {
    bookProfile: profile,
    sourceLang,
    readingLang,
    needsBilingual: !!(sourceLang && readingLang && sourceLang !== readingLang),
  };
}

function extractRubric(qText, fallbackNo) {
  const raw = String(qText || '');
  const hm = raw.match(/^## 第\s*(\d+)\s*题/m);
  const qno = hm ? String(Number(hm[1])) : String(fallbackNo || '');
  const found = [];
  const clean = raw.replace(RUBRIC_RE, (_, inner) => {
    const txt = String(inner || '').split('\n').map((l) => l.replace(/^\s*>\s?/, '').trim()).filter(Boolean).join('\n');
    if (txt) found.push(txt);
    return '\n';
  }).replace(/\n{3,}/g, '\n\n').trim();
  return { clean, qno, rubric: found.join('\n').trim() };
}

function judgeOf(text) {
  const m = String(text || '').match(/^>\s*\[!(success|warning|failure)\]/m);
  return m ? JUDGE[m[1]] : null;
}

function parseQuizResults(content) {
  const text = String(content || '').replace(/\r/g, '');
  const heads = [...text.matchAll(/^## 第\s*(\d+)\s*题/gm)];
  const out = [];
  heads.forEach((h, i) => {
    const sec = text.slice(h.index, i + 1 < heads.length ? heads[i + 1].index : undefined).split(/^## 测验总结/m)[0];
    const js = [...sec.matchAll(/^>\s*\[!(success|warning|failure)\]/gm)];
    if (!js.length) return;
    const cs = [...sec.matchAll(/^把握：([1-5])\/5\s*$/gm)];
    out.push({ q: Number(h[1]), judge: JUDGE[js[js.length - 1][1]], conf: cs.length ? Number(cs[cs.length - 1][1]) : null });
  });
  return out;
}

function scoreOf(results) {
  const total = results.length;
  const got = results.reduce((a, r) => a + (JUDGE_SCORE[r.judge] || 0), 0);
  return { got, total, text: `${fmtScore(got)}/${total}` };
}

function parseEndSections(body) {
  const text = String(body || '').replace(/\r/g, '');
  const sec = (name) => {
    const m = text.match(new RegExp(`^###\\s*${name}[^\\n]*\\n([\\s\\S]*?)(?=^#{1,3}\\s|^STATUS|$(?![\\s\\S]))`, 'm'));
    return m ? m[1].split('\n').map((l) => l.replace(/^\s*[-*]\s+/, '').trim()).filter((l) => l && !/^[（(]?(无|没有)[）)]?$/.test(l) && !/^[（(]/.test(l)) : [];
  };
  const head = text.search(/^## 测验总结/m);
  return {
    feedback: (head === -1 ? text : text.slice(0, head)).trim(),
    weak: sec('暴露的薄弱点'),
    solid: sec('已巩固'),
    cards: sec('卡片草稿').filter((l) => l.includes('::')).map((l) => l.replace(/<br>/g, ' ')),
  };
}

const cellsOf = (line) => line.split('|');

// 进度表结算：支持读后测验、复习打卡、以及读书模式「已略读 / 已跳过」
function settleProgressText(progress, o) {
  const lines = String(progress || '').split('\n');
  const norm = (s) => String(s || '').replace(/\.md$/, '').trim();
  const rowIdx = (link) => lines.findIndex((l) => /^\|\s*\[\[/.test(l) && norm((l.match(/\[\[([^\]|]+)/) || [])[1]) === norm(link));
  const changed = [];
  const c10 = (c) => { if (c.length === 9) c.splice(7, 0, '  '); while (c.length < 10) c.splice(c.length - 1, 0, ' '); return c; };
  if (o.kind === '已略读' || o.kind === '已跳过') {
    const i = rowIdx(o.chapter);
    if (i !== -1) {
      const c = c10(cellsOf(lines[i]));
      c[2] = ` ${o.kind} `;
      c[3] = o.today ? ` ${o.today} ` : '  ';
      c[4] = ' — '; c[5] = ' — '; c[6] = ' — '; c[7] = ' — ';
      c[8] = o.kind === '已略读' ? ' 略读 ' : ' 跳过 ';
      lines[i] = c.join('|'); changed.push(o.chapter);
    }
  } else if (o.kind === '读后') {
    const i = rowIdx(o.chapter);
    if (i !== -1) {
      const c = c10(cellsOf(lines[i]));
      c[2] = ' 已测验 '; c[3] = ` ${o.today} `; c[4] = ` ${addDays(o.today, 1)} `; c[5] = ` ${addDays(o.today, 3)} `; c[6] = ` ${addDays(o.today, 7)} `; c[7] = ` ${addDays(o.today, 14)} `; c[8] = ` ${o.score} `;
      lines[i] = c.join('|'); changed.push(o.chapter);
    }
  } else {
    const col = { 'D+1': 4, 'D+3': 5, 'D+7': 6, 'D+14': 7 };
    const gap = { 4: 0, 5: 2, 6: 4, 7: 7 };
    for (const r of o.review || []) {
      const i = rowIdx(r.link); const k = col[r.which];
      if (i === -1 || !k) continue;
      const c = c10(cellsOf(lines[i]));
      const cur = (c[k] || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(cur)) continue;
      c[k] = ` ${cur} ✅ `;
      if (cur < o.today) { let base = o.today; for (let j = k + 1; j <= 7; j++) { base = addDays(base, gap[j]); c[j] = ` ${base} `; } }
      const done = [4, 5, 6, 7].every((j) => /✅/.test(c[j] || ''));
      c[2] = done && !(o.weak || []).length ? ' 已掌握 ' : ' 复习中 ';
      lines[i] = c.join('|'); changed.push(r.link);
    }
  }
  let text = lines.join('\n');
  const wk = text.match(/## 薄弱点\n(?:[^|\n#][^\n]*\n|\n)*(\|[^\n]*\n\|[-| ]+\|(?:\n(?:\|[^\n]*\n?)*)?)/);
  if (wk) {
    let table = wk[1].replace(/\n?$/, '\n');
    for (const s of o.solid || []) {
      table = table.split('\n').map((l) => (/^\|/.test(l) && l.includes(s.slice(0, 20)) ? l.replace(/\|\s*待巩固\s*\|\s*$/, '| 已巩固 |') : l)).join('\n');
    }
    for (const w of o.weak || []) {
      const t = w.replace(/\|/g, '/');
      if (table.includes(t.slice(0, 20))) continue;
      table += `| ${t} | [[${norm(o.quiz)}]] | ${o.today} | 待巩固 |\n`;
    }
    text = text.replace(wk[1], () => table);
  }
  return { text, changed };
}

function parseProgressRows(text) {
  const rows = [];
  const re = /^\|\s*\[\[([^\]|]+)\]\]\s*\|\s*([^|]*?)\s*\|/gm; let m;
  while ((m = re.exec(String(text || '')))) {
    const base = m[1].split('/').pop();
    const no = (base.match(/^(\d+)/) || [])[1];
    rows.push({ link: m[1], status: m[2].trim(), no: no ? Number(no) : null, base });
  }
  return rows;
}

// 解析阅读蓝图.md 表格：| 章 | 字数 | 小节 | 建议 | 理由 |
function parseBlueprintRows(text) {
  const map = {};
  for (const line of String(text || '').replace(/\r/g, '').split('\n')) {
    if (!line.trim().startsWith('|') || /^\|\s*[-:]+\s*\|/.test(line)) continue;
    const c = line.split('|').map((x) => x.trim());
    if (c.length < 6) continue;
    const chap = c[1].replace(/^\[\[|\]\]$/g, '').split('/').pop();
    const noMatch = chap.match(/^(\d+)/);
    const rec = c[4];
    if (!noMatch || !/^(精读|略读|跳过)$/.test(rec)) continue;
    map[Number(noMatch[1])] = { no: Number(noMatch[1]), raw: chap, plan: rec, reason: c[5] || '' };
  }
  return map;
}

function targetUnitNo(projectDir, filePath, rows) {
  const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
  const inBook = filePath && filePath.startsWith(rel('资料/')) && !filePath.startsWith(rel('资料/参考/'));
  if (filePath && (filePath.startsWith(rel('章节/')) || inBook)) {
    const n = (filePath.split('/').pop().match(/^(\d+)/) || [])[1];
    if (n) return Number(n);
  }
  const r = rows.find((x) => x.status === '未开始' && x.no !== null);
  return r ? r.no : (rows.length ? null : 1);
}

function dueReviews(progress, today) {
  const due = [];
  for (const line of String(progress || '').split('\n').filter((l) => /^\|\s*\[\[/.test(l))) {
    const cells = line.split('|');
    const status = (cells[2] || '').trim();
    if (status === '已略读' || status === '已跳过') continue;
    const link = (line.match(/\[\[([^\]|]+)\]\]/) || [])[1];
    const names = ['D+1', 'D+3', 'D+7', 'D+14'];
    for (let k = 0; k < 4; k++) {
      const c = (cells[4 + k] || '').trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(c) && c <= today) { due.push({ link, date: c, which: names[k] }); break; }
    }
  }
  return due.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

function summaryWritten(text) {
  const m = String(text || '').replace(/\r/g, '').match(/## 我的总结\n([\s\S]*?)(?=\n## |$)/);
  return !!(m && m[1].replace(/%%[\s\S]*?%%/g, '').trim());
}

function decideNext(info) {
  const {
    prep, skill, rows, due, gapDays, resumeDays, todayHead, today, quizzes,
    hasRoadmap, hasBlueprint, books, current, nextNo, nextPlan, cards,
  } = info;
  const U = skill ? '课' : '章';
  const f = prep.fm || {};
  if (!prep.exists) return { kind: 'prepCreate', label: '建好 准备.md' };
  if (isEmpty(f.练习环境)) return { kind: 'prepEnv', label: '告诉我你在哪台机器上练习（一句话）' };
  const env = !isNone(f.练习环境);
  if (env && isEmpty(f.访问方式)) return { kind: 'prepAccess', label: '告诉我你怎么进入练习机器的终端' };
  if (env && !notShellEnv(f.终端shell) && (isEmpty(f.终端shell) || isEmpty(f.环境探测日期))) return { kind: 'probe', label: '做一次环境探测（1 分钟）' };
  const unitNo = current ? current.no : nextNo;
  const pend = prep.items.filter((i) => !i.done && !i.optional && (unitNo === null ? i.due === 0 : i.due <= unitNo));
  if (pend.length) return { kind: 'prepItem', label: `准备：${pend[0].text.replace(/\s*·.*$/, '')}`, item: pend[0] };
  if (skill && !hasRoadmap) return { kind: 'roadmap', label: '生成路线图（AI 来做）' };
  if (!skill && !rows.length) return books.length ? { kind: 'import', label: `导入书籍《${books[0]}》` } : { kind: 'addBook', label: '把书放进 资料/原书' };
  if (!skill && rows.length && !hasBlueprint && !current && rows.every((r) => r.status === '未开始')) {
    return { kind: 'blueprint', label: '生成阅读蓝图（区分精读 / 略读 / 跳过）' };
  }
  if (gapDays >= resumeDays && !String(todayHead || '').includes(`接上次的进度 ${today}`)) return { kind: 'resume', label: `接上次的进度（${gapDays} 天没学了）` };
  if (quizzes.length) return { kind: 'quiz', label: `接着做测验「${quizzes[0].basename}」`, file: quizzes[0] };
  if (current) {
    const nn = String(current.no).padStart(2, '0');
    if (!current.note) return { kind: 'next', label: `准备第 ${nn} ${U}` };
    if (skill && current.check.hasScript && !(current.check.ran && current.check.pass === current.check.total)) {
      const c = current.check;
      const detail = c.ran && c.pass !== null ? `验收 ${c.pass}/${c.total} 未通过` : '还没跑验收';
      return { kind: 'practice', label: `第 ${nn} 课：${detail}，先补没过的任务`, file: current.note, check: c };
    }
    if (!skill && current.plan === '略读') {
      if (!current.summary) return { kind: 'summary', label: `第 ${nn} 章（略读）：写 3 句收获`, file: current.note };
      return { kind: 'skimReview', label: `第 ${nn} 章（略读）：快速核对 → 结算（不测验）`, file: current.note };
    }
    if (!current.summary) return { kind: 'summary', label: `第 ${nn} ${U}：学完后写「我的总结」`, file: current.note };
    return { kind: 'review', label: `第 ${nn} ${U}：检查总结 → 测验`, file: current.note };
  }
  if (cards && cards.drafts && !cards.seen.audit) return { kind: 'cardAudit', label: `审 ${cards.drafts} 张新卡片（AI 根据错题写的草稿）` };
  if (cards && cards.due && !cards.seen.review) return { kind: 'cards', label: `刷 ${cards.due} 张到期卡片（约 ${Math.max(1, Math.round(cards.due * 0.5))} 分钟）` };
  if (due.length) return { kind: 'recall', label: `复习到期的 ${Math.min(due.length, info.reviewCap)} 项${due.length > info.reviewCap ? `（另有 ${due.length - info.reviewCap} 项顺延）` : ''}` };
  if (nextNo !== null) {
    const nn = String(nextNo).padStart(2, '0');
    if (!skill && nextPlan === '跳过') return { kind: 'skip', label: `跳过第 ${nn} 章（按阅读蓝图）`, no: nextNo };
    return { kind: 'next', label: `开始第 ${nn} ${U}${!skill && nextPlan === '略读' ? '（略读）' : ''}` };
  }
  return { kind: 'done', label: `全部${U}都学过了` + (skill ? '，按 项目/任务书.md 做一次项目复盘、补齐交付物' : '') };
}

function lib_core() { return lib_core; }
Object.assign(lib_core, {
  JUDGE,
  JUDGE_SCORE,
  isNone,
  isEmpty,
  notShellEnv,
  addDays,
  daysBetween,
  fmtScore,
  parseFrontmatter,
  getMode,
  isSkillMode,
  getBookMeta,
  extractRubric,
  judgeOf,
  parseQuizResults,
  scoreOf,
  parseEndSections,
  settleProgressText,
  parseProgressRows,
  parseBlueprintRows,
  targetUnitNo,
  dueReviews,
  summaryWritten,
  decideNext,
});
module.exports = lib_core;
