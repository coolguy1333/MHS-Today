'use strict';
// Built-in school calendars: the high school's events, guidance, the performing arts center (PAC) and
// the district calendar. They are public Google Calendars; the server reads each one's public iCal
// file on a schedule and keeps the events in memory, so pages and calendar feeds never wait for
// Google and a failed fetch just leaves the last good copy in place.
//
// Safety: the only address ever fetched is
//   https://calendar.google.com/calendar/ical/<calendar id>/public/basic.ics
// where the id is an admin setting checked to look like a calendar id (an email-shaped name). Nobody
// can make the server fetch another address, redirects are not followed, the answer has a time limit
// and a size limit, and the file is read by src/icsread.js as untrusted text.
//
// Which calendars: state.school.calendars (Admin → Calendar → School calendars), else DEFAULTS.
// Each person can turn each one off on the Account page (user.schoolCalsOff: [ids]).
const crypto = require('node:crypto');
const { readEvents } = require('./icsread');

// Mukwonago High School's, from the district calendar page (www.masd.k12.wi.us/Calendar)
const DEFAULTS = [
  { id: 'mhs', label: 'MHS', name: 'Mukwonago High School Events', calendarId: 'c_2silba3akipm7khie3d0neh9ec@group.calendar.google.com' },
  { id: 'guidance', label: 'Guidance', name: 'MHS Guidance Events', calendarId: 'c_oj6ascf1r0d2f02unb2op07ahg@group.calendar.google.com' },
  { id: 'pac', label: 'PAC', name: 'PAC Performance Calendar', calendarId: 'masd.k12.wi.us_os0gg6a3q7r3av2umbd8uick48@group.calendar.google.com' },
  { id: 'district', label: 'District', name: 'MASD District Calendar & Events', calendarId: 'mukwonagoareaschools@masd.k12.wi.us' }
];
const MAX_CALENDARS = 8;
const MAX_BYTES = 4 * 1024 * 1024; // (the largest of the four is about 300 KB)
const TIMEOUT_MS = 20e3;
const REFRESH_MS = 3 * 3600e3;
const MAX_EVENTS = 1500; // per calendar, in the window below
const BACK_DAYS = 45, AHEAD_DAYS = 370;
const ID_RE = /^[a-z0-9][a-z0-9._#+-]{0,120}@[a-z0-9][a-z0-9.-]{0,80}\.[a-z]{2,24}$/i;
const feedUrl = (calendarId) => `https://calendar.google.com/calendar/ical/${encodeURIComponent(calendarId)}/public/basic.ics`;

// The body as text, never more than `max` bytes (a huge or endless answer is cut off and refused).
async function readCapped(res, max) {
  const declared = Number(res.headers && res.headers.get && res.headers.get('content-length'));
  if (declared > max) { if (res.body && res.body.cancel) res.body.cancel().catch(() => {}); throw new Error('the calendar file is too large'); }
  if (!res.body || !res.body.getReader) {
    const text = await res.text();
    if (Buffer.byteLength(text) > max) throw new Error('the calendar file is too large');
    return text;
  }
  const reader = res.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { reader.cancel().catch(() => {}); throw new Error('the calendar file is too large'); }
    parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts).toString('utf8');
}

