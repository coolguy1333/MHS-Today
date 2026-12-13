'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const cal = require('../public/js/calendar.js');
const bell = require('../public/js/bellSchedule.js');

// Mon 2026-09-28 is Day B; Thanksgiving break removes Thu/Fri Nov 26-27 2026.
const base = { ...cal.emptyCalendar(), anchorDate: '2026-09-28', anchorLetter: 'B' };
const letter = (c, d) => cal.dayInfo(c, d).dayLetter;

test('parseDate rejects impossible dates', () => {
  assert.equal(cal.parseDate('2026-02-31'), null);
  assert.equal(cal.parseDate('2026-13-01'), null);
  assert.equal(cal.parseDate('0050-01-01'), null);
  assert.equal(cal.parseDate('2026-2-3'), null);
  assert.equal(cal.parseDate(20260101), null);
  assert.notEqual(cal.parseDate('2024-02-29'), null);
  assert.equal(cal.parseDate('2026-02-29'), null);
});

test('letters advance one per school day and skip weekends', () => {
  assert.equal(letter(base, '2026-09-28'), 'B'); // Mon
  assert.equal(letter(base, '2026-09-29'), 'C');
  assert.equal(letter(base, '2026-09-30'), 'D');
  assert.equal(letter(base, '2026-10-01'), 'A');
  assert.equal(letter(base, '2026-10-02'), 'B'); // Fri
  assert.equal(letter(base, '2026-10-05'), 'C'); // next Mon follows Fri
});

test('letters count backwards before the anchor', () => {
  assert.equal(letter(base, '2026-09-25'), 'A'); // Fri before
  assert.equal(letter(base, '2026-09-24'), 'D');
  assert.equal(letter(base, '2026-09-23'), 'C');
  assert.equal(letter(base, '2026-09-22'), 'B');
  assert.equal(letter(base, '2026-09-21'), 'A'); // a full week back: 5 school days, B-5 = A
});

test('backwards math agrees with forwards math', () => {
  // Re-anchor on a later date using the letter computed going forward; earlier dates must be unchanged.
  const fwd = letter(base, '2026-11-02');
  const moved = { ...base, anchorDate: '2026-11-02', anchorLetter: fwd };
  for (let d = '2026-08-24'; d < '2026-12-20'; d = cal.addDays(d, 1)) {
    assert.equal(letter(moved, d), letter(base, d), d);
  }
});

test('no-school days have no letter and are skipped by the rotation', () => {
  const c = { ...base, noSchool: { '2026-09-30': 'Teacher workday' } };
  const info = cal.dayInfo(c, '2026-09-30');
  assert.equal(info.schoolDay, false);
  assert.equal(info.reason, 'no-school');
  assert.equal(info.label, 'Teacher workday');
  assert.equal(info.dayLetter, null);
  assert.equal(letter(c, '2026-10-01'), 'D'); // Wed skipped, so Thu is D not A
});

test('weekends are not school days', () => {
  const info = cal.dayInfo(base, '2026-10-03');
  assert.equal(info.schoolDay, false);
  assert.equal(info.reason, 'weekend');
});

test('anchor on a non-school day means the next school day gets the letter', () => {
  const c = { ...base, anchorDate: '2026-10-03', anchorLetter: 'C' }; // Saturday
  assert.equal(letter(c, '2026-10-05'), 'C');
  assert.equal(letter(c, '2026-10-02'), 'B');
});

test('schedule types: date override beats weekday pattern beats daily', () => {
  const c = { ...base, weekdayTypes: { 3: 'early_release' }, types: { '2026-10-07': 'advisory', '2026-10-14': 'daily' } };
  assert.equal(cal.dayInfo(c, '2026-09-30').scheduleType, 'early_release'); // a Wednesday
  assert.equal(cal.dayInfo(c, '2026-10-07').scheduleType, 'advisory');
  assert.equal(cal.dayInfo(c, '2026-10-14').scheduleType, 'daily');
  assert.equal(cal.dayInfo(c, '2026-09-29').scheduleType, 'daily');
});

