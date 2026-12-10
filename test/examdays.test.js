'use strict';
// Exam days. The school schedules exams by color ("Pink exam 7:30, Yellow exam 9:10"), whatever the
// day letter. A custom schedule's periods used to be hours only, and the day letter turned an hour into
// a color, so an exam day showed everyone the class the day letter put in that hour (or none), the
// countdown named it, and planners and calendars said the exam classes didn't meet. A period can now
// name its color (`block`).
const test = require('node:test');
const assert = require('node:assert/strict');
const cal = require('../public/js/calendar.js');
const bell = require('../public/js/bellSchedule.js');
const { parseDay } = require('../public/js/icimport.js');
const { startApp, closeAll, user } = require('./helpers');
const { startMockGoogle } = require('./mock-google');
const { events } = require('./icscheck');

let mock;
test.before(async () => { mock = await startMockGoogle(); });
test.after(async () => { await mock.close(); });
test.afterEach(closeAll);

const EXAM = {
  label: 'Exam day 2',
  periods: [
    { label: 'Pink exam', start: '07:30', end: '09:00', block: 'pink' },
    { label: 'Yellow exam', start: '09:10', end: '10:40', block: 'yellow' },
    { label: 'Make-ups', start: '10:50', end: '11:30', hour: null, info: 'See your teacher' }
  ],
  lunches: {}
};
const CLASSES = { yellow: { name: 'English 10' }, pink: { name: 'Chemistry' }, blue: { name: 'Band' }, red: { name: 'Algebra II' } };

test('a custom schedule keeps the color a period is for; junk colors are dropped; a color wins over an hour', () => {
  const c = cal.cleanCalendar({
    customTypes: { 'x-exam': { ...EXAM, periods: [...EXAM.periods, { label: 'Odd', start: '11:40', end: '12:00', block: 'teal', hour: 2 }, { label: 'Both', start: '12:10', end: '12:30', block: 'red', hour: 5 }] } }
  });
  assert.deepEqual(c.customTypes['x-exam'].periods, [
    { label: 'Pink exam', start: '07:30', end: '09:00', hour: null, block: 'pink' },
    { label: 'Yellow exam', start: '09:10', end: '10:40', hour: null, block: 'yellow' },
    { label: 'Make-ups', start: '10:50', end: '11:30', hour: null, info: 'See your teacher' },
    { label: 'Odd', start: '11:40', end: '12:00', hour: 2 },
    { label: 'Both', start: '12:10', end: '12:30', hour: null, block: 'red' }
  ]);
  assert.deepEqual(cal.cleanCalendar(c), c, 'saving it again changes nothing');
});

test('exam day: every color finds its own period, whatever the day letter (today view, schedule, countdown)', () => {
  for (const letter of ['A', 'B', 'C', 'D', null]) {
    const c = cal.cleanCalendar({ anchorDate: letter ? '2026-12-14' : null, anchorLetter: letter || 'A', customTypes: { 'x-exam': EXAM }, types: { '2026-12-14': 'x-exam' } });
    bell.useCustom(c.customTypes);
    const info = cal.dayInfo(c, '2026-12-14');
    assert.deepEqual([info.dayLetter, info.scheduleType], [letter, 'x-exam']);
    const periods = bell.SCHEDULES['x-exam'].periods;
    // the full schedule: each row's class
    assert.deepEqual(periods.map((p) => (bell.classFor(CLASSES, info.dayLetter, p) || {}).name), ['Chemistry', 'English 10', undefined], `Day ${letter}`);
    assert.deepEqual(periods.map((p) => bell.periodBlock(p, info.dayLetter)), ['pink', 'yellow', null]);
    assert.deepEqual(periods.map(bell.isClassPeriod), [true, true, false]);
    // the countdown at 8:00 and 10:00
    const at8 = bell.getCurrentPeriod('x-exam', 8 * 60), at10 = bell.getCurrentPeriod('x-exam', 10 * 60);
    assert.deepEqual([at8.period.label, bell.classFor(CLASSES, info.dayLetter, at8.period).name, at8.minutesLeft], ['Pink exam', 'Chemistry', 60]);
    assert.deepEqual([at10.period.label, bell.classFor(CLASSES, info.dayLetter, at10.period).name, at10.minutesLeft, at10.next.label], ['Yellow exam', 'English 10', 40, 'Make-ups']);
    assert.equal(bell.getCurrentPeriod('x-exam', 12 * 60).status, 'after-school', 'school is out after the last exam');
    // planners and calendars: when a color meets
    assert.equal(bell.blockPeriod(info, 'pink', c.customTypes).start, '07:30');
    assert.equal(bell.blockPeriod(info, 'yellow', c.customTypes).start, '09:10');
    assert.equal(bell.blockPeriod(info, 'blue', c.customTypes), null, 'no Blue exam that day');
    assert.equal(bell.classHoursKnown(info, c.customTypes, 'blue'), true, 'and we can say so, even before day letters are set');
  }
  bell.useCustom({});
});

