/**
 * 划线提问（Templater 用户脚本）  快捷键建议：Ctrl+Shift+A
 * 选中文字 → 选择提问方式 → 选中文字立刻变成链接 → AI（Claude / Codex / DeepSeek）在后台回答，自动写入回答页
 * 回答页保存位置：当前笔记所属学习项目（向上找到 CLAUDE.md 的文件夹）/问答/
 */
const path = require('path');

// 个人设置在库根目录的「学习设置.md」（学习助手第一次运行时自动生成），这里只读取；调用 AI 的部分在 Scripts/lib_ai.js
const os = require('os');
function loadAI(app) {
  const tpl = app.plugins && app.plugins.plugins && app.plugins.plugins['templater-obsidian'];
  const folder = (tpl && tpl.settings && tpl.settings.user_scripts_folder) || 'Scripts';
  const file = path.join(app.vault.adapter.getBasePath(), folder, 'lib_ai.js');
  try { delete require.cache[require.resolve(file)]; } catch (_) {}
  return require(file);
}
function loadSettings(app) {
  const AI = loadAI(app);
  const f = app.vault.getAbstractFileByPath('学习设置.md');
  const fm = f ? ((app.metadataCache.getFileCache(f) || {}).frontmatter || {}) : {};
  const s = { ...AI.readAISettings(fm), askModel: 'haiku', AI };
  if (fm['划线提问模型'] !== undefined) s.askModel = fm['划线提问模型'] || '';
  return s;
}
const QA_FOLDER = '问答';
const TIMEOUT_MINUTES = 5;

const PROJECT_MARK = 'CLAUDE.md';
const PLACEHOLDER = '⏳ AI 正在回答，请稍候……（完成后这里会自动替换成回答）';

const MODES = [
  { label: '✍️ 我这样理解对吗…', name: '理解校验', ask: null,
    promptTip: '用你自己的话说说你对这段的理解（猜错也没关系，支持多行）',
    wrap: (u) => `我对这段内容的理解是：\n「${u}」\n\n请不要把整段讲义重新背诵一遍，只针对我的理解简明回复（200 字以内）：\n1. 我哪部分理解抓对了；\n2. 哪一环理解偏了、反了或漏了关键成立条件（用一句大白话或小反例直接点破）；\n3. 用一句话给出修正后的准确结论。` },
  { label: '💡 通俗解释这段话', name: '通俗解释',
    ask: '请用通俗易懂的方式解释这段内容，可以用一个生活中的类比；最后用一句话概括要点。' },
  { label: '🧩 我缺哪些前置知识？', name: '前置知识',
    ask: '这段我看不懂。先不要直接解释它，请指出理解它需要哪些前置知识、我最可能缺的是哪一块，每项用一两句话说明，最后给我一个自查小问题（不给答案）。' },
  { label: '📝 给我一个完整例题', name: '例题示范',
    ask: '请围绕这段内容给一个完整的例题示范：题目（或操作场景）、逐步过程、每一步的理由；最后给一道类似的练习题（不给答案）。' },
  { label: '❓ 自由提问…', name: '自由提问', ask: null },
  { label: '🖊 记批注（不调 AI，0 延迟写入本章记录）', name: '记批注', localMode: 'note', promptTip: '写一句你的想法、疑问或触动：' },
  { label: '🃏 提炼成卡片（不调 AI，写入待审卡库）', name: '制卡片', localMode: 'card' },
  { label: '🧩 沉淀为概念页（不调 AI，块引用活体嵌入）', name: '概念页', localMode: 'concept' },
];

function findProjectDir(app, startDir) {
  let dir = !startDir || startDir === '/' ? '' : startDir;
  for (;;) {
    const mark = dir ? `${dir}/${PROJECT_MARK}` : PROJECT_MARK;
    if (app.vault.getAbstractFileByPath(mark)) return dir;
    if (!dir) return null;
    const i = dir.lastIndexOf('/');
    dir = i === -1 ? '' : dir.slice(0, i);
  }
}

