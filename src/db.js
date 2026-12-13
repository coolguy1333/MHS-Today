'use strict';
// One JSON file, $DATA_DIR/db.json, written atomically (temp file + rename) so a
// crash or a backup taken mid-write never sees a half-written file. Daily
// snapshots go to $DATA_DIR/backups/ (WebManager's /data backups include them).
const fs = require('node:fs');
const path = require('node:path');

const VERSION = 2;
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

function emptyState() {
  return {
    version: VERSION,
    users: {},     // id -> { id, sub, email, name, created, lastLogin, classes, friends: [ids], friendCode, shareSchedule, verified }
    sessions: {},  // sha256(token) -> { userId, expires }
    events: [],    // { id, title, date, time, description, by (user id), created }
    calendar: { anchorDate: null, anchorLetter: 'A', letterFixes: [], noSchool: {}, types: {}, weekdayTypes: {}, customTypes: {} },
    links: null,   // [{ id, title, url, category, description }]; null = not set up yet (the app adds defaults)
    groups: [],    // see src/groups.js
    tools: null,   // see src/tools.js; null = not set up yet
    toolSuggestions: [],
    announcements: [], countdowns: [], blockedWords: [], // see src/notices.js
    studySessions: [], // see src/study.js
    feedback: [],      // see src/feedback.js
    reports: [],       // see src/reports.js
    classEvents: [],   // see src/classevents.js
    plans: [],         // teachers' lesson plans: src/plans.js
    planTemplates: [], // teachers' saved day/week plan templates: src/plans.js
    planCourses: [], planLessons: [], // linked sections and their shared lessons: src/plans.js
    planTrash: [], planUndo: [], // recently deleted plans, and each teacher's undo history: src/plans.js
    planDaysOff: [],   // a teacher's own days off (sub day, field trip): src/plans.js
    planCounts: {},    // lesson numbers of plans already removed, per class: src/plans.js
    shares: [],        // public read-only links: src/shares.js
    todos: [],         // each student's own to-do list: src/todos.js
    school: { graduation: null, graduated: null }, // graduation day (src/app.js: graduate())
    vapid: null,       // push notification keys (src/push.js); made on first start
    sentReminders: {}  // reminder key -> expiry, so each reminder goes out once
  };
}

function openDb(dataDir, log = () => {}) {
  const backupDir = path.join(dataDir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const file = path.join(dataDir, 'db.json');

  let raw = null;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }

  const state = emptyState();
  if (raw !== null) {
    let parsed;
    try { parsed = JSON.parse(raw); } catch (e) {
      // Refuse to start (and later overwrite) a damaged file.
      throw new Error(`${file} is not valid JSON (${e.message}). Copy a snapshot from ${backupDir} over it, or delete it to start empty.`);
    }
    if (!isObj(parsed)) throw new Error(`${file} has an unexpected format.`);
    if (parsed.version === VERSION) {
      for (const k of ['users', 'sessions', 'calendar', 'vapid', 'sentReminders', 'school', 'planCounts']) if (isObj(parsed[k])) state[k] = parsed[k];
      for (const k of ['events', 'links', 'groups', 'tools', 'toolSuggestions', 'announcements', 'countdowns', 'blockedWords', 'studySessions', 'feedback', 'reports', 'classEvents', 'plans', 'planTemplates', 'planCourses', 'planLessons', 'planTrash', 'planUndo', 'planDaysOff', 'shares', 'todos']) {
        if (Array.isArray(parsed[k])) state[k] = parsed[k];
      }
    } else if (parsed.version > VERSION) {
      throw new Error(`${file} was written by a newer version of this app (format ${parsed.version}).`);
    } else {
      // The first release kept passwords in db.json; it can't be migrated to Google sign-in.
      const old = path.join(backupDir, `db.old-format-${Date.now()}.json`);
      fs.writeFileSync(old, raw, { mode: 0o600 });
      log(`Old data format found. Archived to ${old}; starting with an empty database.`);
    }
  }

  let timer = null;
  let dirty = false;
  let failedSince = 0; // when saving started failing (0 = saving works)

  function writeAtomic(target, text) {
    const tmp = target + '.tmp';
    const fd = fs.openSync(tmp, 'w', 0o600);
    try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, target);
  }

  function flush() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!dirty) return true;
    try {
      writeAtomic(file, JSON.stringify(state));
      dirty = false;
      if (failedSince) log('Saving data works again.');
      failedSince = 0;
      return true;
    } catch (e) {
      if (!failedSince) failedSince = Date.now();
      log(`Could not save data: ${e.message} (will retry)`);
      timer = setTimeout(flush, 5000);
      timer.unref();
      return false;
    }
  }
  function save() {
    dirty = true;
    if (!timer) { timer = setTimeout(flush, 200); timer.unref(); }
  }

  // Snapshots never contain login sessions.
  const snapshotText = () => JSON.stringify({ ...state, sessions: {} });
  function prune(prefix, keep) {
    const names = fs.readdirSync(backupDir).filter((n) => n.startsWith(prefix + '-') && n.endsWith('.json')).sort();
    for (const n of names.slice(0, Math.max(0, names.length - keep))) fs.rmSync(path.join(backupDir, n), { force: true });
  }
  // prefix 'db' keeps 7 (one per day); 'before-restore' keeps the last 3.
  function snapshot(prefix = 'db') {
    const now = new Date().toISOString();
    const stamp = prefix === 'db' ? now.slice(0, 10) : now.replace(/[:.]/g, '-');
    const name = `${prefix}-${stamp}.json`;
    writeAtomic(path.join(backupDir, name), snapshotText());
    prune(prefix, prefix === 'db' ? 7 : 3);
    return name;
  }
  function dailySnapshot() {
    const name = `db-${new Date().toISOString().slice(0, 10)}.json`;
    if (!fs.existsSync(path.join(backupDir, name))) return snapshot('db');
    return null;
  }
  function lastSnapshot() {
    const names = fs.readdirSync(backupDir).filter((n) => n.startsWith('db-') && n.endsWith('.json')).sort();
    return names.length ? names[names.length - 1] : null;
  }
  function close() { flush(); }
  // true once saving has been failing for a minute (a full disk, a read-only volume): the health check reports it
  const failing = () => failedSince > 0 && Date.now() - failedSince > 60e3;

  return { state, save, flush, snapshot, dailySnapshot, lastSnapshot, close, failing, file, backupDir };
}

module.exports = { openDb, emptyState, VERSION };
