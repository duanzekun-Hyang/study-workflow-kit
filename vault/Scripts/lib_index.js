/**
 * 0-Token 学习索引引擎（Scripts/lib_index.js）
 * 扫描一个学习项目的 章节 / 测验 / 问答 / 进度 / 卡片，按「概念词表.md」确定性地生成：
 *   - 概念/<概念>.md      概念回顾页：哪些章节讲到它（带标题锚点）、错题（可折叠嵌入原题）、薄弱点、卡片、提问
 *   - 题目/<测验> 第N题.md 每道已批改题目一条记录（供 Bases 按章节 / 概念 / 对错筛选）
 *   - 错题本.md           按章节 + 按概念汇总的错题总览
 *   - 章节 / 问答 frontmatter 的 concepts 属性（让 Local Graph 与 Bases 能按概念关联）
 * 纯函数：不读写磁盘、不依赖 Obsidian；输入文件内容，输出要写入 / 删除的文件清单。
 * Templater 会把 Scripts/ 下每个 .js 当用户函数加载，因此 module.exports 必须是函数。
 */

const AUTO_BEGIN = '<!-- AUTO-INDEX:BEGIN 以下由「🗂️ 重建学习索引」自动生成，重建时会被覆盖，请勿手改 -->';
const AUTO_END = '<!-- AUTO-INDEX:END -->';
const EXCLUDED_SECTIONS = /^(读前问题|我的总结|AI\s*反馈|测验记录|完成标准|阅读过程记录|我的实操记录|自动验收)/;
const JUDGE_MAP = { success: '✅', warning: '⚠️', failure: '❌' };
const POINTS = { '✅': 1, '⚠️': 0.5, '❌': 0 };
const RESULT_TEXT = { '✅': '正确', '⚠️': '部分正确', '❌': '错误' };

const norm = (s) => String(s || '').replace(/\r/g, '');
const stripMdExt = (p) => String(p || '').replace(/\.md$/i, '');
const baseName = (p) => stripMdExt(String(p || '').split('/').pop());
const q = (s) => JSON.stringify(String(s));
const pad2 = (n) => String(n).padStart(2, '0');

