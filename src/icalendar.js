'use strict';
// Calendar sync: a private, unguessable link (https://…/cal/<token>.ics) that calendar apps
// (iPhone, Google, Outlook) subscribe to. It has every school day (7:00 to the last bell, with the
// day letter), your groups' events, events you made, signed up for or were invited to, your study
// sessions, and no-school days. Calendar apps
// can't sign in, so the token is the key: it can be replaced or turned off on the Account page.
const crypto = require('node:crypto');

module.exports = function icalendar(app) {
  const { route, state, db, config, HttpError, limiter, today, cal, bell, features } = app;

  // One link with everything, and one per part, so each can be its own calendar in Google
  // Calendar (its own name, color and on/off switch): /cal/<token>.ics, /cal/<token>-school.ics …
  const PARTS = {
    school: { name: 'MHS Today · School days', kinds: ['school'] },
    classes: { name: 'MHS Today · Classes & assignments', kinds: ['classwork', 'study', 'plan', 'todo'] },
    events: { name: 'MHS Today · Events & clubs', kinds: ['event', 'group'] }
  };
  const feedUrl = (u, part) => (u.calendarToken ? `${config.publicUrl}/cal/${u.calendarToken}${part ? `-${part}` : ''}.ics` : null);
  const feeds = (u) => (u.calendarToken ? { url: feedUrl(u), parts: Object.fromEntries(Object.entries(PARTS).map(([k, p]) => [k, { url: feedUrl(u, k), name: p.name }])) } : { url: null, parts: null });
  // an archived account (graduated) has no calendar until it's restored
  const userByToken = (t) => (/^[0-9a-f]{48}$/.test(t) ? Object.values(state.users).find((u) => u.calendarToken === t && !u.archived) || null : null);

  route('GET', '/api/me/calendar', { auth: 'user' }, ({ user }) => feeds(user));
  // Make a link, or replace the old one (the old link stops working).
  route('POST', '/api/me/calendar', { auth: 'user' }, ({ user }) => {
    user.calendarToken = crypto.randomBytes(24).toString('hex');
    db.save();
    return feeds(user);
  });
  // Everything for the Calendar page: every event you can see (not only yours), tests and assignments
  // for your classes, and your study sessions; school days and days off come from /api/calendar.
  route('GET', '/api/me/calendar/items', { auth: 'user' }, ({ user }) => ({
    items: features.flatMap((f) => (f.calendarItems ? f.calendarItems(user, { all: true }) : [])).sort((a, b) => `${a.date} ${a.time || ''}`.localeCompare(`${b.date} ${b.time || ''}`))
  }));
  route('DELETE', '/api/me/calendar', { auth: 'user' }, ({ user }) => {
    delete user.calendarToken;
    db.save();
    return { url: null, parts: null };
  });

  // ---------- iCalendar text ----------
  const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  // Lines longer than 75 bytes are folded (continued on the next line after a space).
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

  // `part`: null for everything, or a key of PARTS
  function build(user, part = null) {
    const now = Date.now();
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//MHS Today//Calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
      `X-WR-CALNAME:${part ? PARTS[part].name : 'MHS Today'}`, `X-WR-TIMEZONE:${config.tz}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
    const items = features.flatMap((f) => (f.calendarItems ? f.calendarItems(user) : []));
    const t = today();
    items.push(...schoolDays(t));
    for (const [date, label] of Object.entries(state.calendar.noSchool)) {
      if (date >= cal.addDays(t, -30)) items.push({ uid: `noschool-${date}`, kind: 'school', date, title: label ? `No school: ${label}` : 'No school' });
    }
    for (const it of part ? items.filter((i) => PARTS[part].kinds.includes(i.kind)) : items) {
      lines.push('BEGIN:VEVENT', `UID:${it.uid}@mhs-hub` /* kept after the rename so subscribed calendars update instead of duplicating */, `DTSTAMP:${stamp(now)}`);
      const last = it.endDate || it.date; // events can end on a later day
      if (it.time) {
        const start = zonedToUtc(it.date, it.time);
        const end = it.endTime ? zonedToUtc(last, it.endTime) : it.endDate ? zonedToUtc(last, '23:59') : start + (it.minutes || 60) * 60e3;
        lines.push(`DTSTART:${stamp(start)}`, `DTEND:${stamp(end)}`);
      } else {
        lines.push(`DTSTART;VALUE=DATE:${ymd(it.date)}`, `DTEND;VALUE=DATE:${ymd(cal.addDays(last, 1))}`, 'TRANSP:TRANSPARENT');
      }
      lines.push(`SUMMARY:${esc(it.title)}`);
      if (it.description) lines.push(`DESCRIPTION:${esc(it.description)}`);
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
    res.writeHead(200, {
      'Content-Type': 'text/calendar; charset=utf-8', 'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'private, max-age=300', 'Content-Disposition': 'inline; filename="mhs-today.ics"'
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  return {
    feed, build,
    status: () => ({}),
    exportData: () => ({}),
    importData() {},
    maintain() {},
    forgetUser() {}
  };
};