test('no anchor -> no letter, never throws', () => {
  assert.equal(letter(cal.emptyCalendar(), '2026-09-30'), null);
  assert.equal(letter({ ...base, anchorLetter: 'Z' }, '2026-09-30'), null);
  assert.equal(letter(base, '2035-01-01'), null); // absurdly far away
  assert.throws(() => cal.dayInfo(base, 'nope'));
});

test('nextSchoolDay skips weekends and holidays in both directions', () => {
  const c = { ...base, noSchool: { '2026-10-05': 'x' } };
  assert.equal(cal.nextSchoolDay(c, '2026-10-02'), '2026-10-06');
  assert.equal(cal.nextSchoolDay(c, '2026-10-06', -1), '2026-10-02');
});

test('schoolNow uses the school time zone, not the machine zone', () => {
  const t = new Date('2026-09-30T03:30:00Z'); // 10:30 PM Sep 29 in Chicago (CDT)
  const n = cal.schoolNow('America/Chicago', t);
  assert.equal(n.date, '2026-09-29');
  assert.equal(n.minutes, 22 * 60 + 30);
  const mid = cal.schoolNow('America/Chicago', new Date('2026-09-30T05:00:00Z')); // midnight, must be 0 not 24
  assert.equal(mid.date, '2026-09-30');
  assert.equal(mid.minutes, 0);
});

test('cleanCalendar drops junk and keeps valid data', () => {
  const c = cal.cleanCalendar({
    anchorDate: '2026-09-28', anchorLetter: 'C',
    noSchool: { '2026-11-26': 'Thanks\u0000giving\n', 'bad': 'x', '2026-02-31': 'y', __proto__: 'z' },
    types: { '2026-10-07': 'advisory', '2026-10-08': 'lunch' },
    weekdayTypes: { 3: 'early_release', 1: 'daily', 9: 'advisory', 2: 'nonsense' }
  });
  assert.equal(c.anchorLetter, 'C');
  assert.deepEqual(c.noSchool, { '2026-11-26': 'Thanks giving' });
  assert.deepEqual(c.types, { '2026-10-07': 'advisory' });
  assert.deepEqual(c.weekdayTypes, { 3: 'early_release' });
  assert.deepEqual(cal.cleanCalendar(null), cal.emptyCalendar());
  assert.equal(cal.cleanCalendar({ anchorDate: '1999-01-01' }).anchorDate, null);
  const pruned = cal.cleanCalendar({ noSchool: { '2024-01-01': 'old', '2026-09-01': 'new' } }, '2026-09-30');
  assert.deepEqual(Object.keys(pruned.noSchool), ['2026-09-01']);
});

test('bell: period status and countdowns', () => {
  const at = (hhmm) => bell.timeToMinutes(hhmm);
  let r = bell.getCurrentPeriod('daily', at('07:00'));
  assert.equal(r.status, 'before-school'); assert.equal(r.minutesUntil, 30); assert.equal(r.next.hour, 1);
  r = bell.getCurrentPeriod('daily', at('07:30'));
  assert.equal(r.status, 'in-class'); assert.equal(r.period.hour, 1); assert.equal(r.minutesLeft, 62); assert.equal(r.next.hour, 2);
  r = bell.getCurrentPeriod('daily', at('08:32')); // exactly at the end -> passing
  assert.equal(r.status, 'passing'); assert.equal(r.next.hour, 2); assert.equal(r.minutesUntil, 5);
  r = bell.getCurrentPeriod('daily', at('14:44'));
  assert.equal(r.status, 'in-class'); assert.equal(r.next, null);
  assert.equal(bell.getCurrentPeriod('daily', at('14:45')).status, 'after-school');
  assert.equal(bell.getCurrentPeriod('advisory', at('10:40')).period.hour, 'advisory');
  assert.equal(bell.getCurrentPeriod('nonsense', at('08:00')).status, 'in-class'); // falls back to daily
});

test('bell: 12-hour formatting', () => {
  assert.equal(bell.formatTime('00:05'), '12:05 AM');
  assert.equal(bell.formatTime('07:30'), '7:30 AM');
  assert.equal(bell.formatTime('12:00'), '12:00 PM');
  assert.equal(bell.formatTime('13:43'), '1:43 PM');
});

