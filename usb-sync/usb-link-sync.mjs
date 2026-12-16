#!/usr/bin/env node
/**
 * usb-link-sync — keep VirtualDJ "Linked Tracks" in sync through a USB drive.
 *
 * VirtualDJ stores linked tracks in <VDJ folder>/extra.db on each computer:
 *   track_data(sid, file, ...)        one row per linked track
 *   related_tracks(sid1, sid2)        one row per link
 * Nothing about links is written to the USB, so this script keeps a copy
 * there (DJLinkSync/links.db) and does a two-way union every time it runs:
 *   1. computer -> USB : every link on this computer is added to the USB store
 *   2. USB -> computer : every link in the USB store is added to this computer
 *
 * Important details:
 *   - sids are signed 64-bit integers. They are read and written as BigInt
 *     everywhere (JS Number would round them and break every link).
 *   - extra.db is edited IN PLACE, keeping VirtualDJ's own schema (filesize
 *     column, lyrics table, ...). It is backed up first.
 *   - Paths on the USB are stored relative to the drive ("USB:/Music/a.mp3"),
 *     so a different drive letter / mount point on another computer still
 *     resolves to the same file.
 *   - Union only: removing a link does not remove it elsewhere (yet).
 *   - Refuses to run while VirtualDJ is open (it rewrites extra.db on exit).
 *
 * Works on Node.js 18+ (uses node:sqlite when present, else the bundled sql.js).
 *
 * Usage:
 *   node usb-link-sync.mjs [--usb <drive root>] [--vdj <VirtualDJ folder>]
 *                          [--dry-run] [--skip-vdj-check]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

let DatabaseSync;
try {
  ({ DatabaseSync } = await import('./sqlite-compat.mjs'));
} catch (err) {
  console.error(`Could not load SQLite: ${err.message}`);
  process.exit(2);
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const USB_PREFIX = 'USB:/';
const KEEP_BACKUPS = 10;

// ---------- args ----------
function parseArgs(argv) {
  const out = { dryRun: false, skipVdjCheck: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--usb') out.usb = argv[++i];
    else if (a === '--vdj') out.vdj = argv[++i];
    else if (a === '--machine') out.machine = argv[++i];
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--skip-vdj-check') out.skipVdjCheck = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return out;
}

// ---------- locations ----------
function defaultUsbRoot() {
  // Script lives at <USB>/DJLinkSync/usb-link-sync.mjs
  return path.resolve(HERE, '..');
}

function defaultVdjFolder() {
  const candidates = [];
  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, 'VirtualDJ'));
    candidates.push(path.join(os.homedir(), 'AppData', 'Local', 'VirtualDJ'));
    candidates.push(path.join(os.homedir(), 'Documents', 'VirtualDJ'));
  } else if (process.platform === 'darwin') {
    candidates.push(path.join(os.homedir(), 'Library', 'Application Support', 'VirtualDJ'));
    candidates.push(path.join(os.homedir(), 'Documents', 'VirtualDJ'));
  } else {
    candidates.push(path.join(os.homedir(), 'Documents', 'VirtualDJ'));
  }
  return candidates.find((d) => fs.existsSync(path.join(d, 'extra.db'))) ?? candidates[0];
}

function isVirtualDjRunning() {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq virtualdj.exe', '/NH'], { encoding: 'utf8' });
      return /virtualdj\.exe/i.test(out);
    }
    execFileSync('pgrep', ['-x', 'VirtualDJ'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// ---------- path portability ----------
const norm = (p) => String(p ?? '').replace(/\\/g, '/');

function toPortable(file, usbRoot) {
  if (!file || file.startsWith('netsearch://')) return null;
  const f = norm(file);
  const root = norm(usbRoot).replace(/\/+$/, '') + '/';
  const caseInsensitive = /^[A-Za-z]:\//.test(root) || process.platform !== 'linux';
  const hit = caseInsensitive ? f.toLowerCase().startsWith(root.toLowerCase()) : f.startsWith(root);
  return hit ? USB_PREFIX + f.slice(root.length) : null;
}

function fromPortable(portable, usbRoot) {
  const rel = portable.slice(USB_PREFIX.length);
  const joined = norm(usbRoot).replace(/\/+$/, '') + '/' + rel;
  return process.platform === 'win32' ? joined.replace(/\//g, '\\') : joined;
}

const sameFile = (a, b) =>
  process.platform === 'linux' ? norm(a) === norm(b) : norm(a).toLowerCase() === norm(b).toLowerCase();

// ---------- sqlite helpers (always BigInt for sids) ----------
function all(db, sql, ...params) {
  const st = db.prepare(sql);
  st.setReadBigInts(true);
  return st.all(...params);
}
function columns(db, table) {
  return all(db, `PRAGMA table_info("${table}")`).map((r) => r.name);
}
function hasTable(db, table) {
  return all(db, `SELECT name FROM sqlite_master WHERE type='table' AND name=?`, table).length > 0;
}
const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

// ---------- USB store ----------
function openStore(storePath) {
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  const db = new DatabaseSync(storePath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS tracks (
      sid           INTEGER PRIMARY KEY,
      file          TEXT,
      portable_file TEXT,
      filesize      INTEGER,
      artist        TEXT,
      title         TEXT,
      remix         TEXT,
      seen_on       TEXT
    );
    CREATE TABLE IF NOT EXISTS pairs (
      sid1     INTEGER NOT NULL,
      sid2     INTEGER NOT NULL,
      added_by TEXT,
      added_at TEXT,
      PRIMARY KEY (sid1, sid2)
    );
  `);
  return db;
}

// ---------- local extra.db ----------
function readLocal(db) {
  const tracks = hasTable(db, 'track_data') ? all(db, 'SELECT * FROM track_data') : [];
  const pairs = hasTable(db, 'related_tracks') ? all(db, 'SELECT sid1, sid2 FROM related_tracks') : [];
  return { tracks, pairs };
}

function backupLocal(extraDb, backupDir) {
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(backupDir, `extra-${stamp}.db`);
  fs.copyFileSync(extraDb, dest);
  const old = fs
    .readdirSync(backupDir)
    .filter((n) => /^extra-.*\.db$/.test(n))
    .sort()
    .reverse()
    .slice(KEEP_BACKUPS);
  for (const n of old) fs.rmSync(path.join(backupDir, n), { force: true });
  return dest;
}

// ---------- main sync ----------
export function sync({ usbRoot, vdjFolder, machine, dryRun = false, log = console.log }) {
  const extraDb = path.join(vdjFolder, 'extra.db');
  if (!fs.existsSync(extraDb)) throw new Error(`No extra.db found in ${vdjFolder}`);
  const storeDir = path.join(usbRoot, 'DJLinkSync');
  fs.mkdirSync(storeDir, { recursive: true });
  const releaseLock = takeLock(path.join(storeDir, 'sync.lock'));
  try {
    return syncLocked({ usbRoot, vdjFolder, machine, dryRun, log, extraDb, storeDir });
  } finally {
    releaseLock();
  }
}

/** Only one sync at a time per USB (the watcher and a manual run can overlap). */
function takeLock(lockPath) {
  try {
    const fd = fs.openSync(lockPath, 'wx');
    fs.writeSync(fd, String(process.pid));
    fs.closeSync(fd);
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    const ageMs = Date.now() - fs.statSync(lockPath).mtimeMs;
    if (ageMs < 3 * 60 * 1000) {
      const e = new Error('Another sync is already running for this USB.');
      e.code = 'ELOCKED';
      throw e;
    }
    fs.writeFileSync(lockPath, String(process.pid)); // stale lock from a crashed run
  }
  return () => fs.rmSync(lockPath, { force: true });
}

