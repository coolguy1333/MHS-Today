'use strict';
// The school's final-exam days (MHS "Final Exam Schedule, Standard Time"): three days, two or three
// 90-minute exams a day, each for one color block whatever the day letter, with the help sessions,
// open-campus lunch and commons work time around them.
//
// The site first had these as "Exam 1/2/3" with each exam tied to an hour (so the class shown
// depended on the day letter, which is wrong on exam days). upgradeExamDays() swaps exactly those
// old schedules for the real ones, once: a schedule an admin has since changed or renamed is left alone.
const exam = (color, start, end) => ({ label: `${color[0].toUpperCase()}${color.slice(1)} Final Exam`, start, end, hour: null, block: color });
const other = (label, start, end) => ({ label, start, end, hour: null });
const AM_HELP = other('AM Help Session', '07:30', '08:05');
const PM_HELP = other('PM Help Session', '14:05', '14:45');
const LUNCH = other('Lunch (open campus)', '11:20', '12:30');

const EXAM_DAYS = {
  'x-exam-1': { label: 'Exam day 1', periods: [AM_HELP, exam('yellow', '08:10', '09:40'), exam('blue', '09:50', '11:20'), LUNCH, exam('purple', '12:35', '14:05'), PM_HELP], lunches: {} },
  'x-exam-2': { label: 'Exam day 2', periods: [AM_HELP, exam('red', '08:10', '09:40'), exam('pink', '09:50', '11:20'), LUNCH, exam('green', '12:35', '14:05'), PM_HELP], lunches: {} },
  'x-exam-3': {
    label: 'Exam day 3',
    periods: [AM_HELP, exam('orange', '08:10', '09:40'), exam('silver', '09:50', '11:20'), other('Student work time (commons)', '11:20', '12:00'),
      other('Lunch (open campus)', '12:00', '13:00'), other('Commons work time', '13:00', '14:45')],
    lunches: {}
  }
};
// what the old ones looked like: named "Exam N", only hour periods, at the exam times
const OLD_LABEL = { 'x-exam-1': 'Exam 1', 'x-exam-2': 'Exam 2', 'x-exam-3': 'Exam 3' };
const isOld = (key, t) => !!t && t.label === OLD_LABEL[key] && Array.isArray(t.periods) && t.periods.length >= 2 && t.periods.length <= 3 &&
  t.periods.every((p) => p && !p.block && typeof p.hour === 'number') && t.periods[0].start === '08:10' && t.periods[1].start === '09:50';

// -> the keys that were replaced (empty when there was nothing to do)
function upgradeExamDays(calendar) {
  const done = [];
  const types = calendar && calendar.customTypes;
  if (!types || typeof types !== 'object') return done;
  for (const key of Object.keys(EXAM_DAYS)) {
    if (!Object.prototype.hasOwnProperty.call(types, key) || !isOld(key, types[key])) continue;
    types[key] = structuredClone(EXAM_DAYS[key]);
    done.push(key);
  }
  return done;
}
module.exports = { EXAM_DAYS, upgradeExamDays };
