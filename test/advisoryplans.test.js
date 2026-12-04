'use strict';
// Advisory lesson plans in the calendar feeds: at the advisory period on days that have one (any day
// letter), hidden from students on other days, kept in the teacher's feed with the reason. (Who gets
// them when two teachers share a last name is tested in test/teachers.test.js.)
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

const TZ = 'America/Chicago';
async function as(ctx, n, extra, opts) {
  const c = ctx.client();
  assert.equal((await c.signIn(mock, user(n, extra), undefined, opts)).status, 302);
  return c;
}
const owner = (ctx) => as(ctx, 99, { email: 'admin@school.test', given_name: 'Ada' });
async function teacher(ctx, n, extra) {
  const t = await as(ctx, n, { given_name: 'Jason', family_name: 'Wienke', ...extra }, { role: 'teacher' });
  const boss = await owner(ctx);
  assert.equal((await boss.put(`/api/admin/users/${(await t.me()).id}`, { teacherApproved: true })).status, 200);
  return t;
}
function nextMonday() {
  let d = cal.addDays(cal.schoolNow(TZ).date, 2);
  while (new Date(cal.parseDate(d)).getUTCDay() !== 1) d = cal.addDays(d, 1);
  return d;
}
const local = (ms) => { const n = cal.schoolNow(TZ, new Date(ms)); return `${n.date} ${String(Math.floor(n.minutes / 60)).padStart(2, '0')}:${String(Math.round(n.minutes % 60)).padStart(2, '0')}`; };
async function feed(ctx, c, part) {
  const f = (await c.post('/api/me/calendar')).data;
  const text = await (await ctx.client().raw('GET', new URL(part ? f.parts[part].url : f.url).pathname, { xhr: false })).text();
  assert.deepEqual(checkIcs(text), []);
  return events(text);
}

test('advisory plans: at the advisory period on an advisory day; not for students on a day without advisory', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const mon = nextMonday(), wed = cal.addDays(mon, 2);
  await boss.put('/api/admin/calendar', { anchorDate: mon, anchorLetter: 'A', types: { [wed]: 'advisory' } });
  const t = await teacher(ctx, 5);
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  assert.equal((await t.put('/api/classes', { yellow: { name: 'English 10' }, advisory: { name: 'Advisory' } })).status, 200);
  assert.equal((await kim.put('/api/classes', { advisory: { name: 'Advisory', teacher: 'Wienke', room: '214' } })).status, 200);
  assert.equal((await t.put('/api/plans', { block: 'advisory', date: wed, text: 'Course sign-up' })).status, 200);
  assert.equal((await t.put('/api/plans', { block: 'advisory', date: mon, text: 'No advisory today?' })).status, 200);
  const kf = await feed(ctx, kim, 'classes');
  const adv = kf.filter((e) => e.uid.startsWith('plan-'));
  assert.deepEqual(adv.map((e) => [e.summary, local(e.start), local(e.end)]), [['Plan · Advisory: Course sign-up', `${wed} 10:36`, `${wed} 11:06`]]);
  assert.match(adv[0].description, /^Advisory \(10:36 AM\)/);
  const tf = (await feed(ctx, t, 'classes')).filter((e) => e.uid.startsWith('plan-'));
  const monPlan = tf.find((e) => e.summary === 'Plan · Advisory: No advisory today?');
  assert.deepEqual([monPlan.allDay, monPlan.description], [true, 'No advisory that day\n\nNo advisory today?'], 'the teacher keeps it, with the reason');
});

