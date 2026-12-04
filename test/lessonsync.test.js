'use strict';
// Course lessons: sections of one course share numbered lessons.
const test = require('node:test');
const assert = require('node:assert/strict');
const cal = require('../public/js/calendar.js');
const bell = require('../public/js/bellSchedule.js');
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
// three sections of "AP US" (red, blue, green), a calendar with day letters, and a student in red
async function setup(ctx) {
  const t = await as(ctx, 5, { given_name: 'Jason', family_name: 'Wienke' }, { role: 'teacher' });
  const boss = await as(ctx, 99, { email: 'admin@school.test', given_name: 'Ada' });
  assert.equal((await boss.put(`/api/admin/users/${(await t.me()).id}`, { teacherApproved: true })).status, 200);
  await t.put('/api/classes', { red: { name: 'AP US' }, blue: { name: 'AP US' }, green: { name: 'AP US' }, yellow: { name: 'Art' } });
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  await kim.put('/api/classes', { red: { name: 'AP US', teacher: 'Mr. Wienke' } });
  let start = cal.addDays(cal.schoolNow('America/Chicago').date, 1);
  while (!cal.dayInfo(cal.emptyCalendar(), start).schoolDay) start = cal.addDays(start, 1);
  assert.equal((await boss.put('/api/admin/calendar', { anchorDate: start, anchorLetter: 'A' })).status, 200);
  const c = (await ctx.client().get('/api/calendar')).data.calendar;
  const days = (block, n) => {
    const out = [];
    for (let d = start; out.length < n && d < cal.addDays(start, 120); d = cal.addDays(d, 1)) {
      const info = cal.dayInfo(c, d);
      if (info.schoolDay && bell.blockPeriod(info, block, c.customTypes)) out.push(d);
    }
    return out;
  };
  const course = await t.post('/api/plans/courses', { name: 'AP US', blocks: ['red', 'blue', 'green'] });
  assert.equal(course.status, 200);
  const plans = async () => (await t.get(`/api/plans?from=${start}&to=${cal.addDays(start, 100)}`)).data;
  const at = async (block, date) => (await plans()).find((p) => p.block === block && p.date === date);
  return { t, kim, boss, start, days, course: course.data, plans, at };
}

test('courses: two or more of your own classes, none in two courses; delete keeps the plans', async () => {
  const ctx = await startApp({ mock });
  const { t, kim, days, course } = await setup(ctx);
  assert.equal((await t.post('/api/plans/courses', { name: 'x', blocks: ['red'] })).status, 400, 'one section is not a course');
  assert.equal((await t.post('/api/plans/courses', { name: 'x', blocks: ['yellow', 'red'] })).status, 400, 'red is already in AP US');
  assert.equal((await t.post('/api/plans/courses', { name: 'x', blocks: ['yellow', 'purple'] })).status, 400, 'a class you don\'t have');
  assert.equal((await kim.post('/api/plans/courses', { name: 'x', blocks: ['red', 'blue'] })).status, 403);
  assert.equal((await t.get('/api/plans/courses')).data.length, 1);
  const d = days('red', 1)[0];
  await t.put('/api/plans', { block: 'red', date: d, text: 'Causes of the war', lesson: 1 });
  assert.equal((await t.del(`/api/plans/courses/${course.id}`)).status, 200);
  const left = (await t.get(`/api/plans?from=${d}&to=${d}`)).data[0];
  assert.deepEqual([left.text, left.lesson], ['Causes of the war', null], 'the plan stays, no longer a lesson');
});

