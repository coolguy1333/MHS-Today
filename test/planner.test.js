'use strict';
// The lesson-plan workspace's backend: structured fields (goal, homework, quiz/test, https links),
// bulk save, old plans still loading, and the fields in student views and calendar feeds.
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
async function teacher(ctx, n) {
  const t = await as(ctx, n, { given_name: 'Jason', family_name: 'Wienke' }, { role: 'teacher' });
  const boss = await as(ctx, 99, { email: 'admin@school.test', given_name: 'Ada' });
  assert.equal((await boss.put(`/api/admin/users/${(await t.me()).id}`, { teacherApproved: true })).status, 200);
  return { t, boss };
}
function schoolDay() {
  const c = cal.emptyCalendar();
  let d = cal.addDays(cal.schoolNow('America/Chicago').date, 1);
  while (!cal.dayInfo(c, d).schoolDay || new Date(`${d}T12:00:00Z`).getUTCDay() === 0) d = cal.addDays(d, 1);
  return d;
}
async function setup(ctx) {
  const { t, boss } = await teacher(ctx, 5);
  await t.put('/api/classes', { red: { name: 'English 10' }, blue: { name: 'English 11' } });
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  await kim.put('/api/classes', { red: { name: 'English 10', teacher: 'Mr. Wienke' } });
  const day = schoolDay();
  assert.equal((await boss.put('/api/admin/calendar', { anchorDate: day, anchorLetter: 'A' })).status, 200);
  return { t, kim, boss, day };
}

test('plans: goal, homework, quiz and https links are saved and students see them', async () => {
  const ctx = await startApp({ mock });
  const { t, kim, day } = await setup(ctx);
  const r = await t.put('/api/plans', {
    block: 'red', date: day, text: 'Read together', objective: 'Compare two poems', homework: 'Finish p. 52', assess: 'quiz',
    links: [{ url: 'https://example.com/poems', label: 'Poems' }]
  });
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.objective, r.data.homework, r.data.assess, r.data.links], ['Compare two poems', 'Finish p. 52', 'quiz', [{ url: 'https://example.com/poems', label: 'Poems' }]]);
  const seen = (await kim.get(`/api/plans?from=${day}&to=${day}`)).data;
  assert.equal(seen.length, 1);
  assert.deepEqual([seen[0].objective, seen[0].homework, seen[0].assess, seen[0].links.length], ['Compare two poems', 'Finish p. 52', 'quiz', 1]);
});

test('plans: a plan with only a goal (no text) is a plan; emptying every part removes it', async () => {
  const ctx = await startApp({ mock });
  const { t, day } = await setup(ctx);
  assert.equal((await t.put('/api/plans', { block: 'red', date: day, text: '', objective: 'Warm up' })).data.objective, 'Warm up');
  assert.equal((await t.get(`/api/plans?from=${day}&to=${day}`)).data.length, 1);
  assert.deepEqual((await t.put('/api/plans', { block: 'red', date: day, text: '', objective: '' })).data, { deleted: true });
  assert.equal((await t.get(`/api/plans?from=${day}&to=${day}`)).data.length, 0);
});

test('plans: links must be plain https addresses to a real host', async () => {
  const ctx = await startApp({ mock });
  const { t, day } = await setup(ctx);
  for (const url of ['http://example.com/a', 'javascript:alert(1)', 'https://user:pw@example.com/', 'https://localhost/x', 'https://192.168.0.1/x', 'https://example.com:8443/x', 'data:text/html,hi', 'example.com', 'https://intranet/x', 'https://pc.local/x']) {
    const r = await t.put('/api/plans', { block: 'red', date: day, text: 'x', links: [{ url, label: 'bad' }] });
    assert.equal(r.status, 400, url);
  }
  assert.equal((await t.get(`/api/plans?from=${day}&to=${day}`)).data.length, 0, 'nothing saved by a refused request');
  const ok = await t.put('/api/plans', { block: 'red', date: day, text: 'x', links: [{ url: 'https://docs.example.org/a?b=1' }, { url: 'https://example.com/2' }, { url: 'https://example.com/3' }, { url: 'https://example.com/4' }] });
  assert.equal(ok.data.links.length, 3, 'at most three links');
});

test('plans: the word filter covers the new fields', async () => {
  const ctx = await startApp({ mock });
  const { t, boss, day } = await setup(ctx);
  assert.equal((await boss.put('/api/admin/notices', { blockedWords: ['zorkmid'] })).status, 200);
  for (const body of [{ text: 'zorkmid' }, { text: 'ok', objective: 'zorkmid' }, { text: 'ok', homework: 'a zorkmid' }, { text: 'ok', links: [{ url: 'https://example.com/a', label: 'zorkmid' }] }]) {
    assert.equal((await t.put('/api/plans', { block: 'red', date: day, ...body })).status, 400, JSON.stringify(body));
  }
});

