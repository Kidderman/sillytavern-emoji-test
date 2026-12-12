param(
    [string]$QueueDir = 'C:\SillyTavern\data\default-user\image-queue',
    [double]$OutfitThreshold = 0.6,
    [double]$PlaceThreshold = 0.4,
    [string]$SettingsPath = 'C:\SillyTavern\data\default-user\settings.json'
)

# 找出「同一角色 + 近乎同一套衣服 + 同一类地点」的场次，把同组里第 3 张起标成「复制」，避免重复出图
# 用法：pwsh -File similar-jobs.ps1   只读，不改任何文件

function Get-GramSet([string]$text) {
    $s = ($text -replace '[\s（）()]', '')
    $set = New-Object 'System.Collections.Generic.HashSet[string]'
    if ($s.Length -lt 2) { return $set }
    for ($i = 0; $i -lt $s.Length - 1; $i++) { [void]$set.Add($s.Substring($i, 2)) }
    return $set
}

function Get-Similarity([string]$a, [string]$b) {
    $setA = Get-GramSet $a
    $setB = Get-GramSet $b
    if ($setA.Count -eq 0 -or $setB.Count -eq 0) { return 0 }
    $inter = 0
    foreach ($x in $setA) { if ($setB.Contains($x)) { $inter++ } }
    $denom = [Math]::Min($setA.Count, $setB.Count)
    if ($denom -le 0) { return 0 }
    return [math]::Round($inter / $denom, 3)
}

function Get-Field([string]$block, [string]$name) {
    $m = [regex]::Match($block, "$name\s*:\s*([^|\]\n]*)")
    if ($m.Success) { return $m.Groups[1].Value.Trim() }
    return ''
}

function Get-Place([string]$block) {
    # 真实 InfoBlock 的抬头是：『第X幕·第Y场·标题｜日期｜时间｜城市｜地点｜天气，结尾没有』
    $line = ($block -split "`n") | Where-Object { $_ -match '『' } | Select-Object -First 1
    if (-not $line) { return '' }
    $parts = ($line -replace '[『』]', '').Split('｜')
    if ($parts.Count -ge 5) {
        return $parts[($parts.Count - 2)].Trim()
    }
    return ''
}

$jobs = @()
Get-ChildItem -LiteralPath $QueueDir -Filter 'job-*.json' | Sort-Object LastWriteTime | ForEach-Object {
    try {
        $raw = Get-Content -LiteralPath $_.FullName -Raw -Encoding UTF8
        $j = $raw | ConvertFrom-Json
        # 正文插图（横幅）不走「同组省图」规则：每张都要真画，直接跳过
        if ($j.kind -eq 'inline') { return }
        $jobs += [pscustomobject]@{
            Id        = $j.id
            File      = $_.Name
            Character = $j.character
            Act       = [int]$j.act
            Scene     = [int]$j.scene
            Outfit    = Get-Field $j.infoBlock '穿着'
            Place     = Get-Place $j.infoBlock
            Pose      = Get-Field $j.infoBlock '画面与姿态'
            Force     = ($j.force -eq $true)
            Folder    = $j.folder
        }
    }
    catch {
        Write-Output "读取失败: $($_.Exception.Message) $($_.Name)"
    }
}

if ($jobs.Count -eq 0) {
    Write-Output '队列里没有待处理任务'
    return
}

# 手动右键强制出图的记录（服务端未重启时 job 里没有 force 字段，这里兜底）
$forceScenes = @()
$settingsPath = $SettingsPath
if (Test-Path -LiteralPath $settingsPath) {
    try {
        $rawSettings = Get-Content -LiteralPath $settingsPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $forceScenes = $rawSettings.extension_settings.emojiTest.forceScenes
        if (-not $forceScenes) { $forceScenes = @() }
    }
    catch { $forceScenes = @() }
}

$epoch = [datetime]::SpecifyKind([datetime]'1970-01-01', 'Utc')
$nowMs = ([datetime]::UtcNow - $epoch).TotalMilliseconds
foreach ($job in $jobs) {
    if ($job.Force) { continue }
    foreach ($fs in $forceScenes) {
        if (-not $fs) { continue }
        $ageMs = $nowMs - [double]$fs.at
        if ($ageMs -gt 24 * 60 * 60 * 1000) { continue }
        if ($fs.folder -ne $job.Folder) { continue }
        if ([int]$fs.act -ne [int]$job.Act) { continue }
        if ([int]$fs.scene -ne [int]$job.Scene) { continue }
        $job.Force = $true
        break
    }
}

$clusters = @()

foreach ($job in ($jobs | Sort-Object Character, Act, Scene)) {
    $joined = $false
    foreach ($c in $clusters) {
        if ($c.Character -ne $job.Character) { continue }
        $seed = $c.Seed
        $outfitScore = Get-Similarity $seed.Outfit $job.Outfit
        $placeScore = Get-Similarity $seed.Place $job.Place
        if ($outfitScore -ge $OutfitThreshold -and $placeScore -ge $PlaceThreshold) {
            $c.Members += $job
            $c.Scores += "第$($job.Act)幕第$($job.Scene)场 衣物$outfitScore / 地点$placeScore"
            $joined = $true
            break
        }
    }

    if (-not $joined) {
        $clusters += [pscustomobject]@{
            Character = $job.Character
            Seed      = $job
            Members   = @($job)
            Scores    = @()
        }
    }
}

$i = 0
foreach ($c in $clusters) {
    $i++
    $count = $c.Members.Count
    $save = if ($count -gt 2) { "（省 $($count - 2) 张，同组最多生成 2 张）" } else { '' }
    Write-Output "组 $i：$($c.Character) 第$($c.Seed.Act)幕第$($c.Seed.Scene)场 起，共 $count 场 $save"
    $k = 0
    foreach ($m in $c.Members) {
        $k++
        if ($m.Force) {
            $action = "生成（手动强制，不受组上限限制）"
        }
        elseif ($k -le 2) {
            $action = "生成（组内第 $k 张）"
        }
        else {
            $action = "不生成，复制组内第 $(1 + ($k % 2)) 张并改名"
        }
        Write-Output ("   {0} | {1} | 第{2}幕第{3}场 | {4}" -f $action, $m.File, $m.Act, $m.Scene, $m.Place)
    }
    foreach ($s in $c.Scores) { Write-Output "        相似度 $s" }
}
