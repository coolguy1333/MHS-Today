'use strict';
// Google Calendar, both ways, for students and teachers. MHS Today keeps a calendar called "MHS Today"
// in the person's Google Calendar (one the app made itself: scope calendar.app.created, so it can touch
// nothing else) in step with what their MHS Today calendar link shows: tests and assignments for their
// classes, their to-dos with a due date, study sessions, events, the school calendars they have on, and
// (teachers) their lesson plans.
//
// Each sync first reads that calendar back:
//  - a change or delete in Google to something that is theirs to change in MHS Today (their own one-time
//    event, a to-do, a test or assignment they added) is made here too, through the same routes the
//    pages use (same checks, same word filter, in the audit log as "from Google Calendar");
//  - a change to anything else (a classmate's test, a lesson plan, a school calendar event, a repeating
//    event), or one MHS Today refuses, is put back (the routes decide: an admin's change to someone
//    else's event goes through, as it would on the site);
//  - a new event a student makes on that calendar becomes a private MHS Today event of theirs. One that
//    can't be (a teacher's, or one MHS Today refuses) stays in Google only and is left alone.
// Events already in Google are changed with PATCH, which sends only MHS Today's own fields, so what the
// person set on them in Google (guests, reminders, colour) stays.
// Disconnecting leaves the calendar in Google. Its id (nothing else) is kept, so connecting again goes
// on with the same calendar instead of making a second one.
// Then it sends what changed in MHS Today. conn.calendar.events: uid -> { id, h, s }: the Google event
// id, a hash of the event as Google last showed it (h), and of what MHS Today last sent (s).
const crypto = require('node:crypto');

const CAL_NAME = 'MHS Today';
const VERSION = 2;          // conn.calendar from before two-way sync (lesson plans only) starts over
const MAX_EVENTS = 400;     // events kept on the calendar per person
const MAX_PER_SYNC = 120;   // Google writes in one sync; the rest goes next time
const AHEAD_DAYS = 180;
const BACK_DAYS = 14;
const MAX_PAGES = 10;       // of 2500 events each, when reading the calendar back
const MAX_KEPT = 1500;      // ids remembered per person (ours plus the ones left alone)
const UID = /^[\w.:@-]{1,120}$/;
const LABEL = { test: 'Test', quiz: 'Quiz', assignment: 'Assignment', project: 'Project' };