module.exports = function schoolCalendars(app) {
  const { route, state, db, config, log, bad, HttpError, cleanText, today, cal, isPlainObject, fetchFn, limiter, checkWords } = app;
  const doFetch = fetchFn || globalThis.fetch;
  const enabled = config.schoolCalendars !== false;

  // ---- settings
  function clean(list) {
    const out = [], ids = new Set(), feeds = new Set();
    for (const c of Array.isArray(list) ? list.slice(0, 40) : []) {
      if (!isPlainObject(c)) continue;
      const id = typeof c.id === 'string' && /^[a-z0-9]{1,16}$/.test(c.id) ? c.id : null;
      const calendarId = typeof c.calendarId === 'string' ? c.calendarId.trim() : '';
      const label = cleanText(c.label, 12), name = cleanText(c.name, 60);
      if (!id || !label || !ID_RE.test(calendarId) || ids.has(id) || feeds.has(calendarId.toLowerCase()) || out.length >= MAX_CALENDARS) continue;
      ids.add(id); feeds.add(calendarId.toLowerCase());
      out.push({ id, label, name: name || label, calendarId });
    }
    return out;
  }
  const custom = () => (isPlainObject(state.school) && Array.isArray(state.school.calendars) ? state.school.calendars : null);
  const calendars = () => custom() || DEFAULTS;

  // ---- fetching
  const cache = new Map(); // calendar id (Google's) -> { events, at, ok, error, tried }
  let refreshing = null, timer = null, first = null;
  async function fetchOne(c) {
    const was = cache.get(c.calendarId) || { events: [], at: null };
    const ctl = new AbortController();
    const stop = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const res = await doFetch(feedUrl(c.calendarId), { redirect: 'manual', signal: ctl.signal, headers: { Accept: 'text/calendar' } });
      if (res.status !== 200) {
        if (res.body && res.body.cancel) res.body.cancel().catch(() => {});
        throw new Error(res.status === 404 || (res.status >= 300 && res.status < 400) || res.status === 401 || res.status === 403
          ? 'Google says this calendar is not public (or the calendar ID is wrong)' : `Google answered ${res.status}`);
      }
      const body = await readCapped(res, MAX_BYTES);
      if (!/BEGIN:VCALENDAR/i.test(body.slice(0, 2000))) throw new Error('the answer is not a calendar file');
      const t = today();
      const events = readEvents(body, { tz: config.tz, from: cal.addDays(t, -BACK_DAYS), to: cal.addDays(t, AHEAD_DAYS), max: MAX_EVENTS });
      cache.set(c.calendarId, { events, at: Date.now(), tried: Date.now(), ok: true, error: null });
    } catch (e) {
      const error = e && e.name === 'AbortError' ? 'Google took too long to answer' : cleanText(e && e.message, 160) || 'could not be read';
      cache.set(c.calendarId, { ...was, tried: Date.now(), ok: false, error }); // the last good copy stays
      log(`School calendar "${c.label}" not updated: ${error}`);
    } finally { clearTimeout(stop); }
  }
  // all of them, one after another; one refresh at a time
  let again = false;
  function refresh() {
    if (!enabled) return Promise.resolve();
    if (refreshing) again = true; // the list may have changed since this one started: go round once more
    if (!refreshing) {
      refreshing = (async () => {
        do {
          again = false;
          const list = calendars();
          for (const c of list) await fetchOne(c);
          const live = new Set(list.map((c) => c.calendarId));
          for (const k of cache.keys()) if (!live.has(k)) cache.delete(k); // a calendar that was removed
        } while (again);
      })().catch((e) => log(`School calendars failed: ${e.message}`)).finally(() => { refreshing = null; });
    }
    return refreshing;
  }
  function start() {
    if (!enabled || timer) return;
    first = setTimeout(refresh, 3000); first.unref(); // soon after the server is up, then every few hours
    timer = setInterval(refresh, REFRESH_MS); timer.unref();
  }
  function stop() { if (timer) clearInterval(timer); if (first) clearTimeout(first); timer = null; first = null; }

  // ---- what a person gets
  const offFor = (user) => (Array.isArray(user.schoolCalsOff) ? user.schoolCalsOff : []);
  const mine = (user) => { const off = offFor(user); return calendars().filter((c) => !off.includes(c.id)); };
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  // a title that says "there is no school": "No School - Fall Break", "Winter Break", "Teacher In-Service".
  // Not "Holiday Hoops Tournament" or "Winter Break Alumni Game": those are things to go to.
  const NO_SCHOOL = /\b(no school|schools? closed|snow day)\b|^(\w+ ){0,3}(break|recess|holiday|vacation)$|^(teacher |staff )?(in ?service|professional development|work ?day|records day)( day)?$/i;
  const EARLY = /\b(early release|early dismissal|half day)\b/i;
  // The admin calendar already has days off and early release days: an event that only says the same
  // is left out, so nothing shows twice.
  function alreadyThere(e) {
    const days = [];
    for (let d = e.date, i = 0; d <= (e.endDate || e.date) && i < 60; d = cal.addDays(d, 1), i++) days.push(d);
    const infos = days.map((d) => cal.dayInfo(state.calendar, d));
    if ((!e.time && NO_SCHOOL.test(norm(e.title))) || infos.some((x) => x.label && norm(x.label) === norm(e.title))) {
      const weekdays = infos.filter((x) => x.reason !== 'weekend');
      if (weekdays.length && weekdays.every((x) => !x.schoolDay)) return true;
    }
    return EARLY.test(e.title) && infos.every((x) => x.schoolDay && x.scheduleType === 'early_release');
  }
  const uidOf = (c, e) => `cal-${c.id}-${crypto.createHash('sha1').update(`${c.calendarId}|${e.uid}`).digest('hex').slice(0, 20)}`;
  // -> [{ uid, kind: 'cal', cal, calendar (its label), date, time, endDate, endTime, title, location, details }]
  function eventsFor(user, from, to) {
    const out = [], seen = new Set();
    for (const c of mine(user)) {
      const got = cache.get(c.calendarId);
      for (const e of got ? got.events : []) {
        if ((e.endDate || e.date) < from || e.date > to) continue;
        const same = `${e.date}|${e.time || ''}|${norm(e.title)}`; // the district calendar repeats the high school's
        if (seen.has(same) || alreadyThere(e)) continue;
        seen.add(same);
        out.push({ uid: uidOf(c, e), kind: 'cal', cal: c.id, calendar: c.label, date: e.date, time: e.time, endDate: e.endDate, endTime: e.endTime, title: e.title, location: e.location, details: e.description, description: e.description, modified: got.at });
      }
    }
    return out;
  }
  const settingsFor = (user) => ({
    enabled,
    calendars: calendars().map((c) => { const got = cache.get(c.calendarId); return { id: c.id, label: c.label, name: c.name, on: !offFor(user).includes(c.id), events: got ? got.events.length : 0, updated: got ? got.at : null }; })
  });
  route('GET', '/api/me/school-calendars', { auth: 'user' }, ({ user }) => settingsFor(user));
  // { off: [ids] }: the calendars this person doesn't want
  route('PUT', '/api/me/school-calendars', { auth: 'user' }, ({ user, body }) => {
    if (!Array.isArray(body.off) || body.off.some((x) => typeof x !== 'string')) throw bad('Send the calendars to turn off');
    const known = new Set(calendars().map((c) => c.id));
    user.schoolCalsOff = [...new Set(body.off)].filter((id) => known.has(id));
    if (!user.schoolCalsOff.length) delete user.schoolCalsOff;
    db.save();
    return settingsFor(user);
  });
  // one day's events (the Today page)
  route('GET', '/api/school-calendars/day', { auth: 'user' }, ({ user, url }) => {
    const d = url.searchParams.get('date');
    const date = cal.parseDate(d) !== null ? d : today();
    return { date, events: eventsFor(user, date, date).map(({ description, modified, ...e }) => e) };
  });

  // ---- admin: which calendars, and how the last fetch went
  const adminView = () => ({
    enabled, defaults: !custom(), max: MAX_CALENDARS,
    calendars: calendars().map((c) => { const got = cache.get(c.calendarId) || {}; return { ...c, url: feedUrl(c.calendarId), ok: got.ok === undefined ? null : got.ok, error: got.error || null, events: got.events ? got.events.length : 0, updated: got.at || null, tried: got.tried || null }; })
  });
  route('GET', '/api/admin/school-calendars', { auth: 'admin' }, adminView);
  // { calendars: [{ id, label, name, calendarId }] } replaces the list; { reset: true } goes back to the built-in ones
  route('PUT', '/api/admin/school-calendars', { auth: 'admin' }, ({ body }) => {
    const next = { ...(isPlainObject(state.school) ? state.school : {}) };
    if (body.reset === true) delete next.calendars;
    else {
      if (!Array.isArray(body.calendars)) throw bad('Send the list of calendars');
      if (body.calendars.length > MAX_CALENDARS) throw bad(`Up to ${MAX_CALENDARS} calendars`);
      const ids = new Set(), feeds = new Set();
      for (const c of body.calendars) {
        if (!isPlainObject(c)) throw bad('Bad calendar');
        const label = cleanText(c.label, 12);
        if (!label) throw bad('Every calendar needs a short label (like "PAC")');
        if (typeof c.calendarId !== 'string' || !ID_RE.test(c.calendarId.trim())) throw bad(`"${label}": that is not a Google Calendar ID. It looks like an email address (…@group.calendar.google.com), not a web address.`);
        if (typeof c.id !== 'string' || !/^[a-z0-9]{1,16}$/.test(c.id)) throw bad(`"${label}": bad id`);
        if (ids.has(c.id) || feeds.has(c.calendarId.trim().toLowerCase())) throw bad(`"${label}" is in the list twice`);
        ids.add(c.id); feeds.add(c.calendarId.trim().toLowerCase());
        checkWords(`${label}\n${cleanText(c.name, 60)}`);
      }
      next.calendars = clean(body.calendars);
    }
    state.school = next;
    db.save();
    refresh(); // (in the background: "Check now" waits for it)
    return adminView();
  });
  route('POST', '/api/admin/school-calendars/refresh', { auth: 'admin' }, async ({ user }) => {
    if (!limiter.hit(`school-cals:${user.id}`, 12, 600e3)) throw new HttpError(429, 'The calendars were just checked. Try again in a few minutes.');
    await refresh();
    return adminView();
  });

  return {
    start, stop, refresh, eventsFor, DEFAULTS,
    // from two weeks back (like everything else in a feed); the Calendar page gets all that is kept
    calendarItems: (user, opts) => eventsFor(user, cal.addDays(today(), opts && opts.all ? -BACK_DAYS : -14), cal.addDays(today(), opts && opts.all ? AHEAD_DAYS : 180)),
    userData: (user) => ({ schoolCalendarsOff: offFor(user) }),
    status: () => ({ schoolCalendars: calendars().map((c) => { const got = cache.get(c.calendarId) || {}; return { label: c.label, ok: got.ok === undefined ? null : got.ok, events: got.events ? got.events.length : 0 }; }) }),
    exportData: () => (custom() ? { schoolCalendars: custom() } : {}),
    importData(data) {
      if (Array.isArray(data.schoolCalendars)) { const list = clean(data.schoolCalendars); if (list.length) state.school = { ...(isPlainObject(state.school) ? state.school : {}), calendars: list }; }
      return {};
    },
    maintain() {},
    forgetUser() {}
  };
};