test('lessons: one shared lesson across sections; the next class day of any section gets the next lesson', async () => {
  const ctx = await startApp({ mock });
  const { t, days, at, course } = await setup(ctx);
  const [r1, r2] = days('red', 2), [b1, b2] = days('blue', 2), [g1] = days('green', 1);
  assert.notEqual(r1, b1, 'sections meet on different days');
  await t.put('/api/plans', { block: 'red', date: r1, text: 'Causes of the war', objective: 'Name three causes', homework: 'Read ch. 1', assess: 'quiz', links: [{ url: 'https://example.com/ch1' }], lesson: 1 });
  // blue's first day: the next lesson is 1, with the content already there
  const next = (await t.get(`/api/plans/lessons/next?block=blue&date=${b1}`)).data;
  assert.deepEqual([next.course, next.n, next.lesson.objective], [course.id, 1, 'Name three causes']);
  const taken = await t.put('/api/plans', { block: 'blue', date: b1, text: '', lesson: 1 });
  assert.equal(taken.status, 200);
  assert.deepEqual([taken.data.text, taken.data.objective, taken.data.homework, taken.data.assess, taken.data.links.length, taken.data.lesson], ['Causes of the war', 'Name three causes', 'Read ch. 1', 'quiz', 1, 1]);
  // green too, then everyone is on lesson 2 next
  await t.put('/api/plans', { block: 'green', date: g1, text: '', lesson: 1 });
  assert.equal((await t.get(`/api/plans/lessons/next?block=blue&date=${b2}`)).data.n, 2, "blue counts its own meeting days");
  assert.equal((await t.get(`/api/plans/lessons/next?block=red&date=${r2}`)).data.n, 2);
  // editing it in one section changes it in all
  await t.put('/api/plans', { block: 'red', date: r1, text: 'Causes, revised', objective: 'Name four causes', homework: 'Read ch. 1-2', assess: 'test', links: [], agenda: ['Hook', 'Notes'] });
  for (const [b, d] of [['blue', b1], ['green', g1]]) {
    const p = await at(b, d);
    assert.deepEqual([p.text, p.objective, p.homework, p.assess, p.links.length, p.agenda], ['Causes, revised', 'Name four causes', 'Read ch. 1-2', 'test', 0, ['Hook', 'Notes']], b);
  }
  // a text-only save from an older page also reaches the others
  await t.put('/api/plans', { block: 'blue', date: b1, text: 'Old page edit' });
  assert.equal((await at('green', g1)).text, 'Old page edit');
  assert.equal((await at('red', r1)).text, 'Old page edit');
  // lesson 2 only in red: blue's next day is empty until a plan is made
  await t.put('/api/plans', { block: 'red', date: r2, text: 'The Revolution', lesson: 2 });
  assert.equal((await at('blue', b2)), undefined);
  assert.equal((await t.get(`/api/plans/lessons/next?block=blue&date=${b2}`)).data.lesson.text, 'The Revolution');
});

test('lessons: "only this class" keeps one section\'s own version, marked, and can be put back', async () => {
  const ctx = await startApp({ mock });
  const { t, days, at } = await setup(ctx);
  const [r1] = days('red', 1), [b1] = days('blue', 1);
  await t.put('/api/plans', { block: 'red', date: r1, text: 'Shared', lesson: 1 });
  await t.put('/api/plans', { block: 'blue', date: b1, text: '', lesson: 1 });
  const mine = await t.put('/api/plans', { block: 'blue', date: b1, text: 'Blue only: lab day', own: true });
  assert.deepEqual([mine.data.own, mine.data.lesson, mine.data.text], [true, 1, 'Blue only: lab day']);
  await t.put('/api/plans', { block: 'red', date: r1, text: 'Shared v2' });
  assert.equal((await at('blue', b1)).text, 'Blue only: lab day', 'the shared edit does not reach the override');
  await t.put('/api/plans', { block: 'blue', date: b1, text: 'Blue only: still', own: true });
  assert.equal((await at('red', r1)).text, 'Shared v2', 'and the override does not reach the others');
  const back = await t.put('/api/plans', { block: 'blue', date: b1, text: 'Blue only: still', own: false });
  assert.deepEqual([back.data.own, back.data.text], [false, 'Shared v2'], 'put back to the shared lesson');
  await t.put('/api/plans', { block: 'red', date: r1, text: 'Shared v3' });
  assert.equal((await at('blue', b1)).text, 'Shared v3', 'shared again');
});

