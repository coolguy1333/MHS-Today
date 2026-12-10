'use strict';
// The custom schedule editor's arithmetic (public/js/scheduleEdit.js), what makes a schedule
// unusable (calendar.js customTypeProblems), and the server refusing those instead of quietly saving
// something else.
const test = require('node:test');
const assert = require('node:assert/strict');
const cal = require('../public/js/calendar.js');
const bell = require('../public/js/bellSchedule.js');
const E = require('../public/js/scheduleEdit.js');
const { startApp, closeAll, user } = require('./helpers');
const { startMockGoogle } = require('./mock-google');

let mock;
test.before(async () => { mock = await startMockGoogle(); });
test.after(async () => { await mock.close(); });
test.afterEach(closeAll);

const DAILY = () => bell.SCHEDULES.daily.periods.map(({ note, ...p }) => ({ ...p }));
const LUNCH = () => JSON.parse(JSON.stringify(bell.LUNCHES.daily));
const times = (ps) => ps.map((p) => `${p.label.replace('Hour ', 'H').slice(0, 2)} ${p.start}-${p.end}`);
const gaps = (ps) => ps.slice(1).map((p, i) => E.toMin(p.start) - E.toMin(ps[i].end));
const lens = (ps) => ps.map((p) => E.toMin(p.end) - E.toMin(p.start));

test('moving the lunch hour: every period keeps its length, the day starts and ends when it did, lunch rides along', () => {
  const r = E.move(DAILY(), LUNCH(), 3, 1); // Hour 4 (+ lunch) right after Hour 1
  assert.deepEqual(times(r.periods), ['H1 07:30-08:32', 'H4 08:37-10:12', 'H2 10:17-11:19', 'H3 11:24-12:31', 'H5 12:36-13:38', 'H6 13:43-14:45']);
  assert.deepEqual(gaps(r.periods), [5, 5, 5, 5, 5]);
  assert.deepEqual(lens(r.periods).sort(), lens(DAILY()).sort());
  // B Lunch was 35 minutes into Hour 4 and still is
  assert.deepEqual(r.lunches, { A: { start: '08:37', end: '09:02' }, B: { start: '09:12', end: '09:37' }, C: { start: '09:47', end: '10:12' } });
  assert.deepEqual(cal.customTypeProblems({ label: 'Early lunch', periods: r.periods, lunches: r.lunches }), []);
  // moving another period past it shifts lunch by that period's length difference
  const r2 = E.move(DAILY(), LUNCH(), 5, 0);
  assert.equal(r2.periods[0].label, 'Hour 6');
  assert.equal(r2.periods[4].label, 'Hour 4 (+ Lunch)');
  assert.equal(E.toMin(r2.lunches.A.start) - E.toMin(r2.periods[4].start), 0);
  assert.deepEqual(E.move(DAILY(), LUNCH(), 2, 2).periods, DAILY(), 'nowhere to go: nothing changes');
});

test('changing a time: later periods (and lunch) slide; earlier ones stay', () => {
  const r = E.retime(DAILY(), LUNCH(), 1, '08:37', '09:59'); // Hour 2 runs 20 minutes longer
  assert.deepEqual(times(r.periods), ['H1 07:30-08:32', 'H2 08:37-09:59', 'H3 10:04-11:11', 'H4 11:16-12:51', 'H5 12:56-13:58', 'H6 14:03-15:05']);
  assert.deepEqual(r.lunches.B, { start: '11:51', end: '12:16' });
  // a change inside the lunch hour's own start moves lunch with it; its end doesn't
  const h4 = E.retime(DAILY(), LUNCH(), 3, '11:06', '12:31');
  assert.deepEqual(h4.lunches.A, { start: '11:06', end: '11:31' });
  assert.deepEqual(times(h4.periods).slice(4), ['H5 12:36-13:38', 'H6 13:43-14:45']);
  // the last period: nothing after it to move
  assert.deepEqual(E.retime(DAILY(), LUNCH(), 5, '13:43', '15:00').lunches, LUNCH());
});

