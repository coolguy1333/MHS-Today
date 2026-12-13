'use strict';
// Calendar sync: a private, unguessable link (https://…/cal/<token>.ics) that calendar apps
// (iPhone, Google, Outlook) subscribe to. It has every school day (7:00 to the last bell, with the
// day letter), your groups' events, events you made, signed up for or were invited to, your study
// sessions, tests, lesson plans and to-dos (at their class's time that day), and days off. Calendar
// apps can't sign in, so the token is the key: it can be replaced or turned off on the Account page.
//
// Times are written in UTC ("…Z"), which every calendar app shows in its own time zone; no VTIMEZONE
// is needed. Each entry keeps its UID while it exists, so an edit updates it in place (with a newer
// LAST-MODIFIED when we know when it changed) and a deletion drops it on the app's next refresh.
const crypto = require('node:crypto');

module.exports = function icalendar(app) {
  const { route, state, db, config, HttpError, limiter, today, cal, bell, features, isTeacher } = app;

  // One link with everything, and one per part, so each can be its own calendar in Google
  // Calendar (its own name, color and on/off switch): /cal/<token>.ics, /cal/<token>-school.ics …
  // An item has the same UID in every feed it is in, and each item is in exactly one part, so the
  // parts together are the all-in-one feed. Calendar apps don't merge two calendars, though: someone
  // who adds the all-in-one AND the parts sees everything twice, so the page offers one or the other.
  const PARTS = {
    school: { name: 'MHS Today · School days', kinds: ['school'] },
    classes: { name: 'MHS Today · Classes & assignments', kinds: ['classwork', 'study', 'plan', 'todo'] },
    events: { name: 'MHS Today · Events & clubs', kinds: ['event', 'group', 'cal'] } // 'cal': the school calendars (src/schoolcals.js)
  };
  // What each calendar holds, in words: shown next to its link and as the calendar's description.
  function contains(u, part) {
    const teacher = isTeacher(u);
    const text = {
      school: 'Each school day with its day letter, from 7:00 AM to the last bell, and days off.',
      classes: teacher
        ? 'Your lesson plans, each at its class\'s time that day.'
        : 'Tests, quizzes and assignments for your classes and your teachers\' lesson plans (at that class\'s time that day), your to-dos with a due date, and study sessions you\'re going to.',
      events: teacher
        ? 'Events of the groups you advise, events you made or were invited to, and the school calendars you have on (MHS, PAC, district…).'
        : 'Events you made, signed up for or were invited to, your groups\' events, and the school calendars you have on (MHS, PAC, district…). Other MHS Today events stay on the Calendar page until you sign up.'
    };
    return part ? text[part] : `School days, ${teacher ? 'lesson plans' : 'classes & assignments'}, and events & clubs, all in one calendar.`;
  }
  // a teacher's classes calendar has only their lesson plans, so it is called that
  const partName = (u, part) => (part === 'classes' && isTeacher(u) ? 'MHS Today · Lesson plans' : PARTS[part].name);
  const feedUrl = (u, part) => (u.calendarToken ? `${config.publicUrl}/cal/${u.calendarToken}${part ? `-${part}` : ''}.ics` : null);
  // When a calendar app last fetched each of someone's calendars, in memory only (gone on a restart):
  // the page shows that a calendar works, and warns when the all-in-one AND a part are both in use
  // (in the same app that shows everything twice).
  const fetched = new Map(); // user id -> { all: ms, school: ms, classes: ms, events: ms }
  const RECENT_MS = 3 * 86400e3;
  const lastFetched = (u, k) => { const t = (fetched.get(u.id) || {})[k]; return t && Date.now() - t < RECENT_MS ? t : null; };
  const feeds = (u) => {
    if (!u.calendarToken) return { url: null, parts: null };
    const parts = Object.fromEntries(Object.keys(PARTS).map((k) => [k, { url: feedUrl(u, k), name: partName(u, k), contains: contains(u, k), lastFetched: lastFetched(u, k) }]));
    const all = lastFetched(u, 'all');
    return { url: feedUrl(u), name: 'MHS Today', contains: contains(u, null), lastFetched: all, parts, bothInUse: !!all && Object.values(parts).some((p) => p.lastFetched) };
  };
  // an archived account (graduated) has no calendar until it's restored
  const userByToken = (t) => (/^[0-9a-f]{48}$/.test(t) ? Object.values(state.users).find((u) => u.calendarToken === t && !u.archived) || null : null);

  // Items for one class (tests, lesson plans, to-dos) come with its block instead of a time: they go
  // at that class's time that day, or stay all-day (saying why) when it doesn't meet then.
  function withBlockTime(it) {
    if (it.time || !it.block || !(bell.BLOCK_KEYS.includes(it.block) || it.block === bell.ADVISORY) || cal.parseDate(it.date) === null) return it;
    const info = cal.dayInfo(state.calendar, it.date);
    const p = bell.blockPeriod(info, it.block, state.calendar.customTypes);
    const color = it.block === bell.ADVISORY ? 'Advisory' : bell.blockInfo(it.block).label;
    const where = p ? (Number.isInteger(p.hour) ? `${color}, Hour ${p.hour} on Day ${info.dayLetter}` : `${color}${p.block && p.label !== color ? `, ${p.label}` : ''} (${bell.formatTime(p.start)})`)
      : !info.schoolDay ? (info.reason === 'weekend' ? '' : `No school that day${info.label ? ` (${info.label})` : ''}`)
        : bell.classHoursKnown(info, state.calendar.customTypes, it.block) ? (it.block === bell.ADVISORY ? 'No advisory that day' : info.dayLetter ? `${color} doesn't meet on Day ${info.dayLetter}` : `${color} doesn't meet that day`) : ''; // else unknown
    return { ...it, ...(p ? { time: p.start, endTime: p.end } : {}), where }; // `where` starts the feed's description
  }
  const itemsFor = (user, opts) => features.flatMap((f) => (f.calendarItems ? f.calendarItems(user, opts) : [])).map(withBlockTime);

  route('GET', '/api/me/calendar', { auth: 'user' }, ({ user }) => feeds(user));
  // Make a link, or replace the old one (the old link stops working).
  route('POST', '/api/me/calendar', { auth: 'user' }, ({ user }) => {
    user.calendarToken = crypto.randomBytes(24).toString('hex');
    fetched.delete(user.id); // new links: nothing has fetched them yet
    db.save();
    return feeds(user);
  });
  // Everything for the Calendar page: every event you can see (not only yours), tests and assignments
  // for your classes, and your study sessions; school days and days off come from /api/calendar.
  route('GET', '/api/me/calendar/items', { auth: 'user' }, ({ user }) => ({
    items: itemsFor(user, { all: true }).sort((a, b) => `${a.date} ${a.time || ''}`.localeCompare(`${b.date} ${b.time || ''}`))
  }));
  route('DELETE', '/api/me/calendar', { auth: 'user' }, ({ user }) => {
    delete user.calendarToken;
    fetched.delete(user.id);
    db.save();
    return { url: null, parts: null };
  });

  // ---------- iCalendar text (RFC 5545) ----------
  // TEXT values: backslash, semicolon and comma escaped, line breaks as \n, other control characters dropped
  const esc = (s) => String(s || '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
  // Lines longer than 75 bytes are folded (continued on the next line after a space), never inside a character.
  function fold(line) {
    const out = [];
    let cur = '';
    for (const ch of line) {
      if (Buffer.byteLength(cur + ch) > (out.length ? 74 : 75)) { out.push(cur); cur = ''; }
      cur += ch;
    }
    out.push(cur);
    return out.join('\r\n ');
  }
  const ymd = (d) => d.replace(/-/g, '');
  const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  // 'YYYY-MM-DD' + 'HH:MM' in the school's time zone -> UTC milliseconds.
  function zonedToUtc(date, time) {
    const [y, m, d] = date.split('-').map(Number);
    const [hh, mm] = time.split(':').map(Number);
    const wanted = Date.UTC(y, m - 1, d, hh, mm);
    let guess = wanted;
    for (let i = 0; i < 3; i++) { // adjust by the zone's offset at that moment (handles DST)
      const local = cal.schoolNow(config.tz, new Date(guess));
      const [ly, lm, ld] = local.date.split('-').map(Number);
      const seen = Date.UTC(ly, lm - 1, ld, Math.floor(local.minutes / 60), Math.floor(local.minutes % 60));
      guess += wanted - seen;
    }
    return guess;
  }

  // One event per school day, from 7:00 until that day's last bell (2:45 PM, or 12:45 PM on early
  // release days), titled with the day letter: "Day B", "Day C · Early release".
  const DAY_START = '07:00';
  const TYPE_NOTES = { advisory: 'Advisory day', early_release: 'Early release' };
  function schoolDays(t) {
    const out = [];
    const c = state.calendar;
    const last = cal.addDays(t, 180);
    let d = cal.addDays(t, -14);
    if (!cal.dayInfo(c, d).schoolDay) d = cal.nextSchoolDay(c, d);
    for (let i = 0; d && d <= last && i < 200; i++, d = cal.nextSchoolDay(c, d)) {
      const info = cal.dayInfo(c, d);
      const periods = (c.customTypes[info.scheduleType] || bell.SCHEDULES[info.scheduleType] || bell.SCHEDULES.daily).periods;
      const end = periods[periods.length - 1].end;
      const custom = c.customTypes[info.scheduleType];
      const title = [info.dayLetter ? `Day ${info.dayLetter}` : 'School day', custom ? custom.label : TYPE_NOTES[info.scheduleType]].filter(Boolean).join(' · ');
      out.push({
        uid: `day-${d}`, kind: 'school', date: d, time: DAY_START, minutes: bell.timeToMinutes(end) - bell.timeToMinutes(DAY_START), title,
        description: `School day until ${bell.formatTime(end)}${info.dayLetter ? ` (Day ${info.dayLetter})` : ''}`
      });
    }
    return out;
  }
  // Days off, all day: a break (weekdays off in a row with the same name, over a weekend too) is one
  // entry that keeps the UID of its first day. Days off on a weekend are left out, like on the page.
  function daysOff(t) {
    const c = state.calendar;
    const out = [];
    const weekend = (d) => [0, 6].includes(new Date(cal.parseDate(d)).getUTCDay());
    for (const d of Object.keys(c.noSchool).filter((x) => x >= cal.addDays(t, -30) && !weekend(x)).sort()) {
      const label = c.noSchool[d] || '';
      const prev = out[out.length - 1];
      if (prev && prev.label === label) {
        let x = cal.addDays(prev.endDate || prev.date, 1);
        while (x < d && weekend(x)) x = cal.addDays(x, 1);
        if (x === d) { prev.endDate = d; continue; }
      }
      out.push({ uid: `noschool-${d}`, kind: 'school', date: d, endDate: null, label, title: label ? `No school: ${label}` : 'No school' });
    }
    return out;
  }

  // `part`: null for everything, or a key of PARTS
  function build(user, part = null) {
    const now = Date.now();
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//MHS Today//Calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
      `X-WR-CALNAME:${esc(part ? partName(user, part) : 'MHS Today')}`,
      `X-WR-CALDESC:${esc(`${contains(user, part)} Private: anyone with this link can see it. Manage it in MHS Today on Profile → Notifications & calendar.`)}`,
      `X-WR-TIMEZONE:${config.tz}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
    const t = today();
    const items = [...itemsFor(user), ...schoolDays(t), ...daysOff(t)];
    for (const it of part ? items.filter((i) => PARTS[part].kinds.includes(i.kind)) : items) {
      lines.push('BEGIN:VEVENT', `UID:${it.uid}@mhs-hub` /* kept after the rename so subscribed calendars update instead of duplicating */, `DTSTAMP:${stamp(now)}`);
      if (Number.isFinite(it.modified) && it.modified > 0 && it.modified <= now) lines.push(`LAST-MODIFIED:${stamp(it.modified)}`);
      const last = it.endDate || it.date; // events can end on a later day
      if (it.time) {
        const start = zonedToUtc(it.date, it.time);
        let end = it.endTime ? zonedToUtc(last, it.endTime) : it.endDate ? zonedToUtc(last, '23:59') : start + (it.minutes || 60) * 60e3;
        if (end <= start) end = start + 60 * 60e3; // never end before it starts (a DST gap, an odd custom schedule)
        lines.push(`DTSTART:${stamp(start)}`, `DTEND:${stamp(end)}`);
      } else {
        lines.push(`DTSTART;VALUE=DATE:${ymd(it.date)}`, `DTEND;VALUE=DATE:${ymd(cal.addDays(last, 1))}`, 'TRANSP:TRANSPARENT');
      }
      lines.push(`SUMMARY:${esc(it.calendar ? `${it.calendar}: ${it.title}` : it.title)}`); // a school calendar's event says which ("PAC: Winter concert")
      const description = [it.where, it.description].filter(Boolean).join('\n\n');
      if (description) lines.push(`DESCRIPTION:${esc(description)}`);
      if (it.location) lines.push(`LOCATION:${esc(it.location)}`);
      lines.push('END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return lines.map(fold).join('\r\n') + '\r\n';
  }

  // GET /cal/<token>.ics (served outside /api: calendar apps send no cookies or custom headers)
  function feed(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    const m = /^\/cal\/([0-9a-f]{48})(?:-(school|classes|events))?\.ics$/.exec(url.pathname);
    const user = m ? userByToken(m[1]) : null;
    if (!user) throw new HttpError(404, 'Not found');
    if (!limiter.hit(`cal:${user.id}`, 240, 3600e3)) throw new HttpError(429, 'Too many requests');
    const body = build(user, m[2] || null);
    const seen = fetched.get(user.id) || {};
    seen[m[2] || 'all'] = Date.now();
    fetched.set(user.id, seen);
    res.writeHead(200, {
      'Content-Type': 'text/calendar; charset=utf-8', 'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'private, max-age=300', 'Content-Disposition': `inline; filename="mhs-today${m[2] ? `-${m[2]}` : ''}.ics"`
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  return {
    feed, build, items: itemsFor,
    status: () => ({}),
    exportData: () => ({}),
    importData() {},
    maintain() {},
    forgetUser(id) { fetched.delete(id); }
  };
};
