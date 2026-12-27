param(
  [string]$ExtensionId = ""
)

$ErrorActionPreference = "Stop"
$HostName = "com.shieldblock.ytdlp"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$CmdPath = Join-Path $ScriptDir "shieldblock-ytdlp-host.cmd"
$ManifestPath = Join-Path $ScriptDir "$HostName.json"
$BinDir = Join-Path $ScriptDir "bin"
$PortableYtDlp = Join-Path $BinDir "yt-dlp.exe"

Write-Host "`n=== ShieldBlock Portable yt-dlp Bridge Installer ===" -ForegroundColor Cyan

$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $NodeCmd) {
  Write-Error "Node.js is required but was not found in PATH."
  exit 1
}
$NodePath = $NodeCmd.Source
[System.IO.File]::WriteAllText($CmdPath, "@echo off`r`n`"$NodePath`" `"%~dp0shieldblock-ytdlp-host.mjs`"`r`n", [System.Text.UTF8Encoding]::new($false))

$ytdlpFound = $null
if (Test-Path $PortableYtDlp) { $ytdlpFound = $PortableYtDlp }
elseif (Get-Command yt-dlp -ErrorAction SilentlyContinue) { $ytdlpFound = (Get-Command yt-dlp).Source }
else {
  $pyRoots = @("$env:LOCALAPPDATA\Python", "$env:LOCALAPPDATA\Programs\Python", "$env:APPDATA\Python")
  foreach ($pr in $pyRoots) {
    if (Test-Path $pr) {
      $hit = Get-ChildItem -Path $pr -Filter "yt-dlp.exe" -Recurse -Depth 2 -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($hit) { $ytdlpFound = $hit.FullName; break }
    }
  }
}

if (-not $ytdlpFound) {
  Write-Host "yt-dlp not found. Installing via pip..." -ForegroundColor Yellow
  pip install --upgrade yt-dlp
  $ytdlpFound = "pip-installed"
} else {
  Write-Host "Found yt-dlp: $ytdlpFound" -ForegroundColor Green
}

if (-not $ExtensionId) {
  Write-Host "`nOpen chrome://extensions, copy ShieldBlock's 32-character ID, and paste it below:" -ForegroundColor Green
  $ExtensionId = (Read-Host "Extension ID").Trim()
}

if ($ExtensionId -notmatch '^[a-p]{32}$') {
  Write-Error "Invalid Chrome Extension ID '$ExtensionId'. Expected 32 lowercase letters (a-p)."
  exit 1
}

$manifestObj = [ordered]@{
  name            = $HostName
  description     = "ShieldBlock portable yt-dlp downloader bridge"
  path            = $CmdPath
  type            = "stdio"
  allowed_origins = @("chrome-extension://$ExtensionId/")
}

# IMPORTANT: Write UTF-8 WITHOUT BOM! PowerShell 5.1 Set-Content -Encoding UTF8 writes a BOM that Chrome rejects.
$jsonText = $manifestObj | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText($ManifestPath, $jsonText, [System.Text.UTF8Encoding]::new($false))

$regPaths = @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName"
)

foreach ($rp in $regPaths) {
  New-Item -Path $rp -Force | Out-Null
  Set-ItemProperty -Path $rp -Name "(default)" -Value $ManifestPath
}

Write-Host "`nInstalled successfully (BOM-free UTF-8 manifest)!" -ForegroundColor Green
Write-Host "  Manifest: $ManifestPath"
Write-Host "  Host CMD: $CmdPath"
Write-Host "  yt-dlp:   $PortableYtDlp"
Write-Host "  Allowed:  chrome-extension://$ExtensionId/"
Write-Host "`nReload ShieldBlock in chrome://extensions and click Download on any YouTube video!" -ForegroundColor Cyan
