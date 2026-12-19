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

// 进度表结算：支持读后测验（兼容自定义复习周期）、复习打卡、以及读书模式「已略读 / 已跳过」
function parseReviewDays(spec) {
  const nums = String(spec || '').split(/[,，\s/]+/).map((x) => Number(x.trim())).filter((n) => Number.isFinite(n) && n > 0 && n <= 365);
  return nums.length ? [...new Set(nums)].sort((a, b) => a - b).slice(0, 4) : null;
}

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
      const days = Array.isArray(o.reviewDays) && o.reviewDays.length ? o.reviewDays : [1, 3, 7, 14];
      const slots = ['—', '—', '—', '—'];
      const offset = Math.max(0, 4 - days.length);
      days.slice(0, 4).forEach((d, idx) => { slots[offset + idx] = addDays(o.today, d); });
      c[2] = ' 已测验 '; c[3] = ` ${o.today} `;
      c[4] = ` ${slots[0]} `; c[5] = ` ${slots[1]} `; c[6] = ` ${slots[2]} `; c[7] = ` ${slots[3]} `;
      c[8] = ` ${o.score} `;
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
      if (!/^\d{4}-\d{2}-\d{2}(?:\s*⏭)?$/.test(cur)) continue;
      const dateOnly = cur.slice(0, 10);
      c[k] = ` ${dateOnly} ✅ `;
      if (dateOnly < o.today) {
        let base = o.today;
        for (let j = k + 1; j <= 7; j++) {
          if (/^\s*—\s*$/.test(c[j] || '')) continue;
          if (/^\s*\d{4}-\d{2}-\d{2}\s*$/.test(c[j] || '')) { base = addDays(base, gap[j]); c[j] = ` ${base} `; }
        }
      }
      const done = [4, 5, 6, 7].every((j) => /✅|—/.test(c[j] || ''));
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

