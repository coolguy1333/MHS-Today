'use strict';
// The audit log: what gets recorded, who can read it, paging through a big file, downloads.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openAudit } = require('../src/audit');
const cal = require('../public/js/calendar.js');
const { startApp, closeAll, user } = require('./helpers');
const { startMockGoogle } = require('./mock-google');

let mock;
test.before(async () => { mock = await startMockGoogle(); });
test.after(async () => { await mock.close(); });
test.afterEach(closeAll);

async function as(ctx, n, extra) {
  const c = ctx.client();
  assert.equal((await c.signIn(mock, user(n, extra))).status, 302);
  return c;
}
const owner = (ctx) => as(ctx, 99, { email: 'admin@school.test', given_name: 'Ada' });

test('audit file: newest first, search, paging across chunk boundaries, survives reopening', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-'));
  try {
    let a = openAudit(dir);
    for (let i = 0; i < 3000; i++) a.record(i % 100 === 0 ? 'special' : 'POST /api/x', { actor: { id: 'u', name: `Person ${i}`, email: 'p@x' }, detail: { i, pad: 'x'.repeat(i % 37) } });
    a.close();
    a = openAudit(dir); // appending to the same file after a restart
    a.record('after restart');
    const first = a.page({ limit: 100 });
    assert.equal(first.entries[0].action, 'after restart');
    assert.equal(first.entries[1].detail.i, 2999);
    assert.equal(first.entries.length, 100);
    // walk every page: each entry exactly once, newest to oldest
    const seen = [];
    for (let p = first; ; p = a.page({ before: p.next, limit: 100 })) {
      seen.push(...p.entries.filter((e) => e.detail).map((e) => e.detail.i));
      if (p.next === null) break;
    }
    assert.equal(seen.length, 3000);
    assert.deepEqual(seen, [...Array(3000).keys()].reverse());
    const found = a.page({ q: 'SPECIAL', limit: 100 });
    assert.deepEqual(found.entries.map((e) => e.detail.i), [2900, 2800, 2700, 2600, 2500, 2400, 2300, 2200, 2100, 2000, 1900, 1800, 1700, 1600, 1500, 1400, 1300, 1200, 1100, 1000, 900, 800, 700, 600, 500, 400, 300, 200, 100, 0]);
    assert.equal(found.next, null);
    assert.equal(fs.statSync(a.file).mode & 0o077, 0, 'private to the app');
    a.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('audit: sign-ins, changes and refused admin attempts are recorded; owners read and download it', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const kid = await as(ctx, 1, { given_name: 'Kim' });
  const helper = await as(ctx, 2, { given_name: 'Hal' });
  await boss.put(`/api/admin/users/${(await helper.me()).id}`, { admin: true }); // an admin, but not an owner
  await kid.put('/api/me', { bio: 'I like robots' });
  await kid.post('/api/events', { title: 'Study group', date: new Date(Date.now() + 86400e3).toISOString().slice(0, 10), visibility: 'private', invitees: [] });
  await kid.put('/api/push/prefs', { groups: false }); // not worth recording
  assert.equal((await kid.put('/api/admin/notices', { blockedWords: [] })).status, 403);
  await boss.put('/api/admin/notices', { blockedWords: ['meanword'] });

  assert.equal((await kid.get('/api/admin/audit')).status, 403);
  assert.equal((await helper.get('/api/admin/audit')).status, 403, 'admins who are not owners cannot read it');
  const log = (await boss.get('/api/admin/audit')).data;
  const actions = log.entries.map((e) => `${e.action} by ${e.actor ? e.actor.name : '-'}`);
  assert.deepEqual(actions.slice(0, 2), ['refused (not an owner) by Hal T.', 'PUT /api/admin/notices by Ada T.'], 'newest first; an admin who tried to read it is recorded');
  assert.ok(actions.includes('refused (not an admin) by Kim T.'));
  assert.ok(actions.includes('PUT /api/me by Kim T.'));
  assert.ok(actions.includes('POST /api/events by Kim T.'));
  assert.ok(actions.includes('sign-in (new account) by Kim T.'));
  assert.ok(!actions.some((a) => a.includes('/api/push')), 'push settings are not recorded');
  const notices = log.entries[1];
  assert.deepEqual(notices.detail, { blockedWords: ['meanword'] });
  assert.equal(notices.actor.email, 'admin@school.test');
  assert.equal(notices.ip, '127.0.0.1');
  assert.deepEqual((await boss.get('/api/admin/audit?q=robots')).data.entries.map((e) => e.action), ['PUT /api/me']);

  // a restore is recorded without the (huge) file
  const backup = (await boss.backup()).data;
  await boss.post('/api/admin/restore', backup);
  const recent = (await boss.get('/api/admin/audit')).data.entries.filter((e) => !/^audit log/.test(e.action));
  assert.deepEqual(recent.slice(0, 2).map((e) => [e.action, e.detail]), [['POST /api/admin/restore', null], ['backup downloaded', { encrypted: true }]]);

  // downloads: the whole log, oldest first, as a spreadsheet or JSON lines
  const csv = await boss.get('/api/admin/audit/download?format=csv');
  assert.match(csv.headers.get('content-type'), /^text\/csv/);
  assert.match(csv.headers.get('content-disposition'), /filename="mhs-today-audit-\d{4}-\d{2}-\d{2}\.csv"/);
  const rows = csv.data.replace(/^﻿/, '').trim().split('\r\n');
  assert.equal(rows[0], 'time,action,by,by email,target,detail,ip');
  assert.match(rows[1], /sign-in \(new account\),Ada T\.,admin@school\.test/);
  assert.ok(rows.some((r) => r.includes('"{""blockedWords"":[""meanword""]}"')), 'JSON details are quoted for spreadsheets');
  const jsonl = await boss.get('/api/admin/audit/download');
  assert.match(jsonl.headers.get('content-type'), /ndjson/);
  const lines = (typeof jsonl.data === 'string' ? jsonl.data : JSON.stringify(jsonl.data)).trim().split('\n');
  assert.ok(lines.length >= 10);
  assert.equal((await helper.get('/api/admin/audit/download')).status, 403);
  assert.deepEqual((await boss.get('/api/admin/audit')).data.entries.slice(0, 2).map((e) => e.action), ['refused (not an owner)', 'audit log downloaded']);

  // it is never part of the in-app backup
  assert.ok(!JSON.stringify(backup).includes('sign-in'));
});

test('audit filters: kind of action, who did it, and dates', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const kid = await as(ctx, 1, { given_name: 'Kim' });
  await kid.put('/api/me', { bio: 'robots' });
  await kid.post('/api/events', { title: 'Study group', date: new Date(Date.now() + 86400e3).toISOString().slice(0, 10), visibility: 'private', invitees: [] });
  await boss.put('/api/admin/notices', { blockedWords: ['meanword'] });
  const list = async (qs) => (await boss.get(`/api/admin/audit?${qs}`)).data.entries.map((e) => `${e.action} by ${e.actor ? e.actor.name : '-'}`);
  assert.deepEqual(await list('kind=signin'), ['sign-in (new account) by Kim T.', 'sign-in (new account) by Ada T.']);
  assert.deepEqual(await list('kind=admin'), ['audit log searched by Ada T.', 'PUT /api/admin/notices by Ada T.'], 'looking at the log is an admin action too');
  assert.deepEqual(await list('kind=events'), ['POST /api/events by Kim T.']);
  assert.deepEqual(await list('who=kim&kind=profile'), ['PUT /api/me by Kim T.', 'POST /api/me/agree by Kim T.']);
  assert.ok((await list('who=kim')).every((a) => a.endsWith('by Kim T.')));
  assert.equal((await list('kind=constructor')).length >= 5, true, 'an unknown kind means everything');
  const today = cal.schoolNow('America/Chicago').date;
  assert.ok((await list(`from=${today}&to=${today}`)).length >= 5);
  assert.deepEqual(await list(`to=${cal.addDays(today, -1)}`), [], 'nothing before today');
  assert.deepEqual(await list(`from=${cal.addDays(today, 1)}`), [], 'nothing after today');
});

