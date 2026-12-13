// Mukwonago High School bell schedule, from the official "MHS Hallway Bell
// Schedule" doc linked from mhs.masd.k12.wi.us. Times are 24-hour 'HH:MM'
// in school time (see SCHOOL_TZ on the server, America/Chicago by default).
// Loaded by the browser (<script>) and by the tests (require).
(function (root) {
  'use strict';

  const SCHEDULES = {
    daily: {
      key: 'daily',
      label: 'Daily',
      periods: [
        { hour: 1, label: 'Hour 1', start: '07:30', end: '08:32' },
        { hour: 2, label: 'Hour 2', start: '08:37', end: '09:39' },
        { hour: 3, label: 'Hour 3', start: '09:44', end: '10:51', note: { text: 'MTV & Announcements', start: '09:44', end: '09:49' } }, // MTV is the start of Hour 3
        { hour: 4, label: 'Hour 4 (+ Lunch)', start: '10:56', end: '12:31' },
        { hour: 5, label: 'Hour 5', start: '12:36', end: '13:38' },
        { hour: 6, label: 'Hour 6', start: '13:43', end: '14:45' }
      ]
    },
    advisory: {
      key: 'advisory',
      label: 'Advisory Day',
      periods: [
        { hour: 1, label: 'Hour 1', start: '07:30', end: '08:27' },
        { hour: 2, label: 'Hour 2', start: '08:32', end: '09:29' },
        { hour: 3, label: 'Hour 3', start: '09:34', end: '10:31' },
        { hour: 'advisory', label: 'Advisory', start: '10:36', end: '11:06' },
        { hour: 4, label: 'Hour 4 (+ Lunch)', start: '11:11', end: '12:41' },
        { hour: 5, label: 'Hour 5', start: '12:46', end: '13:43' },
        { hour: 6, label: 'Hour 6', start: '13:48', end: '14:45' }
      ]
    },
    early_release: {
      key: 'early_release',
      label: 'Early Release',
      periods: [
        { hour: 1, label: 'Hour 1', start: '07:30', end: '08:13' },
        { hour: 2, label: 'Hour 2', start: '08:18', end: '09:01' },
        { hour: 3, label: 'Hour 3', start: '09:06', end: '09:49' },
        { hour: 4, label: 'Hour 4 (+ Lunch)', start: '09:54', end: '11:09' },
        { hour: 5, label: 'Hour 5', start: '11:14', end: '11:57' },
        { hour: 6, label: 'Hour 6', start: '12:02', end: '12:45' }
      ]
    }
  };

  // Color blocks: every class belongs to one color, and the day letter decides
  // which hour that color meets in (the "Daily Schedule" grid). Each day skips two colors.
  const BLOCKS = [
    { key: 'yellow', label: 'Yellow', color: '#ffe14d', ink: '#1f1f1f' },
    { key: 'red', label: 'Red', color: '#c62828', ink: '#ffffff' },
    { key: 'pink', label: 'Pink', color: '#c2189b', ink: '#ffffff' },
    { key: 'green', label: 'Green', color: '#15803d', ink: '#ffffff' },
    { key: 'orange', label: 'Orange', color: '#c2410c', ink: '#ffffff' },
    { key: 'purple', label: 'Purple', color: '#c7a6ff', ink: '#1f1f1f' },
    { key: 'silver', label: 'Silver', color: '#6b7280', ink: '#ffffff' },
    { key: 'blue', label: 'Blue', color: '#2f6fbf', ink: '#ffffff' }
  ];
  // ROTATION[letter][hour - 1] = block key
  const ROTATION = {
    A: ['yellow', 'red', 'pink', 'green', 'purple', 'silver'],
    B: ['blue', 'red', 'pink', 'orange', 'green', 'silver'],
    C: ['yellow', 'blue', 'pink', 'orange', 'purple', 'green'],
    D: ['yellow', 'red', 'blue', 'orange', 'purple', 'silver']
  };
  const BLOCK_KEYS = BLOCKS.map((b) => b.key);
  // Advisory isn't a color block: it's saved as classes.advisory and shown on Advisory days.
  const ADVISORY = 'advisory';
  const blockInfo = (key) => BLOCKS.find((b) => b.key === key) || null;
  function blockFor(letter, hour) {
    const row = Object.prototype.hasOwnProperty.call(ROTATION, letter) ? ROTATION[letter] : null;
    return row && Number.isInteger(hour) ? row[hour - 1] || null : null;
  }
  // Which hours a block meets in: [{ letter, hour }]
  function meetings(key) {
    const out = [];
    for (const [letter, row] of Object.entries(ROTATION)) row.forEach((k, i) => { if (k === key) out.push({ letter, hour: i + 1 }); });
    return out;
  }

  // Lunch happens inside Hour 4, so it belongs to whichever class you have in Hour 4
  // (Green on Day A, Orange on B-D). LUNCHES[scheduleKey][lunch] = { start, end }
  const LUNCH_HOUR = 4;
  const LUNCH_BLOCKS = [...new Set(Object.values(ROTATION).map((row) => row[LUNCH_HOUR - 1]))];
  const LUNCH_NAMES = ['A', 'B', 'C'];
  const LUNCHES = {
    daily: { A: { start: '10:56', end: '11:21' }, B: { start: '11:31', end: '11:56' }, C: { start: '12:06', end: '12:31' } },
    advisory: { A: { start: '11:11', end: '11:36' }, B: { start: '11:41', end: '12:06' }, C: { start: '12:16', end: '12:41' } },
    early_release: { A: { start: '09:54', end: '10:19' }, B: { start: '10:19', end: '10:44' }, C: { start: '10:44', end: '11:09' } }
  };
  // Someone's lunch ('A' | 'B' | 'C' | null) on a day letter, from their classes.
  function lunchFor(classes, letter) {
    const key = blockFor(letter, LUNCH_HOUR);
    const c = key && classes && Object.prototype.hasOwnProperty.call(classes, key) ? classes[key] : null;
    return c && LUNCH_NAMES.includes(c.lunch) ? c.lunch : null;
  }
  function lunchTimes(scheduleKey, lunch) {
    const day = LUNCHES[scheduleKey] || LUNCHES.daily;
    return LUNCH_NAMES.includes(lunch) ? day[lunch] : null;
  }
  // Is `minutes` inside that lunch? -> { minutesLeft } or null
  function atLunch(scheduleKey, lunch, minutes) {
    const t = lunchTimes(scheduleKey, lunch);
    if (!t) return null;
    const start = timeToMinutes(t.start), end = timeToMinutes(t.end);
    return minutes >= start && minutes < end ? { minutesLeft: end - minutes } : null;
  }

  // Same class = same name, and the same teacher when both have one. Teachers are compared by last
  // name, so "Mr. Smith", "Smith", "Smith, John" and "John Smith" all match.
  const normClass = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  // Accents and apostrophes are dropped first ("Juárez" is "juarez", "O'Brien" is "obrien"): otherwise
  // the letters around them would be cut off and different names could match ("Pérez" and "Juárez").
  // A hyphenated last name is one name ("Lopez-Wienke" is "lopezwienke"), so it never matches "Wienke".
  function teacherKey(t) {
    let s = String(t || '').normalize('NFD').replace(/\p{M}/gu, '').replace(/['’]/g, '')
      .replace(/([a-z0-9])\s*[-‐‑–]\s*(?=[a-z0-9])/gi, '$1').toLowerCase();
    if (s.includes(',')) s = s.split(',')[0]; // "Smith, John"
    const words = s.replace(/[^a-z0-9]+/g, ' ').split(' ')
      .filter((w) => w.length > 1 && !['mr', 'mrs', 'ms', 'miss', 'mx', 'dr', 'coach', 'prof', 'sr', 'jr'].includes(w));
    return words.length ? words[words.length - 1] : '';
  }
  // A "class" that means you're not at school then: Early Release, Late Arrival (from Infinite Campus).
  const outOfSchool = (c) => !!c && /\b(early\s*release|late\s*(arrival|start)|release\s*time|work\s*release)\b/i.test(c.name || '');
  function sameClass(a, b) {
    if (!a || !b || outOfSchool(a) || outOfSchool(b) || normClass(a.name) !== normClass(b.name)) return false;
    const ta = teacherKey(a.teacher), tb = teacherKey(b.teacher);
    return !ta || !tb || ta === tb;
  }

  // Could two class names be the same class, typed differently? "Eng 10", "English 10 Honors" and
  // "English 10" can; "English 11" and "English 10", or "Biology" and "English 10", can't. Different
  // numbers (Roman numerals count: "Algebra II" is "Algebra 2") mean different classes; otherwise every
  // word of the shorter name must start, or be the start of, a word of the other.
  const ROMAN = { i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9', x: '10' };
  function classNamesAlike(a, b) {
    const split = (s) => normClass(s).split(' ').filter(Boolean).map((w) => (Object.prototype.hasOwnProperty.call(ROMAN, w) ? ROMAN[w] : w)); // (hasOwn: a class called "Constructor" is just a word)
    const wa = split(a), wb = split(b);
    if (!wa.length || !wb.length) return false;
    const nums = (ws) => ws.filter((w) => /^\d+$/.test(w)).map(Number).sort().join(',');
    if (nums(wa) && nums(wb) && nums(wa) !== nums(wb)) return false;
    const words = (ws) => ws.filter((w) => !/^\d+$/.test(w));
    const [short, long] = words(wa).length <= words(wb).length ? [words(wa), words(wb)] : [words(wb), words(wa)];
    return short.every((w) => long.some((x) => x.startsWith(w) || w.startsWith(x)));
  }

  function timeToMinutes(hhmm) {
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
  }

  // '13:43' -> '1:43 PM'
  function formatTime(hhmm) {
    const [h, m] = hhmm.split(':').map(Number);
    return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  }

  // Custom day schedules from the calendar (MukReady…): added next to the built-in ones so every
  // page can look them up by key. A period's hour is 1-6, 'advisory', or null (not a class: the
  // page shows its name). Lunches the admin didn't set follow Hour 4, the same distance in as usual.
  const BUILT_IN = Object.keys(SCHEDULES);
  function useCustom(customTypes) {
    for (const k of Object.keys(SCHEDULES)) if (!BUILT_IN.includes(k)) { delete SCHEDULES[k]; delete LUNCHES[k]; }
    for (const [key, t] of Object.entries(customTypes || {})) {
      if (BUILT_IN.includes(key) || !t || !Array.isArray(t.periods) || !t.periods.length) continue;
      SCHEDULES[key] = { key, label: t.label, custom: true, periods: t.periods };
      const h4 = t.periods.find((p) => p.lunch === true) || t.periods.find((p) => p.hour === LUNCH_HOUR);
      const shift = h4 ? timeToMinutes(h4.start) - timeToMinutes(SCHEDULES.daily.periods[LUNCH_HOUR - 1].start) : 0;
      const lunches = {};
      for (const l of LUNCH_NAMES) {
        const set = t.lunches && t.lunches[l];
        lunches[l] = set || { start: minutesToTime(timeToMinutes(LUNCHES.daily[l].start) + shift), end: minutesToTime(timeToMinutes(LUNCHES.daily[l].end) + shift) };
      }
      LUNCHES[key] = lunches;
    }
  }
  // Is lunch during this period of that schedule? Hour 4 as a rule; a custom schedule can put it in
  // another period (`lunch: true` on it), and then Hour 4 has none.
  function isLunchPeriod(scheduleKey, p) {
    if (!p) return false;
    const s = Object.prototype.hasOwnProperty.call(SCHEDULES, scheduleKey) ? SCHEDULES[scheduleKey] : SCHEDULES.daily;
    const marked = s.periods.find((x) => x.lunch === true);
    return marked ? p === marked || (p.start === marked.start && p.end === marked.end) : p.hour === LUNCH_HOUR;
  }
  const BUILT_IN_NAMES = { daily: 'Regular', advisory: 'Advisory', early_release: 'Early release' };
  // 'advisory' -> 'Advisory', 'x-mukready' -> 'MukReady'
  const scheduleName = (key) => BUILT_IN_NAMES[key] || (Object.prototype.hasOwnProperty.call(SCHEDULES, key) ? SCHEDULES[key].label : 'Regular');
  function minutesToTime(n) {
    const m = Math.max(0, Math.min(23 * 60 + 59, Math.round(n)));
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  }

  // Where are we in the day? `minutes` = minutes since midnight (fractional ok).
  //   { status: 'before-school', next, minutesUntil }
  //   { status: 'in-class', period, minutesLeft, next? }
  //   { status: 'passing', next, minutesUntil }
  //   { status: 'after-school' }
  function getCurrentPeriod(scheduleKey, minutes) {
    const schedule = (Object.prototype.hasOwnProperty.call(SCHEDULES, scheduleKey) && SCHEDULES[scheduleKey]) || SCHEDULES.daily;
    const periods = schedule.periods;
    for (let i = 0; i < periods.length; i++) {
      const p = periods[i];
      const start = timeToMinutes(p.start);
      const end = timeToMinutes(p.end);
      if (minutes >= start && minutes < end) {
        return { status: 'in-class', period: p, minutesLeft: end - minutes, next: periods[i + 1] || null };
      }
    }
    const first = timeToMinutes(periods[0].start);
    if (minutes < first) return { status: 'before-school', next: periods[0], minutesUntil: first - minutes };
    const next = periods.find(p => timeToMinutes(p.start) > minutes);
    if (next) return { status: 'passing', next, minutesUntil: timeToMinutes(next.start) - minutes };
    return { status: 'after-school' };
  }

  // The class someone has in `hour` on day `letter` (hour may be 'advisory').
  function classAt(classes, letter, hour) {
    const key = hour === ADVISORY ? ADVISORY : blockFor(letter, hour);
    return key && classes && Object.prototype.hasOwnProperty.call(classes, key) ? classes[key] : null;
  }
  // Which color block (or 'advisory') a period is for on day `letter`, or null when it isn't a class.
  // Most periods are an hour, and the day letter says which color has that hour. A custom schedule's
  // period can instead name its color outright (`block`): exam days go by color ("Yellow exam"),
  // whatever the day letter says.
  function periodBlock(p, letter) {
    if (!p) return null;
    if (p.block && BLOCK_KEYS.includes(p.block)) return p.block;
    return p.hour === ADVISORY ? ADVISORY : blockFor(letter, p.hour);
  }
  const isClassPeriod = (p) => !!p && (p.hour != null || (!!p.block && BLOCK_KEYS.includes(p.block)));
  // The class someone has in a period of the day's schedule.
  function classFor(classes, letter, p) {
    const key = periodBlock(p, letter);
    return key && classes && Object.prototype.hasOwnProperty.call(classes, key) ? classes[key] : null;
  }

  // The period a color block meets in on a day ({ hour, label, start, end }), or null when it doesn't
  // meet: no school, the day letter skips that color, or the day's schedule has no such hour.
  // `info` is MHSCalendar.dayInfo(); `customTypes` the calendar's custom schedules.
  function blockPeriod(info, block, customTypes) {
    const own = (o, k) => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null);
    if (!info || !info.schoolDay) return null;
    const schedule = own(customTypes, info.scheduleType) || own(SCHEDULES, info.scheduleType) || SCHEDULES.daily;
    // Advisory isn't a color: it meets on days whose schedule has an advisory period (any day letter).
    // A color meets in the period that names it (exam days), or in its hour for the day letter.
    return schedule.periods.find((p) => periodBlock(p, info.dayLetter) === block) || null;
  }
  // Can we tell whether `block` meets that school day? Not before the day letters are set (advisory
  // needs none), nor on a custom schedule whose periods aren't linked to any hour (an admin who only
  // typed the times).
  function classHoursKnown(info, customTypes, block) {
    const own = (o, k) => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null);
    if (!info || !info.schoolDay) return false;
    const schedule = own(customTypes, info.scheduleType) || own(SCHEDULES, info.scheduleType) || SCHEDULES.daily;
    if (schedule.periods.some((p) => p.block)) return true; // periods that name their color need no day letter
    if (block !== ADVISORY && !own(ROTATION, info.dayLetter)) return false;
    return schedule.periods.some((p) => Number.isInteger(p.hour) || p.hour === ADVISORY);
  }

  const api = {
    blockPeriod, classHoursKnown, periodBlock, isClassPeriod, classFor, isLunchPeriod,
    SCHEDULES, ADVISORY, classAt, timeToMinutes, minutesToTime, formatTime, getCurrentPeriod, useCustom, scheduleName,
    BLOCKS, BLOCK_KEYS, ROTATION, blockInfo, blockFor, meetings,
    LUNCH_HOUR, LUNCH_BLOCKS, LUNCH_NAMES, LUNCHES, lunchFor, lunchTimes, atLunch, sameClass, classNamesAlike, teacherKey, outOfSchool
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MHSBell = api;
})(typeof window !== 'undefined' ? window : globalThis);
