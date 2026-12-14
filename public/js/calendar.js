// School calendar logic. Loaded by the browser (<script>) and by the server
// (require) so both always agree on the day letter and schedule type.
//
// A calendar is plain data:
//   letterFixes   [{ date: 'YYYY-MM-DD', letter: 'A'..'D' }]   sorted by date: the first school day
//                 on/after `date` is this letter, and the letters count on from there until the next
//                 fix. Days before the first fix are counted backwards from it. So adding a fix never
//                 changes the letter of a day before it (setLetterFix sees to that for the first one).
//   anchorDate, anchorLetter   the first fix again (or null, 'A'): what older files, backups and
//                 pages had instead of the list; read as a one-fix list when there is no list.
//   noSchool      { 'YYYY-MM-DD': 'label' }   holidays/breaks (weekends are implicit)
//   types         { 'YYYY-MM-DD': 'advisory' | 'early_release' | 'daily' }   one-off overrides
//   weekdayTypes  { '1'..'5': 'advisory' | 'early_release' }   repeating pattern (1 = Monday)
//   customTypes   { 'x-…': { label, periods: [{ label, start, end, hour, block, info }], lunches } }
//                 schedules admins make (MukReady…); `types` and `weekdayTypes` can use their keys.
//                 hour: 1-6 (the color block for the day letter), 'advisory', or null (not a class).
//                 block: a color ('yellow'…) when the period is for that color whatever the day
//                 letter (exam days: "Yellow exam"); then hour is null.
// The letter advances by one on every school day (weekday that is not in noSchool).
(function (root) {
  'use strict';

  const DAY_MS = 86400000;
  const LETTERS = ['A', 'B', 'C', 'D'];
  const TYPES = ['daily', 'advisory', 'early_release'];
  const MAX_SPAN_DAYS = 1500;
  const CUSTOM_KEY = /^x-[a-z0-9-]{1,24}$/;
  const MAX_CUSTOM = 12, MAX_PERIODS = 16, MAX_FIXES = 120;
  const HOURS = [1, 2, 3, 4, 5, 6, 'advisory'];
  const COLORS = ['yellow', 'red', 'pink', 'green', 'orange', 'purple', 'silver', 'blue']; // the color blocks (bellSchedule.js BLOCKS)
  const LUNCH_NAMES = ['A', 'B', 'C']; // don't loop forever for absurd dates
  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const pad = (n, w = 2) => String(n).padStart(w, '0');

  // 'YYYY-MM-DD' -> UTC midnight in ms, or null if it isn't a real date.
  function parseDate(s) {
    if (typeof s !== 'string') return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) return null;
    const y = +m[1], mo = +m[2], d = +m[3];
    const ms = Date.UTC(y, mo - 1, d);
    const dt = new Date(ms);
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
    return ms;
  }
  function formatDate(ms) {
    const d = new Date(ms);
    return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  function addDays(dateStr, n) {
    const ms = parseDate(dateStr);
    if (ms === null) throw new Error('Invalid date');
    return formatDate(ms + n * DAY_MS);
  }

  function emptyCalendar() {
    return { anchorDate: null, anchorLetter: 'A', letterFixes: [], noSchool: {}, types: {}, weekdayTypes: {}, customTypes: {} };
  }

  function isSchoolMs(cal, ms) {
    const dow = new Date(ms).getUTCDay();
    if (dow === 0 || dow === 6) return false;
    return !hasOwn(cal.noSchool, formatDate(ms));
  }

  // Day letters are counted from the anchor one school day at a time, so each answer is remembered
  // per calendar (and per date). A calendar that is changed in place (anchor, letter or days off)
  // starts a fresh cache; the server and pages swap in a new calendar object when it changes anyway.
  const letterCache = new WeakMap(); // calendar -> { sig, noSchool, byMs: Map }
  const MAX_CACHED_DATES = 4000;
  function cachedLetters(cal) {
    const sig = `${fixesOf(cal).map((f) => f.date + f.letter).join(',')}|${cal.noSchool ? Object.keys(cal.noSchool).length : 0}`;
    let c = letterCache.get(cal);
    if (!c || c.sig !== sig || c.noSchool !== cal.noSchool) {
      c = { sig, noSchool: cal.noSchool, byMs: new Map() };
      letterCache.set(cal, c);
    }
    if (c.byMs.size > MAX_CACHED_DATES) c.byMs.clear();
    return c.byMs;
  }
  // Day letter for a school day (given as UTC ms), or null if unknown.
  function letterFor(cal, ms) {
    const cache = cal && typeof cal === 'object' ? cachedLetters(cal) : null;
    if (cache && cache.has(ms)) return cache.get(ms);
    const letter = countLetter(cal, ms);
    if (cache) cache.set(ms, letter);
    return letter;
  }
  // The calendar's letter fixes, oldest first (a calendar from before the list: its one anchor).
  function fixesOf(cal) {
    if (cal && Array.isArray(cal.letterFixes) && cal.letterFixes.length) return cal.letterFixes;
    return cal && parseDate(cal.anchorDate) !== null && LETTERS.includes(cal.anchorLetter) ? [{ date: cal.anchorDate, letter: cal.anchorLetter }] : [];
  }
  function countLetter(cal, ms) {
    const fixes = fixesOf(cal);
    if (!fixes.length) return null;
    // the last fix on or before this day; before the first one, count back from the first
    let fix = fixes[0];
    for (const f of fixes) { const at = parseDate(f.date); if (at !== null && at <= ms) fix = f; else break; }
    const anchor = parseDate(fix.date);
    const base = LETTERS.indexOf(fix.letter);
    if (anchor === null || base < 0) return null;
    if (Math.abs(ms - anchor) / DAY_MS > MAX_SPAN_DAYS) return null;
    let n = 0;
    if (ms >= anchor) {
      for (let t = anchor; t < ms; t += DAY_MS) if (isSchoolMs(cal, t)) n++;
    } else {
      for (let t = ms; t < anchor; t += DAY_MS) if (isSchoolMs(cal, t)) n--;
    }
    return LETTERS[(((base + n) % 4) + 4) % 4];
  }

  // Everything the UI needs to know about one date.
  function dayInfo(cal, dateStr) {
    const ms = parseDate(dateStr);
    if (ms === null) throw new Error('Invalid date');
    const dow = new Date(ms).getUTCDay();
    const info = { date: dateStr, weekday: dow, schoolDay: true, reason: null, label: '', dayLetter: null, scheduleType: 'daily' };
    if (dow === 0 || dow === 6) {
      info.schoolDay = false; info.reason = 'weekend';
      return info;
    }
    if (hasOwn(cal.noSchool, dateStr)) {
      info.schoolDay = false; info.reason = 'no-school'; info.label = cal.noSchool[dateStr] || '';
      return info;
    }
    if (hasOwn(cal.types, dateStr)) info.scheduleType = cal.types[dateStr];
    else if (hasOwn(cal.weekdayTypes, String(dow))) info.scheduleType = cal.weekdayTypes[String(dow)];
    info.dayLetter = letterFor(cal, ms);
    return info;
  }

  // The fixes after making `dateStr` (a school day) Day `letter` from that day on. No day before it
  // changes: when this becomes the first fix, the school day before it is pinned to the letter it has now.
  function setLetterFix(cal, dateStr, letter) {
    const fixes = fixesOf(cal).filter((f) => f.date !== dateStr).map((f) => ({ date: f.date, letter: f.letter }));
    if (parseDate(dateStr) === null || !LETTERS.includes(letter)) return fixes;
    if (fixes.length && dateStr < fixes[0].date) {
      const before = nextSchoolDay(cal, dateStr, -1);
      const was = before ? letterFor(cal, parseDate(before)) : null;
      if (was) fixes.push({ date: before, letter: was });
    }
    fixes.push({ date: dateStr, letter });
    return fixes.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }
  // The fixes without the one on `dateStr`: its days go back to counting from the fix before it.
  const removeLetterFix = (cal, dateStr) => fixesOf(cal).filter((f) => f.date !== dateStr).map((f) => ({ date: f.date, letter: f.letter }));

  // Nearest school day strictly after/before dateStr (within ~a year), or null.
  function nextSchoolDay(cal, dateStr, step = 1) {
    let ms = parseDate(dateStr);
    if (ms === null) return null;
    for (let i = 0; i < 400; i++) {
      ms += step * DAY_MS;
      if (isSchoolMs(cal, ms)) return formatDate(ms);
    }
    return null;
  }

  // Current date + minutes-since-midnight (fractional) in a time zone.
  const formatters = new Map();
  function schoolNow(tz, now) {
    const when = now instanceof Date ? now : new Date(Date.now()); // via Date.now so tests can pin the clock
    let f = formatters.get(tz);
    if (!f) {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
      });
      formatters.set(tz, f);
    }
    const p = {};
    for (const part of f.formatToParts(when)) p[part.type] = part.value;
    return { date: `${p.year}-${p.month}-${p.day}`, minutes: +p.hour * 60 + +p.minute + +p.second / 60 };
  }

  const cleanLabel = (v) =>
    String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

  const okTime = (t) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
  // A custom day schedule, or null if it can't be used. Periods are sorted, and ones that overlap the
  // one before are dropped.
  function cleanCustomType(src) {
    if (!src || typeof src !== 'object') return null;
    const label = cleanLabel(src.label).slice(0, 40);
    const periods = [];
    const list = Array.isArray(src.periods) ? src.periods.slice(0, MAX_PERIODS) : [];
    for (const p of list.filter((x) => x && okTime(x.start) && okTime(x.end) && x.start < x.end).sort((a, b) => (a.start < b.start ? -1 : 1))) {
      const name = cleanLabel(p.label).slice(0, 30);
      if (!name || (periods.length && p.start < periods[periods.length - 1].end)) continue;
      const out = { label: name, start: p.start, end: p.end, hour: HOURS.includes(p.hour) ? p.hour : null };
      // a period for one color whatever the day letter (an exam day's "Yellow exam"): the color wins over an hour
      if (COLORS.includes(p.block)) { out.block = p.block; out.hour = null; }
      // lunch happens in this period instead of Hour 4 (one period at most; a class period)
      if (p.lunch === true && (out.block || out.hour != null) && !periods.some((x) => x.lunch)) out.lunch = true;
      const info = cleanLabel(p.info);
      if (info) out.info = info; // shown where the class would be ("Your track's room is in Infinite Campus")
      periods.push(out);
    }
    if (!label || !periods.length) return null;
    const lunches = {};
    const ls = src.lunches && typeof src.lunches === 'object' ? src.lunches : {};
    for (const l of LUNCH_NAMES) {
      const t = ls[l];
      if (t && okTime(t.start) && okTime(t.end) && t.start < t.end) lunches[l] = { start: t.start, end: t.end };
    }
    return { label, periods, lunches };
  }

  // What's wrong with a custom schedule as typed (admin input), in words an admin can act on; [] when
  // it's fine. cleanCustomType() drops what it can't use, which is right for old files and backups
  // but would lose an admin's work without a word, so the server refuses these instead.
  const fmt12 = (t) => { const [h, m] = t.split(':').map(Number); return `${h % 12 === 0 ? 12 : h % 12}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`; };
  function customTypeProblems(src) {
    const out = [];
    if (!src || typeof src !== 'object') return ['The schedule is missing.'];
    if (!cleanLabel(src.label)) out.push('Give the schedule a name.');
    const list = Array.isArray(src.periods) ? src.periods : [];
    if (!list.length) out.push('Add at least one period.');
    if (list.length > MAX_PERIODS) out.push(`A schedule can have up to ${MAX_PERIODS} periods (this one has ${list.length}).`);
    const named = (p, i) => (p && cleanLabel(p.label)) || `Period ${i + 1}`;
    const good = [];
    list.forEach((p, i) => {
      if (!p || typeof p !== 'object') { out.push(`Period ${i + 1} is missing.`); return; }
      if (!cleanLabel(p.label)) out.push(`Period ${i + 1} needs a name.`);
      if (!okTime(p.start) || !okTime(p.end)) out.push(`${named(p, i)} needs a start and an end time.`);
      else if (p.start >= p.end) out.push(`${named(p, i)}: the end time has to be after the start time.`);
      else good.push({ p, i });
    });
    good.sort((a, b) => (a.p.start < b.p.start ? -1 : a.p.start > b.p.start ? 1 : 0));
    for (let k = 1; k < good.length; k++) {
      const a = good[k - 1], b = good[k];
      if (b.p.start < a.p.end) out.push(`${named(b.p, b.i)} (${fmt12(b.p.start)}) starts before ${named(a.p, a.i)} ends (${fmt12(a.p.end)}).`);
    }
    if (list.filter((p) => p && p.lunch === true).length > 1) out.push('Lunch can be in one period only.');
    if (list.some((p) => p && p.lunch === true && !COLORS.includes(p.block) && !HOURS.includes(p.hour))) out.push('Lunch has to be in a class period (one with an hour or a color).');
    const host = list.find((p) => p && p.lunch === true) || list.find((p) => p && p.hour === 4 && !p.block);
    const ls = src.lunches && typeof src.lunches === 'object' ? src.lunches : {};
    for (const l of LUNCH_NAMES) {
      const t = ls[l];
      if (!t || (!t.start && !t.end)) continue;
      if (!okTime(t.start) || !okTime(t.end) || t.start >= t.end) out.push(`Check the ${l} Lunch times.`);
      else if (host && okTime(host.start) && okTime(host.end) && (t.start < host.start || t.end > host.end)) out.push(`${l} Lunch (${fmt12(t.start)} – ${fmt12(t.end)}) has to be inside ${named(host, 0)} (${fmt12(host.start)} – ${fmt12(host.end)}).`);
    }
    return out;
  }
  // The same for every custom schedule in a calendar an admin is saving (plus the limit on how many).
  function calendarProblems(input) {
    const ct = input && typeof input === 'object' && input.customTypes && typeof input.customTypes === 'object' && !Array.isArray(input.customTypes) ? input.customTypes : {};
    const keys = Object.keys(ct);
    const out = [];
    if (keys.length > MAX_CUSTOM) out.push(`There can be up to ${MAX_CUSTOM} custom schedules (there are ${keys.length}). Delete one you no longer use first.`);
    for (const k of keys) {
      const name = ct[k] && typeof ct[k] === 'object' && cleanLabel(ct[k].label) ? cleanLabel(ct[k].label) : 'A custom schedule';
      if (!CUSTOM_KEY.test(k)) { out.push(`${name} can't be saved (its key isn't valid).`); continue; }
      for (const p of customTypeProblems(ct[k])) out.push(`${name}: ${p}`);
    }
    return out;
  }

  // Validate + normalise untrusted calendar data (admin input, backup files).
  // Drops anything invalid rather than failing; `today` (optional) prunes entries over a year old.
  function cleanCalendar(input, today) {
    const src = input && typeof input === 'object' ? input : {};
    const out = emptyCalendar();
    const minDate = today && parseDate(today) !== null ? addDays(today, -365) : '0000-00-00';
    const okDate = (d) => parseDate(d) !== null && d >= '2000-01-01' && d <= '2100-12-31';

    // the list of letter fixes; a file or page from before the list has one anchor instead
    const given = Array.isArray(src.letterFixes) ? src.letterFixes
      : okDate(src.anchorDate) ? [{ date: src.anchorDate, letter: LETTERS.includes(src.anchorLetter) ? src.anchorLetter : 'A' }] : [];
    const byDate = new Map();
    for (const f of given.slice(0, 1000)) if (f && typeof f === 'object' && okDate(f.date) && LETTERS.includes(f.letter)) byDate.set(f.date, f.letter);
    out.letterFixes = [...byDate].map(([date, letter]) => ({ date, letter })).sort((a, b) => (a.date < b.date ? -1 : 1)).slice(-MAX_FIXES);
    if (out.letterFixes.length) { out.anchorDate = out.letterFixes[0].date; out.anchorLetter = out.letterFixes[0].letter; }

    const ct = src.customTypes && typeof src.customTypes === 'object' ? src.customTypes : {};
    for (const k of Object.keys(ct)) {
      if (Object.keys(out.customTypes).length >= MAX_CUSTOM) break;
      const t = CUSTOM_KEY.test(k) ? cleanCustomType(ct[k]) : null;
      if (t) out.customTypes[k] = t;
    }
    const okType = (t) => TYPES.includes(t) || (typeof t === 'string' && hasOwn(out.customTypes, t));

    const ns = src.noSchool && typeof src.noSchool === 'object' ? src.noSchool : {};
    for (const d of Object.keys(ns).sort()) {
      if (Object.keys(out.noSchool).length >= 400) break;
      if (okDate(d) && d >= minDate) out.noSchool[d] = cleanLabel(ns[d]);
    }
    const ty = src.types && typeof src.types === 'object' ? src.types : {};
    for (const d of Object.keys(ty).sort()) {
      if (Object.keys(out.types).length >= 400) break;
      if (okDate(d) && d >= minDate && okType(ty[d])) out.types[d] = ty[d];
    }
    const wt = src.weekdayTypes && typeof src.weekdayTypes === 'object' ? src.weekdayTypes : {};
    for (const k of ['1', '2', '3', '4', '5']) {
      if (hasOwn(wt, k) && okType(wt[k]) && wt[k] !== 'daily') out.weekdayTypes[k] = wt[k];
    }
    // Letters count on from a fix by skipping days off, so dropping year-old days off after an older fix
    // would shift every letter since. Pin the first school day that is kept to the letter it has now,
    // and let go of the fixes before it.
    const dropped = Object.keys(ns).some((d) => okDate(d) && d < minDate);
    if (dropped && out.letterFixes.length && out.letterFixes[0].date < minDate) {
      const full = cleanCalendar(input);
      const first = dayInfo(full, minDate).schoolDay ? minDate : nextSchoolDay(full, minDate, 1);
      const letter = first ? dayInfo(full, first).dayLetter : null;
      if (first && LETTERS.includes(letter)) {
        out.letterFixes = [{ date: first, letter }, ...out.letterFixes.filter((x) => x.date > first)].slice(-MAX_FIXES);
        out.anchorDate = first; out.anchorLetter = letter;
      }
    }
    return out;
  }

  const api = {
    LETTERS, TYPES, CUSTOM_KEY, MAX_CUSTOM, MAX_PERIODS, MAX_FIXES, customTypeProblems, calendarProblems, parseDate, formatDate, addDays, emptyCalendar, dayInfo, nextSchoolDay, schoolNow, cleanCalendar, letterFixes: fixesOf, setLetterFix, removeLetterFix
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MHSCalendar = api;
})(typeof window !== 'undefined' ? window : globalThis);
