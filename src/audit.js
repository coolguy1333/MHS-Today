'use strict';
// The audit log: who did what, and when, so the owners can let the school or district look into
// something if they need to (MHS Today is independent, not run by the school). Kept (never rotated)
// in $DATA_DIR/audit.log, one JSON object per line, in the order things happened; the only entries
// ever removed are ones about an account that has since been deleted, once they are old enough
// (prune(), AUDIT_KEEP_DELETED_DAYS, a year by default):
//   { at, action, actor: { id, name, email } | null, target, detail, ip }
// It lives next to db.json, so the server's backups of the data folder include it; it is not part of
// the in-app backup download. Only owners (ADMIN_EMAILS) can read or download it, and every look at it
// is recorded in it too (src/app.js).
//
// Encrypted at rest when AUDIT_KEY_FILE is set: each line is then "enc1:" + base64(nonce | tag |
// AES-256-GCM of the JSON), sealed with a 256-bit key kept in its own file OUTSIDE the data folder, so
// a copy of the data folder (or of its backups) alone can't be read. loadAuditKey() makes the key on
// first start. A log written before the key was set is converted once, when it is opened.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');

const CHUNK = 64 * 1024;
const ENC = 'enc1:';
const AAD = Buffer.from('mhs-today-audit-v1');

// The key from AUDIT_KEY_FILE (64 hex characters), made there (readable only by this user) if the file
// doesn't exist yet. Refuses a key inside the data folder: it must not travel with the data it locks.
function loadAuditKey(keyFile, dataDir, log = () => {}) {
  if (!keyFile) return null;
  const abs = path.resolve(keyFile);
  const data = path.resolve(dataDir);
  if (abs === data || abs.startsWith(data + path.sep)) throw new Error(`AUDIT_KEY_FILE (${abs}) must be outside DATA_DIR (${data}), so a copy of the data can't be read with it`);
  let text;
  try { text = fs.readFileSync(abs, 'utf8').trim(); } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(`Can't read AUDIT_KEY_FILE (${abs}): ${e.message}`);
    fs.mkdirSync(path.dirname(abs), { recursive: true, mode: 0o700 });
    text = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(abs, text + '\n', { mode: 0o600, flag: 'wx' });
    log(`Activity log key created in ${abs}. Keep an offline copy: the activity log can't be read without it.`);
  }
  if (!/^[0-9a-f]{64}$/i.test(text)) throw new Error(`AUDIT_KEY_FILE (${abs}) must hold 64 hex characters (a 256-bit key)`);
  try { if (fs.statSync(abs).mode & 0o077) log(`Warning: ${abs} can be read by other users; run chmod 600 on it`); } catch { /* checked above */ }
  return Buffer.from(text, 'hex');
}