test('plans: an older page that sends only text keeps the goal, homework and links', async () => {
  const ctx = await startApp({ mock });
  const { t, day } = await setup(ctx);
  await t.put('/api/plans', { block: 'red', date: day, text: 'one', objective: 'Goal', homework: 'HW', assess: 'test', links: [{ url: 'https://example.com/a' }] });
  const r = await t.put('/api/plans', { block: 'red', date: day, text: 'two' });
  assert.deepEqual([r.data.text, r.data.objective, r.data.homework, r.data.assess, r.data.links.length], ['two', 'Goal', 'HW', 'test', 1]);
});

test('plans bulk: saves several at once, all or nothing, and is for approved teachers only', async () => {
  const ctx = await startApp({ mock });
  const { t, kim, day } = await setup(ctx);
  const day2 = cal.addDays(day, 1);
  const ok = await t.post('/api/plans/bulk', { plans: [{ block: 'red', date: day, text: 'A', homework: 'HW' }, { block: 'blue', date: day2, text: 'B' }] });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.plans.length, 2);
  assert.equal((await t.get(`/api/plans?from=${day}&to=${day2}`)).data.length, 2);
  // one bad entry: nothing changes
  const bad = await t.post('/api/plans/bulk', { plans: [{ block: 'red', date: day, text: 'changed' }, { block: 'green', date: day, text: 'no such class' }] });
  assert.equal(bad.status, 400);
  assert.equal((await t.get(`/api/plans?from=${day}&to=${day}`)).data[0].text, 'A');
  assert.equal((await t.post('/api/plans/bulk', { plans: [{ block: 'red', date: day, text: 'x' }, { block: 'red', date: day, text: 'y' }] })).status, 400, 'same slot twice');
  assert.equal((await t.post('/api/plans/bulk', { plans: [] })).status, 400);
  assert.equal((await kim.post('/api/plans/bulk', { plans: [{ block: 'red', date: day, text: 'x' }] })).status, 403);
  // a bulk entry with empty parts removes that plan (a move)
  const mv = await t.post('/api/plans/bulk', { plans: [{ block: 'red', date: day, text: '' }, { block: 'red', date: day2, text: 'A', homework: 'HW' }] });
  assert.equal(mv.status, 200);
  const all = (await t.get(`/api/plans?from=${day}&to=${day2}`)).data;
  assert.deepEqual(all.map((p) => `${p.date}|${p.block}`).sort(), [`${day2}|blue`, `${day2}|red`].sort());
});

test('plans: old plans (text only) still load and show with empty new fields', async () => {
  const ctx = await startApp({ mock });
  const { t, kim, day } = await setup(ctx);
  await t.put('/api/plans', { block: 'red', date: day, text: 'Plain old plan' });
  const plan = (await kim.get(`/api/plans?from=${day}&to=${day}`)).data[0];
  assert.deepEqual([plan.text, plan.objective, plan.homework, plan.assess, plan.links], ['Plain old plan', '', '', '', []]);
});

test('plans: calendar feeds carry the quiz, goal, homework and links, and stay valid', async () => {
  const ctx = await startApp({ mock });
  const { t, kim, day } = await setup(ctx);
  await t.put('/api/plans', {
    block: 'red', date: day, text: 'Read; discuss, then write', objective: 'Compare two poems', homework: 'Finish p. 52', assess: 'quiz',
    links: [{ url: 'https://example.com/poems?a=1&b=2', label: 'Poems; the list' }]
  });
  const { url } = (await kim.post('/api/me/calendar')).data;
  const ics = await (await ctx.client().raw('GET', new URL(url).pathname, { xhr: false })).text();
  checkIcs(ics);
  const ev = events(ics).find((e) => e.uid.startsWith('plan-'));
  assert.match(ev.summary, /^Plan · English 10, Hour \d: Quiz · Compare two poems$/);
  assert.match(ev.description, /Quiz today\nGoal: Compare two poems\nRead; discuss, then write\nHomework: Finish p\. 52\nPoems; the list: https:\/\/example\.com\/poems\?a=1&b=2/);
});

test('plans: backup and restore keep the new fields and drop a bad link', async () => {
  const ctx = await startApp({ mock });
  const { t, boss, day } = await setup(ctx);
  await t.put('/api/plans', { block: 'red', date: day, text: 'T', objective: 'G', homework: 'H', assess: 'test', links: [{ url: 'https://example.com/a', label: 'A' }] });
  const backup = (await boss.get('/api/admin/backup')).data;
  assert.equal(backup.plans[0].objective, 'G');
  backup.plans[0].links.push({ url: 'javascript:alert(1)', label: 'x' });
  assert.equal((await boss.post('/api/admin/restore', backup)).status, 200);
  const p = (await t.get(`/api/plans?from=${day}&to=${day}`)).data[0];
  assert.deepEqual([p.objective, p.homework, p.assess, p.links], ['G', 'H', 'test', [{ url: 'https://example.com/a', label: 'A' }]]);
});
