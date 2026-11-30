'use strict';
// Bug and security fixes: events load cheaply and can't be hammered; day letters are remembered;
// the to-do list has a hard cap; backups are for owners only and keep accounts' own emails and
// private calendar links safe; archived accounts' calendar links stop; the lunch menu is read with
// a size cap; audit entries about deleted accounts are tidied after a year.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cal = require('../public/js/calendar.js');
const { readCapped, createMenu } = require('../src/menu');
const { loadConfig } = require('../src/config');
const { openAudit } = require('../src/audit');
const { startApp, closeAll, user } = require('./helpers');
const { startMockGoogle } = require('./mock-google');

let mock;
test.before(async () => { mock = await startMockGoogle(); });
test.after(async () => { await mock.close(); });
test.afterEach(closeAll);

async function as(ctx, n, extra, opts) {
  const c = ctx.client();
  assert.equal((await c.signIn(mock, user(n, extra), undefined, opts)).status, 302);
  return c;
}
const owner = (ctx) => as(ctx, 99, { email: 'admin@school.test', given_name: 'Ada', family_name: 'Min' });
const today = () => cal.schoolNow('America/Chicago').date;

test('day letters: remembered per calendar, and right again when the calendar changes', () => {
  const c = { ...cal.emptyCalendar(), anchorDate: '2026-09-01', anchorLetter: 'A', noSchool: { '2026-09-07': 'Labor Day' } };
  const fresh = (d) => cal.dayInfo(JSON.parse(JSON.stringify(c)), d).dayLetter; // a new object every time: no cache
  const days = Array.from({ length: 120 }, (_, i) => cal.addDays('2026-08-01', i));
  for (const d of days) assert.equal(cal.dayInfo(c, d).dayLetter, fresh(d), d); // first time: counted
  for (const d of days) assert.equal(cal.dayInfo(c, d).dayLetter, fresh(d), d); // second time: remembered
  // Tue 9/1 A, Wed B, Thu C, Fri D, Mon 9/7 off, Tue 9/8 A
  assert.equal(cal.dayInfo(c, '2026-09-08').dayLetter, 'A', 'Labor Day is skipped');
  // changed in place: a new day off, a new anchor letter
  c.noSchool['2026-09-02'] = 'Snow day';
  assert.equal(cal.dayInfo(c, '2026-09-08').dayLetter, 'D');
  c.anchorLetter = 'B';
  assert.equal(cal.dayInfo(c, '2026-09-08').dayLetter, 'A');
  c.noSchool = { '2026-09-07': 'Labor Day' }; // replaced
  assert.equal(cal.dayInfo(c, '2026-09-08').dayLetter, 'B');
  // much faster the second time over a whole school year
  const year = Array.from({ length: 365 }, (_, i) => cal.addDays('2026-08-15', i));
  const big = { ...cal.emptyCalendar(), anchorDate: '2026-08-15', anchorLetter: 'A' };
  const t0 = process.hrtime.bigint();
  for (const d of year) cal.dayInfo(big, d);
  const first = process.hrtime.bigint() - t0;
  const t1 = process.hrtime.bigint();
  for (const d of year) cal.dayInfo(big, d);
  const second = process.hrtime.bigint() - t1;
  assert.ok(second * 3n < first, `cached ${second} vs counted ${first}`);
});

