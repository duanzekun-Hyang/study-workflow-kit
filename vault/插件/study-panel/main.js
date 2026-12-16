'use strict';
// 学习面板（Obsidian 插件 v1.3.0）：
// 1. 记住每个页面的阅读/滚动位置（切页、重启 Obsidian 不回顶部）。
// 2. 在笔记顶部显示吸顶「当前章节/知识点/任务」定位条（含 📖 对照分屏按钮），点击展开全章目录随时跳转。
// 3. 右侧边栏「学习面板」同步显示本章导航 + 学习面板.md +「下一步 / 会话 / 场景布局」按钮。
// 4. 自动识别当前文件所属学习项目与模式，写入 body[data-study-mode] 与状态栏，并支持三大场景布局一键切换。
const { Plugin, ItemView, MarkdownView, MarkdownRenderer, Modal, Notice } = require('obsidian');
const path = require('path');

const VIEW_TYPE = 'study-panel';
const MAX_SAVED_POSITIONS = 250;

function cleanTitle(raw) {
  return String(raw || '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function classifyH2(title) {
  if (/讲义|核心概念|原理|知识点/.test(title)) return 'lecture';
  if (/实操任务|实操练习|动手任务|练习任务/.test(title)) return 'tasks';
  if (/附录|排障|参考资料/.test(title)) return 'appendix';
  if (/读前问题|阅读块|思考题/.test(title)) return 'preread';
  if (/阅读过程记录|读中批注/.test(title)) return 'notes';
  if (/我的总结|读后总结/.test(title)) return 'summary';
  if (/AI 反馈|测验记录/.test(title)) return 'feedback';
  return 'other';
}

function parseOutline(text) {
  const lines = String(text || '').split(/\r?\n/);
  const items = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let i = 0;

  // 跳过 YAML frontmatter
  if (lines.length > 0 && lines[0].trim() === '---') {
    i = 1;
    while (i < lines.length && lines[i].trim() !== '---' && lines[i].trim() !== '...') i++;
    if (i < lines.length) i++;
  }

  let currentH2 = { title: '', kind: 'other' };
  let currentH3 = '';

  for (; i < lines.length; i++) {
    const line = lines[i];

    // 围栏代码块状态切换（避免把 bash/python 里的 # 注释误当成标题）
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim().replace(new RegExp(`^${fenceChar}+$`), '') === '') {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;

    // Markdown 标题 (# ~ ####)
    const hm = line.match(/^(#{1,4})\s+(.+?)\s*#*$/);
    if (hm) {
      const level = hm[1].length;
      const title = cleanTitle(hm[2]);
      if (!title) continue;

      let kind = 'other';
      let parentH2 = null;
      let parentH3 = null;

      if (level <= 2) {
        kind = classifyH2(title);
        currentH2 = { title, kind };
        currentH3 = '';
      } else {
        parentH2 = currentH2.title || null;
        if (level === 3) {
          currentH3 = title;
        } else if (level === 4) {
          parentH3 = currentH3 || null;
        }

        if (currentH2.kind === 'lecture') {
          kind = 'knowledge';
        } else if (currentH2.kind === 'tasks') {
          if (/自动验收|实操记录|参考资料|验收/.test(title)) {
            kind = 'other';
          } else {
            kind = 'task';
          }
        } else {
          kind = currentH2.kind;
        }
      }

      items.push({ line: i, level, title, kind, parentH2, parentH3 });
      continue;
    }

    // 「## 实操任务」下的顶级任务列表项（兼容 `1. 任务1：...`、`1. 任务：...`、`- **任务1**：...`）
    if (currentH2.kind === 'tasks') {
      const numTask = line.match(/^\s{0,2}(\d+)\.\s*(?:\*\*)?(任务\s*\d*)\s*[：:]\s*(.+)$/);
      const bulletTask = !numTask ? line.match(/^\s{0,2}[-*]\s*(?:\*\*)?(任务\s*\d+)\s*[：:]\s*(.+)$/) : null;
      if (numTask) {
        const listIdx = numTask[1];
        let label = numTask[2].replace(/\s+/g, '');
        if (label === '任务') label = `任务${listIdx}`;
        const desc = cleanTitle(numTask[3]);
        const title = desc ? `${label}：${desc}` : label;
        currentH3 = title;
        items.push({
          line: i,
          level: 3,
          title,
          kind: 'task',
          parentH2: currentH2.title || '实操任务',
          parentH3: null,
        });
      } else if (bulletTask) {
        const label = bulletTask[1].replace(/\s+/g, '');
        const desc = cleanTitle(bulletTask[2]);
        const title = desc ? `${label}：${desc}` : label;
        currentH3 = title;
        items.push({
          line: i,
          level: 3,
          title,
          kind: 'task',
          parentH2: currentH2.title || '实操任务',
          parentH3: null,
        });
      }
    }
  }

  return { items, totalLines: Math.max(1, lines.length) };
}

function badgeMeta(item) {
  if (!item) return { label: '📑 概览', cls: 'kind-other' };
  if (item.kind === 'lecture' || item.kind === 'knowledge') {
    return { label: '📖 讲义', cls: 'kind-knowledge' };
  }
  if (item.kind === 'tasks' || item.kind === 'task') {
    return { label: '🛠️ 实操任务', cls: 'kind-task' };
  }
  if (item.kind === 'appendix') {
    return { label: '📎 附录', cls: 'kind-appendix' };
  }
  if (item.kind === 'preread') {
    return { label: '❓ 读前 / 阅读块', cls: 'kind-knowledge' };
  }
  if (item.kind === 'notes') {
    return { label: '🖊 过程记录', cls: 'kind-other' };
  }
  if (item.kind === 'summary') {
    return { label: '📝 我的总结', cls: 'kind-task' };
  }
  if (item.kind === 'feedback') {
    return { label: '💬 反馈与测验', cls: 'kind-appendix' };
  }
  return { label: '📑 章节', cls: 'kind-other' };
}

function itemTag(item) {
  if (item.kind === 'task') return '🛠️';
  if (item.kind === 'knowledge') return '📖';
  if (item.kind === 'lecture') return '📚';
  if (item.kind === 'tasks') return '🎯';
  if (item.kind === 'appendix') return '📎';
  if (item.kind === 'preread') return '❓';
  if (item.kind === 'notes') return '🖊';
  if (item.kind === 'summary') return '📝';
  if (item.kind === 'feedback') return '💬';
  return '•';
}

function findActiveIndex(items, topLine) {
  if (!items || !items.length) return -1;
  const threshold = (typeof topLine === 'number' ? topLine : 0) + 2.5;
  let idx = -1;
  for (let i = 0; i < items.length; i++) {
    if (items[i].line <= threshold) idx = i;
    else break;
  }
  return idx;
}

function getScrollLine(view) {
  try {
    if (view && view.currentMode && typeof view.currentMode.getScroll === 'function') {
      const s = view.currentMode.getScroll();
      if (typeof s === 'number' && !Number.isNaN(s) && Number.isFinite(s)) return s;
    }
  } catch (_) {}
  return null;
}

function applyScrollLine(view, line) {
  try {
    if (view && view.currentMode && typeof view.currentMode.applyScroll === 'function') {
      view.currentMode.applyScroll(Math.max(0, line));
      return true;
    }
  } catch (_) {}
  return false;
}

function makeTp(app) {
  const obsidian = require('obsidian');
  const active = app.workspace.getActiveFile();

  const ask = (msg, def) => new Promise((resolve) => {
    const m = new Modal(app);
    let r = null;
    m.titleEl.setText(msg || '输入');
    m.onOpen = () => {
      const el = m.contentEl;
      const t = el.createEl('textarea');
      t.value = def || '';
      t.rows = 3;
      t.style.cssText = 'width:100%;resize:vertical';
      const row = el.createEl('div');
      row.style.marginTop = '8px';
      const ok = row.createEl('button', { text: '确定', cls: 'mod-cta' });
      ok.onclick = () => { r = t.value; m.close(); };
      const cancel = row.createEl('button', { text: '取消' });
      cancel.style.marginLeft = '6px';
      cancel.onclick = () => m.close();
      setTimeout(() => t.focus(), 50);
    };
    m.onClose = () => resolve(r);
    m.open();
  });

  const pick = (items, values, placeholder) => new Promise((resolve) => {
    const m = new Modal(app);
    let r = null;
    m.titleEl.setText(placeholder || '选择');
    m.onOpen = () => {
      const el = m.contentEl;
      el.style.maxHeight = '60vh';
      el.style.overflow = 'auto';
      items.forEach((label, i) => {
        const b = el.createEl('button', { text: label });
        b.style.cssText = 'display:block;width:100%;text-align:left;margin:4px 0;white-space:normal';
        b.onclick = () => { r = values[i]; m.close(); };
      });
    };
    m.onClose = () => resolve(r);
    m.open();
  });

  return {
    app,
    obsidian,
    file: {
      selection: () => '',
      title: active ? active.basename : '',
      path: () => (active ? active.path : ''),
      folder: () => (active && active.parent ? active.parent.path : ''),
    },
    date: { now: (fmt) => (window.moment ? window.moment().format(fmt) : '') },
    system: {
      prompt: (msg, def) => ask(msg, def),
      suggester: (items, values, throwOnCancel, placeholder) => pick(items, values, placeholder),
    },
    config: { target_file: active },
    user: {},
  };
}

class StudyPanelView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.outlineBox = null;
    this.panelBox = null;
  }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return '学习面板'; }
  getIcon() { return 'layout-dashboard'; }

  async onOpen() { await this.render(); }

  async run(action) {
    try {
      let study = window.__studyLib;
      if (typeof study !== 'function') {
        const base = this.app.vault.adapter.getBasePath();
        study = require(path.join(base, 'Scripts', 'lib_study.js'));
      }
      if (typeof study !== 'function') throw new Error('lib_study.js 没有导出函数');
      await study(makeTp(this.app), action);
    } catch (e) {
      new Notice(`学习面板：${e && e.message ? e.message : e}。先按一次 Ctrl+Shift+S 再试。`, 12000);
    }
  }

  renderOutlineSection() {
    if (!this.outlineBox) return;
    const box = this.outlineBox;
    box.empty();

    const info = this.plugin.getActiveOutlineSnapshot();
    if (!info || !info.items || info.items.length < 2) {
      box.style.display = 'none';
      return;
    }
    box.style.display = '';

    const titleRow = box.createEl('div', { cls: 'study-panel-outline-title' });
    titleRow.createEl('span', { text: `📍 本章导航 · ${info.file.basename}` });
    if (info.progressText) {
      titleRow.createEl('span', { text: info.progressText });
    }

    const list = box.createEl('div', { cls: 'study-panel-outline-list' });
    info.items.forEach((item, idx) => {
      const row = list.createEl('div', {
        cls: `study-nav-item level-${item.level}${idx === info.activeIndex ? ' is-active' : ''}`,
      });
      row.createEl('span', { cls: 'study-nav-item-tag', text: itemTag(item) });
      row.createEl('span', { cls: 'study-nav-item-text', text: item.title });
      row.title = item.title;
      row.onclick = () => this.plugin.jumpToItem(info.view, info.file, item);
      if (idx === info.activeIndex) {
        setTimeout(() => {
          try { row.scrollIntoView({ block: 'nearest' }); } catch (_) {}
        }, 0);
      }
    });
  }

  async render() {
    const el = this.contentEl;
    el.empty();
    const head = el.createEl('div');
    head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;gap:6px;flex-wrap:wrap';
    head.createEl('strong', { text: '学习面板' });
    const bar = head.createEl('div');
    bar.style.cssText = 'display:flex;gap:4px;flex-wrap:wrap';
    const step = bar.createEl('button', { text: '▶ 下一步', cls: 'mod-cta' });
    step.onclick = () => this.run('continue');
    const sess = bar.createEl('button', { text: '⏱ 会话' });
    sess.onclick = () => this.run('session');
    const refresh = bar.createEl('button', { text: '刷新' });
    refresh.onclick = () => this.render();
    const open = bar.createEl('button', { text: '打开' });
    open.onclick = () => {
      const f = this.plugin.panelFile();
      if (f) this.app.workspace.getLeaf(true).openFile(f);
    };

    const scenes = el.createEl('div');
    scenes.style.cssText = 'display:flex;gap:4px;margin-bottom:8px;flex-wrap:wrap';
    for (const [id, label, tip] of [
      ['reading', '📖 读书沉浸', '收起左侧文件树 + 右侧分屏打开双语对照/原文'],
      ['skill', '🛠 技能实战', '展开双栏 + 学习面板'],
      ['focus', '🎯 极简复习', '收起左右双栏，进入全屏专注'],
    ]) {
      const b = scenes.createEl('button', { text: label });
      b.title = tip;
      b.style.cssText = 'font-size:11.5px;padding:2px 7px;flex:1 1 auto';
      b.onclick = () => this.plugin.applySceneLayout(id);
    }

    // 本章实时导航卡片
    this.outlineBox = el.createEl('div', { cls: 'study-panel-outline-card' });
    this.renderOutlineSection();

    this.panelBox = el.createEl('div');
    const file = this.plugin.panelFile();
    if (!file) {
      this.panelBox.createEl('p', { text: '还没有 学习面板.md。在 Obsidian 里按 Ctrl+Shift+S →「📋 学习面板」生成一次。' });
      return;
    }
    const md = await this.app.vault.cachedRead(file);
    const body = this.panelBox.createEl('div');
    body.style.cssText = 'font-size:var(--font-ui-small)';
    try {
      await MarkdownRenderer.render(this.app, md, body, file.path, this);
    } catch (e) {
      body.setText(String(md));
    }
  }
}

