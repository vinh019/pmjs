param(
  [string]$HostIp = "192.168.1.26",
  [string]$User = "root",
  [string]$Password = "root"
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$AskPass = Join-Path $env:TEMP "pmjs_deploy_askpass.bat"
$BundleTar = Join-Path $env:TEMP "pmjs_js_update.tar"

try {
  Set-Content -Path $AskPass -Value "@echo $Password" -Encoding ASCII
  $env:SSH_ASKPASS = $AskPass
  $env:SSH_ASKPASS_REQUIRE = "force"
  $env:DISPLAY = "1"

  Write-Host "Packing updated js/, profiles/, runner/, scripts/ from $RepoRoot ..."
  if (Test-Path $BundleTar) { Remove-Item -Force $BundleTar }
  Push-Location $RepoRoot
  tar -cf $BundleTar js profiles runner scripts
  Pop-Location

  Write-Host "Uploading bundle to ${User}@${HostIp} ..."
  scp.exe -o StrictHostKeyChecking=no $BundleTar "${User}@${HostIp}:/tmp/pmjs_js_update.tar"
  if ($LASTEXITCODE -ne 0) { throw "scp failed with exit code $LASTEXITCODE" }

  Write-Host "Installing onto /opt/pmjs/share/pmjs and installing Update PMJS.sh ..."
  $RemoteScript = @'
set -e
tar -xf /tmp/pmjs_js_update.tar -C /opt/pmjs/share/pmjs
rm -f /tmp/pmjs_js_update.tar
if [ -f "/opt/pmjs/share/pmjs/scripts/Update PMJS.sh" ]; then
  cp -f "/opt/pmjs/share/pmjs/scripts/Update PMJS.sh" "/mnt/mmc/ROMS/Ports/Update PMJS.sh"
  sed -i 's/\r$//' "/mnt/mmc/ROMS/Ports/Update PMJS.sh"
  chmod +x "/mnt/mmc/ROMS/Ports/Update PMJS.sh"
fi
cat > /usr/bin/pmjs <<'WRAPPER'
#!/bin/sh
export PMJS_TRUST_CACHE="${PMJS_TRUST_CACHE:-1}"
exec /opt/pmjs/bin/pmjs "$@"
WRAPPER
chmod +x /usr/bin/pmjs
echo "Deploy complete!"
'@
  $RemoteScript | ssh.exe -o StrictHostKeyChecking=no "${User}@${HostIp}" "tr -d '\r' | sh -s"
  if ($LASTEXITCODE -ne 0) { throw "ssh deploy failed with exit code $LASTEXITCODE" }
} finally {
  Remove-Item -Force $AskPass, $BundleTar -ErrorAction SilentlyContinue
}
