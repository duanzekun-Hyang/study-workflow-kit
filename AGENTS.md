# 学习工作流套件（study-workflow-kit）

Obsidian 里用 AI 学习的那套「软件」。和笔记库**是两个仓库**：这里只放套件代码，笔记在 `E:\Obsidian_files\study-with-ai`。

## 红线

- **不要把这个文件夹放进 Obsidian 库里**，也不要让库里的相对路径引用它。
- **不要在笔记库里直接改 Scripts 当补丁**。要改就改这里的 `vault/`，再跑 `更新.cmd`/`install.ps1` 装过去；否则下次更新会被覆盖。
- 两个仓库的提交分开：升级套件不碰笔记，换 AI 后端也不改笔记。
- 不提交 API Key、Cookie、令牌。Key 只放 Windows 环境变量（`AI 后端＝deepseek` 时读 `DEEPSEEK_API_KEY`）。

## 结构

| 位置 | 内容 |
|---|---|
| `vault/` | 装进 Obsidian 库根的文件：`Scripts/`（Templater 用户脚本）、`Templates/`、`学习工作流指令/`、使用说明 |
| `vault/Scripts/lib_ai.js` | **AI 后端适配层**：读库根 `学习设置.md` 的 frontmatter，决定用哪个后端、怎么拼命令行 |
| `vault/Scripts/lib_core.js` | **纯函数核心层**：模式判断、进度结算、到期复习、蓝图解析、`decideNext` 决策逻辑（无 Obsidian 依赖，由 `tests/core.test.js` 覆盖） |
| `vault/Scripts/lib_lint.js` | **0-Token 质检门禁**：校验讲义、书章、双语对照与题库结构不变量（由 `tests/lint.test.js` 覆盖） |
| `vault/Scripts/lib_canvas.js` | **0-Token 确定性 Canvas 引擎**：自动排版知识地图与费曼拓扑白板（由 `tests/canvas.test.js` 覆盖） |
| `vault/Scripts/lib_index.js` | **0-Token 学习索引引擎**：按 `概念词表.md` 确定性生成 `概念/*.md`、`题目/*.md`、`错题本.md` 与章节/问答 `concepts`（由 `tests/index.test.js` 覆盖） |
| `tools/` | **CLI 维护工具目录**（`backfill_props.js`、`reindex_vault.js` 等）；绝不放进 `vault/Scripts/` |
| `docs/项目框架与演进指南.md` | **长期演进纲领**：五层架构、四条红线、新功能准入门禁、日常 SOP 与交付 Proof Bar |
| `vault/Scripts/lib_study.js` | 学习助手主体：菜单动作、提示词模板（`ACTIONS`）、卡片/校准 UI、离线双轨参考确定性喂料、表格 `\|` 兜底 |
| `vault/样式/study-mode.css` | Obsidian 模式氛围样式片段（读书暖纸衬线 vs 技能冷青终端），由 `install.ps1` 同步至 `.obsidian/snippets/` |
| `vault/Scripts/fetch_refs.py` | 本地 0-Token 三引擎参考资料抓取与 4 项质量体检脚本（Git sparse / BS4+Pandoc / Trafilatura / PDF 软链接） |
| `vault/Scripts/ask_claude.js` | 划线提问：选中文字 → 选提问方式 → 后台回答 → 写进 `问答/` |
| `claude/skills/study-book/` | Claude Code 的 `/study-book` 技能（装到 `%USERPROFILE%\.claude\skills\`） |
| `examples/_试运行/` | 试运行项目，只有双击 `安装并添加试运行项目.cmd` 才装 |
| `install.ps1` / `安装.cmd` | 装进库（第一次问库的位置） |
| `update.ps1` / `更新.cmd` | 先 `git pull`，再自动安装 |
| `VERSION` / `CHANGELOG.md` | 版本号与更新记录 |

## 五个 AI 后端

**一级主力后端**：`agy`（Gemini）。新特性与回归测试优先在 `agy` 上完整实测；`claude`、`codex`、`deepseek`、`dsh` 保持 `lib_ai.js` 接口兼容，不在这 5 个后端上平均用力，也不新增第 6 个后端。

`lib_ai.js` 的 `BACKENDS`：`claude`（Claude Code）、`codex`（Codex CLI）、`deepseek`（Claude Code 程序 + DeepSeek 的 Anthropic 兼容接口）、`dsh`（DeepSeek Harness 的 `dsh headless` 单次任务模式）、`agy`（Antigravity CLI，支持 Gemini 4 Neon 等模型）。

共同点：都是 **spawn 一个 CLI，提示词从标准输入进去，标准输出拿回来**。所以换后端不改笔记格式，可以随时来回切。

- 后台调用一律一次性、不交互：Claude Code 用 `-p`，DSH 用 `headless ... -`（`-` 表示任务读 stdin），Codex 用 `exec -`，AGY 用 `--input-format stream-json --output-format stream-json --disable-slash-commands`（通过 stdin 传单条 NDJSON `user` 消息，从 stdout 解析 `result` 事件）。
- dsh 后端必须带 `--approval-policy never`，否则无人值守时会停在确认上；权限用 `--permission-mode workspace-write`（要改笔记）/ `read-only`（只读任务）。它读 `DEEPSEEK_API_KEY` 环境变量，不读桌面端的账号登录。
- 后台调用固定用默认输出风格：用户在终端里设的「讲解型」会往输出里加 `★ Insight` 块，写进笔记会打乱格式（`cleanOutput` 会再兜底剥一次）。
- 额度用完 / 限流要从 stderr+stdout 认出来，给明确提示，不能当成普通回答写进笔记（`quotaError`）。

## 版本纪律

改完必须同步三处：`VERSION`、`CHANGELOG.md`（中文，写清版本号 + 为什么改）、需要时 `README.md` 的规则说明。
CHANGELOG 的写法是「问题 → 影响 → 怎么改的」，不是罗列 commit。

## 当前主线：表格里的 `|`

Markdown 表格先按 `|` 切列、再解析行内代码，所以表格里写 `` `a|b` ``、`[[路径|别名]]` 会把单元格拆坏。

| 版本 | 做法 |
|---|---|
| 3.6.4 | 规定表格单元格里的 `\|` 写成 `\|`；脚本兜底改「肯定不是列分隔符」的 `\|` |
| 3.6.5 | 反引号代码里的 `\|` 在 Obsidian 会连反斜杠一起显示 → 改成 `<code>…</code>`，`\|` 写 `&#124;` |

兜底范围（`fixTablePipes`）：只动表格行里反引号代码中的、`[[双链]]` 里的 `|`；代码块、表格外文字、已经写成 `\|` 的都不动。
AI 的输出（测验题、批改反馈、今日计划、划线提问的回答）写进文件前都要过这一层。

## 改之前先确认

- 目标机器：Windows 10，PowerShell 5.1 也在用——`.ps1` 无 BOM 时 5.1 按 GBK 读，UTF-8 中文会吞掉收尾引号。写脚本要么存 UTF-8 with BOM，要么全 ASCII。
- npm 装的 CLI 在 Windows 上是 `.cmd`，spawn 必须过 `cmd`（`needShell()`）。
- 练习环境可能是远程 Linux 服务器，不是 WSL：提示词里给命令时不能出现 `/mnt/e/...` 这种本机路径。
