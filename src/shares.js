'use strict';
// Public share links: a read-only page anyone with the link can open without signing in
// (share.html#t=<token>). The owner makes a link for one of their own things, can let it run out by
// itself, and can turn it off at any time; an admin can see and turn off every link, or switch public
// sharing off for students or for everyone.
//
// What a link shows is built fresh on every view, from the owner's side but as a stranger may see it:
//   plans     a teacher's lesson plans (all classes or one), never the ones hidden from students
//   calendar  the owner's calendar: their own plans, to-dos and classwork they posted, and public events
//             (never other people's posts, private or group-only events, or study sessions)
//   schedule  the owner's classes by color block (name and room), for the bell schedule
//   group     a group the owner leads or advises: what it is and its public events (never its members)
//   school, events, lunch, links   the school-wide pages, as anyone signed out gets them from the API:
//             day letters and bell schedules, public events, the lunch menu, the school's links and tools
// School days, day letters and days off come from /api/calendar, which is public already.
const crypto = require('node:crypto');

const KINDS = ['plans', 'calendar', 'schedule', 'group', 'school', 'events', 'lunch', 'links'];
const SCHOOL_TITLES = { school: 'School calendar and bell schedule', events: 'Events', lunch: 'Lunch menu', links: 'Links and tools' };
const MAX_PER_USER = 20, MAX_SHARES = 5000;
const EXPIRES = { never: null, 7: 7, 30: 30, 180: 180, 365: 365 };
const MODES = ['on', 'teachers', 'off'];

