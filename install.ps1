<#
  学习工作流套件 安装 / 升级脚本
  用法：双击「安装.cmd」，或在 PowerShell 里运行
        powershell -ExecutionPolicy Bypass -File .\install.ps1 [-Vault "D:\study with AI"] [-Trial]
  - 第一次运行会问 Obsidian 库的位置，记在 install.config.json（只存在本机，不上传 GitHub）
  - 覆盖：Scripts、Templates、学习工作流指令、学习工作流使用说明.md、教学规范.md、Claude 的 study-book 技能
  - 不会动：学习设置.md、你的学习项目、笔记、卡片；库里已有的 .gitignore
  - 加 -Trial 才会复制试运行项目（学习\_试运行）
#>
param([string]$Vault, [switch]$Trial, [switch]$InstallDeps)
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

# 安装/同步 study-panel 插件（首次安装自动建目录，升级时保留 data.json 里的阅读进度记录）
$PluginSrc = Join-Path $Src '插件\study-panel'
$PluginDst = Join-Path $Vault '.obsidian\plugins\study-panel'
if (Test-Path -LiteralPath $PluginSrc) {
  $PluginExisted = Test-Path -LiteralPath $PluginDst
  Copy-Folder $PluginSrc $PluginDst
  if ($PluginExisted) {
    Write-Host '  ✓ 插件 study-panel（已更新，重载 Obsidian 或开关一次插件生效）'
  } else {
    Write-Host '  ✓ 插件 study-panel（新安装：请在 Obsidian「设置 → 第三方插件」启用它）'
  }
}

# 同步学习模式氛围 CSS 代码片段（study-mode.css）并在 appearance.json 中启用
$SnippetSrc = Join-Path $Src '样式\study-mode.css'
$SnippetDir = Join-Path $Vault '.obsidian\snippets'
if (Test-Path -LiteralPath $SnippetSrc) {
  New-Item -ItemType Directory -Force -Path $SnippetDir | Out-Null
  Copy-Item -LiteralPath $SnippetSrc -Destination (Join-Path $SnippetDir 'study-mode.css') -Force
  $AppJsonPath = Join-Path $Vault '.obsidian\appearance.json'
  if (Test-Path -LiteralPath $AppJsonPath) {
    try {
      $appObj = Get-Content -LiteralPath $AppJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($null -eq $appObj.enabledCssSnippets) { $appObj | Add-Member -NotePropertyName enabledCssSnippets -NotePropertyValue @('study-mode') -Force }
      elseif ($appObj.enabledCssSnippets -notcontains 'study-mode') { $appObj.enabledCssSnippets = @($appObj.enabledCssSnippets) + 'study-mode' }
      [IO.File]::WriteAllText($AppJsonPath, ($appObj | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding $false))
    } catch {}
  }
  Write-Host '  ✓ 样式片段 study-mode.css（可在「设置 → 外观 → CSS 代码片段」一键开关）'
}

# 同步原生 Bases 数据库视图（学习视图/*.base）
$ViewsSrc = Join-Path $Src '视图'
$ViewsDst = Join-Path $Vault '学习视图'
if (Test-Path -LiteralPath $ViewsSrc) {
  Copy-Folder $ViewsSrc $ViewsDst
  Write-Host '  ✓ 学习视图（原生 Bases 数据库视图：学习总枢 / 问答索引 / 测验与错题 / 项目状态 / 概念词典）'
}

# 启用 Obsidian 原生核心插件（bases / graph / canvas / webviewer），不改动用户其他插件开关
$CorePluginsPath = Join-Path $Vault '.obsidian\core-plugins.json'
if (Test-Path -LiteralPath $CorePluginsPath) {
  try {
    $cpObj = Get-Content -LiteralPath $CorePluginsPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $cpChanged = $false
    foreach ($k in @('bases', 'graph', 'canvas', 'webviewer')) {
      if ($null -eq $cpObj.$k -or $cpObj.$k -ne $true) {
        $cpObj | Add-Member -NotePropertyName $k -NotePropertyValue $true -Force
        $cpChanged = $true
      }
    }
    if ($cpChanged) {
      [IO.File]::WriteAllText($CorePluginsPath, ($cpObj | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding $false))
      Write-Host '  ✓ 已开启 Obsidian 原生核心插件：bases / graph / canvas / webviewer（重载生效）'
    }
  } catch {}
}

