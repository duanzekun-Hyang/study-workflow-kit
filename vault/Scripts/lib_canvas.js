/**
 * 0-Token 确定性 JSON Canvas 1.0 生成与校验模块（Scripts/lib_canvas.js）
 * 严格遵循 JSON Canvas Spec 1.0，不依赖 Obsidian API，兼容 Templater Function() 加载。
 */

const VALID_NODE_TYPES = new Set(['text', 'file', 'link', 'group']);
const VALID_SIDES = new Set(['top', 'right', 'bottom', 'left']);

function statusColor(status, hasWeak) {
  if (hasWeak) return '1'; // 红：存在待巩固薄弱点或高把握错误
  if (/已掌握/.test(status)) return '4'; // 绿
  if (/已测验|复习中/.test(status)) return '3'; // 黄
  if (/读前/.test(status)) return '5'; // 青
  if (/已略读/.test(status)) return '6'; // 紫
  return ''; // 未开始 / 已跳过：默认灰
}

function parseModulesFromRoadmap(roadmapText) {
  const text = String(roadmapText || '').replace(/\r/g, '');
  const parts = text.split(/^##\s+/m).slice(1);
  const modules = [];
  for (const part of parts) {
    const firstNl = part.indexOf('\n');
    const title = (firstNl === -1 ? part : part.slice(0, firstNl)).trim();
    if (!/(模块|里程碑|阶段|Module|Milestone|M\d+)/i.test(title)) continue;
    const body = firstNl === -1 ? '' : part.slice(firstNl + 1);
    const lessons = [];
    const seen = new Set();
    for (const line of body.split('\n')) {
      const tm = line.match(/^\|\s*(\d{1,2})\s*\|\s*([^|]+)\|/);
      const lm = !tm ? line.match(/^\s*[-*]\s*(?:第\s*)?(\d{1,2})\s*[课章]?[：:\s]+(.+)$/) : null;
      const m = tm || lm;
      if (!m) continue;
      const no = Number(m[1]);
      if (seen.has(no)) continue;
      seen.add(no);
      lessons.push({ no, title: m[2].trim() });
    }
    if (lessons.length) modules.push({ title, lessons });
  }
  return modules;
}

function buildLegendNode(name, modeLabel, rows) {
  const done = rows.filter((r) => /已掌握/.test(r.status)).length;
  const tested = rows.filter((r) => /已测验|复习中/.test(r.status)).length;
  const reading = rows.filter((r) => /读前/.test(r.status)).length;
  const skipped = rows.filter((r) => /已略读|已跳过/.test(r.status)).length;
  return {
    id: 'legend',
    type: 'text',
    x: 0,
    y: -170,
    width: 680,
    height: 120,
    color: '6',
    text: [
      `# 🗺️ ${name} · 知识地图（${modeLabel}）`,
      `进度：已掌握 **${done}** · 已测验/复习 **${tested}** · 进行中 **${reading}**${skipped ? ` · 略读/跳过 **${skipped}**` : ''} · 总计 **${rows.length}**`,
      '颜色：🟢 已掌握 · 🟡 已测验/复习中 · 🔵 读前 · 🔴 有待巩固薄弱点 · ⚪ 未开始',
    ].join('\n'),
  };
}

function buildSkillCanvas({ projectDir, name, roadmapText, progressRows = [], existingFiles = new Set(), weakUnits = new Set() }) {
  const rowByNo = new Map();
  for (const r of progressRows) if (r.no !== null) rowByNo.set(r.no, r);
  let modules = parseModulesFromRoadmap(roadmapText);
  if (!modules.length) {
    // 无路线图模块时，按每 6 课自动分一行
    const sorted = [...progressRows].sort((a, b) => (a.no || 0) - (b.no || 0));
    for (let i = 0; i < sorted.length; i += 6) {
      const slice = sorted.slice(i, i + 6);
      modules.push({
        title: `阶段 ${Math.floor(i / 6) + 1}`,
        lessons: slice.map((r) => ({ no: r.no, title: r.base.replace(/^\d+-?/, '') })),
      });
    }
  }

  const groups = [];
  const itemNodes = [];
  const edges = [];
  const CARD_W = 280;
  const CARD_H = 150;
  const GAP_X = 50;
  const GAP_Y = 90;
  const PAD = 36;
  const MAX_COLS = 6;

  let curY = 0;
  let prevGroupId = null;

  modules.forEach((mod, mi) => {
    const cols = Math.min(MAX_COLS, Math.max(1, mod.lessons.length));
    const rowsInMod = Math.ceil(mod.lessons.length / MAX_COLS);
    const gId = `group-m${mi + 1}`;
    const gW = cols * CARD_W + (cols - 1) * GAP_X + PAD * 2;
    const gH = rowsInMod * CARD_H + (rowsInMod - 1) * 44 + PAD * 2 + 24;
    groups.push({
      id: gId,
      type: 'group',
      label: mod.title,
      x: 0,
      y: curY,
      width: gW,
      height: gH,
    });
    if (prevGroupId) {
      edges.push({
        id: `edge-${prevGroupId}-${gId}`,
        fromNode: prevGroupId,
        fromSide: 'bottom',
        toNode: gId,
        toSide: 'top',
      });
    }
    prevGroupId = gId;

    let prevLessonId = null;
    mod.lessons.forEach((les, li) => {
      const col = li % MAX_COLS;
      const row = Math.floor(li / MAX_COLS);
      const x = PAD + col * (CARD_W + GAP_X);
      const y = curY + PAD + 24 + row * (CARD_H + 44);
      const pr = rowByNo.get(les.no);
      const status = pr ? pr.status : '未开始';
      const nn = String(les.no).padStart(2, '0');
      const nodeId = `unit-${nn}`;
      const filePath = pr ? `${pr.link.replace(/\.md$/i, '')}.md` : '';
      const hasFile = !!(filePath && existingFiles.has(filePath));
      const color = statusColor(status, weakUnits.has(nn));
      const node = hasFile
        ? { id: nodeId, type: 'file', file: filePath, x, y, width: CARD_W, height: CARD_H }
        : { id: nodeId, type: 'text', text: `### ${nn} · ${les.title}\n状态：${status}`, x, y, width: CARD_W, height: CARD_H };
      if (color) node.color = color;
      itemNodes.push(node);

      if (prevLessonId && col > 0) {
        edges.push({
          id: `edge-${prevLessonId}-${nodeId}`,
          fromNode: prevLessonId,
          fromSide: 'right',
          toNode: nodeId,
          toSide: 'left',
        });
      }
      prevLessonId = nodeId;
    });

    curY += gH + GAP_Y;
  });

  // JSON Canvas 1.0: group 节点必须排在最前面（底层 z-index）
  const nodes = [...groups, buildLegendNode(name, '技能模式', progressRows), ...itemNodes];
  return { nodes, edges };
}

function buildBookCanvas({ projectDir, name, blueprintMap = {}, progressRows = [], existingFiles = new Set(), weakUnits = new Set() }) {
  const sorted = [...progressRows].sort((a, b) => (a.no ?? 999) - (b.no ?? 999));
  const groups = [];
  const itemNodes = [];
  const edges = [];
  const CARD_W = 300;
  const CARD_H = 160;
  const GAP_X = 50;
  const GAP_Y = 50;
  const COLS = 4;
  const PAD = 36;

  const totalRows = Math.max(1, Math.ceil(sorted.length / COLS));
  const gW = Math.min(COLS, Math.max(1, sorted.length)) * CARD_W + (Math.min(COLS, Math.max(1, sorted.length)) - 1) * GAP_X + PAD * 2;
  const gH = totalRows * CARD_H + (totalRows - 1) * GAP_Y + PAD * 2 + 24;
  groups.push({ id: 'group-book', type: 'group', label: `📘 ${name} · 全书章节`, x: 0, y: 0, width: gW, height: gH });

  let prevId = null;
  sorted.forEach((r, idx) => {
    const col = idx % COLS;
    const row = Math.floor(idx / COLS);
    const x = PAD + col * (CARD_W + GAP_X);
    const y = PAD + 24 + row * (CARD_H + GAP_Y);
    const nn = r.no !== null ? String(r.no).padStart(2, '0') : String(idx).padStart(2, '0');
    const nodeId = `chap-${nn}`;
    const filePath = `${r.link.replace(/\.md$/i, '')}.md`;
    const hasFile = existingFiles.has(filePath);
    const plan = blueprintMap[r.no] ? blueprintMap[r.no].plan : '';
    const color = statusColor(r.status, weakUnits.has(nn));
    const node = hasFile
      ? { id: nodeId, type: 'file', file: filePath, x, y, width: CARD_W, height: CARD_H }
      : { id: nodeId, type: 'text', text: `### ${r.base}\n状态：${r.status}${plan ? ` · ${plan}` : ''}`, x, y, width: CARD_W, height: CARD_H };
    if (color) node.color = color;
    itemNodes.push(node);

    if (prevId && col > 0) {
      edges.push({ id: `edge-${prevId}-${nodeId}`, fromNode: prevId, fromSide: 'right', toNode: nodeId, toSide: 'left' });
    }
    prevId = nodeId;
  });

  const nodes = [...groups, buildLegendNode(name, '读书模式', progressRows), ...itemNodes];
  return { nodes, edges };
}

function validateCanvas(canvas) {
  const errors = [];
  if (!canvas || typeof canvas !== 'object') return { ok: false, errors: ['Canvas 必须是 JSON 对象'] };
  if (!Array.isArray(canvas.nodes)) errors.push('缺少 nodes 数组');
  if (!Array.isArray(canvas.edges)) errors.push('缺少 edges 数组');
  if (errors.length) return { ok: false, errors };

  const ids = new Set();
  let seenNonGroup = false;
  for (const n of canvas.nodes) {
    if (!n || typeof n.id !== 'string' || !n.id) errors.push('节点缺少合法字符串 id');
    else if (ids.has(n.id)) errors.push(`节点 id 重复：${n.id}`);
    else ids.add(n.id);

    if (!VALID_NODE_TYPES.has(n.type)) errors.push(`节点 ${n.id} 的 type 非法：${n.type}`);
    if (n.type === 'group' && seenNonGroup) errors.push(`group 节点 ${n.id} 必须排在普通节点之前以保证 z-index 在底层`);
    if (n.type !== 'group') seenNonGroup = true;

    for (const k of ['x', 'y', 'width', 'height']) {
      if (!Number.isInteger(n[k])) errors.push(`节点 ${n.id} 的 ${k} 必须是整数：${n[k]}`);
    }
    if (n.type === 'file' && (typeof n.file !== 'string' || !n.file)) errors.push(`file 节点 ${n.id} 缺少 file 路径`);
    if (n.type === 'text' && typeof n.text !== 'string') errors.push(`text 节点 ${n.id} 缺少 text`);
    if (n.color !== undefined && !/^([1-6]|#[0-9a-fA-F]{6})$/.test(String(n.color))) {
      errors.push(`节点 ${n.id} 的 color 非法：${n.color}`);
    }
  }

  const edgeIds = new Set();
  for (const e of canvas.edges) {
    if (!e || typeof e.id !== 'string' || !e.id) errors.push('边缺少合法 id');
    else if (edgeIds.has(e.id)) errors.push(`边 id 重复：${e.id}`);
    else edgeIds.add(e.id);
    if (!ids.has(e.fromNode)) errors.push(`边 ${e.id} 的 fromNode 不存在：${e.fromNode}`);
    if (!ids.has(e.toNode)) errors.push(`边 ${e.id} 的 toNode 不存在：${e.toNode}`);
    if (e.fromSide && !VALID_SIDES.has(e.fromSide)) errors.push(`边 ${e.id} 的 fromSide 非法：${e.fromSide}`);
    if (e.toSide && !VALID_SIDES.has(e.toSide)) errors.push(`边 ${e.id} 的 toSide 非法：${e.toSide}`);
  }

  return { ok: errors.length === 0, errors };
}

const TEMPLATE_SHELL_RE = /^(读前问题|讲义|实操任务|实操练习|动手任务|自动验收|我的实操记录|阅读过程记录|阅读块|我的总结|AI\s*反馈|测验记录|完成标准|排障与扩展附录|参考资料|本章小结|学习目标)$/;
const LEADING_NUM_RE = /^(?:第\s*[0-9一二三四五六七八九十百]+\s*[课章节讲部分步]\s*[:：、.\s-]*|[0-9]+(?:\.[0-9]+)*\s*[、.．)）:：\s-]+|[一二三四五六七八九十百]+\s*[、.．)）:：\s-]+)/;

