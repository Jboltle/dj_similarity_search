#!/bin/bash
# DJLinkSync check for macOS. launchd runs this when any volume mounts and every 15 seconds.
# It syncs when a USB with DJLinkSync on it is new, or when VirtualDJ has just closed.

STATE_DIR="$HOME/Library/Application Support/DJLinkSync"
LOG="$STATE_DIR/watcher.log"
mkdir -p "$STATE_DIR"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

log() { echo "$(date '+%Y-%m-%dT%H:%M:%S') $*" >> "$LOG"; }
notify() { osascript -e "display notification \"$2\" with title \"$1\"" >/dev/null 2>&1; }

vdj_running() { pgrep -x VirtualDJ >/dev/null 2>&1; }

run_sync() {
  local vol="$1" reason="$2"
  if ! command -v node >/dev/null; then log "Node.js not found"; notify DJLinkSync "Node.js is not installed"; return; fi
  log "sync $vol ($reason)"
  local out; out=$(node --no-warnings "$vol/DJLinkSync/usb-link-sync.mjs" --usb "$vol" 2>&1); local code=$?
  log "$out"
  if [ $code -eq 0 ]; then notify "Linked tracks synced" "$(echo "$out" | head -1 | sed -E 's/^[^ ]+ \[[^]]+\] //')"
  elif [ $code -ne 3 ]; then notify "DJLinkSync failed" "See ~/Library/Application Support/DJLinkSync/watcher.log"; fi
}

# volumes that have the sync tool
current=()
for v in /Volumes/*; do [ -f "$v/DJLinkSync/usb-link-sync.mjs" ] && current+=("$v"); done

known_file="$STATE_DIR/known-volumes"; touch "$known_file"
was_running=$(cat "$STATE_DIR/vdj-running" 2>/dev/null || echo 0)
if vdj_running; then now_running=1; else now_running=0; fi

for v in "${current[@]}"; do
  if ! grep -Fxq "$v" "$known_file"; then
    if [ "$now_running" = 1 ]; then log "USB $v found; waiting for VirtualDJ to close"
    else run_sync "$v" "USB plugged in"; fi
  fi
done

if [ "$was_running" = 1 ] && [ "$now_running" = 0 ]; then
  sleep 3
  for v in "${current[@]}"; do run_sync "$v" "VirtualDJ closed"; done
fi

printf '%s\n' "${current[@]}" > "$known_file"
echo "$now_running" > "$STATE_DIR/vdj-running"
