'use strict';
// 学习面板（Obsidian 插件）：把 学习面板.md 渲染到右侧边栏，并提供「下一步 / 会话」按钮。
// 按钮通过一个最小的 tp 兼容层调用库里的 Scripts/lib_study.js（和学习助手同一份逻辑）。
const { Plugin, ItemView, MarkdownRenderer, Modal, Notice } = require('obsidian');
const path = require('path');

const VIEW_TYPE = 'study-panel';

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

    const file = this.plugin.panelFile();
    if (!file) {
      el.createEl('p', { text: '还没有 学习面板.md。在 Obsidian 里按 Ctrl+Shift+S →「📋 学习面板」生成一次。' });
      return;
    }
    const md = await this.app.vault.cachedRead(file);
    const body = el.createEl('div');
    body.style.cssText = 'font-size:var(--font-ui-small)';
    try {
      await MarkdownRenderer.render(this.app, md, body, file.path, this);
    } catch (e) {
      body.setText(String(md));
    }
  }
}

module.exports = class StudyPanelPlugin extends Plugin {
  async onload() {
    this.registerView(VIEW_TYPE, (leaf) => new StudyPanelView(leaf, this));
    this.addRibbonIcon('layout-dashboard', '学习面板', () => this.activate());
    this.addCommand({ id: 'open-study-panel', name: '打开学习面板', callback: () => this.activate() });
  }
  onunload() {
    this.app.workspace.detachLeavesOfType(VIEW_TYPE);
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
};