test('bell: color blocks follow the MHS Daily Schedule grid', () => {
  assert.deepEqual(['A', 'B', 'C', 'D'].map((d) => [1, 2, 3, 4, 5, 6].map((hr) => bell.blockFor(d, hr))), [
    ['yellow', 'red', 'pink', 'green', 'purple', 'silver'],
    ['blue', 'red', 'pink', 'orange', 'green', 'silver'],
    ['yellow', 'blue', 'pink', 'orange', 'purple', 'green'],
    ['yellow', 'red', 'blue', 'orange', 'purple', 'silver']
  ]);
  for (const row of Object.values(bell.ROTATION)) assert.equal(new Set(row).size, 6, 'a block meets at most once a day');
  for (const k of bell.BLOCK_KEYS) assert.equal(bell.meetings(k).length, 3, `${k} meets on three days`);
  assert.equal(bell.blockFor('E', 1), null); assert.equal(bell.blockFor('A', 7), null); assert.equal(bell.blockFor('A', 'advisory'), null);
  assert.equal(bell.blockFor('__proto__', 1), null);
  assert.deepEqual(bell.LUNCH_BLOCKS, ['green', 'orange']);
});

test('bell: lunches sit inside Hour 4 and follow your Hour 4 class', () => {
  for (const [key, lunches] of Object.entries(bell.LUNCHES)) {
    const h4 = bell.SCHEDULES[key].periods.find((p) => p.hour === bell.LUNCH_HOUR);
    for (const l of bell.LUNCH_NAMES) {
      assert.ok(lunches[l].start >= h4.start && lunches[l].end <= h4.end && lunches[l].start < lunches[l].end, `${key} ${l}`);
    }
  }
  const classes = { green: { name: 'Bio', lunch: 'A' }, orange: { name: 'Gym', lunch: 'C' } };
  assert.equal(bell.lunchFor(classes, 'A'), 'A');
  assert.equal(bell.lunchFor(classes, 'D'), 'C');
  assert.equal(bell.lunchFor({ green: { name: 'Bio' } }, 'A'), null);
  assert.equal(bell.lunchFor(null, 'A'), null);
  assert.deepEqual(bell.atLunch('daily', 'B', bell.timeToMinutes('11:40')), { minutesLeft: 16 });
  assert.equal(bell.atLunch('daily', 'B', bell.timeToMinutes('11:56')), null);
  assert.equal(bell.atLunch('daily', null, bell.timeToMinutes('11:40')), null);
  assert.ok(bell.atLunch('early_release', 'A', bell.timeToMinutes('10:00')));
});

test('bell: every schedule is ordered and non-overlapping', () => {
  for (const s of Object.values(bell.SCHEDULES)) {
    let prevEnd = -1;
    for (const p of s.periods) {
      const a = bell.timeToMinutes(p.start), b = bell.timeToMinutes(p.end);
      assert.ok(a > prevEnd && b > a, `${s.key} ${p.label}`);
      prevEnd = b;
    }
  }
});

