'use strict';
// Lesson plans: a teacher writes, for each of their classes and school day, what the class is doing
// ("Poetry unit: read pp. 40-52", "Quiz on chapter 3"). Their students see it next to that class
// on Today and on the Calendar page (and in the classes calendar feed).
//
// A plan is { id, by: teacherId, block, name: the class name, date, title, text, objective, homework, assess, links,
// locked (stays on its day when plans are bumped), private (the teacher's eyes only: students never get it) }
// (the last four, and `agenda`: an ordered list of up to 8 steps, are optional: older plans have only text; assess is 'quiz' or 'test'; links are https
// addresses only, never uploads). A student sees it when
// they have a class in the same block with the teacher's last name as its teacher (from Google, or the
// last word of the teacher's display name), and the class name is that class's, typed any way that
// could be it ("Eng 10" for "English 10", not "English 11"); when two teachers share a last name the
// class name must match exactly.
// Plans are kept from two months back (then removed) to a year ahead. The total fits about a hundred
// teachers with six classes each planning two months back and a few weeks ahead, and stays well
// inside the 12 MB restore limit; each teacher's share is capped so one account can't use it all up
// (1,500 is more than six classes planned on every school day from two months back to a whole school
// year ahead, about 1,330).
const MAX_PLANS = 30000;
const MAX_PER_TEACHER = 1500;
const KEEP_DAYS = 60; // removed this long after their day