function openAudit(dataDir, log = () => {}, { key = null } = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'audit.log');
  if (key && key.length !== 32) throw new Error('The activity log key must be 32 bytes');
  const seal = (json) => {
    if (!key) return json;
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    c.setAAD(AAD);
    const body = Buffer.concat([c.update(json, 'utf8'), c.final()]);
    return ENC + Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
  };
  // One stored line back to its JSON text (null: damaged, or sealed with another key).
  const open = (line) => {
    if (!line.startsWith(ENC)) return line;
    if (!key) return null;
    try {
      const raw = Buffer.from(line.slice(ENC.length), 'base64');
      const d = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
      d.setAAD(AAD);
      d.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
    } catch { return null; }
  };
  // a log from before the key was set: seal every plain line, once (temp file + rename)
  if (key) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const lines = text.split('\n').filter((l) => l.trim());
    const plain = lines.filter((l) => !l.startsWith(ENC)).length;
    if (plain) {
      const tmp = `${file}.seal`;
      fs.writeFileSync(tmp, lines.map((l) => (l.startsWith(ENC) ? l : seal(l.trim()))).join('\n') + '\n', { mode: 0o600 });
      fs.renameSync(tmp, file);
      log(`Activity log: ${plain} entries from before encryption were encrypted`);
    }
  }
  let fd = fs.openSync(file, 'a', 0o600);
  let held = null; // while prune() rewrites the file, new entries wait here (then go at the end)

  function record(action, { actor = null, target = null, detail = null, ip = null } = {}) {
    const entry = { at: new Date(Date.now()).toISOString(), action, actor, target, detail, ip };
    const line = seal(JSON.stringify(entry)) + '\n';
    if (held) { held.push(line); return; }
    try {
      if (fd === null) fd = fs.openSync(file, 'a', 0o600); // something happened after close(): still keep it
      fs.writeSync(fd, line);
    } catch (e) { log(`Audit log write failed: ${e.message}`); }
  }

  // Newest first, starting before byte offset `before` (the `next` of the previous page). Reads the
  // file backwards a chunk at a time, so memory stays small however big it grows. `keep(entry)` picks
  // entries; `done(entry)` stops the search (entries are in time order, so a "from" date can stop it).
  function page({ before = null, limit = 100, q = '', keep = null, done = null } = {}) {
    const needle = String(q || '').toLowerCase();
    const rfd = fs.openSync(file, 'r');
    try {
      let end = fs.fstatSync(rfd).size;
      if (Number.isSafeInteger(before) && before >= 0 && before < end) end = before;
      const entries = [];
      let tail = Buffer.alloc(0); // the start of a line whose beginning is in an earlier chunk
      let pos = end;
      let stopped = false;
      while (pos > 0 && entries.length < limit && !stopped) {
        const start = Math.max(0, pos - CHUNK);
        const buf = Buffer.alloc(pos - start);
        fs.readSync(rfd, buf, 0, buf.length, start);
        let data = Buffer.concat([buf, tail]);
        let cut = data.length;
        // walk the complete lines in this chunk from the end
        for (let i = data.length - 1; i >= -1 && entries.length < limit; i--) {
          if (i >= 0 && data[i] !== 10) continue;
          if (i < 0 && start > 0) break; // the first line may continue in the previous chunk
          const lineStart = i + 1;
          const stored = data.subarray(lineStart, cut).toString('utf8').trim();
          cut = i;
          if (!stored) continue;
          const line = open(stored);
          if (line === null) continue; // damaged
          if (needle && !line.toLowerCase().includes(needle)) continue;
          let e;
          try { e = JSON.parse(line); } catch { continue; } // a damaged line is skipped
          if (done && done(e)) { pos = 0; tail = Buffer.alloc(0); stopped = true; break; }
          if (!keep || keep(e)) entries.push({ ...e, pos: start + lineStart });
        }
        if (stopped) break;
        tail = data.subarray(0, Math.max(cut, 0));
        if (entries.length >= limit) { pos = start + Math.max(cut, 0); break; }
        pos = start;
      }
      const next = entries.length >= limit && entries[entries.length - 1].pos > 0 ? entries[entries.length - 1].pos : null;
      return { entries, next };
    } finally {
      fs.closeSync(rfd);
    }
  }

  const csvCell = (v) => {
    const s = v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
    return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""')}"` : s;
  };
  // The whole log, oldest first, as JSON lines or as a spreadsheet (CSV), streamed (opened, for the
  // owner who asked). Resolves when sent.
  function download(res, format) {
    const done = new Promise((resolve) => res.on('close', resolve));
    const day = new Date(Date.now()).toISOString().slice(0, 10);
    const csv = format === 'csv';
    res.writeHead(200, csv
      ? { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="mhs-today-audit-${day}.csv"`, 'Cache-Control': 'no-store' }
      : { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Content-Disposition': `attachment; filename="mhs-today-audit-${day}.jsonl"`, 'Cache-Control': 'no-store' });
    if (csv) res.write('\ufefftime,action,by,by email,target,detail,ip\r\n');
    let rest = '';
    const rows = (lines) => {
      const out = [];
      for (const stored of lines) {
        if (!stored.trim()) continue;
        const line = open(stored.trim());
        if (line === null) continue;
        if (!csv) { out.push(line + '\n'); continue; }
        let e;
        try { e = JSON.parse(line); } catch { continue; }
        out.push([e.at, e.action, e.actor && e.actor.name, e.actor && e.actor.email, e.target, e.detail, e.ip].map(csvCell).join(',') + '\r\n');
      }
      return out.join('');
    };
    const stream = fs.createReadStream(file, { encoding: 'utf8' });
    stream.on('data', (chunk) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      const text = rows(lines);
      if (text && !res.write(text)) { stream.pause(); res.once('drain', () => stream.resume()); }
    });
    stream.on('end', () => res.end(rows([rest])));
    stream.on('error', () => res.destroy());
    return done;
  }

  // Removes entries older than `before` (ms) that are about a deleted account: one it did (`actor`),
  // or an admin's action on that person (`about(entry)` gives the person's id, or null). `gone(id)`
  // says whether an account no longer exists. Everything else stays, in order. Resolves to the number
  // of entries removed.
  async function prune({ before, gone, about = () => null }) {
    if (held) return 0; // already pruning
    held = [];
    const tmp = `${file}.prune`;
    let removed = 0;
    try {
      const out = fs.createWriteStream(tmp, { mode: 0o600 });
      // Without a listener a write error (disk full, folder gone at shutdown) is an uncaught exception.
      let outError = null;
      out.on('error', (e) => { outError = outError || e; });
      const lines = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
      for await (const line of lines) {
        if (!line.trim()) continue;
        let drop = false;
        try {
          const e = JSON.parse(open(line.trim()));
          if (Date.parse(e.at) < before) {
            const actorId = e.actor && typeof e.actor.id === 'string' ? e.actor.id : null;
            const subject = about(e);
            drop = (!!actorId && gone(actorId)) || (typeof subject === 'string' && gone(subject));
          }
        } catch { /* a damaged line stays as it is */ }
        if (drop) { removed++; continue; }
        if (outError) throw outError;
        if (!out.write(line + '\n')) {
          await new Promise((ok, no) => { out.once('drain', ok); out.once('error', no); });
        }
      }
      await new Promise((ok, no) => out.end((e) => (e || outError ? no(e || outError) : ok())));
      if (removed) {
        if (fd !== null) { fs.closeSync(fd); fd = null; }
        fs.renameSync(tmp, file);
        fd = fs.openSync(file, 'a', 0o600);
      } else fs.rmSync(tmp, { force: true });
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      log(`Audit log tidy-up failed: ${e.message}`);
      removed = 0;
    } finally {
      const waiting = held;
      held = null;
      for (const line of waiting) {
        try { if (fd === null) fd = fs.openSync(file, 'a', 0o600); fs.writeSync(fd, line); } catch (e) { log(`Audit log write failed: ${e.message}`); }
      }
    }
    return removed;
  }

  function close() {
    if (fd !== null) { fs.closeSync(fd); fd = null; }
  }
  return { record, page, download, prune, file, close, encrypted: !!key };
}

module.exports = { openAudit, loadAuditKey };
