param(
    [string]$Tavern = 'C:\SillyTavern',
    [switch]$Commit,
    [string]$Message = ''
)

# 把酒馆里改好的插件代码与生图规范同步进本仓库，供 git 提交
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Test-Path (Join-Path $Tavern 'server.js'))) {
    throw "酒馆目录不对：$Tavern 下没有 server.js"
}

$relPaths = @(
    'public\scripts\extensions\third-party\emoji-test\index.js',
    'public\scripts\extensions\third-party\emoji-test\style.css',
    'public\scripts\extensions\third-party\emoji-test\manifest.json',
    'src\endpoints\emoji-test.js',
    'data\default-user\image-queue\00-流程总览.md',
    'data\default-user\image-queue\AI-交接说明.md',
    'data\default-user\image-queue\PROMPT-插图.md',
    'data\default-user\image-queue\PROMPT-剧照.md',
    'data\default-user\image-queue\PROMPT-定妆照.md',
    'data\default-user\image-queue\PROMPT-定妆照返修.md',
    'data\default-user\image-queue\PROMPT-新聊天定妆.md',
    'data\default-user\image-queue\人物外貌模板.md',
    'data\default-user\image-queue\CHAIN-QUERY.md',
    'data\default-user\image-queue\crop-portrait.template.ps1',
    'data\default-user\image-queue\similar-jobs.ps1',
    'data\default-user\image-queue\sanitize-jobs.mjs'
)

$copied = 0
foreach ($rel in $relPaths) {
    $src = Join-Path $Tavern $rel
    if (-not (Test-Path $src)) { "跳过（酒馆里没有）  $rel"; continue }
    $dst = Join-Path $here $rel
    $parent = Split-Path $dst -Parent
    if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
    Copy-Item -LiteralPath $src -Destination $dst -Force
    $copied++
}

"已同步 $copied 个文件"

Push-Location $here
git -c core.quotepath=false status --short
$changes = git status --porcelain
if (-not $changes) {
    "没有变化，不需要提交"
    Pop-Location
    exit 0
}

if ($Commit) {
    if (-not $Message) { $Message = "同步酒馆插件改动 $(Get-Date -Format 'yyyy-MM-dd HH:mm')" }
    git add -A
    git commit -m $Message | Out-Null
    "已提交。推送到 GitHub：git push"
}
Pop-Location
