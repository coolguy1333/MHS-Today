'use strict';
// Plan agenda (ordered steps) and plan templates (a saved day or week to use again).
const test = require('node:test');
const assert = require('node:assert/strict');
const cal = require('../public/js/calendar.js');
const { startApp, closeAll, user } = require('./helpers');
const { startMockGoogle } = require('./mock-google');
const { checkIcs, events } = require('./icscheck');

let mock;
test.before(async () => { mock = await startMockGoogle(); });
test.after(async () => { await mock.close(); });
test.afterEach(closeAll);

async function as(ctx, n, extra, opts) {
  const c = ctx.client();
  assert.equal((await c.signIn(mock, user(n, extra), undefined, opts)).status, 302);
  return c;
}
async function setup(ctx) {
  const t = await as(ctx, 5, { given_name: 'Jason', family_name: 'Wienke' }, { role: 'teacher' });
  const boss = await as(ctx, 99, { email: 'admin@school.test', given_name: 'Ada' });
  assert.equal((await boss.put(`/api/admin/users/${(await t.me()).id}`, { teacherApproved: true })).status, 200);
  await t.put('/api/classes', { red: { name: 'English 10' }, blue: { name: 'English 11' } });
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  await kim.put('/api/classes', { red: { name: 'English 10', teacher: 'Mr. Wienke' } });
  let day = cal.addDays(cal.schoolNow('America/Chicago').date, 1);
  while (!cal.dayInfo(cal.emptyCalendar(), day).schoolDay || new Date(`${day}T12:00:00Z`).getUTCDay() === 0) day = cal.addDays(day, 1);
  assert.equal((await boss.put('/api/admin/calendar', { anchorDate: day, anchorLetter: 'A' })).status, 200);
  return { t, kim, boss, day };
}

test('plans: an ordered agenda (up to 8 steps) is saved, cleaned, in feeds, and kept by older pages', async () => {
  const ctx = await startApp({ mock });
  const { t, kim, day } = await setup(ctx);
  const r = await t.put('/api/plans', { block: 'red', date: day, text: '', agenda: ['Warm up', 'Mini lesson', '', 'Practice', 'a', 'b', 'c', 'd', 'e', 'f'] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.agenda, ['Warm up', 'Mini lesson', 'Practice', 'a', 'b', 'c', 'd']);
  assert.equal((await kim.get(`/api/plans?from=${day}&to=${day}`)).data[0].agenda[0], 'Warm up');
  assert.deepEqual((await t.put('/api/plans', { block: 'red', date: day, text: 'new' })).data.agenda.slice(0, 2), ['Warm up', 'Mini lesson'], 'a text-only save keeps the agenda');
  const { url } = (await kim.post('/api/me/calendar')).data;
  const ics = await (await ctx.client().raw('GET', new URL(url).pathname, { xhr: false })).text();
  checkIcs(ics);
  assert.match(events(ics).find((e) => e.uid.startsWith('plan-')).description, /1\. Warm up\n2\. Mini lesson/);
  assert.equal((await t.put('/api/plans', { block: 'red', date: day, text: '', agenda: [] })).data.deleted, true, 'no parts left: removed');
});

test('plan templates: save a day or a week, replace by name, delete; teachers only; limits and word filter', async () => {
  const ctx = await startApp({ mock });
  const { t, kim, boss } = await setup(ctx);
  const day = await t.post('/api/plans/templates', { name: 'Lab day', kind: 'day', parts: { text: 'Lab', homework: 'Write up', assess: 'quiz', agenda: ['Setup', 'Run'] } });
  assert.equal(day.status, 200);
  assert.deepEqual([day.data.kind, day.data.parts.homework, day.data.parts.agenda], ['day', 'Write up', ['Setup', 'Run']]);
  const week = await t.post('/api/plans/templates', { name: 'Unit 1', kind: 'week', items: [{ n: 0, className: 'English 10', parts: { text: 'Intro' } }, { n: 1, className: 'English 10', parts: { text: '' } }, { n: 99, className: 'x', parts: { text: 'bad n' } }] });
  assert.equal(week.status, 200);
  assert.equal(week.data.items.length, 1, 'empty and out-of-range items are left out');
  assert.equal((await t.get('/api/plans/templates')).data.length, 2);
  const again = await t.post('/api/plans/templates', { name: 'lab DAY', kind: 'day', parts: { text: 'Lab v2' } });
  assert.equal(again.data.id, day.data.id, 'the same name replaces');
  assert.equal((await t.get('/api/plans/templates')).data.length, 2);
  assert.equal((await t.post('/api/plans/templates', { name: 'Empty', kind: 'day', parts: {} })).status, 400);
  assert.equal((await t.post('/api/plans/templates', { name: '', kind: 'day', parts: { text: 'x' } })).status, 400);
  assert.equal((await boss.put('/api/admin/notices', { blockedWords: ['zorkmid'] })).status, 200);
  assert.equal((await t.post('/api/plans/templates', { name: 'zorkmid', kind: 'day', parts: { text: 'x' } })).status, 400);
  assert.equal((await t.post('/api/plans/templates', { name: 'ok', kind: 'day', parts: { text: 'zorkmid' } })).status, 400);
  assert.equal((await kim.get('/api/plans/templates')).status, 403);
  assert.equal((await kim.del(`/api/plans/templates/${day.data.id}`)).status, 404, "not someone else's");
  assert.equal((await t.del(`/api/plans/templates/${day.data.id}`)).status, 200);
  assert.equal((await t.get('/api/plans/templates')).data.length, 1);
});

test('plan templates: the most one teacher can keep is 30', async () => {
  const ctx = await startApp({ mock });
  const { t } = await setup(ctx);
  for (let i = 0; i < 30; i++) assert.equal((await t.post('/api/plans/templates', { name: `T ${i}`, kind: 'day', parts: { text: 'x' } })).status, 200);
  assert.equal((await t.post('/api/plans/templates', { name: 'One more', kind: 'day', parts: { text: 'x' } })).status, 400);
  assert.equal((await t.post('/api/plans/templates', { name: 't 3', kind: 'day', parts: { text: 'y' } })).status, 200, 'replacing one is fine');
});

test('plan templates: kept through backup and restore', async () => {
  const ctx = await startApp({ mock });
  const { t, boss } = await setup(ctx);
  await t.post('/api/plans/templates', { name: 'Keep me', kind: 'day', parts: { text: 'x', links: [{ url: 'https://example.com/a' }] } });
  const backup = (await boss.get('/api/admin/backup')).data;
  assert.equal(backup.planTemplates.length, 1);
  assert.equal((await boss.post('/api/admin/restore', backup)).status, 200);
  assert.equal((await t.get('/api/plans/templates')).data[0].name, 'Keep me');
});
