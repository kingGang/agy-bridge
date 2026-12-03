$ErrorActionPreference = 'Stop'

$configRoot = Join-Path $env:USERPROFILE '.gemini\config'
$linkPath = Join-Path $configRoot 'plugins\agy-bridge'
$setupScript = Join-Path $PSScriptRoot 'setup-agent.mjs'

if (Test-Path -LiteralPath $linkPath) {
  $item = Get-Item -LiteralPath $linkPath -Force
  $isReparse = [bool]($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)
  if ($isReparse) {
    cmd /c rmdir "$linkPath" | Out-Null
  }
}

node $setupScript --target agy --remove | Out-Null
Write-Host "Uninstalled agy-bridge plugin from: $linkPath"
