'use strict';
// Reads an iCalendar file (RFC 5545: what a public Google Calendar serves as basic.ics) into plain
// events for the school's time zone. Only what a school calendar needs: all-day and timed events,
// events over several days, repeats (RRULE with FREQ, INTERVAL, COUNT, UNTIL, BYDAY, BYMONTHDAY,
// BYMONTH, BYSETPOS), left-out dates (EXDATE) and changed single dates (RECURRENCE-ID). Cancelled
// events are dropped. Nothing here trusts the file: every loop has a limit, text is cut to a length,
// and what comes out is plain strings.
//
// readEvents(text, { tz, from, to, max }) -> [{ uid, title, date, time, endDate, endTime, location, description }]
//   date/endDate 'YYYY-MM-DD', time/endTime 'HH:MM' in `tz` (null: all day); only events that touch from..to.
const DAY = 86400e3;
const MAX_LINES = 400000, MAX_INSTANCES = 800, MAX_STEPS = 6000, MAX_TOKENS = 40;
const MAX_FILE_STEPS = 400000, MAX_FILE_MS = 3000; // all the repeat rules of one file together
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

const ms = (date) => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const addDays = (date, n) => iso(ms(date) + n * DAY);
const okDate = (date) => /^\d{4}-\d{2}-\d{2}$/.test(date) && iso(ms(date)) === date;