test('lessons: taking another section\'s lesson number keeps your typing only when you say so', async () => {
  const ctx = await startApp({ mock });
  const { t, days, at } = await setup(ctx);
  const [r1] = days('red', 1), [b1] = days('blue', 1);
  await t.put('/api/plans', { block: 'red', date: r1, text: 'Shared', lesson: 1 });
  await t.put('/api/plans', { block: 'blue', date: b1, text: 'Blue wrote this first' });
  const joined = await t.put('/api/plans', { block: 'blue', date: b1, text: 'Blue wrote this first', lesson: 1 });
  assert.equal(joined.data.text, 'Shared', 'the shared lesson wins by default');
  await t.put('/api/plans', { block: 'blue', date: b1, text: 'Blue is the lesson', lesson: 1, useMine: true });
  assert.equal((await at('red', r1)).text, 'Blue is the lesson', 'with useMine the lesson becomes this plan');
  assert.equal((await t.put('/api/plans', { block: 'blue', date: days('blue', 2)[1], text: '', lesson: 7 })).status, 400, 'a new lesson needs something in it');
  assert.equal((await t.put('/api/plans', { block: 'yellow', date: r1, text: 'x', lesson: 1 })).status, 400, 'Art is not in a course');
  assert.equal((await t.put('/api/plans', { block: 'red', date: r1, text: 'x', lesson: 0 })).status, 400);
});

test('lessons: skipping a day for one section moves its later days back one lesson', async () => {
  const ctx = await startApp({ mock });
  const { t, days, at } = await setup(ctx);
  const [r1, r2, r3] = days('red', 3), [b1, b2] = days('blue', 2);
  for (const [i, d] of [r1, r2, r3].entries()) await t.put('/api/plans', { block: 'red', date: d, text: `Lesson ${i + 1}`, lesson: i + 1 });
  await t.put('/api/plans', { block: 'blue', date: b1, text: '', lesson: 1 });
  await t.put('/api/plans', { block: 'blue', date: b2, text: '', lesson: 2 });
  const r = await t.post('/api/plans/lessons/skip', { block: 'red', date: r2 });
  assert.equal(r.status, 200);
  const skipped = await at('red', r2);
  assert.deepEqual([skipped.text, skipped.lesson], ['No new lesson today', null]);
  const third = await at('red', r3);
  assert.deepEqual([third.text, third.lesson], ['Lesson 2', 2], 'red picks up where it left off');
  assert.equal((await at('blue', b2)).text, 'Lesson 2', 'other sections are not touched');
  assert.equal((await t.get(`/api/plans/lessons/next?block=red&date=${days('red', 4)[3]}`)).data.n, 3);
});

test('lessons: inserting a lesson renumbers the later ones for every section', async () => {
  const ctx = await startApp({ mock });
  const { t, days, at, course } = await setup(ctx);
  const [r1, r2, r3] = days('red', 3), [b1, b2] = days('blue', 2);
  for (const [i, d] of [r1, r2, r3].entries()) await t.put('/api/plans', { block: 'red', date: d, text: `Lesson ${i + 1}`, lesson: i + 1 });
  await t.put('/api/plans', { block: 'blue', date: b1, text: '', lesson: 1 });
  await t.put('/api/plans', { block: 'blue', date: b2, text: '', lesson: 2 });
  const ins = await t.post('/api/plans/lessons/insert', { course: course.id, n: 2 });
  assert.equal(ins.status, 200);
  assert.deepEqual(ins.data.lessons.map((l) => [l.n, l.text]), [[1, 'Lesson 1'], [3, 'Lesson 2'], [4, 'Lesson 3']]);
  assert.equal((await at('red', r1)).text, 'Lesson 1');
  assert.equal(await at('red', r2), undefined, 'the new lesson 2 is empty until written');
  assert.equal((await at('red', r3)).text, 'Lesson 2', 'what was lesson 2 is now on lesson 3\'s day');
  assert.equal(await at('blue', b2), undefined);
  await t.put('/api/plans', { block: 'blue', date: b2, text: 'A new lesson', lesson: 2 });
  assert.deepEqual((await t.get(`/api/plans/lessons/next?block=red&date=${r2}`)).data.lesson.text, 'A new lesson', 'written once, offered to the other section');
  assert.equal((await t.put('/api/plans', { block: 'red', date: r2, text: '', lesson: 2 })).data.text, 'A new lesson');
});

