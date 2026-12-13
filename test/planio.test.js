'use strict';
// Lesson plans: export to a file, and import with a preview that never overwrites silently.
const test = require('node:test');
const assert = require('node:assert/strict');
const cal = require('../public/js/calendar.js');
const { startApp, closeAll, user } = require('./helpers');
const { startMockGoogle } = require('./mock-google');

let mock;
test.before(async () => { mock = await startMockGoogle(); });
test.after(async () => { await mock.close(); });
test.afterEach(closeAll);

async function setup(ctx) {
  const t = ctx.client(); await t.signIn(mock, user(5, { given_name: 'Jason', family_name: 'Wienke' }), undefined, { role: 'teacher' });
  const boss = ctx.client(); await boss.signIn(mock, user(99, { email: 'admin@school.test' }));
  await boss.put(`/api/admin/users/${(await t.me()).id}`, { teacherApproved: true });
  await t.put('/api/classes', { red: { name: 'Chemistry' }, blue: { name: 'Art' } });
  let d = cal.addDays(cal.schoolNow('America/Chicago').date, 1);
  const days = [];
  while (days.length < 6) { if (cal.dayInfo(cal.emptyCalendar(), d).schoolDay) days.push(d); d = cal.addDays(d, 1); }
  return { t, boss, days };
}
const raw = async (ctx, c, url) => { const r = await fetch(ctx.base + url, { headers: { cookie: c.cookieHeader ? c.cookieHeader() : c.cookie } }); return { status: r.status, type: r.headers.get('content-type'), disp: r.headers.get('content-disposition'), text: await r.text() }; };

test('export: the chosen range and classes as a file that imports again, and a spreadsheet', async () => {
  const ctx = await startApp({ mock });
  const { t, days } = await setup(ctx);
  await t.put('/api/plans', { block: 'red', date: days[0], title: 'Moles', text: '=SUM(A1) in class', homework: 'p. 12', assess: 'quiz', agenda: ['Warm up', 'Lab'], links: [{ url: 'https://example.com/a', label: 'Sheet' }] });
  await t.put('/api/plans', { block: 'red', date: days[1], text: 'Review', noLesson: true });
  await t.put('/api/plans', { block: 'blue', date: days[0], text: 'Line, "shape"', private: true });
  await t.post('/api/plans/lessons/skip', { block: 'blue', date: days[2] });
  const all = await t.get(`/api/plans/export?from=${days[0]}&to=${days[5]}`);
  assert.equal(all.status, 200);
  assert.equal(all.data.format, 'mhs-today-plans');
  assert.deepEqual(all.data.classes, [{ block: 'red', name: 'Chemistry' }, { block: 'blue', name: 'Art' }]);
  assert.deepEqual(all.data.plans.map((p) => [p.block, p.date, p.text]), [['red', days[0], '=SUM(A1) in class'], ['blue', days[0], 'Line, "shape"'], ['red', days[1], 'Review']], 'in date order; the "no new lesson" note is left out');
  const one = all.data.plans[0];
  assert.deepEqual([one.title, one.homework, one.assess, one.agenda, one.links, one.lesson], ['Moles', 'p. 12', 'quiz', ['Warm up', 'Lab'], [{ url: 'https://example.com/a', label: 'Sheet' }], 1]);
  assert.equal(all.data.plans[2].noLesson, true);
  assert.equal(all.data.plans[1].private, true);
  assert.ok(!('id' in one) && !('by' in one), 'no ids');
  // one class, part of the range
  const some = await t.get(`/api/plans/export?from=${days[1]}&to=${days[5]}&classes=red`);
  assert.deepEqual(some.data.plans.map((p) => p.date), [days[1]]);
  assert.equal((await t.get('/api/plans/export?classes=pink')).status, 400);
  assert.equal((await t.get(`/api/plans/export?from=${days[2]}&to=${days[0]}`)).status, 400);
  // students have no plans to export
  const kim = ctx.client(); await kim.signIn(mock, user(1));
  assert.equal((await kim.get('/api/plans/export')).status, 403);
  // the spreadsheet: one row a plan, cells that can't become formulas
  const csv = await t.get(`/api/plans/export?from=${days[0]}&to=${days[5]}&format=csv`);
  const text = typeof csv.data === 'string' ? csv.data : csv.text;
  assert.match(text, /^﻿?Date,Class,Block,Lesson,Title,In class,Goal,Steps,Homework,Quiz or test,Links,Hidden from students\r\n/);
  assert.match(text, new RegExp(`${days[0]},Chemistry,red,1,Moles,'=SUM\\(A1\\) in class,,Warm up \\| Lab,p\\. 12,quiz,Sheet: https://example.com/a,\\r\\n`));
  assert.match(text, /Art,blue,1,,"Line, ""shape""",,,,,,yes\r\n/);
});

