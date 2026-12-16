#!/bin/bash
# One-time setup for this Mac. Double-click me from the USB.
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
echo "DJLinkSync setup"
echo

node_ok() { command -v node >/dev/null && node ./check-node.cjs; }
if ! node_ok; then
  if command -v brew >/dev/null; then
    echo "Node.js is missing or older than 18. Installing the current version with Homebrew..."
    brew install node || brew upgrade node
  fi
fi
if ! node_ok; then
  echo "Node.js 18 or newer is needed. Opening the download page."
  echo "Install it, then double-click this file again."
  open "https://nodejs.org"
  read -r -p "Press Return to close."
  exit 1
fi

bash "./mac/install-mac.sh"
echo
echo "Running the first sync..."
node --no-warnings "./usb-link-sync.mjs"; code=$?
if [ $code -ne 0 ] && [ $code -ne 4 ]; then
  echo; echo "The first sync did not finish. The message above says why."
  read -r -p "Press Return to close."; exit 1
fi
echo
echo "Done. From now on it syncs by itself when you plug in this USB or close VirtualDJ."
read -r -p "Press Return to close."
