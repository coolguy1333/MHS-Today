'use strict';
// Club advisors, and graduation day (seniors archived, everyone else moves up a grade).
const test = require('node:test');
const assert = require('node:assert/strict');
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
const today = () => cal.schoolNow('America/Chicago').date;

test('advisors: only admins make one; an advisor runs the group like a leader; the advisor\'s name shows', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const lead = await as(ctx, 1, { given_name: 'Lea' });
  const teach = await as(ctx, 2, { given_name: 'Tom', email: 'wienke@school.test' });
  const gid = (await lead.post('/api/groups', { name: 'Robotics', kind: 'club', joinPolicy: 'open', advisor: ' Mr. Wienke ' })).data.id;
  await boss.put(`/api/admin/groups/${gid}`, { approved: true });
  await teach.post(`/api/groups/${gid}/join`);
  const tid = (await teach.me()).id;
  assert.equal((await lead.put(`/api/groups/${gid}/members/${tid}`, { role: 'advisor' })).status, 403, 'leaders can\'t make advisors');
  const g = (await boss.put(`/api/groups/${gid}/members/${tid}`, { role: 'advisor' })).data;
  assert.equal(g.advisor, 'Mr. Wienke');
  assert.deepEqual(g.members.map((m) => [m.name, m.role]), [['Tom T.', 'advisor'], ['Lea T.', 'leader']], 'advisors listed first');
  assert.equal((await lead.put(`/api/groups/${gid}/members/${tid}`, { role: 'member' })).status, 403, 'leaders can\'t remove an advisor');
  // the advisor manages it: edits, posts group events, and is enough of a leader for the student leader to leave
  assert.equal((await teach.put(`/api/groups/${gid}`, { description: 'Build season!' })).status, 200);
  assert.equal((await teach.post('/api/events', { title: 'Build night', date: cal.addDays(today(), 2), visibility: 'group', groupId: gid })).status, 200);
  assert.equal((await lead.post(`/api/groups/${gid}/leave`)).status, 200);
  assert.equal((await teach.get(`/api/groups/${gid}`)).data.myRole, 'advisor');
});

test('graduation: seniors archived (no sign-in, out of search and friends lists), the rest move up; restore; deleted after 90 days', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const sam = await as(ctx, 1, { given_name: 'Sam' });
  const jo = await as(ctx, 2, { given_name: 'Jo' });
  await sam.put('/api/me', { grade: 12 });
  await jo.put('/api/me', { grade: 10 });
  await sam.post('/api/friends/request', { code: (await jo.me()).friendCode });
  await jo.post('/api/friends/request', { code: (await sam.me()).friendCode });
  const samId = (await sam.me()).id;

  assert.equal((await boss.put('/api/admin/school', { graduation: 'soon' })).status, 400);
  await boss.put('/api/admin/school', { graduation: cal.addDays(today(), 3) });
  let st = (await boss.get('/api/admin/status')).data;
  assert.deepEqual([st.graduation, st.seniors, st.archived], [cal.addDays(today(), 3), 1, 0]);
  ctx.app.runMaintenance();
  assert.ok(!ctx.app.state.users[samId].archived, 'not before the day');

  await boss.put('/api/admin/school', { graduation: today() });
  ctx.app.runMaintenance();
  ctx.app.runMaintenance(); // only once per graduation day
  assert.ok(ctx.app.state.users[samId].archived);
  assert.equal((await jo.me()).grade, 11, 'everyone else moves up a grade');
  assert.equal((await sam.get('/api/me')).data.user, null, 'signed out');
  const again = ctx.client();
  const r = await again.signIn(mock, user(1, { given_name: 'Sam' }), undefined, { agree: false });
  assert.equal(r.headers.get('location'), '/login.html?error=archived');
  assert.deepEqual((await jo.get('/api/friends')).data.friends, [], 'gone from friends lists');
  assert.deepEqual((await jo.post('/api/friends/search', { q: 'Sam' })).data.results, []);
  st = (await boss.get('/api/admin/status')).data;
  assert.deepEqual([st.seniors, st.archived], [0, 1]);
  const audit = (await boss.get('/api/admin/audit?q=graduation')).data.entries;
  assert.deepEqual(audit[0].detail, { date: today(), archived: 1, movedUp: 1 });

  // an admin can restore someone archived by mistake
  assert.equal((await boss.put(`/api/admin/users/${samId}`, { archived: true })).status, 400);
  await boss.put(`/api/admin/users/${samId}`, { archived: false });
  assert.equal((await again.signIn(mock, user(1, { given_name: 'Sam' }))).headers.get('location'), '/index.html', 'signs in again');
  // archived accounts are deleted 90 days later
  await boss.put('/api/admin/school', { graduation: cal.addDays(today(), 1) });
  ctx.app.state.users[samId].archived = { at: Date.now(), deleteAfter: Date.now() - 1 };
  ctx.app.runMaintenance();
  assert.equal(ctx.app.state.users[samId], undefined);
});

