# Usage: pwsh -NoProfile -File sync.ps1 push|pull
# push = Herdr home -> repo, pull = repo -> Herdr home
# Asks once per layout (its .json, .svg and same-named mod folder travel together).
# Answers: Enter or y = copy, n = skip, a = copy this and all the rest, q = quit.
# Layouts that are already identical are skipped silently.
param([Parameter(Mandatory)][ValidateSet('push','pull')][string]$Mode)
$herdr = Join-Path $env:USERPROFILE '.config\herdr-app'
$repo  = $PSScriptRoot
if ($Mode -eq 'push') { $src = $herdr; $dst = $repo } else { $src = $repo; $dst = $herdr }
$skip = 'gpui-kit.d.ts','jsconfig.json'

function Get-Hashes($path) {
  if (Test-Path $path -PathType Container) {
    Get-ChildItem $path -Recurse -File | Where-Object { $skip -notcontains $_.Name } |
      ForEach-Object { "$($_.FullName.Substring($path.Length))=$((Get-FileHash $_.FullName).Hash)" } | Sort-Object
  } else { (Get-FileHash $path).Hash }
}

$all = $false
# Group manifest entries by layout name: layouts/foo.json, layouts/foo.svg and mods/foo -> "foo".
$groups = [ordered]@{}
foreach ($line in (Get-Content (Join-Path $repo 'manifest.txt'))) {
  $line = $line.Trim()
  if (-not $line -or $line.StartsWith('#')) { continue }
  $name = [IO.Path]::GetFileNameWithoutExtension($line)
  if (-not $groups.Contains($name)) { $groups[$name] = @() }
  $groups[$name] += $line
}
foreach ($name in $groups.Keys) {
  $todo = @(); $state = 'new'
  foreach ($line in $groups[$name]) {
    $rel = $line -replace '/', '\'
    $from = Join-Path $src $rel; $to = Join-Path $dst $rel
    if (-not (Test-Path $from)) { Write-Warning "missing: $from"; continue }
    if (Test-Path $to) {
      if (-not (Compare-Object @(Get-Hashes $from) @(Get-Hashes $to))) { continue }
      $state = 'changed'
    }
    $todo += $line
  }
  if (-not $todo) { "same  $name"; continue }
  if (-not $all) {
    $ans = Read-Host "$Mode $name ($state`: $(($todo | Split-Path -Leaf) -join ' '))? [Y/n/a/q]"
    if ($ans -eq 'a') { $all = $true }
    elseif ($ans -eq 'q') { 'stopped'; break }
    elseif ($ans -and $ans -ne 'y') { "skip  $name"; continue }
  }
  foreach ($line in $todo) {
    $rel = $line -replace '/', '\'
    $from = Join-Path $src $rel; $to = Join-Path $dst $rel
    New-Item -ItemType Directory -Force (Split-Path $to) | Out-Null
    if (Test-Path $from -PathType Container) {
      New-Item -ItemType Directory -Force $to | Out-Null
      Copy-Item "$from\*" $to -Recurse -Force
      $skip | ForEach-Object { Remove-Item (Join-Path $to $_) -ErrorAction SilentlyContinue }
    } else { Copy-Item $from $to -Force }
    "  $Mode  $line"
  }
}