test('audit prune: the data folder vanishing mid-prune is handled, not an uncaught stream error', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-gone-'));
  const a = openAudit(dir);
  a.record('POST /api/x', { actor: { id: 'gone', name: 'Old', email: 'o@x' } });
  a.close();
  // prune() opens its files asynchronously, so removing the folder now makes both opens fail
  // (as when tests or a shutdown delete the folder while the daily tidy-up runs).
  const run = a.prune({ before: Date.now() + 1000, gone: () => true });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(await run, 0);
  await new Promise((r) => setTimeout(r, 50)); // give a stray 'error' event time to surface
});

test('every look at the activity log is recorded: views, searches, filters and downloads, with what was asked', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  await boss.get('/api/admin/audit');
  await boss.get('/api/admin/audit?q=robots&kind=profile&who=kim');
  await boss.get('/api/admin/audit/download?format=csv');
  const e = (await boss.get('/api/admin/audit?kind=admin')).data.entries.filter((x) => /^audit log/.test(x.action));
  assert.deepEqual(e.map((x) => [x.action, x.detail]), [
    ['audit log downloaded', { format: 'csv' }],
    ['audit log searched', { q: 'robots', kind: 'profile', who: 'kim' }],
    ['audit log viewed', null]
  ]);
  assert.ok(e.every((x) => x.actor.email === 'admin@school.test' && x.ip === '127.0.0.1'));
});