test('events: sorted by date (repeating ones by their next meeting); listing them is rate limited per person', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const ann = await as(ctx, 1, { given_name: 'Ann' });
  const t = today();
  await boss.put('/api/admin/calendar', { anchorDate: t, anchorLetter: 'A' });
  const mon = cal.addDays(t, ((8 - new Date(cal.parseDate(t)).getUTCDay()) % 7) || 7); // next Monday
  await boss.post('/api/events', { title: 'Later', date: cal.addDays(mon, 3), time: '09:00', visibility: 'public' });
  const inTwo = cal.addDays(t, 2);
  assert.equal((await boss.post('/api/events', { title: 'Weekly club', date: t, time: '15:00', visibility: 'public', repeat: { days: [new Date(cal.parseDate(inTwo)).getUTCDay()], until: cal.addDays(mon, 60), skipNoSchool: false } })).status, 200);
  await boss.post('/api/events', { title: 'Same day, earlier', date: cal.addDays(mon, 3), time: '08:00', visibility: 'public' });
  await boss.post('/api/events', { title: 'Soonest', date: t, time: '23:59', visibility: 'public' });
  const list = (await ann.get('/api/events')).data;
  assert.deepEqual(list.map((e) => e.title), ['Soonest', 'Weekly club', 'Same day, earlier', 'Later']);
  assert.equal(list[1].next, inTwo, 'a repeating event sorts by, and shows, its next meeting');

  let limited = 0;
  for (let i = 0; i < 70; i++) if ((await ann.get('/api/events')).status === 429) limited++;
  assert.equal(limited, 11, '60 a minute each (one was used above)');
  assert.equal((await boss.get('/api/events')).status, 200, 'per person');
  assert.equal((await ctx.client().get('/api/events')).status, 200, 'signed out: per address, with room for a whole school');
});

test('to-do list: at most 500 per person, finished ones included (and 200 still to do)', async () => {
  const ctx = await startApp({ mock });
  const ann = await as(ctx, 1, { given_name: 'Ann' });
  const id = (await ann.me()).id;
  const now = Date.now();
  // 450 finished and 49 open already
  for (let i = 0; i < 499; i++) ctx.app.state.todos.push({ id: i.toString(16).padStart(16, '0'), by: id, title: `T${i}`, due: null, block: null, notes: '', done: i < 450 ? now : 0, created: now });
  assert.equal((await ann.post('/api/todos', { title: 'Number 500' })).status, 200);
  const full = await ann.post('/api/todos', { title: 'Number 501' });
  assert.equal(full.status, 400);
  assert.match(full.data.error, /Delete some finished things/);
  assert.equal(ctx.app.state.todos.filter((t) => t.by === id).length, 500);
  // someone else's list is separate
  const ben = await as(ctx, 2, { given_name: 'Ben' });
  assert.equal((await ben.post('/api/todos', { title: 'Mine' })).status, 200);
  // the open limit still holds, and un-checking can't get round it
  ctx.app.state.todos = ctx.app.state.todos.filter((t) => t.by !== id);
  for (let i = 0; i < 201; i++) ctx.app.state.todos.push({ id: (1000 + i).toString(16).padStart(16, '0'), by: id, title: `O${i}`, due: null, block: null, notes: '', done: i === 200 ? now : 0, created: now });
  assert.match((await ann.post('/api/todos', { title: 'One more' })).data.error, /Check off or delete/);
  assert.equal((await ann.put(`/api/todos/${(1200).toString(16).padStart(16, '0')}`, { done: false })).status, 400);
  // a restore keeps at most 500 per person
  const boss = await owner(ctx);
  const backup = (await boss.get('/api/admin/backup')).data;
  for (let i = 0; i < 600; i++) backup.todos.push({ id: (5000 + i).toString(16).padStart(16, '0'), by: id, title: `R${i}`, done: now, created: now });
  assert.equal((await boss.post('/api/admin/restore', backup)).status, 200);
  assert.equal(ctx.app.state.todos.filter((t) => t.by === id).length, 500);
});

