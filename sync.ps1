# Usage: pwsh -NoProfile -File sync.ps1 push|pull
# push = Herdr home -> repo, pull = repo -> Herdr home
# Asks once per layout (its .json, .svg and same-named mod folder travel together).
# Answers: Enter or y = copy, n = skip, a = copy this and all the rest, q = quit.
# Layouts that are already identical are skipped silently.
# On push, if untracked custom layouts exist in Herdr home, offers a tour to add them.
param([Parameter(Mandatory)][ValidateSet('push','pull')][string]$Mode)
$herdr = if ($env:HERDR_HOME) { $env:HERDR_HOME } else { Join-Path $env:USERPROFILE '.config\herdr-app' }
$repo  = $PSScriptRoot
$manifest = Join-Path $repo 'manifest.txt'
if ($Mode -eq 'push') { $src = $herdr; $dst = $repo } else { $src = $repo; $dst = $herdr }
$skip = 'gpui-kit.d.ts','jsconfig.json'

function Get-Hashes($path) {
  if (Test-Path $path -PathType Container) {
    Get-ChildItem $path -Recurse -File | Where-Object { $skip -notcontains $_.Name } |
      ForEach-Object { "$($_.FullName.Substring($path.Length))=$((Get-FileHash $_.FullName).Hash)" } | Sort-Object
  } else { (Get-FileHash $path).Hash }
}

function Copy-Rel($line) {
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

function Get-JsonMods($node, $list) {
  if ($null -eq $node) { return }
  if ($node -is [Collections.IEnumerable] -and -not ($node -is [string])) {
    foreach ($item in $node) { Get-JsonMods $item $list }
  } elseif ($node -is [PSCustomObject]) {
    foreach ($p in $node.PSObject.Properties) {
      if ($p.Name -eq 'mod' -and $p.Value -is [string]) {
        if (-not $list.Contains($p.Value)) { [void]$list.Add($p.Value) }
      } else {
        Get-JsonMods $p.Value $list
      }
    }
  }
}

function Add-ManifestEntry($line, $trackedSet) {
  if (Test-Path $manifest) {
    $raw = [IO.File]::ReadAllText($manifest)
    if ($raw.Length -gt 0 -and -not $raw.EndsWith("`n")) {
      [IO.File]::AppendAllText($manifest, "`n")
    }
  }
  [IO.File]::AppendAllText($manifest, "$line`n")
  [void]$trackedSet.Add($line)
}

$all = $false
$quit = $false
$tracked = [Collections.Generic.HashSet[string]]::new()
# Group manifest entries by layout name: layouts/foo.json, layouts/foo.svg and mods/foo -> "foo".
$groups = [ordered]@{}
foreach ($line in (Get-Content $manifest)) {
  $line = $line.Trim()
  if (-not $line -or $line.StartsWith('#')) { continue }
  [void]$tracked.Add($line)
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
    elseif ($ans -eq 'q') { 'stopped'; $quit = $true; break }
    elseif ($ans -and $ans -ne 'y') { "skip  $name"; continue }
  }
  foreach ($line in $todo) { Copy-Rel $line }
}

# On push, offer to tour untracked custom layouts in Herdr home and add them to manifest.txt.
if ($Mode -eq 'push' -and -not $quit -and (Test-Path (Join-Path $herdr 'layouts'))) {
  $shipped = [Collections.Generic.HashSet[string]]::new()
  $installedPath = Join-Path $herdr 'installed.json'
  if (Test-Path $installedPath) {
    try {
      $inst = Get-Content $installedPath -Raw | ConvertFrom-Json
      foreach ($p in $inst.PSObject.Properties) { [void]$shipped.Add($p.Name) }
    } catch {}
  }

  $untracked = @()
  foreach ($f in (Get-ChildItem (Join-Path $herdr 'layouts') -Filter '*.json' -File | Sort-Object Name)) {
    $name = $f.BaseName
    if ($tracked.Contains("layouts/$name.json") -or $shipped.Contains("layout:$name")) { continue }
    $untracked += $name
  }

  if ($untracked.Count -gt 0) {
    ""
    $ans = Read-Host "$($untracked.Count) untracked layout(s) found ($($untracked -join ' ')). Tour to add? [y/N]"
    if ($ans -eq 'y') {
      $addAll = $false
      foreach ($name in $untracked) {
        $jsonPath = Join-Path $herdr "layouts\$name.json"
        $cand = [Collections.Generic.List[string]]::new()
        $cand.Add("layouts/$name.json")
        $modDirs = [Collections.Generic.List[string]]::new()

        $data = $null
        try { $data = Get-Content $jsonPath -Raw | ConvertFrom-Json } catch {}

        if ($null -ne $data) {
          $mods = [Collections.Generic.List[string]]::new()
          Get-JsonMods $data $mods
          foreach ($m in $mods) {
            if ($shipped.Contains($m)) { continue }
            if (Test-Path (Join-Path $herdr "mods\$m") -PathType Container) { $modDirs.Add("mods/$m") }
          }
        }

        $svgRel = "layouts/$name.svg"
        if ((Test-Path (Join-Path $herdr ($svgRel -replace '/', '\')) -PathType Leaf) -and -not $tracked.Contains($svgRel)) {
          $cand.Add($svgRel)
        }

        if ($data -is [PSCustomObject] -and ($data.PSObject.Properties.Name -contains 'preview') -and ($data.preview -is [string])) {
          $prev = $data.preview -replace '\\', '/'
          if ($prev -and -not $prev.StartsWith('/') -and -not [IO.Path]::IsPathRooted($prev) -and -not $prev.Contains('..') -and
              $prev -ne $svgRel -and -not $tracked.Contains($prev) -and -not $cand.Contains($prev) -and
              (Test-Path (Join-Path $herdr ($prev -replace '/', '\')) -PathType Leaf)) {
            $covered = $false
            foreach ($md in $modDirs) {
              if ($prev.StartsWith("$md/")) { $covered = $true; break }
            }
            if (-not $covered) { $cand.Add($prev) }
          }
        }

        if ($data -is [PSCustomObject] -and ($data.PSObject.Properties.Name -contains 'theme') -and ($data.theme -is [string])) {
          $themeRel = "themes/$($data.theme).json"
          if ((Test-Path (Join-Path $herdr ($themeRel -replace '/', '\')) -PathType Leaf) -and
              -not $tracked.Contains($themeRel) -and -not $cand.Contains($themeRel)) {
            $cand.Add($themeRel)
          }
        }

        foreach ($md in $modDirs) {
          if (-not $tracked.Contains($md) -and -not $cand.Contains($md)) { $cand.Add($md) }
        }

        if (-not $addAll) {
          $ans = Read-Host "add $name ($($cand -join ' '))? [y/N/a/q]"
          if ($ans -eq 'a') { $addAll = $true }
          elseif ($ans -eq 'q') { 'stopped'; break }
          elseif ($ans -ne 'y') { "skip  $name"; continue }
        }

        foreach ($rel in $cand) {
          Add-ManifestEntry $rel $tracked
          Copy-Rel $rel
        }
      }
    }
  }
}
