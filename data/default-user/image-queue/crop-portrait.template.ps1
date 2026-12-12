# 从插图里裁出单个人物，作为该角色的临时定妆照
#
# 用法（在聊天目录下的 定妆照\ 里执行）：
#   .\crop-portrait.ps1 -Source '插图_94_0_2.png' -Name '柳如烟' -X 1120 -Y 160 -W 520 -H 780
#
# 做四件事：
#   1. 旧定妆照先备份到 定妆照\_旧版\
#   2. 裁剪结果存 定妆照\{角色}_定妆照.png
#   3. 副本写 定妆照\_crops\{角色}.png
#   4. 把 人物外貌.md 里该角色的「定妆照」路径改到新文件；没有这个角色就追加一条待补条目

param(
    [Parameter(Mandatory = $true)][string]$Source,
    [Parameter(Mandatory = $true)][string]$Name,
    [Parameter(Mandatory = $true)][int]$X,
    [Parameter(Mandatory = $true)][int]$Y,
    [Parameter(Mandatory = $true)][int]$W,
    [Parameter(Mandatory = $true)][int]$H,
    [string]$Note = ''
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$portraitDir = $PSScriptRoot
$chatDir = Split-Path $portraitDir -Parent
$chatName = Split-Path $chatDir -Leaf
$charName = Split-Path (Split-Path $chatDir -Parent) -Leaf
$chatRel = "$charName\$chatName"

if (-not [System.IO.Path]::IsPathRooted($Source)) {
    $candidates = @(
        (Join-Path $chatDir $Source),
        (Join-Path $portraitDir $Source)
    )
    $Source = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}

if (-not $Source -or -not (Test-Path -LiteralPath $Source)) {
    throw "找不到源图：$Source"
}

$img = [System.Drawing.Image]::FromFile($Source)
$imgW = $img.Width
$imgH = $img.Height

if ($W -le 0 -or $H -le 0) { $img.Dispose(); throw '裁切宽高必须大于 0' }
if ($X -lt 0 -or $Y -lt 0 -or ($X + $W) -gt $imgW -or ($Y + $H) -gt $imgH) {
    $img.Dispose()
    throw "裁切范围超出图片：图 ${imgW}x${imgH}，请求 X=$X Y=$Y W=$W H=$H"
}

$backupDir = Join-Path $portraitDir '_旧版'
$cropsDir = Join-Path $portraitDir '_crops'
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
New-Item -ItemType Directory -Force -Path $cropsDir | Out-Null

$stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
$target = Join-Path $portraitDir "${Name}_定妆照.png"

if (Test-Path -LiteralPath $target) {
    Copy-Item -LiteralPath $target -Destination (Join-Path $backupDir "${Name}_定妆照_$stamp.png") -Force
}

$srcRect = New-Object System.Drawing.Rectangle($X, $Y, $W, $H)
$dstRect = New-Object System.Drawing.Rectangle(0, 0, $W, $H)
$bmp = New-Object System.Drawing.Bitmap($W, $H)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$g.DrawImage($img, $dstRect, $srcRect, [System.Drawing.GraphicsUnit]::Pixel)
$g.Dispose()
$bmp.Save($target, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
$img.Dispose()

$cropCopy = Join-Path $cropsDir "${Name}.png"
Copy-Item -LiteralPath $target -Destination $cropCopy -Force

# 回写人物外貌档
$profilePath = Join-Path $chatDir '人物外貌.md'
$profileResult = 'skip'
$relTarget = "$chatRel\定妆照\${Name}_定妆照.png"
$noteLine = if ($Note) { $Note } else { "由插图裁出，临时定妆照" }

if (Test-Path -LiteralPath $profilePath) {
    $lines = Get-Content -LiteralPath $profilePath -Encoding UTF8
    $headingIndex = -1
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($lines[$i] -match '^###\s+' -and $lines[$i].Contains($Name)) { $headingIndex = $i; break }
    }

    if ($headingIndex -ge 0) {
        $sectionEnd = $lines.Count - 1
        for ($i = $headingIndex + 1; $i -lt $lines.Count; $i++) {
            if ($lines[$i] -match '^###\s+' -or $lines[$i] -match '^##\s+') { $sectionEnd = $i - 1; break }
        }
        while ($sectionEnd -gt $headingIndex -and $lines[$sectionEnd].Trim() -eq '') { $sectionEnd-- }

        $newPortraitLine = "- 定妆照：``$relTarget``"
        $newNoteLine = "- 注：$noteLine（$stamp）"

        # 先清掉历史遗留的「注补充」行
        $kept = @()
        for ($i = 0; $i -lt $lines.Count; $i++) {
            if ($lines[$i] -match '^- 注补充：') { continue }
            $kept += $lines[$i]
        }
        if ($kept.Count -ne $lines.Count) {
            $lines = $kept
            $sectionEnd = $lines.Count - 1
            for ($i = $headingIndex + 1; $i -lt $lines.Count; $i++) {
                if ($lines[$i] -match '^###\s+' -or $lines[$i] -match '^##\s+') { $sectionEnd = $i - 1; break }
            }
            while ($sectionEnd -gt $headingIndex -and $lines[$sectionEnd].Trim() -eq '') { $sectionEnd-- }
        }

        $portraitIndex = -1
        $noteIndex = -1
        for ($i = $headingIndex + 1; $i -le $sectionEnd; $i++) {
            if ($lines[$i] -match '^- 定妆照：') { $portraitIndex = $i }
            elseif ($lines[$i] -match '^- 注：') { $noteIndex = $i }
        }

        if ($portraitIndex -ge 0) { $lines[$portraitIndex] = $newPortraitLine }
        if ($noteIndex -ge 0) {
            $lines[$noteIndex] = $newNoteLine
        } elseif ($portraitIndex -ge 0) {
            $lines = $lines[0..$portraitIndex] + @($newNoteLine) + $lines[($portraitIndex + 1)..($lines.Count - 1)]
            $sectionEnd++
        }

        $head = if ($sectionEnd -ge $lines.Count - 1) { $lines } else { $lines[0..$sectionEnd] }
        $tail = if ($sectionEnd -ge $lines.Count - 1) { @() } else { $lines[($sectionEnd + 1)..($lines.Count - 1)] }
        $tailStart = 0
        while ($tailStart -lt $tail.Count -and $tail[$tailStart].Trim() -eq '') { $tailStart++ }
        $tailTrim = if ($tailStart -ge $tail.Count) { @() } else { $tail[$tailStart..($tail.Count - 1)] }
        $lines = if ($tailTrim.Count -eq 0) { $head + @('') } else { $head + @('') + $tailTrim }

        Copy-Item -LiteralPath $profilePath -Destination (Join-Path $backupDir "人物外貌_$stamp.md") -Force
        Set-Content -LiteralPath $profilePath -Value $lines -Encoding UTF8
        $profileResult = 'updated'
    } else {
        $entry = @(
            '',
            '---',
            '',
            "### $Name",
            '- 性别/年龄：待补',
            '- 身高：待补',
            '- 体型：待补',
            '- 脸型：待补',
            '- 五官：待补',
            '- 肤色：待补',
            '- 头发特点：待补（长度 / 颜色 / 发质，不写扎法）',
            '- 气质：待补',
            '- 常驻着装倾向：待补',
            "- 定妆照：``$relTarget``",
            "- 注：$noteLine（$stamp），其余字段待补",
            ''
        )

        $text = Get-Content -LiteralPath $profilePath -Encoding UTF8
        $anchorIndex = -1
        for ($i = 0; $i -lt $text.Count; $i++) {
            if ($text[$i] -match '^## 维护约定') { $anchorIndex = $i; break }
        }

        $newText = if ($anchorIndex -ge 0) {
            $text[0..($anchorIndex - 1)] + $entry + $text[$anchorIndex..($text.Count - 1)]
        } else {
            $text + $entry
        }

        Copy-Item -LiteralPath $profilePath -Destination (Join-Path $backupDir "人物外貌_$stamp.md") -Force
        Set-Content -LiteralPath $profilePath -Value $newText -Encoding UTF8
        $profileResult = 'appended'
    }
}

$result = [ordered]@{
    character = $Name
    source = (Split-Path $Source -Leaf)
    sourceSize = "${imgW}x${imgH}"
    rect = "X=$X Y=$Y W=$W H=$H"
    portrait = "$chatRel\定妆照\${Name}_定妆照.png"
    cropCopy = "$chatRel\定妆照\_crops\${Name}.png"
    profile = $profileResult
    size = "${W}x${H}"
}

$result | ConvertTo-Json -Depth 4
