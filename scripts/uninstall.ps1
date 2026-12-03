$ErrorActionPreference = 'Stop'

$linkPath = Join-Path $env:USERPROFILE '.gemini\config\plugins\agy-bridge'

if (-not (Test-Path -LiteralPath $linkPath)) {
  Write-Host "Not installed: $linkPath does not exist."
  exit 0
}

$item = Get-Item -LiteralPath $linkPath -Force
$isReparse = [bool]($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)
if (-not $isReparse) {
  throw "Refusing to remove non-junction path: $linkPath"
}

[System.IO.Directory]::Delete($linkPath)
Write-Host "Removed junction: $linkPath"