// 选区是否在 ``` 代码块里（代码块里 Obsidian 不解析双链，链接会原样显示）
function inFence(editor) {
  const from = editor.getCursor('from');
  let fences = 0;
  for (let i = 0; i < from.line; i++) if (/^\s*```/.test(editor.getLine(i))) fences++;
  return fences % 2 === 1;
}
function fenceEndLine(editor, line) {
  for (let i = line + 1; i < editor.lineCount(); i++) if (/^\s*```\s*$/.test(editor.getLine(i))) return i;
  return editor.lineCount() - 1;
}
// 选区是否在行内代码（单个反引号）里：前面与选区合计有未闭合的反引号，且后面有闭合的
function inInlineCode(editor) {
  const from = editor.getCursor('from');
  const to = editor.getCursor('to');
  if (from.line !== to.line) return false;
  const line = editor.getLine(from.line);
  const before = line.slice(0, from.ch);
  const sel = line.slice(from.ch, to.ch);
  const after = line.slice(to.ch);
  const ticks = ((before + sel).match(/`/g) || []).length;
  if (ticks % 2 === 0) return false;
  return /`/.test(after);
}

// 选区末尾落在围栏行（``` / ~~~）或表格行上，或者选区自己把围栏打开了没关：
// 这时直接拼「空格 + [[链接]]」会把链接粘进围栏行——闭合围栏后面跟了文字就不再算围栏，
// 后面的行被吃进代码块（mermaid 报 Parse error）；表格行则是链接别名里的 | 被当成列分隔符。
function fenceLines(selection) {
  return selection.split('\n').filter((l) => /^\s*(```|~~~)/.test(l)).length;
}
function tailNeedsOwnLine(selection) {
  const lines = selection.replace(/\s+$/, '').split('\n');
  const last = lines[lines.length - 1];
  if (/^\s*(```|~~~)/.test(last)) return true;
  if (/^\s*\|/.test(last)) return true;
  return fenceLines(selection) % 2 === 1;
}
function linkLine(filePath) {
  return `> 划线提问：[[${filePath}|❓]]`;
}

function pickContext(content, selection, radius = 2500) {
  const i = content.indexOf(selection);
  if (i === -1) return content.slice(0, radius * 2);
  return content.slice(Math.max(0, i - radius), Math.min(content.length, i + selection.length + radius));
}

function safeName(text) {
  const s = text
    .replace(/[\\/:*?"<>|#^\[\]$`%\r\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 30)
    .replace(/[. ]+$/, '');
  return s || '提问';
}

function runClaude(prompt, cwd, S) {
  return S.AI.run(S, prompt, cwd, { edit: false, minutes: TIMEOUT_MINUTES, model: S.askModel, progressTitle: `${S.AI.label(S)} · 划线提问` });
}

function buildQaBaseName(unitNo, selection, stamp) {
  // 严禁在文件名中使用 [ ]：Obsidian 双链 [[...]] 遇到方括号会直接截断失效
  const prefix = unitNo ? `${String(unitNo).replace(/[\[\]]/g, '')}-` : '';
  return `${prefix}${safeName(selection)} ${stamp}`;
}

// 阅读视图纯文本回写：自动避开围栏代码块、行内代码反引号 `...` 与表格分隔符
function insertInlineMark(content, selection, filePath) {
  const c = String(content || '');
  const i = c.indexOf(selection);
  if (i === -1) return { replaced: false, content: c };
  const end = i + selection.length;
  const link = `[[${filePath}|❓]]`;

  // 1. 选区位于围栏代码块（```）内部：插到闭合围栏之后
  const beforeAll = c.slice(0, i);
  const fenceCount = (beforeAll.match(/^[ \t]*```/gm) || []).length;
  if (fenceCount % 2 === 1) {
    const closeM = c.slice(end).match(/^[ \t]*```[ \t]*$/m);
    if (closeM) {
      const pos = end + closeM.index + closeM[0].length;
      return { replaced: true, content: `${c.slice(0, pos)}\n\n${linkLine(filePath)}${c.slice(pos)}` };
    }
  }

  // 2. 选区位于单行反引号（行内代码）内部：跳到闭合反引号之外再插入，避免链接变成纯代码文字
  const lineStart = c.lastIndexOf('\n', i - 1) + 1;
  const lineEndIdx = c.indexOf('\n', end);
  const lineEnd = lineEndIdx === -1 ? c.length : lineEndIdx;
  const beforeOnLine = c.slice(lineStart, i);
  const afterOnLine = c.slice(end, lineEnd);
  const openTicks = (beforeOnLine.match(/`/g) || []).length;
  const selTicks = (selection.match(/`/g) || []).length;
  if ((openTicks + selTicks) % 2 === 1) {
    const closeTick = afterOnLine.indexOf('`');
    if (closeTick !== -1) {
      const pos = end + closeTick + 1;
      const lineText = c.slice(lineStart, lineEnd);
      const useLink = /^\s*\|/.test(lineText) ? `[[${filePath}]]` : link;
      return { replaced: true, content: `${c.slice(0, pos)} ${useLink}${c.slice(pos)}` };
    }
  }

  // 3. 表格行：避免链接别名里的 | 拆坏表格列
  if (/^\s*\|/.test(c.slice(lineStart, lineEnd))) {
    return { replaced: true, content: `${c.slice(0, end)} [[${filePath}]]${c.slice(end)}` };
  }

  // 4. 常规文本或需独占一行
  const glued = `${selection} ${link}`;
  const own = `${selection.replace(/\s+$/, '')}\n\n${linkLine(filePath)}`;
  return { replaced: true, content: c.slice(0, i) + (tailNeedsOwnLine(selection) ? own : glued) + c.slice(end) };
}

// 阅读视图里没有编辑器，直接写源文件：先尝试把选中文字替换成「原文 + ❓链接」，
// 找不到（渲染文本和源码不完全一致）就在文件末尾追加一条提问记录。
async function markInSource(app, sourceFile, selection, filePath) {
  if (!sourceFile) return false;
  const link = `[[${filePath}|❓]]`;
  let replaced = false;
  await app.vault.process(sourceFile, (c) => {
    const r = insertInlineMark(c, selection, filePath);
    if (!r.replaced) return c;
    replaced = true;
    return r.content;
  });
  if (replaced) return 'inline';
  await app.vault.process(sourceFile, (c) => c.trimEnd() + `\n\n> 划线提问：${selection.replace(/\n/g, ' ')} ${link}\n`);
  return 'appended';
}

async function ask_claude(tp) {
  const app = tp.app || window.app;
  const { Notice } = tp.obsidian;
  const sourceFile = app.workspace.getActiveFile();

  const view = app.workspace.getActiveViewOfType(tp.obsidian.MarkdownView);
  const reading = !!(view && view.getMode && view.getMode() === 'preview');
  let selection = tp.file.selection ? tp.file.selection() || '' : '';
  // 实时预览也属于 source 模式，tp.file.selection() 有时为空；依次退回 Obsidian Editor 和 DOM 选区
  if (!selection.trim() && view && view.editor && view.editor.getSelection) {
    selection = view.editor.getSelection() || '';
  }
  if (!selection.trim() && window.getSelection) {
    selection = String(window.getSelection().toString() || '');
  }
  if (!selection || !selection.trim()) {
    new Notice('请先选中要提问的文字（实时预览、阅读视图、源码模式都可以）');
    return '';
  }

  const idx = await tp.system.suggester(MODES.map((m) => m.label), MODES.map((_, i) => i), false, '选择提问方式（Esc 取消）');
  if (idx === null || idx === undefined) return selection;
  const mode = MODES[idx];

  if (mode.localMode) {
    const projectDir = findProjectDir(app, tp.file.folder(true));
    if (projectDir === null) { new Notice('请先在学习项目内使用该功能'); return selection; }
    const rel = (p) => (projectDir ? `${projectDir}/${p}` : p);
    const sourcePath = tp.file.path(true).replace(/\.md$/i, '');
    if (mode.localMode === 'note') {
      const thought = await tp.system.prompt(mode.promptTip || '写一句批注：', '', false, true);
      if (!thought || !thought.trim()) return selection;
      let target = tp.file.path(true).startsWith(rel('章节/')) ? app.vault.getAbstractFileByPath(tp.file.path(true)) : null;
      if (!target) {
        const baseRaw = sourcePath.replace(/-双语$/, '');
        const chs = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(rel('章节/')))
          .sort((a, b) => ((b.stat && b.stat.mtime) || 0) - ((a.stat && a.stat.mtime) || 0));
        target = chs.find((f) => {
          const s = String(((app.metadataCache.getFileCache(f) || {}).frontmatter || {}).source || '');
          return s.includes(baseRaw) || s.includes(sourcePath);
        }) || chs[0] || null;
      }
      if (!target) { new Notice('找不到对应的章节笔记，请先生成本章学习笔记'); return selection; }
      const entry = `\n> ${selection.split('\n').join('\n> ')}\n- 💡 ${thought.trim()}（[[${sourcePath}]] · ${tp.date.now('MM-DD HH:mm')}）\n`;
      await app.vault.process(target, (c) => {
        if (/^## 阅读过程记录/m.test(c)) {
          return c.replace(/(^## 阅读过程记录[^\n]*\n(?:%%[\s\S]*?%%\n)?)/m, `$1${entry}`);
        }
        if (/^## 我的总结/m.test(c)) {
          return c.replace(/^## 我的总结/m, `## 阅读过程记录\n${entry}\n## 我的总结`);
        }
        return c.trimEnd() + `\n\n## 阅读过程记录\n${entry}`;
      });
      new Notice(`🖊 已写入 [[${target.basename}]] 的「阅读过程记录」`, 5000);
      return selection;
    }
    if (mode.localMode === 'card') {
      const q = await tp.system.prompt('卡片正面（问题，尽量只问一个点）：', selection.slice(0, 80).replace(/\s+/g, ' '), false, true);
      if (!q || !q.trim()) return selection;
      const a = await tp.system.prompt('卡片背面（答案，一句话说完）：', '', false, true);
      if (!a || !a.trim()) return selection;
      const one = (s) => s.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
      const draftPath = rel('卡片/待审.md');
      if (!app.vault.getAbstractFileByPath(rel('卡片'))) await app.vault.createFolder(rel('卡片'));
      let df = app.vault.getAbstractFileByPath(draftPath);
      if (!df) df = await app.vault.create(draftPath, '# 待审卡片\n\n');
      await app.vault.process(df, (c) => `${c.trimEnd()}\n${one(q)}::${one(a)}\n`);
      new Notice('🃏 已加入「卡片/待审.md」，稍后可审卡入库', 5000);
      return selection;
    }
    if (mode.localMode === 'concept') {
      const cName = await tp.system.prompt('核心概念名称（将创建 概念/<名称>.md）：', '', false, false);
      if (!cName || !cName.trim()) return selection;
      const cleanName = safeName(cName.trim());
      const ownNote = await tp.system.prompt('用你自己的话写 1～2 句核心理解（可留空稍后补）：', '', false, true);
      const blockId = `def-${tp.date.now('YYYYMMDD-HHmmss')}`;
      const projectName = projectDir ? projectDir.split('/').pop() : '';
      const unitNo = (String(tp.file.title || '').match(/^(\d+)/) || [])[1] || '';
      const conceptFolder = rel('概念');
      if (!app.vault.getAbstractFileByPath(conceptFolder)) await app.vault.createFolder(conceptFolder);
      const cPath = `${conceptFolder}/${cleanName}.md`;
      const yamlSrc = `[[${sourcePath}|${tp.file.title}]]`.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const existing = app.vault.getAbstractFileByPath(cPath);
      const embedLine = `![[${sourcePath}#^${blockId}]]`;
      if (!existing) {
        const body = [
          '---', 'type: 概念',
          ...(projectName ? [`project: ${JSON.stringify(projectName)}`] : []),
          ...(unitNo ? [`unit: ${JSON.stringify(unitNo)}`] : []),
          `up: "${yamlSrc}"`,
          'related: []',
          `created: ${tp.date.now('YYYY-MM-DD')}`,
          '---',
          `# ${cName.trim()}`, '',
          '## 我的理解',
          (ownNote && ownNote.trim()) ? ownNote.trim() : '（用自己的话补 1～2 句核心直觉）', '',
          '## 原文活体嵌入',
          embedLine, '',
        ].join('\n');
        await app.vault.create(cPath, body);
      } else {
        await app.vault.process(existing, (c) => `${c.trimEnd()}\n\n### 补充出处（${tp.date.now('YYYY-MM-DD')}）\n${embedLine}\n${ownNote && ownNote.trim() ? `- ${ownNote.trim()}\n` : ''}`);
      }
      // 单一真源同步：若项目存在 概念词表.md 且尚未收录该概念，自动补录一行，防止成为孤儿概念页
      const dictPath = projectDir ? `${projectDir}/概念词表.md` : '概念词表.md';
      const dictFile = app.vault.getAbstractFileByPath(dictPath);
      if (dictFile) {
        await app.vault.process(dictFile, (c) => {
          if (new RegExp(`^\\|\\s*${cleanName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\|`, 'm').test(c)) return c;
          const def = (ownNote && ownNote.trim()) ? ownNote.trim().replace(/\|/g, '/') : '（待补充一句话定义）';
          return `${c.trimEnd()}\n| ${cleanName} | ${cleanName} | ${unitNo || ''} | ${def} |\n`;
        });
      }
      const curFile = app.vault.getAbstractFileByPath(tp.file.path(true));
      if (curFile) {
        await app.vault.process(curFile, (c) => {
          if (c.includes(`^${blockId}`)) return c;
          const idxSel = c.indexOf(selection);
          if (idxSel === -1) return c;
          const endSel = idxSel + selection.length;
          const nl = c.indexOf('\n', endSel);
          const pos = nl === -1 ? c.length : nl;
          return `${c.slice(0, pos)} ^${blockId}${c.slice(pos)}`;
        });
      }
      new Notice(`🧩 已沉淀概念页 [[${conceptFolder}/${cleanName}]]（已嵌入 ^${blockId}）`, 6000);
      return selection;
    }
  }

  let question = mode.ask;
  if (!question) {
    const input = await tp.system.prompt(mode.promptTip || '想问什么？', '', false, true);
    if (input === null || input === undefined || !input.trim()) return selection;
    question = mode.wrap ? mode.wrap(input.trim()) : input.trim();
  }

  let S;
  try { S = loadSettings(app); } catch (e) { new Notice('❌ 读取设置或 Scripts/lib_ai.js 失败：' + e.message, 10000); return selection; }
  const vaultBase = app.vault.adapter.getBasePath();
  let projectDir = findProjectDir(app, tp.file.folder(true));
  if (projectDir === null) {
    new Notice('这篇笔记不在学习项目里（向上找不到 CLAUDE.md），回答会存到库根目录的「问答」文件夹', 6000);
    projectDir = '';
  }
  const saveFolder = projectDir ? `${projectDir}/${QA_FOLDER}` : QA_FOLDER;
  const cwd = path.join(vaultBase, projectDir);

  if (!app.vault.getAbstractFileByPath(saveFolder)) await app.vault.createFolder(saveFolder);
  const projectName = projectDir ? projectDir.split('/').pop() : '';
  const unitNo = (String(tp.file.title || '').match(/^(\d+)/) || [])[1] || '';
  const base = `${saveFolder}/${buildQaBaseName(unitNo, selection, tp.date.now('YYYYMMDD-HHmmss'))}`;
  let filePath = base;
  for (let n = 2; app.vault.getAbstractFileByPath(`${filePath}.md`); n++) filePath = `${base}-${n}`;

  const sourcePath = tp.file.path(true).replace(/\.md$/i, '');
  const yamlLink = `[[${sourcePath}|${tp.file.title}]]`.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const quoted = selection.split('\n').map((l) => '> ' + l).join('\n');
  const file = await app.vault.create(`${filePath}.md`, [
    '---', 'type: 提问',
    ...(projectName ? [`project: ${JSON.stringify(projectName)}`] : []),
    ...(unitNo ? [`unit: ${JSON.stringify(unitNo)}`] : []),
    `mode: ${mode.name}`, `source: "${yamlLink}"`,
    `created: ${tp.date.now('YYYY-MM-DD HH:mm')}`, 'reviewed: false', '---',
    '## 原文', quoted, '', '## 问题', question, '', `## ${S.AI.label(S)} 的回答`, PLACEHOLDER, '',
  ].join('\n'));

  const prompt = [
    '【划线提问】',
    '我正在 Obsidian 里学习这个项目，对下面选中的内容有疑问。请用中文回答。',
    '规则：',
    '- 这是一次划线提问：只回答问题，不要修改任何文件，不要更新进度。',
    '- 如有需要，可以阅读本项目里的 CLAUDE.md、进度.md、路线图.md、资料/、章节/ 和 问答/ 来理解背景。',
    '- 回答里如果有要在练习环境里运行的命令，先看本项目的 准备.md「环境档案」（练习机器、终端 shell）：命令要能在那里直接运行，需要 bash 专有语法而终端不是 bash 时先说明「输入 bash 回车」。',
    '- 直接输出回答正文（Obsidian 兼容的 Markdown，公式用 $...$），不要寒暄或开场白；小标题最多用 ###。',
    '',
    `来源笔记：${sourcePath}`,
    '', '来源笔记上下文（节选）：', '"""', pickContext(tp.file.content || '', selection), '"""',
    '', '我选中的内容：', '"""', selection, '"""',
    '', `我的问题（${mode.name}）：${question}`,
  ].join('\n');

  const fill = (text) =>
    app.vault.process(file, (c) => (c.includes(PLACEHOLDER) ? c.replace(PLACEHOLDER, () => text) : `${c}\n\n${text}\n`));

  new Notice(`已提问，${S.AI.label(S)} 正在后台回答…`, 4000);
  runClaude(prompt, cwd, S)
    .then(async (answer) => {
      await fill(answer);
      const brief = String(answer).replace(/^#{1,6}\s*/gm, '').replace(/\s+/g, ' ').trim().slice(0, 120);
      let extra = '';
      if (reading && sourceFile) {
        try {
          const how = await markInSource(app, sourceFile, selection, filePath);
          if (view && view.file && sourceFile && view.file.path === sourceFile.path && view.previewMode && view.previewMode.rerender) {
            try { view.previewMode.rerender(true); } catch (_) {}
          }
          extra = how === 'inline' ? '\n（已在原文标注「❓」）' : '\n（原文里没找到这段文字，已在文件末尾追加提问记录）';
        } catch (e) { extra = '\n（原文标注失败：' + e.message + '）'; }
      }
      new Notice(`✅ 已回答：${brief}${brief.length >= 120 ? '…' : ''}\n全文在「${filePath.replace(/\.md$/, '')}」${extra}`, 12000);
    })
    .catch(async (e) => {
      const msg = [`> [!error] 调用 ${S.AI.label(S)} 失败`, '> ' + String(e.message).replace(/\n/g, '\n> '), '>',
        '> 排查方法见「学习工作流使用说明」。排查后删掉这篇笔记，在原文里重新选中这段文字再问一次。'].join('\n');
      try { await fill(msg); } catch (_) {}
      new Notice(`❌ 调用 ${S.AI.label(S)} 失败：` + e.message, 10000);
    });

  if (reading) return selection;   // 阅读模式：回答完成后由 markInSource 写回原文
  const lead = selection.match(/^\s*/)[0];
  const trail = selection.match(/\s*$/)[0];
  const core = selection.trim();
  const mdView = app.workspace.getActiveViewOfType(tp.obsidian.MarkdownView);
  const editor = mdView && mdView.editor;
  if (editor && inFence(editor)) {
    // 代码块里不能放双链：保持原命令不变，把提问链接放到代码块下面
    const end = fenceEndLine(editor, editor.getCursor('from').line);
    editor.replaceRange(`\n\n> 划线提问：[[${filePath}|❓]]`, { line: end, ch: editor.getLine(end).length });
    return selection;
  }
  const from = editor && editor.getCursor('from');
  if (editor && inInlineCode(editor)) {
    // 行内代码里不能放双链：保持原文，把链接加到这一行末尾
    const line = editor.getCursor('to').line;
    const text = editor.getLine(line);
    const link = /^\s*\|/.test(text) ? `[[${filePath}]]` : `[[${filePath}|❓]]`;
    const ch = /^\s*\|/.test(text) && /\|\s*$/.test(text) ? text.lastIndexOf('|') : text.length;
    editor.replaceRange(` ${link}`, { line, ch });
    return selection;
  }
  if (editor && from && /^\s*\|/.test(editor.getLine(from.line))) {
    // 表格单元格里不要用 | 别名，否则会被当成列分隔符；保留原文并转义 |
    return `${lead}${core.replace(/\|/g, '\\|')} [[${filePath}]]${trail}`;
  }
  if (tailNeedsOwnLine(selection)) {
    if (fenceLines(selection) % 2 === 1 && editor && from && !inFence(editor)) {
      // 围栏在选区里没闭合：链接放进选区仍是代码内容，只能插到围栏结束之后
      const end = fenceEndLine(editor, from.line);
      editor.replaceRange(`\n\n${linkLine(filePath)}`, { line: end, ch: editor.getLine(end).length });
      return selection;
    }
    return `${selection.replace(/\s+$/, '')}\n\n${linkLine(filePath)}`;
  }
  return `${selection} [[${filePath}|❓]]`;
}

Object.assign(ask_claude, { safeName, buildQaBaseName, insertInlineMark, tailNeedsOwnLine });
module.exports = ask_claude;
