# Usage: pwsh -NoProfile -File sync.ps1 push|pull
# push = Herdr home -> repo, pull = repo -> Herdr home
param([Parameter(Mandatory)][ValidateSet('push','pull')][string]$Mode)
$herdr = Join-Path $env:USERPROFILE '.config\herdr-app'
$repo  = $PSScriptRoot
if ($Mode -eq 'push') { $src = $herdr; $dst = $repo } else { $src = $repo; $dst = $herdr }
Get-Content (Join-Path $repo 'manifest.txt') | Where-Object { $_.Trim() -and -not $_.StartsWith('#') } | ForEach-Object {
  $line = $_.Trim()
  $rel = $line -replace '/', '\'
  $from = Join-Path $src $rel; $to = Join-Path $dst $rel
  if (-not (Test-Path $from)) { Write-Warning "missing: $from"; return }
  New-Item -ItemType Directory -Force (Split-Path $to) | Out-Null
  if (Test-Path $from -PathType Container) {
    New-Item -ItemType Directory -Force $to | Out-Null
    Copy-Item "$from\*" $to -Recurse -Force
    'gpui-kit.d.ts','jsconfig.json' | ForEach-Object { Remove-Item (Join-Path $to $_) -ErrorAction SilentlyContinue }
  } else { Copy-Item $from $to -Force }
  "$Mode  $line"
}