test('hours still follow the day letter, and a schedule can mix hours and colors', () => {
  const mixed = { label: 'Mixed', lunches: {}, periods: [{ label: 'Hour 1', start: '07:30', end: '08:30', hour: 1 }, { label: 'Silver exam', start: '08:40', end: '10:00', block: 'silver' }] };
  const day = (dayLetter) => ({ schoolDay: true, dayLetter, scheduleType: 'x-mixed' });
  const types = { 'x-mixed': mixed };
  assert.equal(bell.blockPeriod(day('A'), 'yellow', types).label, 'Hour 1', 'Yellow is Hour 1 on Day A');
  assert.equal(bell.blockPeriod(day('B'), 'blue', types).label, 'Hour 1', 'Blue is Hour 1 on Day B');
  assert.equal(bell.blockPeriod(day('B'), 'yellow', types), null);
  assert.equal(bell.blockPeriod(day('B'), 'silver', types).label, 'Silver exam');
  assert.equal(bell.classAt(CLASSES, 'B', 1).name, 'Band', 'classAt by hour is unchanged');
  assert.equal(bell.blockPeriod({ schoolDay: true, dayLetter: 'A', scheduleType: 'daily' }, 'red', {}).hour, 2);
});

test('pasting an exam day from Infinite Campus keeps the colors instead of guessing hours', () => {
  const r = parseDay('Day: Exam Day 2\nPeriod Pink\n7:30 AM - 9:00 AM\nChemistry\nPeriod Yellow\n9:10 AM - 10:40 AM\nEnglish 10', 'B');
  assert.deepEqual(r.periods, [
    { label: 'Pink', start: '07:30', end: '09:00', hour: null, block: 'pink' },
    { label: 'Yellow', start: '09:10', end: '10:40', hour: null, block: 'yellow' }
  ], 'no day letter has Pink before Yellow');
  // colors in a day letter's order are still that day's hours (a MukReady afternoon)
  assert.deepEqual(parseDay('Day: X\nPeriod Green\n10:56 AM - 12:31 PM\nPeriod Purple\n12:36 PM - 1:38 PM').periods.map((p) => [p.hour, p.block]), [[4, undefined], [5, undefined]]);
});

async function as(ctx, n, extra, opts) {
  const c = ctx.client();
  assert.equal((await c.signIn(mock, user(n, extra), undefined, opts)).status, 302);
  return c;
}
test('exam day on the server: saved by the admin, lesson plans reach the class, and calendars put them at the exam time', async () => {
  const ctx = await startApp({ mock });
  const boss = await as(ctx, 99, { email: 'admin@school.test', given_name: 'Ada' });
  const t = await as(ctx, 5, { given_name: 'Jason', family_name: 'Wienke' }, { role: 'teacher' });
  assert.equal((await boss.put(`/api/admin/users/${(await t.me()).id}`, { teacherApproved: true })).status, 200);
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  // the next Monday, as Day B: Yellow doesn't meet on a regular Day B
  let mon = cal.addDays(cal.schoolNow('America/Chicago').date, 1);
  while (new Date(cal.parseDate(mon)).getUTCDay() !== 1) mon = cal.addDays(mon, 1);
  const saved = await boss.put('/api/admin/calendar', { anchorDate: mon, anchorLetter: 'B', customTypes: { 'x-exam': EXAM }, types: { [mon]: 'x-exam' } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.customTypes['x-exam'].periods.map((p) => p.block || null), ['pink', 'yellow', null]);
  assert.deepEqual((await kim.get('/api/calendar')).data.calendar.customTypes['x-exam'].periods[1], { label: 'Yellow exam', start: '09:10', end: '10:40', hour: null, block: 'yellow' }, 'and it is still there when read back');

  await t.put('/api/classes', { yellow: { name: 'English 10' }, blue: { name: 'English 11' } });
  await kim.put('/api/classes', { yellow: { name: 'English 10', teacher: 'Wienke' }, blue: { name: 'English 11', teacher: 'Wienke' } });
  assert.equal((await t.put('/api/plans', { block: 'yellow', date: mon, text: 'Semester exam: bring a pencil' })).status, 200);
  assert.equal((await t.put('/api/plans', { block: 'blue', date: mon, text: 'No Blue exam today' })).status, 200);
  const mine = (await t.get(`/api/plans?from=${mon}&to=${mon}`)).data;
  assert.deepEqual(mine.map((p) => [p.block, p.meets]).sort(), [['blue', false], ['yellow', true]], 'the teacher is told which class meets');
  assert.deepEqual((await kim.get(`/api/plans?from=${mon}&to=${mon}`)).data.map((p) => p.text), ['Semester exam: bring a pencil'], 'students get the plan for the class that has its exam');

  const feeds = (await kim.post('/api/me/calendar')).data;
  const list = events(await (await fetch(feeds.parts.classes.url)).text());
  const plan = list.find((e) => /Semester exam/.test(e.summary));
  assert.ok(plan, 'the plan is in the calendar');
  assert.equal(plan.allDay, false);
  assert.match(plan.description, /^Yellow, Yellow exam \(9:10 AM\)/);
  const school = events(await (await fetch(feeds.parts.school.url)).text()).find((e) => e.uid.startsWith(`day-${mon}`));
  assert.match(school.summary, /Exam day 2/);
  assert.match(school.description, /until 11:30 AM/);
});
