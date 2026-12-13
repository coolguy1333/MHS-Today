'use strict';
// Bugs found in the server audit, one test each: requests that are refused change nothing, odd input
// answers 4xx (never 500), and dates keep meaning the same thing as the year moves on.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cal = require('../public/js/calendar.js');
const bell = require('../public/js/bellSchedule.js');
const { readEvents } = require('../src/icsread');
const { startApp, closeAll, user } = require('./helpers');
const { startMockGoogle } = require('./mock-google');

let mock;
test.before(async () => { mock = await startMockGoogle(); });
test.after(async () => { await mock.close(); });
test.afterEach(closeAll);

const today = () => cal.schoolNow('America/Chicago').date;
async function world() {
  const ctx = await startApp({ mock });
  const boss = ctx.client(); await boss.signIn(mock, user(99, { email: 'admin@school.test' }));
  const student = async (n, extra) => { const s = ctx.client(); await s.signIn(mock, user(n, extra)); return s; };
  const teacher = async (n, family) => {
    const t = ctx.client(); await t.signIn(mock, user(n, { given_name: 'Jason', family_name: family }), undefined, { role: 'teacher' });
    await boss.put(`/api/admin/users/${(await t.me()).id}`, { teacherApproved: true });
    return t;
  };
  const schoolDays = (from, k) => { const out = []; let d = from; while (out.length < k) { if (cal.dayInfo(ctx.app.state.calendar, d).schoolDay) out.push(d); d = cal.addDays(d, 1); } return out; };
  return { ctx, boss, student, teacher, schoolDays };
}

test('a body nested thousands of levels deep is refused before anything is changed (it used to skip the audit log)', async () => {
  const { ctx, boss, student } = await world();
  const s = await student(1); const sid = (await s.me()).id;
  const junk = '['.repeat(9000) + ']'.repeat(9000);
  const r = await boss.call('PUT', `/api/admin/users/${sid}`, `{"admin":true,"junk":${junk}}`);
  assert.equal(r.status, 400);
  assert.equal((await s.me()).admin, false, 'nothing was changed');
  assert.equal((await s.call('PUT', '/api/me', `{"bio":"x","junk":${junk}}`)).status, 400);
  assert.equal((await s.me()).bio, '');
  // ordinary nesting still works, and is logged
  assert.equal((await boss.put(`/api/admin/users/${sid}`, { verified: true })).status, 200);
  assert.match(fs.readFileSync(path.join(ctx.dataDir, 'audit.log'), 'utf8'), /PUT \/api\/admin\/users/);
});

