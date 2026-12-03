$ErrorActionPreference = 'Stop'

$sourceDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$pluginsRoot = Join-Path $env:USERPROFILE '.gemini\config\plugins'
$linkPath = Join-Path $pluginsRoot 'agy-bridge'

if (-not (Test-Path $pluginsRoot)) {
  New-Item -ItemType Directory -Path $pluginsRoot -Force | Out-Null
}

if (Test-Path -LiteralPath $linkPath) {
  $item = Get-Item -LiteralPath $linkPath -Force
  $isReparse = [bool]($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)
  if ($isReparse) {
    $currentTarget = ($item.Target | Select-Object -First 1)
    if ($currentTarget -and ((Resolve-Path $currentTarget).Path.TrimEnd('\') -ieq $sourceDir.TrimEnd('\'))) {
      Write-Host "Already linked: $linkPath -> $sourceDir"
      exit 0
    }
    [System.IO.Directory]::Delete($linkPath)
  } else {
    throw "Refusing to overwrite non-junction directory at $linkPath. Please remove or rename it manually."
  }
}

New-Item -ItemType Junction -Path $linkPath -Target $sourceDir | Out-Null
Write-Host "Installed junction: $linkPath -> $sourceDir"
