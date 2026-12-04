'use strict';
// Google Calendar: copies a teacher's lesson plans onto a calendar MHS Today makes for them
// ("MHS Today lesson plans", scope calendar.app.created: it can only touch calendars it made itself).
// Plans become all-day events; an edited plan updates its event, a deleted plan removes it. Which Google
// event belongs to which plan is kept in the connection (conn.calendar.events: plan id -> { id, h }).
const crypto = require('node:crypto');

const CAL_NAME = 'MHS Today lesson plans';
const MAX_EVENTS = 400;     // events kept on the calendar per teacher
const MAX_PER_SYNC = 120;   // Google calls (writes) in one sync; the rest goes next time
const AHEAD_DAYS = 90;
const BACK_DAYS = 14;

module.exports = function calendarProvider({ state, db, cal, today, api, config }) {
  const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
  const mine = (conn) => {
    if (!conn.calendar || typeof conn.calendar !== 'object') conn.calendar = { id: null, events: {} };
    if (!conn.calendar.events) conn.calendar.events = {};
    return conn.calendar;
  };

  // An event body for a plan. Optional structured fields (objective, homework, materials, links) are
  // used when the plan has them; older plans just have `text`.
  function eventFor(p) {
    const first = String(p.text || '').split('\n')[0].trim();
    const lines = [p.objective && `Objective: ${p.objective}`, p.text, p.homework && `Homework: ${p.homework}`, p.materials && `Materials: ${p.materials}`]
      .filter((x) => typeof x === 'string' && x.trim());
    const links = Array.isArray(p.links) ? p.links.map((l) => (l && typeof l === 'object' ? l.url : l)).filter((u) => typeof u === 'string' && /^https:\/\//.test(u)) : [];
    return {
      summary: `${p.name}${first ? `: ${Array.from(first).slice(0, 80).join('')}` : ''}`,
      description: [...lines, ...links].join('\n\n').slice(0, 4000),
      start: { date: p.date }, end: { date: cal.addDays(p.date, 1) }, transparency: 'transparent',
    };
  }

  async function ensureCalendar(ctx, user, c) {
    if (c.id) return c.id;
    const made = await ctx.call(user, 'POST', `${api.CALENDAR}/calendars`, { summary: CAL_NAME, timeZone: config.tz });
    if (!made || typeof made.id !== 'string') throw ctx.unreachable();
    c.id = made.id; c.events = {};
    db.save();
    return c.id;
  }

  return {
    id: 'calendar',
    status: (user, conn) => {
      const c = conn && conn.calendar;
      return { calendarCreated: !!(c && c.id), eventsKept: c && c.events ? Object.keys(c.events).length : 0 };
    },
    // Pushes this teacher's plans (today - 14 days ... + 90 days) and removes events of plans that are gone.
    async sync(ctx, user, conn) {
      const c = mine(conn);
      const from = cal.addDays(today(), -BACK_DAYS), to = cal.addDays(today(), AHEAD_DAYS);
      const plans = state.plans.filter((p) => p.by === user.id && p.date >= from && p.date <= to && (p.text || p.objective || p.homework)).slice(0, MAX_EVENTS);
      let calId = await ensureCalendar(ctx, user, c);
      const out = { created: 0, updated: 0, removed: 0, unchanged: 0, more: false };
      let writes = 0;
      const base = () => `${api.CALENDAR}/calendars/${encodeURIComponent(calId)}/events`;
      const seen = new Set();
      for (const p of plans) {
        seen.add(p.id);
        const body = eventFor(p);
        const h = hash(JSON.stringify(body));
        const known = c.events[p.id];
        if (known && known.h === h) { out.unchanged++; continue; }
        if (writes >= MAX_PER_SYNC) { out.more = true; continue; }
        writes++;
        if (known) {
          const r = await ctx.call(user, 'PUT', `${base()}/${encodeURIComponent(known.id)}`, body, { allowGone: true });
          if (r) { c.events[p.id] = { id: known.id, h }; out.updated++; continue; }
          delete c.events[p.id]; // the teacher deleted it in Google: put it back
        }
        const r = await ctx.call(user, 'POST', base(), body, { allowGone: true });
        if (r === null) { // our calendar itself is gone: start a new one next time
          c.id = null; c.events = {}; db.save();
          calId = await ensureCalendar(ctx, user, c);
          const again = await ctx.call(user, 'POST', base(), body);
          if (!again || typeof again.id !== 'string') throw ctx.unreachable();
          c.events[p.id] = { id: again.id, h }; out.created++;
          continue;
        }
        if (!r || typeof r.id !== 'string') throw ctx.unreachable();
        c.events[p.id] = { id: r.id, h }; out.created++;
      }
      for (const [planId, ev] of Object.entries(c.events)) {
        if (seen.has(planId)) continue;
        const plan = state.plans.find((p) => p.id === planId);
        if (plan && plan.by === user.id && (plan.date < from || plan.date > to)) continue; // outside the window: leave it
        if (writes >= MAX_PER_SYNC) { out.more = true; break; }
        writes++;
        await ctx.call(user, 'DELETE', `${base()}/${encodeURIComponent(ev.id)}`, undefined, { allowGone: true });
        delete c.events[planId]; out.removed++;
      }
      db.save();
      return out;
    },
    // what the grant is for goes away with the connection
    disconnect(user, conn) { delete conn.calendar; }
  };
};