test('import: previewed first, checked on the server, and never over a plan unless asked', async () => {
  const ctx = await startApp({ mock });
  const { t, days } = await setup(ctx);
  await t.put('/api/plans', { block: 'red', date: days[0], text: 'Mine' });
  await t.put('/api/plans', { block: 'red', date: days[1], text: 'Same' });
  const plans = [
    { block: 'red', date: days[0], text: 'From the file', title: 'Unit 1' },
    { block: 'red', date: days[1], text: 'Same' },
    { block: 'red', date: days[2], text: 'New one', homework: 'Read', agenda: ['a', 'b'], noLesson: true, id: 'x', by: 'someone', lesson: 44 },
    { block: 'blue', date: days[2], text: 'Art plan', links: [{ url: 'https://example.com/x' }] }
  ];
  const count = async () => (await t.get(`/api/plans?from=${days[0]}&to=${days[5]}`)).data.length;
  // a preview changes nothing and says what would happen
  const dry = await t.post('/api/plans/import', { plans, dryRun: true });
  assert.equal(dry.status, 200);
  assert.deepEqual([dry.data.add, dry.data.replace, dry.data.skip, dry.data.same, dry.data.dryRun], [2, 0, 1, 1, true]);
  assert.deepEqual(dry.data.rows.map((r) => r.status), ['skip', 'same', 'add', 'add']);
  assert.equal(await count(), 2);
  assert.deepEqual((await t.post('/api/plans/import', { plans, dryRun: true, conflicts: 'replace' })).data.replace, 1);
  // the default keeps the teacher's own plan
  const done = await t.post('/api/plans/import', { plans });
  assert.deepEqual([done.data.add, done.data.replace, done.data.skip], [2, 0, 1]);
  let now = (await t.get(`/api/plans?from=${days[0]}&to=${days[5]}`)).data;
  assert.equal(now.find((p) => p.block === 'red' && p.date === days[0]).text, 'Mine', 'not overwritten');
  const added = now.find((p) => p.block === 'red' && p.date === days[2]);
  assert.deepEqual([added.text, added.homework, added.agenda, added.noLesson, added.lesson], ['New one', 'Read', ['a', 'b'], true, null], 'its parts, not its ids or lesson number');
  assert.equal(now.find((p) => p.block === 'blue').links[0].url, 'https://example.com/x');
  // 'replace' is the teacher's choice, and one Undo takes the whole import back
  const over = await t.post('/api/plans/import', { plans, conflicts: 'replace' });
  assert.deepEqual([over.data.add, over.data.replace, over.data.same], [0, 1, 3]);
  now = (await t.get(`/api/plans?from=${days[0]}&to=${days[5]}`)).data;
  assert.deepEqual([now[0].text, now[0].title], ['From the file', 'Unit 1']);
  assert.equal((await t.post('/api/plans/undo', {})).status, 200);
  assert.equal((await t.get(`/api/plans?from=${days[0]}&to=${days[0]}`)).data[0].text, 'Mine');
  // everything is checked: nothing is saved when one plan is wrong
  const before = await count();
  for (const bad of [
    [{ block: 'pink', date: days[3], text: 'x' }], // not their class
    [{ block: 'red', date: '2019-01-07', text: 'x' }], // too long ago
    [{ block: 'red', date: 'soon', text: 'x' }],
    [{ block: 'red', date: days[3], text: 'x' }, { block: 'red', date: days[3], text: 'y' }], // two on one day
    [{ block: 'red', date: days[3], text: 'ok' }, { block: 'red', date: days[4], text: 'x', links: [{ url: 'javascript:alert(1)' }] }],
    [{ block: 'red', date: days[3], text: 'ok' }, 'nope'],
    []
  ]) assert.equal((await t.post('/api/plans/import', { plans: bad })).status, 400, JSON.stringify(bad));
  assert.equal((await t.post('/api/plans/import', { plans: Array.from({ length: 1001 }, () => ({ block: 'red', date: days[3], text: 'x' })) })).status, 400);
  assert.equal((await t.post('/api/plans/import', {})).status, 400);
  assert.equal(await count(), before);
  // HTML stays text; students can't import
  await t.post('/api/plans/import', { plans: [{ block: 'red', date: days[4], text: '<img src=x onerror=alert(1)>' }] });
  assert.equal((await t.get(`/api/plans?from=${days[4]}&to=${days[4]}`)).data[0].text, '<img src=x onerror=alert(1)>');
  const kim = ctx.client(); await kim.signIn(mock, user(1));
  assert.equal((await kim.post('/api/plans/import', { plans })).status, 403);
});
