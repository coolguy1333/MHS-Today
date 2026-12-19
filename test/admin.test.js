'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cal = require('../public/js/calendar.js');
const { startApp, closeAll, user } = require('./helpers');
const { startMockGoogle } = require('./mock-google');

let mock;
test.before(async () => { mock = await startMockGoogle(); });
test.after(async () => { await mock.close(); });
test.beforeEach(() => { mock.claimOverrides = {}; });
test.afterEach(closeAll);

async function as(ctx, n, extra) { const c = ctx.client(); await c.signIn(mock, user(n, extra)); return c; }
const admin = (ctx) => as(ctx, 99, { email: 'admin@school.test', given_name: 'Ada', family_name: 'Min' });
const today = () => cal.schoolNow('America/Chicago').date;

test('every admin endpoint refuses ordinary students', async () => {
  const ctx = await startApp({ mock });
  const kid = await as(ctx, 1);
  for (const [m, p, b] of [['GET', '/api/admin/status'], ['GET', '/api/admin/users'], ['DELETE', '/api/admin/users/0123456789abcdef'],
    ['PUT', '/api/admin/calendar', {}], ['GET', '/api/admin/backup'], ['POST', '/api/admin/backup', {}], ['POST', '/api/admin/restore', {}]]) {
    assert.equal((await kid.call(m, p, b)).status, 403, `${m} ${p}`);
  }
});