test('a new end of the day: periods stretch or shrink by the same share, or a warning when they can\'t fit', () => {
  const early = E.fitEnd(DAILY(), LUNCH(), '12:45');
  assert.equal(early.error, undefined);
  assert.equal(early.periods[0].start, '07:30');
  assert.equal(early.periods[5].end, '12:45');
  assert.deepEqual(gaps(early.periods), [5, 5, 5, 5, 5], 'passing times stay');
  assert.ok(lens(early.periods).every((n) => n >= 40 && n <= 70));
  assert.deepEqual(cal.customTypeProblems({ label: 'Out at 12:45', periods: early.periods, lunches: early.lunches }), [], 'lunch is still inside Hour 4');
  const late = E.fitEnd(DAILY(), LUNCH(), '15:30');
  assert.equal(late.periods[5].end, '15:30');
  assert.deepEqual(cal.customTypeProblems({ label: 'Late', periods: late.periods, lunches: late.lunches }), []);
  // far too early: nothing changes, and it says why
  const no = E.fitEnd(DAILY(), LUNCH(), '08:40');
  assert.match(no.error, /6 periods and their passing time need at least 85 minutes, but 7:30 AM to 8:40 AM is 70/);
  assert.deepEqual(no.periods, DAILY());
  assert.deepEqual(no.lunches, LUNCH());
  // just enough room: every period gets its 10 minutes
  const tight = E.fitEnd(DAILY(), LUNCH(), '08:55');
  assert.equal(tight.error, undefined);
  assert.deepEqual(lens(tight.periods), [10, 10, 10, 10, 10, 10]);
  assert.equal(tight.periods[5].end, '08:55');
  assert.match(E.fitEnd([{ label: 'x', start: '', end: '' }], {}, '12:00').error, /Fill in every period/);
});

test('nudging lunch stays inside its period', () => {
  const later = E.nudgeLunch(DAILY(), LUNCH(), 5);
  assert.deepEqual(later, { lunches: LUNCH(), stuck: true }, 'C Lunch already ends with Hour 4');
  const short = { A: { start: '11:00', end: '11:25' } };
  assert.deepEqual(E.nudgeLunch(DAILY(), short, -5).lunches.A, { start: '10:56', end: '11:21' }, 'only as far as Hour 4 starts');
  assert.deepEqual(E.nudgeLunch(DAILY(), short, 10).lunches.A, { start: '11:10', end: '11:35' });
});

test('what makes a schedule unusable: overlaps, bad times, missing names, lunch outside its period', () => {
  const p = (label, start, end, extra = {}) => ({ label, start, end, hour: null, ...extra });
  assert.deepEqual(cal.customTypeProblems({ label: 'Ok', periods: [p('A', '07:30', '08:00'), p('B', '08:00', '09:00')], lunches: {} }), [], 'touching is fine');
  assert.deepEqual(cal.customTypeProblems({ label: '', periods: [] }), ['Give the schedule a name.', 'Add at least one period.']);
  assert.deepEqual(cal.customTypeProblems({ label: 'X', periods: [p('A', '07:30', '08:30'), p('B', '08:15', '09:00'), p('', '09:00', '08:00'), p('D', '', '10:00')] }), [
    'Period 3 needs a name.', 'Period 3: the end time has to be after the start time.', 'D needs a start and an end time.', 'B (8:15 AM) starts before A ends (8:30 AM).'
  ]);
  // typed out of order is still checked in time order
  assert.deepEqual(cal.customTypeProblems({ label: 'X', periods: [p('Late', '10:00', '11:00'), p('Early', '07:30', '10:30')] }), ['Late (10:00 AM) starts before Early ends (10:30 AM).']);
  assert.match(cal.customTypeProblems({ label: 'X', periods: Array.from({ length: 17 }, (_, i) => p(`P${i}`, `${String(7 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`, `${String(7 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '55' : '25'}`)) })[0], /up to 16 periods/);
  const h4 = p('Hour 4', '10:56', '12:31', { hour: 4 });
  assert.deepEqual(cal.customTypeProblems({ label: 'X', periods: [h4], lunches: { A: { start: '10:30', end: '10:55' }, B: { start: '12:00', end: '11:00' } } }),
    ['A Lunch (10:30 AM – 10:55 AM) has to be inside Hour 4 (10:56 AM – 12:31 PM).', 'Check the B Lunch times.']);
});

