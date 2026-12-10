'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const cal = require('../public/js/calendar.js');
const bell = require('../public/js/bellSchedule.js');
const { EXAM_DAYS, upgradeExamDays } = require('../src/examdays');

const old = () => ({
  'x-exam-1': { label: 'Exam 1', periods: [{ label: 'Hour 1', start: '08:10', end: '09:40', hour: 1 }, { label: 'Hour 2', start: '09:50', end: '11:20', hour: 2 }, { label: 'Hour 5', start: '12:35', end: '14:05', hour: 5 }], lunches: {} },
  'x-exam-2': { label: 'Exam 2', periods: [{ label: 'Hour 2', start: '08:10', end: '09:40', hour: 2 }, { label: 'Hour 3', start: '09:50', end: '11:20', hour: 3 }, { label: 'Hour 4', start: '12:35', end: '14:05', hour: 4 }], lunches: { A: { start: '10:56', end: '11:21' } } },
  'x-exam-3': { label: 'Exam 3', periods: [{ label: 'Hour 4', start: '08:10', end: '09:40', hour: 4 }, { label: 'Hour 6', start: '09:50', end: '11:20', hour: 6 }], lunches: {} }
});

test('the exam days are valid schedules and survive cleaning unchanged', () => {
  assert.deepEqual(cal.calendarProblems({ customTypes: EXAM_DAYS }), []);
  const clean = cal.cleanCalendar({ customTypes: structuredClone(EXAM_DAYS) }, '2027-01-04').customTypes;
  assert.deepEqual(clean, EXAM_DAYS);
  const colors = (k) => clean[k].periods.filter((p) => p.block).map((p) => `${p.block} ${p.start}-${p.end}`);
  assert.deepEqual(colors('x-exam-1'), ['yellow 08:10-09:40', 'blue 09:50-11:20', 'purple 12:35-14:05']);
  assert.deepEqual(colors('x-exam-2'), ['red 08:10-09:40', 'pink 09:50-11:20', 'green 12:35-14:05']);
  assert.deepEqual(colors('x-exam-3'), ['orange 08:10-09:40', 'silver 09:50-11:20']);
  assert.deepEqual(clean['x-exam-3'].periods.filter((p) => !p.block).map((p) => `${p.label} ${p.start}-${p.end}`),
    ['AM Help Session 07:30-08:05', 'Student work time (commons) 11:20-12:00', 'Lunch (open campus) 12:00-13:00', 'Commons work time 13:00-14:45']);
  assert.deepEqual([...new Set(Object.values(clean).flatMap((t) => t.periods.map((p) => p.block).filter(Boolean)))].sort(), [...bell.BLOCK_KEYS].sort(), 'every color has one exam');
});

test('the old hour-based exam days are replaced once; changed or other schedules are left alone', () => {
  const c = { customTypes: { ...old(), 'x-mukready-day': { label: 'MukReady Day', periods: [{ label: 'Hour 4', start: '08:10', end: '09:40', hour: 4 }, { label: 'Hour 5', start: '09:50', end: '11:20', hour: 5 }], lunches: {} } } };
  const mine = structuredClone(c.customTypes['x-mukready-day']);
  assert.deepEqual(upgradeExamDays(c), ['x-exam-1', 'x-exam-2', 'x-exam-3']);
  assert.deepEqual(c.customTypes['x-exam-2'], EXAM_DAYS['x-exam-2']);
  assert.deepEqual(c.customTypes['x-mukready-day'], mine);
  assert.deepEqual(upgradeExamDays(c), [], 'nothing the second time');
  const edited = { customTypes: old() };
  edited.customTypes['x-exam-1'].label = 'Finals, day 1';
  edited.customTypes['x-exam-2'].periods[0].block = 'red';
  assert.deepEqual(upgradeExamDays(edited), ['x-exam-3']);
  assert.deepEqual(upgradeExamDays({}), []);
  assert.deepEqual(upgradeExamDays({ customTypes: {} }), []);
});

test('a site saved with the old exam days starts up with the real ones, on the same dates', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { loadConfig } = require('../src/config');
  const { createApp } = require('../src/app');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhs-exam-'));
  const config = loadConfig({ PORT: '0', HOST: '127.0.0.1', DATA_DIR: dir, PUBLIC_URL: 'http://127.0.0.1' });
  const first = createApp(config, { log: () => {} });
  first.state.calendar = cal.cleanCalendar({ anchorDate: '2027-01-04', anchorLetter: 'A', customTypes: old(), types: { '2027-01-12': 'x-exam-1', '2027-01-13': 'x-exam-2', '2027-01-14': 'x-exam-3' } }, '2027-01-04');
  first.db.save(); await first.flush();
  assert.match(fs.readFileSync(path.join(dir, 'db.json'), 'utf8'), /"Exam 1"/);
  const logs = [];
  const c = createApp(config, { log: (...a) => logs.push(a.join(' ')) }).state.calendar;
  assert.deepEqual(c.customTypes['x-exam-1'], EXAM_DAYS['x-exam-1']);
  assert.equal(c.types['2027-01-13'], 'x-exam-2');
  assert.equal(cal.dayInfo(c, '2027-01-14').scheduleType, 'x-exam-3');
  assert.ok(logs.some((l) => /Exam day schedules updated: x-exam-1, x-exam-2, x-exam-3/.test(l)));
  fs.rmSync(dir, { recursive: true, force: true });
});