// ---- time zones (the wall clock in a zone, and back)
const formats = new Map();
function wall(tz, t) {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    formats.set(tz, f);
  }
  const p = {};
  for (const x of f.formatToParts(new Date(t))) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour === '24' ? '00' : p.hour}:${p.minute}` };
}
const wallMs = (w) => ms(w.date) + (w.time ? Number(w.time.slice(0, 2)) * 3600e3 + Number(w.time.slice(3, 5)) * 60e3 : 0);
function toUtc(w, tz) {
  const want = wallMs(w);
  if (tz === 'UTC') return want;
  let guess = want;
  for (let i = 0; i < 3; i++) guess += want - wallMs(wall(tz, guess)); // by the zone's offset then (handles DST)
  return guess;
}
const okZone = (tz) => { try { wall(tz, 0); return true; } catch { return false; } };

// ---- lines
function lines(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    if (out.length >= MAX_LINES) break;
    if (/^[ \t]/.test(raw) && out.length) out[out.length - 1] += raw.slice(1); // a folded line goes on
    else if (raw) out.push(raw);
  }
  return out;
}
// 'DTSTART;TZID=America/Chicago:20260901T180000' -> { name, params, value }
function property(line) {
  let quoted = false, colon = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === ':' && !quoted) { colon = i; break; }
  }
  if (colon < 1) return null;
  const [name, ...rest] = line.slice(0, colon).split(';');
  const params = {};
  for (const p of rest) { const i = p.indexOf('='); if (i > 0) params[p.slice(0, i).toUpperCase()] = p.slice(i + 1).replace(/^"|"$/g, ''); }
  return { name: name.toUpperCase(), params, value: line.slice(colon + 1) };
}
const text = (v, max) => v.replace(/\\([nN,;\\])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c))
  .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n').replace(/<[^>]{0,300}>/g, '') // Google puts HTML in descriptions: only its words are kept
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);

// '20260901' | '20260901T180000' | '20260901T230000Z' (+ TZID) -> { date, time, tz } (tz null: all day or the school's clock)
function when(p, schoolTz) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(p.value.trim());
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  if (!okDate(date)) return null;
  if (m[4] === undefined) return { date, time: null, tz: null };
  if (Number(m[4]) > 23 || Number(m[5]) > 59) return null;
  const tz = m[7] ? 'UTC' : p.params.TZID && okZone(p.params.TZID) ? p.params.TZID : schoolTz;
  return { date, time: `${m[4]}:${m[5]}`, tz };
}
// 'P1D', 'PT1H30M', 'P1W' -> minutes
function duration(v) {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m) return null;
  return (Number(m[1] || 0) * 7 + Number(m[2] || 0)) * 1440 + Number(m[3] || 0) * 60 + Number(m[4] || 0);
}

// ---- repeats: the dates (in the event's own zone) from `start` up to `limit`, in order
function monthDates(year, month, r, startDay) { // month 0-11
  const dim = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const at = (d) => `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  let days = [];
  if (r.BYDAY) {
    for (const tok of [...new Set(r.BYDAY.split(','))].slice(0, MAX_TOKENS)) {
      const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(tok.trim().toUpperCase());
      if (!m) continue;
      const wd = WEEKDAYS.indexOf(m[2]);
      const all = [];
      for (let d = 1; d <= dim; d++) if (new Date(Date.UTC(year, month, d)).getUTCDay() === wd) all.push(d);
      if (!m[1]) days.push(...all);
      else { const n = Number(m[1]); const d = n > 0 ? all[n - 1] : all[all.length + n]; if (d) days.push(d); }
    }
  } else if (r.BYMONTHDAY) {
    for (const tok of [...new Set(r.BYMONTHDAY.split(','))].slice(0, MAX_TOKENS)) { const n = Number(tok); if (Number.isInteger(n) && n !== 0) { const d = n > 0 ? n : dim + 1 + n; if (d >= 1 && d <= dim) days.push(d); } }
  } else if (startDay <= dim) days.push(startDay);
  days = [...new Set(days)].sort((a, b) => a - b);
  if (r.BYSETPOS) { const n = Number(r.BYSETPOS); const d = n > 0 ? days[n - 1] : days[days.length + n]; days = d ? [d] : []; }
  return days.map(at);
}
// `budget`: { steps, until } shared by every rule in one file, so no file can keep the server busy
function repeats(start, rule, limit, untilOf, early, budget) {
  const r = {};
  for (const kv of rule.split(';')) { const i = kv.indexOf('='); if (i > 0) r[kv.slice(0, i).toUpperCase()] = kv.slice(i + 1); }
  const interval = Math.min(Math.max(parseInt(r.INTERVAL, 10) || 1, 1), 1000);
  const count = r.COUNT ? Math.max(parseInt(r.COUNT, 10) || 0, 0) : Infinity;
  const until = r.UNTIL ? untilOf(r.UNTIL) : null;
  const out = [];
  let n = 0, steps = 0;
  // false: the rule is over (dates come in order)
  const take = (d) => {
    if (d < start) return true;
    if ((until && d > until) || n >= count || d > limit || out.length >= MAX_INSTANCES) return false;
    n++; // (every date counts toward COUNT; only the ones near the days that are wanted are kept)
    if (d >= early) out.push(d);
    return true;
  };
  const more = () => steps++ < MAX_STEPS && budget.steps-- > 0 && (steps % 64 || Date.now() < budget.until);
  const sy = Number(start.slice(0, 4)), sm = Number(start.slice(5, 7)) - 1, sd = Number(start.slice(8, 10));
  const byDay = r.BYDAY ? r.BYDAY.split(',').map((t) => WEEKDAYS.indexOf(t.trim().toUpperCase().replace(/^[+-]?\d+/, ''))).filter((x) => x >= 0) : null;
  // a rule with no COUNT that began long ago: start counting just before the days that are wanted
  const skipTo = (first, stepDays) => (count === Infinity && first < early ? addDays(first, Math.floor((ms(early) - ms(first)) / DAY / stepDays) * stepDays) : first);
  if (r.FREQ === 'DAILY') {
    for (let d = skipTo(start, interval); more(); d = addDays(d, interval)) {
      if (byDay && !byDay.includes(new Date(ms(d)).getUTCDay())) { if (d > limit) break; continue; }
      if (!take(d)) break;
    }
  } else if (r.FREQ === 'WEEKLY') {
    const first = r.WKST === 'SU' ? 0 : 1; // the week starts on Monday unless it says Sunday
    const days = (byDay && byDay.length ? byDay : [new Date(ms(start)).getUTCDay()]).map((wd) => (wd - first + 7) % 7).sort((a, b) => a - b);
    let week = skipTo(addDays(start, -((new Date(ms(start)).getUTCDay() - first + 7) % 7)), 7 * interval);
    loop: for (; more(); week = addDays(week, 7 * interval)) {
      for (const off of days) if (!take(addDays(week, off))) break loop;
    }
  } else if (r.FREQ === 'MONTHLY') {
    // (no COUNT: begin at the month the wanted days start in, on the rule's own rhythm)
    const ahead = count === Infinity && start < early ? (Number(early.slice(0, 4)) - sy) * 12 + (Number(early.slice(5, 7)) - 1 - sm) - 1 : 0;
    loop: for (let i = Math.max(0, Math.floor(ahead / interval) * interval); more(); i += interval) {
      const y = sy + Math.floor((sm + i) / 12), m = (sm + i) % 12;
      for (const d of monthDates(y, m, r, sd)) if (!take(d)) break loop;
      if (y > Number(limit.slice(0, 4)) + 1) break;
    }
  } else if (r.FREQ === 'YEARLY') {
    const months = r.BYMONTH ? r.BYMONTH.split(',').map((x) => Number(x) - 1).filter((x) => Number.isInteger(x) && x >= 0 && x < 12).sort((a, b) => a - b) : [sm];
    const yearsAhead = count === Infinity && start < early ? Number(early.slice(0, 4)) - sy - 1 : 0;
    loop: for (let y = sy + Math.max(0, Math.floor(yearsAhead / interval) * interval); more(); y += interval) {
      for (const m of months) for (const d of monthDates(y, m, r, sd)) if (!take(d)) break loop;
      if (y > Number(limit.slice(0, 4)) + 1) break;
    }
  } else return [start]; // (hourly and the like: just the first)
  return out;
}

