#!/bin/bash
# Auto-installer for RPG Maker MV/MZ archives on RG35XXH (muOS / PortMaster)
# Drop .zip / .7z / .rar / .tar.gz game archives into /mnt/mmc/ports/_inbox/
# then run this script from Ports.

INSTALLER_JS="/opt/pmjs/share/pmjs/scripts/install-rpgm-games.mjs"
NODE_BIN="/opt/pmjs/bin/node"
INBOX_DIR="/mnt/mmc/ports/_inbox"
LOG_FILE="/mnt/mmc/ports/pmjs_install.log"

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

mkdir -p "$INBOX_DIR"
exec > >(tee "$LOG_FILE") 2>&1

say() {
  echo "[PMJS-Install] $1"
  if command -v pm_message >/dev/null 2>&1; then
    pm_message "$1"
  fi
}

if [ ! -x "$NODE_BIN" ] || [ ! -f "$INSTALLER_JS" ]; then
  say "Error: PMJS runtime or installer script missing. Run Update PMJS first."
  sleep 4
  command -v pm_finish >/dev/null 2>&1 && pm_finish
  exit 1
fi

say "Scanning $INBOX_DIR for RPG Maker games..."

"$NODE_BIN" "$INSTALLER_JS" 2>&1 | while IFS= read -r line; do
  say "$line"
done
RC=${PIPESTATUS[0]}

if [ "$RC" -eq 0 ]; then
  say "Done! Check Ports menu for newly installed games."
else
  say "Finished with errors. See $LOG_FILE"
fi

sleep 3
command -v pm_finish >/dev/null 2>&1 && pm_finish
exit "$RC"
