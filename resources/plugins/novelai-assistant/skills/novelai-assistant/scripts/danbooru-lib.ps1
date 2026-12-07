#Requires -Version 5.1
<#
.SYNOPSIS
  Danbooru word-library unpack / query CLI for the novelai-assistant skill.
.DESCRIPTION
  Zero dependencies, PowerShell 5.1+ only (no node, no python, no ImportExcel).
  Unpacks the two xlsx libraries shipped with this skill into a TSV cache, then
  answers tag lookups and existence checks.

  Sources (both are PARTIAL snapshots, not authorities):
    danbooru-cn-reference.xlsx  ~5481 rows  tag -> Chinese gloss   (human-curated subset)
    Danbooru-Top-Tags.xlsx      ~50000 rows tag -> post_count -> category (traffic cut)

  Verified gap (2026-12-06): creampie / blowjob / topless appear NOWHERE in
  Danbooru-Top-Tags.xlsx even though they are top-tier NSFW tags, while fellatio
  (78693), vaginal (230518), anal (60446), nude (570972) are all present.
  So "not indexed" is NOT proof a tag is invalid. Cross-check tag-reference.md
  and prompt-templates.md before rejecting a tag.
.PARAMETER Cmd
  extract | lookup | verify | stats | cache
#>
[CmdletBinding()]
param(
  [Parameter(Position = 0)] [string] $Cmd = 'extract',
  [Parameter(Position = 1, ValueFromRemainingArguments = $true)] [string[]] $Rest = @()
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$SkillDir = Split-Path -Parent $PSScriptRoot
$CacheDir = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'novelai-assistant\danbooru-cache'
$CnTsv = Join-Path $CacheDir 'cn.tsv'
$TopTsv = Join-Path $CacheDir 'top.tsv'
$Utf8 = New-Object System.Text.UTF8Encoding($false)

function Unpack-ToTsv {
  param(
    [string] $Xlsx,
    [string] $OutTsv,
    [string[]] $Cols
  )
  if (-not (Test-Path -LiteralPath $Xlsx)) { throw "source xlsx not found: $Xlsx" }
  $leaf = [IO.Path]::GetFileNameWithoutExtension($Xlsx)
  $stage = Join-Path $CacheDir ("stage-" + $leaf)
  $zip = Join-Path $CacheDir ($leaf + ".zip")
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $stage | Out-Null
  Copy-Item -LiteralPath $Xlsx -Destination $zip -Force
  Expand-Archive -LiteralPath $zip -DestinationPath $stage -Force

  $strings = @()
  $sst = Get-ChildItem -LiteralPath $stage -Recurse -Filter 'sharedStrings.xml' | Select-Object -First 1
  if ($sst) {
    [xml] $x = Get-Content -LiteralPath $sst.FullName -Raw -Encoding UTF8
    $strings = @($x.sst.si | ForEach-Object {
      if ($null -ne $_.t) { [string] $_.t }
      else { ($_.r | ForEach-Object { [string] $_.t }) -join '' }
    })
  }

  $sheet = Get-ChildItem -LiteralPath $stage -Recurse -Filter 'sheet*.xml' |
    Where-Object { $_.Directory.Name -eq 'worksheets' } |
    Sort-Object Name | Select-Object -First 1
  if (-not $sheet) { throw "no worksheet xml under $stage" }

  $raw = Get-Content -LiteralPath $sheet.FullName -Raw -Encoding UTF8
  $rows = [regex]::Matches($raw, '<row[^>]*>(.*?)</row>', 'Singleline')
  $lines = New-Object System.Collections.Generic.List[string]
  $cellRe = [regex]::new('<c\s+r="([A-Z]+)\d+"([^>]*)>(.*?)</c>', 'Singleline')
  foreach ($rm in $rows) {
    $cells = @{}
    foreach ($cm in $cellRe.Matches($rm.Groups[1].Value)) {
      $col = $cm.Groups[1].Value
      $attr = $cm.Groups[2].Value
      $body = $cm.Groups[3].Value
      $val = ''
      if ($attr -match 't="s"') {
        $m = [regex]::Match($body, '<v>(\d+)</v>')
        if ($m.Success) {
          $idx = [int] $m.Groups[1].Value
          if ($idx -lt $strings.Count) { $val = $strings[$idx] }
        }
      }
      elseif ($attr -match 't="inlineStr"') {
        $m = [regex]::Match($body, '<t(?:[^>]*)>(.*?)</t>', 'Singleline')
        if ($m.Success) { $val = [System.Net.WebUtility]::HtmlDecode($m.Groups[1].Value) }
      }
      else {
        $m = [regex]::Match($body, '<v>(.*?)</v>', 'Singleline')
        if ($m.Success) { $val = [System.Net.WebUtility]::HtmlDecode($m.Groups[1].Value) }
      }
      $cells[$col] = $val.Replace("`t", ' ').Replace("`r", '').Replace("`n", ' ')
    }
    $picked = foreach ($c in $Cols) { if ($cells.ContainsKey($c)) { $cells[$c] } else { '' } }
    $line = ($picked -join "`t")
    if ($line.Trim("`t").Length -gt 0) { $lines.Add($line) }
  }
  [IO.File]::WriteAllLines($OutTsv, $lines, $Utf8)
  return $lines.Count
}

function Ensure-Cache {
  $fresh = (-not (Test-Path -LiteralPath $CnTsv)) -or (-not (Test-Path -LiteralPath $TopTsv))
  if (-not $fresh) {
    $age = (Get-Date) - (Get-Item -LiteralPath $CnTsv).LastWriteTime
    if ($age.TotalDays -gt 30) { $fresh = $true }
  }
  if ($fresh) {
    New-Item -ItemType Directory -Force -Path $CacheDir | Out-Null
    $n1 = Unpack-ToTsv -Xlsx (Join-Path $SkillDir 'danbooru-cn-reference.xlsx') -OutTsv $CnTsv -Cols @('C', 'D')
    $n2 = Unpack-ToTsv -Xlsx (Join-Path $SkillDir 'Danbooru-Top-Tags.xlsx') -OutTsv $TopTsv -Cols @('A', 'B', 'C')
    Write-Output "[danbooru-lib] cache built -> $CacheDir"
    Write-Output "[danbooru-lib] cn.tsv $n1 rows, top.tsv $n2 rows"
  }
  else {
    Write-Output "[danbooru-lib] cache ok -> $CacheDir"
  }
}

function Load-Cn {
  $h = @{}
  $first = $true
  foreach ($l in [IO.File]::ReadLines($CnTsv, $Utf8)) {
    $p = $l.Split("`t")
    if ($first) { $first = $false; if ($p[0] -eq 'tag') { continue } }
    if ($p.Count -ge 2 -and $p[0]) { $h[$p[0]] = $p[1] }
  }
  return $h
}

function Load-Top {
  $h = @{}
  $first = $true
  foreach ($l in [IO.File]::ReadLines($TopTsv, $Utf8)) {
    $p = $l.Split("`t")
    if ($first) { $first = $false; if ($p[0] -eq 'tag') { continue } }
    if ($p.Count -ge 2 -and $p[0]) { $h[$p[0]] = @($p[1], $(if ($p.Count -ge 3) { $p[2] } else { '' })) }
  }
  return $h
}
function Format-Row {
  param([string] $Tag, [string] $Posts, [string] $Gloss)
  $pc = if ($Posts) { $Posts } else { '-' }
  return ("  {0,-34} {1,9}  {2}" -f $Tag, $pc, $Gloss)
}

function Do-Lookup {
  param([string[]] $Keywords, [int] $Limit = 40)
  $cn = Load-Cn
  $top = Load-Top
  foreach ($kw in $Keywords) {
    $word = $kw.Trim()
    Write-Output ("### keyword: " + $word)
    $k = $word.ToLowerInvariant()
    $hits = New-Object System.Collections.Generic.List[object]
    foreach ($tag in $cn.Keys) {
      $gloss = $cn[$tag]
      if ($tag.ToLowerInvariant().Contains($k) -or $gloss.Contains($word)) {
        $posts = ''
        if ($top.ContainsKey($tag)) { $posts = $top[$tag][0] }
        $hits.Add([pscustomobject] @{ t = $tag; p = $posts; g = $gloss })
      }
    }
    if ($hits.Count -eq 0) {
      Write-Output "  (no hit in cn-reference - falling back to traffic snapshot)"
      foreach ($tag in $top.Keys) {
        if ($tag.ToLowerInvariant().Contains($k)) {
          $g = ''
          if ($cn.ContainsKey($tag)) { $g = $cn[$tag] }
          $hits.Add([pscustomobject] @{ t = $tag; p = $top[$tag][0]; g = $g })
        }
      }
    }
    if ($hits.Count -eq 0) { Write-Output "  (still nothing - the word is not a Danbooru concept; paraphrase it)"; continue }
    $sorted = $hits | Sort-Object { if ($_.p) { [long] $_.p } else { -1 } } -Descending | Select-Object -First $Limit
    foreach ($h in $sorted) { Write-Output (Format-Row -Tag $h.t -Posts $h.p -Gloss $h.g) }
    Write-Output ""
  }
}

function Do-Verify {
  param([string[]] $Tags)
  $cn = Load-Cn
  $top = Load-Top
  $list = foreach ($chunk in $Tags) {
    foreach ($t in $chunk.Split(',')) { $x = $t.Trim(); if ($x) { $x } }
  }
  Write-Output ("{0,-34}{1,-8}{2,-11}{3}" -f 'tag', 'cn-ref', 'top50k', 'verdict')
  Write-Output ("-" * 100)
  foreach ($t in $list) {
    $inCn = $cn.ContainsKey($t)
    $inTop = $top.ContainsKey($t)
    $count = if ($inTop) { $top[$t][0] } else { '' }
    $verdict = if ($inCn -and $inTop) { 'CONFIRMED  (curated gloss + traffic rank)' }
      elseif ($inTop) { 'EXISTS  (traffic rank, no curated gloss)' }
      elseif ($inCn) { 'EXISTS  (curated gloss; not in traffic snapshot)' }
      else { 'NOT INDEXED  inconclusive - see warning below' }
    Write-Output ("{0,-34}{1,-8}{2,-11}{3}" -f $t, $(if ($inCn) { 'yes' } else { 'no' }), $(if ($inTop) { $count } else { '-' }), $verdict)
    if ($inCn) { Write-Output ("      gloss: " + $cn[$t]) }
    if ($inTop -and $top[$t][1]) { Write-Output ("      category: " + $top[$t][1]) }
  }
  Write-Output ""
  Write-Output "WARNING: both shipped libraries are PARTIAL. creampie / blowjob / topless are"
  Write-Output "absent from the traffic snapshot yet are valid high-traffic NSFW tags, so"
  Write-Output "NOT INDEXED must not be read as invalid. Confirm against tag-reference.md"
  Write-Output "and prompt-templates.md before dropping a tag from a prompt."
}

function Do-Stats {
  $cn = Load-Cn
  $top = Load-Top
  Write-Output ("cn-reference rows : " + $cn.Count)
  Write-Output ("top-50000 rows    : " + $top.Count)
  Write-Output ("cache dir         : " + $CacheDir)
  Write-Output ("skill dir         : " + $SkillDir)
  $cats = @{}
  foreach ($k in $top.Keys) {
    $c = $top[$k][1]
    if (-not $c) { $c = '(none)' }
    if ($cats.ContainsKey($c)) { $cats[$c]++ } else { $cats[$c] = 1 }
  }
  Write-Output "-- top.tsv category histogram --"
  foreach ($pair in ($cats.GetEnumerator() | Sort-Object Value -Descending)) {
    Write-Output ("  {0,-14} {1}" -f $pair.Key, $pair.Value)
  }
}

if ($Cmd.ToLowerInvariant() -ne 'rebuild') { Ensure-Cache }
switch ($Cmd.ToLowerInvariant()) {
  'extract' { Write-Output '[danbooru-lib] ready (cache ensured)' }
  'cache'   { Write-Output $CacheDir }
  'stats'   { Do-Stats }
  'lookup'  { if (-not $Rest) { throw 'usage: lookup <keyword> [keyword...]' }; Do-Lookup -Keywords $Rest }
  'verify'  { if (-not $Rest) { throw 'usage: verify tag1,tag2,tag3' }; Do-Verify -Tags $Rest }
  'rebuild' {
    if (Test-Path -LiteralPath $CacheDir) { Remove-Item -LiteralPath $CacheDir -Recurse -Force }
    Ensure-Cache
    Do-Stats
  }
  default   { throw ("unknown cmd: " + $Cmd + "  (extract|lookup|verify|stats|cache|rebuild)") }
}