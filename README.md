# 学习工作流套件（study-workflow-kit）

在 Obsidian 里用 AI 学习：读前问题 → 划线提问 → 自己写总结 → 一题一题测验 → 错题变卡片 → 间隔复习。
技能模式下按**项目驱动**学：先定一个项目（`项目/任务书.md`），路线图按里程碑组织，每课产出项目里的一块。
AI 后端可选 **Claude Code / Codex（ChatGPT 账号）/ DeepSeek / DeepSeek Harness / Antigravity CLI（Gemini 4 Neon）**，在库里的 `学习设置.md` 一行切换。

> 这个仓库只放**套件代码**。你的笔记库（学习记录）用 Obsidian Git 备份到另一个私有仓库，两者分开：
> 升级套件不会碰笔记，换 AI 也不用改笔记。

## 目录

| 位置 | 内容 |
|---|---|
| `vault/` | 装进 Obsidian 库根目录的文件：`Scripts/`（Templater 脚本、`lib_ai.js` AI 后端适配层、`fetch_refs.py` 本地 0-Token 三引擎参考抓取与质量体检脚本）、`Templates/`、`学习工作流指令/`、`插件/study-panel/`、`教学规范.md`、使用说明 |
| `requirements-refs.txt` | 本地 0-Token 离线参考抓取脚本所需 Python 依赖（`beautifulsoup4` / `lxml` / `trafilatura`） |
| `claude/skills/study-book/` | Claude Code 的 `/study-book` 技能（装到 `%USERPROFILE%\.claude\skills\`） |
| `examples/_试运行/` | 试运行项目（双击 `安装并添加试运行项目.cmd` 才会装） |
| `安装.cmd` / `install.ps1` | 把套件装进 Obsidian 库（第一次会问库的位置） |
| `更新.cmd` / `update.ps1` | `git pull` 拉取最新版本后自动安装 |
| `VERSION`、`CHANGELOG.md` | 版本号和更新记录 |

## 第一次：放到 GitHub（约 5 分钟）

1. 把这个文件夹放到固定位置，例如 `D:\study-workflow-kit`（**不要**放进 Obsidian 库里）。
2. 在 GitHub 新建一个 **Private** 仓库 `study-workflow-kit`，不要勾选 README。
3. 在文件夹空白处右键「在终端中打开」，运行（换成你的用户名）：
   ```powershell
   git init
   git add .
   git commit -m "v3.2.0"
   git branch -M main
   git remote add origin https://github.com/你的用户名/study-workflow-kit.git
   git push -u origin main
   ```
4. 双击 `安装.cmd`，输入 Obsidian 库的路径（例如 `D:\study with AI`）。装完重启 Obsidian。

## 以后升级

| 情况 | 做法 |
|---|---|
| 拿到新版本 zip | 解压，把里面的文件**覆盖**到 `D:\study-workflow-kit` → 双击 `安装.cmd` → 运行 `git add . ; git commit -m "v新版本号" ; git push` 备份 |
| 另一台电脑 / 想同步 GitHub 上的最新版 | 第一次：`git clone https://github.com/你的用户名/study-workflow-kit.git D:\study-workflow-kit`；之后双击 `更新.cmd` |
| 升级后想退回旧版 | `git log --oneline` 找到旧版本的提交号 → `git checkout 提交号` → 双击 `安装.cmd`；回到最新版：`git checkout main` |

安装脚本**不会**覆盖：`学习设置.md`、学习项目、笔记、卡片、库里已有的 `.gitignore`。

## 换新电脑 / 从 GitHub 一键复现完整体验

在新 Windows 电脑上按以下 4 步即可恢复全部功能（含 `study-panel` 吸顶定位条、离线双轨参考抓取与多 AI 后端切换）：

1. **拉取两个仓库**（套件仓库不要放进笔记库）：
   ```powershell
   git clone https://github.com/duanzekun-Hyang/study-workflow-kit.git D:\study-workflow-kit
   git clone https://github.com/duanzekun-Hyang/study-with-Obsidain-and-Ai.git E:\Obsidian_files\study-with-ai
   ```
2. **安装本机基础工具**（离线参考抓取与书籍导入共用，只需装一次）：
   ```powershell
   winget install Git.Git Python.Python.3.12 JohnMacFarlane.Pandoc
   ```
3. **运行安装脚本并自动装好 Python 依赖**：
   ```powershell
   powershell -ExecutionPolicy Bypass -File D:\study-workflow-kit\install.ps1 -Vault "E:\Obsidian_files\study-with-ai" -InstallDeps
   ```
4. **在 Obsidian 中完成最后 2 处启用**：
   - 打开笔记库 →「设置 → 第三方插件」确认已启用 **Templater**、**Obsidian Git** 和 **学习面板（study-panel）**；
   - 按你使用的 AI 后端完成登录或配置环境变量（见下方「换 AI」），在 `学习设置.md` 可同时配置日常 `AI后端` 与探路用 `寻源后端` / `寻源模型`。

## 换 AI

打开库根目录的 `学习设置.md`，把 `AI后端` 改成：

- `claude`：Claude Code（默认）
- `codex`：先 `npm install -g @openai/codex`，再运行 `codex` 用 ChatGPT 账号登录
- `deepseek`：`setx DEEPSEEK_API_KEY "sk-你的Key"`，然后完全退出并重开 Obsidian（借用 Claude Code 程序，模型换成 DeepSeek）
- `dsh`：DeepSeek Harness 命令行（`dsh headless`），不经过 Claude Code。同样先 `setx DEEPSEEK_API_KEY "sk-你的Key"`，然后完全退出并重开 Obsidian；`dsh路径` 留空时自动在 PATH 和常见安装位置找
- `agy`：Antigravity CLI（`agy.exe`），默认用 `gemini-4-neon-medium`（快速模型 `gemini-4-neon-low`，可在 `学习设置.md` 改 `agy模型` / `agy快速模型`，运行 `agy models` 查看可用模型）；复用本机 Antigravity 登录状态，无需 API Key 环境变量

详细说明、注意事项、常见问题见 `vault/学习工作流使用说明.md`（装好后在库根目录）。

## 推荐轻量增强插件与避坑清单（按需在 Obsidian 插件市场安装）

套件默认零重型插件依赖（依赖原生 Bases / Canvas / Graph / WebViewer + Templater + Obsidian Git + study-panel）。若想进一步提升手感，推荐以下 **3+1 款零冲突插件**：
- **Hover Editor**（强烈推荐）：将 `^block-id` 概念页与双链悬停预览升级为可拖拽、可固定的浮动编辑窗。
- **Omnisearch**（强烈推荐）：大幅强化中文模糊搜索，跨多课/问答/原书秒级定位。
- **PDF++**（读 PDF 教材/真题/论文时按需装）：顺滑高亮并生成带精确页码回链的块嵌入，直接贴进 `## 阅读过程记录`。
- **ExcaliBrain**（进阶可选）：自动读取概念页预埋的 `up` / `related` 字段，渲染带上下级语义的知识脉络。

**避坑（不建议与本套件混装）**：`Dataview`（已被原生 Bases 替代）、`Linter`（会批量改写 YAML/表格/`<!--SR:...-->`，与 `lib_lint.js` 冲突）、库内 AI 聊天插件（与 CLI 多后端重叠且割裂 `CLAUDE.md`）。