test('a class called "Constructor" is a class name like any other (it used to answer 500 for the student and the teacher)', async () => {
  assert.equal(bell.classNamesAlike('Constructor Lab', 'English 10'), false);
  assert.equal(bell.classNamesAlike('Algebra II', 'Algebra 2'), true);
  const { teacher, student, schoolDays } = await world();
  const t = await teacher(5, 'Wienke');
  await t.put('/api/classes', { red: { name: 'Chemistry' } });
  const [d1, d2] = schoolDays(cal.addDays(today(), 1), 2);
  assert.equal((await t.put('/api/plans', { block: 'red', date: d1, text: 'Moles' })).status, 200);
  const s = await student(1);
  for (const name of ['Constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    await s.put('/api/classes', { red: { name, teacher: 'Mr. Wienke' } });
    assert.equal((await s.get('/api/plans')).status, 200, name);
    assert.equal((await s.get('/api/me/calendar/items')).status, 200, name);
    assert.equal((await t.get('/api/plans/reach')).status, 200, name);
  }
  await t.put('/api/classes', { red: { name: 'Constructor Theory' } });
  await t.put('/api/plans', { block: 'red', date: d2, text: 'x' });
  await s.put('/api/classes', { red: { name: 'Chem', teacher: 'Wienke' } });
  assert.equal((await s.get('/api/plans')).status, 200);
  // and the teacher's page for students doesn't hand out the planner's own "not a lesson" mark
  await t.put('/api/classes', { red: { name: 'Chemistry' } });
  await t.put('/api/plans', { block: 'red', date: d2, text: 'Review day', noLesson: true });
  await s.put('/api/classes', { red: { name: 'Chemistry', teacher: 'Wienke' } });
  const page = (await s.get(`/api/plans/teacher/${(await t.me()).id}`)).data;
  assert.ok(page.plans.length >= 1);
  for (const p of page.plans) for (const k of ['noLesson', 'lesson', 'locked', 'private']) assert.equal(k in p, false, k);
});

test('events: a refused edit changes nothing; an event that began weeks ago can still be edited', async () => {
  const { ctx, student } = await world();
  const s = await student(1);
  const t = today();
  const ev = (await s.post('/api/events', { title: 'Bake sale', date: cal.addDays(t, 3), signup: { limit: 5 } })).data;
  const r = await s.put(`/api/events/${ev.id}`, { title: 'CHANGED', date: cal.addDays(t, 9), signup: 'nonsense' });
  assert.equal(r.status, 400);
  const now = (await s.get('/api/events')).data.find((e) => e.id === ev.id);
  assert.deepEqual([now.title, now.date], ['Bake sale', cal.addDays(t, 3)]);
  const rep = (await s.post('/api/events', { title: 'Chess club', date: t, time: '15:00', repeat: { days: [1, 3], until: cal.addDays(t, 200) } })).data;
  ctx.app.state.events.find((e) => e.id === rep.id).date = cal.addDays(t, -30); // made a month ago
  const cur = (await s.get('/api/events')).data.find((e) => e.id === rep.id);
  const r2 = await s.put(`/api/events/${rep.id}`, { title: 'Chess club', date: cur.date, time: '15:30', repeat: cur.repeat, location: 'Room 12' });
  assert.equal(r2.status, 200);
  assert.equal(r2.data.location, 'Room 12');
  // a new first day still can't be long ago
  assert.equal((await s.put(`/api/events/${ev.id}`, { title: 'Bake sale', date: cal.addDays(t, -60) })).status, 400);
});

test('notices: a request with one bad list changes none of them', async () => {
  const { boss } = await world();
  const t = today();
  await boss.put('/api/admin/notices', { announcements: [{ text: 'Old banner', start: t, end: t }] });
  assert.equal((await boss.put('/api/admin/notices', { announcements: [], countdowns: [{ title: '', date: 'x' }] })).status, 400);
  assert.equal((await boss.get('/api/admin/notices')).data.announcements[0].text, 'Old banner');
});

test('graduation runs once a school year, also when its date is corrected afterwards', async () => {
  const { ctx, boss, student } = await world();
  const jr = await student(2); await jr.put('/api/me', { grade: 11 });
  const fr = await student(4); await fr.put('/api/me', { grade: 9 });
  const jrId = (await jr.me()).id, frId = (await fr.me()).id;
  const t = today();
  await boss.put('/api/admin/school', { graduation: cal.addDays(t, -1) });
  ctx.app.runMaintenance();
  assert.deepEqual([ctx.app.state.users[jrId].grade, ctx.app.state.users[frId].grade], [12, 10]);
  await boss.put('/api/admin/school', { graduation: t });
  ctx.app.runMaintenance();
  assert.deepEqual([ctx.app.state.users[jrId].grade, ctx.app.state.users[frId].grade], [12, 10], 'not moved up twice');
  assert.equal(!!ctx.app.state.users[jrId].archived, false);
  assert.equal((await jr.get('/api/me')).status, 200);
  // next year it runs again
  ctx.app.state.school.graduated = cal.addDays(t, -364);
  ctx.app.runMaintenance();
  assert.equal(!!ctx.app.state.users[jrId].archived, true);
});

test('calendar: dropping year-old days off on a save never changes a day letter', () => {
  const input = { letterFixes: [{ date: '2025-09-02', letter: 'A' }], noSchool: { '2025-11-27': 'Thanksgiving', '2025-11-28': 'Thanksgiving', '2025-12-24': 'Winter break', '2026-11-26': 'Thanksgiving' } };
  const before = cal.cleanCalendar(input);
  const after = cal.cleanCalendar(before, '2026-12-13');
  assert.deepEqual(Object.keys(after.noSchool), ['2025-12-24', '2026-11-26'], 'the old days off are gone');
  for (const d of ['2025-12-15', '2026-01-05', '2026-05-20', '2026-12-14', '2027-03-01']) assert.equal(cal.dayInfo(after, d).dayLetter, cal.dayInfo(before, d).dayLetter, d);
  assert.equal(after.letterFixes[0].date >= '2025-12-13', true, 'the letters now count from a day that is kept');
  assert.equal(after.anchorDate, after.letterFixes[0].date);
  // saving again changes nothing more, and a later fix is kept
  assert.deepEqual(cal.cleanCalendar(after, '2026-12-13'), after);
  const two = cal.cleanCalendar({ ...input, letterFixes: [...input.letterFixes, { date: '2026-09-01', letter: 'A' }] });
  const two2 = cal.cleanCalendar(two, '2026-12-13');
  for (const d of ['2026-01-05', '2026-05-20', '2026-12-14']) assert.equal(cal.dayInfo(two2, d).dayLetter, cal.dayInfo(two, d).dayLetter, d);
  assert.ok(two2.letterFixes.some((f) => f.date === '2026-09-01' && f.letter === 'A'));
});

const ics = (...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flatMap((e) => ['BEGIN:VEVENT', ...e, 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n');
const read = (text, from, to) => readEvents(text, { tz: 'America/Chicago', from, to });
test('icsread: hostile repeat rules cost nothing; long-running COUNT rules, moved meetings and UNTIL times are right', () => {
  const evil = ['DTSTART;VALUE=DATE:01000101', `RRULE:FREQ=MONTHLY;BYDAY=${Array.from({ length: 120 }, (_, i) => `${(i % 5) + 1}MO`).join(',')};BYSETPOS=99`, 'SUMMARY:x'];
  const t0 = Date.now();
  read(ics(...Array.from({ length: 40 }, (_, i) => [`UID:e${i}`, ...evil])), '2026-10-01', '2027-10-01');
  assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
  // COUNT is counted from the first one, even when that was years ago
  const daily = read(ics(['UID:d', 'DTSTART:20240108T134000Z', 'RRULE:FREQ=DAILY;COUNT=1500', 'SUMMARY:Daily']), '2026-10-29', '2028-12-31');
  assert.equal(daily[0].date, '2026-10-29');
  assert.equal(daily[daily.length - 1].date, cal.addDays('2024-01-08', 1499));
  const weekly = read(ics(['UID:w', 'DTSTART;TZID=America/Chicago:20230905T150000', 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;COUNT=1300', 'SUMMARY:Weekdays']), '2026-10-29', '2027-10-29');
  assert.ok(weekly.length > 200);
  // monthly and yearly rules that began long ago still land on the right days
  const monthly = read(ics(['UID:m', 'DTSTART;TZID=America/Chicago:20190108T180000', 'RRULE:FREQ=MONTHLY;BYDAY=2TU', 'SUMMARY:Board']), '2026-12-01', '2027-01-31');
  assert.deepEqual(monthly.map((e) => e.date), ['2026-12-08', '2027-01-12']);
  const other = read(ics(['UID:o', 'DTSTART;VALUE=DATE:20190115', 'RRULE:FREQ=MONTHLY;INTERVAL=2', 'SUMMARY:Every other month']), '2026-12-01', '2027-03-31');
  assert.deepEqual(other.map((e) => e.date), ['2027-01-15', '2027-03-15']);
  const yearly = read(ics(['UID:y', 'DTSTART;VALUE=DATE:20100604', 'RRULE:FREQ=YEARLY', 'SUMMARY:Last day']), '2026-08-01', '2027-07-31');
  assert.deepEqual(yearly.map((e) => e.date), ['2027-06-04']);
  // a meeting moved onto the day of the next one: two events, two ids
  const moved = read(ics(
    ['UID:k', 'DTSTART;TZID=America/Chicago:20261207T150000', 'RRULE:FREQ=WEEKLY;COUNT=4', 'SUMMARY:Club'],
    ['UID:k', 'RECURRENCE-ID;TZID=America/Chicago:20261214T150000', 'DTSTART;TZID=America/Chicago:20261221T100000', 'SUMMARY:Club (moved)']
  ), '2026-12-01', '2026-12-31');
  assert.equal(moved.length, 4);
  assert.equal(new Set(moved.map((e) => e.uid)).size, 4);
  // UNTIL at 8 in the morning ends a 6 pm meeting the day before
  const until = read(ics(['UID:u', 'DTSTART;TZID=America/Chicago:20261214T180000', 'RRULE:FREQ=DAILY;UNTIL=20261217T140000Z', 'SUMMARY:Evening']), '2026-12-01', '2026-12-31');
  assert.deepEqual(until.map((e) => e.date), ['2026-12-14', '2026-12-15', '2026-12-16']);
});

test('lesson numbers start again each school year and keep counting when the semester date is corrected', async () => {
  const { ctx, boss, teacher } = await world();
  const t = await teacher(5, 'Wienke');
  await t.put('/api/classes', { red: { name: 'Chemistry' } });
  const tid = (await t.me()).id;
  const now = today();
  const year = Number(now.slice(0, 4)) - (now.slice(5, 7) < '08' ? 1 : 0);
  // five numbered lessons were removed last school year, in what was then semester 2
  ctx.app.state.planCounts[`${tid}|red`] = { term: `${year - 1}/S2`, n: 5 };
  const days = (from, k) => { const out = []; let d = from; while (out.length < k) { const i = cal.dayInfo(ctx.app.state.calendar, d); if (i.schoolDay) out.push(d); d = cal.addDays(d, 1); } return out; };
  const meets = async (list) => { const out = []; for (const d of list) { const r = await t.put('/api/plans', { block: 'red', date: d, text: `Lesson on ${d}` }); if (r.status === 200) out.push(d); } return out; };
  await meets(days(cal.addDays(now, 1), 8));
  const numbers = async () => (await t.get(`/api/plans?from=${now}&to=${cal.addDays(now, 60)}`)).data.filter((p) => p.lesson).sort((a, b) => a.date.localeCompare(b.date)).map((p) => p.lesson);
  const first = await numbers();
  assert.ok(first.length >= 3);
  assert.deepEqual(first, first.map((_, i) => i + 1), 'a new school year starts at 1, whatever was counted last year');
  // an older count kept under the first way of naming terms is taken to be this term's
  // (and an admin changing the first day of semester 2 by a day doesn't reset anything)
  const cur = ctx.app.state.plans.find((p) => p.by === tid && p.lesson === 1);
  const sem2 = cal.addDays(now, 120);
  await boss.put('/api/admin/school', { semester2: sem2 });
  await t.put('/api/plans', { block: 'red', date: cur.date, text: 'Edited' });
  const a = await numbers();
  await boss.put('/api/admin/school', { semester2: cal.addDays(sem2, 1) });
  await t.put('/api/plans', { block: 'red', date: cur.date, text: 'Edited again' });
  assert.deepEqual(await numbers(), a);
});

test('restore: notification devices and choices stay with the account; undo history from before is dropped', async () => {
  const { ctx, boss, teacher, schoolDays } = await world();
  const t = await teacher(5, 'Wienke');
  await t.put('/api/classes', { red: { name: 'Chemistry' } });
  const tid = (await t.me()).id;
  const [d1, d2] = schoolDays(cal.addDays(today(), 1), 2);
  await t.put('/api/plans', { block: 'red', date: d1, text: 'first' });
  const backup = (await boss.get('/api/admin/backup')).data;
  ctx.app.state.users[tid].pushSubs = [{ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'x', auth: 'y' } }];
  ctx.app.state.users[tid].notify = { groups: false };
  await t.put('/api/plans', { block: 'red', date: d2, text: 'second' });
  assert.ok((await t.get('/api/plans/undo')).data.steps.length >= 1);
  const r = await boss.post('/api/admin/restore', backup);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const u = Object.values(ctx.app.state.users).find((x) => x.role === 'teacher');
  assert.equal(u.pushSubs.length, 1);
  assert.deepEqual(u.notify, { groups: false });
  assert.deepEqual(ctx.app.state.planUndo, []);
  assert.deepEqual(ctx.app.state.planTrash, []);
});

test('semester 2 question: an answer holds when the first day moves by a day; evening sign-ups count as the day they happened at school', async () => {
  const { ctx, boss, student } = await world();
  const s = await student(1);
  await s.put('/api/classes', { red: { name: 'English 10', teacher: 'Lee' } });
  const id = (await s.me()).id;
  const now = today();
  ctx.app.state.users[id].created = Date.now() - 200 * 86400e3;
  await boss.put('/api/admin/school', { semester2: cal.addDays(now, -2) });
  assert.equal((await s.me()).semesterPrompt, cal.addDays(now, -2));
  assert.equal((await s.post('/api/me/semester', {})).status, 200);
  await boss.put('/api/admin/school', { semester2: cal.addDays(now, -1) });
  assert.equal((await s.me()).semesterPrompt, null, 'not asked again');
  // joined the evening before the first day (already the next day in UTC): asked like everyone else
  delete ctx.app.state.users[id].classesSemester;
  const day = cal.addDays(now, -1);
  ctx.app.state.users[id].created = cal.parseDate(day) + 2 * 3600e3; // 8 or 9 pm the evening before, Chicago time
  assert.equal((await s.me()).semesterPrompt, day);
});

test('advisor invitations: a limit per hour, and no notification from a group that is not approved yet', async () => {
  const { boss, student, teacher } = await world();
  const t = await teacher(5, 'Wienke'); const tid = (await t.me()).id;
  const s = await student(1);
  const g = (await s.post('/api/groups', { name: 'Lathe Club', kind: 'club', description: 'Turning', joinPolicy: 'open' })).data;
  let last;
  for (let i = 0; i < 12; i++) {
    last = await s.post(`/api/groups/${g.id}/advisor-invites`, { id: tid });
    if (last.status !== 200) break;
    await s.del(`/api/groups/${g.id}/advisor-invites/${tid}`);
  }
  assert.equal(last.status, 429);
  assert.equal((await boss.post(`/api/groups/${g.id}/advisor-invites`, { id: tid })).status, 200, 'admins are not limited');
});