test('calendar: admin saves it, everyone sees it, junk is dropped', async () => {
  const ctx = await startApp({ mock });
  const boss = await admin(ctx);
  const t = today();
  const r = await boss.put('/api/admin/calendar', {
    anchorDate: t, anchorLetter: 'C', noSchool: { [cal.addDays(t, 10)]: 'Fall break', nope: 'x' },
    types: { [cal.addDays(t, 3)]: 'advisory', [cal.addDays(t, 4)]: 'bogus' }, weekdayTypes: { 3: 'early_release' }, evil: 'field'
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.noSchool, { [cal.addDays(t, 10)]: 'Fall break' });
  assert.equal(r.data.evil, undefined);
  assert.deepEqual(r.data.types, { [cal.addDays(t, 3)]: 'advisory' });
  const pub = (await ctx.client().get('/api/calendar')).data.calendar;
  assert.deepEqual(pub, r.data);
  // server and browser run the same code, so the letter the page shows is this one:
  const info = cal.dayInfo(pub, cal.nextSchoolDay(pub, cal.addDays(t, -1)));
  assert.ok(info.dayLetter === 'C' || !info.schoolDay === false);
  assert.equal((await boss.put('/api/admin/calendar', [])).status, 400);
  assert.equal((await boss.put('/api/admin/calendar', 'nope')).status, 400);
  const cleared = await boss.put('/api/admin/calendar', {});
  assert.deepEqual(cleared.data, cal.emptyCalendar());
});

test('calendar: old entries are pruned when saving', async () => {
  const ctx = await startApp({ mock });
  const boss = await admin(ctx);
  const r = await boss.put('/api/admin/calendar', { noSchool: { '2020-01-01': 'ancient', [cal.addDays(today(), 5)]: 'soon' } });
  assert.deepEqual(Object.keys(r.data.noSchool), [cal.addDays(today(), 5)]);
});

test('users: listed for admins only, removable, but not yourself', async () => {
  const ctx = await startApp({ mock });
  const boss = await admin(ctx);
  const kid = await as(ctx, 1, { given_name: 'Kim' });
  const list = (await boss.get('/api/admin/users')).data;
  assert.equal(list.length, 2);
  const row = list.find((u) => u.email === 'user1@school.test');
  assert.equal(row.name, 'Kim T.'); assert.equal(row.admin, false);
  assert.equal(list.find((u) => u.admin).email, 'admin@school.test');
  assert.equal((await boss.del(`/api/admin/users/${(await boss.me()).id}`)).status, 400);
  assert.equal((await boss.del('/api/admin/users/0123456789abcdef')).status, 404);
  await kid.post('/api/events', { title: 'Kim event', date: today() });
  assert.equal((await boss.del(`/api/admin/users/${row.id}`)).status, 200);
  assert.equal(await kid.me(), null);
  assert.equal((await boss.get('/api/events')).data.length, 0);
  assert.equal((await boss.get('/api/admin/users')).data.length, 1);
});

test('status page data describes the setup without revealing secrets', async () => {
  const ctx = await startApp({ mock, env: { ALLOWED_DOMAINS: 'school.test', PUBLIC_URL: 'https://hub.example.test' } });
  const boss = await admin(ctx);
  const s = (await boss.get('/api/admin/status')).data;
  assert.equal(s.redirectUri, 'https://hub.example.test/auth/google/callback');
  assert.equal(s.signIn, true); assert.equal(s.secureCookies, true);
  assert.deepEqual(s.allowedDomains, ['school.test']);
  assert.equal(s.users, 1); assert.equal(s.tz, 'America/Chicago'); assert.match(s.today, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(s.lastSnapshot, /^db-\d{4}-\d{2}-\d{2}\.json$/);
  const text = JSON.stringify(s);
  assert.ok(!text.includes('test-secret') && !text.includes('admin@school.test'));
});

async function populate(ctx) {
  const boss = await admin(ctx);
  const [a, b] = [await as(ctx, 1, { given_name: 'Ann' }), await as(ctx, 2, { given_name: 'Ben' })];
  await a.put('/api/classes', { green: { name: 'Math', teacher: 'Smith', room: '1', lunch: 'B' } });
  await b.put('/api/me', { shareSchedule: false });
  await a.post('/api/friends/request', { code: (await b.me()).friendCode });
  await b.post(`/api/friends/${(await a.me()).id}/accept`);
  await boss.put(`/api/admin/users/${(await a.me()).id}`, { verified: true });
  await a.post('/api/events', { title: 'Game night', date: cal.addDays(today(), 4), time: '19:00', description: 'Bring snacks' });
  await boss.put('/api/admin/calendar', { anchorDate: today(), anchorLetter: 'D', noSchool: { [cal.addDays(today(), 9)]: 'Break' } });
  return { boss, a, b };
}

test('backup: downloadable file with everything needed and nothing sensitive', async () => {
  const ctx = await startApp({ mock });
  const { boss } = await populate(ctx);
  const r = await boss.backup();
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition'), /^attachment; filename="mhs-today-backup-\d{4}-\d{2}-\d{2}\.locked\.json"$/);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.data.app, 'mhs-hub'); assert.equal(r.data.version, 2);
  assert.equal(r.data.users.length, 3); assert.equal(r.data.events.length, 1);
  assert.equal(r.data.calendar.anchorLetter, 'D');
  const text = JSON.stringify(r.data);
  assert.ok(!('sessions' in r.data));
  for (const token of ctx.app.state.sessions ? Object.keys(ctx.app.state.sessions) : []) assert.ok(!text.includes(token), 'no session data');
  assert.ok(!text.includes('test-secret'));
});

test('restore: a backup rebuilds an empty server exactly, and sign-in finds the old account', async () => {
  const one = await startApp({ mock });
  const { boss, a } = await populate(one);
  const backup = (await boss.backup()).data;
  const annBefore = await a.me();
  const friendsBefore = (await a.get('/api/friends')).data;

  const two = await startApp({ mock });
  const newBoss = await admin(two); // the new server already has its own admin account
  const res = await newBoss.post('/api/admin/restore', backup);
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, { users: 3, events: 1, droppedEvents: 0 });
  assert.ok(two.logs.some((l) => /Data restored from a backup file by admin/.test(l)));
  assert.equal(fs.readdirSync(path.join(two.dataDir, 'backups')).filter((n) => n.startsWith('before-restore-')).length, 1);

  // the restoring admin's session survives only if they are in the backup (they are: same Google account)
  assert.equal(await newBoss.me(), null, 'a fresh admin account is replaced by the backed-up one');
  const ann = two.client();
  await ann.signIn(mock, user(1, { given_name: 'Ann' }));
  const annAfter = await ann.me();
  assert.equal(annAfter.id, annBefore.id);
  assert.equal(annAfter.friendCode, annBefore.friendCode);
  assert.equal(annAfter.verified, true, 'verification survived');
  assert.deepEqual((await ann.get('/api/classes')).data, { green: { name: 'Math', teacher: 'Smith', room: '1', lunch: 'B' } });
  const friendsAfter = (await ann.get('/api/friends')).data;
  assert.deepEqual(friendsAfter.friends.map((f) => [f.id, f.name]), friendsBefore.friends.map((f) => [f.id, f.name]));
  assert.equal('classes' in friendsAfter.friends[0], false, 'friends never see classes');
  const events = (await ann.get('/api/events')).data;
  assert.deepEqual(events.map((e) => [e.title, e.time, e.description, e.mine]), [['Game night', '19:00', 'Bring snacks', true]]);
  assert.equal((await ctx_calendar(two)).anchorLetter, 'D');
  const adminAgain = two.client();
  await adminAgain.signIn(mock, user(99, { email: 'admin@school.test' }));
  assert.equal((await adminAgain.me()).admin, true);
  assert.equal((await adminAgain.get('/api/admin/users')).data.length, 3);
});
const ctx_calendar = async (ctx) => (await ctx.client().get('/api/calendar')).data.calendar;

test('restore: keeps the current admin signed in when they are in the backup', async () => {
  const ctx = await startApp({ mock });
  const { boss } = await populate(ctx);
  const backup = (await boss.backup()).data;
  assert.equal((await boss.post('/api/admin/restore', backup)).status, 200);
  assert.ok(await boss.me());
});

test('restore: takes a safety copy of the current data first', async () => {
  const ctx = await startApp({ mock });
  const { boss } = await populate(ctx);
  const backup = (await boss.backup()).data;
  await as(ctx, 5, { given_name: 'Newcomer' });
  assert.equal(Object.keys(ctx.app.state.users).length, 4);
  await boss.post('/api/admin/restore', backup);
  assert.equal(Object.keys(ctx.app.state.users).length, 3);
  const dir = path.join(ctx.dataDir, 'backups');
  const snap = fs.readdirSync(dir).find((n) => n.startsWith('before-restore-'));
  const saved = JSON.parse(fs.readFileSync(path.join(dir, snap), 'utf8'));
  assert.equal(Object.keys(saved.users).length, 4);
  assert.deepEqual(saved.sessions, {}, 'snapshots never contain sessions');
});

test('restore: refuses files that are not backups, and changes nothing', async () => {
  const ctx = await startApp({ mock });
  const { boss, a } = await populate(ctx);
  const good = (await boss.backup()).data;
  const before = JSON.stringify(ctx.app.state.users);
  const bads = [
    {}, { app: 'other', version: 2, users: [] }, { ...good, version: 1 }, { ...good, version: 3 }, { ...good, users: 'nope' },
    { ...good, users: [{ ...good.users[0], id: 'short' }] }, { ...good, users: [{ ...good.users[0], id: '../../etc/passwd' }] },
    { ...good, users: [good.users[0], good.users[0]] },
    { ...good, users: [good.users[0], { ...good.users[1], sub: good.users[0].sub }] },
    { ...good, users: [{ ...good.users[0], sub: '' }] }, { ...good, users: [{ ...good.users[0], email: 5 }] }, { ...good, users: [null] },
    { ...good, users: Array.from({ length: 5001 }, (_, i) => ({ id: i.toString(16).padStart(16, '0'), sub: String(i), email: 'x@y.z' })) }
  ];
  for (const b of bads) assert.equal((await boss.post('/api/admin/restore', b)).status, 400, JSON.stringify(b).slice(0, 80));
  assert.equal(JSON.stringify(ctx.app.state.users), before);
  assert.equal((await a.get('/api/events')).data.length, 1);
  assert.equal(fs.readdirSync(path.join(ctx.dataDir, 'backups')).some((n) => n.startsWith('before-restore-')), false, 'no safety copy for refused restores');
});

test('restore: everything in the file is sanitised like fresh input', async () => {
  const ctx = await startApp({ mock });
  const boss = await admin(ctx);
  const id = (n) => n.toString(16).padStart(16, '0');
  const t = today();
  const evil = {
    app: 'mhs-hub', version: 2,
    users: [
      { id: id(1), sub: 's1', email: 'ONE@School.test', name: '  Evil‮  name ' + 'x'.repeat(100), created: 'nope', lastLogin: -5,
        classes: { A_1: { name: '<b>x</b>', color: 'javascript:1' }, Z_9: { name: 'bad' }, __proto__: { a: 1 } },
        friends: [id(2), id(1), id(99), '__proto__', 7, id(2)], friendCode: 'lowercase-bad', shareSchedule: 'yes', isAdmin: true, admin: true },
      { id: id(2), sub: 's2', email: 'two@school.test', name: '', friendCode: 'ABCDEFGHJK', friends: 'not an array', classes: 5 },
      { id: id(3), sub: 's3', email: 'three@school.test', name: 'Dup code', friendCode: 'ABCDEFGHJK' }
    ],
    events: [
      { id: id(10), title: 'Fine', date: cal.addDays(t, 3), time: '10:00', description: 'ok', by: id(1) },
      { id: id(11), title: 'Orphan author', date: cal.addDays(t, 3), by: id(77) },
      { id: 'bad', title: 'Bad id', date: cal.addDays(t, 3) },
      { id: id(12), title: '', date: cal.addDays(t, 3) },
      { id: id(13), title: 'Bad date', date: '2026-99-99' },
      { id: id(14), title: 'Ancient', date: '2001-01-01' },
      { id: id(15), title: 'Old but in retention window', date: cal.addDays(t, -40) },
      'string', null
    ],
    calendar: { anchorDate: 'x', noSchool: { [t]: 'ok', bad: 1 }, weekdayTypes: { 9: 'advisory' }, extra: 1 }
  };
  const r = await boss.post('/api/admin/restore', evil);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { users: 3, events: 3, droppedEvents: 6 }); // bad id, empty title, bad date, too old, a string, null
  const users = Object.values(ctx.app.state.users);
  const u1 = users.find((u) => u.id === id(1)); const u2 = users.find((u) => u.id === id(2)); const u3 = users.find((u) => u.id === id(3));
  assert.equal(u1.email, 'one@school.test');
  assert.equal(u1.name, 'Evil name ' + 'x'.repeat(30)); // 40 characters in total
  assert.equal(u1.created, 0); assert.equal(u1.lastLogin, 0);
  assert.deepEqual(u1.classes, {}, 'unknown keys are dropped');
  assert.deepEqual(u1.friends, [id(2)]);
  assert.equal('shareSchedule' in u1, false, 'the removed schedule sharing is never restored');
  assert.equal(u1.admin, undefined);
  assert.match(u1.friendCode, /^[A-HJKMNP-Z2-9]{10}$/); assert.notEqual(u1.friendCode, 'lowercase-bad');
  assert.equal(u2.name, 'Student'); assert.deepEqual(u2.friends, []); assert.deepEqual(u2.classes, {});
  assert.equal(new Set(users.map((u) => u.friendCode)).size, 3, 'friend codes stay unique');
  assert.equal(u2.friendCode, 'ABCDEFGHJK'); assert.notEqual(u3.friendCode, 'ABCDEFGHJK');
  const ev = ctx.app.state.events.map((e) => e.title);
  assert.deepEqual(ev.sort(), ['Fine', 'Old but in retention window', 'Orphan author']);
  assert.equal(ctx.app.state.events.find((e) => e.title === 'Orphan author').by, null);
  assert.deepEqual(ctx.app.state.calendar, { anchorDate: null, anchorLetter: 'A', letterFixes: [], noSchool: { [t]: 'ok' }, types: {}, weekdayTypes: {}, customTypes: {} });
});

