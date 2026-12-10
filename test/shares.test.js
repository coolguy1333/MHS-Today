'use strict';
// Public share links (src/shares.js): what a stranger with the link can read, what they never can,
// and how a link is turned off (by its owner, by running out, by an admin, or for the whole school).
const test = require('node:test');
const assert = require('node:assert/strict');
const cal = require('../public/js/calendar.js');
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
async function school() {
  const ctx = await startApp({ mock });
  const boss = await as(ctx, 99, { email: 'admin@school.test', given_name: 'Ada' });
  const t = await as(ctx, 5, { given_name: 'Jason', family_name: 'Wienke', name: 'Jason Wienke' }, { role: 'teacher' });
  assert.equal((await boss.put(`/api/admin/users/${(await t.me()).id}`, { teacherApproved: true })).status, 200);
  assert.equal((await boss.put('/api/admin/shares', { mode: 'on' })).status, 200); // students too (the default is teachers only)
  const kim = await as(ctx, 1, { given_name: 'Kim', family_name: 'Lee', name: 'Kim Lee' });
  const ben = await as(ctx, 2, { given_name: 'Ben' });
  let mon = cal.addDays(cal.schoolNow('America/Chicago').date, 1);
  while (new Date(cal.parseDate(mon)).getUTCDay() !== 1) mon = cal.addDays(mon, 1);
  const day = (n) => cal.addDays(mon, n);
  assert.equal((await boss.put('/api/admin/calendar', { anchorDate: mon, anchorLetter: 'A' })).status, 200);
  await t.put('/api/classes', { red: { name: 'English 10' }, blue: { name: 'English 11' } });
  await kim.put('/api/classes', { red: { name: 'English 10', teacher: 'Wienke', room: '204' }, yellow: { name: 'Band', teacher: 'Ortiz', room: 'B1' } });
  const anon = ctx.client(); // nobody signed in
  const open = async (link) => anon.get(`/api/share/${link.url.split('#t=')[1]}`);
  return { ctx, boss, t, kim, ben, day, anon, open };
}

