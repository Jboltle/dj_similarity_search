# DJLinkSync: linked tracks that travel on your USB

VirtualDJ keeps **Linked Tracks** in `extra.db` on each computer
(`%LOCALAPPDATA%\VirtualDJ` on Windows, `~/Library/Application Support/VirtualDJ` on Mac).
Your cues and BPM travel with the USB, but your links don't. This tool keeps a copy of your
links on the USB (`DJLinkSync/links.db`) and merges them both ways whenever the USB is
plugged in and whenever VirtualDJ closes.

## Setup

1. Install **Node.js 22.13 or newer** on each computer (nodejs.org, or `brew install node`).
2. Put the tool on the USB, from this repo:
   ```
   npm run usb:setup -- E:\
   ```
   (Use your USB's drive letter, or `/Volumes/<name>` on a Mac.)
3. On **each computer** you DJ on, run the installer from the USB once:
   - Windows: `powershell -ExecutionPolicy Bypass -File E:\DJLinkSync\windows\install-windows.ps1`
   - Mac: `bash /Volumes/<USB>/DJLinkSync/mac/install-mac.sh`

From then on a small background watcher runs at login. It syncs:
- when you plug the USB in (if VirtualDJ is open, it waits until you close it)
- every time you close VirtualDJ with the USB plugged in

You get a notification with what changed.

## What each sync does

1. **Links from your other computers are added here.** If you linked songs on your PC, the
   Mac gets those links the next time the USB is plugged in, and the reverse.
2. **Missing songs go into your Linked Tracks folder.** Every linked song that isn't in
   VirtualDJ's `Folders/Linked Tracks.vdjfolder` is added. Songs already there stay as they are.
3. **You get a list of songs that aren't downloaded.** It covers linked songs this computer
   can't play offline: streaming-only tracks, and files that aren't on this computer or the
   USB (for example a song you downloaded on your PC but not on the Mac). Each one says which
   computer it was linked on. The list is saved on the USB as
   `DJLinkSync/not-downloaded-<computer>.txt`.
   - If a streaming track has a downloaded copy on the USB (the file name includes the
     title and artist), the folder uses that file instead, and it doesn't count as missing.

## Run it by hand

```
node --no-warnings E:\DJLinkSync\usb-link-sync.mjs            # sync now
node --no-warnings E:\DJLinkSync\usb-link-sync.mjs --dry-run  # show what would change
```
Options: `--usb <drive root>`, `--vdj <VirtualDJ folder>`, `--machine <name>`.

## How it works

- **Exact 64-bit IDs.** VirtualDJ identifies tracks by a signed 64-bit `sid`. The tool reads
  and writes them as BigInt. Converting them to a JS `Number` rounds them, and then
  VirtualDJ can't match any link.
- **VirtualDJ's own schema is kept.** `extra.db` is edited in place (only rows are added).
  The `filesize` column and `lyrics` table stay as they are.
- **USB paths are portable.** A file on the USB is stored as `USB:/Music/song.mp3`, so
  `E:\`, `F:\` or `/Volumes/DJUSB` all resolve to the same song. If this computer has
  already linked that file, its own `sid` is used.
- **Backups.** Before every sync, the computer's `extra.db` is copied to
  `DJLinkSync/backups/<computer>/` on the USB. The last 10 are kept.
- **Log.** `DJLinkSync/sync.log` on the USB. Watcher logs:
  `%LOCALAPPDATA%\DJLinkSync\watcher.log` and
  `~/Library/Application Support/DJLinkSync/watcher.log`.

## Limits

- **Adding only.** Unlinking a pair on one computer doesn't remove it on the others yet.
- **First time a USB song arrives on a new computer.** VirtualDJ makes each track's `sid`
  itself, and we can't calculate it. If a computer has never linked a USB song, the tool adds
  the link with the other computer's `sid` and lists it as "check in VirtualDJ". Load that
  song once and look at Linked Tracks. If the link is missing, link it once by hand on that
  computer. After that the tool matches it by USB path.
- **Streaming tracks** (`netsearch://…`) and files that are only on one computer's own drive
  sync like any other link, but they only play where that file or service is available.
- VirtualDJ must be closed while syncing (it rewrites `extra.db` when it quits). The tool
  refuses to run while it's open.

## Restore a backup

Close VirtualDJ, then copy the backup you want over the computer's `extra.db`:
```
copy E:\DJLinkSync\backups\<computer>\extra-<time>.db "%LOCALAPPDATA%\VirtualDJ\extra.db"
```