function cleanConceptLabel(raw) {
  let s = String(raw || '').replace(/`([^`]+)`/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\s+/g, ' ').trim();
  s = s.replace(LEADING_NUM_RE, '').trim();
  if (!s || TEMPLATE_SHELL_RE.test(s)) return '';
  return s;
}

function deterministicShuffle(arr, seedStr) {
  const out = [...arr];
  let h = 2166136261;
  const src = String(seedStr || 'feynman');
  for (let i = 0; i < src.length; i++) { h ^= src.charCodeAt(i); h = Math.imul(h, 16777619); }
  let state = (h >>> 0) || 1337;
  const nextRand = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(nextRand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function extractFallbackConcepts(md) {
  const text = String(md || '').replace(/\r/g, '');
  const lec = text.match(/^##\s+讲义[^\n]*\n([\s\S]*?)(?=^##\s|$(?![\s\S]))/m);
  const body = lec ? lec[1] : text.replace(/^---[\s\S]*?---\n/, '');
  const found = [];
  const seen = new Set();
  const push = (raw) => {
    const c = cleanConceptLabel(raw);
    if (!c || c.length < 2 || c.length > 28 || seen.has(c)) return;
    seen.add(c);
    found.push(c);
  };
  for (const m of body.matchAll(/\*\*([^*\n]{2,26})\*\*/g)) push(m[1]);
  for (const m of body.matchAll(/^###\s+(.+)$/gm)) {
    const cleaned = cleanConceptLabel(m[1]);
    for (const part of cleaned.split(/[：:、，,\/与和（(]/)) push(part);
  }
  return {
    concepts: found.slice(0, 8),
    scenarios: ['把本章最容易踩坑的报错/反例场景拖到这里，连向它背后的原因节点'],
  };
}

function buildFeynmanCanvas({ name, unitTitle, concepts = [], scenarios = [], items = [], seed }) {
  const rawConcepts = concepts.length ? concepts : items;
  const cleanConcepts = [];
  const seen = new Set();
  for (const c of rawConcepts) {
    const label = cleanConceptLabel(c);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    cleanConcepts.push({ kind: 'concept', label });
  }
  const cleanScenarios = [];
  for (const sc of scenarios || []) {
    const label = String(sc || '').trim();
    if (!label || seen.has(label)) continue;
    seen.add(label);
    cleanScenarios.push({ kind: 'scenario', label });
  }
  const combined = cleanConcepts.length
    ? [...cleanConcepts.slice(0, 8), ...cleanScenarios.slice(0, 2)]
    : [
      { kind: 'concept', label: '核心机制 A' },
      { kind: 'concept', label: '核心机制 B' },
      { kind: 'concept', label: '关键前提 / 边界' },
      { kind: 'scenario', label: '典型故障 / 反例场景' },
    ];
  const shuffled = deterministicShuffle(combined, seed || `${name}-${unitTitle || ''}`);

  const nodes = [
    {
      id: 'feynman-guide',
      type: 'text',
      x: 0,
      y: -230,
      width: 740,
      height: 185,
      color: '6',
      text: [
        `# 🧠 费曼拓扑白板 · ${name}${unitTitle ? `（${unitTitle}）` : ''}`,
        '',
        '- 下方卡片已**去掉序号并打乱顺序**：🔵 青色 = 原子概念/机制，🟠 橙色 = 故障/反例场景。',
        '- 请**不看原文**，先拖动卡片按你的理解分组，再从卡片边缘拖出箭头连线，**双击连线**写上关系（如「依赖」「唯一标识」「耗尽导致」「对比」）。',
        '- 连完后回到费曼笔记，直接回答新手朋友的开场提问！',
      ].join('\n'),
    },
  ];
  const W = 280, H = 160, COLS = 3, GAP_X = 110, GAP_Y = 95;
  shuffled.forEach((item, idx) => {
    const col = idx % COLS;
    const row = Math.floor(idx / COLS);
    const isScenario = item.kind === 'scenario';
    nodes.push({
      id: `${isScenario ? 'scenario' : 'concept'}-${idx + 1}`,
      type: 'text',
      x: col * (W + GAP_X),
      y: row * (H + GAP_Y),
      width: W,
      height: H,
      color: isScenario ? '2' : '5',
      text: isScenario
        ? `### 🔥 场景 / 反例\n${item.label}\n\n（拖线指向背后的根因概念）`
        : `### ${item.label}\n\n（大白话直觉：……）`,
    });
  });
  return { nodes, edges: [] };
}

function lib_canvas() { return lib_canvas; }
Object.assign(lib_canvas, {
  parseModulesFromRoadmap,
  buildSkillCanvas,
  buildBookCanvas,
  buildFeynmanCanvas,
  extractFallbackConcepts,
  cleanConceptLabel,
  validateCanvas,
});
module.exports = lib_canvas;