# 增量配置 .obsidian/graph.json 语义配色雷达与方向箭头（保留用户已有配色组）
$GraphPath = Join-Path $Vault '.obsidian\graph.json'
if (Test-Path -LiteralPath $GraphPath) {
  try {
    $gObj = Get-Content -LiteralPath $GraphPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $gChanged = $false
    if ($null -eq $gObj.showArrow -or $gObj.showArrow -ne $true) {
      $gObj | Add-Member -NotePropertyName showArrow -NotePropertyValue $true -Force
      $gChanged = $true
    }
    $existingGroups = @()
    if ($null -ne $gObj.colorGroups) { $existingGroups = @($gObj.colorGroups) }
    $existingQueries = @($existingGroups | ForEach-Object { $_.query })
    $presetGroups = @(
      @{ query = 'path:概念'; color = @{ a = 1; rgb = 11032055 } },
      @{ query = '[status:已掌握]'; color = @{ a = 1; rgb = 2278750 } },
      @{ query = 'path:测验'; color = @{ a = 1; rgb = 15680580 } },
      @{ query = 'path:资料'; color = @{ a = 1; rgb = 3900150 } },
      @{ query = 'path:问答'; color = @{ a = 1; rgb = 16096779 } }
    )
    foreach ($pg in $presetGroups) {
      if ($existingQueries -notcontains $pg.query) {
        $existingGroups += $pg
        $gChanged = $true
      }
    }
    if ($gChanged) {
      $gObj | Add-Member -NotePropertyName colorGroups -NotePropertyValue $existingGroups -Force
      [IO.File]::WriteAllText($GraphPath, ($gObj | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding $false))
      Write-Host '  ✓ 已配置 Graph 语义配色雷达（概念紫 / 已掌握绿 / 测验红 / 资料蓝 / 问答橙 + 方向箭头）'
    }
  } catch {}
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

# 检查离线双轨参考抓取脚本（fetch_refs.py）的本机依赖（不阻塞安装）
$ReqFile = Join-Path $Root 'requirements-refs.txt'
$Py312 = Join-Path $env:LOCALAPPDATA 'Programs\Python\Python312\python.exe'
$PyCmd = $null
$PyArgs = @()
if (Test-Path -LiteralPath $Py312) { $PyCmd = $Py312 }
elseif (Get-Command py -ErrorAction SilentlyContinue) { $PyCmd = 'py'; $PyArgs = @('-3.12') }
elseif (Get-Command python -ErrorAction SilentlyContinue) { $PyCmd = 'python' }

if ($PyCmd) {
  $PrevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  & $PyCmd @($PyArgs + @('-W', 'ignore', '-c', 'import bs4, lxml, trafilatura')) 2>$null | Out-Null
  $PyCheckCode = $LASTEXITCODE
  $ErrorActionPreference = $PrevEap
  if ($PyCheckCode -eq 0) {
    Write-Host '  ✓ 离线参考抓取 Python 依赖已就绪（bs4 / lxml / trafilatura）'
  } elseif ($InstallDeps -and (Test-Path -LiteralPath $ReqFile)) {
    Write-Host '  … 正在自动安装离线参考抓取 Python 依赖（requirements-refs.txt）' -ForegroundColor Yellow
    $PrevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $PyCmd @($PyArgs + @('-m', 'pip', 'install', '-r', $ReqFile, '--quiet'))
    $PipCode = $LASTEXITCODE
    $ErrorActionPreference = $PrevEap
    if ($PipCode -eq 0) { Write-Host '  ✓ 离线参考抓取 Python 依赖安装完成' }
    else { Write-Host "  ! 自动安装未成功，请手动运行：py -3.12 -m pip install -r `"$ReqFile`"" -ForegroundColor Yellow }
  } else {
    Write-Host "  ! 新电脑如需使用「模块探路寻源与 0-Token 本地抓取」，请运行：py -3.12 -m pip install -r `"$ReqFile`"（或下次安装加 -InstallDeps）" -ForegroundColor Yellow
  }
} else {
  Write-Host '  ! 未检测到 Python 3.12：如需使用离线参考抓取，请运行 winget install Python.Python.3.12' -ForegroundColor Yellow
}
$HasPandoc = (Get-Command pandoc -ErrorAction SilentlyContinue) -or (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'Pandoc\pandoc.exe'))
if ($HasPandoc) { Write-Host '  ✓ Pandoc 已就绪（技术网页代码块/表格高保真转换）' }
else { Write-Host '  ! 未检测到 Pandoc（可选但推荐）：winget install JohnMacFarlane.Pandoc' -ForegroundColor Yellow }

Write-Host ''
Write-Host "完成！已安装 v$Version。" -ForegroundColor Green
if ($HotReload) {
  Write-Host '已经生效，不用重启 Obsidian。下次按 Ctrl+Shift+S 时，旧项目会自动升级。'
} else {
  Write-Host '下一步：重启 Obsidian 一次（以后升级就不用重启了）。'
  Write-Host '之后按 Ctrl+Shift+S，旧项目会自动升级，然后选「▶ 继续学习」即可。'
}