test('a teacher shares lesson plans: a stranger reads them without signing in, except the hidden ones', async () => {
  const { t, kim, day, open, anon } = await school();
  await t.put('/api/plans', { block: 'red', date: day(0), title: 'Poetry', text: 'Read two poems', homework: 'p. 12' });
  await t.put('/api/plans', { block: 'red', date: day(1), text: 'Teacher notes', private: true });
  await t.put('/api/plans', { block: 'blue', date: day(1), text: 'Essay outlines' });
  const all = await t.post('/api/shares', { kind: 'plans', expires: 'never' });
  assert.equal(all.status, 200, JSON.stringify(all.data));
  assert.match(all.data.url, /\/share\.html#t=[0-9a-f]{48}$/);
  const seen = await open(all.data);
  assert.equal(seen.status, 200);
  assert.deepEqual([seen.data.kind, seen.data.title, seen.data.by], ['plans', 'Lesson plans', 'Jason W.']);
  assert.deepEqual(seen.data.plans.map((p) => `${p.block}:${p.title || p.text}`), ['red:Poetry', 'blue:Essay outlines']);
  assert.equal(JSON.stringify(seen.data).includes('Teacher notes'), false, 'a plan hidden from students is never public');
  assert.equal(seen.data.plans[0].homework, 'p. 12');
  for (const k of ['locked', 'private', 'by', 'updated']) assert.equal(k in seen.data.plans[0], false, k);
  // one class only
  const one = (await t.post('/api/shares', { kind: 'plans', block: 'blue', expires: '30' })).data;
  const blue = (await open(one)).data;
  assert.equal(blue.title, 'English 11: lesson plans');
  assert.deepEqual(blue.plans.map((p) => p.text), ['Essay outlines']);
  assert.ok(one.expires > Date.now() + 29 * 86400e3);
  // students can't share a teacher's plans; bad input is refused; a wrong token says nothing
  assert.equal((await kim.post('/api/shares', { kind: 'plans', expires: 'never' })).status, 403);
  for (const bad of [{ kind: 'grades', expires: 'never' }, { kind: 'plans', block: 'green', expires: 'never' }, { kind: 'plans', expires: 'forever' }]) assert.equal((await t.post('/api/shares', bad)).status, 400, JSON.stringify(bad));
  assert.equal((await anon.get(`/api/share/${'0'.repeat(48)}`)).status, 404);
  assert.equal((await anon.get('/api/share/nope')).status, 404);
  // the owner sees their links and how often they were opened, and turns one off
  const mine = (await t.get('/api/shares')).data;
  assert.equal(mine.links.length, 2);
  assert.equal(mine.links.find((l) => l.id === all.data.id).views, 1);
  assert.equal((await kim.del(`/api/shares/${all.data.id}`)).status, 404, 'not someone else\'s');
  assert.equal((await t.del(`/api/shares/${all.data.id}`)).status, 200);
  assert.equal((await open(all.data)).status, 404);
});

test('a shared calendar and schedule hold only the owner\'s own things and public events', async () => {
  const { kim, ben, day, open } = await school();
  await kim.post('/api/events', { title: 'Bake sale', date: day(2), time: '15:00', location: 'Commons' });
  await ben.post('/api/events', { title: 'Secret party', date: day(3), visibility: 'private', invitees: [] });
  await kim.post('/api/todos', { title: 'Finish essay', due: day(1) });
  await ben.put('/api/classes', { red: { name: 'English 10', teacher: 'Wienke' } });
  await ben.post('/api/classwork', { block: 'red', kind: 'test', title: 'Ben\'s post', due: day(4) });
  const link = await kim.post('/api/shares', { kind: 'calendar', expires: '7' });
  assert.equal(link.status, 200, JSON.stringify(link.data));
  const seen = (await open(link.data)).data;
  assert.deepEqual([seen.kind, seen.by], ['calendar', 'Kim'], 'a student is named by first name only');
  const titles = seen.items.map((i) => i.title);
  assert.ok(titles.includes('Bake sale'), titles.join());
  assert.ok(titles.some((x) => /Finish essay/.test(x)), titles.join());
  assert.equal(titles.some((x) => /Secret party|Ben's post/.test(x)), false, 'never other people\'s posts or private events');
  const sched = (await open((await kim.post('/api/shares', { kind: 'schedule', expires: 'never' })).data)).data;
  assert.deepEqual(sched.classes, { red: { name: 'English 10', room: '204', lunch: null }, yellow: { name: 'Band', room: 'B1', lunch: null } });
  assert.equal(JSON.stringify(sched).includes('Wienke'), false, 'teacher names stay out of a public schedule');
});

test('a group\'s leader shares it: its public events, never its members', async () => {
  const { boss, kim, ben, day, open } = await school();
  const g = (await kim.post('/api/groups', { name: 'Chess Club', kind: 'club', description: 'Tuesdays', joinPolicy: 'open' })).data;
  assert.equal((await kim.post('/api/shares', { kind: 'group', group: g.id, expires: 'never' })).status, 403, 'not before an admin approved it');
  await boss.put(`/api/admin/groups/${g.id}`, { approved: true });
  await kim.post('/api/events', { title: 'Open tournament', date: day(5), groupId: g.id, visibility: 'public' });
  await kim.post('/api/events', { title: 'Officers only', date: day(6), groupId: g.id, visibility: 'group' });
  assert.equal((await ben.post('/api/shares', { kind: 'group', group: g.id, expires: 'never' })).status, 403, 'only its leaders');
  const seen = (await open((await kim.post('/api/shares', { kind: 'group', group: g.id, expires: 'never' })).data)).data;
  assert.deepEqual([seen.title, seen.group.description, seen.group.memberCount], ['Chess Club', 'Tuesdays', 1]);
  assert.deepEqual(seen.events.map((e) => e.title), ['Open tournament']);
  assert.equal('members' in seen.group, false);
});

test('admins see every link, turn one off, and switch public sharing off for students or everyone', async () => {
  const { boss, t, kim, open } = await school();
  const a = (await t.post('/api/shares', { kind: 'plans', expires: 'never' })).data;
  const b = (await kim.post('/api/shares', { kind: 'schedule', expires: 'never' })).data;
  const list = (await boss.get('/api/admin/shares')).data;
  assert.equal(list.mode, 'on');
  assert.deepEqual(list.links.map((l) => `${l.owner}:${l.kind}`).sort(), ['Jason W.:plans', 'Kim L.:schedule']);
  assert.equal(list.links.some((l) => l.url), false, 'the admin list has no working links in it');
  assert.equal((await kim.get('/api/admin/shares')).status, 403);
  // teachers only: the student's link stops (and comes back if the school turns it on again)
  assert.equal((await boss.put('/api/admin/shares', { mode: 'teachers' })).status, 200);
  assert.equal((await open(b)).status, 404);
  assert.equal((await open(a)).status, 200);
  assert.equal((await kim.post('/api/shares', { kind: 'schedule', expires: 'never' })).status, 403);
  assert.equal((await boss.put('/api/admin/shares', { mode: 'off' })).status, 200);
  assert.equal((await open(a)).status, 404);
  assert.equal((await boss.put('/api/admin/shares', { mode: 'sometimes' })).status, 400);
  await boss.put('/api/admin/shares', { mode: 'on' });
  assert.equal((await open(b)).status, 200);
  assert.equal((await boss.del(`/api/admin/shares/${b.id}`)).status, 200);
  assert.equal((await open(b)).status, 404);
});

test('a link runs out by itself, and goes with its owner\'s account', async () => {
  const { ctx, t, open } = await school();
  const a = (await t.post('/api/shares', { kind: 'plans', expires: '7' })).data;
  ctx.app.state.shares[0].expires = Date.now() - 1000;
  assert.equal((await open(a)).status, 404);
  assert.equal((await t.get('/api/shares')).data.links.length, 0);
  const b = (await t.post('/api/shares', { kind: 'plans', expires: 'never' })).data;
  assert.equal((await t.del('/api/me')).status, 200);
  assert.equal((await open(b)).status, 404);
});

test('the school-wide pages can be shared too: calendar, events, lunch and links', async () => {
  const { kim, ben, day, open } = await school();
  await ben.post('/api/events', { title: 'Homecoming', date: day(10) });
  await ben.post('/api/events', { title: 'Invite only', date: day(11), visibility: 'private', invitees: [] });
  const ev = (await open((await kim.post('/api/shares', { kind: 'events', expires: 'never' })).data)).data;
  assert.deepEqual([ev.title, ev.events.map((e) => e.title).join()], ['Events', 'Homecoming']);
  for (const kind of ['school', 'lunch', 'links']) {
    const r = await open((await kim.post('/api/shares', { kind, expires: '30' })).data);
    assert.equal(r.status, 200, kind);
    assert.equal(r.data.kind, kind);
  }
  assert.ok(Array.isArray((await open((await kim.post('/api/shares', { kind: 'links', expires: '30' })).data)).data.links));
});

test('until an admin picks, only approved teachers can make public links', async () => {
  const ctx = await startApp({ mock });
  const boss = await as(ctx, 99, { email: 'admin@school.test', given_name: 'Ada' });
  const t = await as(ctx, 5, { given_name: 'Jason', family_name: 'Wienke' }, { role: 'teacher' });
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  assert.equal((await boss.get('/api/admin/shares')).data.mode, 'teachers');
  assert.equal((await kim.post('/api/shares', { kind: 'schedule', expires: '7' })).status, 403);
  assert.equal((await kim.me()).canShare, false);
  assert.equal((await t.post('/api/shares', { kind: 'school', expires: '7' })).status, 403, 'a teacher still waiting for approval');
  await boss.put(`/api/admin/users/${(await t.me()).id}`, { teacherApproved: true });
  assert.equal((await t.post('/api/shares', { kind: 'school', expires: '7' })).status, 200);
  assert.equal((await t.me()).canShare, true);
});
