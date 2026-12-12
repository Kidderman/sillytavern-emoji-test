param(
    [string]$Root = 'C:\SillyTavern',
    [switch]$Restart,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Test-Path (Join-Path $Root 'server.js'))) {
    throw "根目录不对：$Root 下找不到 server.js。请用 -Root 指定酒馆目录，例如 -Root D:\SillyTavern"
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backup = Join-Path $Root "backups\plugin-update-$stamp"

$skip = @('一键更新.ps1', '更新说明.md')
$files = Get-ChildItem $here -Recurse -File | Where-Object { $skip -notcontains $_.Name }

$done = 0
foreach ($f in $files) {
    $rel = $f.FullName.Substring($here.Length + 1)
    $dst = Join-Path $Root $rel
    $parent = Split-Path $dst -Parent

    if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }

    if (Test-Path $dst) {
        $bak = Join-Path $backup $rel
        $bakParent = Split-Path $bak -Parent
        if (-not (Test-Path $bakParent)) { New-Item -ItemType Directory -Force -Path $bakParent | Out-Null }
        Copy-Item -LiteralPath $dst -Destination $bak -Force
    }

    if ($DryRun) {
        "would copy  $rel"
    }
    else {
        Copy-Item -LiteralPath $f.FullName -Destination $dst -Force
        "覆盖  $rel"
        $done++
    }
}

if ($DryRun) { "预演结束，未改动任何文件"; exit 0 }

"已更新 $done 个文件"
"旧文件备份在：$backup"

$node = Get-Command node -ErrorAction SilentlyContinue
if ($node) {
    $ok = $true
    & node --check (Join-Path $Root 'src\endpoints\emoji-test.js')
    if ($LASTEXITCODE -ne 0) { $ok = $false }
    & node --check (Join-Path $Root 'public\scripts\extensions\third-party\emoji-test\index.js')
    if ($LASTEXITCODE -ne 0) { $ok = $false }
    if ($ok) { "语法检查：通过" } else { "语法检查：失败，请从 $backup 还原后排查" }
}
else {
    "未找到 node，跳过语法检查（不影响使用）"
}

$mfPath = Join-Path $Root 'public\scripts\extensions\third-party\emoji-test\manifest.json'
if (Test-Path $mfPath) {
    $mf = Get-Content $mfPath -Raw -Encoding UTF8 | ConvertFrom-Json
    "插件版本：$($mf.version)"
}

if ($Restart) {
    $conn = Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction SilentlyContinue
    if ($conn) {
        $svcPid = ($conn | Select-Object -First 1).OwningProcess
        Stop-Process -Id $svcPid -Force
        "已停止旧进程 $svcPid"
        Start-Sleep -Seconds 2
    }

    $log = Join-Path $Root 'st_run.log'
    Start-Process cmd.exe -ArgumentList '/c', "cd /d $Root && node server.js > `"$log`" 2>&1" -WindowStyle Hidden

    $ready = $false
    for ($i = 0; $i -lt 40; $i++) {
        Start-Sleep -Seconds 2
        try {
            $r = Invoke-WebRequest 'http://127.0.0.1:8000/api/emoji-test/queue' -UseBasicParsing -TimeoutSec 3
            if ($r.StatusCode -eq 200) { $ready = $true; break }
        }
        catch { }
    }
    if ($ready) { "酒馆已重启，接口就绪" } else { "重启后 80 秒内未就绪，请手动看 $log" }
}
else {
    "文件已覆盖。记得重启酒馆：关掉当前进程，重新运行 node server.js，或在面板里刷新页面（Ctrl+F5）"
}
