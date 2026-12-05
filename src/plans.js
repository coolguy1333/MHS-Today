'use strict';
// Lesson plans: a teacher writes, for each of their classes and school day, what the class is doing
// ("Poetry unit: read pp. 40-52", "Quiz on chapter 3"). Their students see it next to that class
// on Today and on the Calendar page (and in the classes calendar feed).
//
// A plan is { id, by: teacherId, block, name: the class name, date, text, objective, homework, assess, links }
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
  const { route, state, db, HttpError, bad, getUser, cleanText, randomId, limiter, today, cal, bell, isPlainObject, hasOwn, num, checkWords, isTeacher, approvedTeacher, reports } = app;
  if (!Array.isArray(state.plans)) state.plans = [];
  if (!Array.isArray(state.planTemplates)) state.planTemplates = [];
  if (!Array.isArray(state.planCourses)) state.planCourses = []; // a course: one teacher's sections that share lessons
  if (!Array.isArray(state.planLessons)) state.planLessons = []; // a course's shared lessons: { course, n, ...parts }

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
  function meeting(p) {
    const info = cal.dayInfo(state.calendar, p.date);
    if (!info.schoolDay) return { meets: false, period: null };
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
  const isSkipNote = (p) => !!p && p.text === SKIP_NOTE && !p.objective && !p.homework && !p.assess && !(p.links && p.links.length) && !(p.agenda && p.agenda.length);
  const visible = (user, p, counts) => (isTeacher(user) ? p.by === user.id : !isSkipNote(p) && forStudent(user, p, counts));
  // `meets` (false: students don't see it) and the hour it meets in that day (null when unknown)
  const view = (p) => {
    const t = getUser(p.by);
    const { meets, period } = meeting(p);
    return { id: p.id, date: p.date, block: p.block, className: p.name, text: p.text || '', objective: p.objective || '', homework: p.homework || '', assess: p.assess || '', links: p.links || [], agenda: p.agenda || [], lesson: p.lesson || null, own: !!p.own, teacher: t ? t.name : 'Former teacher', updated: p.updated, meets, hour: period ? period.hour : null, hidden: reports.hidden('plan', p.id) };
  };
  // Students can report a plan they see (Admin → Review); three reports hide it from students until an
  // admin keeps or removes it. The teacher who wrote it still sees it, marked hidden.
  reports.register('plan', {
    locate(ref, user) {
      const p = typeof ref.id === 'string' ? state.plans.find((x) => x.id === ref.id) : null;
      if (!p || !(p.by === user.id || forStudent(user, p, lastNameCounts()))) return null;
      const t = getUser(p.by);
      return { id: p.id, ref: { id: p.id }, author: p.by, summary: `${p.name} (${t ? t.name : 'former teacher'}), ${p.date}: ${plain(p).replace(/\n/g, ' / ')}`, link: '/index.html' };
    },
    remove(ref) { state.plans = state.plans.filter((p) => p.id !== ref.id); },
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
    if (body.objective !== undefined) f.objective = cleanText(body.objective, 200);
    if (body.homework !== undefined) f.homework = cleanText(body.homework, 300);
    if (body.assess !== undefined) f.assess = ASSESS.includes(body.assess) ? body.assess : '';
    if (body.links !== undefined) {
      const given = (Array.isArray(body.links) ? body.links : []).slice(0, MAX_LINKS).filter((l) => linkInput(l));
      f.links = cleanLinks(body.links);
      if (f.links.length < given.length) throw bad('Links must be full https:// addresses (like https://example.com/page)');
    }
    if (body.agenda !== undefined) f.agenda = cleanSteps(body.agenda);
    checkWords([f.text, f.objective, f.homework, ...(f.agenda || []), ...(f.links || []).map((l) => l.label)].filter(Boolean).join('\n'));
    return f;
  }
  const isEmpty = (p) => !p.text && !p.objective && !p.homework && !p.assess && !(p.links && p.links.length) && !(p.agenda && p.agenda.length);
  const okDate = (d, t) => cal.parseDate(d) !== null && d >= cal.addDays(t, -KEEP_DAYS) && d <= cal.addDays(t, 366);
  // the first line students see in a calendar title
  const headline = (p) => (p.objective || p.text || p.homework || (p.agenda && p.agenda[0]) || '').split('\n')[0];
  const ASSESS_LABEL = { quiz: 'Quiz', test: 'Test' };
  // the whole plan as plain text (calendar entries, reports)
  const plain = (p) => [
    p.assess ? `${ASSESS_LABEL[p.assess]} today` : '', p.objective ? `Goal: ${p.objective}` : '', p.text, ...(p.agenda || []).map((x, i) => `${i + 1}. ${x}`),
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
      .map((v) => { if (isTeacher(user)) return v; const { lesson, own, updated, ...rest } = v; return rest; }); // lesson numbers and edit times are for the teacher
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
    for (const block of PLAN_BLOCKS.filter((b) => hasOwn(user.classes, b))) out[block] = { students: 0, noTeacher: 0, unsure: 0, other: {}, blocks: {}, renamed: {}, different: {} };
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
    const r = atomic(user, () => applyWithLesson(user, block, date, f, x));
    db.save();
    return r.deleted ? { deleted: true } : view(r.plan);
  });

  // Runs `fn`; if it throws, this teacher's plans, lessons and courses go back exactly as they were
  // (deep copies, since plans are changed in place), so a request is all done or not at all.
  function atomic(user, fn) {
    const mineP = (p) => p.by === user.id;
    const courseIds = new Set(state.planCourses.filter((c) => c.by === user.id).map((c) => c.id));
    const snap = {
      plans: state.plans.filter(mineP).map((p) => structuredClone(p)),
      courses: state.planCourses.filter((c) => c.by === user.id).map((c) => structuredClone(c)),
      lessons: state.planLessons.filter((l) => courseIds.has(l.course)).map((l) => structuredClone(l))
    };
    try { return fn(); } catch (e) {
      state.plans = [...state.plans.filter((p) => !mineP(p)), ...snap.plans];
      state.planCourses = [...state.planCourses.filter((c) => c.by !== user.id), ...snap.courses];
      state.planLessons = [...state.planLessons.filter((l) => !courseIds.has(l.course)), ...snap.lessons];
      throw e;
    }
  }
  // Saves (or, when nothing is left in it, removes) one plan. A field the page didn't send keeps its
  // value, so an older page that sends only `text` doesn't wipe a plan's other parts.
  function applyPlan(user, block, date, f) {
    const i = state.plans.findIndex((p) => p.by === user.id && p.block === block && p.date === date);
    if (isEmpty({ ...(i >= 0 ? state.plans[i] : {}), ...f })) {
      if (i >= 0) state.plans.splice(i, 1);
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
  const partsOf = (p) => ({ text: (p && p.text) || '', objective: (p && p.objective) || '', homework: (p && p.homework) || '', assess: (p && p.assess) || '', links: ((p && p.links) || []).map((l) => ({ ...l })), agenda: [...((p && p.agenda) || [])] });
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
          if (!meeting({ date: d, block }).meets || mine.some((p) => p.date === d)) continue;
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
  // { lesson, own, useMine } from a request: undefined when it didn't say
  function lessonInput(body) {
    const out = {};
    if (body.lesson !== undefined) {
      if (body.lesson !== null && !(Number.isInteger(body.lesson) && body.lesson >= 1 && body.lesson <= MAX_LESSON)) throw bad(`Lesson numbers go from 1 to ${MAX_LESSON}`);
      out.lesson = body.lesson;
    }
    if (body.own !== undefined) out.own = body.own === true;
    if (body.useMine === true) out.useMine = true;
    return out;
  }
  // applyPlan, aware of lessons. Editing a plan that is a shared lesson updates the lesson (and so every
  // section on it); `own` keeps this one alone; a lesson number taken from another section brings its content.
  function applyWithLesson(user, block, date, f, x) {
    const course = courseOf(user.id, block);
    const cur = findPlan(user.id, block, date);
    if (!course) {
      if (x.lesson || x.own) throw bad('Link this class with its other sections first (Lessons)');
      return applyPlan(user, block, date, f);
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
      if (r.plan) { delete r.plan.lesson; delete r.plan.own; }
      return r;
    }
    const own = x.own === undefined ? !!(cur && cur.own) : x.own;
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
    if (edit) for (const p of state.plans) if (p.by === user.id && p.lesson && edit.blocks.includes(p.block) && !blocks.includes(p.block)) { delete p.lesson; delete p.own; } // left the course: keeps its content
    Object.assign(c, { name, blocks, start });
    if (!edit) state.planCourses.push(c);
    atomic(user, () => fillCourse(user, c));
    db.save();
    return courseView(c);
  });
  route('DELETE', '/api/plans/courses/:id', { auth: 'user' }, ({ user, params }) => {
    const c = mineCourse(user, params.id);
    for (const p of state.plans) if (p.by === user.id && p.lesson && c.blocks.includes(p.block)) { delete p.lesson; delete p.own; }
    state.planLessons = state.planLessons.filter((l) => l.course !== c.id);
    state.planCourses.splice(state.planCourses.indexOf(c), 1);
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
    });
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
    });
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
    });
    db.save();
    return courseView(course);
  });
  // "No new lesson on this day" for one section (an assembly, a field trip): the day becomes an ordinary
  // plan, and that section's later days count one lesson back, so it picks up where it left off.
  route('POST', '/api/plans/lessons/skip', { auth: 'user' }, ({ user, body }) => {
    teacherOnly(user);
    const block = typeof body.block === 'string' && hasOwn(user.classes, body.block) ? body.block : null;
    const course = block && courseOf(user.id, block);
    if (!course) throw bad('Pick a class that is in a course');
    if (typeof body.date !== 'string' || !okDate(body.date, today())) throw bad('Pick a day within the next year');
    const later = atomic(user, () => {
      const cur = findPlan(user.id, block, body.date);
      if (cur && cur.lesson) { Object.assign(cur, partsOf({ text: SKIP_NOTE }), { updated: Date.now() }); delete cur.lesson; delete cur.own; }
      else if (!cur) applyPlan(user, block, body.date, { text: SKIP_NOTE });
      const later = state.plans.filter((p) => p.by === user.id && p.block === block && p.lesson && p.date > body.date).sort((a, b) => a.date.localeCompare(b.date));
      for (const p of later) {
        p.lesson--;
        if (p.lesson < 1) { delete p.lesson; delete p.own; continue; }
        const c = cardOf(course.id, p.lesson);
        if (!p.own && c) Object.assign(p, partsOf(c), { updated: Date.now() });
      }
      fillCourse(user, course);
      return later;
    });
    db.save();
    return { moved: later.length };
  });

  // ---- templates: a day's plan (any class) or a whole week (by class name, meeting by meeting) kept to
  // use again on other days, weeks and sections. Only the parts of a plan, never dates or students.
  const MAX_TEMPLATES = 30, MAX_TEMPLATE_ITEMS = 30;
  const tplView = (t) => ({ id: t.id, name: t.name, kind: t.kind, ...(t.kind === 'day' ? { parts: t.parts } : { items: t.items }), updated: t.updated });
  const tplParts = (x) => planFields({ objective: '', homework: '', assess: '', links: [], agenda: [], ...(isPlainObject(x) ? x : {}) });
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
      items.push({ block, date: x.date, x: lessonInput({ lesson: x.lesson, own: x.own }), f: planFields({ objective: '', homework: '', assess: '', links: [], agenda: [], ...x }) });
    }
    try {
      return atomic(user, () => ({ plans: items.map(({ block, date, f, x }) => { const r = applyWithLesson(user, block, date, f, x); return r.deleted ? { block, date, deleted: true } : view(r.plan); }) }));
    } finally { db.save(); }
  });

  return {
    // at the class's time that day (src/icalendar.js finds it from the block), titled "Plan · English 10,
    // Hour 2: Poetry unit…" so two sections of a class tell apart; students see whose plan it is
    calendarItems: (user) => { const counts = lastNameCounts(); return state.plans.filter((p) => p.date >= cal.addDays(today(), -14) && visible(user, p, counts)).map((p) => {
      const first = Array.from(headline(p));
      const t = getUser(p.by);
      const { period } = meeting(p);
      return {
        uid: `plan-${p.id}`, kind: 'plan', date: p.date, time: null, block: p.block, modified: p.updated,
        title: `Plan · ${p.name}${period && Number.isInteger(period.hour) ? `, Hour ${period.hour}` : ''}: ${p.assess ? `${ASSESS_LABEL[p.assess]}${first.length ? ' · ' : ''}` : ''}${first.length > 80 ? `${first.slice(0, 79).join('').trim()}…` : first.join('')}`,
        description: isTeacher(user) ? plain(p) : `Lesson plan from ${t ? t.name : 'your teacher'}:\n${plain(p)}`
      };
    }); },
    userData: (user) => ({ planTemplates: state.planTemplates.filter((t) => t.by === user.id).map(tplView), lessonPlans: state.plans.filter((p) => p.by === user.id).map((p) => ({ date: p.date, class: p.name, text: p.text, objective: p.objective || '', homework: p.homework || '', assess: p.assess || '', links: p.links || [], agenda: p.agenda || [] })) }),
    status: () => ({ plans: state.plans.length }),
    exportData: () => ({ plans: state.plans, planTemplates: state.planTemplates, planCourses: state.planCourses, planLessons: state.planLessons }),
    importData(data, users) {
      // a restored plan keeps its parts; a link that isn't an acceptable https address is dropped
      const importFields = (p) => ({ text: cleanPlanText(p.text), objective: cleanText(p.objective, 200), homework: cleanText(p.homework, 300), assess: ASSESS.includes(p.assess) ? p.assess : '', links: cleanLinks(p.links), agenda: cleanSteps(p.agenda) });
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
        out.push({ id: p.id, by: p.by, block: p.block, name, date: p.date, ...f, ...lessonOf(p), updated: num(p.updated) });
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
      return {};
    },
    maintain() {
      const cutoff = cal.addDays(today(), -KEEP_DAYS);
      state.plans = state.plans.filter((p) => p.date >= cutoff);
    },
    forgetUser(id) { state.plans = state.plans.filter((p) => p.by !== id); state.planTemplates = state.planTemplates.filter((t) => t.by !== id);
      const mine = new Set(state.planCourses.filter((c) => c.by === id).map((c) => c.id));
      state.planCourses = state.planCourses.filter((c) => c.by !== id); state.planLessons = state.planLessons.filter((l) => !mine.has(l.course)); }
  };
};
