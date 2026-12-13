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
  const course = await t.post('/api/plans/courses', { name: 'AP US', blocks: ['red', 'blue', 'green'], start });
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
  assert.deepEqual([left.text, left.lesson], ['Causes of the war', 1], 'the plan stays, numbered on its own now (automatic)');
});

test('lessons: "only this class" keeps one section\'s own version, marked, and can be put back', async () => {
  const ctx = await startApp({ mock });
  const { t, days, at } = await setup(ctx);
  const [r1] = days('red', 1), [b1] = days('blue', 1);
  await t.put('/api/plans', { block: 'red', date: r1, text: 'Shared', lesson: 1 });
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

test('lessons: linking is enough: write a lesson once and every linked section\'s next meeting day shows it', async () => {
  const ctx = await startApp({ mock });
  const { t, days, at, course } = await setup(ctx);
  const [r1, r2] = days('red', 2), [b1, b2] = days('blue', 2), [g1, g2] = days('green', 1).concat(days('green', 2).slice(1));
  assert.notEqual(r1, b1, 'sections meet on different days');
  // typing on an empty day of a linked class makes it the next lesson, no numbering by hand
  const first = await t.put('/api/plans', { block: 'red', date: r1, text: 'Causes of the war', objective: 'Name three causes', homework: 'Read ch. 1', assess: 'quiz', links: [{ url: 'https://example.com/ch1' }] });
  assert.equal(first.data.lesson, 1);
  for (const [b, d] of [['blue', b1], ['green', g1]]) {
    const p = await at(b, d);
    assert.deepEqual([p.text, p.objective, p.homework, p.assess, p.links.length, p.lesson], ['Causes of the war', 'Name three causes', 'Read ch. 1', 'quiz', 1, 1], `${b} followed by itself`);
  }
  assert.equal((await t.get(`/api/plans/lessons/next?block=blue&date=${b2}`)).data.n, 2, 'blue counts its own meeting days');
  // lesson 2 is written once, in red; blue and green get it on their own second meeting day
  const second = await t.put('/api/plans', { block: 'red', date: r2, text: 'The Revolution' });
  assert.equal(second.data.lesson, 2);
  assert.equal((await at('blue', b2)).text, 'The Revolution');
  assert.equal((await at('green', g2)).text, 'The Revolution');
  assert.equal((await at('blue', b2)).lesson, 2);
  // editing it in one section changes it in all; so does a text-only save from an older page
  await t.put('/api/plans', { block: 'red', date: r1, text: 'Causes, revised', objective: 'Name four causes', homework: 'Read ch. 1-2', assess: 'test', links: [], agenda: ['Hook', 'Notes'] });
  for (const [b, d] of [['blue', b1], ['green', g1]]) {
    const p = await at(b, d);
    assert.deepEqual([p.text, p.objective, p.homework, p.assess, p.links.length, p.agenda], ['Causes, revised', 'Name four causes', 'Read ch. 1-2', 'test', 0, ['Hook', 'Notes']], b);
  }
  await t.put('/api/plans', { block: 'blue', date: b1, text: 'Old page edit' });
  assert.equal((await at('green', g1)).text, 'Old page edit');
  assert.equal((await at('red', r1)).text, 'Old page edit');
  assert.equal((await t.get('/api/plans/courses')).data[0].id, course.id);
});

test('lessons: "not a lesson" days and days that already have a plan are passed over; an empty lesson keeps its day', async () => {
  const ctx = await startApp({ mock });
  const { t, days, at } = await setup(ctx);
  const [b1, b2, b3] = days('blue', 3), [r1, r2] = days('red', 2);
  const plainDay = await t.put('/api/plans', { block: 'blue', date: b1, text: 'Field trip prep', lesson: null });
  assert.equal(plainDay.data.lesson, null, 'sent as "not a lesson"');
  await t.put('/api/plans', { block: 'red', date: r1, text: 'Lesson one' });
  assert.equal(await at('blue', b1).then((p) => p.text), 'Field trip prep', 'the plan already there is kept');
  assert.equal((await at('blue', b2)).text, 'Lesson one', 'blue\'s lesson 1 is its next free meeting day');
  assert.equal((await at('blue', b2)).lesson, 1);
  assert.equal((await t.put('/api/plans', { block: 'blue', date: b1, text: 'Field trip prep', lesson: 1 })).status, 400, 'another day already is Lesson 1');
  // writing lesson 3 first leaves lesson 2 empty: its day waits for it
  await t.put('/api/plans', { block: 'red', date: days('red', 3)[2], text: 'Lesson three', lesson: 3 });
  assert.equal(await at('red', r2), undefined, 'lesson 2 has no content yet');
  assert.equal(await at('blue', b3), undefined, 'blue keeps lesson 2\'s day free');
  assert.equal((await at('blue', days('blue', 4)[3])).text, 'Lesson three');
});

test('lessons: "Only this class", taking a lesson number and unlinked days', async () => {
  const ctx = await startApp({ mock });
  const { t, days, at } = await setup(ctx);
  const [r1] = days('red', 1), [b1, b2] = days('blue', 2);
  await t.put('/api/plans', { block: 'red', date: r1, text: 'Shared' });
  assert.equal((await at('blue', b1)).lesson, 1);
  // a plain plan (not a lesson) can join the next lesson by number, bringing its own typing only with useMine
  await t.put('/api/plans', { block: 'blue', date: b2, text: 'Blue wrote this', lesson: null });
  const joined = await t.put('/api/plans', { block: 'blue', date: b2, text: 'Blue wrote this', lesson: 2, useMine: true });
  assert.equal(joined.data.lesson, 2);
  assert.equal((await t.get('/api/plans/courses')).data[0].lessons.find((l) => l.n === 2).text, 'Blue wrote this');
  assert.equal((await t.put('/api/plans', { block: 'blue', date: days('blue', 3)[2], text: '', lesson: 9 })).status, 400, 'a new lesson needs something in it');
  assert.equal((await t.put('/api/plans', { block: 'yellow', date: r1, text: 'x', own: true })).status, 400, 'Art is not in a course');
  assert.equal((await t.put('/api/plans', { block: 'red', date: r1, text: 'x', lesson: 0 })).status, 400);
});

test('lessons: skipping a day for one section moves its later days back one lesson, and fills the freed lesson', async () => {
  const ctx = await startApp({ mock });
  const { t, days, at } = await setup(ctx);
  const [r1, r2, r3, r4] = days('red', 4), [b1, b2] = days('blue', 2);
  for (const [i, d] of [r1, r2, r3].entries()) await t.put('/api/plans', { block: 'red', date: d, text: `Lesson ${i + 1}` });
  assert.equal((await at('blue', b2)).text, 'Lesson 2');
  const r = await t.post('/api/plans/lessons/skip', { block: 'red', date: r2 });
  assert.equal(r.status, 200);
  const skipped = await at('red', r2);
  assert.deepEqual([skipped.text, skipped.lesson], ['No new lesson today', null]);
  const third = await at('red', r3);
  assert.deepEqual([third.text, third.lesson], ['Lesson 2', 2], 'red picks up where it left off');
  assert.deepEqual([(await at('red', r4)).text, (await at('red', r4)).lesson], ['Lesson 3', 3], 'and lesson 3 moves to the next free day by itself');
  assert.equal((await at('blue', b2)).text, 'Lesson 2', 'other sections are not touched');
});

test('lessons: inserting a lesson renumbers the later ones for every section', async () => {
  const ctx = await startApp({ mock });
  const { t, days, at, course } = await setup(ctx);
  const [r1, r2, r3, r4] = days('red', 4), [b1, b2, b3] = days('blue', 3);
  for (const [i, d] of [r1, r2, r3].entries()) await t.put('/api/plans', { block: 'red', date: d, text: `Lesson ${i + 1}` });
  const ins = await t.post('/api/plans/lessons/insert', { course: course.id, n: 2 });
  assert.equal(ins.status, 200);
  assert.deepEqual(ins.data.lessons.map((l) => [l.n, l.text]), [[1, 'Lesson 1'], [3, 'Lesson 2'], [4, 'Lesson 3']]);
  assert.equal((await at('red', r1)).text, 'Lesson 1');
  assert.equal(await at('red', r2), undefined, 'the new lesson 2 is empty until written');
  assert.equal((await at('red', r3)).text, 'Lesson 2');
  assert.equal((await at('red', r4)).text, 'Lesson 3', 'the last lesson moved on a day');
  assert.equal(await at('blue', b2), undefined);
  assert.equal((await at('blue', b3)).text, 'Lesson 2');
  await t.put('/api/plans', { block: 'blue', date: b2, text: 'A new lesson' });
  assert.equal((await at('red', r2)).text, 'A new lesson', 'written once, shown in the other section');
});

test('lessons: deleting a lesson renumbers the later ones in every section, and Undo puts it back', async () => {
  const ctx = await startApp({ mock });
  const { t, days, at, course } = await setup(ctx);
  const [r1, r2, r3, r4] = days('red', 4), [b1, b2, b3] = days('blue', 3);
  for (const [i, d] of [r1, r2, r3].entries()) await t.put('/api/plans', { block: 'red', date: d, text: `Lesson ${i + 1}` });
  const del = await t.post('/api/plans/lessons/delete', { course: course.id, n: 2 });
  assert.equal(del.status, 200);
  assert.equal(del.data.removed.text, 'Lesson 2');
  assert.deepEqual(del.data.lessons.map((l) => [l.n, l.text]), [[1, 'Lesson 1'], [2, 'Lesson 3']]);
  assert.equal((await at('red', r1)).text, 'Lesson 1');
  assert.equal((await at('red', r2)).text, 'Lesson 3', 'later lessons moved up on every section');
  assert.equal(await at('red', r3), undefined, 'the last day has no lesson any more');
  assert.equal((await at('blue', b2)).text, 'Lesson 3');
  assert.equal(await at('blue', b3), undefined);
  // Undo: insert it again with its content
  const back = await t.post('/api/plans/lessons/insert', { course: course.id, n: 2, parts: del.data.removed });
  assert.equal(back.status, 200);
  assert.deepEqual(back.data.lessons.map((l) => [l.n, l.text]), [[1, 'Lesson 1'], [2, 'Lesson 2'], [3, 'Lesson 3']]);
  assert.equal((await at('red', r2)).text, 'Lesson 2');
  assert.equal((await at('red', r3)).text, 'Lesson 3');
  assert.equal((await at('blue', b2)).text, 'Lesson 2');
  assert.equal((await t.post('/api/plans/lessons/delete', { course: course.id, n: 0 })).status, 400);
  assert.equal((await t.post('/api/plans/lessons/delete', { course: 'nope', n: 1 })).status >= 400, true);
  assert.ok(r4);
});

test('lessons: a failed delete leaves everything as it was', async () => {
  const ctx = await startApp({ mock });
  const { t, days, at, course } = await setup(ctx);
  const [r1, r2] = days('red', 2);
  for (const [i, d] of [r1, r2].entries()) await t.put('/api/plans', { block: 'red', date: d, text: `Lesson ${i + 1}` });
  const bad = await t.post('/api/plans/lessons/insert', { course: course.id, n: 1, parts: { text: 'x', links: [{ url: 'http://nope.example' }] } });
  assert.equal(bad.status, 400);
  assert.equal((await at('red', r1)).text, 'Lesson 1');
  assert.equal((await at('red', r2)).text, 'Lesson 2');
});

test('lessons: the skip note is not shown to students and is not saved in a week template', async () => {
  const ctx = await startApp({ mock });
  const { t, kim, days, at } = await setup(ctx);
  const [r1, r2] = days('red', 2);
  await t.put('/api/plans', { block: 'red', date: r1, text: 'Lesson 1' });
  assert.equal((await t.post('/api/plans/lessons/skip', { block: 'red', date: r2 })).status, 200);
  assert.equal((await at('red', r2)).text, 'No new lesson today', 'the teacher keeps the note');
  const mine = (await kim.get(`/api/plans?from=${r1}&to=${cal.addDays(r2, 1)}`)).data;
  assert.deepEqual(mine.map((p) => p.text), ['Lesson 1'], 'students do not get the skip note');
  const tpl = await t.post('/api/plans/templates', { name: 'Week', kind: 'week', items: [{ n: 0, className: 'AP US', parts: { text: 'Lesson 1' } }, { n: 1, className: 'AP US', parts: { text: 'No new lesson today' } }] });
  assert.equal(tpl.status, 200);
  assert.deepEqual(tpl.data.items.map((i) => i.parts.text), ['Lesson 1']);
  const only = await t.post('/api/plans/templates', { name: 'Skip', kind: 'week', items: [{ n: 0, className: 'AP US', parts: { text: 'No new lesson today' } }] });
  assert.equal(only.status, 400);
  assert.equal((await t.post('/api/plans/templates', { name: 'Skip day', kind: 'day', parts: { text: 'No new lesson today' } })).status, 400);
});

test('lessons: a copied ordinary plan on a linked class stays ordinary and the lessons pass over its day', async () => {
  const ctx = await startApp({ mock });
  const { t, days, at } = await setup(ctx);
  const [r1, r2, r3] = days('red', 3);
  await t.put('/api/plans', { block: 'red', date: r1, text: 'Lesson 1' });
  const bulk = await t.post('/api/plans/bulk', { plans: [{ block: 'red', date: r2, text: 'Copied', lesson: null }] });
  assert.equal(bulk.status, 200);
  assert.equal((await at('red', r2)).lesson, null, 'ordinary plan, not a lesson');
  await t.put('/api/plans', { block: 'red', date: r3, text: 'Lesson 2' });
  assert.equal((await at('red', r3)).lesson, 2);
  assert.equal((await at('red', r2)).text, 'Copied');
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
  await t.put('/api/plans', { block: 'red', date: r1, text: 'Plain old plan', lesson: null });
  assert.equal((await t.get(`/api/plans?from=${r1}&to=${r1}`)).data[0].lesson, null, 'a plain plan has no lesson');
  await t.put('/api/plans', { block: 'red', date: r1, text: 'Shared lesson', objective: 'A goal', lesson: 1 });
  const seen = (await kim.get(`/api/plans?from=${r1}&to=${r1}`)).data;
  assert.deepEqual(seen.map((p) => p.text), ['Shared lesson'], 'the student in red sees it as before');
  assert.equal('lesson' in seen[0] || 'own' in seen[0] || 'updated' in seen[0], false, 'students get no lesson bookkeeping');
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
  const { t, boss, days, at, start } = await setup(ctx);
  const [r1] = days('red', 1), [b1] = days('blue', 1);
  await t.put('/api/plans', { block: 'red', date: r1, text: 'Shared' });
  await t.put('/api/plans', { block: 'blue', date: b1, text: 'Blue own', own: true });
  const backup = (await boss.get('/api/admin/backup')).data;
  assert.equal(backup.planCourses.length, 1);
  assert.equal(backup.planCourses[0].start, start);
  assert.equal(backup.planLessons.length, 1);
  assert.equal((await boss.post('/api/admin/restore', backup)).status, 200);
  const red = await at('red', r1), blue = await at('blue', b1);
  assert.deepEqual([red.lesson, red.own, blue.lesson, blue.own], [1, false, 1, true]);
  assert.equal((await t.get('/api/plans/courses')).data[0].lessons.length, 1);
});

test('automatic lesson numbers: every class counts its plans in order, without linking', async () => {
  const ctx = await startApp({ mock });
  const { t, kim, boss, days, start } = await setup(ctx);
  const d = days('yellow', 6);
  const nums = async () => (await t.get(`/api/plans?from=${start}&to=${cal.addDays(start, 100)}`)).data.filter((p) => p.block === 'yellow').map((p) => [p.date, p.lesson]);
  // written out of order: numbered by date
  assert.equal((await t.put('/api/plans', { block: 'yellow', date: d[2], text: 'Colour wheel' })).data.lesson, 1);
  await t.put('/api/plans', { block: 'yellow', date: d[0], text: 'Line' });
  await t.put('/api/plans', { block: 'yellow', date: d[1], text: 'Shape' });
  assert.deepEqual(await nums(), [[d[0], 1], [d[1], 2], [d[2], 3]]);
  // "Not a lesson": the day keeps its plan, the later ones count one back; and back again
  const off = await t.put('/api/plans', { block: 'yellow', date: d[1], text: 'Assembly', noLesson: true });
  assert.deepEqual([off.data.lesson, off.data.noLesson], [null, true]);
  assert.deepEqual(await nums(), [[d[0], 1], [d[1], null], [d[2], 2]]);
  await t.put('/api/plans', { block: 'yellow', date: d[1], text: 'Shape', noLesson: false });
  assert.deepEqual(await nums(), [[d[0], 1], [d[1], 2], [d[2], 3]]);
  // skip a day: that plan and the later ones move one class day on, the day says so and is not a lesson
  assert.equal((await t.post('/api/plans/lessons/skip', { block: 'yellow', date: d[1] })).status, 200);
  assert.deepEqual(await nums(), [[d[0], 1], [d[1], null], [d[2], 2], [d[3], 3]]);
  assert.equal((await t.post('/api/plans/undo', {})).status, 200);
  assert.deepEqual(await nums(), [[d[0], 1], [d[1], 2], [d[2], 3]]);
  // bumping keeps the count; a locked plan stays on its day and the numbers follow the dates
  await t.put('/api/plans', { block: 'yellow', date: d[2], text: 'Colour wheel', locked: true });
  assert.equal((await t.post('/api/plans/bump', { date: d[0], block: 'yellow', dir: 'forward' })).status, 200);
  assert.deepEqual(await nums(), [[d[1], 1], [d[2], 2], [d[3], 3]]);
  // deleting one renumbers what follows; a copy from /bulk is numbered like any plan
  await t.put('/api/plans', { block: 'yellow', date: d[1], text: '' });
  assert.deepEqual(await nums(), [[d[2], 1], [d[3], 2]]);
  assert.equal((await t.post('/api/plans/bulk', { plans: [{ block: 'yellow', date: d[5], text: 'Copy', lesson: null }] })).status, 200);
  assert.deepEqual(await nums(), [[d[2], 1], [d[3], 2], [d[5], 3]]);
  // students never get lesson numbers
  await kim.put('/api/classes', { yellow: { name: 'Art', teacher: 'Mr. Wienke' } });
  const seen = (await kim.get(`/api/plans?from=${start}&to=${cal.addDays(start, 100)}`)).data;
  assert.ok(seen.length && seen.every((p) => !('lesson' in p) && !('noLesson' in p)));
  // semester 2 starts again at 1
  assert.equal((await boss.put('/api/admin/school', { semester2: d[3] })).status, 200);
  await t.put('/api/plans', { block: 'yellow', date: d[4], text: 'Texture' });
  assert.deepEqual(await nums(), [[d[2], 1], [d[3], 1], [d[4], 2], [d[5], 3]]);
  await boss.put('/api/admin/school', { semester2: null });
  // plans removed after two months leave their numbers behind
  const mine = ctx.app.state.plans.filter((p) => p.block === 'yellow').sort((a, b) => a.date.localeCompare(b.date));
  await t.put('/api/plans', { block: 'yellow', date: d[4], text: 'Texture!' });
  mine[0].date = cal.addDays(cal.schoolNow('America/Chicago').date, -90);
  ctx.app.runMaintenance();
  await t.put('/api/plans', { block: 'yellow', date: d[4], text: 'Texture' });
  assert.deepEqual(await nums(), [[d[3], 2], [d[4], 3], [d[5], 4]]);
  // linking a class into a course: the course counts from there (its automatic numbers go)
  await t.put('/api/classes', { red: { name: 'AP US' }, blue: { name: 'AP US' }, green: { name: 'AP US' }, yellow: { name: 'Art' }, orange: { name: 'Art' } });
  assert.equal((await t.post('/api/plans/courses', { name: 'Art', blocks: ['yellow', 'orange'], start })).status, 200);
  assert.ok((await nums()).every(([, n]) => n === null));
});