test('semester 2: everyone with classes is asked once whether they are still right', async () => {
  const ctx = await startApp({ mock });
  const boss = ctx.client(); await boss.signIn(mock, user(99, { email: 'admin@school.test' }));
  const kim = ctx.client(); await kim.signIn(mock, user(1));
  const now = cal.schoolNow('America/Chicago').date;
  const prompt = async (c) => (await c.me()).semesterPrompt;
  await kim.put('/api/classes', { red: { name: 'English 10', teacher: 'Lee' } });
  const old = () => { for (const u of Object.values(ctx.app.state.users)) u.created = Date.now() - 200 * 86400e3; };
  old();
  assert.equal(await prompt(kim), null, 'no semester day known: nobody is asked');
  // worked out from the calendar: the first school day after the "End of SEM 1" days off
  let fri = cal.addDays(now, -20); while (new Date(cal.parseDate(fri)).getUTCDay() !== 5) fri = cal.addDays(fri, 1);
  await boss.put('/api/admin/calendar', { anchorDate: cal.addDays(fri, -30), anchorLetter: 'A', noSchool: { [fri]: 'Professional Development Day (End of SEM 1)' } });
  const start = cal.addDays(fri, 3); // the Monday after
  assert.equal((await boss.get('/api/admin/status')).data.semester2Day, start);
  assert.equal(await prompt(kim), start);
  // "they're the same" answers it
  assert.equal((await kim.post('/api/me/semester', {})).status, 200);
  assert.equal(await prompt(kim), null);
  // an admin's own date wins; saving My classes answers it too
  assert.equal((await boss.put('/api/admin/school', { semester2: 'soon' })).status, 400);
  assert.equal((await kim.put('/api/admin/school', { semester2: now })).status, 403);
  assert.equal((await boss.put('/api/admin/school', { semester2: now })).status, 200);
  assert.equal((await boss.get('/api/admin/status')).data.graduation, null, 'the graduation day is untouched');
  assert.equal(await prompt(kim), now);
  await kim.put('/api/classes', { red: { name: 'English 10', teacher: 'Lee' }, blue: { name: 'Art', teacher: 'Poe' } });
  assert.equal(await prompt(kim), null);
  // not asked: no classes yet, joined this semester, before the day, or long after it
  const ben = ctx.client(); await ben.signIn(mock, user(2)); old();
  assert.equal(await prompt(ben), null, 'no classes to update');
  // a first day that moves a little (a snow day, a corrected date) doesn't ask again; a different one does
  await boss.put('/api/admin/school', { semester2: cal.addDays(now, -5) });
  assert.equal(await prompt(kim), null, 'answered within a week of this day');
  await boss.put('/api/admin/school', { semester2: cal.addDays(now, -10) });
  assert.equal(await prompt(kim), cal.addDays(now, -10));
  ctx.app.state.users[(await kim.me()).id].created = Date.now();
  assert.equal(await prompt(kim), null, 'joined after semester 2 began');
  old();
  await boss.put('/api/admin/school', { semester2: cal.addDays(now, 3) });
  assert.equal(await prompt(kim), null, 'not before the day');
  await boss.put('/api/admin/school', { semester2: cal.addDays(now, -60) });
  assert.equal(await prompt(kim), null, 'the question stops after 45 days');
  await boss.put('/api/admin/school', { semester2: null });
  assert.equal(await prompt(kim), start, 'cleared: back to the calendar');
});

test('semester end dates: saved with the same checks, in order, and used before the calendar guess', async () => {
  const ctx = await startApp({ mock });
  const boss = ctx.client(); await boss.signIn(mock, user(99, { email: 'admin@school.test' }));
  const kim = ctx.client(); await kim.signIn(mock, user(1));
  const now = cal.schoolNow('America/Chicago').date;
  const status = async () => (await boss.get('/api/admin/status')).data;
  // the calendar says semester 1 ended a while ago; the admin's last day of semester 1 wins over it
  let fri = cal.addDays(now, -40); while (new Date(cal.parseDate(fri)).getUTCDay() !== 5) fri = cal.addDays(fri, 1);
  await boss.put('/api/admin/calendar', { anchorDate: cal.addDays(fri, -30), anchorLetter: 'A', noSchool: { [fri]: 'End of SEM 1' } });
  const end1 = cal.addDays(fri, 12); // a Wednesday
  assert.equal((await boss.put('/api/admin/school', { semester1End: end1 })).status, 200);
  let s = await status();
  assert.equal(s.semester1End, end1);
  assert.equal(s.semester2Day, cal.addDays(end1, 1), 'semester 2 starts the school day after semester 1 ends');
  assert.deepEqual(s.semesters, { semester1End: end1, semester2: cal.addDays(end1, 1), semester2End: null });
  assert.deepEqual((await kim.get('/api/calendar')).data.semesters, s.semesters, 'everyone gets the same dates');
  // same checks as the other dates
  assert.equal((await boss.put('/api/admin/school', { semester2End: 'june' })).status, 400);
  assert.equal((await boss.put('/api/admin/school', { semester2End: cal.addDays(now, 500) })).status, 400);
  assert.equal((await kim.put('/api/admin/school', { semester2End: cal.addDays(now, 90) })).status, 403);
  // and they have to be in order
  assert.equal((await boss.put('/api/admin/school', { semester2End: cal.addDays(end1, -1) })).status, 400);
  assert.equal((await boss.put('/api/admin/school', { semester2: end1 })).status, 400);
  assert.equal((await boss.put('/api/admin/school', { semester2End: cal.addDays(now, 90) })).status, 200);
  s = await status();
  assert.equal(s.semester2End, cal.addDays(now, 90));
  assert.equal(s.graduation, null, 'the graduation day is untouched');
  // nobody is asked about their classes once the year is over
  await kim.put('/api/classes', { red: { name: 'English 10', teacher: 'Lee' } });
  for (const u of Object.values(ctx.app.state.users)) { u.created = Date.now() - 300 * 86400e3; delete u.classesSemester; }
  assert.equal((await kim.me()).semesterPrompt, cal.addDays(end1, 1));
  ctx.app.state.school.semester2End = cal.addDays(now, -1);
  assert.equal((await kim.me()).semesterPrompt, null);
  // clearing goes back to the calendar
  assert.equal((await boss.put('/api/admin/school', { semester1End: null, semester2End: null })).status, 200);
  s = await status();
  assert.equal(s.semesters.semester2, cal.addDays(fri, 3));
  assert.equal(s.semesters.semester1End, cal.addDays(fri, -1), 'worked out: the school day before semester 2');
});

