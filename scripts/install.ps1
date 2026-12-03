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

$res = node $setupScript --target agy --apply | ConvertFrom-Json
Write-Host "Installed agy-bridge plugin to: $($res.pluginDest)"