test('custom day schedules: kept when valid, used by days and weekdays, dropped with their days when not', () => {
  const muk = {
    label: '  MukReady ', lunches: { A: { start: '10:56', end: '11:21' }, B: { start: '12:00', end: '11:00' } },
    periods: [
      { label: 'Hour 4 (+ Lunch)', start: '10:56', end: '12:31', hour: 4 },
      { label: 'Pre-Adv', start: '07:30', end: '08:05', hour: 'advisory' },
      { label: 'Speaker 1', start: '08:10', end: '08:40', hour: 7, info: 'Room is in Infinite Campus' },
      { label: 'Overlap', start: '08:30', end: '09:00', hour: null },
      { label: '', start: '09:00', end: '09:10' },
      { label: 'Backwards', start: '10:00', end: '09:00' }
    ]
  };
  const c = cal.cleanCalendar({
    anchorDate: '2026-11-02', anchorLetter: 'C',
    customTypes: { 'x-mukready': muk, 'bad key': muk, 'x-empty': { label: 'Empty', periods: [] }, 'x-nameless': { periods: muk.periods } },
    types: { '2026-11-04': 'x-mukready', '2026-11-05': 'x-empty' }, weekdayTypes: { 5: 'x-mukready', 4: 'x-nope' }
  });
  assert.deepEqual(Object.keys(c.customTypes), ['x-mukready']);
  assert.deepEqual(c.customTypes['x-mukready'], {
    label: 'MukReady', lunches: { A: { start: '10:56', end: '11:21' } },
    periods: [
      { label: 'Pre-Adv', start: '07:30', end: '08:05', hour: 'advisory' },
      { label: 'Speaker 1', start: '08:10', end: '08:40', hour: null, info: 'Room is in Infinite Campus' },
      { label: 'Hour 4 (+ Lunch)', start: '10:56', end: '12:31', hour: 4 }
    ]
  });
  assert.deepEqual(c.types, { '2026-11-04': 'x-mukready' });
  assert.deepEqual(c.weekdayTypes, { 5: 'x-mukready' });
  assert.equal(cal.dayInfo(c, '2026-11-04').scheduleType, 'x-mukready');
  assert.equal(cal.dayInfo(c, '2026-11-04').dayLetter, 'A', 'a custom day is a school day like any other');
  assert.deepEqual(cal.cleanCalendar({ ...c, customTypes: {} }).types, {}, 'deleting a schedule frees its days');
});

// ---- day-letter fixes: a list, each counting on until the next
const letters = (c, from, n) => { const out = []; for (let d = from, i = 0; i < n; d = cal.addDays(d, 1), i++) { const di = cal.dayInfo(c, d); if (di.schoolDay) out.push(`${d.slice(5)}:${di.dayLetter}`); } return out.join(' '); };
const withFix = (c, d, l) => cal.cleanCalendar({ ...c, anchorDate: undefined, letterFixes: cal.setLetterFix(c, d, l) });

test('letter fixes: the old single anchor becomes a one-fix list and gives the same letters', () => {
  const old = { anchorDate: '2026-09-01', anchorLetter: 'B', noSchool: { '2026-09-07': 'Labor Day' }, types: {}, weekdayTypes: {}, customTypes: {} };
  const now = cal.cleanCalendar(old);
  assert.deepEqual(now.letterFixes, [{ date: '2026-09-01', letter: 'B' }]);
  assert.deepEqual([now.anchorDate, now.anchorLetter], ['2026-09-01', 'B'], 'older pages still find the first fix');
  assert.equal(letters(now, '2026-08-20', 40), letters(old, '2026-08-20', 40), 'no day changes, before or after the anchor');
  assert.deepEqual(cal.cleanCalendar(now).letterFixes, now.letterFixes, 'cleaning again changes nothing');
  assert.deepEqual(cal.cleanCalendar({}).letterFixes, []);
  assert.equal(cal.dayInfo(cal.cleanCalendar({}), '2026-09-01').dayLetter, null);
});