module.exports = function calendarProvider({ state, db, cal, today, api, config, features, invoke, isTeacher, HttpError }) {
  const hash = (o) => crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 16);
  const mine = (conn) => {
    if (!conn.calendar || typeof conn.calendar !== 'object' || conn.calendar.v !== VERSION) conn.calendar = { v: VERSION, id: null, events: {}, skipped: {} };
    if (!conn.calendar.events) conn.calendar.events = {};
    if (!conn.calendar.skipped) conn.calendar.skipped = {};
    return conn.calendar;
  };
  // what the person's calendar link shows (src/icalendar.js), in the sync window, soonest first
  function feedItems(user) {
    const feed = features.find((f) => typeof f.feed === 'function' && typeof f.items === 'function');
    const from = cal.addDays(today(), -BACK_DAYS), to = cal.addDays(today(), AHEAD_DAYS);
    return (feed ? feed.items(user) : []).filter((it) => it && it.uid && it.date >= from && it.date <= to)
      .sort((a, b) => a.date.localeCompare(b.date)).slice(0, MAX_EVENTS);
  }
  const enc = encodeURIComponent;
  const pad = (n) => String(n).padStart(2, '0');
  const addMinutes = (t, n) => { const [h, m] = t.split(':').map(Number); const v = Math.min(h * 60 + m + n, 23 * 60 + 59); return `${pad(Math.floor(v / 60))}:${pad(v % 60)}`; };
  const at = (date, time) => ({ dateTime: `${date}T${time}:00`, timeZone: config.tz });
  // a Google start/end -> { date, time | null } in the school's time zone
  function toLocal(x) {
    if (!x || typeof x !== 'object') return null;
    if (typeof x.date === 'string') return cal.parseDate(x.date) === null ? null : { date: x.date, time: null };
    if (typeof x.dateTime !== 'string') return null;
    if (!/(Z|[+-]\d\d:?\d\d)$/i.test(x.dateTime)) {
      const l = { date: x.dateTime.slice(0, 10), time: x.dateTime.slice(11, 16) };
      return cal.parseDate(l.date) === null || !/^([01]\d|2[0-3]):[0-5]\d$/.test(l.time) ? null : l;
    }
    const ms = Date.parse(x.dateTime);
    if (!Number.isFinite(ms)) return null;
    const l = cal.schoolNow(config.tz, new Date(ms));
    return { date: l.date, time: `${pad(Math.floor(l.minutes / 60))}:${pad(Math.floor(l.minutes % 60))}` };
  }
  const when = (x) => { const l = toLocal(x); return l ? `${l.date} ${l.time || ''}` : ''; };
  // what is compared to see whether someone changed an event in Google
  const seen = (g) => hash([g.summary || '', g.description || '', g.location || '', when(g.start), when(g.end)]);

  // Things people can change from Google keep their own words in the description, so a change comes
  // back as just that change; everything else also says where it fits in the day.
  const editable = (uid) => /^(ev-[\w-]+|todo-[\w-]+|cw-[\w-]+)$/.test(uid) && !/^ev-[\w-]+-\d{4}-\d\d-\d\d$/.test(uid);
  function bodyFor(it) {
    const last = it.endDate || it.date;
    let start, end;
    if (it.time) {
      start = at(it.date, it.time);
      if (it.endTime && (it.endDate || it.endTime > it.time)) end = at(last, it.endTime);
      else if (it.endDate) end = at(last, '23:59');
      else end = at(it.date, addMinutes(it.time, it.minutes || 60));
    } else {
      start = { date: it.date };
      end = { date: cal.addDays(last, 1) };
    }
    const ev = editable(it.uid) && /^ev-/.test(it.uid) ? state.events.find((e) => `ev-${e.id}` === it.uid) : null;
    const description = ev ? ev.description || '' : editable(it.uid) ? it.description || '' : [it.where, it.description].filter(Boolean).join('\n\n');
    return {
      summary: it.calendar ? `${it.calendar}: ${it.title}` : it.title,
      description: description.slice(0, 4000),
      ...(it.location ? { location: it.location } : {}),
      start, end, ...(it.time ? {} : { transparency: 'transparent' }),
      extendedProperties: { private: { mhsUid: it.uid } }
    };
  }

  // A change made in Google to the thing behind `uid`. true = MHS Today took it; false = not theirs to
  // change, or refused: it is put back. Refusals are the routes' own (403/404/400/409/429).
  async function takeBack(user, uid, g) {
    const gone = !g || g.status === 'cancelled';
    const s = gone ? null : toLocal(g.start), e = gone ? null : toLocal(g.end);
    if (!gone && (!s || !e)) return false;
    const title = gone ? '' : String(g.summary || '');
    const notes = gone ? '' : String(g.description || '');
    let m;
    try {
      if ((m = /^ev-([\w-]+)$/.exec(uid)) && editable(uid)) {
        const ev = state.events.find((x) => x.id === m[1]);
        if (!ev || ev.repeat) return false;
        if (gone) { await invoke(user, 'DELETE', `/api/events/${enc(ev.id)}`); return true; }
        const lastDay = s.time ? e.date : cal.addDays(e.date, -1);
        await invoke(user, 'PUT', `/api/events/${enc(ev.id)}`, {
          title, date: s.date, time: s.time || '', endDate: lastDay > s.date ? lastDay : null,
          endTime: s.time && e.time && !(e.date === s.date && e.time <= s.time) ? e.time : '',
          category: ev.category, location: String(g.location || ''), description: notes
        });
        return true;
      }
      if ((m = /^todo-([\w-]+)$/.exec(uid))) {
        const t = state.todos.find((x) => x.id === m[1] && x.by === user.id);
        if (!t) return false;
        if (gone) { await invoke(user, 'DELETE', `/api/todos/${enc(t.id)}`); return true; }
        const c = t.block && user.classes && user.classes[t.block] ? user.classes[t.block] : null;
        let name = title.replace(/^To do: /, '');
        if (c && name.endsWith(` (${c.name})`)) name = name.slice(0, -(c.name.length + 3));
        await invoke(user, 'PUT', `/api/todos/${enc(t.id)}`, { title: name, due: s.date, notes });
        return true;
      }
      if ((m = /^cw-([\w-]+)$/.exec(uid))) {
        const item = state.classEvents.find((x) => x.id === m[1]);
        if (!item) return false;
        if (gone) { await invoke(user, 'DELETE', `/api/classwork/${enc(item.id)}`); return true; }
        let name = title.replace(new RegExp(`^${LABEL[item.kind]}: `), '');
        if (name.endsWith(` (${item.name})`)) name = name.slice(0, -(item.name.length + 3));
        await invoke(user, 'PUT', `/api/classwork/${enc(item.id)}`, { kind: item.kind, title: name, due: s.date, notes });
        return true;
      }
    } catch (err) {
      if (err.mustAgree) throw err; // not agreed to the latest terms: stop, and change nothing back
      if (err instanceof HttpError) return false;
      throw err;
    }
    return false;
  }

  // A new event a student made on the MHS Today calendar: a private MHS Today event of theirs.
  async function bringIn(user, g) {
    if (isTeacher(user)) return null; // teachers add events for the groups they advise, in MHS Today
    const s = toLocal(g.start), e = toLocal(g.end);
    if (!s || !e) return null;
    const lastDay = s.time ? e.date : cal.addDays(e.date, -1);
    try {
      const r = await invoke(user, 'POST', '/api/events', {
        title: String(g.summary || ''), date: s.date, time: s.time || '', endDate: lastDay > s.date ? lastDay : null,
        endTime: s.time && e.time && !(e.date === s.date && e.time <= s.time) ? e.time : '',
        location: String(g.location || ''), description: String(g.description || ''), visibility: 'private', invitees: []
      });
      return r && r.id ? `ev-${r.id}` : null;
    } catch (err) {
      if (err.mustAgree) throw err;
      if (err instanceof HttpError) return null;
      throw err;
    }
  }

  // the calendar from an earlier connection, if it is still there and still ours to use; else null
  async function earlier(ctx, user, c) {
    const old = user.integrations && user.integrations.googleCalendar;
    if (typeof old !== 'string' || !old || old.length > 300) { if (user.integrations) delete user.integrations.googleCalendar; return null; }
    const google = await readBack(ctx, user, old, true); // (a failure to reach Google throws: tried again next time)
    delete user.integrations.googleCalendar;
    if (google) { c.id = old; c.events = {}; c.skipped = {}; }
    db.save();
    return google;
  }
  async function ensureCalendar(ctx, user, c) {
    if (c.id) return c.id;
    const made = await ctx.call(user, 'POST', `${api.CALENDAR}/calendars`, { summary: CAL_NAME, description: 'Kept in step with MHS Today. Change your own things here and they change in MHS Today too.', timeZone: config.tz });
    if (!made || typeof made.id !== 'string') throw ctx.unreachable();
    c.id = made.id; c.events = {}; c.skipped = {};
    db.save();
    return c.id;
  }
  // Every event on our calendar from the sync window on, deleted ones included; null when the calendar
  // itself is gone (Google said 404). The list must be whole: an answer without a list, or more pages
  // than we read, stops the sync, because acting on half a list would look like things were deleted.
  async function readBack(ctx, user, calId, probe) {
    const out = new Map();
    let pageToken = '';
    const timeMin = `${cal.addDays(today(), -BACK_DAYS - 2)}T00:00:00Z`;
    for (let page = 0; ; page++) {
      if (page >= MAX_PAGES) throw ctx.unreachable();
      const q = new URLSearchParams({ maxResults: '2500', showDeleted: 'true', timeMin });
      if (pageToken) q.set('pageToken', pageToken);
      const r = await ctx.call(user, 'GET', `${api.CALENDAR}/calendars/${enc(calId)}/events?${q}`, undefined, { allowGone: true, allowDenied: !!probe });
      if (r === null) return null;
      if (!r || typeof r !== 'object' || !Array.isArray(r.items)) throw ctx.unreachable();
      for (const g of r.items) if (g && typeof g.id === 'string') out.set(g.id, g);
      if (typeof r.nextPageToken !== 'string' || !r.nextPageToken) break;
      pageToken = r.nextPageToken;
    }
    return out;
  }

  return {
    id: 'calendar',
    status: (user, conn) => {
      const c = conn && conn.calendar && conn.calendar.v === VERSION ? conn.calendar : null;
      return { calendarCreated: !!(c && c.id), eventsKept: c ? Object.keys(c.events).length : 0, lastSync: c && c.last ? c.last : null };
    },
    async sync(ctx, user, conn) {
      const c = mine(conn);
      const out = { created: 0, updated: 0, removed: 0, unchanged: 0, fromGoogle: 0, putBack: 0, imported: 0, more: false };
      let google = c.id ? null : await earlier(ctx, user, c);
      let calId = await ensureCalendar(ctx, user, c);
      if (!google) google = await readBack(ctx, user, calId);
      if (google === null) { c.id = null; c.events = {}; c.skipped = {}; calId = await ensureCalendar(ctx, user, c); google = new Map(); }
      const base = () => `${api.CALENDAR}/calendars/${enc(calId)}/events`;
      let writes = 0;

      // 1. what changed in Google
      const items = feedItems(user);
      const now = new Map(items.map((it) => [it.uid, hash(bodyFor(it))]));
      const ours = new Set();
      for (const [uid, known] of Object.entries(c.events)) {
        ours.add(known.id);
        const g = google.get(known.id);
        // not in the list at all (older than the window, or Google left it out): never a delete here.
        // Forgotten, and made again below if MHS Today still has it.
        if (!g) { delete c.events[uid]; continue; }
        const gone = g.status === 'cancelled';
        if (!gone && seen(g) === known.h) continue;
        // changed on both sides since the last sync: MHS Today's version stands
        if (!gone && known.s && now.has(uid) && now.get(uid) !== known.s) { known.s = null; out.putBack++; continue; }
        if (await takeBack(user, uid, g)) {
          out.fromGoogle++;
          if (gone) delete c.events[uid];
          else { known.h = seen(g); known.s = null; } // sent again below, in MHS Today's words
        } else {
          out.putBack++;
          if (gone) delete c.events[uid]; // made again below
          else known.s = null;
        }
      }
      for (const g of google.values()) {
        if (ours.has(g.id) || g.status === 'cancelled' || c.skipped[g.id]) continue;
        if (Object.keys(c.events).length + Object.keys(c.skipped).length >= MAX_KEPT) { out.more = true; break; }
        const tag = g.extendedProperties && g.extendedProperties.private && g.extendedProperties.private.mhsUid;
        if (typeof tag === 'string' && UID.test(tag) && !c.events[tag]) { c.events[tag] = { id: g.id, h: seen(g), s: null }; continue; } // ours, forgotten here: adopt it
        if (tag || g.recurrence || g.recurringEventId) { c.skipped[g.id] = 1; continue; } // (a repeating event stays in Google only)
        const uid = await bringIn(user, g);
        if (uid) { c.events[uid] = { id: g.id, h: seen(g), s: null }; out.imported++; } else c.skipped[g.id] = 1;
      }

      // 2. what changed in MHS Today (read again: step 1 may have changed it)
      const after = feedItems(user);
      const wanted = new Set(after.map((it) => it.uid));
      for (const it of after) {
        const body = bodyFor(it);
        const sh = hash(body);
        const known = c.events[it.uid];
        if (known && known.s === sh) { out.unchanged++; continue; }
        if (writes >= MAX_PER_SYNC) { out.more = true; continue; }
        writes++;
        if (known) {
          // (PATCH leaves out nothing it should clear: an empty place and "busy" are said outright)
          const r = await ctx.call(user, 'PATCH', `${base()}/${enc(known.id)}`, { location: '', transparency: 'opaque', ...body }, { allowGone: true });
          if (r && typeof r.id === 'string') { c.events[it.uid] = { id: known.id, h: seen(r), s: sh }; out.updated++; continue; }
          delete c.events[it.uid];
        }
        const r = await ctx.call(user, 'POST', base(), body);
        if (!r || typeof r.id !== 'string') throw ctx.unreachable();
        c.events[it.uid] = { id: r.id, h: seen(r), s: sh };
        out.created++;
      }
      for (const [uid, known] of Object.entries(c.events)) {
        if (wanted.has(uid)) continue;
        const g = google.get(known.id);
        const day = g ? (toLocal(g.start) || {}).date || '' : '';
        if (day && day < cal.addDays(today(), -BACK_DAYS)) { delete c.events[uid]; continue; } // in the past: left as it was
        if (writes >= MAX_PER_SYNC) { out.more = true; break; }
        writes++;
        await ctx.call(user, 'DELETE', `${base()}/${enc(known.id)}`, undefined, { allowGone: true });
        delete c.events[uid];
        out.removed++;
      }
      // skipped ids of events no longer there
      for (const id of Object.keys(c.skipped)) if (!google.has(id)) delete c.skipped[id];
      c.last = Date.now();
      db.save();
      return out;
    },
    // What the grant is for goes away with the connection. Only the calendar's id stays (the calendar
    // itself is still in the person's Google account), for earlier() above.
    disconnect(user, conn) {
      const id = conn.calendar && conn.calendar.v === VERSION ? conn.calendar.id : null;
      delete conn.calendar;
      if (typeof id === 'string' && id) user.integrations.googleCalendar = id;
    }
  };
};
