#!/usr/bin/env node
/**
 * Copies the USB link sync tool onto a drive as <drive>/DJLinkSync.
 *   npm run usb:setup -- E:\            (Windows)
 *   npm run usb:setup -- /Volumes/DJUSB (macOS)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const drive = process.argv[2];
if (!drive || !fs.existsSync(drive)) {
  console.error('Usage: npm run usb:setup -- <USB drive root, e.g. E:\\ or /Volumes/DJUSB>');
  process.exit(1);
}
const dest = path.join(drive, 'DJLinkSync');
fs.mkdirSync(dest, { recursive: true });
fs.copyFileSync(path.join(here, 'usb-link-sync.mjs'), path.join(dest, 'usb-link-sync.mjs'));
for (const sub of ['windows', 'mac']) {
  fs.cpSync(path.join(here, sub), path.join(dest, sub), { recursive: true });
}
fs.copyFileSync(path.join(here, 'README.md'), path.join(dest, 'README.md'));
console.log(`Copied to ${dest}. Now run the installer for this computer from there (see README.md).`);