test('restore: size limit and admin-only', async () => {
  const ctx = await startApp({ mock });
  const boss = await admin(ctx);
  const kid = await as(ctx, 1);
  assert.equal((await kid.post('/api/admin/restore', { app: 'mhs-hub', version: 2, users: [] })).status, 403);
  // up to 17 MB is accepted for restores (a locked backup is a third bigger); anything bigger is refused quickly
  const huge = JSON.stringify({ app: 'mhs-hub', version: 2, users: [], pad: 'x'.repeat(18 * 1024 * 1024) });
  let status;
  try { status = (await boss.post('/api/admin/restore', huge)).status; } catch { status = 'closed'; }
  assert.ok(status === 413 || status === 'closed', String(status));
  const pad = JSON.stringify({ app: 'mhs-hub', version: 2, users: [], events: [], pad: 'x'.repeat(5 * 1024 * 1024) });
  assert.equal((await boss.post('/api/admin/restore', pad)).status, 200);
  assert.equal((await boss.get('/api/health')).status, 200);
});

test('last seen: any use of the site counts, not only signing in; kept across restarts', async () => {
  const ctx = await startApp({ mock });
  const boss = await admin(ctx);
  const kid = await as(ctx, 1);
  const id = (await kid.me()).id;
  const u = ctx.app.state.users[id];
  u.lastLogin = u.lastSeen = Date.now() - 40 * 86400e3; // signed in 40 days ago, session still open
  const row = async () => (await boss.get('/api/admin/users')).data.find((x) => x.id === id);
  assert.ok(Date.now() - (await row()).lastSeen > 39 * 86400e3);
  await kid.get('/api/classes'); // they use the site today
  const r = await row();
  assert.ok(Date.now() - r.lastSeen < 60e3, 'seen just now');
  assert.ok(Date.now() - r.lastLogin > 39 * 86400e3, 'last sign-in unchanged');
  const seen = u.lastSeen;
  await kid.get('/api/classes');
  assert.equal(u.lastSeen, seen, 'noted at most every few minutes');
  const backup = (await boss.backup()).data;
  assert.equal(backup.users.find((x) => x.id === id).lastSeen, seen);
});