test('inactive accounts: a year without signing in archives them like graduates, deleted 90 days later; admins never', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const helper = await as(ctx, 2, { given_name: 'Hana' });
  await boss.put(`/api/admin/users/${(await helper.me()).id}`, { admin: true });
  const gone = await as(ctx, 3, { given_name: 'Gone' });
  const here = await as(ctx, 4, { given_name: 'Here' });
  const goneId = (await gone.me()).id, hereId = (await here.me()).id, helperId = (await helper.me()).id;
  const year = 366 * 86400e3;
  for (const id of [goneId, helperId]) Object.assign(ctx.app.state.users[id], { lastLogin: Date.now() - year, lastSeen: Date.now() - year, created: Date.now() - 2 * year });
  ctx.app.state.users[hereId].lastLogin = Date.now() - 364 * 86400e3; // signed in within the year
  ctx.app.runMaintenance();
  const u = ctx.app.state.users;
  assert.equal(u[goneId].archived.reason, 'inactive');
  assert.ok(Math.abs(u[goneId].archived.deleteAfter - Date.now() - 90 * 86400e3) < 60e3);
  assert.equal(u[helperId].archived, undefined, 'admins are never archived this way');
  assert.equal(u[hereId].archived, undefined);
  assert.equal(await gone.me(), null, 'signed out');
  assert.equal((await gone.signIn(mock, user(3, { given_name: 'Gone' }))).headers.get('location'), '/login.html?error=inactive');
  const row = (await boss.get('/api/admin/users')).data.find((x) => x.id === goneId);
  assert.equal(row.archived.reason, 'inactive');
  // an admin can restore it; it then gets a fresh year
  await boss.put(`/api/admin/users/${goneId}`, { archived: false });
  ctx.app.runMaintenance();
  assert.equal(u[goneId].archived, undefined);
  // 90 days after archiving, it's deleted for good
  u[goneId].lastSeen = u[goneId].lastLogin = Date.now() - year;
  ctx.app.runMaintenance();
  u[goneId].archived.deleteAfter = Date.now() - 1;
  ctx.app.runMaintenance();
  assert.equal(u[goneId], undefined);
});

test('left the school: only owners can mark it; archived like a graduate and deleted 90 days later', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const helper = await as(ctx, 2, { given_name: 'Hana' });
  const helperId = (await helper.me()).id;
  await boss.put(`/api/admin/users/${helperId}`, { admin: true });
  const kid = await as(ctx, 3, { given_name: 'Kim' });
  const kidId = (await kid.me()).id;
  assert.equal((await helper.put(`/api/admin/users/${kidId}`, { left: true })).status, 403, 'admins who are not owners cannot');
  assert.equal((await boss.put(`/api/admin/users/${kidId}`, { left: 'yes' })).status, 400);
  assert.equal((await boss.put(`/api/admin/users/${helperId}`, { left: true })).status, 400, 'not an admin or owner');
  assert.equal((await boss.put(`/api/admin/users/${kidId}`, { left: true })).status, 200);
  assert.equal(ctx.app.state.users[kidId].archived.reason, 'left');
  assert.equal(await kid.me(), null);
  assert.equal((await kid.signIn(mock, user(3, { given_name: 'Kim' }))).headers.get('location'), '/login.html?error=left');
  assert.equal((await boss.put(`/api/admin/users/${kidId}`, { left: true })).status, 400, 'already archived');
  ctx.app.state.users[kidId].archived.deleteAfter = Date.now() - 1;
  ctx.app.runMaintenance();
  assert.equal(ctx.app.state.users[kidId], undefined);
});