test('backups: owners only; private calendar links left out unless asked for; a restore keeps accounts\' own emails and links', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const ann = await as(ctx, 1, { given_name: 'Ann' });
  const helper = await as(ctx, 2, { given_name: 'Hal' });
  const annId = (await ann.me()).id, halId = (await helper.me()).id;
  await boss.put(`/api/admin/users/${halId}`, { admin: true }); // an admin, but not an owner
  const feeds = (await ann.post('/api/me/calendar')).data;
  const token = /\/cal\/([0-9a-f]{48})\.ics$/.exec(feeds.url)[1];

  // admins who aren't owners can't download or restore (and the attempt is recorded)
  assert.equal((await helper.get('/api/admin/users')).status, 200, 'still an admin');
  assert.equal((await helper.get('/api/admin/backup')).status, 403);
  assert.equal((await helper.post('/api/admin/restore', { app: 'mhs-hub', version: 2, users: [] })).status, 403);
  assert.equal((await ann.get('/api/admin/backup')).status, 403);
  const log = (await boss.get('/api/admin/audit?q=not an owner')).data.entries;
  assert.deepEqual(log.map((e) => e.target).sort(), ['GET /api/admin/backup', 'POST /api/admin/restore']);

  // no calendar links by default; with the box ticked, they're in
  const plain = (await boss.get('/api/admin/backup')).data;
  assert.ok(plain.users.every((u) => !('calendarToken' in u)));
  assert.ok(!JSON.stringify(plain).includes(token));
  const withLinks = (await boss.get('/api/admin/backup?calendarLinks=1')).data;
  assert.equal(withLinks.users.find((u) => u.id === annId).calendarToken, token);
  assert.deepEqual((await boss.get('/api/admin/audit?q=backup downloaded')).data.entries.map((e) => e.detail), [{ calendarLinks: true }, null]);

  // a restore from a file without links keeps everyone's working link
  assert.equal((await boss.post('/api/admin/restore', plain)).status, 200);
  assert.equal((await fetch(feeds.url)).status, 200, 'the calendar link still works');
  // a file can't change an existing account's email (same Google account); new accounts take the file's
  const edited = JSON.parse(JSON.stringify(withLinks));
  edited.users.find((u) => u.id === annId).email = 'attacker@evil.test';
  const extra = { ...edited.users.find((u) => u.id === annId), id: 'abcdefabcdefabcd', sub: 'sub-new', email: 'New@School.test', friendCode: null, friends: [], calendarToken: token };
  edited.users.push(extra);
  assert.equal((await boss.post('/api/admin/restore', edited)).status, 200);
  assert.equal(ctx.app.state.users[annId].email, 'user1@school.test');
  assert.equal(ctx.app.state.users.abcdefabcdefabcd.email, 'new@school.test');
  const holders = Object.values(ctx.app.state.users).filter((u) => u.calendarToken === token);
  assert.equal(holders.length, 1, 'two accounts never share a calendar link');
  assert.equal(holders[0].id, annId);
  // the Backup tab is shown to owners only (the page asks the server; the server is what enforces it)
  const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin.html'), 'utf8');
  assert.match(page, /data-tab="backup" id="backup-tab" hidden/);
});

test('calendar links stop working for archived accounts, and work again if the account is restored', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const sam = await as(ctx, 1, { given_name: 'Sam' });
  await sam.put('/api/me', { grade: 12 });
  const feeds = (await sam.post('/api/me/calendar')).data;
  const samId = (await sam.me()).id;
  for (const url of [feeds.url, ...Object.values(feeds.parts).map((p) => p.url)]) assert.equal((await fetch(url)).status, 200);
  await boss.put('/api/admin/school', { graduation: today() });
  ctx.app.runMaintenance();
  assert.ok(ctx.app.state.users[samId].archived);
  for (const url of [feeds.url, ...Object.values(feeds.parts).map((p) => p.url)]) assert.equal((await fetch(url)).status, 404, url);
  await boss.put(`/api/admin/users/${samId}`, { archived: false });
  assert.equal((await fetch(feeds.url)).status, 200);
});

test('lunch menu: the answer is read with a size cap', async () => {
  const big = 'x'.repeat(3 * 1024 * 1024);
  await assert.rejects(readCapped(new Response(big), 2 * 1024 * 1024), /too large/);
  await assert.rejects(readCapped(new Response('{}', { headers: { 'content-length': String(5 * 1024 * 1024) } }), 1024), /too large/, 'a declared size over the cap stops early');
  // a stream that never ends is cut off at the cap, not read forever
  let pulled = 0;
  const endless = new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(64 * 1024)); } });
  await assert.rejects(readCapped(new Response(endless), 1024 * 1024), /too large/);
  assert.ok(pulled < 40, `stopped after ${pulled} chunks`);
  assert.equal(await readCapped(new Response('{"data":[]}'), 1024), '{"data":[]}');
  assert.equal(await readCapped(new Response('héllo'), 6), 'héllo', 'bytes, not characters');
  await assert.rejects(readCapped(new Response('héllo!'), 6), /too large/);
  // through the menu: a huge answer is logged and the day shows as unavailable
  const logs = [];
  const menu = createMenu({ district: '2534', menuId: '133305', log: (m) => logs.push(m), fetchFn: async () => new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(256 * 1024)); } })) });
  assert.deepEqual(await menu.day('2026-10-01'), { date: '2026-10-01', available: false, sections: [], error: 'unavailable' });
  assert.match(logs.join('\n'), /too large/);
});