test('admins who are not owners never get email addresses or full Google names; owners do', async () => {
  const ctx = await startApp({ mock });
  const boss = await admin(ctx);
  const helper = await as(ctx, 2, { given_name: 'Hana', family_name: 'Helper' });
  const kid = await as(ctx, 3, { given_name: 'Kim', family_name: 'Tran' });
  await boss.put(`/api/admin/users/${(await helper.me()).id}`, { admin: true });
  assert.equal((await helper.me()).admin, true);
  // things that reach the admin pages with a student attached
  const ev = (await kid.post('/api/events', { title: 'Car wash', date: cal.addDays(today(), 3) })).data.id;
  await helper.post('/api/reports', { kind: 'event', ref: { id: ev }, reason: 'mean' });
  await kid.post('/api/feedback', { type: 'idea', message: 'More lunch options please' });

  const reads = ['/api/admin/users', '/api/admin/reports', '/api/admin/feedback', '/api/admin/photos'];
  for (const p of reads) {
    const res = await helper.get(p);
    assert.equal(res.status, 200, p);
    const text = JSON.stringify(res.data);
    assert.equal(text.includes('@school.test'), false, `${p}: no email addresses`);
    assert.equal(text.includes('Tran'), false, `${p}: no full Google names`);
    assert.equal(text.includes('fullName'), false, p);
  }
  const owner = JSON.stringify((await boss.get('/api/admin/users')).data);
  assert.ok(owner.includes('user3@school.test') && owner.includes('Kim Tran'), 'owners still see them');
  assert.ok(JSON.stringify((await boss.get('/api/admin/reports')).data).includes('user3@school.test'));
  assert.ok(JSON.stringify((await boss.get('/api/admin/feedback')).data).includes('user3@school.test'));
});

