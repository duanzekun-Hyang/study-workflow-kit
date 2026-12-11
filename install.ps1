<#
  学习工作流套件 安装 / 升级脚本
  用法：双击「安装.cmd」，或在 PowerShell 里运行
        powershell -ExecutionPolicy Bypass -File .\install.ps1 [-Vault "D:\study with AI"] [-Trial]
  - 第一次运行会问 Obsidian 库的位置，记在 install.config.json（只存在本机，不上传 GitHub）
  - 覆盖：Scripts、Templates、学习工作流指令、学习工作流使用说明.md、教学规范.md、Claude 的 study-book 技能
  - 不会动：学习设置.md、你的学习项目、笔记、卡片；库里已有的 .gitignore
  - 加 -Trial 才会复制试运行项目（学习\_试运行）
#>
param([string]$Vault, [switch]$Trial)
$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
$Version = (Get-Content (Join-Path $Root 'VERSION') -Raw).Trim()
$ConfigFile = Join-Path $Root 'install.config.json'

if (-not $Vault -and (Test-Path $ConfigFile)) {
  $Vault = (Get-Content $ConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json).vault
}
if (-not $Vault) {
  $Vault = Read-Host '请输入 Obsidian 库的完整路径（在资源管理器地址栏复制，例如 D:\study with AI）'
}
$Vault = $Vault.Trim().Trim('"').TrimEnd('\')
if (-not (Test-Path -LiteralPath (Join-Path $Vault '.obsidian'))) {
  throw "「$Vault」不是 Obsidian 库（里面没有 .obsidian 文件夹）。请检查路径后重新运行。"
}
@{ vault = $Vault } | ConvertTo-Json | Set-Content -LiteralPath $ConfigFile -Encoding UTF8

Write-Host "学习工作流套件 v$Version → $Vault" -ForegroundColor Cyan

function Copy-Folder([string]$From, [string]$To) {
  # robocopy /E：复制全部子文件夹并合并到已有文件夹；退出码 0～7 都表示成功
  robocopy $From $To /E /R:1 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "复制失败：$From → $To（robocopy 退出码 $LASTEXITCODE）" }
}

$Src = Join-Path $Root 'vault'
# v3.4 起学习助手由 study.js 每次重新加载 lib_study.js：已经有 lib_study.js 的库，升级后不用重启 Obsidian
$HotReload = Test-Path -LiteralPath (Join-Path $Vault 'Scripts\lib_study.js')
foreach ($d in 'Scripts', 'Templates', '学习工作流指令') {
  Copy-Folder (Join-Path $Src $d) (Join-Path $Vault $d)
  Write-Host "  ✓ $d"
}
Copy-Item -LiteralPath (Join-Path $Src '学习工作流使用说明.md') -Destination $Vault -Force
Write-Host '  ✓ 学习工作流使用说明.md'
Copy-Item -LiteralPath (Join-Path $Src '教学规范.md') -Destination $Vault -Force
Write-Host '  ✓ 教学规范.md'

$Ignore = Join-Path $Vault '.gitignore'
if (Test-Path -LiteralPath $Ignore) { Write-Host '  - .gitignore 已存在，保留你的版本' }
else { Copy-Item -LiteralPath (Join-Path $Src '.gitignore') -Destination $Ignore; Write-Host '  ✓ .gitignore' }

# 若库里已安装 study-panel 插件，同步更新插件代码（不动 data.json 里的阅读进度记录）
$PluginDst = Join-Path $Vault '.obsidian\plugins\study-panel'
if (Test-Path -LiteralPath $PluginDst) {
  Copy-Folder (Join-Path $Src '插件\study-panel') $PluginDst
  Write-Host '  ✓ 插件 study-panel（重载 Obsidian 或开关一次插件生效）'
}

# Claude Code 的 /study-book 技能（Claude 和 DeepSeek 后端在终端里可用；Codex 用「学习工作流指令/导入书籍.md」）
$Skill = Join-Path $env:USERPROFILE '.claude\skills\study-book'
Copy-Folder (Join-Path $Root 'claude\skills\study-book') $Skill
Write-Host "  ✓ study-book 技能 → $Skill"

if ($Trial) {
  $TrialDst = Join-Path $Vault '学习\_试运行'
  if (Test-Path -LiteralPath $TrialDst) { Write-Host '  - 学习\_试运行 已存在，没有覆盖（想重来就先删掉它）' }
  else { Copy-Folder (Join-Path $Root 'examples\_试运行') $TrialDst; Write-Host '  ✓ 试运行项目 学习\_试运行' }
}

Write-Host ''
Write-Host "完成！已安装 v$Version。" -ForegroundColor Green
if ($HotReload) {
  Write-Host '已经生效，不用重启 Obsidian。下次按 Ctrl+Shift+S 时，旧项目会自动升级。'
} else {
  Write-Host '下一步：重启 Obsidian 一次（以后升级就不用重启了）。'
  Write-Host '之后按 Ctrl+Shift+S，旧项目会自动升级，然后选「▶ 继续学习」即可。'
}