test('activity log at rest: encrypted with the key in AUDIT_KEY_FILE (outside DATA_DIR); a plain log is converted once', async () => {
  const { loadAuditKey } = require('../src/audit');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-key-'));
  try {
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir);
    assert.throws(() => loadAuditKey(path.join(dataDir, 'audit.key'), dataDir), /outside DATA_DIR/);
    const keyFile = path.join(root, 'keys', 'audit.key');
    const logs = [];
    // a log from before encryption
    const plain = openAudit(dataDir);
    plain.record('old entry', { actor: { id: 'a', name: 'Kim T.', email: 'kim@school.test' }, ip: '10.0.0.9' });
    plain.close();
    const key = loadAuditKey(keyFile, dataDir, (m) => logs.push(m));
    assert.match(fs.readFileSync(keyFile, 'utf8'), /^[0-9a-f]{64}\n$/);
    assert.equal(fs.statSync(keyFile).mode & 0o077, 0, 'the key is readable only by the app');
    assert.ok(logs.some((m) => /Keep an offline copy/.test(m)));
    assert.deepEqual(loadAuditKey(keyFile, dataDir), key, 'the same key next time');
    const a = openAudit(dataDir, (m) => logs.push(m), { key });
    assert.ok(logs.some((m) => /1 entries from before encryption were encrypted/.test(m)));
    a.record('new entry', { actor: { id: 'b', name: 'Ben T.', email: 'ben@school.test' }, detail: { bio: 'robots' }, ip: '10.0.0.8' });
    const raw = fs.readFileSync(a.file, 'utf8');
    for (const leak of ['Kim', 'kim@school.test', 'ben@school.test', 'robots', '10.0.0.', 'old entry', 'new entry']) assert.equal(raw.includes(leak), false, leak);
    assert.ok(raw.trim().split('\n').every((l) => l.startsWith('enc1:')));
    // the owners' viewer, search and downloads still work
    assert.deepEqual(a.page({}).entries.map((x) => x.action), ['new entry', 'old entry']);
    assert.deepEqual(a.page({ q: 'robots' }).entries.map((x) => x.action), ['new entry']);
    a.close();
    // without the key nothing can be read
    assert.deepEqual(openAudit(dataDir).page({}).entries, []);
    const wrong = openAudit(dataDir, () => {}, { key: Buffer.alloc(32, 7) });
    assert.deepEqual(wrong.page({}).entries, []);
    wrong.close();
    // through the app: AUDIT_KEY_FILE set, downloads come out readable for the owner
    const ctx = await startApp({ mock, env: { AUDIT_KEY_FILE: keyFile } });
    const boss = await owner(ctx);
    await boss.put('/api/admin/notices', { blockedWords: ['meanword'] });
    assert.equal(fs.readFileSync(path.join(ctx.dataDir, 'audit.log'), 'utf8').includes('meanword'), false);
    assert.ok((await boss.get('/api/admin/audit?q=meanword')).data.entries.length === 1);
    const dl = await boss.get('/api/admin/audit/download');
    assert.ok(String(typeof dl.data === 'string' ? dl.data : JSON.stringify(dl.data)).includes('meanword'));
    assert.ok(!ctx.logs.some((l) => /not encrypted/.test(l)));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
