'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const cal = require('../public/js/calendar.js');
const { startApp, closeAll, user } = require('./helpers');
const { startMockGoogle } = require('./mock-google');
let mock;
test.before(async () => { mock = await startMockGoogle(); });
test.after(async () => { await mock.close(); });
test.afterEach(closeAll);
async function as(ctx, n, extra, opts) { const c = ctx.client(); assert.equal((await c.signIn(mock, user(n, extra), undefined, opts)).status, 302); return c; }
async function school() {
  const ctx = await startApp({ mock });
  const boss = await as(ctx, 99, { email: 'admin@school.test', given_name: 'Ada' });
  const t = await as(ctx, 5, { given_name: 'Jason', family_name: 'Wienke' }, { role: 'teacher' });
  await boss.put(`/api/admin/users/${(await t.me()).id}`, { teacherApproved: true });
  assert.equal((await boss.put('/api/admin/shares', { mode: 'on' })).status, 200); // students too (the default is teachers only)
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  let mon = cal.addDays(cal.schoolNow('America/Chicago').date, 1);
  while (new Date(cal.parseDate(mon)).getUTCDay() !== 1) mon = cal.addDays(mon, 1);
  const day = (n) => cal.addDays(mon, n);
  await boss.put('/api/admin/calendar', { anchorDate: mon, anchorLetter: 'A' });
  await t.put('/api/classes', { red: { name: 'English 10' }, blue: { name: 'English 10' } });
  await kim.put('/api/classes', { red: { name: 'English 10', teacher: 'Wienke' } });
  return { ctx, boss, t, kim, day, mon };
}
const rel = (mon, d) => (cal.parseDate(d) - cal.parseDate(mon)) / 86400e3;

test('bumping a linked class forward moves its lessons too: never two plans on one day', async () => {
  const { t, day, mon } = await school();
  assert.equal((await t.post('/api/plans/courses', { name: 'Eng', blocks: ['red', 'blue'], start: day(0) })).status, 200);
  assert.equal((await t.put('/api/plans', { block: 'red', date: day(0), text: 'ordinary', lesson: null })).status, 200);
  assert.equal((await t.put('/api/plans', { block: 'red', date: day(1), text: 'lesson one' })).status, 200);
  const red = async () => (await t.get(`/api/plans?from=${day(-7)}&to=${day(60)}`)).data.filter((p) => p.block === 'red').map((p) => `${rel(mon, p.date)}:${p.text}`).sort();
  const days = (list) => list.map((x) => x.split(':')[0]);
  assert.equal((await t.post('/api/plans/bump', { date: day(0), block: 'red', dir: 'forward' })).status, 200);
  let now = await red();
  assert.equal(new Set(days(now)).size, now.length, `one plan a day: ${now}`);
  assert.equal(now.length, 2);
  assert.equal((await t.post('/api/plans/bump', { date: day(0), block: 'red', dir: 'back' })).status, 200);
  now = await red();
  assert.equal(new Set(days(now)).size, now.length, `one plan a day: ${now}`);
  assert.deepEqual(now, ['0:ordinary', '1:lesson one']);
});

test('a copy of a private plan stays private', async () => {
  const { t, kim, day } = await school();
  await t.put('/api/plans', { block: 'red', date: day(0), text: 'secret notes', private: true });
  const r = await t.post('/api/plans/move', { from: { block: 'red', date: day(0) }, to: { block: 'red', date: day(1) }, mode: 'copy' });
  assert.equal(r.data.plan.private, true);
  assert.deepEqual((await kim.get(`/api/plans?from=${day(0)}&to=${day(7)}`)).data, []);
});

test('a private plan on a linked class does not become the lesson the other section shows', async () => {
  const { t, day } = await school();
  await t.post('/api/plans/courses', { name: 'Eng', blocks: ['red', 'blue'], start: day(0) });
  assert.equal((await t.put('/api/plans', { block: 'red', date: day(0), text: 'secret notes', private: true })).status, 200);
  const blue = (await t.get(`/api/plans?from=${day(-7)}&to=${day(60)}`)).data.filter((p) => p.block === 'blue');
  assert.ok(!blue.some((p) => p.text === 'secret notes'));
});

test('a calendar share link leaves out an event hidden by reports', async () => {
  const { ctx, kim, day } = await school();
  const ev = await kim.post('/api/events', { title: 'Bad event', date: day(2), time: '15:00', visibility: 'public' });
  const s = await kim.post('/api/shares', { kind: 'calendar', expires: '7' });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  const anon = ctx.client(), tok = s.data.url.split('#t=')[1];
  assert.deepEqual((await anon.get(`/api/share/${tok}`)).data.items.map((i) => i.title), ['Bad event']);
  for (const n of [11, 12, 13]) assert.equal((await (await as(ctx, n)).post('/api/reports', { kind: 'event', ref: { id: ev.data.id }, reason: 'inappropriate' })).status, 200);
  assert.deepEqual((await anon.get(`/api/share/${tok}`)).data.items, []);
});