test('audit log: entries about deleted accounts are removed after a year (AUDIT_KEEP_DELETED_DAYS); the rest stay', async () => {
  // the setting: 365 days unless set; 0 keeps everything; nonsense falls back to the default
  assert.equal(loadConfig({}).auditKeepDeletedDays, 365);
  assert.equal(loadConfig({ AUDIT_KEEP_DELETED_DAYS: '0' }).auditKeepDeletedDays, 0);
  assert.equal(loadConfig({ AUDIT_KEEP_DELETED_DAYS: '30' }).auditKeepDeletedDays, 30);
  assert.equal(loadConfig({ AUDIT_KEEP_DELETED_DAYS: 'soon' }).auditKeepDeletedDays, 365);

  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const ann = await as(ctx, 1, { given_name: 'Ann' });
  const gone = await as(ctx, 2, { given_name: 'Gus' });
  const goneId = (await gone.me()).id, annId = (await ann.me()).id, bossId = (await boss.me()).id;
  await gone.put('/api/me', { bio: 'old news' });
  await ann.put('/api/me', { bio: 'still here' });
  await boss.put(`/api/admin/users/${goneId}`, { verified: true });
  await boss.del(`/api/admin/users/${goneId}`);
  await new Promise((ok) => setTimeout(ok, 50));
  const file = path.join(ctx.dataDir, 'audit.log');
  const lines = () => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const before = lines();
  const aboutGus = (e) => (e.actor && e.actor.id === goneId) || (/admin\/users/.test(e.action) && e.target && e.target.id === goneId);
  assert.ok(before.filter(aboutGus).length >= 3);

  // not a year old yet: nothing goes
  assert.equal(await ctx.app.pruneAudit(), 0);
  assert.deepEqual(lines(), before);
  // a year and a day later
  const realNow = Date.now;
  const later = realNow() + 366 * 86400e3;
  Date.now = () => later;
  try {
    const n = await ctx.app.pruneAudit();
    assert.equal(n, before.filter(aboutGus).length);
    const after = lines();
    assert.deepEqual(after, before.filter((e) => !aboutGus(e)), 'everything else stays, in order');
    assert.ok(after.some((e) => e.actor && e.actor.id === annId && e.action === 'PUT /api/me'));
    assert.ok(after.some((e) => e.actor && e.actor.id === bossId));
  } finally { Date.now = realNow; }
  // still writable, and new entries go at the end
  await ann.put('/api/me', { bio: 'later' });
  assert.equal(lines().at(-1).actor.id, annId);
  assert.equal((await boss.get('/api/admin/audit')).status, 200);
});

test('audit log: a tidy-up never loses entries written while it runs, and 0 days keeps everything', async () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'mhs-audit-'));
  try {
    const audit = openAudit(dir);
    const old = Date.now() - 400 * 86400e3;
    const realNow = Date.now;
    Date.now = () => old;
    try { for (let i = 0; i < 3000; i++) audit.record('PUT /api/me', { actor: { id: i % 2 ? 'aaaaaaaaaaaaaaaa' : 'bbbbbbbbbbbbbbbb' } }); } finally { Date.now = realNow; }
    const running = audit.prune({ before: Date.now() - 365 * 86400e3, gone: (id) => id === 'aaaaaaaaaaaaaaaa' });
    for (let i = 0; i < 5; i++) audit.record('sign-in', { actor: { id: 'aaaaaaaaaaaaaaaa' } }); // during the tidy-up
    assert.equal(await running, 1500);
    const entries = fs.readFileSync(audit.file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(entries.length, 1505);
    assert.deepEqual(entries.slice(-5).map((e) => e.action), Array(5).fill('sign-in'), 'recent ones stay, at the end');
    audit.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const ctx = await startApp({ mock, env: { AUDIT_KEEP_DELETED_DAYS: '0' } });
  assert.equal(await ctx.app.pruneAudit(), 0);
});
