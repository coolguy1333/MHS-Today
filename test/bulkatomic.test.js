'use strict';
// POST /api/plans/bulk and the lesson changes are all-or-nothing: when one item fails midway, plans
// already changed by the same request are put back exactly as they were.
const test = require('node:test');
const assert = require('node:assert/strict');
const cal = require('../public/js/calendar.js');
const { startApp, closeAll, user } = require('./helpers');
const { startMockGoogle } = require('./mock-google');

let mock;
test.before(async () => { mock = await startMockGoogle(); });
test.after(async () => { await mock.close(); });
test.afterEach(closeAll);

test('bulk: a failure midway (the per-teacher cap) leaves plans already edited by the request unchanged', async () => {
  const ctx = await startApp({ mock });
  const t = ctx.client();
  assert.equal((await t.signIn(mock, user(5, { given_name: 'Jason', family_name: 'Wienke' }), undefined, { role: 'teacher' })).status, 302);
  const boss = ctx.client();
  assert.equal((await boss.signIn(mock, user(99, { email: 'admin@school.test', given_name: 'Ada' }))).status, 302);
  assert.equal((await boss.put(`/api/admin/users/${(await t.me()).id}`, { teacherApproved: true })).status, 200);
  const blocks = ['yellow', 'red', 'pink', 'green', 'orange', 'purple'];
  await t.put('/api/classes', Object.fromEntries(blocks.map((b) => [b, { name: `Class ${b}` }])));
  const t0 = cal.schoolNow('America/Chicago').date;
  const combos = [];
  for (let i = -50; i < 300; i++) for (const block of blocks) combos.push({ block, date: cal.addDays(t0, i) });
  assert.ok(combos.length > 1501);
  for (let i = 0; i < 1500; i += 60) {
    const r = await t.post('/api/plans/bulk', { plans: combos.slice(i, i + 60).map((c) => ({ ...c, text: 'x' })) });
    assert.equal(r.status, 200, `batch ${i}`);
  }
  const first = combos[0];
  const bad = await t.post('/api/plans/bulk', { plans: [{ ...first, text: 'CHANGED', homework: 'HW' }, { ...combos[1500], text: 'one too many' }] });
  assert.equal(bad.status, 400);
  const plans = (await t.get(`/api/plans?from=${first.date}&to=${first.date}`)).data;
  const p = plans.find((x) => x.block === first.block);
  assert.deepEqual([p.text, p.homework], ['x', ''], 'the edit made before the failure was rolled back');
  assert.equal((await t.get(`/api/plans?from=${combos[1500].date}&to=${combos[1500].date}`)).data.filter((x) => x.block === combos[1500].block).length, 0);
});