function syncLocked({ usbRoot, vdjFolder, machine, dryRun, log, extraDb, storeDir }) {
  const store = openStore(path.join(storeDir, 'links.db'));
  const now = new Date().toISOString();

  let backup = null;
  if (!dryRun) backup = backupLocal(extraDb, path.join(storeDir, 'backups', machine));

  const local = new DatabaseSync(extraDb);
  const report = { machine, toUsb: { tracks: 0, links: 0 }, toComputer: { tracks: 0, links: 0 }, remapped: 0, needsCheck: [] };

  try {
    const { tracks: localTracks, pairs: localPairs } = readLocal(local);
    const localBySid = new Map(localTracks.map((t) => [t.sid, t]));

    // ---- 1. computer -> USB ----
    const storeTracks = new Map(all(store, 'SELECT * FROM tracks').map((t) => [t.sid, t]));
    const storePairs = new Set(all(store, 'SELECT sid1, sid2 FROM pairs').map((p) => pairKey(p.sid1, p.sid2)));
    const insTrack = store.prepare(
      `INSERT INTO tracks (sid, file, portable_file, filesize, artist, title, remix, seen_on)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(sid) DO UPDATE SET
         portable_file = COALESCE(tracks.portable_file, excluded.portable_file),
         artist = COALESCE(NULLIF(tracks.artist, ''), excluded.artist),
         title  = COALESCE(NULLIF(tracks.title, ''),  excluded.title)`
    );
    const insPair = store.prepare(`INSERT OR IGNORE INTO pairs (sid1, sid2, added_by, added_at) VALUES (?, ?, ?, ?)`);

    // A file on the USB gets a different sid on each computer. The USB store
    // keeps ONE sid per USB file (the first one it saw); local sids are
    // translated to it so the same link is never stored twice.
    const storeByPortable = new Map();
    for (const t of storeTracks.values())
      if (t.portable_file && !storeByPortable.has(t.portable_file)) storeByPortable.set(t.portable_file, t.sid);
    const toStoreSid = new Map();

    store.exec('BEGIN');
    for (const t of localTracks) {
      const portable = toPortable(t.file, usbRoot);
      const known = portable ? storeByPortable.get(portable) : undefined;
      if (known !== undefined && known !== t.sid) {
        toStoreSid.set(t.sid, known);
        continue;
      }
      if (portable) storeByPortable.set(portable, t.sid);
      if (!storeTracks.has(t.sid)) report.toUsb.tracks++;
      if (!dryRun)
        insTrack.run(t.sid, t.file ?? null, portable, t.filesize ?? null,
          t.artist ?? null, t.title ?? null, t.remix ?? null, machine);
    }
    for (const p of localPairs) {
      const s1 = toStoreSid.get(p.sid1) ?? p.sid1;
      const s2 = toStoreSid.get(p.sid2) ?? p.sid2;
      const k = pairKey(s1, s2);
      if (storePairs.has(k)) continue;
      storePairs.add(k);
      report.toUsb.links++;
      const [a, b] = s1 < s2 ? [s1, s2] : [s2, s1];
      if (!dryRun) insPair.run(a, b, machine, now);
    }
    store.exec(dryRun ? 'ROLLBACK' : 'COMMIT');

    // ---- 2. USB -> computer ----
    const usbTracks = new Map(all(store, 'SELECT * FROM tracks').map((t) => [t.sid, t]));
    // In a dry run the store wasn't written; merge in what would have been.
    for (const t of localTracks) if (!usbTracks.has(t.sid)) usbTracks.set(t.sid, t);

    const trackCols = new Set(columns(local, 'track_data'));
    const localPairKeys = new Set(localPairs.map((p) => pairKey(p.sid1, p.sid2)));

    // Map a USB-store sid to the sid this computer should use.
    const resolveSid = (sid) => {
      if (localBySid.has(sid)) return { sid };
      const t = usbTracks.get(sid);
      if (!t) return null;
      if (t.portable_file) {
        const here = fromPortable(t.portable_file, usbRoot);
        const match = localTracks.find((lt) => sameFile(lt.file, here));
        if (match) {
          remappedSids.add(sid);
          return { sid: match.sid };
        }
        // VirtualDJ never linked this USB file on this computer. Add it with
        // the current path; flag it so it can be checked once in VirtualDJ.
        return { sid, insert: { ...t, file: here }, check: here };
      }
      return { sid, insert: t };
    };

    const cols = ['sid', 'file', 'filesize', 'artist', 'title', 'remix'].filter((c) => trackCols.has(c));
    const insLocalTrack = local.prepare(
      `INSERT OR IGNORE INTO track_data (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
    );
    const insLocalPair = local.prepare(`INSERT INTO related_tracks (sid1, sid2) VALUES (?, ?)`);
    const inserted = new Set();
    const remappedSids = new Set();

    local.exec('BEGIN');
    for (const p of all(store, 'SELECT sid1, sid2 FROM pairs').concat(dryRun ? localPairs : [])) {
      const a = resolveSid(p.sid1);
      const b = resolveSid(p.sid2);
      if (!a || !b) continue;
      const k = pairKey(a.sid, b.sid);
      if (localPairKeys.has(k)) continue;
      for (const r of [a, b]) {
        if (r.insert && !inserted.has(r.sid)) {
          inserted.add(r.sid);
          report.toComputer.tracks++;
          if (r.check) report.needsCheck.push(r.check);
          if (!dryRun) insLocalTrack.run(...cols.map((c) => r.insert[c] ?? null));
          localBySid.set(r.sid, r.insert);
        }
      }
      localPairKeys.add(k);
      report.toComputer.links++;
      if (!dryRun) insLocalPair.run(a.sid, b.sid);
    }
    local.exec(dryRun ? 'ROLLBACK' : 'COMMIT');
    report.remapped = remappedSids.size;
  } catch (err) {
    try { local.exec('ROLLBACK'); } catch {}
    throw err;
  } finally {
    let closeErr = null;
    try { local.close(); } catch (e) { closeErr = e; }
    try { store.close(); } catch (e) { closeErr ??= e; }
    if (closeErr) throw closeErr;
  }

  // ---- 3. Linked Tracks folder + "not downloaded" report ----
  const folderReport = updateLinkedFolder({ usbRoot, vdjFolder, extraDb, storeDir, machine, dryRun });
  report.folder = folderReport;

  const line =
    `${now} [${machine}] ${dryRun ? '(dry run) ' : ''}` +
    `computer->USB: +${report.toUsb.links} links; USB->computer: +${report.toComputer.links} links` +
    (report.remapped ? `; ${report.remapped} matched by USB path` : '') +
    (report.needsCheck.length ? `; ${report.needsCheck.length} new USB tracks to check` : '') +
    `; Linked Tracks folder +${folderReport.added.length}` +
    (folderReport.notDownloaded.length ? `; ${folderReport.notDownloaded.length} not downloaded` : '') +
    (backup ? `; backup ${path.basename(backup)}` : '');
  log(line);
  for (const f of report.needsCheck) log(`  check in VirtualDJ: ${f}`);
  for (const s of folderReport.added) log(`  added to Linked Tracks: ${s}`);
  for (const s of folderReport.notDownloaded)
    log(`  not downloaded: ${s.label} (${s.reason})` + (s.maybe ? ` - maybe the same as "${s.maybe}" on the USB` : ''));
  if (!dryRun) fs.appendFileSync(path.join(storeDir, 'sync.log'), line + '\n');
  return report;
}

// ---------- Linked Tracks folder + not-downloaded report ----------
const AUDIO_EXT = new Set(['.mp3', '.m4a', '.aac', '.wav', '.aif', '.aiff', '.flac', '.ogg', '.alac', '.mp4', '.wma']);
const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xmlUnesc = (s) =>
  String(s).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const STOP = new Set(['feat', 'ft', 'featuring', 'with', 'x', 'and', 'the', 'a', 'of', 'official', 'audio', 'video',
  'lyrics', 'lyric', 'remix', 'mp3', 'm4a', 'wav', 'flac', 'aac', 'prod', 'by', 'explicit', 'clean', 'version', 'remastered']);
/** Lowercase word list: accents folded, censored words (f***ing) dropped, $ -> s. */
const words = (s) =>
  String(s ?? '')
    .replace(/\S*\*\S*/g, ' ')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\$/g, 's')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
const coreWords = (s) => words(s).filter((w) => !STOP.has(w) && !(w.length === 1 && !/\d/.test(w)));

/** Every audio file on the USB (skips DJLinkSync and hidden/system folders). */
function scanUsbAudio(usbRoot, maxFiles = 50000) {
  const out = [];
  const stack = [usbRoot];
  while (stack.length && out.length < maxFiles) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name.startsWith('$') || e.name === 'DJLinkSync' || e.name === 'System Volume Information') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (AUDIO_EXT.has(path.extname(e.name).toLowerCase())) {
        out.push({ full, name: e.name, tokens: new Set(words(path.basename(e.name, path.extname(e.name)))) });
      }
    }
  }
  return out;
}

/**
 * Find a downloaded copy of a linked track among the USB's audio files.
 * Word order, "feat./with" credits, punctuation and extensions don't matter.
 *   match    every title word and at least one artist word are in the file name
 *   possible most title words match (shown in the report, not used in the folder)
 */
function findUsbCopy(track, usbAudio) {
  // Some tracks have artist and title swapped in their tags, so try both ways.
  const sources = [[track.title, track.artist], [track.artist, track.title]];
  const file = track.file ?? '';
  if (file && !file.startsWith('netsearch://')) {
    const base = path.basename(norm(file), path.extname(file));
    sources.push([base, '']);
  }
  const squash = (x) => words(x).join('');
  let best = null;
  for (const [titleText, artistText] of sources) {
    const title = [...new Set(coreWords(titleText))];
    // Artist names, squashed so "Speaker Knockerz" = "SpeakerKnockerz" and "F.L.Y." = "FLY".
    const artists = String(artistText ?? '')
      .split(/,|&|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b|\sx\s/i)
      .map(squash)
      .filter((a) => a.length >= 2);
    if (!title.length) continue;
    for (const f of usbAudio) {
      f.squashed ??= [...f.tokens].join('');
      const hit = (w) => f.tokens.has(w) || (w.length >= 3 && f.squashed.includes(w));
      const tHit = title.filter(hit).length / title.length;
      const aHit = artists.length ? artists.filter((a) => f.squashed.includes(a)).length / artists.length : 1;
      // A long title that matches completely ("sheck wes mo bamba") is enough even if the
      // artist field is an uploader name.
      const aOk = aHit > 0 || (tHit === 1 && title.length >= 3);
      const score = tHit * 0.75 + aHit * 0.25;
      if (!best || score > best.score || (score === best.score && aOk && !best.aOk)) {
        best = { score, tHit, aHit, aOk, full: f.full, name: f.name };
      }
    }
  }
  if (!best) return null;
  if (best.tHit === 1 && best.aOk) return { kind: 'match', ...best };
  if (best.tHit >= 0.4 && best.aHit > 0) return { kind: 'possible', ...best };
  return null;
}

function updateLinkedFolder({ usbRoot, vdjFolder, extraDb, storeDir, machine, dryRun }) {
  const result = { path: null, added: [], notDownloaded: [] };
  const db = new DatabaseSync(extraDb, { readOnly: true });
  let linked;
  try {
    linked = all(db, `SELECT * FROM track_data td WHERE EXISTS
      (SELECT 1 FROM related_tracks rt WHERE rt.sid1 = td.sid OR rt.sid2 = td.sid)`);
  } finally {
    db.close();
  }
  // Which computer each link came from (for "added on PC" messages)
  const origin = new Map();
  try {
    const store = new DatabaseSync(path.join(storeDir, 'links.db'), { readOnly: true });
    for (const t of all(store, 'SELECT sid, seen_on FROM tracks')) origin.set(t.sid, t.seen_on);
    store.close();
  } catch {}

  const usbAudio = scanUsbAudio(usbRoot);
  const playable = [];
  const seen = new Set();
  result.possible = [];
  for (const t of linked) {
    const label = [t.artist, t.title].filter(Boolean).join(' - ') || t.file;
    const from = origin.get(t.sid);
    const fromNote = from && from !== machine ? `, linked on ${from}` : '';
    const file = t.file ?? '';
    const streaming = file.startsWith('netsearch://');
    if (!streaming && file && fs.existsSync(file)) {
      playable.push(file);
      continue;
    }
    const copy = findUsbCopy(t, usbAudio);
    if (process.env.DJLINKSYNC_DEBUG && copy) console.log(`  [${copy.kind}] ${label}  ->  ${copy.name}`);
    if (copy?.kind === 'match') {
      playable.push(copy.full);
      continue;
    }
    if (streaming) playable.push(file);
    const key = label.toLowerCase();
    if (seen.has(key)) continue; // same song linked more than once
    seen.add(key);
    const reason = streaming ? `streaming only${fromNote}` : `file not on this computer or the USB${fromNote}`;
    result.notDownloaded.push({ label, reason, file, maybe: copy?.kind === 'possible' ? copy.name : null });
  }

  // Add anything missing to <VDJ>/Folders/Linked Tracks.vdjfolder, keeping existing entries.
  const folderPath = path.join(vdjFolder, 'Folders', 'Linked Tracks.vdjfolder');
  result.path = folderPath;
  let xml = fs.existsSync(folderPath)
    ? fs.readFileSync(folderPath, 'utf8')
    : '<?xml version="1.0" encoding="UTF-8"?>\n<VirtualFolder noDuplicates="false" name="Linked Tracks">\n</VirtualFolder>\n';
  const present = new Set([...xml.matchAll(/<song\b[^>]*\bpath="([^"]*)"/gi)].map((m) => norm(xmlUnesc(m[1])).toLowerCase()));
  const toAdd = [...new Set(playable)].filter((p) => !present.has(norm(p).toLowerCase()));
  result.added = toAdd;

  if (!dryRun && toAdd.length) {
    const lines = toAdd.map((p) => ` <song path="${xmlEsc(p)}" />`).join('\n') + '\n';
    if (/<\/VirtualFolder>/i.test(xml)) xml = xml.replace(/<\/VirtualFolder>/i, `${lines}</VirtualFolder>`);
    else xml = xml.replace(/<VirtualFolder\b([^>]*)\/>/i, `<VirtualFolder$1>\n${lines}</VirtualFolder>`);
    fs.mkdirSync(path.dirname(folderPath), { recursive: true });
    if (fs.existsSync(folderPath)) {
      const bdir = path.join(storeDir, 'backups', machine);
      fs.mkdirSync(bdir, { recursive: true });
      fs.copyFileSync(folderPath, path.join(bdir, 'Linked Tracks.vdjfolder.bak'));
    }
    const tmp = folderPath + '.tmp';
    fs.writeFileSync(tmp, xml);
    fs.renameSync(tmp, folderPath);
  }

  // Readable list on the USB, one per computer
  if (!dryRun) {
    const listPath = path.join(storeDir, `not-downloaded-${machine}.txt`);
    const body = result.notDownloaded.length
      ? `Linked songs this computer (${machine}) can't play offline, as of ${new Date().toLocaleString()}:\n\n` +
        result.notDownloaded.map((s) => `- ${s.label}  [${s.reason}]` + (s.maybe ? `\n    maybe the same as: ${s.maybe}` : '')).join('\n') + '\n'
      : `Every linked song is downloaded on ${machine}.\n`;
    fs.writeFileSync(listPath, body);
  }
  return result;
}

// ---------- CLI ----------
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const usbRoot = path.resolve(args.usb ?? defaultUsbRoot());
    const vdjFolder = path.resolve(args.vdj ?? defaultVdjFolder());
    const machine = (args.machine ?? os.hostname()).replace(/[^\w.-]/g, '_');
    if (!args.skipVdjCheck && isVirtualDjRunning()) {
      console.error('VirtualDJ is open. Close it first; it overwrites extra.db when it quits.');
      process.exit(3);
    }
    sync({ usbRoot, vdjFolder, machine, dryRun: args.dryRun });
  } catch (err) {
    if (err.code === 'ELOCKED') {
      console.log(err.message);
      process.exit(4);
    }
    console.error(`usb-link-sync failed: ${err.message}`);
    process.exit(1);
  }
}
