#!/bin/bash
# One-time setup for this Mac. Double-click me from the USB.
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
echo "DJLinkSync setup"
echo

if ! command -v node >/dev/null; then
  if command -v brew >/dev/null; then
    echo "Node.js is not installed. Installing it with Homebrew..."
    brew install node
  fi
fi
if ! command -v node >/dev/null; then
  echo "Node.js is not installed. Opening the download page."
  echo "Install it, then double-click this file again."
  open "https://nodejs.org"
  read -r -p "Press Return to close."
  exit 1
fi

bash "./mac/install-mac.sh"
echo
echo "Running the first sync..."
node --no-warnings "./usb-link-sync.mjs"
echo
echo "Done. From now on it syncs by itself when you plug in this USB or close VirtualDJ."
read -r -p "Press Return to close."