test('lessons: moving a lesson reorders the course', async () => {
  const ctx = await startApp({ mock });
  const { t, days, at, course } = await setup(ctx);
  const [r1, r2, r3] = days('red', 3);
  for (const [i, d] of [r1, r2, r3].entries()) await t.put('/api/plans', { block: 'red', date: d, text: `Lesson ${i + 1}`, lesson: i + 1 });
  const mv = await t.post('/api/plans/lessons/reorder', { course: course.id, from: 1, to: 3 });
  assert.equal(mv.status, 200);
  assert.deepEqual([(await at('red', r1)).text, (await at('red', r2)).text, (await at('red', r3)).text], ['Lesson 2', 'Lesson 3', 'Lesson 1']);
});

test('lessons: a section without the lesson, other teachers and students are untouched; feeds stay valid', async () => {
  const ctx = await startApp({ mock });
  const { t, kim, days, start } = await setup(ctx);
  const [r1] = days('red', 1);
  await t.put('/api/plans', { block: 'red', date: r1, text: 'Plain old plan' });
  assert.equal((await t.get(`/api/plans?from=${r1}&to=${r1}`)).data[0].lesson, null, 'an old plan has no lesson');
  await t.put('/api/plans', { block: 'red', date: r1, text: 'Shared lesson', objective: 'A goal', lesson: 1 });
  const seen = (await kim.get(`/api/plans?from=${r1}&to=${r1}`)).data;
  assert.deepEqual(seen.map((p) => p.text), ['Shared lesson'], 'the student in red sees it as before');
  const { url } = (await kim.post('/api/me/calendar')).data;
  const ics = await (await ctx.client().raw('GET', new URL(url).pathname, { xhr: false })).text();
  checkIcs(ics);
  assert.equal(events(ics).filter((e) => e.uid.startsWith('plan-')).length, 1);
  const other = await as(ctx, 7, { given_name: 'Pat', family_name: 'Other' }, { role: 'teacher' });
  assert.equal((await other.get('/api/plans/courses')).data.length, 0);
  assert.equal((await other.post('/api/plans/lessons/skip', { block: 'red', date: start })).status, 403, 'an unapproved teacher is refused');
});

test('lessons: courses, lessons and lesson numbers survive backup and restore', async () => {
  const ctx = await startApp({ mock });
  const { t, boss, days, at } = await setup(ctx);
  const [r1] = days('red', 1), [b1] = days('blue', 1);
  await t.put('/api/plans', { block: 'red', date: r1, text: 'Shared', lesson: 1 });
  await t.put('/api/plans', { block: 'blue', date: b1, text: '', lesson: 1 });
  await t.put('/api/plans', { block: 'blue', date: b1, text: 'Blue own', own: true });
  const backup = (await boss.get('/api/admin/backup')).data;
  assert.equal(backup.planCourses.length, 1);
  assert.equal(backup.planLessons.length, 1);
  assert.equal((await boss.post('/api/admin/restore', backup)).status, 200);
  const red = await at('red', r1), blue = await at('blue', b1);
  assert.deepEqual([red.lesson, red.own, blue.lesson, blue.own], [1, false, 1, true]);
  assert.equal((await t.get('/api/plans/courses')).data[0].lessons.length, 1);
});
