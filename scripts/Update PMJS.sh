#!/bin/bash
# Self-updater for custom PMJS (vinh019/pmjs) on RG35XXH (muOS / PortMaster)

REPO="vinh019/pmjs"
BRANCH="main"
INSTALL_DIR="/opt/pmjs/share/pmjs"
VERSION_FILE="/opt/pmjs/.pmjs_version"
LOG_FILE="/mnt/mmc/ports/pmjs_update.log"

XDG_DATA_HOME=${XDG_DATA_HOME:-$HOME/.local/share}
if [ -d "/opt/system/Tools/PortMaster/" ]; then
  controlfolder="/opt/system/Tools/PortMaster"
elif [ -d "/opt/tools/PortMaster/" ]; then
  controlfolder="/opt/tools/PortMaster"
elif [ -d "$XDG_DATA_HOME/PortMaster/" ]; then
  controlfolder="$XDG_DATA_HOME/PortMaster"
else
  controlfolder="/roms/ports/PortMaster"
fi

[ -f "$controlfolder/control.txt" ] && source "$controlfolder/control.txt"
[ -f "${controlfolder}/mod_${CFW_NAME}.txt" ] && source "${controlfolder}/mod_${CFW_NAME}.txt"

exec > >(tee "$LOG_FILE") 2>&1

say() {
  echo "[PMJS-Update] $1"
  if command -v pm_message >/dev/null 2>&1; then
    pm_message "$1"
  fi
}

say "Checking updates from github.com/$REPO ($BRANCH)..."

REMOTE_SHA=$(curl -fsSL --connect-timeout 10 "https://api.github.com/repos/$REPO/commits/$BRANCH" \
  | grep -m 1 '"sha"' | sed -E 's/.*"sha"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/')

if [ -z "$REMOTE_SHA" ]; then
  say "Error: Cannot reach GitHub. Check Wi-Fi connection."
  sleep 3
  command -v pm_finish >/dev/null 2>&1 && pm_finish
  exit 1
fi

LOCAL_SHA=""
[ -f "$VERSION_FILE" ] && LOCAL_SHA=$(cat "$VERSION_FILE" 2>/dev/null)

if [ "$REMOTE_SHA" = "$LOCAL_SHA" ]; then
  say "PMJS is already up to date (${REMOTE_SHA:0:7})."
  sleep 2
  command -v pm_finish >/dev/null 2>&1 && pm_finish
  exit 0
fi

say "New version found: ${REMOTE_SHA:0:7}. Downloading..."
TMP_DIR="/tmp/pmjs_update_$$"
mkdir -p "$TMP_DIR"

if ! curl -fSL --connect-timeout 15 "https://github.com/$REPO/archive/refs/heads/$BRANCH.tar.gz" -o "$TMP_DIR/repo.tar.gz"; then
  say "Error: Download failed."
  rm -rf "$TMP_DIR"
  sleep 3
  command -v pm_finish >/dev/null 2>&1 && pm_finish
  exit 1
fi

say "Extracting js/, profiles/, runner/..."
if ! gzip -dc "$TMP_DIR/repo.tar.gz" | tar -xf - -C "$TMP_DIR"; then
  say "Error: Extract failed."
  rm -rf "$TMP_DIR"
  sleep 3
  command -v pm_finish >/dev/null 2>&1 && pm_finish
  exit 1
fi

SRC_DIR=$(find "$TMP_DIR" -mindepth 1 -maxdepth 1 -type d | head -n 1)
if [ -z "$SRC_DIR" ] || [ ! -d "$SRC_DIR/js" ]; then
  say "Error: Invalid archive structure."
  rm -rf "$TMP_DIR"
  sleep 3
  command -v pm_finish >/dev/null 2>&1 && pm_finish
  exit 1
fi

mkdir -p "$INSTALL_DIR"
cp -rf "$SRC_DIR/js" "$SRC_DIR/profiles" "$SRC_DIR/runner" "$INSTALL_DIR/"

# Ensure PMJS_TRUST_CACHE=1, PMJS_ASTC=1, and CPU/GPU performance wrapper is installed
cat > /usr/bin/pmjs <<'WRAPPER'
#!/bin/sh
export PMJS_TRUST_CACHE="${PMJS_TRUST_CACHE:-1}"
export PMJS_ASTC="${PMJS_ASTC:-1}"

CPU_GOV_FILE="/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor"
GPU_GOV_FILE="/sys/class/devfreq/gpu/governor"
ORIG_CPU_GOV=""
ORIG_GPU_GOV=""

if [ -w "$CPU_GOV_FILE" ]; then
  ORIG_CPU_GOV=$(cat "$CPU_GOV_FILE" 2>/dev/null)
  echo performance > "$CPU_GOV_FILE" 2>/dev/null || true
fi
if [ -w "$GPU_GOV_FILE" ]; then
  ORIG_GPU_GOV=$(cat "$GPU_GOV_FILE" 2>/dev/null)
  echo performance > "$GPU_GOV_FILE" 2>/dev/null || true
fi

restore_govs() {
  [ -n "$ORIG_CPU_GOV" ] && [ -w "$CPU_GOV_FILE" ] && echo "$ORIG_CPU_GOV" > "$CPU_GOV_FILE" 2>/dev/null || true
  [ -n "$ORIG_GPU_GOV" ] && [ -w "$GPU_GOV_FILE" ] && echo "$ORIG_GPU_GOV" > "$GPU_GOV_FILE" 2>/dev/null || true
}
trap restore_govs EXIT INT TERM

/opt/pmjs/bin/pmjs "$@"
RC=$?
restore_govs
exit $RC
WRAPPER
chmod +x /usr/bin/pmjs

# Self-update this updater script if updated in repo
if [ -f "$SRC_DIR/scripts/Update PMJS.sh" ]; then
  cp -f "$SRC_DIR/scripts/Update PMJS.sh" "/mnt/mmc/ROMS/Ports/Update PMJS.sh"
  sed -i 's/\r$//' "/mnt/mmc/ROMS/Ports/Update PMJS.sh"
  chmod +x "/mnt/mmc/ROMS/Ports/Update PMJS.sh"
fi

echo "$REMOTE_SHA" > "$VERSION_FILE"
rm -rf "$TMP_DIR"

say "Updated PMJS to ${REMOTE_SHA:0:7} successfully!"
sleep 2
command -v pm_finish >/dev/null 2>&1 && pm_finish
exit 0