test('undo cannot bring back a plan an admin removed', async () => {
  const { ctx, t, kim, boss, day } = await school();
  await t.put('/api/plans', { block: 'red', date: day(0), text: 'offensive stuff' });
  await t.post('/api/plans/move', { from: { block: 'red', date: day(0) }, to: { block: 'red', date: day(1) }, mode: 'move' });
  const seen = (await kim.get(`/api/plans?from=${day(0)}&to=${day(7)}`)).data;
  const kids = [kim, await as(ctx, 21, {}), await as(ctx, 22, {})];
  for (const k of kids.slice(1)) await k.put('/api/classes', { red: { name: 'English 10', teacher: 'Wienke' } });
  for (const k of kids) assert.equal((await k.post('/api/reports', { kind: 'plan', ref: { id: seen[0].id }, reason: 'inappropriate' })).status, 200);
  const q = (await boss.get('/api/admin/reports')).data; const item = (q.items || q.open || q)[0];
  assert.equal((await boss.post(`/api/admin/reports/${item.id}/remove`, {})).status, 200);
  await t.post('/api/plans/undo', {});
  assert.deepEqual((await kim.get(`/api/plans?from=${day(0)}&to=${day(7)}`)).data, []);
  assert.ok(!(await t.get(`/api/plans?from=${day(0)}&to=${day(7)}`)).data.some((p) => p.text === 'offensive stuff'));
});

test('the undo history has a size limit', async () => {
  const { ctx, t, day } = await school();
  const plans = [];
  for (let i = 0; i < 30; i++) plans.push({ block: 'red', date: day(i), text: 'x'.repeat(590), objective: 'o'.repeat(190), homework: 'h'.repeat(290), agenda: Array(8).fill('a'.repeat(110)) });
  assert.equal((await t.post('/api/plans/bulk', { plans })).status, 200);
  for (let i = 0; i < 30; i++) assert.equal((await t.post('/api/plans/bump', { date: day(0), block: 'red', dir: 'forward' })).status, 200);
  assert.ok(JSON.stringify(ctx.app.state.planUndo).length < 900e3, `undo history is ${JSON.stringify(ctx.app.state.planUndo).length} bytes`);
  assert.equal((await t.post('/api/plans/undo', {})).status, 200, 'the newest step can still be undone');
});

test('undo after a class was renamed puts plans back under the new name', async () => {
  const { t, kim, day } = await school();
  await t.put('/api/plans', { block: 'red', date: day(0), text: 'first' });
  assert.equal((await t.post('/api/plans/clear-day', { date: day(0) })).status, 200);
  assert.equal((await t.put('/api/plans/class-name', { block: 'red', name: 'English Ten' })).status, 200);
  await kim.put('/api/classes', { red: { name: 'English Ten', teacher: 'Wienke' } });
  assert.equal((await t.post('/api/plans/undo', {})).status, 200);
  const mine = (await t.get(`/api/plans?from=${day(0)}&to=${day(7)}`)).data;
  assert.deepEqual(mine.map((p) => `${p.text}:${p.className}`), ['first:English Ten']);
});

test('a custom schedule says so when lunch is put in a period that is not a class', () => {
  const ct = { 'x-a': { label: 'Exam', periods: [{ label: 'Break', start: '10:00', end: '11:00', hour: null, lunch: true }, { label: 'H4', start: '11:00', end: '12:00', hour: 4 }] } };
  assert.ok(cal.calendarProblems({ customTypes: ct }).some((x) => /Lunch has to be in a class period/.test(x)));
  ct['x-a'].periods[0].hour = 3;
  assert.ok(!cal.calendarProblems({ customTypes: ct }).some((x) => /Lunch has to be/.test(x)));
});

test('a teacher\'s link for students: signed in, and only for those who list the teacher', async () => {
  const { ctx, t, kim, day } = await school();
  const id = (await t.me()).id;
  await t.put('/api/plans', { block: 'red', date: day(0), text: 'Read chapter 1' });
  await t.put('/api/plans', { block: 'red', date: day(1), text: 'teacher notes', private: true });
  for (const n of [0, 1, 2, 3]) await t.put('/api/plans', { block: 'blue', date: day(n), text: 'Blue only' }); // (blue meets on some of these)
  assert.equal((await ctx.client().get(`/api/plans/teacher/${id}`)).status, 401, 'signed-out people get nothing');
  const mine = (await kim.get(`/api/plans/teacher/${id}`)).data;
  assert.equal(mine.listed, true);
  assert.deepEqual(mine.classes, [{ block: 'red', name: 'English 10' }]);
  assert.deepEqual(mine.plans.map((p) => p.text), ['Read chapter 1'], 'her class only, never the private plan');
  assert.equal('private' in mine.plans[0] || 'locked' in mine.plans[0] || 'lesson' in mine.plans[0], false);
  const ben = await as(ctx, 31, { given_name: 'Ben' });
  const other = (await ben.get(`/api/plans/teacher/${id}`)).data;
  assert.deepEqual([other.listed, other.plans, other.teacher.lastName], [false, [], 'Wienke'], 'not their teacher yet: told how, shown nothing');
  await ben.put('/api/classes', { blue: { name: 'Eng', teacher: 'Wienke' } });
  assert.deepEqual([...new Set((await ben.get(`/api/plans/teacher/${id}`)).data.plans.map((p) => p.text))], ['Blue only']);
  const self = (await t.get(`/api/plans/teacher/${id}`)).data;
  assert.deepEqual([self.self, [...new Set(self.plans.map((p) => p.text))].sort()], [true, ['Blue only', 'Read chapter 1']]);
  assert.equal((await kim.get('/api/plans/teacher/nobody')).status, 404);
  assert.equal((await kim.get(`/api/plans/teacher/${(await kim.me()).id}`)).status, 404, 'a student is not a teacher');
});
