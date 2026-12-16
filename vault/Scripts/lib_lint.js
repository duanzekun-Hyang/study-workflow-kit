/**
 * 0-Token 编译级质检门禁模块（Scripts/lib_lint.js）—— 纯函数，不依赖 Obsidian API。
 * 注意：Templater 会把 Scripts/ 下每个 .js 当成用户函数加载，module.exports 必须是函数。
 */

const SEO_BLOCKLIST = [
  'csdn.net', 'cnblogs.com', 'juejin.cn', 'zhihu.com', 'medium.com',
  'dev.to', 'oneuptime.com', 'geeksforgeeks.org', 'w3schools.com', 'tecmint.com',
];

function stripCodeBlocks(md) {
  return String(md || '').replace(/\r/g, '').replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]+`/g, '');
}

function getSection(md, headingRe) {
  const text = String(md || '').replace(/\r/g, '');
  const m = text.match(new RegExp(`^##\\s+${headingRe}[^\\n]*\\n([\\s\\S]*?)(?=^##\\s|$(?![\\s\\S]))`, 'm'));
  return m ? m[1] : null;
}

function extractWikiLinks(md) {
  const clean = stripCodeBlocks(md);
  const out = [];
  const re = /(!?)\[\[([^\]\n]+)\]\]/g;
  let m;
  while ((m = re.exec(clean))) {
    if (m[1] === '!') continue; // 跳过图片/块嵌入
    const raw = m[2].split('|')[0].split('#')[0].replace(/\.md$/i, '').trim();
    if (!raw || /[<>]/.test(raw)) continue;
    out.push(raw);
  }
  return out;
}

function findBrokenLinks(md, vaultPaths) {
  if (!vaultPaths || typeof vaultPaths.has !== 'function') return [];
  const broken = [];
  const seen = new Set();
  for (const link of extractWikiLinks(md)) {
    if (seen.has(link)) continue;
    seen.add(link);
    const base = link.split('/').pop();
    if (!vaultPaths.has(link) && !vaultPaths.has(base)) broken.push(link);
  }
  return broken;
}

function findSeoUrls(md) {
  const text = String(md || '');
  const hits = [];
  for (const domain of SEO_BLOCKLIST) {
    if (new RegExp(`https?:\\/\\/(?:[a-z0-9-]+\\.)?${domain.replace('.', '\\.')}`, 'i').test(text)) {
      hits.push(domain);
    }
  }
  return hits;
}

function lintSkillLesson(md, opts = {}) {
  const text = String(md || '').replace(/\r/g, '');
  const errors = [];
  const warnings = [];

  for (const sec of ['读前问题', '讲义', '实操任务', '排障与扩展附录']) {
    if (getSection(text, sec) === null) errors.push(`缺少必备二级标题「## ${sec}」`);
  }

  const lecture = getSection(text, '讲义');
  if (lecture !== null) {
    if (!/^>\s*\[!question\]-/m.test(lecture)) {
      errors.push('「## 讲义」中缺少默认折叠的停一下自测框（> [!question]- ⏸ ...）');
    }
    const firstPart = lecture.split('\n').slice(0, 30).join('\n');
    const codeBlocks = firstPart.match(/```[\s\S]*?```/g) || [];
    if (codeBlocks.some((b) => b.split('\n').length > 14)) {
      warnings.push('「## 讲义」开头出现超过 12 行的长代码块，请核对是否提前抄了实操步骤');
    }
  }

  if (/\/mnt\/[a-z]\//i.test(text)) {
    errors.push('检测到本机 WSL 路径（/mnt/x/...），远端 Linux 练习环境无法运行');
  }

  const seo = findSeoUrls(text);
  if (seo.length) errors.push(`引用了黑名单二手聚合站：${seo.join('、')}`);

  const broken = findBrokenLinks(text, opts.vaultPaths);
  if (broken.length) errors.push(`存在 ${broken.length} 处失效双链：${broken.slice(0, 4).join('、')}`);

  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > (opts.maxBytes || 20 * 1024)) {
    warnings.push(`单课笔记体积偏大（${(bytes / 1024).toFixed(1)} KB > 20 KB），建议将排障复盘或速查表外溢到附录`);
  }

  return { ok: errors.length === 0, errors, warnings };
}

