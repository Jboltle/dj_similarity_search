/**
 * Tiny SQLite layer that works on any Node.js 18+.
 *
 * Uses the built-in node:sqlite when this Node has it (22.13+). Otherwise it
 * falls back to sql.js (SQLite compiled to WebAssembly, vendored next to this
 * file in vendor/), which loads the database file into memory and writes it
 * back when the connection is closed.
 *
 * Only the small API usb-link-sync uses is provided:
 *   new DatabaseSync(file, { readOnly })
 *   db.exec(sql) / db.prepare(sql) / db.close()
 *   stmt.setReadBigInts(true) / stmt.all(...params) / stmt.run(...params)
 * Integers are always read as BigInt in the fallback (VirtualDJ sids are 64-bit).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

let native = null;
try {
  // Avoid the "experimental" warning on stderr where possible.
  process.removeAllListeners('warning');
  if (process.env.DJLINKSYNC_FORCE_SQLJS) throw new Error('forced');
  native = (await import('node:sqlite')).DatabaseSync;
} catch {
  native = null;
}

let SQL = null;
async function loadSqlJs() {
  const require = createRequire(import.meta.url);
  const initSqlJs = require(path.join(HERE, 'vendor', 'sql-wasm.cjs'));
  return initSqlJs({ locateFile: (f) => path.join(HERE, 'vendor', f) });
}
if (!native) SQL = await loadSqlJs();

export const usingNative = Boolean(native);

/**
 * Replace a file's contents as safely as Windows allows: write a temp file,
 * rename it over the original (retrying while another program briefly holds
 * it), and if renaming is still refused, copy the bytes into the file instead.
 */
function writeReplacing(file, data) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, data);
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmp, file);
        return;
      } catch (err) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(err.code) || attempt >= 4) break;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250 * (attempt + 1));
      }
    }
    // Rename refused (file held open without delete-sharing): overwrite in place.
    fs.copyFileSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

class FallbackStatement {
  constructor(db, sql) {
    this.db = db;
    this.sql = sql;
  }
  setReadBigInts() {}
  all(...params) {
    const stmt = this.db.raw.prepare(this.sql);
    try {
      if (params.length) stmt.bind(params);
      const rows = [];
      while (stmt.step()) {
        const row = stmt.getAsObject(null, { useBigInt: true });
        rows.push(row);
      }
      return rows;
    } finally {
      stmt.free();
    }
  }
  run(...params) {
    const stmt = this.db.raw.prepare(this.sql);
    try {
      stmt.run(params);
    } finally {
      stmt.free();
    }
    this.db.dirty = true;
  }
}

class FallbackDatabase {
  constructor(file, opts = {}) {
    this.file = file;
    this.readOnly = Boolean(opts.readOnly);
    const wal = `${file}-wal`;
    if (fs.existsSync(wal) && fs.statSync(wal).size > 0) {
      throw new Error(`${path.basename(file)} has unsaved changes in ${path.basename(wal)}. Open and close VirtualDJ once, then try again.`);
    }
    const bytes = fs.existsSync(file) ? fs.readFileSync(file) : null;
    if (!bytes && this.readOnly) throw new Error(`Database not found: ${file}`);
    this.raw = new SQL.Database(bytes ?? undefined);
    this.dirty = !bytes;
  }
  exec(sql) {
    const word = (sql.trim().split(/\s+/)[0] || '').toUpperCase();
    if (word === 'BEGIN') this.dirtyBefore = this.dirty;
    this.raw.exec(sql);
    if (word === 'ROLLBACK') this.dirty = this.dirtyBefore ?? this.dirty;
    else if (word !== 'BEGIN' && word !== 'SELECT' && word !== 'PRAGMA') this.dirty = true;
  }
  prepare(sql) {
    return new FallbackStatement(this, sql);
  }
  close() {
    if (!this.readOnly && this.dirty) {
      const data = this.raw.export();
      writeReplacing(this.file, data);
      // A stale write-ahead log would override what we just wrote.
      for (const ext of ['-wal', '-shm']) fs.rmSync(this.file + ext, { force: true });
    }
    this.raw.close();
  }
}

export const DatabaseSync = native ?? FallbackDatabase;