test('lunch can be moved to another period: saved, and every page asks the same question', () => {
  const type = { label: 'Late lunch', lunches: { A: { start: '12:36', end: '13:01' }, B: { start: '12:40', end: '13:05' }, C: { start: '13:10', end: '13:38' } },
    periods: [{ label: 'Hour 4', start: '10:56', end: '12:31', hour: 4 }, { label: 'Hour 5 (+ Lunch)', start: '12:36', end: '13:38', hour: 5, lunch: true }, { label: 'Assembly', start: '13:43', end: '14:45', hour: null, lunch: true }] };
  const c = cal.cleanCalendar({ customTypes: { 'x-late-lunch': type } });
  assert.deepEqual(c.customTypes['x-late-lunch'].periods.map((p) => p.lunch || false), [false, true, false], 'one period, and only a class period');
  bell.useCustom(c.customTypes);
  const [h4, h5] = bell.SCHEDULES['x-late-lunch'].periods;
  assert.equal(bell.isLunchPeriod('x-late-lunch', h4), false);
  assert.equal(bell.isLunchPeriod('x-late-lunch', h5), true);
  assert.equal(bell.isLunchPeriod('daily', bell.SCHEDULES.daily.periods[3]), true, 'Hour 4 everywhere else');
  assert.equal(bell.isLunchPeriod('daily', bell.SCHEDULES.daily.periods[4]), false);
  assert.deepEqual(bell.lunchTimes('x-late-lunch', 'A'), { start: '12:36', end: '13:01' });
  assert.equal(E.lunchIndex(type.periods), 1);
  bell.useCustom({});
});

async function as(ctx, n, extra) {
  const c = ctx.client();
  assert.equal((await c.signIn(mock, user(n, extra))).status, 302);
  return c;
}
test('the server refuses a schedule it would have to change, says why, and keeps what was saved', async () => {
  const ctx = await startApp({ mock });
  const boss = await as(ctx, 99, { email: 'admin@school.test', given_name: 'Ada' });
  const good = { label: 'Assembly', lunches: {}, periods: [{ label: 'Hour 1', start: '07:30', end: '08:30', hour: 1 }, { label: 'Assembly', start: '08:35', end: '09:30', hour: null }] };
  assert.equal((await boss.put('/api/admin/calendar', { customTypes: { 'x-assembly': good } })).status, 200);
  const overlap = { ...good, periods: [good.periods[0], { label: 'Assembly', start: '08:15', end: '09:30', hour: null }] };
  const r = await boss.put('/api/admin/calendar', { customTypes: { 'x-assembly': overlap } });
  assert.equal(r.status, 400);
  assert.equal(r.data.error, 'Assembly: Assembly (8:15 AM) starts before Hour 1 ends (8:30 AM).');
  assert.deepEqual((await boss.get('/api/calendar')).data.calendar.customTypes['x-assembly'].periods.map((p) => p.start), ['07:30', '08:35'], 'the saved one is untouched');
  // a 13th schedule used to vanish without a word
  const many = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`x-day-${i}`, { ...good, label: `Day ${i}` }]));
  const full = await boss.put('/api/admin/calendar', { customTypes: many });
  assert.equal(full.status, 400);
  assert.match(full.data.error, /up to 12 custom schedules \(there are 13\)/);
  const twelve = Object.fromEntries(Object.entries(many).slice(0, 12));
  assert.equal((await boss.put('/api/admin/calendar', { customTypes: twelve })).status, 200);
  // saved means saved: after a restart all twelve are still there, periods and all
  await ctx.app.flush();
  const again = require('../src/db').openDb(ctx.dataDir).state.calendar.customTypes;
  assert.equal(Object.keys(again).length, 12);
  assert.deepEqual(again['x-day-11'].periods, cal.cleanCalendar({ customTypes: twelve }).customTypes['x-day-11'].periods);
});