class StudyPanelPlugin extends Plugin {
  async onload() {
    const saved = (await this.loadData()) || {};
    this.positions = saved.positions && typeof saved.positions === 'object' ? saved.positions : {};
    this.leafStates = new WeakMap();
    this.attachedLeaves = new Set();
    this.outlineCache = new Map();
    this.projectMetaCache = new Map();
    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass('study-status-pill');
    this.statusBarEl.style.display = 'none';
    this.saveTimer = null;
    this.popoverEl = null;
    this.popoverCleanup = null;

    this.registerView(VIEW_TYPE, (leaf) => new StudyPanelView(leaf, this));
    this.addRibbonIcon('layout-dashboard', '学习面板', () => this.activate());
    this.addCommand({ id: 'open-study-panel', name: '打开学习面板', callback: () => this.activate() });
    this.addCommand({
      id: 'toggle-chapter-nav',
      name: '打开本章知识点/任务目录',
      callback: () => this.openActivePopover(),
    });
    this.addCommand({
      id: 'scene-reading',
      name: '切换场景：📖 读书沉浸（收起左栏 + 右侧分屏对照）',
      callback: () => this.applySceneLayout('reading'),
    });
    this.addCommand({
      id: 'scene-skill',
      name: '切换场景：🛠 技能实战（展开双栏 + 学习面板）',
      callback: () => this.applySceneLayout('skill'),
    });
    this.addCommand({
      id: 'scene-focus',
      name: '切换场景：🎯 极简复习（收起双栏，全屏专注）',
      callback: () => this.applySceneLayout('focus'),
    });

    this.registerEvent(
      this.app.workspace.on('file-open', (file) => {
        this.closePopover();
        const leaf = this.app.workspace.getMostRecentLeaf();
        if (leaf && leaf.view instanceof MarkdownView && file) {
          this.handleLeafFileChange(leaf, leaf.view, file);
        }
        this.syncAmbientMode(file || this.app.workspace.getActiveFile());
        this.syncAllMarkdownLeaves();
      })
    );

    this.registerEvent(
      this.app.workspace.on('active-leaf-change', (leaf) => {
        this.closePopover();
        if (leaf && leaf.view instanceof MarkdownView && leaf.view.file) {
          this.ensureLeafAttached(leaf, leaf.view);
          this.handleLeafFileChange(leaf, leaf.view, leaf.view.file);
        }
        this.syncAmbientMode(leaf && leaf.view && leaf.view.file ? leaf.view.file : this.app.workspace.getActiveFile());
        this.refreshSidebarOutlines();
      })
    );

    this.registerEvent(
      this.app.workspace.on('layout-change', () => {
        this.syncAllMarkdownLeaves();
      })
    );

    this.registerEvent(
      this.app.workspace.on('editor-change', (_editor, info) => {
        const file = info && info.file ? info.file : this.app.workspace.getActiveFile();
        if (!file) return;
        this.outlineCache.delete(file.path);
        this.scheduleOutlineRefresh(file.path);
      })
    );

    this.registerEvent(
      this.app.vault.on('modify', (file) => {
        if (!file) return;
        this.outlineCache.delete(file.path);
        this.scheduleOutlineRefresh(file.path);
      })
    );

    this.registerEvent(
      this.app.vault.on('rename', (file, oldPath) => {
        if (oldPath && this.positions[oldPath]) {
          this.positions[file.path] = this.positions[oldPath];
          delete this.positions[oldPath];
          this.scheduleSave();
        }
        if (oldPath) this.outlineCache.delete(oldPath);
      })
    );

    this.registerEvent(
      this.app.vault.on('delete', (file) => {
        if (file && this.positions[file.path]) {
          delete this.positions[file.path];
          this.scheduleSave();
        }
        if (file) this.outlineCache.delete(file.path);
      })
    );

    this.app.workspace.onLayoutReady(() => {
      this.syncAllMarkdownLeaves();
      const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (activeView && activeView.file && activeView.leaf) {
        this.handleLeafFileChange(activeView.leaf, activeView, activeView.file, true);
      }
      this.syncAmbientMode(activeView ? activeView.file : this.app.workspace.getActiveFile());
    });
  }