// 跳过本次到期复习：在进度表对应格标 ⏭（不再骚扰开新课），并登记到「## 跳过的复习（有空补回）」
function skipDueReviews(progress, items, today) {
  const lines = String(progress || '').split('\n');
  const norm = (s) => String(s || '').replace(/\.md$/, '').trim();
  const col = { 'D+1': 4, 'D+3': 5, 'D+7': 6, 'D+14': 7 };
  const skipped = [];
  for (const r of items || []) {
    const k = col[r.which];
    const i = lines.findIndex((l) => /^\|\s*\[\[/.test(l) && norm((l.match(/\[\[([^\]|]+)/) || [])[1]) === norm(r.link));
    if (i === -1 || !k) continue;
    const c = cellsOf(lines[i]);
    if (c.length < 10) continue;
    const cur = (c[k] || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cur)) continue;
    c[k] = ` ${cur} ⏭ `;
    lines[i] = c.join('|');
    skipped.push({ link: norm(r.link), which: r.which, origDate: cur, skippedDate: today });
  }
  let text = lines.join('\n');
  if (!skipped.length) return { text, skipped };
  const secHead = '## 跳过的复习（有空补回）';
  if (!text.includes(secHead)) {
    const block = `\n${secHead}\n| 课程 | 复习节点 | 原定日期 | 跳过日期 | 状态 |\n|---|---|---|---|---|\n`;
    const logIdx = text.indexOf('\n## 学习日志');
    text = logIdx !== -1 ? text.slice(0, logIdx) + block + text.slice(logIdx) : text.trimEnd() + '\n' + block;
  }
  const m = text.match(/## 跳过的复习（有空补回）\n(?:[^|\n#][^\n]*\n|\n)*(\|[^\n]*\n\|[-| ]+\|(?:\n(?:\|[^\n]*\n?)*)?)/);
  if (m) {
    let table = m[1].replace(/\n?$/, '\n');
    for (const s of skipped) {
      const sig = `| [[${s.link}]] | ${s.which} | ${s.origDate} |`;
      if (table.includes(sig)) continue;
      table += `${sig} ${s.skippedDate} | 待补 |\n`;
    }
    text = text.replace(m[1], () => table);
  }
  return { text, skipped };
}

function parseSkippedReviews(progress) {
  const m = String(progress || '').replace(/\r/g, '').match(/## 跳过的复习（有空补回）\n([\s\S]*?)(?=\n## |$)/);
  if (!m) return [];
  const out = [];
  for (const line of m[1].split('\n')) {
    if (!/^\|\s*\[\[/.test(line)) continue;
    const c = line.split('|').map((x) => x.trim());
    if (c.length < 6 || c[5] !== '待补') continue;
    const link = (c[1].match(/\[\[([^\]|]+)/) || [])[1];
    if (link) out.push({ link, which: c[2], date: c[3], skippedDate: c[4] });
  }
  return out;
}

// 卡片背面拆分为「上方精炼核心答案 + 下方详细讲解」，100% 兼容旧卡
function splitCardAnswer(rawAnswer) {
  const raw = String(rawAnswer || '').replace(/\r/g, '').trim();
  if (!raw) return { answer: '', explain: '' };
  const explicit = raw.split(/\s*\|\|\|\s*|\s*<br>\s*---+\s*<br>\s*|\s*【讲解】[：:]?\s*/);
  if (explicit.length >= 2) {
    return { answer: explicit[0].trim(), explain: explicit.slice(1).join('\n').trim() };
  }
  if (raw.length <= 28) return { answer: raw, explain: '' };
  const m = raw.match(/^([^。；\n]{4,48}?)(?:([：:])\s*(.+)|[（(]([^）)]{6,})[）)]\s*(.*)|([。；])\s*(.+))$/);
  if (m) {
    if (m[2] && m[3]) return { answer: m[1].trim(), explain: m[3].trim() };
    if (m[4]) return { answer: m[1].trim(), explain: (m[4] + (m[5] ? ' ' + m[5] : '')).trim() };
    if (m[6] && m[7]) return { answer: (m[1] + m[6]).trim(), explain: m[7].trim() };
  }
  return { answer: raw, explain: '' };
}

// 从实操验收结果中提取 ❌ 失败项，生成按「课号+任务号」强去重的薄弱点与双段卡片草稿
function extractCheckMistakes(checkMd, lessonNo) {
  const nn = String(lessonNo || '').padStart(2, '0');
  const lines = String(checkMd || '').replace(/\r/g, '').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^-\s*❌\s*(任务\s*\d+)[：:]\s*(.+)$/);
    if (!m) continue;
    const taskId = m[1].replace(/\s+/g, '');
    const taskDesc = m[2].trim();
    let hint = '';
    if (i + 1 < lines.length) {
      const hm = lines[i + 1].match(/^\s*-\s*提示[：:]\s*(.+)$/);
      if (hm) hint = hm[1].trim();
    }
    const key = `[L${nn}-${taskId}]`;
    const weakPoint = `${key} 第 ${nn} 课实操${taskId}未通过（${taskDesc}）：${hint || '需核对实操步骤与验收标准'}`;
    const cardQ = `第 ${nn} 课实操${taskId}（${taskDesc.slice(0, 36)}）易错点是什么？`;
    const cardA = `${hint ? hint.slice(0, 48) : '核对实操输出与权限/格式'} ||| ${key} 实操验收要求：${taskDesc}。上次报错提示：${hint || '见对应验收结果文件'}`;
    out.push({ key, taskId, taskDesc, hint, weakPoint, cardDraft: `${cardQ}::${cardA}` });
  }
  return out;
}

// 聚合某一课在历史轮次中暴露的四源薄弱信号（薄弱点表 + 实操失败 + 划线提问 + 低 ease 难卡）
function collectLessonWeakness(lessonNo, opts = {}) {
  const nn = String(lessonNo || '').padStart(2, '0');
  const num = Number(lessonNo);
  const titleKw = String(opts.lessonTitle || '').replace(/^\d+-/, '').trim();
  const matchLesson = (s) => {
    const txt = String(s || '');
    if (new RegExp(`(?:^|[/\\s\\[L])${nn}[-课]`).test(txt)) return true;
    if (titleKw && titleKw.length >= 3 && txt.includes(titleKw.slice(0, 4))) return true;
    return false;
  };
  const weakPoints = [];
  const wkSec = (String(opts.progress || '').replace(/\r/g, '').match(/## 薄弱点\n([\s\S]*?)(?=\n## |$)/) || [])[1] || '';
  for (const line of wkSec.split('\n')) {
    if (!/^\|/.test(line) || /^\|\s*[-:]/.test(line) || /^\|\s*知识点/.test(line)) continue;
    const c = line.split('|').map((x) => x.trim());
    if (c.length < 5 || c[4] !== '待巩固') continue;
    if (matchLesson(c[1]) || matchLesson(c[2])) {
      weakPoints.push({ text: c[1], source: c[2], highConf: /高把握错误/.test(c[1]) });
    }
  }
  weakPoints.sort((a, b) => Number(b.highConf) - Number(a.highConf));
  const failedChecks = extractCheckMistakes(opts.checkMd || '', num);
  const qaTopics = (opts.qaEntries || []).filter((q) => matchLesson(q.source) || matchLesson(q.title)).slice(0, 8);
  const hardCards = (opts.deckCards || []).filter((c) => (c.ease <= 230 || c.ivl <= 3) && (matchLesson(c.q) || matchLesson(c.a))).slice(0, 8);
  return {
    lessonNo: nn,
    weakPoints,
    failedChecks,
    qaTopics,
    hardCards,
    totalSignals: weakPoints.length + failedChecks.length + qaTopics.length + hardCards.length,
  };
}

function mainProgressTable(progress) {
  return String(progress || '').replace(/\r/g, '').split(/\n##\s+(?:薄弱点|跳过的复习|把握校准|学习日志)/)[0];
}

function parseProgressRows(text) {
  const rows = [];
  const re = /^\|\s*\[\[([^\]|]+)\]\]\s*\|\s*([^|]*?)\s*\|/gm; let m;
  while ((m = re.exec(mainProgressTable(text)))) {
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
  for (const line of mainProgressTable(progress).split('\n').filter((l) => /^\|\s*\[\[/.test(l))) {
    const cells = line.split('|');
    if (cells.length < 9) continue;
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
  if (typeof info.feynmanDoneStage === 'number') {
    const step = skill ? 6 : 3;
    const doneIntensive = (rows || []).filter((r) => /已测验|复习中|已掌握/.test(r.status)).length;
    const stage = Math.floor(doneIntensive / step);
    if (stage > 0 && info.feynmanDoneStage < stage) {
      return { kind: 'feynmanMilestone', stage, label: `🧠 阶段费曼复述（第 ${stage} 阶段 · 约 10 分钟，可跳过）` };
    }
  }
  if (nextNo !== null) {
    const nn = String(nextNo).padStart(2, '0');
    if (!skill && nextPlan === '跳过') return { kind: 'skip', label: `跳过第 ${nn} 章（按阅读蓝图）`, no: nextNo };
    return { kind: 'next', label: `开始第 ${nn} ${U}${!skill && nextPlan === '略读' ? '（略读）' : ''}` };
  }
  return { kind: 'done', label: `全部${U}都学过了` + (skill ? '，按 项目/任务书.md 做一次项目复盘、补齐交付物' : '') };
}

// 答题意图分类：精准区分「求提示（stuck）」「提前结束（end）」与「正常回答（normal）」。
// 规则：
//   - 显式求助短语（卡住了 / 没思路 / 看答案）允许后接思路，判 stuck；
//   - 否定词（不会 / 不知道 / 不懂 / 忘了 / 不清楚 / ?）仅在整行或整个小问**只写了这些词**时判 stuck，
//     防止把「不会导致 nginx 自动重启，因为…」这类正常否定回答误判成「不会做」！
const EXPLICIT_STUCK_RE = /^(卡住了?|没思路|看答案)(?:[，,。！!：:\s]|$)/;
const BARE_STUCK_RE = /^(?:[?？]+|不会做?|真不会|不知道|不懂|忘了|不清楚|记不清了?)[。.！!？?~～\s]*$/;
const END_ANSWER_RE = /^结束[。.！!？?\s]*$/;

function isStuckText(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  return EXPLICIT_STUCK_RE.test(t) || BARE_STUCK_RE.test(t);
}

function classifyAnswer(answer, kind = '') {
  const raw = String(answer || '').replace(/\r/g, '').trim();
  if (!raw) return { answerKind: 'empty', stuckParts: [] };
  if (END_ANSWER_RE.test(raw)) return { answerKind: 'end', stuckParts: [] };
  if (kind === '费曼') return { answerKind: 'normal', stuckParts: [] };
  // 去掉围栏代码块，避免代码里的注释或数字列表触发误判
  const prose = raw.replace(/```[\s\S]*?```/g, '').trim();
  const lines = prose.split('\n').map((l) => l.trim()).filter(Boolean);
  const stuckParts = [];
  for (const line of lines) {
    const m = line.match(/^(\d+)[.、)）]\s*(.*)$/);
    if (m && isStuckText(m[2])) stuckParts.push(Number(m[1]));
  }
  const wholeNoPrefix = prose.replace(/^\d+[.、)）]\s*/, '').trim();
  const firstLine = (lines[0] || '').replace(/^\d+[.、)）]\s*/, '').trim();
  const wholeStuck = EXPLICIT_STUCK_RE.test(firstLine) || BARE_STUCK_RE.test(wholeNoPrefix);
  const answerKind = (wholeStuck || stuckParts.length) ? 'stuck' : 'normal';
  return { answerKind, stuckParts };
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
  parseReviewDays,
  settleProgressText,
  skipDueReviews,
  parseSkippedReviews,
  splitCardAnswer,
  extractCheckMistakes,
  collectLessonWeakness,
  parseProgressRows,
  parseBlueprintRows,
  targetUnitNo,
  dueReviews,
  summaryWritten,
  decideNext,
  isStuckText,
  classifyAnswer,
});
module.exports = lib_core;
