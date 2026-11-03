<#
  从 GitHub 拉取最新版本并安装到 Obsidian 库
  用法：双击「更新.cmd」，或 powershell -ExecutionPolicy Bypass -File .\update.ps1
#>
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
Write-Host '正在从 GitHub 拉取最新版本…' -ForegroundColor Cyan
$Branch = (git rev-parse --abbrev-ref HEAD).Trim()
if ($Branch -ne 'main') {
  Write-Host "当前在试用分支 $Branch，先切回正式版 main…" -ForegroundColor Yellow
  git checkout main
  if ($LASTEXITCODE -ne 0) { throw '切换到 main 失败。运行 git status 查看是否改过套件文件。' }
}
git pull --ff-only
if ($LASTEXITCODE -ne 0) {
  throw '拉取失败。常见原因：这台电脑上改过套件文件。运行 git status 查看，确认不要的改动后运行 git checkout -- . 再试。'
}
& (Join-Path $PSScriptRoot 'install.ps1')