test('letter fixes: two in a row, and one in the middle of the year, never change an earlier day', () => {
  let c = cal.cleanCalendar({ anchorDate: '2026-09-01', anchorLetter: 'A' }); // Tue Sep 1 = A
  const before = letters(c, '2026-08-17', 200);
  assert.match(letters(c, '2026-09-01', 4), /^09-01:A 09-02:B 09-03:C 09-04:D$/);
  c = withFix(c, '2026-09-03', 'A'); // the letter drifted: Thu is A again
  c = withFix(c, '2026-09-04', 'D'); // and Fri is D: two fixes on days next to each other
  assert.equal(letters(c, '2026-09-01', 9), '09-01:A 09-02:B 09-03:A 09-04:D 09-07:A 09-08:B 09-09:C');
  c = withFix(c, '2027-01-19', 'A'); // semester 2 starts over at A
  const after = letters(c, '2026-08-17', 200);
  const upTo = (s, d) => s.split(' ').filter((x) => x.slice(0, 5) < d.slice(5) && x.slice(0, 2) !== '01').join(' ');
  assert.equal(upTo(after, '2026-09-03'), upTo(before, '2026-09-03'), 'days before the first new fix are as they were');
  assert.equal(cal.dayInfo(c, '2027-01-18').dayLetter, cal.dayInfo(withFix(c, '2027-01-19', 'C'), '2027-01-18').dayLetter, 'changing a fix leaves the day before it alone');
  assert.equal(letters(c, '2027-01-19', 4), '01-19:A 01-20:B 01-21:C 01-22:D');
  assert.deepEqual(c.letterFixes.map((f) => f.date), ['2026-09-01', '2026-09-03', '2026-09-04', '2027-01-19']);
  // setting the same day again replaces it; removing one goes back to counting from the one before
  assert.deepEqual(withFix(c, '2026-09-04', 'B').letterFixes.filter((f) => f.date === '2026-09-04'), [{ date: '2026-09-04', letter: 'B' }]);
  const gone = cal.cleanCalendar({ ...c, letterFixes: cal.removeLetterFix(c, '2026-09-04') });
  assert.equal(letters(gone, '2026-09-03', 5), '09-03:A 09-04:B 09-07:C');
});

test('letter fixes: a fix on the day after days off, and one earlier than every other fix', () => {
  let c = cal.cleanCalendar({ anchorDate: '2026-11-02', anchorLetter: 'A', noSchool: { '2026-11-26': 'Thanksgiving', '2026-11-27': 'Thanksgiving' } });
  const wed = cal.dayInfo(c, '2026-11-25').dayLetter;
  c = withFix(c, '2026-11-30', 'A'); // the Monday after the break
  assert.equal(cal.dayInfo(c, '2026-11-25').dayLetter, wed, 'the day before the break keeps its letter');
  assert.equal(cal.dayInfo(c, '2026-11-26').dayLetter, null);
  assert.equal(letters(c, '2026-11-30', 3), '11-30:A 12-01:B 12-02:C');
  // a fix on a day off counts from the next school day, like the old anchor
  const off = cal.cleanCalendar({ ...c, letterFixes: [...c.letterFixes.filter((f) => f.date !== '2026-11-30'), { date: '2026-11-26', letter: 'D' }] });
  assert.equal(cal.dayInfo(off, '2026-11-30').dayLetter, 'D');
  // earlier than the first fix: the school day before it is pinned, so nothing before changes
  const was = letters(c, '2026-10-01', 22);
  const early = withFix(c, '2026-10-20', 'D');
  assert.equal(letters(early, '2026-10-01', 19), was.split(' ').slice(0, 13).join(' '), 'Oct 1-19 unchanged');
  assert.equal(cal.dayInfo(early, '2026-10-20').dayLetter, 'D');
  assert.equal(cal.dayInfo(early, '2026-11-02').dayLetter, 'A', 'the later fix still holds');
  assert.deepEqual(early.letterFixes.map((f) => f.date), ['2026-10-19', '2026-10-20', '2026-11-02', '2026-11-30']);
});

test('letter fixes: untrusted input is cleaned (bad rows dropped, one per day, sorted, capped)', () => {
  const c = cal.cleanCalendar({ letterFixes: [{ date: '2026-09-02', letter: 'B' }, { date: 'nope', letter: 'A' }, { date: '2026-09-01', letter: 'E' }, null, 'x', { date: '2026-09-01', letter: 'A' }, { date: '2026-09-02', letter: 'C' }], anchorDate: '2020-01-01', anchorLetter: 'D' });
  assert.deepEqual(c.letterFixes, [{ date: '2026-09-01', letter: 'A' }, { date: '2026-09-02', letter: 'C' }], 'the list wins over an old anchor sent with it');
  const many = cal.cleanCalendar({ letterFixes: Array.from({ length: 300 }, (_, i) => ({ date: cal.addDays('2026-01-01', i), letter: 'A' })) });
  assert.equal(many.letterFixes.length, cal.MAX_FIXES);
  assert.equal(many.letterFixes[many.letterFixes.length - 1].date, cal.addDays('2026-01-01', 299), 'the newest are kept');
});
