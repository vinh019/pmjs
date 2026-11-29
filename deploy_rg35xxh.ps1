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
mkdir -p "/mnt/mmc/ports/_inbox"
if [ -f "/opt/pmjs/share/pmjs/scripts/Update PMJS.sh" ]; then
  cp -f "/opt/pmjs/share/pmjs/scripts/Update PMJS.sh" "/mnt/mmc/ROMS/Ports/Update PMJS.sh"
  sed -i 's/\r$//' "/mnt/mmc/ROMS/Ports/Update PMJS.sh"
  chmod +x "/mnt/mmc/ROMS/Ports/Update PMJS.sh"
fi
if [ -f "/opt/pmjs/share/pmjs/scripts/Install RPGM Games.sh" ]; then
  cp -f "/opt/pmjs/share/pmjs/scripts/Install RPGM Games.sh" "/mnt/mmc/ROMS/Ports/Install RPGM Games.sh"
  sed -i 's/\r$//' "/mnt/mmc/ROMS/Ports/Install RPGM Games.sh"
  chmod +x "/mnt/mmc/ROMS/Ports/Install RPGM Games.sh"
fi
cat > /usr/bin/pmjs <<'WRAPPER'
#!/bin/sh
export PMJS_TRUST_CACHE="${PMJS_TRUST_CACHE:-1}"
export PMJS_ASTC="${PMJS_ASTC:-1}"
export PMJS_GPU_BOOST="${PMJS_GPU_BOOST:-auto}"

CPU_GOV_FILE="/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor"
GPU_MIN_FILE="/sys/class/devfreq/gpu/min_freq"
ORIG_CPU_GOV=""
ORIG_GPU_MIN=""

if [ -w "$CPU_GOV_FILE" ]; then
  ORIG_CPU_GOV=$(cat "$CPU_GOV_FILE" 2>/dev/null)
  echo performance > "$CPU_GOV_FILE" 2>/dev/null || true
fi
if [ -w "$GPU_MIN_FILE" ]; then
  ORIG_GPU_MIN=$(cat "$GPU_MIN_FILE" 2>/dev/null)
fi

restore_govs() {
  [ -n "$ORIG_CPU_GOV" ] && [ -w "$CPU_GOV_FILE" ] && echo "$ORIG_CPU_GOV" > "$CPU_GOV_FILE" 2>/dev/null || true
  [ -n "$ORIG_GPU_MIN" ] && [ -w "$GPU_MIN_FILE" ] && echo "$ORIG_GPU_MIN" > "$GPU_MIN_FILE" 2>/dev/null || true
}
trap restore_govs EXIT INT TERM

/opt/pmjs/bin/pmjs "$@"
RC=$?
restore_govs
exit $RC
WRAPPER
chmod +x /usr/bin/pmjs
echo "Deploy complete!"
'@
  $RemoteScript | ssh.exe -o StrictHostKeyChecking=no "${User}@${HostIp}" "tr -d '\r' | sh -s"
  if ($LASTEXITCODE -ne 0) { throw "ssh deploy failed with exit code $LASTEXITCODE" }
} finally {
  Remove-Item -Force $AskPass, $BundleTar -ErrorAction SilentlyContinue
}
