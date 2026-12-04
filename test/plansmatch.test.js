'use strict';
// Which students get a teacher's lesson plans when the teacher's last name is unique: the class name
// may be typed differently ("Eng 10"), but a clearly different class ("English 11" in the color where
// the teacher teaches English 10) doesn't get them (Judge round 1, N7).
const test = require('node:test');
const assert = require('node:assert/strict');
const cal = require('../public/js/calendar.js');
const bell = require('../public/js/bellSchedule.js');
const { startApp, closeAll, user } = require('./helpers');
const { startMockGoogle } = require('./mock-google');
const { events } = require('./icscheck');

let mock;
test.before(async () => { mock = await startMockGoogle(); });
test.after(async () => { await mock.close(); });
test.afterEach(closeAll);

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
function nextSchoolDay() {
  const c = cal.emptyCalendar();
  let d = cal.addDays(cal.schoolNow('America/Chicago').date, 1);
  while (!cal.dayInfo(c, d).schoolDay) d = cal.addDays(d, 1);
  return d;
}

test('classNamesAlike: typed differently is alike; another number or subject is not', () => {
  const alike = [['English 10', 'english 10'], ['Eng 10', 'English 10'], ['English 10 Honors', 'English 10'], ['Machine Tool I', 'Machine Tool 1'],
    ['Algebra II', 'Algebra 2'], ['AP Physics I', 'Physics 1'], ['Chem', 'Chemistry'], ['English', 'English 10'], ['Intro to Engineering', 'Engineering']];
  const different = [['English 11', 'English 10'], ['Algebra II', 'Algebra 1'], ['Biology', 'English 10'], ['Spanish I', 'Spanish 2'], ['Art', ''], ['World History', 'US History']];
  for (const [a, b] of alike) assert.equal(bell.classNamesAlike(a, b), true, `${a} ~ ${b}`);
  for (const [a, b] of different) assert.equal(bell.classNamesAlike(a, b), false, `${a} !~ ${b}`);
});

test('lesson plans: with a unique last name, a student whose class in that color is clearly another class doesn\'t get the plans', async () => {
  const ctx = await startApp({ mock });
  const t = await teacher(ctx, 5); // the only Wienke
  await t.put('/api/classes', { yellow: { name: 'English 10' }, red: { name: 'English 11' } });
  const kids = {};
  for (const [n, name, classes] of [
    [1, 'Ann', { yellow: { name: 'English 10', teacher: 'Wienke' } }],
    [2, 'Ben', { yellow: { name: 'Eng 10', teacher: 'Mr. Wienke' } }],
    [3, 'Cy', { yellow: { name: 'English 10 Honors', teacher: 'Wienke' } }],
    [4, 'Dee', { yellow: { name: 'English 11', teacher: 'Wienke' } }], // English 11 put in Yellow
    [6, 'Eve', { red: { name: 'English 11', teacher: 'Wienke' } }]
  ]) { kids[name] = await as(ctx, n, { given_name: name }); await kids[name].put('/api/classes', classes); }
  const day = nextSchoolDay();
  await t.put('/api/plans', { block: 'yellow', date: day, text: 'Poetry' });
  await t.put('/api/plans', { block: 'red', date: day, text: 'Essays' });
  const sees = async (k) => (await kids[k].get(`/api/plans?from=${day}&to=${day}`)).data.map((p) => p.text);
  assert.deepEqual(await sees('Ann'), ['Poetry']);
  assert.deepEqual(await sees('Ben'), ['Poetry'], 'a shortened name still matches');
  assert.deepEqual(await sees('Cy'), ['Poetry'], 'an extra word still matches');
  assert.deepEqual(await sees('Dee'), [], 'English 11 in Yellow doesn\'t get English 10\'s plans');
  assert.deepEqual(await sees('Eve'), ['Essays']);
  // nor on the Calendar page or in the feed
  assert.ok(!(await kids.Dee.get('/api/me/calendar/items')).data.items.some((i) => i.kind === 'plan'));
  const { url } = (await kids.Dee.post('/api/me/calendar')).data;
  const ics = await (await ctx.client().raw('GET', new URL(url).pathname, { xhr: false })).text();
  assert.deepEqual(events(ics).filter((e) => e.uid.startsWith('plan-')), []);
  // the teacher's reach: three see the Yellow plans; the one who calls it "English 11" is pointed to Red
  const reach = (await t.get('/api/plans/reach')).data.classes.yellow;
  assert.equal(reach.students, 3);
  assert.deepEqual(reach.otherNames, [], 'no rename prompt: English 11 is not a spelling of English 10');
  assert.deepEqual(reach.differentClass, [{ name: 'English 11', students: 1, yours: 'red' }]);
  assert.deepEqual(reach.namedDifferently.map((o) => o.name).sort(), ['Eng 10', 'English 10 Honors'], 'alike names still see it');
});