function safeFileName(name) {
  return String(name || '').replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim();
}
function safeAnchor(h) {
  return String(h || '').replace(/[`*#|^[\]]/g, '').replace(/%%/g, ' ').replace(/\s+/g, ' ').trim();
}
function shortHeading(h, n = 26) {
  const t = String(h || '').replace(/`/g, '').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

// ---------- frontmatter ----------
function splitFrontmatter(md) {
  const t = norm(md);
  const m = t.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { fm: '', body: t, has: false };
  return { fm: m[1], body: t.slice(m[0].length), has: true };
}
function readFmScalar(fm, key) {
  const m = String(fm || '').match(new RegExp(`^${key}:\\s*(.*)$`, 'm'));
  if (!m) return '';
  let v = m[1].trim();
  if (/^".*"$/.test(v)) { try { v = JSON.parse(v); } catch (_) { v = v.slice(1, -1); } }
  return v;
}
function readFmList(fm, key) {
  const lines = String(fm || '').split('\n');
  const i = lines.findIndex((l) => new RegExp(`^${key}:\\s*$`).test(l));
  if (i === -1) return [];
  const out = [];
  for (let j = i + 1; j < lines.length && /^\s+-\s/.test(lines[j]); j++) {
    let v = lines[j].replace(/^\s+-\s*/, '').trim();
    if (/^".*"$/.test(v)) { try { v = JSON.parse(v); } catch (_) { v = v.slice(1, -1); } }
    out.push(v);
  }
  return out;
}
function yamlLine(key, value) {
  if (Array.isArray(value)) return value.length ? `${key}:\n${value.map((v) => `  - ${q(v)}`).join('\n')}` : `${key}: []`;
  if (typeof value === 'number' || typeof value === 'boolean') return `${key}: ${value}`;
  return `${key}: ${q(value)}`;
}
// 替换 / 追加 frontmatter 中的若干键（只动这些键，其余原样保留；正文一字不动）
function setFrontmatterKeys(md, kv) {
  const t = norm(md);
  const { fm, body, has } = splitFrontmatter(t);
  const lines = has ? fm.split('\n') : [];
  const blocks = [];
  for (const line of lines) {
    if (/^[^\s#-][^:]*:/.test(line) || !blocks.length) blocks.push([line]);
    else blocks[blocks.length - 1].push(line);
  }
  const keyOf = (b) => (b[0].match(/^([^\s:]+):/) || [])[1];
  for (const [k, v] of Object.entries(kv)) {
    if (v === undefined) continue;
    const rendered = yamlLine(k, v).split('\n');
    const idx = blocks.findIndex((b) => keyOf(b) === k);
    if (idx === -1) blocks.push(rendered);
    else blocks[idx] = rendered;
  }
  const newFm = blocks.map((b) => b.join('\n')).join('\n').replace(/^\n+/, '');
  return `---\n${newFm}\n---\n${body}`;
}

// ---------- 概念词表 ----------
// 表格列：| 概念 | 匹配词（逗号分隔） | 主讲课 | 一句话定义 |
function parseDictionary(md) {
  const out = [];
  const seen = new Set();
  for (const line of norm(md).split('\n')) {
    if (!/^\|/.test(line) || /^\|\s*[-:]+\s*\|/.test(line)) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 3 || /^概念$/.test(cells[0])) continue;
    const name = safeFileName(cells[0]);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const aliases = String(cells[1] || '').split(/[,，、]/).map((a) => a.trim()).filter(Boolean);
    if (!aliases.includes(cells[0])) aliases.unshift(cells[0]);
    const unitM = String(cells[2] || '').match(/\d+/);
    out.push({ name, aliases: [...new Set(aliases)], unit: unitM ? pad2(unitM[0]) : '', def: String(cells[3] || '').trim() });
  }
  return out;
}

function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function buildMatcher(alias) {
  const a = String(alias).trim();
  if (!a) return null;
  const startsWord = /^[A-Za-z0-9_]/.test(a);
  const endsWord = /[A-Za-z0-9_]$/.test(a);
  const pre = startsWord ? '(?<![A-Za-z0-9_\\-])' : '';
  const post = endsWord ? '(?![A-Za-z0-9_])' : '';
  return new RegExp(`${pre}${escapeRe(a)}${post}`, /[A-Za-z]/.test(a) ? 'gi' : 'g');
}
function compileDictionary(dict) {
  return dict.map((c) => ({ ...c, res: c.aliases.map(buildMatcher).filter(Boolean) }));
}
// 去掉 frontmatter、双链路径、嵌入与 URL，避免「项目名 / 文件路径」造成误命中
function cleanForMatch(text) {
  return norm(text)
    .replace(/^---\n[\s\S]*?\n---\n?/, '')
    .replace(/!\[\[[^\]]*\]\]/g, ' ')
    .replace(/\[\[[^\]|]*\|([^\]]*)\]\]/g, ' $1 ')
    .replace(/\[\[[^\]]*\]\]/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
}
function countHits(text, concept) {
  let n = 0;
  for (const re of concept.res) {
    re.lastIndex = 0;
    const m = text.match(re);
    if (m) n += m.length;
  }
  return n;
}
function matchConcepts(text, compiled, min = 1) {
  const clean = cleanForMatch(text);
  return compiled.map((c) => ({ c, n: countHits(clean, c) })).filter((x) => x.n >= min).sort((a, b) => b.n - a.n);
}