module.exports = function plans(app) {
  const { route, state, db, HttpError, bad, getUser, cleanText, randomId, limiter, today, cal, bell, semesters, isPlainObject, hasOwn, num, checkWords, isTeacher, approvedTeacher, reports } = app;
  if (!Array.isArray(state.plans)) state.plans = [];
  if (!Array.isArray(state.planTemplates)) state.planTemplates = [];
  if (!Array.isArray(state.planCourses)) state.planCourses = []; // a course: one teacher's sections that share lessons
  if (!Array.isArray(state.planLessons)) state.planLessons = []; // a course's shared lessons: { course, n, ...parts }
  if (!Array.isArray(state.planTrash)) state.planTrash = []; // plans deleted in the last three days: { ...plan, deletedAt }

  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  // what a plan can be for: a color block, or the teacher's advisory (on days that have one)
  const PLAN_BLOCKS = [...bell.BLOCK_KEYS, bell.ADVISORY];
  const lastName = (t) => bell.teacherKey(t.familyName) || bell.teacherKey(t.name);
  // how many teachers have each last name (two "Smith"s need the class name to tell them apart), and who
  // they are (`counts.teachers`: last name -> approved teachers)
  function lastNameCounts() {
    const n = new Map();
    n.teachers = new Map();
    for (const u of Object.values(state.users)) {
      if (!approvedTeacher(u) || u.archived) continue;
      const k = lastName(u);
      if (!k) continue;
      n.set(k, (n.get(k) || 0) + 1);
      n.teachers.set(k, [...(n.teachers.get(k) || []), u]);
    }
    return n;
  }
  // Does a student's teacher field ("Ms. Amy Wienke", "A. Wienke", "Wienke, Amy") name this teacher's
  // first name or first initial?
  function namesFirst(field, t) {
    const first = norm(t.givenName || String(t.name || '').split(/\s+/)[0]).split(' ')[0];
    if (!first) return false;
    const words = norm(field).split(' ');
    return words.includes(first) || words.includes(first[0]);
  }
  // other teachers with this last name who also have a class by this name in `block` (every advisory is
  // "Advisory"): then the class name can't tell the two apart
  const rivals = (teacher, block, className, counts) => (counts.teachers.get(lastName(teacher)) || [])
    .filter((o) => o.id !== teacher.id && isPlainObject(o.classes) && hasOwn(o.classes, block) && norm(o.classes[block].name) === norm(className));
  // How the student's class `c` (in `block`) relates to the teacher's class there named `name`:
  // 'yes' (it is theirs), 'unsure' (their last name and class name, but another teacher with that last
  // name has a class of that name there too, and the student's teacher field doesn't say which), or 'no'.
  // With one teacher of that last name a differently typed name still is theirs ("Eng 10" for "English
  // 10"), but not a clearly different class ("English 11" for "English 10": a student who put another
  // class in this color must not get this class's plans).
  function section(c, teacher, name, counts, block) {
    const k = lastName(teacher);
    if (!c || !k || bell.teacherKey(c.teacher) !== k) return 'no';
    if ((counts.get(k) || 0) <= 1) return norm(c.name) === norm(name) || bell.classNamesAlike(c.name, name) ? 'yes' : 'no';
    if (norm(c.name) !== norm(name)) return 'no';
    const others = rivals(teacher, block, name, counts);
    if (!others.length) return 'yes';
    const me = namesFirst(c.teacher, teacher), them = others.some((o) => namesFirst(c.teacher, o));
    return me && !them ? 'yes' : them && !me ? 'no' : 'unsure';
  }
  const sameSection = (c, teacher, name, counts, block) => section(c, teacher, name, counts, block) === 'yes';
  // Does the plan's class meet that day? { meets, period }: not on a day off (also one added after the
  // plan was written) or a day letter that skips that color. Before an admin sets the day letters (or on a custom
  // schedule with no hours) nobody can tell, so it counts as meeting (with no period).
  const dayOffOf = (by, date) => (state.planDaysOff || []).find((x) => x.by === by && x.date === date) || null;
  function meeting(p) {
    const info = cal.dayInfo(state.calendar, p.date);
    if (!info.schoolDay) return { meets: false, period: null };
    if (p.by && dayOffOf(p.by, p.date)) return { meets: false, period: null }; // the teacher's own day off (a sub, a field trip)
    if (!bell.classHoursKnown(info, state.calendar.customTypes, p.block)) return { meets: true, period: null };
    const period = bell.blockPeriod(info, p.block, state.calendar.customTypes);
    return { meets: !!period, period };
  }
  // does `user` (a student) have the class this plan is for, on a day it meets?
  function forStudent(user, p, counts) {
    const t = getUser(p.by);
    return !isTeacher(user) && approvedTeacher(t) && !t.archived && sameSection(hasOwn(user.classes, p.block) ? user.classes[p.block] : null, t, p.name, counts, p.block) && meeting(p).meets
      && reports.visible('plan', p.id, p.by, user); // hidden from students while reports are reviewed, like anything else
  }
  // "Skip this day" leaves this note for the teacher; it is not a plan, so students (and their feeds) never get it
  const SKIP_NOTE = 'No new lesson today';
  const isSkipNote = (p) => !!p && p.text === SKIP_NOTE && !p.title && !p.objective && !p.homework && !p.assess && !(p.links && p.links.length) && !(p.agenda && p.agenda.length);
  const visible = (user, p, counts) => (isTeacher(user) ? p.by === user.id : !isSkipNote(p) && !p.private && forStudent(user, p, counts));
  // `meets` (false: students don't see it) and the hour it meets in that day (null when unknown)
  const view = (p) => {
    const t = getUser(p.by);
    const { meets, period } = meeting(p);
    return { id: p.id, date: p.date, block: p.block, className: p.name, title: p.title || '', locked: !!p.locked, private: !!p.private, text: p.text || '', objective: p.objective || '', homework: p.homework || '', assess: p.assess || '', links: p.links || [], agenda: p.agenda || [], lesson: p.lesson || null, own: !!p.own, noLesson: !!p.noLesson, teacher: t ? t.name : 'Former teacher', updated: p.updated, meets, hour: period ? period.hour : null, hidden: reports.hidden('plan', p.id) };
  };
  // Students can report a plan they see (Admin → Review); three reports hide it from students until an
  // admin keeps or removes it. The teacher who wrote it still sees it, marked hidden.
  reports.register('plan', {
    locate(ref, user) {
      const p = typeof ref.id === 'string' ? state.plans.find((x) => x.id === ref.id) : null;
      if (!p || !(p.by === user.id || (!p.private && forStudent(user, p, lastNameCounts())))) return null;
      const t = getUser(p.by);
      return { id: p.id, ref: { id: p.id }, author: p.by, summary: `${p.name} (${t ? t.name : 'former teacher'}), ${p.date}: ${plain(p).replace(/\n/g, ' / ')}`, link: '/index.html' };
    },
    remove(ref) {
      const gone = state.plans.find((p) => p.id === ref.id);
      state.plans = state.plans.filter((p) => p.id !== ref.id);
      if (!gone) return;
      // removed for good: Undo and "Recently deleted" can't bring it (or an earlier copy of it) back
      const same = (p) => p.id === gone.id || (p.by === gone.by && JSON.stringify(partsOf(p)) === JSON.stringify(partsOf(gone)));
      state.planTrash = state.planTrash.filter((p) => !same(p));
      state.planUndo = (state.planUndo || []).filter((u) => u.by !== gone.by);
    },
    exists: (ref) => state.plans.some((p) => p.id === ref.id)
  });
  // ---- the structured part of a plan (all optional; older plans have only `text`)
  const ASSESS = ['quiz', 'test'];
  const MAX_LINKS = 3;
  const MAX_STEPS = 8;
  const cleanSteps = (v) => (Array.isArray(v) ? v : []).slice(0, MAX_STEPS).map((x) => cleanText(x, 120)).filter(Boolean);
  // a link a teacher attaches: https only, no sign-in details in it, a real host name (not an address
  // or "localhost"), so a student never taps something odd; null when it isn't one
  function planUrl(v) {
    const s = typeof v === 'string' ? v.trim() : '';
    if (!s || s.length > 300 || /\s/.test(s)) return null;
    let u;
    try { u = new URL(s); } catch { return null; }
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    const host = u.hostname;
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host) || /^[\d.]+$/.test(host) || /\.(local|internal|localhost|lan)$/i.test(host)) return null;
    return u.href;
  }
  const linkInput = (l) => (isPlainObject(l) ? l.url : l);
  const cleanLinks = (v) => (Array.isArray(v) ? v : []).slice(0, MAX_LINKS).map((l) => {
    const url = planUrl(linkInput(l));
    return url ? { url, label: cleanText(isPlainObject(l) ? l.label : '', 40) } : null;
  }).filter(Boolean);
  // each line cleaned on its own, so line breaks survive
  const cleanPlanText = (t) => (typeof t === 'string' ? t.split(/\r?\n/) : []).map((l) => cleanText(l, 600)).join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 600);
  // the fields of a plan as sent by the page; a missing field is left out (older pages send only text)
  function planFields(body) {
    const f = { text: cleanPlanText(body.text) };
    if (body.title !== undefined) f.title = cleanText(body.title, 100);
    if (body.locked !== undefined) f.locked = body.locked === true;
    if (body.private !== undefined) f.private = body.private === true;
    if (body.objective !== undefined) f.objective = cleanText(body.objective, 200);
    if (body.homework !== undefined) f.homework = cleanText(body.homework, 300);
    if (body.assess !== undefined) f.assess = ASSESS.includes(body.assess) ? body.assess : '';
    if (body.links !== undefined) {
      const given = (Array.isArray(body.links) ? body.links : []).slice(0, MAX_LINKS).filter((l) => linkInput(l));
      f.links = cleanLinks(body.links);
      if (f.links.length < given.length) throw bad('Links must be full https:// addresses (like https://example.com/page)');
    }
    if (body.agenda !== undefined) f.agenda = cleanSteps(body.agenda);
    checkWords([f.title, f.text, f.objective, f.homework, ...(f.agenda || []), ...(f.links || []).map((l) => l.label)].filter(Boolean).join('\n'));
    return f;
  }
  const isEmpty = (p) => !p.title && !p.text && !p.objective && !p.homework && !p.assess && !(p.links && p.links.length) && !(p.agenda && p.agenda.length);
  const okDate = (d, t) => cal.parseDate(d) !== null && d >= cal.addDays(t, -KEEP_DAYS) && d <= cal.addDays(t, 366);
  // the first line students see in a calendar title
  const headline = (p) => (p.title || p.objective || p.text || p.homework || (p.agenda && p.agenda[0]) || '').split('\n')[0];
  const ASSESS_LABEL = { quiz: 'Quiz', test: 'Test' };
  // the whole plan as plain text (calendar entries, reports)
  const plain = (p) => [
    p.title || '', p.assess ? `${ASSESS_LABEL[p.assess]} today` : '', p.objective ? `Goal: ${p.objective}` : '', p.text, ...(p.agenda || []).map((x, i) => `${i + 1}. ${x}`),
    p.homework ? `Homework: ${p.homework}` : '', ...(p.links || []).map((l) => `${l.label || 'Link'}: ${l.url}`)
  ].filter(Boolean).join('\n');

  // ?from=&to= (at most about three months): your plans (teachers) or your teachers' plans (students)
  route('GET', '/api/plans', { auth: 'user' }, ({ user, url }) => {
    const t = today();
    const from = cal.parseDate(url.searchParams.get('from')) !== null ? url.searchParams.get('from') : cal.addDays(t, -7);
    const to = cal.parseDate(url.searchParams.get('to')) !== null ? url.searchParams.get('to') : cal.addDays(t, 30);
    if (to < from || cal.parseDate(to) - cal.parseDate(from) > 100 * 86400e3) throw bad('Pick up to about three months');
    const counts = lastNameCounts();
    return state.plans.filter((p) => p.date >= from && p.date <= to && visible(user, p, counts))
      .sort((a, b) => a.date.localeCompare(b.date) || PLAN_BLOCKS.indexOf(a.block) - PLAN_BLOCKS.indexOf(b.block)).map(view)
      .map((v) => { if (isTeacher(user)) return v; const { lesson, own, noLesson, updated, locked, private: _p, ...rest } = v; return rest; }); // lesson numbers, flags and edit times are for the teacher
  });
  // A teacher's page for their students (teacher.html?t=<id>, the link a teacher posts in Google
  // Classroom): signed-in people only, and a student gets the plans only for the classes where they
  // list this teacher on My classes, exactly as on Today. Nothing here that Today doesn't already give.
  route('GET', '/api/plans/teacher/:id', { auth: 'user' }, ({ user, params }) => {
    const t = getUser(params.id);
    if (!t || !approvedTeacher(t) || t.archived) throw new HttpError(404, 'That teacher isn\'t on MHS Today');
    const day = today(), from = cal.addDays(day, -7), to = cal.addDays(day, 60);
    const counts = lastNameCounts();
    const self = user.id === t.id;
    const blocks = isTeacher(user) ? [] : PLAN_BLOCKS.filter((b) => hasOwn(t.classes, b) && hasOwn(user.classes, b) && sameSection(user.classes[b], t, t.classes[b].name, counts, b));
    const plans = state.plans.filter((p) => p.by === t.id && p.date >= from && p.date <= to && !p.private && !isSkipNote(p)
      && (self ? meeting(p).meets && hasOwn(t.classes, p.block) : forStudent(user, p, counts)))
      .sort((a, b) => a.date.localeCompare(b.date) || PLAN_BLOCKS.indexOf(a.block) - PLAN_BLOCKS.indexOf(b.block)).map(view)
      .map(({ lesson, own, noLesson, updated, locked, private: _p, ...rest }) => rest);
    return {
      teacher: { name: t.name, lastName: String(t.familyName || '').trim() || String(t.name || '').trim().split(/\s+/).pop() },
      self, listed: self || blocks.length > 0,
      classes: (self ? PLAN_BLOCKS.filter((b) => hasOwn(t.classes, b)) : blocks).map((b) => ({ block: b, name: self ? t.classes[b].name : user.classes[b].name })),
      today: day, plans
    };
  });
  // Who a teacher's plans reach, per class: how many students see them (the block with the teacher's
  // last name); and, to fix mismatches, how many have the class in that block with no teacher, and,
  // when another teacher shares the last name, what else students call the class. Counts only.
  // class names students typed are shown to the teacher (as suggestions): only ones that pass the word filter
  const passesFilter = (name) => { try { checkWords(name); return true; } catch { return false; } };
  route('GET', '/api/plans/reach', { auth: 'user' }, ({ user }) => {
    if (!isTeacher(user)) throw new HttpError(403, 'Only teachers have lesson plans');
    if (!approvedTeacher(user)) throw new HttpError(403, 'Your teacher account is waiting for an admin to approve it');
    const key = lastName(user);
    const counts = lastNameCounts();
    const out = {};
    for (const block of PLAN_BLOCKS.filter((b) => hasOwn(user.classes, b))) out[block] = { students: 0, noTeacher: 0, unsure: 0, other: Object.create(null), blocks: Object.create(null), renamed: Object.create(null), different: Object.create(null) }; // keyed by typed names: no prototype to trip over
    // the teacher's block for a class name (the first, when two sections share it)
    const blockOf = (name) => Object.keys(out).find((b) => b !== bell.ADVISORY && norm(user.classes[b].name) === norm(name));
    for (const u of Object.values(state.users)) {
      if (isTeacher(u) || u.archived || !isPlainObject(u.classes)) continue;
      // one of this teacher's classes (by name) put in another color: the student (or the teacher)
      // picked the wrong color, so that class's plans miss them
      for (const b of bell.BLOCK_KEYS) {
        const c = hasOwn(u.classes, b) ? u.classes[b] : null;
        if (!c || !key || bell.teacherKey(c.teacher) !== key) continue;
        if (hasOwn(user.classes, b) && norm(user.classes[b].name) === norm(c.name)) continue; // the right color
        const mine = blockOf(c.name);
        if (mine && mine !== b) out[mine].blocks[b] = (out[mine].blocks[b] || 0) + 1;
      }
      for (const block of Object.keys(out)) {
        const c = hasOwn(u.classes, block) ? u.classes[block] : null;
        if (!c) continue;
        const same = norm(c.name) === norm(user.classes[block].name), tk = bell.teacherKey(c.teacher);
        const fit = section(c, user, user.classes[block].name, counts, block);
        if (fit === 'unsure') out[block].unsure++;
        else if (fit === 'yes') {
          out[block].students++;
          // seen, under a name typed differently (one teacher with this last name: only a name that could
          // be this class counts, see section)
          if (!same && norm(c.name) && passesFilter(c.name)) { // (a name typed before the word filter ran is left out)
            const o = out[block].renamed[norm(c.name)] || (out[block].renamed[norm(c.name)] = { name: c.name, students: 0 });
            o.students++;
          }
        }
        else if (same && !tk) out[block].noTeacher++;
        else if (!same && tk && tk === key && norm(c.name) && passesFilter(c.name)) {
          // two teachers of this last name: the names must match (`other`: a rename fixes it); one: a
          // clearly different class in this color (`different`: often another of theirs, wrong color)
          const bucket = (counts.get(key) || 0) > 1 ? out[block].other : out[block].different;
          const o = bucket[norm(c.name)] || (bucket[norm(c.name)] = { name: c.name, students: 0 });
          o.students++;
        }
      }
    }
    const classes = {};
    for (const [block, r] of Object.entries(out)) {
      classes[block] = {
        students: r.students, noTeacher: r.noTeacher, unsure: r.unsure, otherNames: Object.values(r.other).sort((a, b) => b.students - a.students).slice(0, 3),
        otherBlocks: Object.entries(r.blocks).map(([b, students]) => ({ block: b, students })).sort((a, b) => b.students - a.students),
        // what else the students who see these plans call the class; `yours`: another of the teacher's classes
        namedDifferently: Object.values(r.renamed).sort((a, b) => b.students - a.students).slice(0, 3)
          .map((o) => ({ ...o, ...(blockOf(o.name) && blockOf(o.name) !== block ? { yours: blockOf(o.name) } : {}) })),
        // students with you in this color who call it a clearly different class, so they don't see these
        // plans; `yours`: the color where you teach a class of that name
        differentClass: Object.values(r.different).sort((a, b) => b.students - a.students).slice(0, 3)
          .map((o) => { const y = Object.keys(out).find((b) => b !== bell.ADVISORY && b !== block && bell.classNamesAlike(user.classes[b].name, o.name)); return { ...o, ...(y ? { yours: y } : {}) }; })
      };
    }
    const shown = user.familyName || String(user.name || '').split(/\s+/).filter((w) => !/\.$/.test(w)).pop() || '';
    return { lastName: key ? shown : '', firstName: user.givenName || '', classes };
  });
  // Rename one of the teacher's classes (to match what their students call it); their plans for it follow.
  route('PUT', '/api/plans/class-name', { auth: 'user' }, ({ user, body }) => {
    if (!isTeacher(user)) throw new HttpError(403, 'Only teachers have lesson plans');
    if (!approvedTeacher(user)) throw new HttpError(403, 'Your teacher account is waiting for an admin to approve it');
    const block = typeof body.block === 'string' && PLAN_BLOCKS.includes(body.block) && hasOwn(user.classes, body.block) ? body.block : null;
    if (!block) throw bad('Pick one of your classes');
    // the same budget as saving My Schedule (PUT /api/classes): a rename is a schedule change, and
    // trying many names would be a way to probe what students call their classes
    if (!limiter.hit(`classes:${user.id}`, 30, 3600e3)) throw new HttpError(429, 'You\'ve changed your classes a lot in the last hour. Try again later.');
    const name = cleanText(body.name, 60);
    if (!name) throw bad('Type a class name');
    checkWords(name);
    const old = user.classes[block].name;
    user.classes[block].name = name;
    for (const p of state.plans) if (p.by === user.id && p.block === block && norm(p.name) === norm(old)) p.name = name;
    db.save();
    return { block, name };
  });
  // A teacher sets the plan for one of their classes on one day; empty text removes it.
  route('PUT', '/api/plans', { auth: 'user' }, ({ user, body }) => {
    if (!isTeacher(user)) throw new HttpError(403, 'Only teachers add lesson plans');
    if (!approvedTeacher(user)) throw new HttpError(403, 'Your teacher account is waiting for an admin to approve it');
    const block = typeof body.block === 'string' && PLAN_BLOCKS.includes(body.block) && hasOwn(user.classes, body.block) ? body.block : null;
    if (!block) throw bad('Pick one of your classes');
    const date = typeof body.date === 'string' ? body.date : '';
    if (!okDate(date, today())) throw bad('Pick a day within the next year');
    const f = planFields(body), x = lessonInput(body);
    trashing = true; // a plan emptied here can be put back for three days (Recently deleted)
    let r;
    try { r = atomic(user, () => applyWithLesson(user, block, date, f, x), `${user.classes[block].name}, ${niceDay(date)}: plan edited`, `edit|${block}|${date}`); } finally { trashing = false; }
    db.save();
    return r.deleted ? { deleted: true } : view(r.plan);
  });

  // This teacher's plans, lessons and courses, copied (plans are changed in place), and put back.
  function snapshot(user) {
    const courseIds = new Set(state.planCourses.filter((c) => c.by === user.id).map((c) => c.id));
    return {
      courseIds,
      plans: state.plans.filter((p) => p.by === user.id).map((p) => structuredClone(p)),
      courses: state.planCourses.filter((c) => c.by === user.id).map((c) => structuredClone(c)),
      lessons: state.planLessons.filter((l) => courseIds.has(l.course)).map((l) => structuredClone(l))
    };
  }
  function restore(user, snap) {
    const now = new Set(state.planCourses.filter((c) => c.by === user.id).map((c) => c.id));
    state.plans = [...state.plans.filter((p) => p.by !== user.id), ...snap.plans];
    state.planCourses = [...state.planCourses.filter((c) => c.by !== user.id), ...snap.courses];
    state.planLessons = [...state.planLessons.filter((l) => !snap.courseIds.has(l.course) && !now.has(l.course)), ...snap.lessons];
  }
  // Runs `fn`; if it throws, this teacher's plans, lessons and courses go back exactly as they were,
  // so a request is all done or not at all. What it changed is kept as one step of the teacher's undo
  // history (state.planUndo, saved with everything else, so it survives a restart): for each plan,
  // course and lesson it touched, how that was before (null: it wasn't there). Undo takes the newest
  // step back; typing in one plan is one step, not one per save.
  if (!Array.isArray(state.planUndo)) state.planUndo = [];
  if (!Array.isArray(state.planDaysOff)) state.planDaysOff = [];
  const UNDO_DAYS = 14, MAX_UNDO = 50, MAX_UNDO_BYTES = 750e3, UNDO_MERGE_MS = 10 * 60e3;
  const lessonKey = (l) => `${l.course}|${l.n}`;
  function changed(before, after, idOf) {
    const out = {}, was = new Map(before.map((x) => [idOf(x), x])), now = new Map(after.map((x) => [idOf(x), x]));
    for (const [id, x] of was) if (!now.has(id) || JSON.stringify(now.get(id)) !== JSON.stringify(x)) out[id] = x;
    for (const id of now.keys()) if (!was.has(id)) out[id] = null;
    return out;
  }
  function atomic(user, fn, label, mergeKey) {
    const snap = snapshot(user);
    const trashWas = new Set(state.planTrash.map((p) => p.id));
    const offWas = state.planDaysOff.filter((x) => x.by === user.id).map((x) => ({ ...x }));
    let out;
    try { out = fn(); autoNumber(user); } catch (e) { restore(user, snap); state.planTrash = state.planTrash.filter((p) => p.by !== user.id || trashWas.has(p.id)); state.planDaysOff = [...state.planDaysOff.filter((x) => x.by !== user.id), ...offWas]; throw e; }
    const after = snapshot(user);
    const step = {
      id: randomId(), by: user.id, at: Date.now(), label: label || 'Plans changed', key: mergeKey || null,
      plans: changed(snap.plans, after.plans, (p) => p.id),
      courses: changed(snap.courses, after.courses, (c) => c.id),
      lessons: changed(snap.lessons, after.lessons, lessonKey),
      trash: state.planTrash.filter((p) => p.by === user.id && !trashWas.has(p.id)).map((p) => p.id),
      daysOff: JSON.stringify(offWas) === JSON.stringify(state.planDaysOff.filter((x) => x.by === user.id)) ? null : offWas
    };
    if (!Object.keys(step.plans).length && !Object.keys(step.courses).length && !Object.keys(step.lessons).length && !step.daysOff) return out;
    const mine = state.planUndo.filter((u) => u.by === user.id);
    const top = mine[mine.length - 1];
    if (top && mergeKey && top.key === mergeKey && step.at - top.at < UNDO_MERGE_MS && !step.daysOff && !top.daysOff) {
      // more typing in the same plan: one step, back to how it was before the first of it
      for (const part of ['plans', 'courses', 'lessons']) for (const [id, x] of Object.entries(step[part])) if (!hasOwn(top[part], id)) top[part][id] = x;
      top.trash.push(...step.trash); top.at = step.at; top.label = step.label;
    } else {
      state.planUndo.push(step);
      if (mine.length + 1 > MAX_UNDO) { const drop = new Set(mine.slice(0, mine.length + 1 - MAX_UNDO)); state.planUndo = state.planUndo.filter((u) => !drop.has(u)); }
    }
    // the history also has a size: the oldest steps go first (the newest always stays)
    const kept = state.planUndo.filter((u) => u.by === user.id);
    let bytes = kept.reduce((n, u) => n + (u.size = u.size && u !== kept[kept.length - 1] ? u.size : JSON.stringify(u).length), 0);
    const drop = new Set();
    for (const u of kept.slice(0, -1)) { if (bytes <= MAX_UNDO_BYTES) break; drop.add(u); bytes -= u.size; }
    if (drop.size) state.planUndo = state.planUndo.filter((u) => !drop.has(u));
    return out;
  }
  // The big moves (bump, clear a day, move or copy by dragging) also say what Undo would take back.
  function undoable(user, label, fn) {
    const out = atomic(user, fn, label);
    return { ...out, undo: label };
  }
  const undoSteps = (user) => state.planUndo.filter((u) => u.by === user.id);
  function undoOne(user) {
    const mine = undoSteps(user), u = mine[mine.length - 1];
    if (!u) throw new HttpError(409, 'There is nothing to undo');
    state.planUndo = state.planUndo.filter((x) => x !== u);
    const ids = new Set(Object.keys(u.plans));
    const back = Object.values(u.plans).filter((p) => p && hasOwn(user.classes, p.block)); // (a class dropped since then stays gone)
    const taken = new Set(back.map((p) => `${p.block}|${p.date}`));
    state.plans = [...state.plans.filter((p) => !(p.by === user.id && (ids.has(p.id) || taken.has(`${p.block}|${p.date}`)))), ...back.map((p) => ({ ...structuredClone(p), name: user.classes[p.block].name }))]; // (under the class's name now, if it was renamed since)
    const cids = new Set(Object.keys(u.courses));
    state.planCourses = [...state.planCourses.filter((c) => !(c.by === user.id && cids.has(c.id))), ...Object.values(u.courses).filter(Boolean).map((c) => structuredClone(c))];
    const own = new Set([...state.planCourses.filter((c) => c.by === user.id).map((c) => c.id), ...cids]);
    const lids = new Set(Object.keys(u.lessons));
    state.planLessons = [...state.planLessons.filter((l) => !(own.has(l.course) && lids.has(lessonKey(l)))), ...Object.values(u.lessons).filter(Boolean).map((l) => structuredClone(l))];
    const tr = new Set(u.trash); // what it had deleted is back, so not "deleted"
    state.planTrash = state.planTrash.filter((p) => !(p.by === user.id && tr.has(p.id)));
    if (u.daysOff) state.planDaysOff = [...state.planDaysOff.filter((x) => x.by !== user.id), ...u.daysOff];
    autoNumber(user);
    return u;
  }
  let trashing = false; // set while a request's deletions should go to Recently deleted
  // Saves (or, when nothing is left in it, removes) one plan. A field the page didn't send keeps its
  // value, so an older page that sends only `text` doesn't wipe a plan's other parts.
  function applyPlan(user, block, date, f) {
    const i = state.plans.findIndex((p) => p.by === user.id && p.block === block && p.date === date);
    if (isEmpty({ ...(i >= 0 ? state.plans[i] : {}), ...f })) {
      if (i >= 0) { if (trashing) toTrash(state.plans[i]); state.plans.splice(i, 1); }
      return { deleted: true };
    }
    const name = user.classes[block].name;
    if (i >= 0) { Object.assign(state.plans[i], f, { name, updated: Date.now() }); return { plan: state.plans[i] }; }
    if (state.plans.reduce((n, p) => n + (p.by === user.id), 0) >= MAX_PER_TEACHER) throw bad(`You have ${MAX_PER_TEACHER} lesson plans saved, the most one teacher can have. Clear some you don't need (plans go away by themselves two months after their day).`);
    if (state.plans.length >= MAX_PLANS) throw bad('There are too many lesson plans on MHS Today right now. Tell an admin.');
    const plan = { id: randomId(), by: user.id, block, name, date, text: '', updated: Date.now(), ...f };
    state.plans.push(plan);
    return { plan };
  }


  // ---- course lessons: a teacher with several sections of one course links them; each plan can then be
  // "Lesson n" of the course, and every section on that lesson shows the same content (goal, activity,
  // homework, links, quiz or test). A plan's `lesson` is its place in its own section's order of meeting
  // days (so sections that skip different days still count their own); the shared content is kept in the
  // course's lesson `n`. A plan with `own: true` keeps its own version ("only this class") until put back.
  // Plans stay ordinary plans: students and feeds see them exactly as before.
  const MAX_COURSES = 12, MAX_LESSON = 400;
  const courseOf = (uid, block) => state.planCourses.find((c) => c.by === uid && c.blocks.includes(block));
  const cardOf = (cid, n) => state.planLessons.find((l) => l.course === cid && l.n === n);
  const partsOf = (p) => ({ title: (p && p.title) || '', text: (p && p.text) || '', objective: (p && p.objective) || '', homework: (p && p.homework) || '', assess: (p && p.assess) || '', links: ((p && p.links) || []).map((l) => ({ ...l })), agenda: [...((p && p.agenda) || [])] });
  const findPlan = (uid, block, date) => state.plans.find((p) => p.by === uid && p.block === block && p.date === date);

  // Linked sections follow the lessons by themselves: for each section, in its own order of meeting days
  // (from the course's first day), lesson n goes on the next day with no plan, after the day of its
  // lesson n - 1. A day that already has an ordinary plan (no lesson) is a day without a lesson, so it is
  // passed over; an empty lesson keeps its day free. Only lessons that have content make plans, and only
  // from 60 days back to a year ahead. Runs whenever a lesson is written, moved, inserted or skipped.
  function fillCourse(user, course) {
    const t = today(), hi = cal.addDays(t, 366), lo = cal.addDays(t, -KEEP_DAYS);
    const top = state.planLessons.reduce((m, l) => (l.course === course.id ? Math.max(m, l.n) : m), 0);
    if (!top) return;
    for (const block of course.blocks) {
      if (!hasOwn(user.classes, block)) continue;
      const mine = state.plans.filter((p) => p.by === user.id && p.block === block);
      let cursor = cal.addDays(course.start || t, -1);
      for (let n = 1; n <= top; n++) {
        const have = mine.find((p) => p.lesson === n);
        if (have) { if (have.date > cursor) cursor = have.date; continue; }
        let d = cal.addDays(cursor, 1), found = null;
        for (let i = 0; i < 500 && d <= hi; i++, d = cal.addDays(d, 1)) {
          if (!meeting({ by: user.id, date: d, block }).meets || mine.some((p) => p.date === d)) continue;
          found = d; break;
        }
        if (!found) break;
        cursor = found;
        const card = cardOf(course.id, n);
        if (!card || isEmpty(card) || found < lo) continue;
        if (state.plans.reduce((k, p) => k + (p.by === user.id), 0) >= MAX_PER_TEACHER || state.plans.length >= MAX_PLANS) return;
        const plan = { id: randomId(), by: user.id, block, name: user.classes[block].name, date: found, ...partsOf(card), lesson: n, updated: Date.now() };
        state.plans.push(plan); mine.push(plan);
      }
    }
  }
  function setCard(course, n, parts) {
    let c = cardOf(course.id, n);
    if (!c) {
      if (state.planLessons.reduce((k, l) => k + (l.course === course.id), 0) >= MAX_LESSON) throw bad(`A course can have ${MAX_LESSON} lessons`);
      c = { course: course.id, n };
      state.planLessons.push(c);
    }
    Object.assign(c, partsOf(parts), { updated: Date.now() });
  }
  // put lesson n's shared content into the course's plans on it (not the ones kept as "only this class")
  function refreshLesson(user, course, n, except) {
    const c = cardOf(course.id, n);
    const parts = partsOf(c);
    for (const p of state.plans.slice()) {
      if (p.by !== user.id || p.lesson !== n || p.own || !course.blocks.includes(p.block) || p === except) continue;
      if (isEmpty(parts)) state.plans.splice(state.plans.indexOf(p), 1); else Object.assign(p, parts, { updated: Date.now() });
    }
  }
  const refreshAll = (user, course) => {
    const ns = new Set([...state.planLessons.filter((l) => l.course === course.id).map((l) => l.n), ...state.plans.filter((p) => p.by === user.id && p.lesson && course.blocks.includes(p.block)).map((p) => p.lesson)]);
    for (const n of ns) refreshLesson(user, course, n);
  };
  // ---- automatic lesson numbers: a class that is not linked into a course counts its own. Its plans
  // are Lesson 1, 2, 3… in date order within a term (semester 1, semester 2, after the year ends: the
  // admin's semester dates), not counting a "no new lesson" note, a plan marked "Not a lesson"
  // (`noLesson`), or a plan on a day the class doesn't meet. The number is worked out again after
  // every change (so a bump, a move, an insert or a delete renumbers what follows), and kept on the
  // plan as `lesson` like a course's. Plans are removed two months after their day; state.planCounts
  // remembers the highest number removed per class and term, so the ones left keep their numbers.
  if (!isPlainObject(state.planCounts)) state.planCounts = {};
  // The term a day belongs to, as "2026/S1" (the school year that starts in August 2026, semester 1).
  // It doesn't hold the semester dates themselves, so a corrected or re-worked-out first day of semester 2
  // keeps the counts, and next fall is a new term even before an admin enters next year's dates
  // (semester 2 is then taken to start on the same day of the year).
  function termOf(date) {
    const year = (d) => Number(d.slice(0, 4)) - (d.slice(5, 7) < '08' ? 1 : 0); // the school year a day is in
    const sy = year(date);
    const sem = semesters ? semesters() : {};
    if (!sem.semester2) return `${sy}/S1`;
    const md = sem.semester2.slice(5);
    const start2 = year(sem.semester2) === sy ? sem.semester2 : `${md < '08' ? sy + 1 : sy}-${md}`;
    if (date < start2) return `${sy}/S1`;
    if (sem.semester2End && year(sem.semester2End) === sy && date > sem.semester2End) return `${sy}/after`;
    return `${sy}/S2`;
  }
  // counts remembered under the first way of naming terms (the semester's date, or nothing) belong to the
  // term of the plans that were being removed then
  for (const v of Object.values(state.planCounts)) if (isPlainObject(v) && !/^\d{4}\/(S1|S2|after)$/.test(v.term)) v.term = termOf(cal.addDays(today(), -KEEP_DAYS));
  const isLesson = (p) => !p.noLesson && !isSkipNote(p) && meeting(p).meets;
  function autoNumber(user) {
    for (const block of PLAN_BLOCKS) {
      if (!hasOwn(user.classes, block) || courseOf(user.id, block)) continue;
      const seen = new Map(); // term -> lessons so far
      const gone = state.planCounts[`${user.id}|${block}`];
      for (const p of state.plans.filter((x) => x.by === user.id && x.block === block).sort((a, b) => a.date.localeCompare(b.date))) {
        delete p.own;
        if (!isLesson(p)) { delete p.lesson; continue; }
        const term = termOf(p.date);
        const n = (seen.has(term) ? seen.get(term) : (gone && gone.term === term ? gone.n : 0)) + 1;
        seen.set(term, n);
        p.lesson = Math.min(n, 9999);
      }
    }
  }
  // { lesson, own, useMine } from a request: undefined when it didn't say
  function lessonInput(body) {
    const out = {};
    if (body.lesson !== undefined) {
      if (body.lesson !== null && !(Number.isInteger(body.lesson) && body.lesson >= 1 && body.lesson <= MAX_LESSON)) throw bad(`Lesson numbers go from 1 to ${MAX_LESSON}`);
      out.lesson = body.lesson;
    }
    if (body.own !== undefined) out.own = body.own === true;
    if (body.noLesson !== undefined) out.noLesson = body.noLesson === true;
    if (body.useMine === true) out.useMine = true;
    return out;
  }
  // applyPlan, aware of lessons. Editing a plan that is a shared lesson updates the lesson (and so every
  // section on it); `own` keeps this one alone; a lesson number taken from another section brings its content.
  function applyWithLesson(user, block, date, f, x) {
    const course = courseOf(user.id, block);
    const cur = findPlan(user.id, block, date);
    if (!course) { // numbered automatically (autoNumber); only "Not a lesson" is the teacher's to say
      if (x.own) throw bad('Link this class with its other sections first (Lessons)');
      const r = applyPlan(user, block, date, f);
      if (r.plan && x.noLesson !== undefined) { if (x.noLesson) r.plan.noLesson = true; else delete r.plan.noLesson; }
      return r;
    }
    const had = cur && cur.lesson ? cur.lesson : null;
    let n = x.lesson === undefined ? had : x.lesson;
    let auto = false;
    if (x.lesson === undefined && !cur && !isEmpty({ ...f })) { // a new plan on a linked class is its next lesson (unless sent as "not a lesson")
      const before = state.plans.filter((p) => p.by === user.id && p.block === block && p.lesson);
      const next = 1 + before.filter((p) => p.date < date).reduce((m, p) => Math.max(m, p.lesson), 0);
      if (next <= MAX_LESSON && !before.some((p) => p.date > date && p.lesson <= next)) { n = next; auto = true; }
    }
    if (n === null) { // not a lesson (any more)
      const r = applyPlan(user, block, date, f);
      if (r.plan) { delete r.plan.lesson; delete r.plan.own; delete r.plan.noLesson; }
      return r;
    }
    // a private plan is this section's own: it never becomes the lesson the other sections show
    const own = (x.own === undefined ? !!(cur && cur.own) : x.own) || (f.private === undefined ? !!(cur && cur.private) : f.private === true);
    const card = cardOf(course.id, n);
    let parts = { ...partsOf(cur), ...f };
    const assigning = n !== had;
    if (assigning && state.plans.some((p) => p.by === user.id && p.block === block && p.lesson === n && p !== cur)) throw bad(`Another day of this class already is Lesson ${n}`);
    if (!own && card && ((assigning && !x.useMine && !auto) || (cur && cur.own && x.own === false))) parts = partsOf(card); // takes the shared lesson
    if (isEmpty(parts)) { // taking a day out: only this day's plan goes, the lesson stays for the others
      if (assigning) throw bad('Write something for this lesson first');
      return applyPlan(user, block, date, parts);
    }
    const r = applyPlan(user, block, date, parts);
    r.plan.lesson = n;
    if (own) r.plan.own = true; else delete r.plan.own;
    if (!own) { setCard(course, n, parts); refreshLesson(user, course, n, r.plan); }
    fillCourse(user, course);
    return r;
  }
  const courseView = (c) => ({
    id: c.id, name: c.name, blocks: c.blocks.slice(), start: c.start || null,
    lessons: state.planLessons.filter((l) => l.course === c.id).sort((a, b) => a.n - b.n).map((l) => ({ n: l.n, title: headline(l), ...partsOf(l) }))
  });
  const teacherOnly = (user) => {
    if (!isTeacher(user)) throw new HttpError(403, 'Only teachers have lesson plans');
    if (!approvedTeacher(user)) throw new HttpError(403, 'Your teacher account is waiting for an admin to approve it');
  };
  const mineCourse = (user, id) => { const c = state.planCourses.find((x) => x.id === id && x.by === user.id); if (!c) throw new HttpError(404, 'Not found'); return c; };
  route('GET', '/api/plans/courses', { auth: 'user' }, ({ user }) => {
    if (!isTeacher(user)) throw new HttpError(403, 'Only teachers have lesson plans');
    return state.planCourses.filter((c) => c.by === user.id).map(courseView);
  });
  // { name, blocks: [2 to 6 of your classes] }, and `id` to change one you made
  route('POST', '/api/plans/courses', { auth: 'user' }, ({ user, body }) => {
    teacherOnly(user);
    const name = cleanText(body.name, 60);
    if (!name) throw bad('Give the course a name');
    checkWords(name);
    const blocks = [...new Set(Array.isArray(body.blocks) ? body.blocks : [])];
    if (blocks.length < 2 || blocks.length > bell.BLOCK_KEYS.length || blocks.some((b) => typeof b !== 'string' || !bell.BLOCK_KEYS.includes(b) || !hasOwn(user.classes, b))) throw bad('Pick two or more of your classes');
    const edit = typeof body.id === 'string' ? mineCourse(user, body.id) : null;
    for (const b of blocks) { const o = courseOf(user.id, b); if (o && o !== edit) throw bad(`${user.classes[b].name} is already in the course "${o.name}"`); }
    if (!edit && state.planCourses.filter((c) => c.by === user.id).length >= MAX_COURSES) throw bad(`You have ${MAX_COURSES} courses, the most one teacher can have`);
    if (!limiter.hit(`plan-course:${user.id}`, 60, 3600e3)) throw new HttpError(429, 'Slow down a little');
    const start = body.start === undefined || body.start === '' ? (edit && edit.start) || today() : body.start;
    if (typeof start !== 'string' || !okDate(start, today())) throw bad('Pick the day the first lesson is on or after');
    const c = edit || { id: randomId(), by: user.id };
    atomic(user, () => {
      if (edit) for (const p of state.plans) if (p.by === user.id && p.lesson && edit.blocks.includes(p.block) && !blocks.includes(p.block)) { delete p.lesson; delete p.own; } // left the course: keeps its content
      const joined = blocks.filter((b) => !edit || !edit.blocks.includes(b)); // their automatic numbers go: the course counts from here
      for (const p of state.plans) if (p.by === user.id && joined.includes(p.block)) { delete p.lesson; delete p.own; delete p.noLesson; }
      Object.assign(c, { name, blocks, start });
      if (!edit) state.planCourses.push(c);
      fillCourse(user, c);
    }, `Sections of ${name} ${edit ? 'changed' : 'linked'}`);
    db.save();
    return courseView(c);
  });
  route('DELETE', '/api/plans/courses/:id', { auth: 'user' }, ({ user, params }) => {
    const c = mineCourse(user, params.id);
    atomic(user, () => {
      for (const p of state.plans) if (p.by === user.id && p.lesson && c.blocks.includes(p.block)) { delete p.lesson; delete p.own; }
      state.planLessons = state.planLessons.filter((l) => l.course !== c.id);
      state.planCourses.splice(state.planCourses.indexOf(c), 1);
    }, `Sections of ${c.name} unlinked`);
    db.save();
    return { deleted: true };
  });
  // What a class's next empty day gets: the lesson after the last one it has had before that day, and
  // that lesson's shared content when another section already wrote it.
  route('GET', '/api/plans/lessons/next', { auth: 'user' }, ({ user, url }) => {
    teacherOnly(user);
    const block = url.searchParams.get('block'), date = url.searchParams.get('date');
    const course = courseOf(user.id, block);
    if (!course || cal.parseDate(date) === null) return { course: null };
    const n = 1 + state.plans.filter((p) => p.by === user.id && p.block === block && p.lesson && p.date < date).reduce((m, p) => Math.max(m, p.lesson), 0);
    const card = n <= MAX_LESSON ? cardOf(course.id, n) : null;
    return { course: course.id, n: Math.min(n, MAX_LESSON), lesson: card ? partsOf(card) : null };
  });
  // Put a new lesson at n for the whole course: later lessons are renumbered (n becomes n + 1...), and
  // each section's days keep their numbers, so they now show what comes next.
  route('POST', '/api/plans/lessons/insert', { auth: 'user' }, ({ user, body }) => {
    teacherOnly(user);
    const course = mineCourse(user, body.course);
    if (!Number.isInteger(body.n) || body.n < 1 || body.n > MAX_LESSON) throw bad('Pick a lesson number');
    const cards = state.planLessons.filter((l) => l.course === course.id && l.n >= body.n);
    if (cards.some((l) => l.n + 1 > MAX_LESSON)) throw bad(`A course can have ${MAX_LESSON} lessons`);
    // `parts` puts content in the new lesson (how Undo of a delete brings the lesson back)
    const parts = isPlainObject(body.parts) ? planFields({ objective: '', homework: '', assess: '', links: [], agenda: [], ...body.parts }) : null;
    atomic(user, () => {
      for (const l of cards) l.n++;
      if (parts && !isEmpty(parts)) setCard(course, body.n, parts);
      refreshAll(user, course); fillCourse(user, course);
    }, `${course.name}: lesson ${body.n} added`);
    db.save();
    return courseView(course);
  });
  // Delete lesson n for the whole course: later lessons are renumbered (n + 1 becomes n...), each section's
  // days keep their numbers so they show what comes next, and the last days that have no lesson any more
  // are cleared. A class's "only this class" version on that day is kept as an ordinary plan.
  route('POST', '/api/plans/lessons/delete', { auth: 'user' }, ({ user, body }) => {
    teacherOnly(user);
    const course = mineCourse(user, body.course);
    if (!Number.isInteger(body.n) || body.n < 1 || body.n > MAX_LESSON) throw bad('Pick a lesson number');
    const card = cardOf(course.id, body.n);
    const removed = card ? partsOf(card) : null;
    atomic(user, () => {
      state.planLessons = state.planLessons.filter((l) => l !== card);
      for (const l of state.planLessons) if (l.course === course.id && l.n > body.n) l.n--;
      for (const p of state.plans) if (p.by === user.id && p.own && p.lesson === body.n && course.blocks.includes(p.block)) { delete p.lesson; delete p.own; }
      refreshAll(user, course); fillCourse(user, course);
    }, `${course.name}: lesson ${body.n} deleted`);
    db.save();
    return { ...courseView(course), removed };
  });
  // Move lesson `from` to place `to`; the ones between shift by one. Days keep their numbers.
  route('POST', '/api/plans/lessons/reorder', { auth: 'user' }, ({ user, body }) => {
    teacherOnly(user);
    const course = mineCourse(user, body.course);
    for (const k of [body.from, body.to]) if (!Number.isInteger(k) || k < 1 || k > MAX_LESSON) throw bad('Pick lesson numbers');
    const mine = state.planLessons.filter((l) => l.course === course.id);
    const top = Math.max(body.from, body.to, ...mine.map((l) => l.n));
    const slots = Array.from({ length: top }, (_, i) => mine.find((l) => l.n === i + 1) || null);
    atomic(user, () => {
      const [moved] = slots.splice(body.from - 1, 1);
      slots.splice(body.to - 1, 0, moved);
      slots.forEach((l, i) => { if (l) l.n = i + 1; });
      refreshAll(user, course);
      fillCourse(user, course);
    }, `${course.name}: lesson ${body.from} moved`);
    db.save();
    return courseView(course);
  });
  // "No new lesson on this day" for one section (an assembly, a field trip): the day becomes an ordinary
  // plan, and that section's later days count one lesson back, so it picks up where it left off.
  function skipLesson(user, course, block, date) {
    const cur = findPlan(user.id, block, date);
    if (cur && cur.lesson) { Object.assign(cur, partsOf({ text: SKIP_NOTE }), { updated: Date.now() }); delete cur.lesson; delete cur.own; }
    else if (!cur) applyPlan(user, block, date, { text: SKIP_NOTE });
    const later = state.plans.filter((p) => p.by === user.id && p.block === block && p.lesson && p.date > date).sort((a, b) => a.date.localeCompare(b.date));
    for (const p of later) {
      p.lesson--;
      if (p.lesson < 1) { delete p.lesson; delete p.own; continue; }
      const c = cardOf(course.id, p.lesson);
      if (!p.own && c) Object.assign(p, partsOf(c), { updated: Date.now() });
    }
    fillCourse(user, course);
    return later;
  }
  route('POST', '/api/plans/lessons/skip', { auth: 'user' }, ({ user, body }) => {
    teacherOnly(user);
    const block = typeof body.block === 'string' && hasOwn(user.classes, body.block) ? body.block : null;
    if (!block || !PLAN_BLOCKS.includes(block)) throw bad('Pick one of your classes');
    const course = courseOf(user.id, block);
    if (typeof body.date !== 'string' || !okDate(body.date, today())) throw bad('Pick a day within the next year');
    const date = body.date;
    // a class on its own: that day's plan and the later ones move one class day on, and the day gets the note
    const moved = atomic(user, () => {
      if (course) return skipLesson(user, course, block, date).length;
      if (!meetsOn(user, block, date)) throw bad(`${user.classes[block].name} does not meet on that day`);
      const n = bumpForward(user, block, date);
      if (!findPlan(user.id, block, date)) applyPlan(user, block, date, { text: SKIP_NOTE });
      return n;
    }, `${user.classes[block].name}: no new lesson on ${niceDay(date)}`);
    db.save();
    return { moved };
  });

  // ---- bumping: a lost day (a snow day, an assembly) pushes that day's plans to the class's next
  // meeting and everything after along with them; a day got back pulls them in again. A class's "days"
  // are the days it meets (the day letter, days off, exam and other special schedules all counted), so a
  // plan never lands on a day its students wouldn't see it. Locked plans stay where they are and the
  // others go around them. Linked sections count lessons instead of dates, so there a bump is "no new
  // lesson that day" (and back again).
  const meetsOn = (user, block, date) => meeting({ by: user.id, block, date }).meets;
  const mine = (user, block) => state.plans.filter((p) => p.by === user.id && p.block === block);
  // the class's meeting days from `from` on that no locked plan holds, in order (up to a year ahead)
  function openDays(user, block, from) {
    const end = cal.addDays(today(), 366);
    const locked = new Set(mine(user, block).filter((p) => p.locked).map((p) => p.date));
    const out = [];
    for (let d = from, n = 0; d <= end && n < 800; d = cal.addDays(d, 1), n++) if (meetsOn(user, block, d) && !locked.has(d)) out.push(d);
    return out;
  }
  // -> how many plans moved
  function bumpForward(user, block, date) {
    const course = courseOf(user.id, block);
    const cur = findPlan(user.id, block, date);
    // a plan locked to this very day stays, so there is no room to make: the later plans stay too
    // (moving them would only leave an empty class day behind the locked one)
    if (cur && cur.locked) return 0;
    if (course && cur && cur.lesson) return skipLesson(user, course, block, date).length + 1;
    const days = openDays(user, block, date);
    const moving = mine(user, block).filter((p) => p.date >= date && !p.locked).sort((a, b) => a.date.localeCompare(b.date));
    let last = '';
    for (const p of moving) {
      const to = days.find((d) => d > p.date && d > last);
      if (!to) throw bad(`There are no more class days within a year to move ${user.classes[block].name}'s plans to, so nothing was changed`);
      last = to;
      p.to = to;
    }
    // (a linked course's lessons move along with the rest, so no day ends up holding two plans)
    for (const p of moving) { p.date = p.to; delete p.to; p.updated = Date.now(); }
    if (course) fillCourse(user, course);
    return moving.length;
  }
  function bumpBack(user, block, date) {
    const course = courseOf(user.id, block);
    const at = findPlan(user.id, block, date);
    if (at && isSkipNote(at)) state.plans.splice(state.plans.indexOf(at), 1); // "no new lesson" taken back
    else if (at) throw bad(`${user.classes[block].name} still has a plan on that day: clear or move it first`);
    const days = openDays(user, block, date);
    let last = '', n = 0;
    const moving = mine(user, block).filter((p) => p.date > date && !p.locked).sort((a, b) => a.date.localeCompare(b.date));
    for (const p of moving) {
      const before = days.filter((d) => d < p.date && d > last);
      const to = before.length ? before[before.length - 1] : null; // one class day earlier, never onto the plan before it
      if (to) { p.date = to; p.updated = Date.now(); n++; }
      last = p.date;
    }
    if (course) fillCourse(user, course);
    return n;
  }
  const planBlocksOf = (user) => PLAN_BLOCKS.filter((b) => hasOwn(user.classes, b));
  const oneBlock = (user, v) => (typeof v === 'string' && PLAN_BLOCKS.includes(v) && hasOwn(user.classes, v) ? v : null);
  const dayOrThrow = (v) => { if (typeof v !== 'string' || !okDate(v, today())) throw bad('Pick a day within the next year'); return v; };
  const niceDay = (d) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(cal.parseDate(d)));
  // { date, block? (one class; all of them without it), dir: 'forward' | 'back' }
  route('POST', '/api/plans/bump', { auth: 'user' }, ({ user, body }) => {
    teacherOnly(user);
    const date = dayOrThrow(body.date);
    const dir = body.dir === 'back' ? 'back' : 'forward';
    const only = body.block === undefined || body.block === null ? null : oneBlock(user, body.block);
    if (body.block != null && !only) throw bad('Pick one of your classes');
    if (!limiter.hit(`plans-bulk:${user.id}`, 60, 3600e3)) throw new HttpError(429, 'You\'ve moved plans a lot in the last hour. Try again later.');
    const blocks = only ? [only] : planBlocksOf(user);
    const label = `${only ? `${user.classes[only].name}: plans` : 'Plans'} from ${niceDay(date)} bumped ${dir === 'back' ? 'back' : 'forward'}`;
    const r = undoable(user, label, () => {
      let moved = 0;
      for (const b of blocks) {
        const here = findPlan(user.id, b, date);
        // a whole day: the classes that lost it (they meet then, or have a plan stranded on it)
        if (!only && !here && !meetsOn(user, b, date)) continue;
        if (dir === 'forward' && only && here && here.locked) throw bad(`${user.classes[b].name}'s plan on ${niceDay(date)} is locked to that day, so there is nothing to bump. Unlock it first.`);
        if (dir === 'forward') moved += bumpForward(user, b, date);
        else if (only || !here || isSkipNote(here)) moved += bumpBack(user, b, date); // (one class with a plan still there: says why it can't)
      }
      return { moved };
    });
    db.save();
    return r;
  });
  // Clear a day: every plan on it goes (to Recently deleted), locked ones stay; { bumpBack: true } then
  // pulls each class's later plans back one class day to close the gap.
  route('POST', '/api/plans/clear-day', { auth: 'user' }, ({ user, body }) => {
    teacherOnly(user);
    const date = dayOrThrow(body.date);
    if (!limiter.hit(`plans-bulk:${user.id}`, 60, 3600e3)) throw new HttpError(429, 'You\'ve moved plans a lot in the last hour. Try again later.');
    const r = undoable(user, `${niceDay(date)} cleared`, () => {
      let cleared = 0, moved = 0;
      for (const b of planBlocksOf(user)) {
        const p = findPlan(user.id, b, date);
        if (p && p.locked) continue;
        if (p) { toTrash(p); state.plans.splice(state.plans.indexOf(p), 1); cleared++; const c = courseOf(user.id, b); if (c) fillCourse(user, c); }
        if (body.bumpBack === true && !findPlan(user.id, b, date)) moved += bumpBack(user, b, date);
      }
      return { cleared, moved };
    });
    db.save();
    return r;
  });
  // Drag a plan onto another day or class: { from: { date, block }, to: { date, block }, mode: 'move' | 'copy',
  // bump: 'forward' (make room: the plan there and the class's later ones move along) | 'back' (after a
  // move one day earlier: the class's later plans follow) | null (replace what's there) }
  route('POST', '/api/plans/move', { auth: 'user' }, ({ user, body }) => {
    teacherOnly(user);
    const from = isPlainObject(body.from) ? body.from : {}, to = isPlainObject(body.to) ? body.to : {};
    const fb = oneBlock(user, from.block), tb = oneBlock(user, to.block);
    if (!fb || !tb) throw bad('Pick one of your classes');
    const fd = dayOrThrow(from.date), td = dayOrThrow(to.date);
    if (fb === tb && fd === td) throw bad('That is where it already is');
    const copy = body.mode === 'copy';
    const bump = body.bump === 'forward' || body.bump === 'back' ? body.bump : null;
    if (!limiter.hit(`plans-bulk:${user.id}`, 60, 3600e3)) throw new HttpError(429, 'You\'ve moved plans a lot in the last hour. Try again later.');
    const src = findPlan(user.id, fb, fd);
    if (!src) throw new HttpError(404, 'That plan is gone');
    const there = findPlan(user.id, tb, td);
    if (there && there.locked && bump !== 'forward') throw bad('The plan on that day is locked to it. Unlock it first, or bump instead of replacing.');
    const r = undoable(user, `${src.name} plan ${copy ? 'copied' : 'moved'} to ${niceDay(td)}`, () => {
      const parts = { ...partsOf(src), private: !!src.private, ...(copy ? {} : { locked: !!src.locked }) };
      if (!copy) { state.plans.splice(state.plans.indexOf(src), 1); const c = courseOf(user.id, fb); if (c) fillCourse(user, c); }
      if (bump === 'forward' && findPlan(user.id, tb, td)) bumpForward(user, tb, td);
      const landed = findPlan(user.id, tb, td);
      if (landed && landed.locked) throw bad('The plan on that day is locked to it, so nothing was changed');
      if (landed) state.plans.splice(state.plans.indexOf(landed), 1);
      const placed = applyWithLesson(user, tb, td, parts, { lesson: null }); // a moved or copied plan is an ordinary plan
      if (bump === 'back' && !copy && fb === tb && !findPlan(user.id, fb, fd)) bumpBack(user, fb, fd);
      return { plan: view(placed.plan) };
    });
    db.save();
    return r;
  });
  // ---- a teacher's own days off (out with a sub, a field trip, a testing day): none of their classes
  // "meet" that day as far as their plans go, so bumps skip it and a plan left on it is flagged. Students
  // are told nothing about it; they just don't get a plan for that day.
  const MAX_DAYS_OFF = 60;
  const offView = (x) => ({ date: x.date, label: x.label });
  route('GET', '/api/plans/days-off', { auth: 'user' }, ({ user }) => { teacherOnly(user); return state.planDaysOff.filter((x) => x.by === user.id).sort((a, b) => a.date.localeCompare(b.date)).map(offView); });
  // { date, label?, bump?: true (move that day's plans to each class's next meeting day) }
  route('PUT', '/api/plans/days-off', { auth: 'user' }, ({ user, body }) => {
    teacherOnly(user);
    const date = dayOrThrow(body.date);
    if (!cal.dayInfo(state.calendar, date).schoolDay) throw bad('That is already a day with no school');
    const label = cleanText(typeof body.label === 'string' ? body.label : '', 40) || 'Day off';
    checkWords(label);
    if (!limiter.hit(`plans-bulk:${user.id}`, 60, 3600e3)) throw new HttpError(429, 'You\'ve moved plans a lot in the last hour. Try again later.');
    const had = dayOffOf(user.id, date);
    if (!had && state.planDaysOff.filter((x) => x.by === user.id).length >= MAX_DAYS_OFF) throw bad(`You have ${MAX_DAYS_OFF} days off marked, the most one teacher can have`);
    const r = undoable(user, `${niceDay(date)} marked as a day off`, () => {
      if (had) had.label = label; else state.planDaysOff.push({ by: user.id, date, label });
      let moved = 0;
      if (body.bump === true) for (const b of planBlocksOf(user)) if (findPlan(user.id, b, date)) moved += bumpForward(user, b, date);
      for (const b of planBlocksOf(user)) { const c = courseOf(user.id, b); if (c) fillCourse(user, c); }
      return { moved };
    });
    db.save();
    return { ...r, day: offView(dayOffOf(user.id, date)) };
  });
  // { date, pull?: true (the day is back: each class's later plans move one class day earlier) }
  route('POST', '/api/plans/days-off/remove', { auth: 'user' }, ({ user, body }) => {
    teacherOnly(user);
    const date = dayOrThrow(body.date);
    const had = dayOffOf(user.id, date);
    if (!had) throw new HttpError(404, 'That day is not marked as a day off');
    if (!limiter.hit(`plans-bulk:${user.id}`, 60, 3600e3)) throw new HttpError(429, 'You\'ve moved plans a lot in the last hour. Try again later.');
    const r = undoable(user, `${niceDay(date)} is a class day again`, () => {
      state.planDaysOff = state.planDaysOff.filter((x) => x !== had);
      let moved = 0;
      if (body.pull === true) for (const b of planBlocksOf(user)) if (meetsOn(user, b, date) && !findPlan(user.id, b, date)) moved += bumpBack(user, b, date);
      return { moved };
    });
    db.save();
    return r;
  });

  // The undo history, newest first, and taking steps back: { steps: n } undoes the newest n (1 without it).
  const stepView = (u) => ({ id: u.id, label: u.label, at: u.at });
  route('GET', '/api/plans/undo', { auth: 'user' }, ({ user }) => { teacherOnly(user); return { steps: undoSteps(user).reverse().map(stepView) }; });
  route('POST', '/api/plans/undo', { auth: 'user' }, ({ user, body }) => {
    teacherOnly(user);
    const n = Math.min(MAX_UNDO, Math.max(1, Number.isInteger(body && body.steps) ? body.steps : 1));
    if (!limiter.hit(`plans-undo:${user.id}`, 120, 3600e3)) throw new HttpError(429, 'You\'ve undone a lot in the last hour. Try again later.');
    if (!undoSteps(user).length) throw new HttpError(409, 'There is nothing to undo');
    let last = null, done = 0;
    while (done < n && undoSteps(user).length) { last = undoOne(user); done++; }
    db.save();
    return { undone: last.label, count: done, steps: undoSteps(user).reverse().map(stepView) };
  });

  // ---- recently deleted: a plan that was deleted (or its day cleared) can be put back for three days
  const TRASH_DAYS = 3, MAX_TRASH = 100;
  function pruneTrash() { const cut = Date.now() - TRASH_DAYS * 86400e3; state.planTrash = state.planTrash.filter((p) => p.deletedAt >= cut); }
  function toTrash(p) {
    if (isSkipNote(p)) return;
    const { lesson, own, ...rest } = structuredClone(p);
    state.planTrash.push({ ...rest, deletedAt: Date.now() });
    const all = state.planTrash.filter((x) => x.by === p.by);
    if (all.length > MAX_TRASH) { const drop = new Set(all.slice(0, all.length - MAX_TRASH)); state.planTrash = state.planTrash.filter((x) => !drop.has(x)); }
  }
  route('GET', '/api/plans/trash', { auth: 'user' }, ({ user }) => {
    teacherOnly(user);
    pruneTrash();
    return state.planTrash.filter((p) => p.by === user.id).sort((a, b) => b.deletedAt - a.deletedAt)
      .map((p) => ({ ...view(p), deletedAt: p.deletedAt, gone: p.deletedAt + TRASH_DAYS * 86400e3, taken: !!findPlan(user.id, p.block, p.date), hasClass: hasOwn(user.classes, p.block) }));
  });
  // Put one back on its day (when that class has no plan there now).
  route('POST', '/api/plans/trash/:id/restore', { auth: 'user' }, ({ user, params }) => {
    teacherOnly(user);
    pruneTrash();
    const p = state.planTrash.find((x) => x.by === user.id && x.id === params.id);
    if (!p) throw new HttpError(404, 'That plan is gone for good (deleted plans are kept three days)');
    if (!hasOwn(user.classes, p.block)) throw bad('You no longer have a class in that color, so it can\'t be put back');
    if (!okDate(p.date, today())) throw bad('Its day is too long ago to put it back');
    if (findPlan(user.id, p.block, p.date)) throw new HttpError(409, `${user.classes[p.block].name} has another plan on ${niceDay(p.date)} now. Move that one first.`);
    const r = atomic(user, () => {
      const { deletedAt, id, by, block, date, name, updated, ...parts } = p;
      return applyWithLesson(user, block, date, parts, { lesson: null });
    }, `${p.name} plan put back on ${niceDay(p.date)}`);
    state.planTrash = state.planTrash.filter((x) => x !== p);
    db.save();
    return view(r.plan);
  });

  // ---- search: the teacher's own plans by their words (two months back to a year ahead)
  route('GET', '/api/plans/search', { auth: 'user' }, ({ user, url }) => {
    teacherOnly(user);
    const q = cleanText(url.searchParams.get('q') || '', 60).toLowerCase();
    if (q.length < 3) throw bad('Type at least 3 letters to search');
    const words = q.split(' ').filter(Boolean);
    const hay = (p) => [p.title, p.text, p.objective, p.homework, ...(p.agenda || []), p.name, ...(p.links || []).map((l) => l.label)].filter(Boolean).join('\n').toLowerCase();
    const found = state.plans.filter((p) => p.by === user.id && !isSkipNote(p)).filter((p) => { const h = hay(p); return words.every((w) => h.includes(w)); })
      .sort((a, b) => a.date.localeCompare(b.date));
    return { total: found.length, plans: found.slice(0, 50).map(view) };
  });

  // ---- templates: a day's plan (any class) or a whole week (by class name, meeting by meeting) kept to
  // use again on other days, weeks and sections. Only the parts of a plan, never dates or students.
  const MAX_TEMPLATES = 30, MAX_TEMPLATE_ITEMS = 30;
  const tplView = (t) => ({ id: t.id, name: t.name, kind: t.kind, ...(t.kind === 'day' ? { parts: t.parts } : { items: t.items }), updated: t.updated });
  // (a template is content only: never "locked" or "private", which belong to one day)
  const tplParts = (x) => { const f = planFields({ title: '', objective: '', homework: '', assess: '', links: [], agenda: [], ...(isPlainObject(x) ? x : {}) }); delete f.locked; delete f.private; return f; };
  route('GET', '/api/plans/templates', { auth: 'user' }, ({ user }) => {
    if (!isTeacher(user)) throw new HttpError(403, 'Only teachers have lesson plans');
    return state.planTemplates.filter((t) => t.by === user.id).sort((a, b) => b.updated - a.updated).map(tplView);
  });
  // { name, kind: 'day', parts } or { name, kind: 'week', items: [{ n: meeting number in the week (0 first), className, parts }] }
  route('POST', '/api/plans/templates', { auth: 'user' }, ({ user, body }) => {
    if (!isTeacher(user)) throw new HttpError(403, 'Only teachers have lesson plans');
    if (!approvedTeacher(user)) throw new HttpError(403, 'Your teacher account is waiting for an admin to approve it');
    const name = cleanText(body.name, 60);
    if (!name) throw bad('Give the template a name');
    checkWords(name);
    const kind = body.kind === 'week' ? 'week' : body.kind === 'day' ? 'day' : null;
    if (!kind) throw bad('Pick day or week');
    if (!limiter.hit(`plan-tpl:${user.id}`, 60, 3600e3)) throw new HttpError(429, 'You saved a lot of templates just now. Try again later.');
    const mine = state.planTemplates.filter((t) => t.by === user.id);
    const same = mine.find((t) => norm(t.name) === norm(name));
    if (!same && mine.length >= MAX_TEMPLATES) throw bad(`You have ${MAX_TEMPLATES} templates, the most one teacher can have. Delete some you don't use.`);
    const t = { id: same ? same.id : randomId(), by: user.id, name, kind, updated: Date.now() };
    if (kind === 'day') {
      t.parts = tplParts(body.parts);
      if (isEmpty(t.parts) || isSkipNote(t.parts)) throw bad('That day has nothing in it to save');
    } else {
      const list = Array.isArray(body.items) ? body.items.slice(0, MAX_TEMPLATE_ITEMS) : [];
      t.items = list.map((i) => {
        const className = isPlainObject(i) ? cleanText(i.className, 60) : '';
        const n = isPlainObject(i) && Number.isInteger(i.n) && i.n >= 0 && i.n < 10 ? i.n : null;
        const parts = tplParts(isPlainObject(i) ? i.parts : null);
        const sec = isPlainObject(i) && Number.isInteger(i.s) && i.s >= 0 && i.s < 8 ? i.s : null; // which of several same-named sections
        return className && n !== null && !isEmpty(parts) && !isSkipNote(parts) ? { n, className, ...(sec !== null ? { s: sec } : {}), parts } : null;
      }).filter(Boolean);
      if (!t.items.length) throw bad('That week has no plans in it to save');
    }
    if (same) { delete same.parts; delete same.items; Object.assign(same, t); } else state.planTemplates.push(t);
    db.save();
    return tplView(t);
  });
  route('DELETE', '/api/plans/templates/:id', { auth: 'user' }, ({ user, params }) => {
    const i = state.planTemplates.findIndex((t) => t.id === params.id && t.by === user.id);
    if (i < 0) throw new HttpError(404, 'Not found');
    state.planTemplates.splice(i, 1);
    db.save();
    return { deleted: true };
  });

  // Several plans at once (copy a week, copy a day forward, "same for Hour 5", move): all checked first,
  // then all saved, so a copy is never half done. Each is { block, date, text, objective, ... }.
  route('POST', '/api/plans/bulk', { auth: 'user' }, ({ user, body }) => {
    if (!isTeacher(user)) throw new HttpError(403, 'Only teachers add lesson plans');
    if (!approvedTeacher(user)) throw new HttpError(403, 'Your teacher account is waiting for an admin to approve it');
    const list = Array.isArray(body.plans) ? body.plans : null;
    if (!list || !list.length || list.length > 60) throw bad('Send between 1 and 60 plans');
    if (!limiter.hit(`plans-bulk:${user.id}`, 60, 3600e3)) throw new HttpError(429, 'You\'ve copied plans a lot in the last hour. Try again later.');
    const t = today(), seen = new Set(), items = [];
    for (const x of list) {
      if (!isPlainObject(x)) throw bad('Bad plan');
      const block = typeof x.block === 'string' && PLAN_BLOCKS.includes(x.block) && hasOwn(user.classes, x.block) ? x.block : null;
      if (!block) throw bad('Pick one of your classes');
      if (typeof x.date !== 'string' || !okDate(x.date, t)) throw bad('Pick a day within the next year');
      if (seen.has(`${block}|${x.date}`)) throw bad('That would put two plans on the same class and day, so nothing was changed');
      seen.add(`${block}|${x.date}`);
      items.push({ block, date: x.date, x: lessonInput({ lesson: x.lesson, own: x.own, noLesson: x.noLesson }), f: planFields({ title: '', objective: '', homework: '', assess: '', links: [], agenda: [], ...x }) });
    }
    try {
      return atomic(user, () => ({ plans: items.map(({ block, date, f, x }) => { const r = applyWithLesson(user, block, date, f, x); return r.deleted ? { block, date, deleted: true } : view(r.plan); }) }), `${items.length === 1 ? '1 plan' : `${items.length} plans`} added or changed`);
    } finally { db.save(); }
  });

  // ---- export and import: a teacher's plans as a file (to keep, to share with a colleague, or to use
  // again next year). GET /api/plans/export?from=&to=&classes=red,blue&format=json|csv downloads them;
  // POST /api/plans/import takes that file's plans back, already mapped onto this teacher's classes and
  // days by the page: { plans: [{ block, date, ...parts }], conflicts: 'skip' | 'replace', dryRun }.
  // Everything is checked here again. A day that already has a plan is never overwritten unless the
  // request says 'replace' (the page asks first); `dryRun` only reports what would happen.
  const EXPORT_FORMAT = 'mhs-today-plans', MAX_IMPORT = 1000;
  const csvCell = (v) => {
    let t = String(v == null ? '' : v);
    if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; // never a formula when opened in a spreadsheet
    return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  route('GET', '/api/plans/export', { auth: 'user' }, ({ user, url, res }) => {
    teacherOnly(user);
    const t = today(), q = url.searchParams;
    const from = cal.parseDate(q.get('from')) !== null ? q.get('from') : cal.addDays(t, -KEEP_DAYS);
    const to = cal.parseDate(q.get('to')) !== null ? q.get('to') : cal.addDays(t, 366);
    if (to < from) throw bad('The last day is before the first');
    const mineBlocks = planBlocksOf(user);
    const asked = (q.get('classes') || '').split(',').filter(Boolean);
    const blocks = asked.length ? mineBlocks.filter((b) => asked.includes(b)) : mineBlocks;
    if (!blocks.length) throw bad('Pick at least one of your classes');
    if (!limiter.hit(`plans-export:${user.id}`, 30, 3600e3)) throw new HttpError(429, 'You\'ve exported plans a lot in the last hour. Try again later.');
    const rows = state.plans.filter((p) => p.by === user.id && blocks.includes(p.block) && p.date >= from && p.date <= to && !isSkipNote(p))
      .sort((a, b) => a.date.localeCompare(b.date) || PLAN_BLOCKS.indexOf(a.block) - PLAN_BLOCKS.indexOf(b.block));
    const stamp = `${from}-to-${to}`;
    let body, type, ext;
    if (q.get('format') === 'csv') {
      const head = ['Date', 'Class', 'Block', 'Lesson', 'Title', 'In class', 'Goal', 'Steps', 'Homework', 'Quiz or test', 'Links', 'Hidden from students'];
      const line = (p) => [p.date, user.classes[p.block].name, p.block, p.lesson || '', p.title || '', p.text || '', p.objective || '', (p.agenda || []).join(' | '), p.homework || '', p.assess || '',
        (p.links || []).map((l) => (l.label ? `${l.label}: ${l.url}` : l.url)).join(' | '), p.private ? 'yes' : ''].map(csvCell).join(',');
      body = `﻿${[head.join(','), ...rows.map(line)].join('\r\n')}\r\n`; type = 'text/csv; charset=utf-8'; ext = 'csv';
    } else {
      body = JSON.stringify({
        format: EXPORT_FORMAT, version: 1, exported: new Date().toISOString(), from, to,
        classes: blocks.map((b) => ({ block: b, name: user.classes[b].name })),
        plans: rows.map((p) => ({ block: p.block, date: p.date, ...partsOf(p), ...(p.locked ? { locked: true } : {}), ...(p.private ? { private: true } : {}), ...(p.noLesson ? { noLesson: true } : {}), ...(p.lesson ? { lesson: p.lesson } : {}) }))
      }, null, 2);
      type = 'application/json; charset=utf-8'; ext = 'json';
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="lesson-plans-${stamp}.${ext}"` });
    res.end(body);
  });
  route('POST', '/api/plans/import', { auth: 'user', maxBody: 2 * 1024 * 1024, auditBody: false }, ({ user, body }) => {
    teacherOnly(user);
    const list = Array.isArray(body.plans) ? body.plans : null;
    if (!list || !list.length) throw bad('There are no plans in that file to import');
    if (list.length > MAX_IMPORT) throw bad(`A file can bring in up to ${MAX_IMPORT} plans at once. Pick fewer classes or a shorter range.`);
    const replace = body.conflicts === 'replace';
    const dry = body.dryRun === true;
    if (!limiter.hit(`plans-import:${user.id}`, dry ? 120 : 20, 3600e3)) throw new HttpError(429, 'You\'ve imported plans a lot in the last hour. Try again later.');
    const t = today(), seen = new Set(), items = [];
    const report = { add: 0, replace: 0, skip: 0, same: 0, noMeet: 0, rows: [] };
    for (const [i, x] of list.entries()) {
      const where = `Plan ${i + 1}`;
      if (!isPlainObject(x)) throw bad(`${where} is not a plan`);
      const block = oneBlock(user, x.block);
      if (!block) throw bad(`${where}: pick one of your classes for it`);
      if (typeof x.date !== 'string' || !okDate(x.date, t)) throw bad(`${where} (${typeof x.date === 'string' ? x.date.slice(0, 10) : 'no date'}): plans can go from two months back to a year ahead`);
      if (seen.has(`${block}|${x.date}`)) throw bad(`${where}: two plans would land on ${user.classes[block].name}, ${niceDay(x.date)}. Nothing was changed.`);
      seen.add(`${block}|${x.date}`);
      let f;
      try { f = planFields({ title: '', objective: '', homework: '', assess: '', links: [], agenda: [], locked: false, private: false, ...x }); } catch (e) { throw bad(`${where} (${niceDay(x.date)}): ${e.message}`); }
      if (isEmpty(f)) continue; // nothing in it
      const cur = findPlan(user.id, block, x.date);
      const meets = meetsOn(user, block, x.date);
      const status = !cur ? 'add' : JSON.stringify(partsOf(cur)) === JSON.stringify(partsOf(f)) ? 'same' : replace ? 'replace' : 'skip';
      report[status]++;
      if (!meets && (status === 'add' || status === 'replace')) report.noMeet++;
      if (report.rows.length < 400) report.rows.push({ block, date: x.date, status, meets, title: headline(f).slice(0, 80) });
      if (status === 'add' || status === 'replace') items.push({ block, date: x.date, f, noLesson: x.noLesson === true });
    }
    if (dry) return { ...report, dryRun: true };
    const total = state.plans.reduce((n, p) => n + (p.by === user.id), 0) + report.add;
    if (total > MAX_PER_TEACHER) throw bad(`That would make ${total} lesson plans; one teacher can have ${MAX_PER_TEACHER}. Import fewer, or clear some you don't need.`);
    if (!items.length) return { ...report, undo: null };
    const label = `${items.length === 1 ? '1 plan' : `${items.length} plans`} imported`;
    try {
      // (ordinary plans: a linked class's lessons are not rewritten by a file)
      atomic(user, () => { for (const { block, date, f, noLesson } of items) applyWithLesson(user, block, date, f, { lesson: null, noLesson }); }, label);
    } finally { db.save(); }
    return { ...report, undo: label };
  });

  return {
    // at the class's time that day (src/icalendar.js finds it from the block), titled "Plan · English 10,
    // Hour 2: Poetry unit…" so two sections of a class tell apart; students see whose plan it is
    calendarItems: (user) => { const counts = lastNameCounts(), since = cal.addDays(today(), -14); return state.plans.filter((p) => p.date >= since && visible(user, p, counts)).map((p) => {
      const first = Array.from(headline(p));
      const t = getUser(p.by);
      const { period } = meeting(p);
      return {
        uid: `plan-${p.id}`, kind: 'plan', date: p.date, time: null, block: p.block, modified: p.updated,
        title: `Plan · ${p.name}${period && Number.isInteger(period.hour) ? `, Hour ${period.hour}` : ''}: ${p.assess ? `${ASSESS_LABEL[p.assess]}${first.length ? ' · ' : ''}` : ''}${first.length > 80 ? `${first.slice(0, 79).join('').trim()}…` : first.join('')}`,
        description: isTeacher(user) ? plain(p) : `Lesson plan from ${t ? t.name : 'your teacher'}:\n${plain(p)}`
      };
    }); },
    userData: (user) => ({ planTemplates: state.planTemplates.filter((t) => t.by === user.id).map(tplView), lessonPlans: state.plans.filter((p) => p.by === user.id).map((p) => ({ date: p.date, class: p.name, title: p.title || '', text: p.text, objective: p.objective || '', homework: p.homework || '', assess: p.assess || '', links: p.links || [], agenda: p.agenda || [] })) }),
    status: () => ({ plans: state.plans.length }),
    exportData: () => ({ plans: state.plans, planTemplates: state.planTemplates, planCourses: state.planCourses, planLessons: state.planLessons, planCounts: state.planCounts }),
    importData(data, users) {
      // history from before the restore would undo into plans that are no longer there
      state.planUndo = []; state.planTrash = [];
      state.planDaysOff = state.planDaysOff.filter((x) => hasOwn(users, x.by));
      // a restored plan keeps its parts; a link that isn't an acceptable https address is dropped
      const importFields = (p) => ({ title: cleanText(p.title, 100), text: cleanPlanText(p.text), objective: cleanText(p.objective, 200), homework: cleanText(p.homework, 300), assess: ASSESS.includes(p.assess) ? p.assess : '', links: cleanLinks(p.links), agenda: cleanSteps(p.agenda) });
      const lessonOf = (p) => (Number.isInteger(p.lesson) && p.lesson >= 1 && p.lesson <= MAX_LESSON ? { lesson: p.lesson, ...(p.own === true ? { own: true } : {}) } : {});
      const out = [];
      const t = today();
      const ids = new Set(), slots = new Set(), per = new Map(); // (sets: a big backup restores in moments)
      for (const p of Array.isArray(data.plans) ? data.plans.slice(0, MAX_PLANS) : []) {
        if (!isPlainObject(p) || typeof p.id !== 'string' || !/^[0-9a-f]{16}$/.test(p.id) || ids.has(p.id)) continue;
        if (!hasOwn(users, p.by) || users[p.by].role !== 'teacher' || !PLAN_BLOCKS.includes(p.block) || !okDate(p.date, t)) continue;
        const f = importFields(p), name = cleanText(p.name, 60), slot = `${p.by}|${p.block}|${p.date}`;
        if (isEmpty(f) || !name || slots.has(slot) || (per.get(p.by) || 0) >= MAX_PER_TEACHER) continue;
        ids.add(p.id); slots.add(slot); per.set(p.by, (per.get(p.by) || 0) + 1);
        out.push({ id: p.id, by: p.by, block: p.block, name, date: p.date, ...f, ...lessonOf(p), ...(p.locked === true ? { locked: true } : {}), ...(p.private === true ? { private: true } : {}), ...(p.noLesson === true ? { noLesson: true } : {}), updated: num(p.updated) });
      }
      state.plans = out;
      const tpls = [], tids = new Set(), tper = new Map();
      for (const t of Array.isArray(data.planTemplates) ? data.planTemplates.slice(0, MAX_PLANS) : []) {
        if (!isPlainObject(t) || typeof t.id !== 'string' || !/^[0-9a-f]{16}$/.test(t.id) || tids.has(t.id) || !hasOwn(users, t.by) || users[t.by].role !== 'teacher') continue;
        if ((tper.get(t.by) || 0) >= MAX_TEMPLATES) continue;
        const name = cleanText(t.name, 60);
        try {
          if (!name) continue;
          if (t.kind === 'day') { const parts = tplParts(t.parts); if (!isEmpty(parts)) tpls.push({ id: t.id, by: t.by, name, kind: 'day', parts, updated: num(t.updated) }); else continue; }
          else if (t.kind === 'week' && Array.isArray(t.items)) {
            const items = t.items.slice(0, MAX_TEMPLATE_ITEMS).filter((i) => isPlainObject(i) && Number.isInteger(i.n) && i.n >= 0 && i.n < 10 && cleanText(i.className, 60))
              .map((i) => ({ n: i.n, className: cleanText(i.className, 60), ...(Number.isInteger(i.s) && i.s >= 0 && i.s < 8 ? { s: i.s } : {}), parts: tplParts(i.parts) })).filter((i) => !isEmpty(i.parts));
            if (!items.length) continue;
            tpls.push({ id: t.id, by: t.by, name, kind: 'week', items, updated: num(t.updated) });
          } else continue;
        } catch { continue; } // a part the word filter refuses: left out
        tids.add(t.id); tper.set(t.by, (tper.get(t.by) || 0) + 1);
      }
      state.planTemplates = tpls;
      const courses = [], cids = new Set();
      for (const c of Array.isArray(data.planCourses) ? data.planCourses.slice(0, MAX_PLANS) : []) {
        if (!isPlainObject(c) || typeof c.id !== 'string' || !/^[0-9a-f]{16}$/.test(c.id) || cids.has(c.id) || !hasOwn(users, c.by) || users[c.by].role !== 'teacher') continue;
        const name = cleanText(c.name, 60);
        const taken = new Set(courses.filter((x) => x.by === c.by).flatMap((x) => x.blocks));
        const blocks = [...new Set(Array.isArray(c.blocks) ? c.blocks : [])].filter((b) => bell.BLOCK_KEYS.includes(b) && !taken.has(b));
        if (!name || blocks.length < 2 || courses.filter((x) => x.by === c.by).length >= MAX_COURSES) continue;
        cids.add(c.id); courses.push({ id: c.id, by: c.by, name, blocks, ...(typeof c.start === 'string' && cal.parseDate(c.start) !== null ? { start: c.start } : {}) });
      }
      state.planCourses = courses;
      const cards = [], seen = new Set();
      for (const l of Array.isArray(data.planLessons) ? data.planLessons.slice(0, MAX_PLANS) : []) {
        if (!isPlainObject(l) || !cids.has(l.course) || !Number.isInteger(l.n) || l.n < 1 || l.n > MAX_LESSON || seen.has(`${l.course}|${l.n}`)) continue;
        try {
          const parts = importFields(l);
          if (isEmpty(parts)) continue;
          seen.add(`${l.course}|${l.n}`); cards.push({ course: l.course, n: l.n, ...parts, updated: num(l.updated) });
        } catch { /* left out */ }
      }
      state.planLessons = cards;
      const kept = {};
      for (const [k, v] of Object.entries(isPlainObject(data.planCounts) ? data.planCounts : {}).slice(0, MAX_PLANS)) {
        const [uid, block] = k.split('|');
        if (hasOwn(users, uid) && PLAN_BLOCKS.includes(block) && isPlainObject(v) && typeof v.term === 'string' && v.term.length <= 11 && Number.isInteger(v.n) && v.n >= 1 && v.n <= 9999) kept[`${uid}|${block}`] = { term: v.term, n: v.n };
      }
      state.planCounts = kept;
      return {};
    },
    // what a stranger with a share link may read: this teacher's plans on days the class meets, never the
    // ones hidden from students (src/shares.js)
    publicPlans: (user, block, from, to) => state.plans
      .filter((p) => p.by === user.id && !p.private && !isSkipNote(p) && (!block || p.block === block) && p.date >= from && p.date <= to && hasOwn(user.classes, p.block) && meeting(p).meets && reports.visible('plan', p.id, p.by, null))
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((p) => ({ id: p.id, date: p.date, block: p.block, name: p.name, ...partsOf(p) })),
    maintain() {
      const cutoff = cal.addDays(today(), -KEEP_DAYS);
      // an automatically numbered plan that goes leaves its number behind, so the later ones keep theirs
      for (const p of state.plans) {
        if (p.date >= cutoff || !p.lesson || courseOf(p.by, p.block)) continue;
        const k = `${p.by}|${p.block}`, term = termOf(p.date), was = state.planCounts[k];
        if (!was || was.term !== term || was.n < p.lesson) state.planCounts[k] = { term, n: p.lesson };
      }
      state.plans = state.plans.filter((p) => p.date >= cutoff);
      pruneTrash();
      const old = Date.now() - UNDO_DAYS * 86400e3;
      state.planUndo = state.planUndo.filter((u) => u.at >= old);
      state.planDaysOff = state.planDaysOff.filter((x) => x.date >= cutoff);
    },
    forgetUser(id) { for (const k of Object.keys(state.planCounts)) if (k.startsWith(`${id}|`)) delete state.planCounts[k]; state.planUndo = state.planUndo.filter((u) => u.by !== id); state.planDaysOff = state.planDaysOff.filter((x) => x.by !== id); state.planTrash = state.planTrash.filter((p) => p.by !== id); state.plans = state.plans.filter((p) => p.by !== id); state.planTemplates = state.planTemplates.filter((t) => t.by !== id);
      const mine = new Set(state.planCourses.filter((c) => c.by === id).map((c) => c.id));
      state.planCourses = state.planCourses.filter((c) => c.by !== id); state.planLessons = state.planLessons.filter((l) => !mine.has(l.course)); }
  };
};