module.exports = function sharesFeature(app, parts) {
  const { route, state, db, config, HttpError, bad, getUser, limiter, clientIp, today, cal, bell, hasOwn, isAdmin, isTeacher, approvedTeacher, reports } = app;
  const { plans, groups, calendarFeed } = parts;
  if (!Array.isArray(state.shares)) state.shares = [];

  const mode = () => (state.school && MODES.includes(state.school.publicSharing) ? state.school.publicSharing : 'teachers'); // until an admin picks: approved teachers only
  const allowed = (user) => !!user && !user.archived && (mode() === 'on' || (mode() === 'teachers' && approvedTeacher(user)));
  const live = (s) => !s.expires || s.expires > Date.now();
  const urlOf = (s) => `${config.publicUrl}/share.html#t=${s.token}`;
  const firstName = (u) => String(u.name || '').trim().split(/\s+/)[0] || 'Someone';
  // a teacher is named in full (their name is on the school's site); a student by first name only
  const ownerName = (u) => (approvedTeacher(u) ? u.name : firstName(u));

  // ---- what each kind of link holds; null = the link no longer works (its class or group is gone, …)
  function titleOf(s, owner) {
    if (s.kind === 'plans') return s.block && hasOwn(owner.classes, s.block) ? `${owner.classes[s.block].name}: lesson plans` : 'Lesson plans';
    if (s.kind === 'calendar') return 'Calendar';
    if (s.kind === 'schedule') return 'Class schedule';
    if (hasOwn(SCHOOL_TITLES, s.kind)) return SCHOOL_TITLES[s.kind];
    const g = groups.publicGroup(s.group, owner);
    return g ? g.name : 'Group';
  }
  function dataOf(s, owner) {
    const t = today();
    if (s.kind === 'plans') {
      if (!approvedTeacher(owner) || (s.block && !hasOwn(owner.classes, s.block))) return null;
      const blocks = Object.keys(owner.classes).filter((b) => !s.block || b === s.block);
      return {
        classes: Object.fromEntries(blocks.map((b) => [b, { name: owner.classes[b].name }])),
        plans: plans.publicPlans(owner, s.block || null, cal.addDays(t, -14), cal.addDays(t, 120))
      };
    }
    if (s.kind === 'calendar') {
      const mine = new Set(state.classEvents.filter((i) => i.by === owner.id && reports.visible('classwork', i.id, i.by, null)).map((i) => `cw-${i.id}`));
      const open = new Set(state.events.filter((e) => e.visibility === 'public' && reports.visible('event', e.id, e.by, null)).map((e) => e.id));
      const okPlans = new Set(approvedTeacher(owner) ? plans.publicPlans(owner, null, cal.addDays(t, -14), cal.addDays(t, 366)).map((p) => `plan-${p.id}`) : []);
      const keep = (it) => (it.kind === 'todo' ? true
        : it.kind === 'classwork' ? mine.has(it.uid)
          : it.kind === 'plan' ? okPlans.has(it.uid)
            : it.kind === 'event' || it.kind === 'group' ? open.has(String(it.uid).replace(/^ev-/, '').replace(/-\d{4}-\d\d-\d\d$/, ''))
              : false);
      return {
        items: calendarFeed.items(owner, { all: false }).filter(keep)
          .filter((it) => (it.endDate || it.date) >= cal.addDays(t, -14))
          .sort((a, b) => `${a.date} ${a.time || ''}`.localeCompare(`${b.date} ${b.time || ''}`)).slice(0, 600)
          .map((it) => ({ kind: it.kind, date: it.date, time: it.time || null, endDate: it.endDate || null, endTime: it.endTime || null, title: it.title, location: it.location || '', description: it.kind === 'plan' ? '' : (it.details || it.description || ''), where: it.where || '' }))
      };
    }
    if (s.kind === 'schedule') {
      const order = [...bell.BLOCK_KEYS, bell.ADVISORY];
      return { classes: Object.fromEntries(order.filter((b) => hasOwn(owner.classes, b)).map((b) => [b, { name: owner.classes[b].name, room: owner.classes[b].room || '', lunch: owner.classes[b].lunch || null }])) };
    }
    if (s.kind === 'events') return { events: groups.publicEvents(null) };
    if (s.kind === 'links') return { links: state.links, tools: Array.isArray(state.tools) ? state.tools : [] };
    if (s.kind === 'school' || s.kind === 'lunch') return {}; // the page reads /api/calendar and /api/lunch, public already
    const g = groups.publicGroup(s.group, owner);
    return g ? { group: g, events: groups.publicEvents(s.group) } : null;
  }
  // may this person make this link (again, on every view: an account can lose its classes, role or group)
  function check(user, s) {
    if (!KINDS.includes(s.kind)) throw bad('Pick what to share');
    if (s.kind === 'plans') {
      if (!approvedTeacher(user)) throw new HttpError(403, 'Lesson plans are shared by their teacher');
      if (s.block && !hasOwn(user.classes, s.block)) throw bad('Pick one of your classes');
    }
    if (s.kind === 'group' && !groups.publicGroup(s.group, user)) throw new HttpError(403, 'Only a group\'s leaders and advisor can share it, once an admin has approved the group');
  }
  const view = (s, owner) => ({ id: s.id, kind: s.kind, block: s.block || null, group: s.group || null, title: titleOf(s, owner), url: urlOf(s), created: s.created, expires: s.expires, views: s.views || 0, lastViewed: s.lastViewed || null });

  route('GET', '/api/shares', { auth: 'user' }, ({ user }) => ({
    allowed: allowed(user), mode: mode(),
    links: state.shares.filter((s) => s.by === user.id && live(s)).sort((a, b) => b.created - a.created).map((s) => view(s, user))
  }));
  // { kind, block? (plans: one class), group? (group: its id), expires: 'never' | '7' | '30' | '180' | '365' (days) }
  route('POST', '/api/shares', { auth: 'user' }, ({ user, body }) => {
    if (!allowed(user)) throw new HttpError(403, mode() === 'off' ? 'Public links are turned off for this school' : 'Public links are for teachers at this school');
    if (!limiter.hit(`share:${user.id}`, 30, 3600e3)) throw new HttpError(429, 'You\'ve made a lot of links in the last hour. Try again later.');
    const s = { kind: body.kind, block: typeof body.block === 'string' && body.block ? body.block : null, group: typeof body.group === 'string' && body.group ? body.group : null };
    check(user, s);
    if (s.kind !== 'plans') s.block = null;
    if (s.kind !== 'group') s.group = null;
    const days = hasOwn(EXPIRES, String(body.expires)) ? EXPIRES[String(body.expires)] : undefined;
    if (days === undefined) throw bad('Pick how long the link should work');
    state.shares = state.shares.filter(live);
    const mine = state.shares.filter((x) => x.by === user.id);
    if (mine.length >= MAX_PER_USER) throw bad(`You have ${MAX_PER_USER} public links, the most one person can have. Turn one off first.`);
    if (state.shares.length >= MAX_SHARES) throw bad('There are too many public links on MHS Today right now. Tell an admin.');
    const made = { id: crypto.randomBytes(8).toString('hex'), token: crypto.randomBytes(24).toString('hex'), by: user.id, ...s, created: Date.now(), expires: days ? Date.now() + days * 86400e3 : null, views: 0 };
    state.shares.push(made);
    db.save();
    return view(made, user);
  });
  route('DELETE', '/api/shares/:id', { auth: 'user' }, ({ user, params }) => {
    const s = state.shares.find((x) => x.id === params.id && x.by === user.id);
    if (!s) throw new HttpError(404, 'That link is already off');
    state.shares = state.shares.filter((x) => x !== s);
    db.save();
    return { deleted: true };
  });

  // What the public page shows. Anyone may ask, so: a limit per address, and the same answer for a
  // link that never existed, ran out, was turned off, or whose owner can't share any more.
  route('GET', '/api/share/:token', { auth: 'none' }, ({ req, params }) => {
    if (!limiter.hit(`share-view:${clientIp(req)}`, 240, 60e3)) throw new HttpError(429, 'Slow down a little');
    const gone = () => new HttpError(404, 'This link doesn\'t work any more. Ask the person who sent it for a new one.');
    const s = /^[0-9a-f]{48}$/.test(params.token) ? state.shares.find((x) => x.token === params.token) : null;
    const owner = s && live(s) ? getUser(s.by) : null;
    if (!owner || !allowed(owner)) throw gone();
    const data = dataOf(s, owner);
    if (!data) throw gone();
    const now = Date.now();
    if (!s.lastViewed || now - s.lastViewed > 60e3) { s.views = (s.views || 0) + 1; s.lastViewed = now; db.save(); } // counted at most once a minute
    return { kind: s.kind, title: titleOf(s, owner), by: ownerName(owner), block: s.block || null, expires: s.expires, ...data };
  });

  // ---- admins: every link, and who may make them
  route('GET', '/api/admin/shares', { auth: 'admin' }, () => ({
    mode: mode(),
    links: state.shares.filter(live).sort((a, b) => b.created - a.created).map((s) => { const o = getUser(s.by); return o ? { ...view(s, o), url: undefined, owner: o.name, role: o.role } : null; }).filter(Boolean)
  }));
  route('PUT', '/api/admin/shares', { auth: 'admin' }, ({ user, body }) => {
    if (!MODES.includes(body.mode)) throw bad('Pick on, teachers or off');
    if (!state.school || typeof state.school !== 'object') state.school = { graduation: null, graduated: null };
    state.school.publicSharing = body.mode;
    db.save();
    return { mode: mode() };
  });
  route('DELETE', '/api/admin/shares/:id', { auth: 'admin' }, ({ user, params }) => {
    const s = state.shares.find((x) => x.id === params.id);
    if (!s) throw new HttpError(404, 'That link is already off');
    state.shares = state.shares.filter((x) => x !== s);
    db.save();
    return { deleted: true };
  });

  return {
    status: () => ({ shares: state.shares.filter(live).length }),
    exportData: () => ({}),
    importData() {},
    userData: (user) => ({ publicLinks: state.shares.filter((s) => s.by === user.id && live(s)).map((s) => ({ kind: s.kind, created: s.created, expires: s.expires, views: s.views || 0 })) }),
    maintain() { state.shares = state.shares.filter((s) => live(s) && getUser(s.by)); },
    forgetUser(id) { state.shares = state.shares.filter((s) => s.by !== id); }
  };
};