function readEvents(source, { tz, from, to, max = 2000 }) {
  const raws = [];
  let cur = null, depth = 0;
  for (const line of lines(source)) {
    const p = property(line);
    if (!p) continue;
    if (p.name === 'BEGIN') { if (p.value.toUpperCase() === 'VEVENT' && !cur) { cur = { exdates: [] }; depth = 0; } else if (cur) depth++; continue; }
    if (p.name === 'END') {
      if (cur && depth > 0) depth--;
      else if (cur && p.value.toUpperCase() === 'VEVENT') { if (cur.start && raws.length < 20000) raws.push(cur); cur = null; }
      continue;
    }
    if (!cur || depth) continue; // (an alarm inside an event is not the event)
    if (p.name === 'UID') cur.uid = p.value.slice(0, 300);
    else if (p.name === 'SUMMARY') cur.title = text(p.value, 140);
    else if (p.name === 'LOCATION') cur.location = text(p.value, 140);
    else if (p.name === 'DESCRIPTION') cur.description = text(p.value, 600);
    else if (p.name === 'STATUS') cur.status = p.value.toUpperCase();
    else if (p.name === 'DTSTART') cur.start = when(p, tz);
    else if (p.name === 'DTEND') cur.end = when(p, tz);
    else if (p.name === 'DURATION') cur.minutes = duration(p.value);
    else if (p.name === 'RRULE') cur.rule = p.value.slice(0, 500);
    else if (p.name === 'RECURRENCE-ID') cur.changed = when(p, tz);
    else if (p.name === 'EXDATE') for (const v of p.value.split(',').slice(0, 500)) { const w = when({ ...p, value: v }, tz); if (w) cur.exdates.push(w); }
  }
  // a date as the event's own zone has it (an EXDATE or UNTIL can come in UTC)
  const dateIn = (w, zone) => (!w.time || !w.tz || !zone || w.tz === zone ? w.date : wall(zone, toUtc(w, w.tz)).date);
  const changed = new Map(); // uid -> the dates that have their own event
  for (const e of raws) if (e.changed && e.uid) { if (!changed.has(e.uid)) changed.set(e.uid, []); changed.get(e.uid).push(e.changed); }
  const out = [];
  const limit = addDays(to, 2), early = addDays(from, -2);
  const budget = { steps: MAX_FILE_STEPS, until: Date.now() + MAX_FILE_MS };
  for (const e of raws) {
    if (out.length >= max) break;
    if (e.status === 'CANCELLED' || !e.title) continue;
    const s = e.start, allDay = !s.time;
    // how long it lasts: whole days, or minutes
    let days = 1, minutes = 60;
    if (allDay) days = e.end && !e.end.time ? Math.round((ms(e.end.date) - ms(s.date)) / DAY) : e.minutes ? Math.ceil(e.minutes / 1440) : 1;
    else minutes = e.end && e.end.time ? Math.round((toUtc(e.end, e.end.tz) - toUtc(s, s.tz)) / 60e3) : e.minutes != null ? e.minutes : 60;
    days = Math.min(Math.max(days, 1), 370); minutes = Math.min(Math.max(minutes, 0), 370 * 1440);
    let dates = [s.date];
    if (e.rule && !e.changed) {
      const skip = new Set([...e.exdates, ...(changed.get(e.uid) || [])].map((w) => dateIn(w, s.tz)));
      const untilOf = (v) => { const w = when({ params: {}, value: v }, s.tz || tz); return w ? dateIn(w, s.tz) : null; };
      dates = repeats(s.date, e.rule, limit, untilOf, addDays(early, -days - Math.ceil(minutes / 1440)), budget).filter((d) => !skip.has(d));
      // UNTIL with a time of day ends a timed event at that moment, not at the end of that day
      const um = !allDay && /(?:^|;)UNTIL=(\d{8}T\d{4,6}Z?)/i.exec(e.rule);
      const uw = um ? when({ params: {}, value: um[1] }, s.tz || tz) : null;
      if (uw && uw.time) { const end = toUtc(uw, uw.tz); dates = dates.filter((d) => toUtc({ date: d, time: s.time }, s.tz) <= end); }
    }
    for (const d of dates) {
      if (out.length >= max) break;
      let item;
      if (allDay) {
        const endDate = addDays(d, days - 1);
        if (endDate < from || d > to) continue;
        item = { date: d, time: null, endDate: endDate > d ? endDate : null, endTime: null };
      } else {
        if (d < early || d > limit) continue;
        const t0 = toUtc({ date: d, time: s.time }, s.tz);
        const a = wall(tz, t0), b = wall(tz, t0 + minutes * 60e3);
        if (b.date < from || a.date > to) continue;
        item = { date: a.date, time: a.time, endDate: b.date > a.date ? b.date : null, endTime: minutes > 0 ? b.time : null };
      }
      // (a meeting moved onto another day keeps the id of the day it was moved from, so two can share a day)
      out.push({ uid: `${e.uid || e.title}|${e.changed ? dateIn(e.changed, s.tz) : d}`, title: e.title, ...item, location: e.location || '', description: e.description || '' });
    }
  }
  return out.sort((a, b) => `${a.date} ${a.time || ''}`.localeCompare(`${b.date} ${b.time || ''}`) || a.title.localeCompare(b.title));
}

module.exports = { readEvents };