// ---------- 章节切分 ----------
function splitSections(md) {
  const { body } = splitFrontmatter(md);
  const lines = body.split('\n');
  const sections = [];
  let cur = { level: 1, heading: '', h2: '', lines: [] };
  let h2 = '';
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const hm = !inFence && line.match(/^(#{2,4})\s+(.+?)\s*$/);
    if (hm) {
      sections.push(cur);
      const level = hm[1].length;
      if (level === 2) h2 = hm[2];
      cur = { level, heading: hm[2], h2, lines: [] };
    } else cur.lines.push(line);
  }
  sections.push(cur);
  return sections.map((s) => ({ ...s, text: s.lines.join('\n') }))
    .filter((s) => !EXCLUDED_SECTIONS.test(String(s.h2 || '').replace(/`/g, '')) && !EXCLUDED_SECTIONS.test(String(s.heading || '').replace(/`/g, '')));
}

// ---------- 测验解析 ----------
function parseQuiz(path, md) {
  const { fm, body } = splitFrontmatter(md);
  const text = body.split(/^## 测验总结/m)[0];
  const heads = [...text.matchAll(/^## 第\s*(\d+)\s*题.*$/gm)];
  const questions = heads.map((h, i) => {
    const sec = text.slice(h.index, i + 1 < heads.length ? heads[i + 1].index : undefined);
    const ansIdx = sec.search(/^\*\*我的回答/m);
    const qPart = ansIdx === -1 ? sec : sec.slice(0, ansIdx);
    const qLines = qPart.split('\n').slice(1).filter((l) => /^>/.test(l)).map((l) => l.replace(/^>\s?/, ''));
    const qtypeM = qLines.join('\n').match(/题型[：:]\s*([^\n（(]+)/);
    const qtext = qLines.filter((l) => !/^\[!question\]/.test(l)).join('\n').trim();
    const judges = [...sec.matchAll(/^>\s*\[!(success|warning|failure)\]/gm)];
    const confs = [...sec.matchAll(/^把握[：:]\s*([1-5])\s*\/\s*5/gm)];
    const lastJ = judges.length ? judges[judges.length - 1] : null;
    const feedback = lastJ ? sec.slice(lastJ.index).split(/\n(?!>)/)[0] : '';
    return {
      qno: Number(h[1]),
      heading: h[0].replace(/^##\s+/, '').trim(),
      qtype: qtypeM ? qtypeM[1].trim() : '',
      qtext,
      judge: lastJ ? JUDGE_MAP[lastJ[1]] : '',
      conf: confs.length ? Number(confs[confs.length - 1][1]) : null,
      feedback,
    };
  });
  const kind = readFmScalar(fm, 'kind');
  const chapterLink = readFmScalar(fm, 'chapter').replace(/^\[\[|\]\]$/g, '').split('|')[0];
  const date = (readFmScalar(fm, 'settled') || readFmScalar(fm, 'created') || '').slice(0, 10);
  const reviewList = readFmList(fm, 'review').map((r) => String(r).split('|')[0]);
  return { path, kind, chapterLink, date, reviewList, unit: readFmScalar(fm, 'unit'), status: readFmScalar(fm, 'status'), questions };
}

// ---------- 主流程 ----------
function buildProjectIndex(opts) {
  const { projectDir, projectName, files = [], dictText = '', progressText = '' } = opts;
  const P = (p) => (projectDir ? `${projectDir}/${p}` : p);
  const dict = compileDictionary(parseDictionary(dictText));
  const byPath = new Map(files.map((f) => [f.path, norm(f.content)]));
  const writes = [];
  const deletes = [];
  const pushWrite = (path, content) => {
    const prev = byPath.get(path);
    if (prev === undefined || prev !== content) writes.push({ path, content });
  };
  const conceptPath = (c) => P(`概念/${c.name}.md`);
  const conceptLink = (c) => stripMdExt(conceptPath(c));

  // 进度表：章节状态
  const statusByUnit = {};
  for (const line of norm(progressText).split('\n')) {
    const m = line.match(/^\|\s*\[\[([^\]|]+)(?:\|[^\]]+)?\]\]\s*\|\s*([^|]*?)\s*\|/);
    if (!m) continue;
    const u = (m[1].split('/').pop().match(/^(\d+)/) || [])[1];
    if (u) statusByUnit[pad2(u)] = m[2].trim();
  }
  const studied = (u) => !!statusByUnit[u] && !/未开始|已跳过/.test(statusByUnit[u]);

  // 1) 章节覆盖
  const chapters = files.filter((f) => f.path.startsWith(P('章节/')) && f.path.endsWith('.md'))
    .map((f) => {
      const unitM = baseName(f.path).match(/^(\d+)/);
      const content = norm(f.content);
      let extra = '';
      const bi = content.match(/^双语对照[：:]\s*\[\[([^\]|]+)/m);
      if (bi && byPath.has(`${bi[1]}.md`)) extra = byPath.get(`${bi[1]}.md`);
      return { path: f.path, link: stripMdExt(f.path), base: baseName(f.path), unit: unitM ? pad2(unitM[1]) : '', content, extra };
    })
    .sort((a, b) => a.path.localeCompare(b.path, 'zh-CN'));

  const coverage = new Map(dict.map((c) => [c.name, []]));
  const chapterConcepts = new Map();
  for (const ch of chapters) {
    const secs = splitSections(ch.content);
    if (ch.extra) secs.push({ heading: '', h2: '', text: ch.extra });
    const list = [];
    for (const c of dict) {
      let total = 0;
      let best = null;
      for (const s of secs) {
        const n = countHits(cleanForMatch(`${s.heading}\n${s.text}`), c);
        total += n;
        if (n && (!best || n > best.n)) best = { n, heading: s.heading };
      }
      const isHome = c.unit && c.unit === ch.unit;
      if (isHome || total >= 3) {
        coverage.get(c.name).push({ ch, total, isHome, anchor: best && best.heading ? safeAnchor(best.heading) : '' });
        if (total) list.push({ c, total, isHome });
      }
    }
    list.sort((a, b) => (b.isHome - a.isHome) || (b.total - a.total));
    chapterConcepts.set(ch.path, list.filter((x) => x.isHome || x.total >= 3).slice(0, 12).map((x) => x.c));
  }

  // 2) 题目
  const quizzes = files.filter((f) => f.path.startsWith(P('测验/')) && f.path.endsWith('.md') && !f.path.includes('/.题库/'))
    .map((f) => parseQuiz(f.path, f.content))
    .filter((qz) => qz.kind === '读后' || qz.kind === '复习');
  const questions = [];
  const unitOfLink = (link) => ((String(link).split('/').pop() || '').match(/^(\d+)/) || [])[1];
  for (const qz of quizzes) {
    for (const item of qz.questions) {
      if (!item.judge) continue;
      let matches = matchConcepts(item.qtext, dict);
      if (!matches.length) matches = matchConcepts(item.feedback, dict, 2).slice(0, 2);
      if (!matches.length) matches = matchConcepts(item.feedback, dict, 1).slice(0, 3);
      const concepts = matches.slice(0, 4).map((x) => x.c);
      let unit = '';
      if (qz.kind === '读后') unit = pad2(qz.unit || unitOfLink(qz.chapterLink) || '');
      else {
        const lm = item.qtext.match(/第\s*0?(\d{1,2})\s*[课章]/);
        const reviewUnits = qz.reviewList.map(unitOfLink).filter(Boolean).map(pad2);
        if (lm) unit = pad2(lm[1]);
        else {
          const homes = concepts.map((c) => c.unit).filter(Boolean);
          unit = homes.find((u) => reviewUnits.includes(u)) || homes[0] || reviewUnits[0] || '';
        }
      }
      const chapter = chapters.find((c) => c.unit === unit);
      const quizBase = baseName(qz.path);
      questions.push({
        ...item,
        quizPath: qz.path,
        quizLink: stripMdExt(qz.path),
        quizBase,
        kind: qz.kind,
        date: qz.date,
        unit,
        chapter,
        concepts,
        isWrong: item.judge !== '✅',
        isHighConfWrong: item.judge === '❌' && Number(item.conf) >= 4,
        path: P(`题目/${safeFileName(`${quizBase} 第${item.qno}题`)}.md`),
      });
    }
  }
  const qAnchor = (x) => safeAnchor(x.heading || `第 ${x.qno} 题`);
  const qLabel = (x) => `${x.kind === '读后' ? `${x.unit} 读后` : `复习 ${x.date}`} 第${x.qno}题`;
  const qEmbed = (x) => `![[${x.quizLink}#${qAnchor(x)}]]`;

  for (const x of questions) {
    const fm = [
      '---',
      'type: 题目',
      'generated: true',
      yamlLine('project', projectName),
      yamlLine('unit', x.unit || '未归类'),
      ...(x.chapter ? [yamlLine('chapter', `[[${x.chapter.link}]]`)] : []),
      yamlLine('quiz', `[[${x.quizLink}]]`),
      yamlLine('qno', x.qno),
      yamlLine('kind', x.kind),
      ...(x.qtype ? [yamlLine('qtype', x.qtype)] : []),
      yamlLine('judge', x.judge),
      yamlLine('result', RESULT_TEXT[x.judge] || ''),
      yamlLine('points', POINTS[x.judge]),
      ...(x.conf ? [yamlLine('conf', x.conf)] : []),
      yamlLine('is_wrong', x.isWrong),
      yamlLine('is_high_conf_wrong', x.isHighConfWrong),
      yamlLine('concepts', x.concepts.map((c) => `[[${conceptLink(c)}]]`)),
      ...(x.date ? [`date: ${x.date}`] : []),
      '---',
    ].join('\n');
    const body = [
      `# ${qLabel(x)} ${x.judge}`,
      '',
      '> [!info] 本页由「🗂️ 重建学习索引」自动生成，重建时覆盖；作答与批改原文见下方嵌入（改原文请去测验文件）。',
      `> 出处：[[${x.quizLink}#${qAnchor(x)}|${x.quizBase} · 第 ${x.qno} 题]]${x.chapter ? ` · 章节：[[${x.chapter.link}|${x.chapter.base}]]` : ''}`,
      `> 概念：${x.concepts.length ? x.concepts.map((c) => `[[${conceptLink(c)}|${c.name}]]`).join('、') : '（未匹配到概念，可在「概念词表」补匹配词）'}`,
      `> 判定：${x.judge} ${RESULT_TEXT[x.judge] || ''}${x.conf ? ` · 把握 ${x.conf}/5` : ''}${x.isHighConfWrong ? ' · ⚠️ 高把握错误' : ''}`,
      '',
      qEmbed(x),
      '',
    ].join('\n');
    pushWrite(x.path, `${fm}\n${body}`);
  }
  // 删除过期的自动生成题目页（只删 generated: true 的）
  const wanted = new Set(questions.map((x) => x.path));
  for (const f of files) {
    if (!f.path.startsWith(P('题目/')) || wanted.has(f.path)) continue;
    if (/^generated:\s*true\s*$/m.test(splitFrontmatter(f.content).fm)) deletes.push(f.path);
  }

  // 3) 薄弱点 / 卡片 / 问答 关联
  const weakRows = [];
  const wk = norm(progressText).match(/## 薄弱点\n([\s\S]*?)(?=\n## |$)/);
  if (wk) {
    for (const line of wk[1].split('\n')) {
      if (!/^\|/.test(line) || /^\|\s*(知识点|[-:]+)\s*\|/.test(line)) continue;
      const cells = line.split('|').slice(1, -1).map((s) => s.trim());
      if (cells.length < 4) continue;
      weakRows.push({ text: cells[0], src: cells[1], date: cells[2], status: cells[3], concepts: matchConcepts(cells[0], dict).slice(0, 3).map((m) => m.c) });
    }
  }
  const deckFiles = files.filter((f) => f.path.startsWith(P('卡片/')) && !/待审|归档|预备卡池/.test(f.path));
  const cards = [];
  for (const f of deckFiles) {
    for (const line of norm(f.content).split('\n')) {
      if (!line.includes('::') || /^\s*(#|>)/.test(line)) continue;
      const front = line.split('::')[0].trim();
      const back = line.split('::').slice(1).join('::').replace(/<!--SR:[^>]*-->/, '').split('|||')[0].trim();
      cards.push({ front, back, file: f.path, concepts: matchConcepts(`${front}\n${back}`, dict).slice(0, 3).map((m) => m.c) });
    }
  }
  const qas = files.filter((f) => f.path.startsWith(P('问答/')) && f.path.endsWith('.md')).map((f) => {
    const t = norm(f.content);
    const part = (t.match(/## 原文\n([\s\S]*?)(?=\n## [^问原]|$)/) || [])[1] || t.slice(0, 1200);
    const matches = matchConcepts(part, dict).slice(0, 4).map((m) => m.c);
    return { path: f.path, link: stripMdExt(f.path), base: baseName(f.path), content: t, concepts: matches };
  });

  // 4) 概念页
  const conceptStats = [];
  for (const c of dict) {
    const cov = coverage.get(c.name).sort((a, b) => (b.isHome - a.isHome) || a.ch.unit.localeCompare(b.ch.unit));
    const qs = questions.filter((x) => x.concepts.includes(c)).sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const wrong = qs.filter((x) => x.isWrong);
    const right = qs.filter((x) => !x.isWrong);
    const hiWrong = qs.filter((x) => x.isHighConfWrong);
    const weak = weakRows.filter((w) => w.concepts.includes(c));
    const weakOpen = weak.filter((w) => /待巩固/.test(w.status));
    const cs = cards.filter((k) => k.concepts.includes(c));
    const qa = qas.filter((k) => k.concepts.includes(c));
    const latest = qs[0];
    const status = !qs.length && !weak.length ? '未考' : (weakOpen.length || (latest && latest.isWrong) ? '待巩固' : '已巩固');
    conceptStats.push({ c, wrong: wrong.length, hi: hiWrong.length, total: qs.length, status, weakOpen: weakOpen.length });

    const chapterLine = (v) => {
      const label = `${v.ch.unit} · ${shortHeading(v.anchor || v.ch.base.replace(/^\d+-/, ''))}`;
      const tag = studied(v.ch.unit) ? '' : '（未学）';
      return `- ${v.isHome ? '🎯 **主讲**' : '🔗 也涉及'}：[[${v.ch.link}${v.anchor ? `#${v.anchor}` : ''}|${label}]]${tag}${v.total ? `（提到 ${v.total} 次）` : ''}`;
    };
    const auto = [
      AUTO_BEGIN,
      `## 📚 哪些章节讲到它（${cov.length}）`,
      cov.length ? cov.map(chapterLine).join('\n') : '- （暂未在章节中匹配到，可在「概念词表」补充匹配词）',
      '',
      `## ❌ 错题与半对题（${wrong.length}）`,
      wrong.length
        ? wrong.map((x) => `> [!${x.judge === '❌' ? 'failure' : 'warning'}]- ${qLabel(x)} ${x.judge}${x.conf ? ` · 把握 ${x.conf}/5` : ''}${x.isHighConfWrong ? ' · 高把握错误' : ''}（${x.date}）\n> 记录页：[[${stripMdExt(x.path)}|${qLabel(x)}]]\n> ${qEmbed(x)}`).join('\n\n')
        : '- 暂无错题 🎉',
      '',
      `## ✅ 答对的题（${right.length}）`,
      right.length ? right.map((x) => `- [[${stripMdExt(x.path)}|${qLabel(x)}]] ✅（${x.date}）`).join('\n') : '- 暂无',
      '',
      `## 🩹 薄弱点记录（待巩固 ${weakOpen.length} / 共 ${weak.length}）`,
      weak.length ? weak.map((w) => `- ${/待巩固/.test(w.status) ? '🔴' : '🟢'} ${w.text.replace(/\|/g, '/')}（${w.date} · ${w.status}）`).join('\n') : '- 暂无',
      '',
      `## 🃏 相关卡片（${cs.length}）`,
      cs.length ? cs.map((k) => `- ${k.front}`).join('\n') : '- 暂无（可在章节里划线 →「🃏 提炼成卡片」）',
      '',
      `## ❓ 相关提问（${qa.length}）`,
      qa.length ? qa.map((k) => `- [[${k.link}|${shortHeading(k.base, 30)}]]`).join('\n') : '- 暂无',
      AUTO_END,
    ].join('\n');

    const cpath = conceptPath(c);
    const prev = byPath.get(cpath);
    let userPart = '\n## 我的理解\n（用自己的话写 1～3 句：它是什么、为什么存在、最容易混淆的点。重建索引不会覆盖这里。）\n';
    let keepFm = {};
    if (prev !== undefined) {
      const sp = splitFrontmatter(prev);
      const endIdx = sp.body.indexOf(AUTO_END);
      if (endIdx !== -1) userPart = sp.body.slice(endIdx + AUTO_END.length);
      else userPart = `\n## 我的理解（原有内容）\n${sp.body.replace(/^#\s+.*\n/, '')}`;
      for (const k of ['up', 'related', 'created']) {
        const lst = readFmList(sp.fm, k);
        const sc = readFmScalar(sp.fm, k);
        if (lst.length) keepFm[k] = lst; else if (sc && sc !== '[]') keepFm[k] = sc;
      }
    }
    const fm = [
      '---',
      'type: 概念',
      'generated_index: true',
      yamlLine('project', projectName),
      yamlLine('unit', c.unit || ''),
      yamlLine('aliases', c.aliases.filter((a) => a !== c.name).slice(0, 8)),
      ...(c.def ? [yamlLine('definition', c.def)] : []),
      yamlLine('chapters', cov.map((v) => `[[${v.ch.link}]]`)),
      yamlLine('chapter_count', cov.length),
      yamlLine('question_count', qs.length),
      yamlLine('wrong_count', wrong.length),
      yamlLine('high_conf_wrong', hiWrong.length),
      yamlLine('weak_open', weakOpen.length),
      yamlLine('card_count', cs.length),
      yamlLine('qa_count', qa.length),
      ...(wrong.length && wrong[0].date ? [`last_wrong: ${wrong[0].date}`] : []),
      yamlLine('mastery', status),
      ...Object.entries(keepFm).map(([k, v]) => yamlLine(k, v)),
      '---',
    ].join('\n');
    const head = `# ${c.name}\n\n> [!abstract] 一句话定义\n> ${c.def || '（在「概念词表」补一句话定义）'}\n\n`;
    pushWrite(cpath, `${fm}\n${head}${auto}${userPart.startsWith('\n') ? userPart : `\n${userPart}`}`);
  }

  // 5) 章节 / 问答 frontmatter 的 concepts
  for (const ch of chapters) {
    const list = (chapterConcepts.get(ch.path) || []).map((c) => `[[${conceptLink(c)}]]`);
    const next = setFrontmatterKeys(ch.content, { concepts: list });
    if (next !== ch.content) writes.push({ path: ch.path, content: next });
  }
  for (const k of qas) {
    const kv = { concepts: k.concepts.map((c) => `[[${conceptLink(c)}]]`) };
    const fm = splitFrontmatter(k.content).fm;
    if (!readFmScalar(fm, 'unit') && k.concepts[0] && k.concepts[0].unit) kv.unit = k.concepts[0].unit;
    const next = setFrontmatterKeys(k.content, kv);
    if (next !== k.content) writes.push({ path: k.path, content: next });
  }

  // 6) 错题本
  const units = [...new Set(questions.map((x) => x.unit || '未归类'))].sort();
  const chByUnit = (u) => chapters.find((c) => c.unit === u);
  const rows = units.map((u) => {
    const qs = questions.filter((x) => (x.unit || '未归类') === u);
    const w = qs.filter((x) => x.isWrong).length;
    const hi = qs.filter((x) => x.isHighConfWrong).length;
    const pts = qs.reduce((a, x) => a + (POINTS[x.judge] || 0), 0);
    const ch = chByUnit(u);
    return `| ${ch ? `[[${ch.link}\\|${ch.base}]]` : u} | ${qs.length} | ${w} | ${hi} | ${qs.length ? Math.round((pts / qs.length) * 100) : 0}% |`;
  });
  const topConcepts = conceptStats.filter((s) => s.wrong > 0).sort((a, b) => (b.wrong - a.wrong) || (b.hi - a.hi)).slice(0, 20);
  const book = [
    '---',
    'type: 错题本',
    'generated: true',
    yamlLine('project', projectName),
    yamlLine('question_count', questions.length),
    yamlLine('wrong_count', questions.filter((x) => x.isWrong).length),
    '---',
    `# 错题本 · ${projectName}`,
    '',
    '> [!info] 本页由「🗂️ 重建学习索引」自动生成（测验结算后自动刷新）。想按条件筛选，打开 [[学习视图/测验与错题.base|测验与错题]]；想按概念复习，打开 [[学习视图/概念词典.base|概念词典]]。',
    '',
    '## 📊 按章节统计',
    '| 章节 | 已批改题数 | 错/半对 | 高把握错 | 得分率 |',
    '|---|---|---|---|---|',
    ...rows,
    '',
    '## 🔥 最常错的概念（点进去看讲解章节 + 全部错题）',
    topConcepts.length ? topConcepts.map((s) => `- [[${conceptLink(s.c)}|${s.c.name}]] — 错/半对 ${s.wrong} 题${s.hi ? ` · 高把握错 ${s.hi}` : ''} · ${s.status}`).join('\n') : '- 暂无',
    '',
    '## 📂 按章节的错题清单',
    ...units.flatMap((u) => {
      const ws = questions.filter((x) => (x.unit || '未归类') === u && x.isWrong).sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.qno - b.qno);
      if (!ws.length) return [];
      const ch = chByUnit(u);
      return [
        `### ${ch ? ch.base : u}（${ws.length}）`,
        ...ws.map((x) => `- ${x.judge} [[${stripMdExt(x.path)}|${qLabel(x)}]]${x.conf ? ` · 把握 ${x.conf}/5` : ''}${x.isHighConfWrong ? ' · **高把握错误**' : ''} · 概念：${x.concepts.length ? x.concepts.map((c) => `[[${conceptLink(c)}|${c.name}]]`).join('、') : '—'}`),
        '',
      ];
    }),
  ].join('\n');
  pushWrite(P('错题本.md'), `${book}\n`);

  return {
    writes,
    deletes,
    stats: {
      concepts: dict.length,
      questions: questions.length,
      wrong: questions.filter((x) => x.isWrong).length,
      unmatchedQuestions: questions.filter((x) => !x.concepts.length).map((x) => x.path),
      conceptsWithoutChapter: conceptStats.filter((s) => !coverage.get(s.c.name).length).map((s) => s.c.name),
    },
  };
}

function lib_index() { return lib_index; }
Object.assign(lib_index, {
  AUTO_BEGIN,
  AUTO_END,
  parseDictionary,
  compileDictionary,
  buildMatcher,
  cleanForMatch,
  matchConcepts,
  splitSections,
  parseQuiz,
  setFrontmatterKeys,
  readFmScalar,
  readFmList,
  buildProjectIndex,
});
module.exports = lib_index;
