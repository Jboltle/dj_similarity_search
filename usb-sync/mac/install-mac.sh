#!/bin/bash
# Installs the DJLinkSync watcher on this Mac (no admin needed).
# Run from the USB:  bash /Volumes/<USB>/DJLinkSync/mac/install-mac.sh
set -e
DEST="$HOME/Library/Application Support/DJLinkSync"
PLIST="$HOME/Library/LaunchAgents/com.djlinksync.watcher.plist"
mkdir -p "$DEST" "$HOME/Library/LaunchAgents"
cp "$(dirname "$0")/watch-usb.sh" "$DEST/watch-usb.sh"
chmod +x "$DEST/watch-usb.sh"

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.djlinksync.watcher</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$DEST/watch-usb.sh</string></array>
  <key>StartOnMount</key><true/>
  <key>StartInterval</key><integer>15</integer>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
EOF

launchctl unload "$PLIST" 2>/dev/null || true
launchctl load "$PLIST"
command -v node >/dev/null || echo "Warning: Node.js not found. Install Node 22.13+ (brew install node)."
echo "Installed. Log: $DEST/watcher.log"
echo "To remove: launchctl unload \"$PLIST\" && rm \"$PLIST\""
