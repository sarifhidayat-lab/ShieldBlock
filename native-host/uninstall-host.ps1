$HostName = "com.shieldblock.ytdlp"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ManifestPath = Join-Path $ScriptDir "$HostName.json"

$regPaths = @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName"
)

foreach ($rp in $regPaths) {
  if (Test-Path $rp) {
    Remove-Item -Path $rp -Recurse -Force
    Write-Host "Removed $rp"
  }
}

if (Test-Path $ManifestPath) {
  Remove-Item -Path $ManifestPath -Force
  Write-Host "Removed $ManifestPath"
}

Write-Host "ShieldBlock Native yt-dlp Bridge uninstalled." -ForegroundColor Green
