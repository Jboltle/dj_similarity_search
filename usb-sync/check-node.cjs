// Exit 0 if this Node.js can run usb-link-sync (18 or newer).
process.exit(Number(process.versions.node.split('.')[0]) >= 18 ? 0 : 1);