  onunload() {
    this.clearAmbientMode();
    this.closePopover();
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.flushSave();

    for (const leaf of this.attachedLeaves) {
      const st = this.leafStates.get(leaf);
      if (!st) continue;
      if (st.contentEl && st.onScroll) {
        try { st.contentEl.removeEventListener('scroll', st.onScroll, true); } catch (_) {}
      }
      if (st.barEl && st.barEl.parentNode) {
        st.barEl.parentNode.removeChild(st.barEl);
      }
      if (st.scrollTimer) clearTimeout(st.scrollTimer);
      if (st.restoreTimers) st.restoreTimers.forEach((t) => clearTimeout(t));
    }
    this.attachedLeaves.clear();
    this.app.workspace.detachLeavesOfType(VIEW_TYPE);
  }

  scheduleSave() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushSave();
    }, 1000);
  }

  flushSave() {
    const entries = Object.entries(this.positions);
    if (entries.length > MAX_SAVED_POSITIONS) {
      entries.sort((a, b) => (b[1].ts || 0) - (a[1].ts || 0));
      this.positions = Object.fromEntries(entries.slice(0, MAX_SAVED_POSITIONS));
    }
    this.saveData({ positions: this.positions }).catch(() => {});
  }

  scheduleOutlineRefresh(filePath) {
    if (this.outlineRefreshTimer) clearTimeout(this.outlineRefreshTimer);
    this.outlineRefreshTimer = setTimeout(() => {
      this.outlineRefreshTimer = null;
      this.app.workspace.iterateAllLeaves((leaf) => {
        if (leaf.view instanceof MarkdownView && leaf.view.file && leaf.view.file.path === filePath) {
          this.updateNavBar(leaf, leaf.view, true);
        }
      });
      this.refreshSidebarOutlines();
    }, 350);
  }

  syncAllMarkdownLeaves() {
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.view instanceof MarkdownView && leaf.view.file) {
        this.ensureLeafAttached(leaf, leaf.view);
        this.updateNavBar(leaf, leaf.view, false);
      }
    });
  }

  ensureLeafAttached(leaf, view) {
    let st = this.leafStates.get(leaf);
    if (st && st.contentEl === view.contentEl && st.barEl && st.barEl.isConnected) {
      return st;
    }

    // 清理旧绑定
    if (st) {
      if (st.contentEl && st.onScroll) {
        try { st.contentEl.removeEventListener('scroll', st.onScroll, true); } catch (_) {}
      }
      if (st.barEl && st.barEl.parentNode) st.barEl.parentNode.removeChild(st.barEl);
    }

    const barEl = document.createElement('div');
    barEl.className = 'study-nav-bar is-hidden';
    const leftEl = document.createElement('div');
    leftEl.className = 'study-nav-left';
    const badgeEl = document.createElement('span');
    badgeEl.className = 'study-nav-badge';
    const crumbEl = document.createElement('span');
    crumbEl.className = 'study-nav-crumb';
    leftEl.appendChild(badgeEl);
    leftEl.appendChild(crumbEl);

    const rightEl = document.createElement('div');
    rightEl.className = 'study-nav-right';
    const compareEl = document.createElement('span');
    compareEl.className = 'study-nav-compare';
    compareEl.textContent = '📖 对照';
    compareEl.title = '在右侧分屏打开对应的原文 / 章节笔记';
    compareEl.style.display = 'none';
    const focusEl = document.createElement('span');
    focusEl.className = 'study-nav-compare';
    focusEl.textContent = '🎯 专注';
    focusEl.title = '一键切换「极简专注（收起双栏）↔ 恢复双栏」';
    const progressEl = document.createElement('span');
    progressEl.className = 'study-nav-progress';
    const toggleEl = document.createElement('span');
    toggleEl.className = 'study-nav-toggle';
    toggleEl.textContent = '目录 ▾';
    rightEl.appendChild(compareEl);
    rightEl.appendChild(focusEl);
    rightEl.appendChild(progressEl);
    rightEl.appendChild(toggleEl);

    barEl.appendChild(leftEl);
    barEl.appendChild(rightEl);

    if (view.containerEl && view.contentEl && view.contentEl.parentNode === view.containerEl) {
      view.containerEl.insertBefore(barEl, view.contentEl);
    }

    st = {
      contentEl: view.contentEl,
      barEl,
      badgeEl,
      crumbEl,
      compareEl,
      progressEl,
      pairedPath: null,
      lastFilePath: null,
      restoringUntil: 0,
      scrollTimer: null,
      restoreTimers: [],
      onScroll: null,
    };

    compareEl.addEventListener('click', (e) => {
      e.stopPropagation();
      if (st.pairedPath) {
        this.app.workspace.openLinkText(st.pairedPath, view.file ? view.file.path : '', 'split');
      }
    });

    focusEl.addEventListener('click', (e) => {
      e.stopPropagation();
      const ws = this.app.workspace;
      const collapsed = ws.leftSplit && ws.leftSplit.collapsed && ws.rightSplit && ws.rightSplit.collapsed;
      if (collapsed) {
        this.applySceneLayout('skill');
        focusEl.textContent = '🎯 专注';
      } else {
        this.applySceneLayout('focus');
        focusEl.textContent = '↩ 恢复';
      }
    });

    barEl.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.popoverEl && this.popoverOwnerBar === barEl) {
        this.closePopover();
      } else {
        this.openPopover(leaf, view, barEl);
      }
    });

    st.onScroll = (e) => {
      const target = e.target;
      if (
        !target ||
        !target.classList ||
        (!target.classList.contains('cm-scroller') && !target.classList.contains('markdown-preview-view'))
      ) {
        return;
      }
      if (st.scrollTimer) return;
      st.scrollTimer = setTimeout(() => {
        st.scrollTimer = null;
        if (!(leaf.view instanceof MarkdownView) || !leaf.view.file) return;
        const f = leaf.view.file;
        const scrollLine = getScrollLine(leaf.view);
        if (scrollLine !== null && Date.now() >= st.restoringUntil) {
          this.positions[f.path] = { scroll: scrollLine, ts: Date.now() };
          this.scheduleSave();
        }
        this.updateNavBar(leaf, leaf.view, false);
        this.refreshSidebarOutlines();
      }, 90);
    };

    view.contentEl.addEventListener('scroll', st.onScroll, { capture: true, passive: true });
    this.leafStates.set(leaf, st);
    this.attachedLeaves.add(leaf);
    return st;
  }

  handleLeafFileChange(leaf, view, file, forceRestore = false) {
    const st = this.ensureLeafAttached(leaf, view);
    const changed = forceRestore || st.lastFilePath !== file.path;
    st.lastFilePath = file.path;

    if (changed) {
      this.scheduleRestore(leaf, view, file.path, st);
    }
    this.updateNavBar(leaf, view, true);
  }

  scheduleRestore(leaf, view, filePath, st) {
    if (st.restoreTimers && st.restoreTimers.length) {
      st.restoreTimers.forEach((t) => clearTimeout(t));
      st.restoreTimers = [];
    }

    const saved = this.positions[filePath];
    if (!saved || typeof saved.scroll !== 'number' || saved.scroll <= 0.5) {
      // 没有历史进度（或上次停在顶部），短暂保护后正常记录
      st.restoringUntil = Date.now() + 200;
      return;
    }

    const target = saved.scroll;
    st.restoringUntil = Date.now() + 750;

    const tryApply = (isFirstPass) => {
      if (!(leaf.view instanceof MarkdownView) || !leaf.view.file || leaf.view.file.path !== filePath) return;
      const cur = getScrollLine(leaf.view);
      // 首次检查：如果 Obsidian 已经主动跳到了某个 #标题 / 搜索命中行（cur > 1.5），不覆盖这次显式跳转
      if (isFirstPass && cur !== null && cur > 1.5) {
        st.restoringUntil = 0;
        this.updateNavBar(leaf, leaf.view, false);
        return;
      }
      if (cur === null || Math.abs(cur - target) > 2) {
        applyScrollLine(leaf.view, target);
      }
      this.updateNavBar(leaf, leaf.view, false);
      this.refreshSidebarOutlines();
    };

    // CM6 长文档在实时预览下会异步测算代码块/折叠框高度，分阶段补正 3 次确保落点精准
    st.restoreTimers.push(setTimeout(() => tryApply(true), 45));
    st.restoreTimers.push(setTimeout(() => tryApply(false), 200));
    st.restoreTimers.push(setTimeout(() => tryApply(false), 450));
  }

  async getOutline(file, view) {
    const mtime = file.stat ? file.stat.mtime : 0;
    const cached = this.outlineCache.get(file.path);
    if (cached && cached.mtime === mtime) return cached.data;

    let text = '';
    if (view && view.getMode && view.getMode() === 'source' && view.editor && typeof view.editor.getValue === 'function') {
      text = view.editor.getValue();
    } else {
      text = await this.app.vault.cachedRead(file);
    }
    const data = parseOutline(text);
    this.outlineCache.set(file.path, { mtime, data });
    return data;
  }

  async updateNavBar(leaf, view, forceReload) {
    const st = this.leafStates.get(leaf);
    if (!st || !st.barEl || !view.file) return;
    if (forceReload) this.outlineCache.delete(view.file.path);

    const outline = await this.getOutline(view.file, view);
    if (!view.file) return;

    if (!outline.items || outline.items.length < 2) {
      st.barEl.classList.add('is-hidden');
      return;
    }

    st.barEl.classList.remove('is-hidden');
    const topLine = getScrollLine(view) ?? 0;
    const activeIdx = findActiveIndex(outline.items, topLine);
    const activeItem = activeIdx >= 0 ? outline.items[activeIdx] : null;
    const badge = badgeMeta(activeItem);

    st.badgeEl.className = `study-nav-badge ${badge.cls}`;
    st.badgeEl.textContent = badge.label;

    if (!activeItem) {
      st.crumbEl.textContent = `${view.file.basename}（开头概览）`;
    } else if (activeItem.level >= 4 && activeItem.parentH3) {
      st.crumbEl.textContent = `${activeItem.parentH3} › ${activeItem.title}`;
    } else if (activeItem.level === 2 && activeItem.kind === 'tasks') {
      st.crumbEl.textContent = `${activeItem.title}（任务说明与准备）`;
    } else {
      st.crumbEl.textContent = activeItem.title;
    }
    st.crumbEl.title = st.crumbEl.textContent;

    const pct = Math.min(100, Math.max(0, Math.round((topLine / Math.max(1, outline.totalLines - 15)) * 100)));
    st.progressEl.textContent = `${pct}%`;

    const paired = await this.resolvePairedPath(view.file).catch(() => null);
    st.pairedPath = paired;
    if (st.compareEl) st.compareEl.style.display = paired ? 'inline-block' : 'none';

    st.lastSnapshot = {
      file: view.file,
      view,
      items: outline.items,
      activeIndex: activeIdx,
      progressText: `${pct}%`,
    };
  }

  async applySceneLayout(scene) {
    const ws = this.app.workspace;
    try {
      if (scene === 'reading') {
        if (ws.leftSplit && ws.leftSplit.collapse) ws.leftSplit.collapse();
        if (ws.rightSplit && ws.rightSplit.expand) ws.rightSplit.expand();
        const active = ws.getActiveFile();
        if (active) {
          const paired = await this.resolvePairedPath(active).catch(() => null);
          if (paired) await ws.openLinkText(paired, active.path, 'split');
        }
        new Notice('📖 已切换至「读书沉浸」布局', 3000);
      } else if (scene === 'skill') {
        if (ws.leftSplit && ws.leftSplit.expand) ws.leftSplit.expand();
        if (ws.rightSplit && ws.rightSplit.expand) ws.rightSplit.expand();
        await this.activate();
        new Notice('🛠 已切换至「技能实战」布局', 3000);
      } else if (scene === 'focus') {
        if (ws.leftSplit && ws.leftSplit.collapse) ws.leftSplit.collapse();
        if (ws.rightSplit && ws.rightSplit.collapse) ws.rightSplit.collapse();
        new Notice('🎯 已切换至「极简复习」专注布局（按 Ctrl+P 搜「切换场景」可恢复）', 4000);
      }
    } catch (e) {
      new Notice(`⚠️ 切换场景布局失败：${e.message}`, 5000);
    }
  }

  clearAmbientMode() {
    if (typeof document !== 'undefined' && document.body) {
      delete document.body.dataset.studyMode;
      delete document.body.dataset.studyProject;
      document.body.style.removeProperty('--study-label');
    }
    if (this.statusBarEl) {
      this.statusBarEl.textContent = '';
      this.statusBarEl.style.display = 'none';
    }
  }

  async syncAmbientMode(file) {
    if (!file || !file.path) { this.clearAmbientMode(); return; }
    let dir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
    let claudePath = null;
    while (true) {
      const candidate = dir ? `${dir}/CLAUDE.md` : 'CLAUDE.md';
      if (this.app.vault.getAbstractFileByPath(candidate)) { claudePath = candidate; break; }
      if (!dir) break;
      dir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
    }
    if (!claudePath) { this.clearAmbientMode(); return; }

    const fObj = this.app.vault.getAbstractFileByPath(claudePath);
    const mtime = fObj && fObj.stat ? fObj.stat.mtime : 0;
    let meta = this.projectMetaCache.get(claudePath);
    if (!meta || meta.mtime !== mtime) {
      const md = await this.app.vault.adapter.read(claudePath).catch(() => '');
      const fm = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      const fmMode = fm ? ((fm[1].match(/^mode:\s*(\S+)/m) || [])[1] || '').toLowerCase() : '';
      const mode = (fmMode === 'skill' || fmMode === 'book')
        ? fmMode
        : (/^-\s*学习方式[：:]\s*技能模式/m.test(md) ? 'skill' : 'book');
      const title = ((md.match(/^# 学习项目：(.+)$/m) || [])[1] || dir.split('/').pop() || '学习').trim();
      const shortName = title.replace(/^读书-/, '').trim();
      meta = { mtime, mode, title, shortName, projectDir: dir };
      this.projectMetaCache.set(claudePath, meta);
    }

    const icon = meta.mode === 'book' ? '📖' : '🛠';
    const modeName = meta.mode === 'book' ? '读书模式' : '技能模式';
    const label = `${icon} ${modeName} · ${meta.shortName}`;

    if (typeof document !== 'undefined' && document.body) {
      document.body.dataset.studyMode = meta.mode;
      document.body.dataset.studyProject = meta.projectDir;
      document.body.style.setProperty('--study-label', JSON.stringify(label));
    }

    if (this.statusBarEl) {
      const unitNo = (file.basename.match(/^(\d+)/) || [])[1];
      let unitTag = '';
      if (unitNo) {
        const progPath = meta.projectDir ? `${meta.projectDir}/进度.md` : '进度.md';
        const prog = await this.app.vault.adapter.read(progPath).catch(() => '');
        const row = prog.split('\n').find((l) => /^\|\s*\[\[/.test(l) && new RegExp(`\\/${unitNo}[^\\]]*\\]\\]`).test(l));
        const st = row ? (row.split('|')[2] || '').trim() : '';
        unitTag = ` · 第 ${unitNo} ${meta.mode === 'book' ? '章' : '课'}${st ? ` ${st}` : ''}`;
      }
      this.statusBarEl.textContent = `${icon} ${meta.shortName}${unitTag}`;
      this.statusBarEl.style.display = '';
    }
  }

  async resolvePairedPath(file) {
    if (!file || !file.path) return null;
    const norm = (s) => String(s || '').replace(/^\[\[|\]\]$/g, '').split('|')[0].replace(/\.md$/, '').trim();
    const md = await this.app.vault.adapter.read(file.path).catch(() => '');
    const bi = md.match(/^双语对照[：:]\s*\[\[([^\]|]+)/m);
    if (bi) return norm(bi[1]);
    const cache = this.app.metadataCache.getFileCache(file);
    const src = cache && cache.frontmatter && cache.frontmatter.source;
    if (src) return norm(src);
    if (/\/资料\//.test(file.path)) {
      const projectDir = file.path.slice(0, file.path.indexOf('/资料/'));
      const baseRaw = file.basename.replace(/-双语$/, '');
      const chDir = `${projectDir}/章节`;
      const chFiles = this.app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(`${chDir}/`));
      for (const cf of chFiles) {
        const cc = this.app.metadataCache.getFileCache(cf);
        const cSrc = cc && cc.frontmatter && cc.frontmatter.source ? norm(cc.frontmatter.source) : '';
        if (cSrc && (cSrc.endsWith(`/${baseRaw}`) || cSrc.endsWith(`/${file.basename}`))) return cf.path.replace(/\.md$/, '');
      }
    }
    return null;
  }

  getActiveOutlineSnapshot() {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || !view.leaf) return null;
    const st = this.leafStates.get(view.leaf);
    return st ? st.lastSnapshot : null;
  }

  refreshSidebarOutlines() {
    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE);
    for (const l of leaves) {
      if (l.view && typeof l.view.renderOutlineSection === 'function') {
        l.view.renderOutlineSection();
      }
    }
  }

  jumpToItem(view, file, item) {
    if (!view || !file || !item) return;
    const targetLine = Math.max(0, item.line - 1);
    const st = view.leaf ? this.leafStates.get(view.leaf) : null;
    if (st) st.restoringUntil = Date.now() + 350;

    applyScrollLine(view, targetLine);
    if (view.getMode && view.getMode() === 'source' && view.editor && typeof view.editor.setCursor === 'function') {
      try { view.editor.setCursor({ line: item.line, ch: 0 }); } catch (_) {}
    }

    this.positions[file.path] = { scroll: targetLine, ts: Date.now() };
    this.scheduleSave();
    if (view.leaf) {
      setTimeout(() => {
        this.updateNavBar(view.leaf, view, false);
        this.refreshSidebarOutlines();
      }, 60);
    }
  }

  openActivePopover() {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || !view.leaf || !view.file) {
      new Notice('请先打开一篇笔记');
      return;
    }
    const st = this.ensureLeafAttached(view.leaf, view);
    this.openPopover(view.leaf, view, st.barEl);
  }

  closePopover() {
    if (this.popoverCleanup) {
      this.popoverCleanup();
      this.popoverCleanup = null;
    }
    if (this.popoverEl && this.popoverEl.parentNode) {
      this.popoverEl.parentNode.removeChild(this.popoverEl);
    }
    this.popoverEl = null;
    this.popoverOwnerBar = null;
  }

  async openPopover(leaf, view, barEl) {
    this.closePopover();
    if (!view || !view.file) return;

    const outline = await this.getOutline(view.file, view);
    if (!outline.items || !outline.items.length) {
      new Notice('当前笔记没有可跳转的标题或任务');
      return;
    }

    const topLine = getScrollLine(view) ?? 0;
    const activeIdx = findActiveIndex(outline.items, topLine);

    const hasKnowledge = outline.items.some((x) => x.kind === 'knowledge' || x.kind === 'lecture');
    const hasTasks = outline.items.some((x) => x.kind === 'task' || x.kind === 'tasks');
    const hasBookSec = outline.items.some((x) => x.kind === 'preread' || x.kind === 'summary' || x.kind === 'notes' || x.kind === 'feedback');

    const pop = document.createElement('div');
    pop.className = 'study-nav-popover';

    const header = document.createElement('div');
    header.className = 'study-nav-popover-header';
    const filtersEl = document.createElement('div');
    filtersEl.className = 'study-nav-filters';

    let currentFilter = 'all';
    let currentQuery = '';

    const filterDefs = [{ id: 'all', label: `全部 (${outline.items.length})` }];
    if (hasKnowledge) {
      const cnt = outline.items.filter((x) => x.kind === 'knowledge' || x.kind === 'lecture').length;
      filterDefs.push({ id: 'knowledge', label: `📖 讲义 (${cnt})` });
    }
    if (hasTasks) {
      const cnt = outline.items.filter((x) => x.kind === 'task').length;
      filterDefs.push({ id: 'tasks', label: `🛠️ 任务 (${cnt || 1})` });
    }
    if (hasBookSec) {
      const cnt = outline.items.filter((x) => x.kind === 'preread' || x.kind === 'notes').length;
      if (cnt) filterDefs.push({ id: 'preread', label: `❓ 读前/记录 (${cnt})` });
      const sumCnt = outline.items.filter((x) => x.kind === 'summary' || x.kind === 'feedback').length;
      if (sumCnt) filterDefs.push({ id: 'summary', label: `📝 总结/反馈 (${sumCnt})` });
    }

    const filterBtns = [];
    const listEl = document.createElement('div');
    listEl.className = 'study-nav-list';

    const renderList = () => {
      listEl.innerHTML = '';
      const q = currentQuery.trim().toLowerCase();
      let activeRow = null;
      let count = 0;

      outline.items.forEach((item, idx) => {
        if (currentFilter === 'knowledge' && item.kind !== 'knowledge' && item.kind !== 'lecture') return;
        if (currentFilter === 'tasks' && item.kind !== 'task' && item.kind !== 'tasks') return;
        if (currentFilter === 'preread' && item.kind !== 'preread' && item.kind !== 'notes') return;
        if (currentFilter === 'summary' && item.kind !== 'summary' && item.kind !== 'feedback') return;
        if (q && !item.title.toLowerCase().includes(q)) return;

        count++;
        const row = document.createElement('div');
        row.className = `study-nav-item level-${item.level}${idx === activeIdx ? ' is-active' : ''}`;
        const tag = document.createElement('span');
        tag.className = 'study-nav-item-tag';
        tag.textContent = itemTag(item);
        const txt = document.createElement('span');
        txt.className = 'study-nav-item-text';
        txt.textContent = item.title;
        row.appendChild(tag);
        row.appendChild(txt);
        row.title = item.title;
        row.addEventListener('click', (e) => {
          e.stopPropagation();
          this.jumpToItem(view, view.file, item);
          this.closePopover();
        });
        listEl.appendChild(row);
        if (idx === activeIdx) activeRow = row;
      });

      if (count === 0) {
        const empty = document.createElement('div');
        empty.className = 'study-nav-empty';
        empty.textContent = '没有匹配的章节或任务';
        listEl.appendChild(empty);
      } else if (activeRow) {
        setTimeout(() => {
          try { activeRow.scrollIntoView({ block: 'center' }); } catch (_) {}
        }, 0);
      }
    };

    filterDefs.forEach((def) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `study-nav-filter-btn${def.id === currentFilter ? ' is-active' : ''}`;
      btn.textContent = def.label;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        currentFilter = def.id;
        filterBtns.forEach((b) => b.classList.toggle('is-active', b.dataset.id === currentFilter));
        renderList();
      });
      btn.dataset.id = def.id;
      filterBtns.push(btn);
      filtersEl.appendChild(btn);
    });

    header.appendChild(filtersEl);

    if (outline.items.length >= 6) {
      const search = document.createElement('input');
      search.type = 'text';
      search.className = 'study-nav-search';
      search.placeholder = '筛选知识点/任务…';
      search.addEventListener('input', () => {
        currentQuery = search.value;
        renderList();
      });
      search.addEventListener('click', (e) => e.stopPropagation());
      header.appendChild(search);
    }

    pop.appendChild(header);
    pop.appendChild(listEl);
    document.body.appendChild(pop);

    // 计算弹窗位置（紧贴定位条下方）
    const rect = barEl.getBoundingClientRect();
    const popWidth = Math.min(520, window.innerWidth - 32);
    const left = Math.max(12, Math.min(rect.left + 8, window.innerWidth - popWidth - 12));
    const top = Math.min(rect.bottom + 4, window.innerHeight - 160);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;

    renderList();

    const onDocClick = (e) => {
      if (!pop.contains(e.target) && !barEl.contains(e.target)) {
        this.closePopover();
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') this.closePopover();
    };
    setTimeout(() => {
      document.addEventListener('mousedown', onDocClick, true);
      document.addEventListener('keydown', onKeyDown, true);
    }, 0);

    this.popoverEl = pop;
    this.popoverOwnerBar = barEl;
    this.popoverCleanup = () => {
      document.removeEventListener('mousedown', onDocClick, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }

  panelFile() {
    const files = this.app.vault.getMarkdownFiles().filter((f) => f.name === '学习面板.md');
    return files.length ? files[0] : null;
  }

  async activate() {
    const workspace = this.app.workspace;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      if (!leaf) return;
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    workspace.revealLeaf(leaf);
  }
}

StudyPanelPlugin.parseOutline = parseOutline;
module.exports = StudyPanelPlugin;