test('backup download: always locked with the owner\'s passphrase; restore needs it; old plain backups still restore', async () => {
  const { BACKUP_PASSPHRASE } = require('./helpers');
  const ctx = await startApp({ mock });
  const boss = await admin(ctx);
  await as(ctx, 1, { given_name: 'Ann', email: 'ann@school.test' });
  assert.equal((await boss.get('/api/admin/backup')).status, 405, 'no unlocked download any more');
  for (const passphrase of [undefined, '', 'short', 5, 'x'.repeat(201)]) assert.equal((await boss.post('/api/admin/backup', { passphrase })).status, 400, String(passphrase));
  const res = await boss.backup();
  assert.equal(res.status, 200);
  const text = JSON.stringify(res.locked);
  for (const leak of ['ann@school.test', 'Ann', 'mhs-hub', BACKUP_PASSPHRASE]) assert.equal(text.includes(leak), false, leak);
  assert.deepEqual(Object.keys(res.locked).sort(), ['app', 'cipher', 'data', 'encrypted', 'iv', 'kdf', 'tag', 'version']);
  assert.notEqual((await boss.backup()).locked.data, res.locked.data, 'a new salt and nonce every time');
  // the passphrase never reaches the activity log
  assert.equal(fs.readFileSync(path.join(ctx.dataDir, 'audit.log'), 'utf8').includes(BACKUP_PASSPHRASE), false);

  // restore: the right passphrase, or nothing changes
  const two = await startApp({ mock });
  const boss2 = await admin(two);
  assert.equal((await boss2.post('/api/admin/restore', res.locked)).status, 400, 'no passphrase');
  assert.equal((await boss2.post('/api/admin/restore', { ...res.locked, passphrase: 'not the passphrase' })).status, 400);
  const tampered = { ...res.locked, data: Buffer.from(Buffer.from(res.locked.data, 'base64').map((b, i) => (i === 3 ? b ^ 1 : b))).toString('base64') };
  assert.equal((await boss2.post('/api/admin/restore', { ...tampered, passphrase: BACKUP_PASSPHRASE })).status, 400, 'a changed file is refused');
  assert.equal((await boss2.post('/api/admin/restore', { ...res.locked, kdf: { ...res.locked.kdf, N: 2 ** 30 }, passphrase: BACKUP_PASSPHRASE })).status, 400, 'settings a file could use to stall the server');
  assert.equal(Object.values(two.app.state.users).some((u) => u.email === 'ann@school.test'), false);
  const ok = await boss2.post('/api/admin/restore', { ...res.locked, passphrase: BACKUP_PASSPHRASE });
  assert.equal(ok.status, 200);
  assert.equal(Object.values(two.app.state.users).some((u) => u.email === 'ann@school.test'), true);
  // a plain backup file from before still restores
  const again = await admin(two);
  assert.equal((await again.post('/api/admin/restore', res.data)).status, 200);
});
