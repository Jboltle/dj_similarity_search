// Exit 0 if this Node.js is new enough for usb-link-sync (22.13+).
const [a, b] = process.versions.node.split('.').map(Number);
process.exit(a > 22 || (a === 22 && b >= 13) ? 0 : 1);