function lintBookChapter(md, opts = {}) {
  const text = String(md || '').replace(/\r/g, '');
  const errors = [];
  const warnings = [];

  if (!/^source:\s*.+/m.test(text) && !/^原文[：:]\s*\[\[/m.test(text)) {
    errors.push('缺少原书来源链接（frontmatter source 或「原文：[[...]]」）');
  }
  for (const sec of ['读前问题', '我的总结']) {
    if (getSection(text, sec) === null) errors.push(`缺少必备二级标题「## ${sec}」`);
  }
  if (getSection(text, '阅读过程记录') === null) {
    warnings.push('缺少「## 阅读过程记录」小节（读中批注将自动补建）');
  }
  if (!opts.isSkim && ((opts.sourceChars || 0) > 5000 || (opts.sourceH2 || 0) >= 4)) {
    if (getSection(text, '阅读块') === null) {
      warnings.push('原章较长（>5,000 字或 ≥4 个 ##），建议附带「## 阅读块」分段微问题');
    }
  }
  const broken = findBrokenLinks(text, opts.vaultPaths);
  if (broken.length) errors.push(`存在 ${broken.length} 处失效双链：${broken.slice(0, 4).join('、')}`);

  return { ok: errors.length === 0, errors, warnings };
}

function countParagraphs(md) {
  const clean = String(md || '').replace(/\r/g, '').replace(/^---[\s\S]*?---\n/, '');
  return clean.split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p && !/^#{1,6}\s/.test(p) && !/^\[\[[^\]]+目录/.test(p)).length;
}

function extractImages(md) {
  const out = [];
  const text = String(md || '');
  for (const m of text.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) out.push(m[1].trim());
  for (const m of text.matchAll(/!\[\[([^\]|]+)/g)) out.push(m[1].trim());
  return out;
}

function lintBilingual(enMd, biMd) {
  const en = String(enMd || '').replace(/\r/g, '');
  const bi = String(biMd || '').replace(/\r/g, '');
  const errors = [];
  const warnings = [];

  const enHeads = (en.match(/^#{1,3}\s+/gm) || []).length;
  const biHeads = (bi.match(/^#{1,3}\s+/gm) || []).length;
  if (enHeads > 0 && biHeads < enHeads) {
    errors.push(`双语版标题数量不足（原文 ${enHeads} 个，双语版仅 ${biHeads} 个，疑似遗漏或截断）`);
  }

  const enImgs = extractImages(en);
  const biImgs = new Set(extractImages(bi));
  const missingImgs = enImgs.filter((img) => !biImgs.has(img));
  if (missingImgs.length) {
    errors.push(`双语版遗漏了原文图片：${missingImgs.join('、')}`);
  }

  const enParas = countParagraphs(en);
  const biParas = countParagraphs(bi);
  if (enParas >= 4 && biParas < Math.floor(enParas * 1.5)) {
    errors.push(`双语段落数偏少（原文 ${enParas} 段，双语版仅 ${biParas} 段，疑似跳段或截断）`);
  }

  if (!/\[\[[^\]]*目录/.test(bi.split('\n').slice(0, 5).join('\n'))) {
    warnings.push('双语文件顶部缺少返回「目录」的双链');
  }

  return { ok: errors.length === 0, errors, warnings };
}

function lintQuizBank(rawQuestions) {
  const list = Array.isArray(rawQuestions) ? rawQuestions : [];
  const errors = [];
  const warnings = [];

  if (!list.length) errors.push('测验题库为空，未解析出任何题目');
  list.forEach((q, idx) => {
    const t = String(q || '').replace(/\r/g, '');
    const no = (t.match(/^## 第\s*(\d+)\s*题/m) || [])[1] || String(idx + 1);
    if (!/【得分点】/.test(t)) errors.push(`第 ${no} 题缺少【得分点】标尺`);
    if (/[★✶]\s*Insight/i.test(t)) errors.push(`第 ${no} 题混入了 Insight 装饰块`);
    const subs = (t.match(/^>\s*\d+[.、)）]\s+/gm) || []).length;
    if (subs > 2) warnings.push(`第 ${no} 题包含 ${subs} 个编号小问（建议每题最多 1～2 小问）`);
  });

  return { ok: errors.length === 0, errors, warnings };
}

function formatLintReport(res) {
  const lines = [];
  if (res.errors.length) lines.push('硬性违规（必须修复）：', ...res.errors.map((e, i) => `${i + 1}. ${e}`));
  if (res.warnings.length) lines.push('优化提醒（可选）：', ...res.warnings.map((w, i) => `${i + 1}. ${w}`));
  return lines.join('\n');
}

function lib_lint() { return lib_lint; }
Object.assign(lib_lint, {
  SEO_BLOCKLIST,
  extractWikiLinks,
  findBrokenLinks,
  findSeoUrls,
  lintSkillLesson,
  lintBookChapter,
  lintBilingual,
  lintQuizBank,
  formatLintReport,
});
module.exports = lib_lint;
