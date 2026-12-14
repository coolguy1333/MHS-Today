// Lesson plans (teachers). Two ways to plan, same boxes underneath:
//   By week:  each school day of a week, with the classes that meet that day (from the day letter and
//             that day's schedule: advisory, early release and custom days show their own times).
//   By class: one class, one day it meets at a time (the arrows go to the day before or after), to lay out a unit.
// Each plan: what the class is doing, plus an optional goal, homework, quiz/test flag and https links.
// Quick actions copy a plan to a twin section, the later days, last week; or move it to another day.
// Print gives the week as one class-by-day table. Typing saves on its own; clearing a box removes that day's plan. A line at the top says how many
// classes are planned and whether everything is saved. Each class shows how many students see its plans,
// and how to fix it when students typed the class differently or put it in another color.
// "Student view" swaps the boxes for exactly what students get: the line on their Today page and the
// entry on their calendar.
(async function () {
  renderNav('plans');
  const me = await requireLogin();
  if (!isTeacher(me)) { location.replace('index.html'); return; }
  if (me.teacherPending) { // a new teacher account, not approved by an admin yet
    for (const el of [document.querySelector('.plan-tabs'), $('plan-head'), $('plan-tools'), $('plan-intro'), $('plan-lead'), $('plan-howto') || document.querySelector('#main details')]) if (el) el.hidden = true;
    fill($('plans'),
      h('p', { class: 'notice' }, 'Your teacher account is waiting for an MHS Today admin (the people who run the site) to check that it is really staff and approve it. You can write lesson plans once it is; your Today page will say so.'),
      h('p', null, 'Meanwhile, add the classes you teach on ', h('a', { href: 'schedule.html' }, 'My classes'), ', so they are ready to plan the moment you are approved.'));
    return;
  }
  const { addDays } = MHSCalendar;
  const api = async (method, url, body) => {
    const r = await window.api(method, url, body);
    if (method !== 'GET' && url.startsWith('/api/plans') && !url.startsWith('/api/plans/undo')) refreshUndo();
    return r;
  };
  // the school's day, or (on a day this teacher marked as their own day off) a day none of their classes meet
  const dayInfo = (calendar, d) => {
    const di = MHSCalendar.dayInfo(calendar, d), off = S.daysOff[d];
    return off && di.schoolDay ? { ...di, schoolDay: false, label: off.label, mineOff: true } : di;
  };
  const { BLOCKS, ROTATION, SCHEDULES, ADVISORY, blockInfo, formatTime, scheduleName } = MHSBell;
  // a color block, or the teacher's advisory (planned like a class, on days that have advisory)
  const ADV = { key: ADVISORY, label: 'Advisory', color: '' };
  const binfo = (k) => blockInfo(k) || ADV;
  const hourName = (hour) => (hour === ADVISORY ? 'Advisory' : `Hour ${hour}`);
  // where a class sits in a day: 'Hour 3', or the period's own name when it goes by color (an exam day's "Pink exam")
  const hourOf = (at) => (at.hour == null ? at.period.label : hourName(at.hour));
  const VIEW_KEY = 'mhs-plan-view';
  const S = {
    info: null, classes: {}, reach: null, plans: {}, meta: {}, // plans: 'date|block' -> { text, objective, homework, assess, links }; meta: -> { meets, hour }
    view: 'grid', block: null, start: null, day: null, // day: the day on screen (Days, One class), or a day of the week or month shown
     preview: false, days: [], cells: [], courses: [], templates: [], google: null,
    boxes: new Map(), // 'date|block' -> the box on screen ({ set, box }), so "Same for Hour 5" can fill it
    pending: new Set(), // boxes with typing not saved yet
    undo: null, // { label, run }: the last removal, so it can be put back
    daysOff: {}, // this teacher's own days off: date -> { date, label }
    undoSteps: [], // the undo history, newest first: { id, label, at }
    srvUndo: null, // what the last bump, clear or drag did (the server can take it back), for the Undo line
    drag: null, phoneDay: null, focusKey: null, monthOff: new Set(), // the box being dragged; the day a phone shows; a box to point at after a search; classes hidden in Month
    failed: new Set() // boxes whose last save failed
  };

  const today = () => schoolClock(S.info).date;
  const mondayOf = (d) => { const wd = utcDate(d).getUTCDay(); return addDays(d, wd === 0 ? 1 : wd === 6 ? 2 : 1 - wd); };
  const key = (d, b) => `${d}|${b}`;
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  // a prep or duty period: nothing for students to see, so no plan box
  const free = (name) => /\b(prep|planning|plan period|duty|office hours?)\b/i.test(name || '');
  const plannable = () => [...BLOCKS, ADV].filter((b) => S.classes[b.key] && !free(S.classes[b.key].name));
  // the Monday to Friday rows of a month: from the week with the 1st to the week with its last day
  function monthDays(d) {
    const first = `${d.slice(0, 8)}01`;
    let last = `${d.slice(0, 8)}${String(new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 0)).getUTCDate()).padStart(2, '0')}`;
    while ([0, 6].includes(utcDate(last).getUTCDay())) last = addDays(last, -1);
    const start = mondayOf(first); // (a 1st on a weekend: the Monday after)
    return weekdays(start, Math.round((utcDate(mondayOf(last)) - utcDate(start)) / (7 * 86400e3)) + 1);
  }
  const monthName = (d) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(utcDate(d));
  // the days loaded and worked with: the month's rows, or the week of the day on screen
  const shownDays = () => (S.view === 'month' ? monthDays(S.day) : weekdays(S.start, 1));
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const weekdays = (start, n) => Array.from({ length: n * 7 }, (_, i) => addDays(start, i)).filter((d) => { const wd = utcDate(d).getUTCDay(); return wd > 0 && wd < 6; });
  const short = (d) => fmtShortDay(d).replace(/^\w+, /, '');

  // ---- what a day looks like: its schedule, and when each class meets in it
  const scheduleOf = (di) => SCHEDULES[di.scheduleType] || SCHEDULES.daily;
  // 'Advisory', 'Early release', 'Assembly'… ('' on a regular day)
  const dayKind = (di) => (di.scheduleType && di.scheduleType !== 'daily' ? scheduleName(di.scheduleType) : '');
  const times = (p) => `${formatTime(p.start)} – ${formatTime(p.end)}`;
  // the teacher's classes that meet on a day, in hour order, with their times. A custom schedule can
  // leave an hour out; those classes come back in `skipped`.
  function meetingOn(di) {
    const out = { list: [], skipped: [] };
    const periods = scheduleOf(di).periods;
    const byColor = periods.some((p) => p.block); // an exam day: periods name their color, whatever the day letter
    if (!di.schoolDay || (!di.dayLetter && !byColor)) return out;
    const seen = new Set();
    for (const p of periods) { // a period that names its color (exam days)
      if (!p.block || !S.classes[p.block] || seen.has(p.block)) continue;
      seen.add(p.block);
      out.list.push({ block: p.block, hour: null, period: p });
    }
    (ROTATION[di.dayLetter] || []).forEach((block, i) => {
      if (!S.classes[block] || seen.has(block)) return;
      const period = periods.find((p) => !p.block && p.hour === i + 1);
      (period ? out.list : out.skipped).push({ block, hour: i + 1, period });
    });
    const adv = S.classes[ADVISORY] && periods.find((p) => p.hour === ADVISORY); // advisory days: the advisory too, in time order
    if (adv) out.list.push({ block: ADVISORY, hour: ADVISORY, period: adv });
    out.list.sort((a, b) => a.period.start.localeCompare(b.period.start));
    return out;
  }
  const meetsOn = (d, b) => meetingOn(dayInfo(S.info.calendar, d)).list.find((x) => x.block === b) || null;
  // ---- a plan's parts: what the class is doing, a goal, homework, a quiz/test flag, up to three links
  const blank = () => ({ title: '', locked: false, private: false, text: '', objective: '', homework: '', assess: '', links: [], agenda: [], lesson: null, own: false, off: false, none: false });
  const clean = (x) => ({
    title: String((x && x.title) || '').trim(), locked: !!(x && x.locked), private: !!(x && x.private),
    text: String((x && x.text) || '').trim(), objective: String((x && x.objective) || '').trim(), homework: String((x && x.homework) || '').trim(),
    assess: x && (x.assess === 'quiz' || x.assess === 'test') ? x.assess : '',
    links: ((x && x.links) || []).filter((l) => l && String(l.url || '').trim()).slice(0, 3).map((l) => ({ url: String(l.url).trim(), label: String(l.label || '').trim() })),
    agenda: ((x && x.agenda) || []).map((t) => String(t || '').trim()).filter(Boolean).slice(0, 8),
    lesson: x && Number.isInteger(x.lesson) ? x.lesson : null, own: !!(x && x.own), off: !!(x && x.off),
    none: !!(x && (x.none || x.noLesson)) // "Not a lesson" on a class that numbers its lessons by itself
  });
  // a copy with no lesson number: for copying a plan to another day or class
  const plain = (x) => ({ ...clean(x), locked: false, private: false, lesson: null, own: false, off: true, none: false });
  const isBlank = (x) => { const c = clean(x); return !c.title && !c.text && !c.objective && !c.homework && !c.assess && !c.links.length && !c.agenda.length; };
  const same = (x, y) => JSON.stringify({ ...clean(x), off: false }) === JSON.stringify({ ...clean(y), off: false });
  const ASSESS = { quiz: 'Quiz', test: 'Test' };
  // the first line of a plan, as the calendar title shows it
  const headline = (x) => (x.title || x.objective || x.text || x.homework || '').split('\n')[0];
  const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
  // ---- saving
  function remember(d, b, plan, res) {
    const k = key(d, b);
    const src = res && !res.deleted && typeof res.text === 'string' ? res : plan; // what the server kept (a shared lesson may bring its own content)
    if (isBlank(src)) { delete S.plans[k]; delete S.meta[k]; } else { S.plans[k] = clean(src); S.meta[k] = metaOf(res); }
    numbersSoon();
  }
  // Lesson numbers are counted by the server (a class's plans in date order), so a save can change the
  // numbers of the plans after it: fetch them again, quietly, and repaint just the numbers.
  let numTimer = null;
  function numbersSoon() {
    clearTimeout(numTimer);
    numTimer = setTimeout(async () => {
      if (!S.loaded) return;
      try {
        const list = await api('GET', `/api/plans?from=${S.loaded.from}&to=${S.loaded.to}`);
        for (const x of list) { const p = S.plans[key(x.date, x.block)]; if (p) p.lesson = Number.isInteger(x.lesson) ? x.lesson : null; }
        for (const el of document.querySelectorAll('[data-ln]')) { const q = S.plans[el.dataset.ln]; el.hidden = !(q && q.lesson); el.textContent = q && q.lesson ? `Lesson ${q.lesson}${q.own ? ' (own)' : ''}` : ''; }
        for (const [k, x] of S.boxes) if (x.lesson) x.lesson(S.plans[k] ? S.plans[k].lesson : null);
      } catch { /* the numbers catch up on the next load */ }
    }, 400);
  }
  // what a save sends: the lesson number is left out unless it is set, or the day is marked "not a lesson" (null)
  function putParts(plan) {
    const c = clean(plan), body = { ...c };
    delete body.off; delete body.none;
    body.noLesson = c.none;
    if (c.lesson === null) { if (c.off) body.lesson = null; else delete body.lesson; }
    if (!c.own) delete body.own;
    return body;
  }
  async function savePlan(d, b, plan) {
    const res = await api('PUT', '/api/plans', { block: b, date: d, ...putParts(plan) });
    remember(d, b, plan, res);
    // a new plan can be "the last class" for later empty boxes: offer "Copy from last class" there now
    for (const x of S.boxes.values()) if (x.actions) x.actions();
  }
  // Many at once (copy a week or a day, move): all saved or none. items: [{ date, block, plan }]
  async function savePlans(items) {
    const res = await api('POST', '/api/plans/bulk', { plans: items.map((i) => { const c = clean(i.plan); return { block: i.block, date: i.date, ...c, lesson: null, noLesson: c.none }; }) }); // copies are ordinary plans, never new lessons
    items.forEach((i, n) => remember(i.date, i.block, i.plan, res.plans[n]));
    if (items.some((i) => S.courses.some((c) => c.blocks.includes(i.block)))) toast('Heads up: on a linked class a copied plan is an ordinary plan, so its lessons skip that day');
  }
  // what the server says about a plan's day: { meets, hour } (when it says; older servers don't)
  const metaOf = (x) => (x && Object.prototype.hasOwnProperty.call(x, 'meets') ? { meets: x.meets !== false, hour: x.hour == null ? null : x.hour } : null);
  // the latest plan for this class before `d` (for "Copy from last class")
  function lastPlan(d, b) {
    let best = null;
    for (const [k, plan] of Object.entries(S.plans)) {
      const [date, block] = k.split('|');
      if (block === b && date < d && (!best || date > best.date)) best = { date, plan };
    }
    return best;
  }
  // other sections of the same class meeting the same day ("Same for Hour 5")
  function twins(d, b) {
    return meetingOn(dayInfo(S.info.calendar, d)).list.filter((x) => x.block !== b && norm(S.classes[x.block].name) === norm(S.classes[b].name));
  }

  // At a glance: how many of the classes on screen have a plan, and whether it's all saved.
  function status() {
    const el = $('plan-status');
    if (!el) return;
    // Days and One class show one day, and say how the whole week stands
    const weekKeys = (only) => S.days.flatMap((d) => meetingOn(dayInfo(S.info.calendar, d)).list.filter((x) => !free(S.classes[x.block].name) && (!only || x.block === only)).map((x) => key(d, x.block)));
    const month = S.day.slice(0, 7);
    const shown = S.view === 'grid' ? S.cells : S.view === 'class' ? weekKeys(S.block) : S.view === 'week' ? weekKeys()
      : S.view === 'month' ? weekKeys().filter((k) => k.startsWith(month)) : [...S.boxes.keys()];
    if (!shown.length) { el.textContent = ''; return; }
    const planned = shown.filter((k) => S.plans[k]).length;
    const what = S.view === 'class' ? `${S.classes[S.block].name} classes planned this week` : S.view === 'grid' ? 'class days planned this week' : S.view === 'month' ? 'class days planned this month' : 'classes planned this week';
    const save = S.failed.size ? h('span', { class: 'bad' }, `${plural(S.failed.size, 'plan', 'plans')} not saved`)
      : S.pending.size ? 'Saving…' : 'All changes saved';
    const lost = S.days.reduce((n, d) => n + unseenBlocks(d, dayInfo(S.info.calendar, d)).filter((b) => S.view !== 'class' || b === S.block).length, 0);
    fill(el, h('strong', null, `${planned} of ${shown.length}`), ` ${what} · `, save,
      lost ? [' · ', h('span', { class: 'bad' }, `${plural(lost, 'plan', 'plans')} students won't see (the calendar changed; ${S.view === 'grid' ? 'see below' : 'the Week view shows where'})`)] : null);
  }
  // (leaving the Week or Month for one day: today when it is in what was shown, else the day it was on)
  const shownHasToday = () => S.days.includes(today());
  const linked = (b) => S.courses.some((c) => c.blocks.includes(b)); // in a course: its lessons are shared with the other sections
  const flushAll = () => Promise.all([...S.boxes.values()].map((x) => x.flush && x.flush()));

  // A plan for one class on one day. The big box is what the class is doing; "Goal, homework, quiz,
  // links" opens the rest. It saves itself a moment after you stop typing (and when you leave it), with
  // the save state and quick actions under it. In Student view: what students see instead.
  // opts.menu (the pop-up editor): the quick actions are returned apart, to sit behind a "More" button.
  function planBox(d, b, label, opts = {}) {
    const k = key(d, b);
    if (S.preview && !opts.menu) { S.boxes.set(k, { set: null, box: null }); return studentView(d, b); }
    const init = S.plans[k] || blank();
    const aria = `${label}: `;
    const box = h('textarea', { rows: opts.menu ? '5' : '3', maxlength: '600', 'aria-label': `${aria}plan for ${fmtLongDay(d)}`, placeholder: "What's the class doing?", title: 'For example: Quiz on chapter 3, then start Unit 4' });
    const titleBox = h('input', { type: 'text', class: 'plan-titlebox', maxlength: '100', 'aria-label': `${aria}title`, placeholder: 'Title (optional), like "Fractions on a number line"' });
    const lockBox = h('input', { type: 'checkbox', 'aria-label': `${aria}lock this plan to this day` });
    const privBox = h('input', { type: 'checkbox', 'aria-label': `${aria}hide from students` });
    const extras = h('fieldset', { class: 'plain plan-extras' }, h('legend', { class: 'small' }, 'Extras'),
      h('label', { class: 'check small' }, privBox, h('span', null, 'Hide from students (only you see it)')),
      h('label', { class: 'check small' }, lockBox, h('span', null, 'Lock this plan to this day (bumping goes around it)')));
    const goal = h('input', { type: 'text', maxlength: '200', 'aria-label': `${aria}goal`, placeholder: 'Goal: what students should know or finish' });
    const hw = h('input', { type: 'text', maxlength: '300', 'aria-label': `${aria}homework`, placeholder: 'Homework (leave empty for none)' });
    const assess = h('select', { 'aria-label': `${aria}quiz or test` }, h('option', { value: '' }, 'No quiz or test'), h('option', { value: 'quiz' }, 'Quiz today'), h('option', { value: 'test' }, 'Test today'));
    const rows = [0, 1, 2].map((i) => ({
      url: h('input', { type: 'url', maxlength: '300', inputmode: 'url', 'aria-label': `${aria}link ${i + 1} address`, placeholder: 'Link for students: https://…' }),
      name: h('input', { type: 'text', maxlength: '40', 'aria-label': `${aria}link ${i + 1} name`, placeholder: 'Name (optional)' })
    }));
    // the steps of the class, in order (up, down, or drag by the handle)
    const steps = [];
    const stepList = h('div', { class: 'plan-steps-edit' });
    const stepsWrap = h('div', { class: 'plan-agenda' }, h('span', { class: 'small' }, 'Steps, in order'), stepList,
      h('button', { class: 'linklike small', type: 'button', onclick: () => { if (steps.length < 8) { addStep(''); onInput(); steps[steps.length - 1].focus(); } } }, '+ Add a step'));
    function addStep(text) {
      const input = h('input', { type: 'text', maxlength: '120', 'aria-label': `${aria}step ${steps.length + 1}`, placeholder: 'What happens next?' });
      input.value = text;
      steps.push(input);
      repaintSteps();
    }
    function move(i, to) {
      if (to < 0 || to >= steps.length) return;
      const [x] = steps.splice(i, 1);
      steps.splice(to, 0, x);
      repaintSteps(); onInput();
    }
    function repaintSteps() {
      stepList.replaceChildren(...steps.map((input, i) => {
        input.setAttribute('aria-label', `${aria}step ${i + 1}`);
        const row = h('div', { class: 'plan-step', draggable: 'true' },
          h('span', { class: 'plan-grip', 'aria-hidden': 'true', title: 'Drag to reorder' }, '⠿'), h('span', { class: 'small plan-stepno' }, `${i + 1}.`), input,
          h('button', { class: 'plan-mini', type: 'button', 'aria-label': `Move step ${i + 1} up`, disabled: i === 0, onclick: () => move(i, i - 1) }, '↑'),
          h('button', { class: 'plan-mini', type: 'button', 'aria-label': `Move step ${i + 1} down`, disabled: i === steps.length - 1, onclick: () => move(i, i + 1) }, '↓'),
          h('button', { class: 'plan-mini', type: 'button', 'aria-label': `Remove step ${i + 1}`, onclick: () => { steps.splice(i, 1); repaintSteps(); onInput(); } }, '×'));
        row.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', String(i)); e.dataTransfer.effectAllowed = 'move'; });
        row.addEventListener('dragover', (e) => e.preventDefault());
        row.addEventListener('drop', (e) => { e.preventDefault(); const from = Number(e.dataTransfer.getData('text/plain')); if (Number.isInteger(from) && from !== i) move(from, i); });
        return row;
      }));
      stepsWrap.querySelector('button.linklike').hidden = steps.length >= 8;
    }
    let shown = 1;
    const addLink = h('button', { class: 'linklike small', type: 'button', onclick: () => { shown = Math.min(3, shown + 1); layout(); rows[shown - 1].url.focus(); } }, '+ Another link');
    const more = h('div', { class: 'plan-more' },
      h('label', { class: 'small' }, 'Goal', goal), opts.full ? null : stepsWrap, h('label', { class: 'small' }, 'Homework', hw), h('label', { class: 'small' }, 'Quiz or test', assess),
      h('div', { class: 'plan-links' }, h('span', { class: 'small' }, 'Links (https only; students tap them)'),
        rows.map((r) => h('div', { class: 'plan-link-row' }, r.url, r.name)), addLink),
      h('p', { class: 'small muted' }, 'Links only, no file uploads. Students will see them. No student names or grades.'), extras);
    const chips = h('span', { class: 'plan-chips small' });
    let open = !!opts.full;
    const toggle = h('button', { class: 'linklike small plan-toggle', hidden: !!opts.full, type: 'button', 'aria-expanded': 'false', onclick: () => { open = !open; layout(); } });
    // lessons: this plan's place in its course, shared with the other sections (see src/plans.js)
    const L = { lesson: init.lesson || null, own: !!init.own, off: false, none: !!init.none };
    const course = S.courses.find((c) => c.blocks.includes(b));
    function layout() {
      const cur = read();
      shown = Math.max(shown, 1, cur.links.length);
      rows.forEach((r, i) => { r.url.parentElement.hidden = i >= shown; });
      addLink.hidden = shown >= 3;
      more.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.textContent = open ? 'Hide goal, homework, quiz, links' : '+ Goal, homework, quiz, links';
      const bits = [cur.assess ? ASSESS[cur.assess] : null, cur.objective ? 'Goal' : null, cur.agenda.length ? plural(cur.agenda.length, 'step', 'steps') : null, cur.homework ? 'Homework' : null, cur.private ? 'Hidden from students' : null, cur.locked ? 'Locked' : null, cur.links.length ? plural(cur.links.length, 'link', 'links') : null].filter(Boolean);
      chips.textContent = open || !bits.length ? '' : bits.join(' · ');
    }
    const read = () => clean({ title: titleBox.value, locked: lockBox.checked, private: privBox.checked, text: box.value, objective: goal.value, homework: hw.value, assess: assess.value, links: rows.map((r) => ({ url: r.url.value, label: r.name.value })), agenda: steps.map((x) => x.value), lesson: L.lesson, own: L.own, off: L.off, none: L.none });
    function write(plan) {
      const p = clean(plan);
      titleBox.value = p.title; lockBox.checked = p.locked; privBox.checked = p.private;
      box.value = p.text; goal.value = p.objective; hw.value = p.homework; assess.value = p.assess;
      rows.forEach((r, i) => { r.url.value = p.links[i] ? p.links[i].url : ''; r.name.value = p.links[i] ? p.links[i].label : ''; });
      steps.length = 0; p.agenda.forEach((x) => addStep(x)); repaintSteps();
      L.lesson = p.lesson; L.own = p.own; L.off = p.off; L.none = p.none;
      if (p.objective || p.homework || p.assess || p.links.length || p.agenda.length || p.locked || p.private) open = true;
      shown = Math.max(1, p.links.length);
      layout(); paintLesson();
    }

    const lessonBar = h('div', { class: 'plan-lesson', hidden: !course });
    let suggestion = null;
    function paintLesson() {
      if (!course) { // this class counts its own lessons: the number, and a way to leave a day out
        const has = !isBlank(read());
        lessonBar.hidden = !(has && (L.none || L.lesson));
        if (L.none) fill(lessonBar, h('span', { class: 'small muted' }, 'Not a lesson: this day is left out of the lesson numbers. '),
          h('button', { class: 'linklike small', type: 'button', onclick: () => { L.none = false; paintLesson(); onInput(); } }, 'Count it as a lesson'));
        else if (L.lesson) fill(lessonBar, h('strong', null, `Lesson ${L.lesson}`), ' ',
          h('button', { class: 'linklike small', type: 'button', title: 'Leave this day out of the lesson numbers (a review day, a film, a work day)', onclick: () => { L.none = true; paintLesson(); onInput(); } }, 'Not a lesson'));
        return;
      }
      const others = course.blocks.filter((x) => x !== b && S.classes[x]).map((x) => binfo(x).label);
      lessonBar.hidden = false;
      if (L.lesson) {
        fill(lessonBar, h('strong', null, `Lesson ${L.lesson}`), ' ',
          L.own ? h('span', { class: 'plan-own' }, 'Your own version for this class only') : h('span', { class: 'small muted' }, `Same in ${others.length ? others.join(', ') : 'your other classes'}: edits here change them all`),
          ' ', L.own
            ? h('button', { class: 'linklike small', type: 'button', onclick: (e) => busy(e.currentTarget, async () => { await save(); const res = await api('PUT', '/api/plans', { block: b, date: d, ...read(), own: false }); remember(d, b, res, res); saved = clean(res); write(res); state.textContent = 'Saved ✓'; toast('Back to the shared lesson'); }) }, 'Put back to the shared lesson')
            : h('button', { class: 'linklike small', type: 'button', title: 'Keep a different version for just this class', onclick: () => { L.own = true; paintLesson(); onInput(); } }, 'Only this class'));
      } else if (suggestion) {
        const n = suggestion.n;
        if (isBlank(read()) || L.off) {
          fill(lessonBar, L.off
            ? [h('span', { class: 'small muted' }, 'This day is not a lesson. '), h('button', { class: 'linklike small', type: 'button', onclick: () => { L.off = false; paintLesson(); onInput(); } }, `Make it Lesson ${n}`)]
            : [h('span', { class: 'small' }, `What you write here is Lesson ${n}, and your other linked classes get it on their next class day. `),
              h('button', { class: 'linklike small', type: 'button', onclick: () => { L.off = true; paintLesson(); onInput(); } }, 'Not a lesson')]);
        } else {
          fill(lessonBar, h('span', { class: 'small muted' }, 'This plan is not one of the lessons. '),
            h('button', { class: 'linklike small', type: 'button', onclick: () => { L.lesson = n; L.off = false; paintLesson(); onInput(); } }, `Make it Lesson ${n}`));
        }
      } else lessonBar.hidden = true;
    }
    if (course && !L.lesson) api('GET', `/api/plans/lessons/next?block=${encodeURIComponent(b)}&date=${d}`).then((r) => { if (r && r.n) { suggestion = r; paintLesson(); } }).catch(() => {});
    write(init);

    const state = h('span', { class: 'plan-state small muted', 'aria-live': 'polite' }, isBlank(init) ? '' : 'Saved');
    let timer = null, saved = clean(init), saving = null;
    const save = async () => {
      clearTimeout(timer);
      if (saving) await saving.catch(() => {});
      const cur = read();
      if (same(cur, saved)) { S.pending.delete(k); status(); return; }
      const before = saved;
      state.textContent = 'Saving…';
      status();
      saving = (async () => {
        try {
          await savePlan(d, b, cur);
          saved = clean(S.plans[k] || cur);
          if (S.plans[k] && same(read(), cur) && !same(S.plans[k], cur)) { write(S.plans[k]); saved = clean(S.plans[k]); } // a shared lesson brought its own content
          L.lesson = saved.lesson; L.own = saved.own; L.off = saved.lesson ? false : L.off; L.none = saved.none;
          S.pending.delete(k); S.failed.delete(k);
          if (isBlank(cur)) fill(state, 'Removed ', isBlank(before) ? null : h('button', { class: 'linklike', type: 'button', onclick: () => set(before) }, 'Undo'));
          else state.textContent = 'Saved ✓';
          paintLesson();
          if (opts.onSaved) opts.onSaved();
        } catch (e) {
          S.failed.add(k);
          fill(state, h('span', { class: 'bad' }, `Not saved: ${e.message} `), h('button', { class: 'linklike', type: 'button', onclick: save }, 'Try again'));
        }
      })();
      await saving;
      saving = null;
      actions();
      status();
    };
    const set = (plan) => { write(plan); S.pending.add(k); actions(); return save(); };
    const copyBtn = h('button', {
      class: 'linklike small', type: 'button',
      onclick: () => { const p = lastPlan(d, b); if (p) set(plain(p.plan)); else toast('No earlier plan for this class yet'); }
    }, 'Copy from last class');
    const sameBtns = twins(d, b).filter((x) => !(course && course.blocks.includes(x.block))).map((x) => h('button', {
      class: 'linklike small', type: 'button', title: `Put this plan on ${hourOf(x)} too`,
      onclick: async (e) => {
        const plan = plain(read());
        const other = S.boxes.get(key(d, x.block));
        await busy(e.currentTarget, async () => {
          if (other && other.set) await other.set(plan); else await savePlan(d, x.block, plan);
          toast(`${hourOf(x)} has the same plan`);
        });
      }
    }, `Same for ${hourOf(x)}`));
    // later days (in what's on screen) this class meets and has no plan yet
    const later = () => S.days.filter((x) => x > d && meetsOn(x, b) && !S.plans[key(x, b)]);
    const laterBtn = h('button', {
      class: 'linklike small', type: 'button', title: 'Put this plan on the days after this one where this class has no plan yet, to edit there',
      onclick: (e) => busy(e.currentTarget, async () => {
        await save(); await flushAll();
        const days = later();
        await savePlans(days.map((x) => ({ date: x, block: b, plan: plain(read()) })));
        toast(`Copied to ${plural(days.length, 'day', 'days')}`);
        if (opts.onChanged) opts.onChanged(); else render();
      })
    });
    const moveInput = h('input', { type: 'date', class: 'plan-move', 'aria-label': 'Move this plan to another day', hidden: true, min: today(), onchange: (e) => {
      const to = e.currentTarget.value;
      if (!to || to === d) return;
      busy(e.currentTarget, async () => {
        await save(); await flushAll();
        if (S.plans[key(to, b)] && !confirm(`${S.classes[b].name} already has a plan on ${fmtLongDay(to)}. Replace it?`)) return;
        const plan = read();
        if (plan.lesson && linked(b)) { await savePlan(to, b, plan); await savePlan(d, b, blank()); } // a course's lesson keeps its number
        else await savePlans([{ date: to, block: b, plan }, { date: d, block: b, plan: blank() }]);
        toast(`Moved to ${fmtShortDay(to)}`);
        if (opts.onChanged) opts.onChanged(); else render();
      });
    } });
    const moveBtn = h('button', { class: 'linklike small', type: 'button', onclick: () => { moveInput.hidden = !moveInput.hidden; if (!moveInput.hidden) { if (moveInput.showPicker) { try { moveInput.showPicker(); } catch { /* needs a tap */ } } moveInput.focus(); } } }, 'Move to another day');
    const clearBtn = h('button', { class: 'linklike small', type: 'button', onclick: () => set(blank()) }, 'Clear');
    const skipBtn = h('button', {
      class: 'linklike small', type: 'button', title: 'No new lesson on this day (an assembly, a trip): this class\'s later lessons move back one day',
      onclick: (e) => busy(e.currentTarget, async () => {
        if (!confirm(course ? `Skip a lesson on ${fmtLongDay(d)} for this class? Its later lessons count one back, so it picks up where it left off. The other classes are not changed.`
          : `No new lesson on ${fmtLongDay(d)} for this class? Its plans from this day on move to the next class day, so it picks up where it left off. The other classes are not changed.`)) return;
        await save(); await flushAll();
        await api('POST', '/api/plans/lessons/skip', { block: b, date: d });
        toast('Skipped');
        if (opts.onChanged) opts.onChanged(); else await load();
      })
    }, 'Skip this day');
    // what makes sense right now: copy into an empty box; share, move or clear a filled one
    function actions() {
      const empty = isBlank(read());
      copyBtn.hidden = !empty || !lastPlan(d, b);
      for (const btn of sameBtns) btn.hidden = empty;
      const n = later().length;
      laterBtn.hidden = empty || !n;
      laterBtn.textContent = `Copy to ${plural(n, 'later day', 'later days')}`;
      moveBtn.hidden = empty; if (empty) moveInput.hidden = true;
      clearBtn.hidden = empty;
      skipBtn.hidden = !(course ? L.lesson || empty : L.lesson && !empty);
    }
    const onInput = () => { state.textContent = ''; S.pending.add(k); layout(); actions(); status(); clearTimeout(timer); timer = setTimeout(save, 800); };
    // (the full editor: the steps go under the text, where there is room)
    const wrap = h('div', { class: 'plan-box' }, lessonBar, h('div', { class: 'plan-main' }, titleBox, box, opts.full ? stepsWrap : null), h('div', { class: 'plan-more-bar' }, toggle, chips), more);
    wrap.addEventListener('input', onInput);
    wrap.addEventListener('change', onInput);
    wrap.addEventListener('focusout', (e) => { if (!wrap.contains(e.relatedTarget)) save(); });
    actions();
    // (the server counted again: a class on its own shows its new number)
    const lesson = (n) => { if (course || S.pending.has(k)) return; L.lesson = n; saved = { ...saved, lesson: n }; paintLesson(); };
    S.boxes.set(k, { set, box, actions, flush: save, lesson });
    const actionEls = h('span', { class: 'plan-actions' }, copyBtn, sameBtns, laterBtn, moveBtn, clearBtn, skipBtn);
    if (opts.menu) return { main: wrap, state, actionEls, moveInput, read, set, save, flush: save, empty: () => isBlank(read()) };
    return [wrap, h('div', { class: 'plan-foot' }, state, actionEls), moveInput];
  }

  // Exactly what students get for this class on this day: the "In class:" lines under the class on their
  // Today page (under the name they typed for it), and the entry on their calendar.
  function studentView(d, b) {
    const plan = S.plans[key(d, b)];
    const r = S.reach && S.reach.classes[b];
    const who = !r ? null : r.students ? `${plural(r.students, 'student sees', 'students see')} this.` : null; // (no students yet: nothing to say)
    if (!plan) return h('div', { class: 'plan-preview empty small muted' }, 'No plan: students just see the class, with nothing under it.');
    const c = S.classes[b], bi = binfo(b), meta = S.meta[key(d, b)];
    if (meta && !meta.meets) return h('div', { class: 'plan-preview empty small' }, h('strong', null, "Students won't see this: "), 'the class doesn\'t meet that day.');
    // the calendar entry's title, as the server writes it (src/plans.js calendarItems)
    const first = Array.from(headline(plan));
    const line = first.length > 80 ? `${first.slice(0, 79).join('').trim()}…` : first.join('');
    const calTitle = `Plan · ${c.name}${meta && Number.isInteger(meta.hour) ? `, Hour ${meta.hour}` : ''}: ${plan.assess ? `${ASSESS[plan.assess]}${first.length ? ' · ' : ''}` : ''}${line}`;
    return h('div', { class: 'plan-preview' },
      h('div', { class: 'pv-today' },
        h('div', null, colorDot(bi.color), h('strong', null, c.name)),
        h('div', { class: 'small muted' }, [bi.label, S.reach && S.reach.lastName].filter(Boolean).join(' · ')),
        h('div', { class: 'plan-line' }, h('strong', null, 'In class: '), planParts(plan))),
      h('div', { class: 'small muted pv-cal' }, 'Calendar: ', h('span', { class: 'pv-cal-title' }, calTitle)),
      who ? h('div', { class: 'small muted' }, who) : null);
  }

  // ---- who sees it
  function reachBadge(block) {
    const r = S.reach && S.reach.classes[block];
    if (!r) return null;
    const fix = r.otherNames.length || r.noTeacher || r.unsure || (r.otherBlocks || []).length || (r.namedDifferently || []).some((o) => o.yours) || (r.differentClass || []).length;
    if (!r.students && !fix) return null; // no students on the site yet isn't a problem to flag
    return h('button', {
      class: 'reach-badge' + (fix ? ' fix' : ''), type: 'button',
      title: fix ? 'See who is missing and how to fix it' : 'Students who have this class on MHS Today',
      onclick: () => { S.block = block; if (S.view === 'class') go(S.day); else { S.view = 'class'; go(S.day); } }
    }, r.students ? `${plural(r.students, 'student sees', 'students see')} it` : 'Check who sees it');
  }
  function reachPanel(block) {
    const r = S.reach && S.reach.classes[block];
    const c = S.classes[block], b = binfo(block);
    if (!r) return null;
    const last = S.reach.lastName || 'your last name';
    const lines = [];
    if (r.students) lines.push(h('p', null, h('strong', null, plural(r.students, 'student', 'students')), ` ${r.students === 1 ? 'has' : 'have'} you for ${b.label} on MHS Today and ${r.students === 1 ? 'sees' : 'see'} these plans.`));
    for (const o of r.otherNames) {
      lines.push(h('div', { class: 'reach-fix' },
        h('p', null, `Another teacher on MHS Today is also named ${last}, so students only see your plans when their class name matches yours ("${c.name}"). `,
          h('strong', null, `${plural(o.students, 'student', 'students')} with ${last} for ${b.label} ${o.students === 1 ? 'calls' : 'call'} it "${o.name}"`),
          ` and ${o.students === 1 ? "doesn't" : "don't"} see these plans.`),
        h('button', {
          class: 'btn small', type: 'button',
          onclick: (e) => {
            if (!confirm(`Rename your ${b.label} class from "${c.name}" to "${o.name}"?\n\n${o.students === 1 ? 'The student who calls' : `The ${o.students} students who call`} it "${o.name}" will then see your plans. Your plans for this class are kept.`)) return;
            busy(e.currentTarget, async () => {
              const res = await api('PUT', '/api/plans/class-name', { block, name: o.name });
              S.classes[block].name = res.name;
              S.reach = await api('GET', '/api/plans/reach');
              toast(`Renamed to "${res.name}"`);
              render();
            });
          }
        }, `Rename my class to "${o.name}"`)));
    }
    for (const o of r.otherBlocks || []) {
      const other = binfo(o.block);
      lines.push(h('p', null, colorDot(other.color),
        h('span', null, h('strong', null, `${plural(o.students, 'student has', 'students have')} ${c.name} with you in ${other.label}, not ${b.label},`),
          ` so they don't see these plans. If ${b.label} is right, they need to fix the color on their My classes page; if they're right, change yours on `,
          h('a', { href: 'schedule.html' }, 'My classes'), '.')));
    }
    // students with you in this color whose class is clearly another one ("English 11" for "English 10"):
    // they don't get these plans
    for (const o of r.differentClass || []) {
      const mine = o.yours ? binfo(o.yours) : null;
      lines.push(h('p', { class: 'reach-fix' }, h('span', null,
        h('strong', null, `${plural(o.students, 'student', 'students')} with ${last} for ${b.label} ${o.students === 1 ? 'calls' : 'call'} it "${o.name}"${mine ? `, the name of your ${mine.label} class,` : ''}`),
        ` so they don't see your ${c.name} plans. `,
        mine ? `They probably put it in ${b.label} by mistake: ask them to move it to ${mine.label} on My classes.`
          : `If it is your ${c.name} class, ask them to fix the name on My classes.`)));
    }
    for (const o of r.namedDifferently || []) {
      const who = `${plural(o.students, 'student who sees', 'students who see')} these plans ${o.students === 1 ? 'calls' : 'call'} the class "${o.name}"`;
      if (o.yours) {
        const mine = binfo(o.yours);
        lines.push(h('p', { class: 'reach-fix' }, h('span', null, h('strong', null, `${who}, the name of your ${mine.label} class.`),
          ` Plans are matched by color and your last name, so ${o.students === 1 ? 'that student probably put it' : 'they probably put it'} in ${b.label} by mistake and ${o.students === 1 ? 'sees' : 'see'} your ${c.name} plans instead. Ask them to move it to ${mine.label} on My classes.`)));
      } else {
        lines.push(h('p', { class: 'small muted' }, `${who}. That's fine: you're the only ${last} teacher, so a name that could be this class ("Eng 10" for "English 10") is enough.`));
      }
    }
    if (r.unsure) {
      const first = S.reach.firstName || 'your first name';
      lines.push(h('p', { class: 'reach-fix' }, h('span', null, h('strong', null, `${plural(r.unsure, 'student lists', 'students list')} "${last}" for ${b.label} but ${r.unsure === 1 ? "doesn't" : "don't"} get these plans:`),
        ` another ${last} on MHS Today has a class with the same name there, so it can't tell which of you is their teacher. They'll get your plans once their teacher says "${first} ${last}" or "${first.slice(0, 1)}. ${last}" on My classes.`)));
    }
    if (r.noTeacher) {
      lines.push(h('p', { class: 'small muted' }, `${plural(r.noTeacher, 'student has', 'students have')} ${c.name} in ${b.label} without a teacher. They'll see your plans once they add "${last}" as the teacher.`));
    }
    lines.push(h('p', { class: 'small muted reach-who' }, `Any student who lists you as the teacher of this ${b.key === ADVISORY ? 'advisory' : 'color block'} on their My classes sees these plans. Schedules aren't checked against a class list, so write for the whole class and leave out student names, grades and other private details.`));
    return h('div', { class: 'reach-panel' }, lines);
  }

  // ---- the two views
  // plans stranded on the days between the school day before `d` and `d` (days off, weekends): said here,
  // since ‹ › pass over those days
  function strandedBefore(d, only) {
    const out = [];
    for (let x = addDays(d, -1), i = 0; i < 21; x = addDays(x, -1), i++) {
      const di = dayInfo(S.info.calendar, x);
      if (only ? meetsOn(x, only) : di.schoolDay) break;
      for (const b of unseenBlocks(x, di)) if (!only || b === only) out.unshift(unseenNote(x, di, b));
    }
    return out;
  }
  function renderWeek(days) {
    const t = today();
    return h('div', { class: 'plan-week one' }, strandedBefore(days[0]), days.map((d) => {
      const di = dayInfo(S.info.calendar, d);
      const kind = dayKind(di);
      const head = h('div', { class: 'pd-head' }, h('strong', null, d === t ? `Today · ${fmtShortDay(d)}` : fmtShortDay(d)),
        h('span', { class: 'small muted pd-kind' }, di.schoolDay ? [di.dayLetter ? `Day ${di.dayLetter}` : 'Day ?', kind ? [' ', h('span', { class: 'day-kind' }, kind)] : null] : di.label || 'No school'));
      let body;
      if (!di.schoolDay) body = h('p', { class: 'small muted' }, di.mineOff ? `Your day off${di.label ? `: ${di.label}` : ''}. Only you see this.` : di.label ? `No school: ${di.label}.` : 'No school.');
      else if (!di.dayLetter) body = h('p', { class: 'small muted' }, "The day letter isn't set yet, so there's no telling which classes meet. Plans can be added once an admin sets it.");
      else {
        const { list, skipped } = meetingOn(di);
        body = [
          di.scheduleType === 'early_release' ? h('p', { class: 'small muted pd-note' }, 'Early release: every class is shorter.') : null,
          list.map(({ block, hour, period }) => {
            const b = binfo(block);
            const name = S.classes[block].name;
            const label = hour === ADVISORY && norm(name) === 'advisory' ? 'Advisory' : `${hour == null ? period.label : hourName(hour)} · ${name}`;
            const when = h('span', { class: 'small muted pd-time' }, times(period));
            if (free(S.classes[block].name)) return h('div', { class: 'pd-class small muted' }, h('span', null, colorDot(b.color), label), when);
            return h('div', { class: 'pd-class' }, h('div', { class: 'pd-label' }, h('span', { class: 'small' }, colorDot(b.color), h('strong', null, label)), reachBadge(block)), when, planBox(d, block, label));
          }),
          skipped.filter(({ block }) => !free(S.classes[block].name)).map(({ block, hour }) => h('p', { class: 'small muted' }, colorDot(binfo(block).color),
            `Hour ${hour} · ${S.classes[block].name}: doesn't meet on the ${kind || 'special'} schedule.`)),
          !list.length && !skipped.length ? h('p', { class: 'small muted' }, 'None of your classes meet today.') : null
        ];
      }
      return h('section', { class: 'plan-day' + (d === t ? ' today' : '') + (di.schoolDay ? '' : ' off'), 'aria-label': fmtLongDay(d) }, head, body, unseen(d, di));
    }));
  }
  // Plans students won't see: written for a day that has since become a day off, or a class that doesn't
  // meet that day (the day letter or schedule changed). Said plainly, with Move to next class / Remove it.
  function unseenBlocks(d, di) {
    if (di.schoolDay && !di.dayLetter) return []; // nobody can tell yet: students see them
    const boxed = new Set(di.schoolDay ? meetingOn(di).list.map((x) => x.block) : []);
    return Object.keys(S.plans).filter((k) => k.startsWith(`${d}|`)).map((k) => k.split('|')[1]).filter((b) => S.classes[b] && !boxed.has(b));
  }
  // the class's next meeting after `d` with no plan yet (within about three months)
  function nextFree(d, b) {
    for (let x = addDays(d, 1), i = 0; i < 90; x = addDays(x, 1), i++) if (meetsOn(x, b) && !S.plans[key(x, b)]) return x;
    return null;
  }
  function unseenNote(d, di, b) {
    const plan = S.plans[key(d, b)];
    const next = nextFree(d, b);
    return h('div', { class: 'plan-unseen small' },
      h('p', null, h('strong', null, `Students won't see your ${S.classes[b].name} plan for ${fmtShortDay(d)}: `),
        di.schoolDay ? "the class doesn't meet that day (the school calendar changed)." : `there's no school${di.label ? ` (${di.label})` : ''}.`, ` "${headline(plan).slice(0, 60)}"`),
      h('span', { class: 'plan-actions' },
        next ? h('button', {
          class: 'linklike small', type: 'button', title: `Move it to ${fmtLongDay(next)}`,
          onclick: (e) => busy(e.currentTarget, async () => { if (plan.lesson && linked(b)) { await savePlan(d, b, blank()); await savePlan(next, b, plan); } else await savePlans([{ date: next, block: b, plan }, { date: d, block: b, plan: blank() }]); toast(`Moved to ${fmtShortDay(next)}`); render(); })
        }, `Move to next class (${fmtShortDay(next)})`) : null,
        h('button', {
          class: 'linklike small', type: 'button',
          onclick: (e) => busy(e.currentTarget, async () => { await savePlan(d, b, blank()); toast('Plan removed'); render(); })
        }, 'Remove it')));
  }
  const unseen = (d, di) => unseenBlocks(d, di).map((b) => unseenNote(d, di, b));
  // the next (dir 1) or previous (-1) day this class meets, counting `d` itself when `self`; null: none
  // within about four months. Before the day letters are set nobody can tell, so every school day counts.
  function classDay(b, d, dir, self) {
    const known = MHSCalendar.letterFixes(S.info.calendar).length > 0;
    for (let x = self ? d : addDays(d, dir), i = 0; i < 125; x = addDays(x, dir), i++) {
      if (known ? meetsOn(x, b) : dayInfo(S.info.calendar, x).schoolDay) return x;
    }
    return null;
  }
  function renderClass() {
    const block = S.block, c = S.classes[block], b = binfo(block), t = today(), d = S.day;
    const di = dayInfo(S.info.calendar, d);
    const at = di.schoolDay && di.dayLetter ? meetingOn(di).list.find((x) => x.block === block) : null;
    if (!di.schoolDay || (di.dayLetter && !at)) return [reachPanel(block), h('p', { class: 'muted' }, `${c.name} has no class days around ${fmtShortDay(d)}.`)];
    const kind = block === ADVISORY && di.scheduleType === 'advisory' ? '' : dayKind(di); // (Advisory on an advisory day says it once)
    const when = at ? [`${di.dayLetter ? `Day ${di.dayLetter} · ` : ''}${hourOf(at)}`, h('br'), times(at.period), kind ? [' · ', h('span', { class: 'day-kind' }, kind)] : null] : 'Day letter not set yet';
    const next = classDay(block, d, 1), prev = classDay(block, d, -1);
    const row = h('div', { class: 'plan-row' + (d === t ? ' today' : '') + (d < t ? ' past' : '') },
      h('div', { class: 'pr-date' }, h('strong', null, d === t ? `Today · ${fmtShortDay(d)}` : fmtShortDay(d)), h('div', { class: 'small muted' }, when)),
      at ? h('div', { class: 'pd-class' }, planBox(d, block, b.key === ADVISORY ? c.name : `${c.name} (${b.label})`)) : h('p', { class: 'small muted' }, 'Plans can be added once an admin sets the day letter.'));
    const peek = (x, label) => {
      if (!x) return null;
      const p = S.plans[key(x, block)];
      return h('button', { class: 'plan-peek', type: 'button', onclick: () => go(x) }, h('span', { class: 'small muted' }, `${label} · ${fmtShortDay(x)}`),
        h('span', { class: 'plan-peek-title' }, p ? `${p.lesson ? `Lesson ${p.lesson}: ` : ''}${headline(p) || 'Plan'}` : 'No plan yet'));
    };
    return [reachPanel(block), h('div', { class: 'plan-rows' }, strandedBefore(d, block), row),
      h('div', { class: 'plan-peeks' }, peek(prev, 'Last class'), peek(next, 'Next class'))];
  }

  // "Copy last week": each class's plans from last week, meeting by meeting, into this week's empty boxes.
  function lastWeekCopies() {
    const before = weekdays(addDays(S.start, -7), 1), now = weekdays(S.start, 1);
    const out = [];
    for (const { key: b } of plannable()) {
      const was = before.filter((d) => meetsOn(d, b)), will = now.filter((d) => meetsOn(d, b));
      will.forEach((d, i) => {
        const plan = was[i] && S.plans[key(was[i], b)];
        // lessons of linked classes follow the course by themselves, and "no new lesson" notes are not for copying
        if (plan && !(plan.lesson && linked(b)) && plan.text !== SKIP_NOTE && !S.plans[key(d, b)]) out.push({ date: d, block: b, plan: plain(plan) });
      });
    }
    return out;
  }
  async function copyLastWeek(e) {
    await flushAll();
    const copies = lastWeekCopies();
    if (!copies.length) { toast("Nothing to copy: last week has no plans that fit this week's empty days (lessons of linked classes fill in by themselves)"); return; }
    if (!confirm(`Copy ${plural(copies.length, 'plan', 'plans')} from the week of ${short(addDays(S.start, -7))} into this week's empty boxes, class by class? Plans you've already written here stay as they are.`)) return;
    await busy(e.currentTarget, async () => {
      for (let i = 0; i < copies.length; i += 50) await savePlans(copies.slice(i, i + 50));
      toast(`Copied ${plural(copies.length, 'plan', 'plans')} from last week`);
      render();
    });
  }

  // ---- print: the week as one table, class by day (what's on screen is for typing, this is for the desk)
  function printWeek(only) {
    const days = only || weekdays(S.start, 1);
    const mine = plannable();
    const cell = (d, b) => {
      const at = meetsOn(d, b.key);
      if (!at) return h('td', { class: 'pp-off' }, '–');
      const plan = S.plans[key(d, b.key)];
      return h('td', null, h('div', { class: 'small' }, hourOf(at), plan && plan.lesson ? h('strong', null, ` · Lesson ${plan.lesson}`) : null, plan && plan.private ? h('em', { class: 'pp-note' }, ' · hidden from students') : null), plan ? planParts(plan, true) : h('span', { class: 'muted' }, ''));
    };
    fill($('print-area'),
      h('h1', null, only ? `Lesson plans: ${fmtLongDay(days[0])}` : `Lesson plans: week of ${short(days[0])}`),
      h('p', { class: 'small' }, `${me.name || 'Teacher'} · printed ${fmtShortDay(today())} · MHS Today`),
      h('table', { class: 'print-grid' },
        h('thead', null, h('tr', null, h('th', null, 'Class'), days.map((d) => { const di = dayInfo(S.info.calendar, d); return h('th', null, fmtShortDay(d), h('div', { class: 'small' }, di.schoolDay ? [di.dayLetter ? `Day ${di.dayLetter}` : '', dayKind(di)].filter(Boolean).join(' · ') : (di.label || 'No school'))); }))),
        h('tbody', null, mine.map((b) => h('tr', null, h('th', null, S.classes[b.key].name, b.label && b.label !== S.classes[b.key].name ? h('div', { class: 'small' }, b.label) : null), days.map((d) => cell(d, b)))))));
    document.body.classList.add('print-plans');
    try { window.print(); } finally { document.body.classList.remove('print-plans'); }
  }

  // ---- first time: one screen that says what this page does
  const INTRO_KEY = 'mhs-plan-intro';
  function intro() {
    let seen = false;
    try { seen = localStorage.getItem(INTRO_KEY) === '1'; } catch { /* storage blocked */ }
    const el = $('plan-intro');
    if (!el) return;
    const planned = Object.keys(S.plans).length;
    el.hidden = seen || planned > 0 || S.preview;
    if (el.hidden || el.childElementCount) return;
    fill(el, h('h2', null, 'Plan your week in a minute'),
      h('ol', { class: 'plan-steps' },
        h('li', null, h('strong', null, 'Tap "Add plan" on a class and day.'), ' Each class is a row; each day it meets is a box.'),
        h('li', null, h('strong', null, 'Type a title, the plan and homework, then Save.'), ' "Full editor" has the goal, steps, quiz, links and repeating.'),
        h('li', null, h('strong', null, 'Lost a day?'), ' The ⚙ next to the day bumps its plans to the next class day. Drag a box to move or copy it.'),
        h('li', null, h('strong', null, 'Students see it on Today.'), ' The editor shows exactly what they see, and the badge on each class says how many students get it.')),
      h('p', { class: 'small muted' }, 'Teaching the same course in several hours? "More" has Lessons, so one lesson is written once for all of them.'),
      h('div', { class: 'row' },
        S.view === 'grid' ? h('button', { class: 'btn', type: 'button', onclick: () => { const c = document.querySelector('.pb-add'); if (c) c.click(); } }, 'Show me') : null,
        h('button', { class: 'btn secondary', type: 'button', onclick: () => { try { localStorage.setItem(INTRO_KEY, '1'); } catch { /* storage blocked */ } el.hidden = true; } }, 'Got it')));
  }

  // ---- the week grid (the home screen): one box per class and day. Classes run down the side and
  // days across the top, or the other way round (Display). A box has the class and its time that day,
  // the plan's title in bold, a few lines of it, and "HW:" last. Double-click a box to type in it;
  // Edit opens the whole plan; drag a box onto another day or class to move or copy it; the cog on
  // each day bumps, clears or prints that day. On a phone it's one day at a time, with the week's
  // days as tabs.
  const DISPLAY_KEY = 'mhs-plan-display';
  const D = { flip: false, dense: false };
  try { Object.assign(D, JSON.parse(localStorage.getItem(DISPLAY_KEY) || '{}')); } catch { /* storage blocked */ }
  const saveDisplay = () => { try { localStorage.setItem(DISPLAY_KEY, JSON.stringify({ flip: !!D.flip, dense: !!D.dense })); } catch { /* storage blocked */ } };
  const timesShort = (p) => `${formatTime(p.start).replace(/ [AP]M$/, '')}–${formatTime(p.end).replace(/ [AP]M$/, '')}`;
  const dayHeadText = (d, di) => [fmtShortDay(d), di.schoolDay ? [di.dayLetter ? `Day ${di.dayLetter}` : null, dayKind(di) || null].filter(Boolean).join(' · ') : null];
  // a plan stranded on a day its class doesn't meet (a day off or an exam day added after it was written)
  const strandedOn = (d, b) => { const m = S.meta[key(d, b)]; return !!S.plans[key(d, b)] && !!m && !m.meets; };
  let menuOpen = null; // the open pop-up menu (a day's cog, a box's "more")
  function closeMenu() { if (menuOpen) { menuOpen.remove(); menuOpen = null; } }
  document.addEventListener('click', (e) => { if (menuOpen && !menuOpen.contains(e.target) && !e.target.closest('[data-menu]')) closeMenu(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
  // a small menu under `anchor`: items are [label, fn, { danger }] (null entries are left out)
  function popMenu(anchor, label, items) {
    const again = menuOpen && menuOpen.anchor === anchor;
    closeMenu();
    if (again) return;
    const menu = h('div', { class: 'pb-menu', role: 'menu', 'aria-label': label },
      items.filter(Boolean).map(([text, fn, o]) => h('button', { class: 'linklike' + (o && o.danger ? ' danger' : ''), type: 'button', role: 'menuitem', onclick: () => { closeMenu(); fn(); } }, text)));
    menu.anchor = anchor;
    anchor.after(menu);
    menuOpen = menu;
    menu.querySelector('button').focus();
  }
  // after a bump, clear or drag the server can take exactly that step back
  async function acted(res, message) {
    S.srvUndo = res && res.undo ? res.undo : null;
    S.boxes.clear();
    await load();
    if (message) toast(message);
  }
  // The undo history lives on the server (it survives closing the page and a restart): the newest step
  // has an Undo link, and "History" lists the rest, to go back several steps at once.
  let undoTimer = null;
  function refreshUndo() {
    clearTimeout(undoTimer);
    undoTimer = setTimeout(async () => { try { S.undoSteps = (await api('GET', '/api/plans/undo')).steps; paintUndo(); } catch { /* the next load brings it */ } }, 400);
  }
  async function undo(steps) {
    await flushAll();
    const r = await api('POST', '/api/plans/undo', { steps });
    S.undoSteps = r.steps; S.srvUndo = null; S.boxes.clear();
    await load();
    toast(r.count > 1 ? `${r.count} steps undone` : `Undone: ${r.undone}`);
  }
  const ago = (at) => { const m = Math.max(0, Math.round((Date.now() + (S.info.offset || 0) - at) / 60000)); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
  function undoHistory() {
    const dlg = openPanel('Undo history',
      h('p', { class: 'small muted' }, 'Your last changes to lesson plans, newest first. They are kept for two weeks, also when you close the page.'),
      S.undoSteps.length ? h('ol', { class: 'pb-history' }, S.undoSteps.map((u, i) => h('li', { class: 'list-row' },
        h('div', null, h('strong', null, u.label), h('div', { class: 'small muted' }, ago(u.at))),
        h('button', { class: 'btn small secondary', type: 'button', onclick: (e) => busy(e.currentTarget, async () => { dlg.close(); await undo(i + 1); }) }, i ? `Undo these ${i + 1}` : 'Undo'))))
        : h('p', { class: 'muted' }, 'Nothing to undo.'));
  }
  function paintUndo() {
    const el = $('plan-undo'), top = S.undoSteps[0];
    el.hidden = !top || S.preview;
    if (el.hidden) return;
    fill(el, `${top.label}. `, h('button', { class: 'linklike', type: 'button', id: 'undo-btn', onclick: (e) => busy(e.currentTarget, () => undo(1)) }, 'Undo'),
      S.undoSteps.length > 1 ? [' · ', h('button', { class: 'linklike', type: 'button', id: 'undo-history', onclick: undoHistory }, `History (${S.undoSteps.length})`)] : null);
  }
  const bump = (d, b, dir) => api('POST', '/api/plans/bump', { date: d, ...(b ? { block: b } : {}), dir: dir || 'forward' });

  // the cog next to a day's name
  function dayMenu(anchor, d, di) {
    const has = plannable().some((b) => S.plans[key(d, b.key)]);
    popMenu(anchor, `${fmtLongDay(d)}: day actions`, [
      ['Bump: move this day\'s plans to the next class day', () => bumpDay(d)],
      has ? null : ['Got this day back: pull later plans in', () => busy(null, async () => { const r = await bump(d, null, 'back'); await acted(r, r.moved ? `${plural(r.moved, 'plan', 'plans')} moved back` : 'Nothing to move back'); })],
      has ? ['Clear this day…', () => clearDay(d), { danger: true }] : null,
      di.mineOff ? ['I\'m back: make this a class day again', () => dayBack(d)] : di.schoolDay ? ['Mark as my day off (sub, field trip)…', () => dayOff(d)] : null,
      ['Print this day', async () => { await flushAll(); printWeek([d]); }],
      ['Open in Days view', () => { S.view = 'week'; go(d); }]
    ]);
  }
  // the teacher's own day off: no class of theirs meets, bumps skip it, students get no plan for it
  function dayOff(d) {
    const label = h('input', { type: 'text', id: 'off-label', maxlength: '40', 'aria-label': 'What to call it', placeholder: 'Sub day', list: 'off-kinds' });
    const kinds = h('datalist', { id: 'off-kinds' }, ['Sub day', 'Field trip', 'Testing', 'Assembly', 'Out sick'].map((x) => h('option', { value: x })));
    const move = h('input', { type: 'checkbox', id: 'off-bump', checked: true });
    const dlg = openPanel(`${fmtLongDay(d)}: my day off`,
      h('p', null, 'For a day you are out or your classes do something else. None of your classes count as meeting, so bumps skip it and students get no plan for it. Only you see this.'),
      h('label', { class: 'small', for: 'off-label' }, 'What to call it'), label, kinds,
      h('label', { class: 'check' }, move, h('span', null, 'Bump this day\'s plans to each class\'s next day')));
    fill(dlg.querySelector('.sheet-foot'), h('button', { class: 'btn secondary', type: 'button', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { class: 'btn', type: 'button', id: 'off-go', onclick: (e) => busy(e.currentTarget, async () => {
        await flushAll();
        const r = await api('PUT', '/api/plans/days-off', { date: d, label: label.value, bump: move.checked });
        dlg.close(); await acted(r, r.moved ? `Day off marked; ${plural(r.moved, 'plan', 'plans')} bumped` : 'Day off marked');
      }) }, 'Mark the day off'));
  }
  function dayBack(d) {
    const pull = h('input', { type: 'checkbox', id: 'back-pull' });
    const dlg = openPanel(`${fmtLongDay(d)}: a class day again`,
      h('p', null, 'Your classes meet on this day again.'),
      h('label', { class: 'check' }, pull, h('span', null, 'Pull plans back: each class\'s later plans move one class day earlier')));
    fill(dlg.querySelector('.sheet-foot'), h('button', { class: 'btn secondary', type: 'button', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { class: 'btn', type: 'button', id: 'back-go', onclick: (e) => busy(e.currentTarget, async () => {
        await flushAll();
        const r = await api('POST', '/api/plans/days-off/remove', { date: d, pull: pull.checked });
        dlg.close(); await acted(r, r.moved ? `${plural(r.moved, 'plan', 'plans')} pulled back` : 'It is a class day again');
      }) }, 'Make it a class day'));
  }
  function bumpDay(d) {
    const dlg = openPanel(`Bump ${fmtLongDay(d)}`,
      h('p', null, 'Every class that lost this day gets its plan on the next day it meets, and its later plans move along one class day too.'),
      h('p', { class: 'small muted' }, 'Plans you locked to their day stay put, and the others go around them. Days off and exam days are skipped. You can undo it straight after.'));
    const foot = dlg.querySelector('.sheet-foot');
    fill(foot, h('button', { class: 'btn secondary', type: 'button', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { class: 'btn', type: 'button', id: 'bump-go', onclick: (e) => busy(e.currentTarget, async () => { const r = await bump(d); dlg.close(); await acted(r, r.moved ? `${plural(r.moved, 'plan', 'plans')} bumped forward` : 'No plans to bump'); }) }, 'Bump forward'));
  }
  function clearDay(d) {
    const back = h('input', { type: 'checkbox', id: 'clear-back' });
    const dlg = openPanel(`Clear ${fmtLongDay(d)}`,
      h('p', null, 'Every plan on this day is removed (locked ones stay). They can be put back from Recently deleted for three days.'),
      h('label', { class: 'check' }, back, h('span', null, 'Bump plans back: later plans move one class day earlier to close the gap')));
    fill(dlg.querySelector('.sheet-foot'), h('button', { class: 'btn secondary', type: 'button', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { class: 'btn danger', type: 'button', id: 'clear-go', onclick: (e) => busy(e.currentTarget, async () => { const r = await api('POST', '/api/plans/clear-day', { date: d, bumpBack: back.checked }); dlg.close(); await acted(r, `${plural(r.cleared, 'plan', 'plans')} cleared`); }) }, 'Clear the day'));
  }
  // "Move or copy plan?" after a drag (or from a box's menu, where the day and class are picked here)
  function moveDialog(d, b, td, tb) {
    const plan = S.plans[key(d, b)];
    if (!plan) return;
    const classPick = h('select', { 'aria-label': 'To class' }, plannable().map((x) => h('option', { value: x.key, selected: x.key === (tb || b) }, S.classes[x.key].name + (norm(S.classes[x.key].name) === norm(x.label) ? '' : ` (${x.label})`))));
    const dayPick = h('input', { type: 'date', 'aria-label': 'To day', value: td || '', min: addDays(today(), -60), required: true });
    const doBump = h('input', { type: 'checkbox', id: 'move-bump' });
    const dir = h('select', { 'aria-label': 'Which way to bump', id: 'move-dir' }, h('option', { value: 'forward' }, 'Forward'), h('option', { value: 'back' }, 'Backward'));
    const hint = h('p', { class: 'small muted' });
    const target = () => ({ date: td || dayPick.value, block: tb || classPick.value });
    // backward only makes sense one class day back, in the same class
    const prevMeet = () => { for (let x = addDays(d, -1), n = 0; n < 14; x = addDays(x, -1), n++) if (meetsOn(x, b)) return x; return null; };
    function paint() {
      const to = target();
      const canBack = to.block === b && to.date === prevMeet();
      dir.querySelector('[value=back]').disabled = !canBack;
      if (!canBack) dir.value = 'forward';
      dir.hidden = !doBump.checked;
      hint.textContent = !doBump.checked ? (S.plans[key(to.date, to.block)] ? 'There is a plan there already: it will be replaced.' : '')
        : dir.value === 'back' ? 'The plan moves one class day earlier, and this class\'s later plans follow it.'
          : 'The plan that is there, and this class\'s later plans, move forward one class day to make room.';
    }
    const dlg = openPanel('Move or copy plan?',
      h('p', null, td ? `"${headline(plan).slice(0, 60) || 'This plan'}" to ${S.classes[tb].name} on ${fmtLongDay(td)}.` : `"${headline(plan).slice(0, 60) || 'This plan'}": where to?`),
      td ? null : h('div', { class: 'row' }, dayPick, classPick),
      h('label', { class: 'check' }, doBump, h('span', null, 'Bump this class\'s plans')), dir, hint);
    for (const el of [doBump, dir, dayPick, classPick]) el.addEventListener('change', paint);
    paint();
    const run = (mode) => (e) => busy(e.currentTarget, async () => {
      const to = target();
      if (!to.date) { toast('Pick a day first', 'error'); return; }
      await flushAll();
      const r = await api('POST', '/api/plans/move', { from: { date: d, block: b }, to, mode, bump: doBump.checked ? dir.value : null });
      dlg.close();
      await acted(r, mode === 'copy' ? `Copied to ${fmtShortDay(to.date)}` : `Moved to ${fmtShortDay(to.date)}`);
    });
    fill(dlg.querySelector('.sheet-foot'), h('button', { class: 'btn secondary', type: 'button', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { class: 'btn secondary', type: 'button', id: 'move-copy', onclick: run('copy') }, 'Copy'), h('button', { class: 'btn', type: 'button', id: 'move-move', onclick: run('move') }, 'Move'));
  }
  // a box's own menu (what dragging and double-clicking do, for touch and keyboard)
  function boxMenu(anchor, d, b) {
    const plan = S.plans[key(d, b)];
    const flag = (name, on, off) => [plan[name] ? off : on, () => busy(null, async () => { await savePlan(d, b, { ...plan, [name]: !plan[name] }); S.srvUndo = null; render(); })];
    popMenu(anchor, `${S.classes[b].name}, ${fmtLongDay(d)}: plan actions`, [
      ['Quick edit', () => quickEdit(d, b)],
      ['Move or copy…', () => moveDialog(d, b)],
      plan.locked ? null : ['Bump this class forward', () => busy(null, async () => { const r = await bump(d, b); await acted(r, `${plural(r.moved, 'plan', 'plans')} bumped forward`); })], // (a locked plan has nothing to bump)
      flag('locked', 'Lock to this day', 'Unlock'),
      flag('private', 'Hide from students', 'Show to students'),
      ['Delete', () => busy(null, async () => { await savePlan(d, b, blank()); S.srvUndo = null; render(); toast('Deleted. It is in Recently deleted for three days.'); }), { danger: true }]
    ]);
  }
  // Type straight into the grid: title, what the class is doing, homework. Everything else stays as it was.
  function quickEdit(d, b) {
    const cell = document.querySelector(`.pb-cell[data-k="${key(d, b)}"]`);
    if (!cell || S.preview) return;
    const plan = S.plans[key(d, b)] || blank();
    const name = `${S.classes[b].name}, ${fmtLongDay(d)}: `;
    const title = h('input', { type: 'text', maxlength: '100', value: plan.title, placeholder: 'Title', 'aria-label': `${name}title` });
    const text = h('textarea', { rows: '4', maxlength: '600', placeholder: "What's the class doing?", 'aria-label': `${name}plan` });
    text.value = plan.text;
    const hw = h('input', { type: 'text', maxlength: '300', value: plan.homework, placeholder: 'HW (leave empty for none)', 'aria-label': `${name}homework` });
    const save = (e) => busy(e && e.currentTarget, async () => {
      await savePlan(d, b, { ...plan, title: title.value, text: text.value, homework: hw.value });
      S.srvUndo = null;
      render();
      const again = document.querySelector(`.pb-cell[data-k="${key(d, b)}"] .pb-box, .pb-cell[data-k="${key(d, b)}"] .pb-add`);
      if (again) again.focus();
    });
    const form = h('form', { class: 'pb-quick', onsubmit: (e) => { e.preventDefault(); save({ currentTarget: e.submitter }); } }, title, text, hw,
      h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'submit' }, 'Save'), h('button', { class: 'btn small secondary', type: 'button', onclick: () => render() }, 'Cancel'),
        h('button', { class: 'linklike small', type: 'button', onclick: () => { render(); openSheet(d, b); } }, 'Full editor')));
    form.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); render(); } if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); form.requestSubmit(); } });
    fill(cell, form);
    cell.classList.add('editing');
    (plan.title || !plan.text ? title : text).focus();
  }
  // one plan as a box in the grid (or the month)
  function planBoxView(d, b, m, opts = {}) {
    const k = key(d, b), plan = S.plans[k], c = S.classes[b], bi = binfo(b);
    const label = h('div', { class: 'pb-strip' },
      h('span', { class: 'pb-label' }, c.name), m ? h('span', { class: 'pb-time', title: `${hourOf(m)} · ${times(m.period)}` }, timesShort(m.period)) : null);
    const box = h('div', { class: 'pb-box' + (plan.locked ? ' locked' : '') + (plan.private ? ' private' : '') + (opts.stranded ? ' stranded' : ''), tabindex: '0', draggable: S.preview ? 'false' : 'true', 'data-k': k,
      'aria-label': `${c.name}, ${fmtLongDay(d)}: ${headline(plan) || 'plan'}. Enter to edit, or double-click to type here.` },
    label,
    h('div', { class: 'pb-flags small' },
      plan.assess ? h('span', { class: 'badge plan-assess' }, ASSESS[plan.assess]) : null,
      h('span', { class: 'badge muted', 'data-ln': k, hidden: !plan.lesson }, plan.lesson ? `Lesson ${plan.lesson}${plan.own ? ' (own)' : ''}` : ''),
      plan.locked ? h('span', { class: 'badge muted', title: 'Locked to this day: bumping goes around it' }, 'Locked') : null,
      plan.private ? h('span', { class: 'badge muted', title: 'Only you see this plan' }, 'Hidden from students') : null),
    plan.title ? h('div', { class: 'pb-title' }, plan.title) : null,
    D.dense && plan.title ? null : h('div', { class: 'pb-text' }, plan.objective ? h('div', null, h('em', null, 'Goal: '), plan.objective) : null, plan.text || null,
      plan.agenda.length ? h('ol', null, plan.agenda.map((x) => h('li', null, x))) : null),
    plan.homework ? h('div', { class: 'pb-hw' }, h('strong', null, 'HW: '), plan.homework) : null,
    !D.dense && plan.links.length ? h('div', { class: 'pb-links small' }, plan.links.map((l) => h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer' }, `${l.label || hostOf(l.url)} ↗`))) : null,
    opts.stranded ? h('div', { class: 'pb-warn small' }, 'Students won\'t see this: the class doesn\'t meet this day. ',
      S.preview ? null : h('button', { class: 'linklike small', type: 'button', onclick: (e) => { e.stopPropagation(); busy(e.currentTarget, async () => { const r = await bump(d, b); await acted(r, 'Bumped to the next class day'); }); } }, 'Bump it forward')) : null,
    S.preview ? null : h('div', { class: 'pb-tools' },
      h('button', { class: 'pb-edit', type: 'button', 'aria-label': `Edit ${c.name}, ${fmtShortDay(d)}`, onclick: (e) => { e.stopPropagation(); openSheet(d, b); } }, 'Edit'),
      h('button', { class: 'pb-more', type: 'button', 'data-menu': '1', 'aria-label': `More for ${c.name}, ${fmtShortDay(d)}`, 'aria-haspopup': 'menu', onclick: (e) => { e.stopPropagation(); boxMenu(e.currentTarget, d, b); } }, '⋯')));
    box.style.setProperty('--pb-color', bi.color || 'var(--primary)');
    if (S.preview) return box;
    box.addEventListener('dblclick', (e) => { if (!e.target.closest('a, button')) quickEdit(d, b); });
    box.addEventListener('keydown', (e) => { if (e.target === box && e.key === 'Enter') { e.preventDefault(); openSheet(d, b); } });
    box.addEventListener('dragstart', (e) => { S.drag = { d, b }; e.dataTransfer.effectAllowed = 'copyMove'; e.dataTransfer.setData('text/plain', k); box.classList.add('dragging'); });
    box.addEventListener('dragend', () => { S.drag = null; box.classList.remove('dragging'); document.querySelectorAll('.pb-cell.over').forEach((x) => x.classList.remove('over')); });
    return box;
  }
  function renderGrid(days) {
    const t = today();
    const list = plannable();
    S.cells = [];
    if (!days.includes(S.phoneDay)) S.phoneDay = days.includes(t) ? t : days.find((d) => dayInfo(S.info.calendar, d).schoolDay) || days[0];
    const notSet = days.some((d) => { const di = dayInfo(S.info.calendar, d); return di.schoolDay && !di.dayLetter && !meetingOn(di).list.length; });
    // where things go: classes down and days across, or flipped
    const at = (el, classIx, dayIx) => { el.style.gridRow = String((D.flip ? dayIx : classIx) + 1); el.style.gridColumn = String((D.flip ? classIx : dayIx) + 1); return el; };
    const grid = h('div', { class: 'pb-grid' + (D.flip ? ' flip' : '') + (D.dense ? ' dense' : ''), role: 'group', 'aria-label': 'This week, class by class' });
    grid.style.setProperty('--pb-cols', String(D.flip ? list.length : days.length));
    add(grid, at(h('div', { class: 'pb-corner' }), 0, 0));
    const stranded = [];
    days.forEach((d, j) => {
      const di = dayInfo(S.info.calendar, d);
      const [name, sub] = dayHeadText(d, di);
      add(grid, at(h('div', { class: 'pb-dayhead' + (d === t ? ' today' : '') + (di.schoolDay ? '' : ' off'), 'data-d': d },
        h('button', { class: 'pb-dayname', type: 'button', title: 'Open this day on its own', onclick: () => { S.view = 'week'; go(d); } }, d === t ? `Today · ${name}` : name),
        sub ? h('span', { class: 'small muted' }, sub) : null,
        S.preview ? null : h('button', { class: 'pb-cog', type: 'button', 'data-menu': '1', 'aria-label': `${fmtLongDay(d)}: bump, clear, print`, 'aria-haspopup': 'menu', onclick: (e) => dayMenu(e.currentTarget, d, di) }, '⚙')), 0, j + 1));
    });
    list.forEach((b, i) => {
      const c = S.classes[b.key];
      const head = at(h('div', { class: 'pb-classhead' }, h('strong', null, c.name), norm(c.name) === norm(b.label) ? null : h('span', { class: 'small muted' }, b.label), reachBadge(b.key)), i + 1, 0);
      head.style.setProperty('--pb-color', b.color || 'var(--primary)');
      add(grid, head);
    });
    days.forEach((d, j) => {
      const di = dayInfo(S.info.calendar, d);
      if (!di.schoolDay) { // a day off: its name instead of boxes (and any plan left on it, to bump)
        const left = list.filter((b) => S.plans[key(d, b.key)]);
        left.forEach((b) => stranded.push([d, b.key]));
        const off = h('div', { class: 'pb-offday', 'data-d': d }, h('strong', null, di.label || 'No school'), di.mineOff ? h('div', { class: 'small muted' }, 'Your day off: only you see this. ', h('button', { class: 'linklike small', type: 'button', onclick: () => dayBack(d) }, 'I\'m back')) : null, left.map((b) => planBoxView(d, b.key, null, { stranded: true })));
        if (D.flip) { off.style.gridRow = String(j + 2); off.style.gridColumn = `2 / span ${Math.max(1, list.length)}`; } else { off.style.gridColumn = String(j + 2); off.style.gridRow = `2 / span ${Math.max(1, list.length)}`; }
        add(grid, off);
        return;
      }
      const meets = meetingOn(di).list;
      list.forEach((b, i) => {
        const k = key(d, b.key), m = meets.find((x) => x.block === b.key) || null, plan = S.plans[k];
        const cell = at(h('div', { class: 'pb-cell' + (m ? '' : ' off') + (d === t ? ' today' : ''), 'data-k': k, 'data-d': d, 'data-b': b.key }), i + 1, j + 1);
        cell.style.setProperty('--pb-color', b.color || 'var(--primary)');
        if (m) S.cells.push(k);
        if (plan) { const lost = !m && strandedOn(d, b.key); if (lost) stranded.push([d, b.key]); add(cell, planBoxView(d, b.key, m, { stranded: lost })); }
        else if (m && !S.preview) add(cell, h('div', { class: 'pb-strip' }, h('span', { class: 'pb-label' }, c0(b)), h('span', { class: 'pb-time', title: `${hourOf(m)} · ${times(m.period)}` }, timesShort(m.period))),
          h('button', { class: 'pb-add', type: 'button', 'aria-label': `Add plan: ${S.classes[b.key].name}, ${fmtLongDay(d)}`, onclick: () => quickEdit(d, b.key), ondblclick: () => quickEdit(d, b.key) }, 'Add plan'));
        else add(cell, h('span', { class: 'small muted pb-none' }, m ? 'No plan' : !di.dayLetter && !meets.length ? 'Day not set' : '–'));
        if (m && !S.preview) { // a box can be dropped here
          cell.addEventListener('dragover', (e) => { if (S.drag && key(S.drag.d, S.drag.b) !== k) { e.preventDefault(); cell.classList.add('over'); } });
          cell.addEventListener('dragleave', () => cell.classList.remove('over'));
          cell.addEventListener('drop', (e) => { e.preventDefault(); cell.classList.remove('over'); const from = S.drag; S.drag = null; if (from && key(from.d, from.b) !== k) moveDialog(from.d, from.b, d, b.key); });
        }
        add(grid, cell);
      });
    });
    // a phone shows one day: the week's days are tabs
    const tabs = h('div', { class: 'pb-daytabs', role: 'tablist', 'aria-label': 'Day' }, days.map((d) => {
      const di = dayInfo(S.info.calendar, d);
      return h('button', { class: 'pb-daytab' + (d === S.phoneDay ? ' on' : '') + (d === t ? ' today' : ''), type: 'button', role: 'tab', 'aria-selected': String(d === S.phoneDay), 'data-d': d,
        onclick: () => { S.phoneDay = d; showPhoneDay(); } }, h('span', null, fmtShortDay(d).slice(0, 3)), h('strong', null, String(Number(d.slice(8)))), h('span', { class: 'small' }, di.schoolDay ? (di.dayLetter || '') : 'off'));
    }));
    const wrap = h('div', { class: 'pg pb' }, tabs, grid);
    const fix = stranded.length && !S.preview ? h('p', { class: 'notice pb-stranded' }, h('strong', null, `${plural(stranded.length, 'plan is', 'plans are')} on a day the class doesn't meet`), ' (a day off or a special schedule), so students won\'t see ' + (stranded.length === 1 ? 'it' : 'them') + '. ',
      h('button', { class: 'btn small', type: 'button', id: 'fix-stranded', onclick: (e) => busy(e.currentTarget, async () => {
        // per class, from its first stranded day: that plan and the ones after it move to days the class meets
        const first = new Map();
        for (const [d, b] of stranded) if (!first.has(b) || d < first.get(b)) first.set(b, d);
        let r = null, moved = 0;
        for (const [b, d] of first) { r = await bump(d, b); moved += r.moved; }
        await acted(first.size === 1 ? r : null, `${plural(moved, 'plan', 'plans')} bumped to days the class meets`);
      }) }, 'Bump to the next class day')) : null;
    setTimeout(showPhoneDay, 0);
    return [
      notSet ? h('p', { class: 'small muted' }, "Some days don't have a day letter yet, so there's no telling which classes meet. An admin sets those.") : null,
      fix, wrap
    ];
  }
  const c0 = (b) => S.classes[b.key].name;
  function showPhoneDay() {
    for (const el of document.querySelectorAll('.pb-grid [data-d]')) el.classList.toggle('cur', el.dataset.d === S.phoneDay);
    for (const el of document.querySelectorAll('.pb-daytab')) { const on = el.dataset.d === S.phoneDay; el.classList.toggle('on', on); el.setAttribute('aria-selected', String(on)); }
  }

  // ---- the month: every class's plan titles, to check pacing; chips pick the classes
  function renderMonth(days) {
    const t = today();
    const list = plannable().filter((b) => !S.monthOff.has(b.key));
    const chips = h('div', { class: 'plan-classes', role: 'group', 'aria-label': 'Classes shown' },
      h('button', { class: 'plan-class-btn' + (S.monthOff.size ? '' : ' on'), type: 'button', 'aria-pressed': String(!S.monthOff.size), onclick: () => { if (S.monthOff.size) S.monthOff.clear(); else plannable().forEach((b) => S.monthOff.add(b.key)); render(); } }, 'All'),
      plannable().map((b) => h('button', { class: 'plan-class-btn' + (S.monthOff.has(b.key) ? '' : ' on'), type: 'button', 'aria-pressed': String(!S.monthOff.has(b.key)),
        onclick: () => { if (S.monthOff.has(b.key)) S.monthOff.delete(b.key); else S.monthOff.add(b.key); render(); } }, colorDot(b.color), S.classes[b.key].name)));
    const weeksOf = [];
    for (let i = 0; i < days.length; i += 5) weeksOf.push(days.slice(i, i + 5));
    const cell = (d) => {
      const di = dayInfo(S.info.calendar, d);
      const [name, sub] = dayHeadText(d, di);
      const meets = di.schoolDay ? meetingOn(di).list : [];
      const lines = list.filter((b) => S.plans[key(d, b.key)]).map((b) => {
        const plan = S.plans[key(d, b.key)];
        const line = h('button', { class: 'pm-line', type: 'button', title: `${S.classes[b.key].name}: open this plan`, onclick: () => openSheet(d, b.key) }, colorDot(b.color), plan.lesson ? h('span', { class: 'pm-n', 'data-ln': key(d, b.key) }, `Lesson ${plan.lesson}`) : null, plan.lesson ? ' ' : '', plan.assess ? `${ASSESS[plan.assess]}: ` : '', headline(plan) || 'Plan');
        return line;
      });
      const empty = list.filter((b) => !S.plans[key(d, b.key)] && meets.some((x) => x.block === b.key)).length;
      return h('td', { class: 'pm-day' + (d === t ? ' today' : '') + (di.schoolDay ? '' : ' off') + (d.slice(0, 7) === S.day.slice(0, 7) ? '' : ' other') },
        h('button', { class: 'pm-date', type: 'button', title: 'Open this week', onclick: () => { S.view = 'grid'; go(d); } }, name), sub ? h('div', { class: 'small muted' }, sub) : null,
        di.schoolDay ? lines : h('div', { class: 'small muted' }, di.label || 'No school'),
        di.schoolDay && empty ? h('div', { class: 'small muted pm-empty' }, `${plural(empty, 'class', 'classes')} with no plan`) : null);
    };
    return [chips, h('div', { class: 'table-wrap' }, h('table', { class: 'pm' },
      h('thead', null, h('tr', null, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', null, weeksOf.map((w) => h('tr', null, w.map(cell))))))];
  }

  // ---- search: your own plans, by their words
  async function search(q) {
    const r = await api('GET', `/api/plans/search?q=${encodeURIComponent(q)}`);
    const dlg = openPanel(`Plans with "${q}"`,
      r.plans.length ? h('div', { class: 'pb-results' }, r.plans.map((p) => h('div', { class: 'list-row' },
        h('div', null, h('strong', null, p.title || headline(clean(p)) || 'Plan'), h('div', { class: 'small muted' }, `${fmtLongDay(p.date)} · ${p.className}`), p.title && p.text ? h('div', { class: 'small' }, p.text.slice(0, 140)) : null),
        h('button', { class: 'btn small secondary', type: 'button', onclick: () => { dlg.close(); S.view = 'grid'; S.focusKey = key(p.date, p.block); go(p.date); } }, 'Open week'))),
      r.total > r.plans.length ? h('p', { class: 'small muted' }, `The first ${r.plans.length} of ${r.total}. Add a word to narrow it down.`) : null)
        : h('p', { class: 'muted' }, 'No plans have those words. Search looks at plans from two months back to a year ahead.'));
    return dlg;
  }
  // ---- recently deleted: put a plan back within three days
  async function openTrash() {
    const list = await api('GET', '/api/plans/trash');
    const dlg = openPanel('Recently deleted',
      h('p', { class: 'small muted' }, 'Deleted plans stay here for three days, then they are gone for good.'),
      list.length ? list.map((p) => h('div', { class: 'list-row' },
        h('div', null, h('strong', null, p.title || headline(clean(p)) || 'Plan'), h('div', { class: 'small muted' }, `${p.className} · ${fmtLongDay(p.date)}`)),
        p.hasClass ? h('button', { class: 'btn small', type: 'button', disabled: p.taken, title: p.taken ? 'That class has another plan on that day now: move it first' : `Back on ${fmtShortDay(p.date)}`,
          onclick: (e) => busy(e.currentTarget, async () => { await api('POST', `/api/plans/trash/${p.id}/restore`); dlg.close(); toast('Put back'); S.view = 'grid'; go(p.date); }) }, p.taken ? 'Day is taken' : 'Put back') : null))
        : h('p', { class: 'muted' }, 'Nothing was deleted in the last three days.'));
  }

  // ---- a pop-up (a sheet on a phone) for one class on one day
  function openPanel(title, ...body) {
    const dlg = h('dialog', { class: 'plan-sheet', 'aria-label': title });
    add(dlg, h('div', { class: 'sheet-head' }, h('h2', null, title)), h('div', { class: 'sheet-body' }, body), h('div', { class: 'sheet-foot' }, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Done')));
    dlg.addEventListener('close', () => dlg.remove());
    add(document.body, dlg);
    dlg.showModal();
    return dlg;
  }
  // The full editor: the plan on the left (title, what the class is doing), everything attached to it
  // on the right (goal, steps, homework, quiz or test, links, extras), and how often it should appear.
  function openSheet(d, b) {
    const c = S.classes[b], bi = binfo(b);
    const at = meetsOn(d, b);
    const dlg = h('dialog', { class: 'plan-sheet pb-editor', 'aria-label': `${c.name}, ${fmtLongDay(d)}` });
    const preview = h('div', { class: 'plan-sheet-preview' });
    const paintPreview = () => fill(preview, h('div', { class: 'small muted' }, 'What students see'), studentView(d, b));
    const ed = planBox(d, b, c.name, { menu: true, full: true, onSaved: paintPreview, onChanged: () => dlg.close() });
    // "This plan should appear…": once, on every day the class meets, or weekly on this weekday
    const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long' }).format(utcDate(d));
    const often = h('select', { id: 'repeat-often', 'aria-label': 'This plan should appear' }, h('option', { value: '' }, 'once'), h('option', { value: 'daily' }, 'every day this class meets'), h('option', { value: 'weekly' }, `every week on ${weekday}`));
    const span = h('select', { id: 'repeat-span', 'aria-label': 'For how long', hidden: true }, [[1, 'for the rest of this week'], [2, 'for 2 weeks'], [4, 'for 4 weeks'], [9, 'for 9 weeks (a quarter)']].map(([n, t]) => h('option', { value: String(n) }, t)));
    const repeatBtn = h('button', { class: 'btn small secondary', type: 'button', id: 'repeat-go', hidden: true }, 'Repeat it');
    const repeatDays = () => {
      const end = span.value === '1' ? addDays(mondayOf(d), 4) : addDays(d, Number(span.value) * 7 - 1);
      const out = [];
      for (let x = addDays(d, 1); x <= end && out.length < 60; x = addDays(x, 1)) if ((often.value === 'daily' || utcDate(x).getUTCDay() === utcDate(d).getUTCDay()) && meetsOn(x, b)) out.push(x);
      return out;
    };
    often.addEventListener('change', () => { span.hidden = repeatBtn.hidden = !often.value; if (often.value === 'weekly' && span.value === '1') span.value = '4'; });
    repeatBtn.addEventListener('click', (e) => busy(e.currentTarget, async () => {
      if (ed.empty()) { toast('Write the plan first, then repeat it'); return; }
      await ed.save();
      const all = repeatDays();
      const known = await api('GET', `/api/plans?from=${d}&to=${all.length ? all[all.length - 1] : d}`);
      const taken = new Set(known.filter((p) => p.block === b).map((p) => p.date));
      const free = all.filter((x) => !taken.has(x));
      if (!free.length) { toast(all.length ? 'Those days all have a plan already, so nothing was changed' : 'The class doesn\'t meet again in that time'); return; }
      await savePlans(free.map((x) => ({ date: x, block: b, plan: plain(ed.read()) })));
      often.value = ''; span.hidden = repeatBtn.hidden = true;
      toast(`On ${plural(free.length, 'more day', 'more days')}${all.length > free.length ? ` (${plural(all.length - free.length, 'day', 'days')} already had a plan and were left alone)` : ''}`);
    }));
    const menu = h('details', { class: 'plan-moremenu' }, h('summary', null, 'More: copy, move, templates'),
      h('div', { class: 'plan-moreitems' }, ed.actionEls, ed.moveInput, dayTemplates(ed), googleBlock(ed, d, b)));
    add(dlg,
      h('div', { class: 'sheet-head' },
        h('div', { class: 'pb-ed-title' }, h('h2', null, fmtShortDay(d)), h('span', { class: 'pb-chip' }, [at ? hourOf(at) : null, c.name].filter(Boolean).join(' · ')), at ? h('span', { class: 'small muted' }, times(at.period)) : null),
        h('div', { class: 'pb-repeat small' }, h('label', { for: 'repeat-often' }, 'This plan should appear'), often, span, repeatBtn)),
      h('div', { class: 'sheet-body' }, ed.main, menu, preview),
      h('div', { class: 'sheet-foot' },
        h('button', { class: 'btn secondary danger', type: 'button', id: 'ed-delete', onclick: () => { if (ed.empty()) { dlg.close(); return; } ed.set(blank()).then(() => { toast('Deleted. It is in Recently deleted for three days.'); dlg.close(); }); } }, 'Delete'),
        ed.state, h('button', { class: 'btn', type: 'button', onclick: (e) => busy(e.currentTarget, done) }, 'Done')));
    dlg.querySelector('.pb-chip').style.setProperty('--pb-color', bi.color || 'var(--primary)');
    // Done and Escape save first; a plan the server refused (a bad link, say) keeps the pop-up open so
    // what was typed isn't thrown away without a word
    async function done() {
      try { await ed.flush(); } catch { /* shown in the box */ }
      if (S.failed.has(key(d, b)) && !confirm('This plan could not be saved (see the note at the bottom). Close anyway and lose the changes?')) return;
      dlg.close();
    }
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); done(); });
    dlg.addEventListener('close', async () => {
      try { await ed.flush(); } catch { /* shown in the box */ }
      // (a second Escape closes it whatever happens: at least say that the plan was not saved)
      if (S.failed.has(key(d, b))) toast(`The plan for ${fmtShortDay(d)} was not saved. Open it again to redo the change.`, 'error');
      S.failed.delete(key(d, b));
      S.srvUndo = null; S.boxes.clear(); dlg.remove();
      await load();
    });
    add(document.body, dlg);
    dlg.showModal();
    paintPreview();
  }

  // ---- templates
  async function reloadTemplates() { try { S.templates = await api('GET', '/api/plans/templates'); } catch { /* keep the old list */ } }
  function dayTemplates(ed) {
    const name = h('input', { type: 'text', maxlength: '60', 'aria-label': 'Name for this template', placeholder: 'Template name' });
    const days = () => S.templates.filter((t) => t.kind === 'day');
    const use = h('select', { 'aria-label': 'Use a template' });
    const paint = () => { fill(use, h('option', { value: '' }, days().length ? 'Use a template…' : 'No templates yet'), days().map((t) => h('option', { value: t.id }, t.name))); use.disabled = !days().length; };
    paint();
    use.addEventListener('change', () => { const t = days().find((x) => x.id === use.value); if (t) ed.set(plain(t.parts)); use.value = ''; });
    return h('div', { class: 'plan-tpl' }, use, h('div', { class: 'plan-tpl-save' }, name, h('button', {
      class: 'btn small secondary', type: 'button',
      onclick: (e) => busy(e.currentTarget, async () => {
        if (ed.empty()) { toast('Write a plan first, then save it as a template'); return; }
        await api('POST', '/api/plans/templates', { name: name.value, kind: 'day', parts: plain(ed.read()) });
        name.value = ''; await reloadTemplates(); paint(); toast('Template saved');
      })
    }, 'Save as template')));
  }
  const SKIP_NOTE = 'No new lesson today'; // what "Skip this day" writes; never copied or saved in a template
  function weekCells() { // the week on screen, class by class: each plan with its number among the class's meetings
    const days = weekdays(S.start, 1), out = [];
    for (const b of plannable()) {
      const same = plannable().filter((x) => norm(S.classes[x.key].name) === norm(S.classes[b.key].name)); // sections of one class
      days.filter((d) => meetsOn(d, b.key)).forEach((d, n) => { if (S.plans[key(d, b.key)] && S.plans[key(d, b.key)].text !== SKIP_NOTE) out.push({ n, s: same.findIndex((x) => x.key === b.key), b: b.key, d, plan: S.plans[key(d, b.key)] }); });
    }
    return out;
  }
  function saveWeekTemplate() {
    const cells = weekCells();
    const name = h('input', { type: 'text', maxlength: '60', 'aria-label': 'Name for this week template', placeholder: 'For example: Unit 3, week 1' });
    openPanel('Save this week as a template',
      cells.length ? h('p', null, `${plural(cells.length, 'plan', 'plans')} from this week, class by class. Use it on a later week or for another section.`) : h('p', { class: 'muted' }, 'Plan something this week first.'),
      cells.length ? h('div', { class: 'plan-tpl-save' }, name, h('button', {
        class: 'btn', type: 'button',
        onclick: (e) => { const dlg = e.currentTarget.closest('dialog'); return busy(e.currentTarget, async () => {
          await api('POST', '/api/plans/templates', { name: name.value, kind: 'week', items: cells.map((x) => ({ n: x.n, s: x.s, className: S.classes[x.b].name, parts: plain(x.plan) })) });
          await reloadTemplates(); toast('Template saved'); dlg.close();
        }); }
      }, 'Save')) : null);
  }
  function useWeekTemplate() {
    const weeks = S.templates.filter((t) => t.kind === 'week');
    const list = h('div', { class: 'plan-tpl-list' });
    const paint = () => fill(list, S.templates.length ? S.templates.map((t) => h('div', { class: 'plan-tpl-row' }, h('strong', null, t.name), h('small', { class: 'muted' }, t.kind === 'week' ? ` week · ${plural(t.items.length, 'plan', 'plans')}` : ' one day'),
      h('span', { class: 'plan-actions' },
        t.kind === 'week' ? h('button', { class: 'btn small', type: 'button', onclick: (e) => busy(e.currentTarget, () => applyWeekTemplate(t, e.currentTarget.closest('dialog'))) }, 'Add to this week') : null,
        h('button', { class: 'linklike small', type: 'button', onclick: (e) => busy(e.currentTarget, async () => { if (!confirm(`Delete the template "${t.name}"?`)) return; await api('DELETE', `/api/plans/templates/${t.id}`); await reloadTemplates(); paint(); }) }, 'Delete')))) : h('p', { class: 'muted' }, 'No templates yet. Save a day from its "More" menu, or a whole week from "More" on this page.'));
    paint();
    openPanel('Templates', weeks.length ? h('p', { class: 'small muted' }, 'A week template fills only the empty days of the week on screen, matching classes by name.') : null, list);
  }
  async function applyWeekTemplate(t, dlg) {
    await flushAll();
    const days = weekdays(S.start, 1), items = [];
    let skipped = 0;
    const used = new Set();
    for (const it of t.items) {
      const same = plannable().filter((b) => norm(S.classes[b.key].name) === norm(it.className));
      // an item knows which of several same-named sections it came from; an older one fills them all
      if (it.parts && it.parts.text === SKIP_NOTE && !it.parts.objective && !it.parts.homework) continue; // old templates may hold a skip note
      const targets = Number.isInteger(it.s) ? [same[it.s]].filter(Boolean) : same;
      for (const b of targets) {
        const d = days.filter((x) => meetsOn(x, b.key))[it.n];
        if (!d || used.has(key(d, b.key))) continue;
        if (S.plans[key(d, b.key)]) { skipped++; continue; }
        used.add(key(d, b.key));
        items.push({ date: d, block: b.key, plan: plain(it.parts) });
      }
    }
    if (!items.length) { toast(skipped ? 'Those days already have plans' : 'No class this week matches that template'); return; }
    await savePlans(items.slice(0, 60));
    toast(`Added ${plural(items.length, 'plan', 'plans')}${skipped ? `, kept ${skipped} you already had` : ''}`);
    dlg.close(); await load();
  }

  // ---- export and import: your plans as a file, to keep, hand to a colleague or use again next year
  const classLabel = (x) => S.classes[x.key].name + (norm(S.classes[x.key].name) === norm(x.label) ? '' : ` (${x.label})`);
  function openExport() {
    const t = today(), sem = (S.info && S.info.semesters) || {};
    const lo = addDays(t, -60), hi = addDays(t, 366);
    const from = h('input', { type: 'date', id: 'export-from', value: lo, min: lo, max: hi, required: true });
    const to = h('input', { type: 'date', id: 'export-to', value: sem.semester2End && sem.semester2End >= t && sem.semester2End <= hi ? sem.semester2End : hi, min: lo, max: hi, required: true });
    const boxes = plannable().map((x) => ({ x, box: h('input', { type: 'checkbox', checked: true, value: x.key }) }));
    const clamp = (d) => (d < lo ? lo : d > hi ? hi : d);
    const quick = (label, a, b) => (a && b && b >= lo && a <= hi ? h('button', { class: 'linklike small', type: 'button', onclick: () => { from.value = clamp(a); to.value = clamp(b); } }, label) : null);
    const link = (format) => {
      const blocks = boxes.filter((c) => c.box.checked).map((c) => c.x.key);
      if (!blocks.length) { toast('Pick at least one class', 'error'); return; }
      if (!from.value || !to.value || to.value < from.value) { toast('Pick a first and a last day', 'error'); return; }
      location.href = `/api/plans/export?from=${from.value}&to=${to.value}&classes=${blocks.join(',')}&format=${format}`; // (a download: the page stays)
    };
    const dlg = openPanel('Export plans',
      h('p', null, 'Download your plans as a file. The MHS Today file can be imported again, by you or a colleague, on other days or classes. The CSV is a spreadsheet, for reading or printing.'),
      h('div', { class: 'row' }, h('label', null, h('span', null, 'From'), from), h('label', null, h('span', null, 'To'), to)),
      h('p', { class: 'small' }, quick('Semester 1', lo, sem.semester1End), ' ', quick('Semester 2', sem.semester2, sem.semester2End || hi), ' ', quick('Everything', lo, hi)),
      h('fieldset', { class: 'plan-io-classes' }, h('legend', null, 'Classes'), boxes.map((c) => h('label', { class: 'check' }, c.box, h('span', null, colorDot(c.x.color), classLabel(c.x))))),
      h('p', { class: 'small muted' }, 'Plans are kept from two months back to a year ahead. "No new lesson" notes are left out.'));
    fill(dlg.querySelector('.sheet-foot'), h('button', { class: 'btn secondary', type: 'button', onclick: () => dlg.close() }, 'Close'),
      h('button', { class: 'btn secondary', type: 'button', id: 'export-csv', onclick: () => link('csv') }, 'CSV'),
      h('button', { class: 'btn', type: 'button', id: 'export-json', onclick: () => link('json') }, 'MHS Today file'));
  }
  // The file's plans, put onto this teacher's classes and days: [{ block, date, ...parts }], and how many
  // were left out. map: file block -> one of my blocks (or ''); dates: 'keep' | 'shift' | 'fit', from `start`.
  function placeImport(file, map, dates, start) {
    const t = today(), lo = addDays(t, -60), hi = addDays(t, 366);
    const out = [];
    let left = 0;
    const first = file.plans.filter((p) => map[p.block]).map((p) => p.date).sort()[0];
    const by = dates === 'shift' && first ? Math.round((utcDate(start) - utcDate(first)) / 86400e3) : 0;
    for (const [src, block] of Object.entries(map)) {
      if (!block) continue;
      const list = file.plans.filter((p) => p.block === src).sort((a, b) => a.date.localeCompare(b.date));
      let day = dates === 'fit' ? classDay(block, start, 1, true) : null;
      for (const p of list) {
        const date = dates === 'fit' ? day : addDays(p.date, by);
        if (dates === 'fit' && day) day = classDay(block, day, 1);
        if (!date || date < lo || date > hi) { left++; continue; }
        const { lesson, block: _b, date: _d, ...parts } = p;
        out.push({ ...parts, block, date });
      }
    }
    return { plans: out, left };
  }
  function openImport() {
    const pick = h('input', { type: 'file', id: 'import-file', accept: '.json,application/json', 'aria-label': 'A file exported from MHS Today' });
    const body = h('div', { class: 'plan-io' });
    const dlg = openPanel('Import plans', h('p', null, 'Bring in plans from a file made with Export (yours from last year, or a colleague\'s). You choose which class each one goes to and on which days, and see what will change before anything is saved.'), pick, body);
    const foot = dlg.querySelector('.sheet-foot');
    const close = h('button', { class: 'btn secondary', type: 'button', onclick: () => dlg.close() }, 'Cancel');
    fill(foot, close);
    let file = null;
    pick.addEventListener('change', async () => {
      fill(body); fill(foot, close); file = null;
      const f = pick.files[0];
      if (!f) return;
      try {
        if (f.size > 2e6) throw new Error('That file is too big to be a plans file');
        const data = JSON.parse(await f.text());
        if (!data || data.format !== 'mhs-today-plans' || !Array.isArray(data.plans)) throw new Error('not a plans file');
        const plans = data.plans.filter((p) => p && typeof p.block === 'string' && typeof p.date === 'string' && MHSCalendar.parseDate(p.date) !== null);
        if (!plans.length) throw new Error('no plans in it');
        const names = new Map((Array.isArray(data.classes) ? data.classes : []).filter((c) => c && typeof c.block === 'string').map((c) => [c.block, String(c.name || '').slice(0, 60)]));
        file = { plans, classes: [...new Set(plans.map((p) => p.block))].map((b) => ({ block: b, name: names.get(b) || (binfo(b) || {}).label || b, n: plans.filter((p) => p.block === b).length })) };
      } catch (e) { fill(body, h('p', { class: 'notice error' }, `That file can't be imported (${e.message}). Use a file from "Export plans… → MHS Today file".`)); return; }
      setup();
    });
    function setup() {
      const mine = plannable();
      const t = today();
      const first = file.plans.map((p) => p.date).sort()[0], last = file.plans.map((p) => p.date).sort().pop();
      const maps = file.classes.map((c) => {
        const guess = mine.find((x) => x.key === c.block && norm(S.classes[x.key].name) === norm(c.name)) || mine.find((x) => norm(S.classes[x.key].name) === norm(c.name)) || mine.find((x) => x.key === c.block);
        return { c, sel: h('select', { 'aria-label': `Where ${c.name} goes` }, h('option', { value: '' }, 'Don\'t import'), mine.map((x) => h('option', { value: x.key, selected: !!guess && guess.key === x.key }, classLabel(x)))) };
      });
      const old = last < addDays(t, -60); // (last year's file: its own dates can't be used)
      const mode = (v, label, checked) => h('label', { class: 'check' }, h('input', { type: 'radio', name: 'import-dates', value: v, checked: !!checked, disabled: v === 'keep' && old }), h('span', null, label));
      const start = h('input', { type: 'date', id: 'import-start', value: t, min: addDays(t, -60), max: addDays(t, 366), 'aria-label': 'Start on' });
      const conflict = (v, label, checked) => h('label', { class: 'check' }, h('input', { type: 'radio', name: 'import-conflicts', value: v, checked: !!checked }), h('span', null, label));
      const result = h('div', { id: 'import-preview', role: 'status' });
      const chosen = (name) => body.querySelector(`input[name="${name}"]:checked`).value;
      let placed = null;
      const goBtn = h('button', { class: 'btn', type: 'button', id: 'import-go', hidden: true });
      const previewBtn = h('button', { class: 'btn secondary', type: 'button', id: 'import-check', onclick: (e) => busy(e.currentTarget, preview) }, 'Preview');
      fill(foot, close, previewBtn, goBtn);
      const stale = () => { placed = null; goBtn.hidden = true; fill(result); };
      fill(body,
        h('p', { class: 'small muted' }, `${plural(file.plans.length, 'plan', 'plans')} in the file, ${fmtShortDay(first)} to ${fmtShortDay(last)}.`),
        h('fieldset', null, h('legend', null, 'Which class each goes to'),
          maps.map((m) => h('label', { class: 'plan-io-map' }, h('span', null, `${m.c.name} (${plural(m.c.n, 'plan', 'plans')})`), m.sel))),
        h('fieldset', null, h('legend', null, 'On which days'),
          mode('fit', 'Each class\'s plans in order, on its class days from the start day (best for last year\'s plans)', old),
          mode('shift', 'Move every plan by the same number of days, so the first is on the start day'),
          mode('keep', old ? 'The same days as in the file (not possible: they are too long ago)' : 'The same days as in the file', !old),
          h('label', { class: 'plan-io-start' }, h('span', null, 'Start day'), start)),
        h('fieldset', null, h('legend', null, 'A day that already has a different plan'),
          conflict('skip', 'Keep my plan (skip that one from the file)', true), conflict('replace', 'Replace my plan with the one from the file')),
        result);
      body.addEventListener('change', stale);
      const STATUS = { add: 'New', replace: 'Replaces yours', skip: 'Skipped: you have a plan', same: 'Same as yours' };
      async function preview() {
        const map = Object.fromEntries(maps.map((m) => [m.c.block, m.sel.value]));
        const used = Object.values(map).filter(Boolean);
        if (!used.length) { toast('Pick a class for at least one of the file\'s classes', 'error'); return; }
        if (new Set(used).size !== used.length) { toast('Two of the file\'s classes go to the same class of yours. Pick a different one for each.', 'error'); return; }
        if (!start.value) { toast('Pick a start day', 'error'); return; }
        const p = placeImport(file, map, chosen('import-dates'), start.value);
        if (!p.plans.length) { fill(result, h('p', { class: 'notice error' }, 'None of these plans land on a day from two months back to a year ahead. Pick another start day.')); return; }
        const r = await api('POST', '/api/plans/import', { plans: p.plans, conflicts: chosen('import-conflicts'), dryRun: true });
        placed = p;
        const n = r.add + r.replace;
        fill(result,
          h('p', null, h('strong', null, `${plural(n, 'plan', 'plans')} will be imported`), `: ${r.add} new${r.replace ? `, ${r.replace} replacing yours` : ''}.`,
            r.skip ? ` ${plural(r.skip, 'day already has', 'days already have')} a different plan of yours and ${r.skip === 1 ? 'is' : 'are'} skipped.` : '',
            r.same ? ` ${r.same} you already have.` : '',
            p.left ? ` ${plural(p.left, 'plan is', 'plans are')} left out (no class day for ${p.left === 1 ? 'it' : 'them'} within a year).` : ''),
          r.noMeet ? h('p', { class: 'notice small' }, `${plural(r.noMeet, 'plan lands', 'plans land')} on a day the class doesn't meet, so students won't see ${r.noMeet === 1 ? 'it' : 'them'} there. "In order, on its class days" avoids that.`) : null,
          h('div', { class: 'table-wrap plan-io-table' }, h('table', null,
            h('thead', null, h('tr', null, ['Day', 'Class', 'Plan', 'What happens'].map((x) => h('th', { scope: 'col' }, x)))),
            h('tbody', null, r.rows.slice(0, 200).map((x) => h('tr', { class: `io-${x.status}` }, h('td', null, fmtShortDay(x.date)), h('td', null, S.classes[x.block].name), h('td', null, x.title || 'Plan'),
              h('td', null, STATUS[x.status] + (x.meets ? '' : ' · no class that day'))))))),
          r.rows.length > 200 || n + r.skip + r.same > r.rows.length ? h('p', { class: 'small muted' }, 'Only the first rows are shown.') : null);
        goBtn.hidden = !n;
        goBtn.textContent = `Import ${plural(n, 'plan', 'plans')}`;
        goBtn.onclick = (e) => busy(e.currentTarget, async () => {
          const conflicts = chosen('import-conflicts');
          if (conflicts === 'replace' && r.replace && !confirm(`Replace ${plural(r.replace, 'plan', 'plans')} of yours with the ones from the file? You can undo it afterwards.`)) return;
          await flushAll();
          const done = await api('POST', '/api/plans/import', { plans: placed.plans, conflicts });
          dlg.close();
          S.loaded = null;
          await acted(done, `${plural(done.add + done.replace, 'plan', 'plans')} imported`);
        });
      }
    }
  }

  // ---- lessons for several hours of one course
  // a lesson with no content yet (just inserted) has no card, so show its place in the numbering
  const withGaps = (ls) => { const out = []; const top = ls.reduce((m, l) => Math.max(m, l.n), 0); for (let n = 1; n <= top; n++) out.push(ls.find((l) => l.n === n) || { n, gap: true }); return out; };
  function openLessons() {
    const body = h('div', { class: 'plan-courses' });
    let note = null; // a line shown after the list changes
    let undone = null; // the lesson just deleted, so Undo can bring it back
    async function paint() {
      S.courses = await api('GET', '/api/plans/courses');
      const free = plannable().filter((b) => b.key !== ADVISORY && !S.courses.some((c) => c.blocks.includes(b.key)));
      const boxes = free.map((b) => ({ b, input: h('input', { type: 'checkbox', id: `lk-${b.key}` }) }));
      const byName = {};
      for (const x of boxes) (byName[norm(S.classes[x.b.key].name)] = byName[norm(S.classes[x.b.key].name)] || []).push(x);
      for (const g of Object.values(byName)) if (g.length > 1) for (const x of g) x.input.checked = true;
      const nm = h('input', { type: 'text', maxlength: '60', 'aria-label': 'Course name', placeholder: 'Course name, for example AP US History' });
      const startIn = h('input', { type: 'date', 'aria-label': 'First lesson on or after', value: today() });
      const first = boxes.find((x) => x.input.checked);
      if (first) nm.value = S.classes[first.b.key].name;
      const gone = undone; undone = null; const say = note; note = null;
      fill(body,
        say ? h('p', { class: 'plan-undo', role: 'status' }, say) : null,
        gone ? h('p', { class: 'plan-undo', role: 'status' }, `Deleted lesson ${gone.n}. `, h('button', { class: 'linklike', type: 'button', onclick: (e) => busy(e.currentTarget, async () => { await api('POST', '/api/plans/lessons/insert', { course: gone.course, n: gone.n, parts: gone.parts }); toast(`Lesson ${gone.n} is back`); await paint(); await load(); }) }, 'Undo')) : null,
        h('p', { class: 'small muted' }, 'Teach the same course in more than one hour? Link the hours. Then the plans you write in any of them are Lesson 1, 2, 3… in order, and every linked class gets each lesson on its own next class day, by itself. A day that already has its own plan is skipped. You can still change one class on its own day.'),
        S.courses.map((c) => h('div', { class: 'plan-course' },
          h('div', { class: 'plan-course-head' }, h('strong', null, c.name), h('span', { class: 'small muted' }, ` ${c.blocks.map((x) => (S.classes[x] ? binfo(x).label : x)).join(', ')}`),
            h('button', { class: 'linklike small', type: 'button', onclick: (e) => busy(e.currentTarget, async () => { if (!confirm(`Unlink "${c.name}"? Every plan stays as it is, but the classes stop sharing lessons.`)) return; await api('DELETE', `/api/plans/courses/${c.id}`); await paint(); await load(); }) }, 'Unlink')),
          c.lessons.length ? h('ol', { class: 'plan-lesson-list' }, withGaps(c.lessons).map((l) => h('li', { value: l.n }, h('span', { class: l.gap ? 'plan-lesson-title muted' : 'plan-lesson-title' }, l.gap ? '(empty: write it on any linked class day)' : (l.title || '(empty)')),
            h('span', { class: 'plan-actions' },
              h('button', { class: 'plan-mini', type: 'button', 'aria-label': `Move lesson ${l.n} earlier`, disabled: l.n <= 1, onclick: (e) => busy(e.currentTarget, async () => { await api('POST', '/api/plans/lessons/reorder', { course: c.id, from: l.n, to: l.n - 1 }); await paint(); await load(); }) }, '↑'),
              h('button', { class: 'plan-mini', type: 'button', 'aria-label': `Move lesson ${l.n} later`, onclick: (e) => busy(e.currentTarget, async () => { await api('POST', '/api/plans/lessons/reorder', { course: c.id, from: l.n, to: l.n + 1 }); await paint(); await load(); }) }, '↓'),
              h('button', { class: 'linklike small', type: 'button', title: 'Add a new lesson before this one; the later ones move on', onclick: (e) => busy(e.currentTarget, async () => { await api('POST', '/api/plans/lessons/insert', { course: c.id, n: l.n }); note = `New empty lesson ${l.n}: write it on any linked class day. The later lessons move one class day on.`; await paint(); await load(); }) }, 'Insert before'),
              h('button', { class: 'linklike small', type: 'button', 'aria-label': `Delete lesson ${l.n}`, title: 'Delete this lesson; the later ones move up', onclick: (e) => busy(e.currentTarget, async () => {
                if (!confirm(`Delete lesson ${l.n}${l.title ? ` ("${l.title}")` : ''} from every linked class? The later lessons move up one, so each class's days show what comes next. You can undo it right after.`)) return;
                const r = await api('POST', '/api/plans/lessons/delete', { course: c.id, n: l.n });
                undone = r.removed ? { course: c.id, n: l.n, parts: r.removed } : null;
                await paint(); await load();
              }) }, 'Delete')))))
            : h('p', { class: 'small muted' }, 'No lessons yet: open a class day and choose "Make it Lesson 1".'))),
        boxes.length >= 2 ? h('div', { class: 'plan-course-new' }, h('strong', null, 'Link hours of one course'),
          boxes.map((x) => h('label', { class: 'plan-check' }, x.input, ` ${S.classes[x.b.key].name} · ${x.b.label}`)), nm,
          h('label', { class: 'small' }, 'Lesson 1 is on or after', startIn),
          h('button', { class: 'btn', type: 'button', onclick: (e) => busy(e.currentTarget, async () => {
            await api('POST', '/api/plans/courses', { name: nm.value, blocks: boxes.filter((x) => x.input.checked).map((x) => x.b.key), start: startIn.value || undefined });
            toast('Linked'); await paint(); await load();
          }) }, 'Link them')) : (S.courses.length ? null : h('p', { class: 'muted' }, 'You need two or more classes to link.')));
    }
    openPanel('Lessons for several hours', body);
    paint().catch(showError);
  }

  // ---- Google (only when the integrations flag is on and the teacher turned a part on)
  function googleBlock(ed, d, b) {
    const g = S.google;
    if (!g || !g.enabled) return null;
    const on = (id) => (g.features || []).some((f) => f.id === id && f.on);
    const go = (fn, ok) => (e) => busy(e.currentTarget, async () => { await ed.save(); const r = await fn(); toast(typeof ok === 'function' ? ok(r) : ok); });
    const summary = () => { const p = ed.read(); return [p.assess ? `${ASSESS[p.assess]} today` : '', p.objective ? `Goal: ${p.objective}` : '', p.text, ...p.agenda.map((x, i) => `${i + 1}. ${x}`), p.homework ? `Homework: ${p.homework}` : '', ...p.links.map((l) => `${l.label || 'Link'}: ${l.url}`)].filter(Boolean).join('\n'); };
    const btns = [];
    if (on('calendar')) btns.push(h('button', { class: 'linklike small', type: 'button', onclick: go(() => api('POST', '/api/integrations/google/calendar/sync'), 'Sent to your Google Calendar') }, 'Send to Google Calendar'));
    if (on('tasks')) btns.push(h('button', { class: 'linklike small', type: 'button', onclick: go(() => { const p = ed.read(); if (!p.homework) throw new Error('Add homework first'); return api('POST', '/api/integrations/google/tasks/push', { items: [{ title: `${S.classes[b].name}: ${p.homework}`.slice(0, 200), notes: p.text, due: d, key: `plan-${b}-${d}` }] }); }, (r) => (r.skipped ? 'Already in Google Tasks' : 'Added to Google Tasks')) }, 'Add homework to Google Tasks'));
    if (on('classroom')) btns.push(h('button', { class: 'linklike small', type: 'button', onclick: go(() => api('POST', '/api/integrations/google/classroom/post', { block: b, kind: 'announcement', text: summary(), publish: false }), 'Saved as a draft in Google Classroom') }, 'Post to Classroom (as a draft)'));
    return h('div', { class: 'plan-google' }, btns.length ? btns : h('a', { class: 'small', href: 'account.html' }, 'Connect Google apps'));
  }

  function render() {
    S.boxes.clear();
    const mine = plannable();
    const none = !Object.keys(S.classes).length;
    if (S.view === 'class' && !mine.some((b) => b.key === S.block)) S.block = mine.length ? mine[0].key : null;
    for (const [id, v] of [['tab-grid', 'grid'], ['tab-week', 'week'], ['tab-month', 'month'], ['tab-class', 'class']]) {
      $(id).setAttribute('aria-selected', String(S.view === v));
      $(id).classList.toggle('on', S.view === v);
    }
    const q = new URLSearchParams({ view: S.view, ...(S.view === 'class' && S.block ? { class: S.block } : {}) });
    // (the day is in the address, not in what is remembered for next time). A change of tab is a step
    // Back returns from; moving along the weeks is not
    const url = `plans.html?${q}${S.day === today() ? '' : `&day=${S.day}`}`;
    if (S.pushNext && `${location.pathname.replace(/^.*\//, '')}${location.search}` !== url) history.pushState(null, '', url);
    else history.replaceState(null, '', url);
    S.pushNext = false;
    try { localStorage.setItem(VIEW_KEY, q.toString()); } catch { /* storage blocked */ }

    const days = shownDays();
    S.days = days;
    const one = S.view === 'week' || S.view === 'class'; // one day on screen
    $('range-title').textContent = S.view === 'month' ? monthName(S.day) : one ? `${S.day === today() ? 'Today · ' : ''}${fmtLongDay(S.day)}` : `Week of ${short(S.start)}`;
    const unit = { grid: 'week', week: 'school day', month: 'month', class: 'class day' }[S.view];
    $('range-prev').setAttribute('aria-label', `Previous ${unit}`);
    $('range-next').setAttribute('aria-label', `Next ${unit}`);
    $('range-prev').disabled = S.view === 'class' && !classDay(S.block, S.day, -1);
    $('range-next').disabled = S.view === 'class' && !classDay(S.block, S.day, 1);
    $('range-today').title = { grid: 'Back to this week', week: 'Back to today', month: 'Back to this month', class: 'Today, or the next day this class meets' }[S.view];
    const grid = S.view === 'grid' || S.view === 'month';
    $('plan-basic').hidden = grid; $('plan-menu').hidden = !grid;
    $('menu-flip').textContent = D.flip ? 'Days across the top' : 'Days down the side';
    $('menu-dense').textContent = D.dense ? 'Show full plans' : 'Titles only';
    $('menu-student').textContent = S.preview ? 'Back to editing' : 'Student view';
    $('menu-student').setAttribute('aria-pressed', String(S.preview));
    for (const id of ['menu-flip', 'menu-dense', 'menu-copy', 'menu-savetpl', 'menu-usetpl']) $(id).hidden = S.view === 'month';
    paintUndo();
    $('menu-lessons').hidden = mine.filter((b) => b.key !== ADVISORY).length < 2;
    $('menu-google').hidden = !(S.google && S.google.enabled && (S.google.features || []).some((f) => f.id === 'calendar' && f.on));
    $('preview-btn').setAttribute('aria-pressed', String(S.preview));
    $('preview-btn').textContent = S.preview ? 'Back to editing' : 'Student view';
    $('copy-week').hidden = S.view !== 'week' || S.preview;
    $('print-btn').hidden = S.preview;
    $('preview-note').hidden = !S.preview || grid;
    $('plan-head').hidden = none; $('plan-tools').hidden = none;
    document.querySelector('.plan-tabs').hidden = none;

    const pick = $('class-pick');
    pick.hidden = S.view !== 'class' || !mine.length;
    fill(pick, mine.map((b) => h('button', {
      class: 'plan-class-btn' + (b.key === S.block ? ' on' : ''), type: 'button', 'aria-pressed': String(b.key === S.block),
      onclick: () => { S.block = b.key; go(S.asked || S.day); }
    }, colorDot(b.color), S.classes[b.key].name, norm(S.classes[b.key].name) === norm(b.label) ? null : h('span', { class: 'small muted' }, ` ${b.label}`))));

    if (none) {
      fill($('plans'), h('div', { class: 'empty-state' },
        h('p', null, h('strong', null, 'No classes yet.'), ' Add the classes you teach (by color block) and they show up here, on the days they meet.'),
        h('a', { class: 'btn', href: 'schedule.html' }, 'Add my classes')));
      status();
      return;
    }
    if (S.view === 'class' && !S.block) { fill($('plans'), h('p', { class: 'muted' }, 'All your classes are prep or duty periods.')); status(); return; }
    closeMenu();
    fill($('plans'), S.view === 'class' ? renderClass() : S.view === 'grid' ? renderGrid(days) : S.view === 'month' ? renderMonth(days) : renderWeek([S.day]));
    if (S.focusKey) { const el = document.querySelector(`.pb-box[data-k="${S.focusKey}"]`); S.focusKey = null; if (el) { S.phoneDay = el.dataset.k.split('|')[0]; showPhoneDay(); el.focus(); el.scrollIntoView({ block: 'center' }); } }
    intro();
    status();
  }

  async function load() {
    const days = shownDays();
    // four weeks before too, so "Copy from last class" and "Copy last week" can find earlier plans
    const range = { from: addDays(days[0], -28), to: addDays(days[days.length - 1], 2) };
    const [list, off, hist] = await Promise.all([api('GET', `/api/plans?from=${range.from}&to=${range.to}`), api('GET', '/api/plans/days-off'), api('GET', '/api/plans/undo')]);
    S.loaded = { ...range, view: S.view };
    S.daysOff = Object.fromEntries(off.map((x) => [x.date, x]));
    S.undoSteps = hist.steps;
    S.plans = {};
    S.meta = {};
    for (const x of list) { S.plans[key(x.date, x.block)] = clean(x); S.meta[key(x.date, x.block)] = metaOf(x); }
    render();
  }
  // Show `day`: its week (Week), the day itself (Days), its month (Month), or the class's meeting on or
  // after it (One class). Typing still on its way is saved first.
  async function go(day, jump) {
    if (S.pending.size) { try { await flushAll(); } catch { /* asked about below */ } }
    if (S.pending.size && !confirm('Some plans are not saved yet. Leave them?')) return;
    S.pending.clear(); S.failed.clear();
    S.asked = day; // (One class moves on to a day the class meets; another class starts from the day asked for)
    if (S.view === 'class') {
      const mine = plannable();
      if (!mine.some((b) => b.key === S.block)) S.block = mine.length ? mine[0].key : null;
      if (S.block) day = classDay(S.block, day, 1, true) || classDay(S.block, day, -1) || day;
    }
    S.day = day;
    S.start = S.view === 'month' ? monthDays(day)[0] : mondayOf(day);
    S.srvUndo = null; // (Undo is for straight after: moving on ends it)
    // the same week again (‹ › in Days and One class): what is loaded is still right
    const days = shownDays();
    if (S.loaded && S.loaded.view === S.view && S.loaded.from === addDays(days[0], -28) && S.loaded.to === addDays(days[days.length - 1], 2)) { render(); return; }
    api('GET', '/api/plans/courses').then((c) => { S.courses = c; }).catch(() => {});
    fill($('plans'), h('p', { class: 'muted' }, 'Loading…'));
    try {
      await load();
      // on a phone the days are stacked: start at today's
      const t = document.querySelector('.plan-day.today, .plan-row.today');
      if (jump && t && S.view === 'grid' && window.matchMedia('(max-width: 1000px)').matches) t.scrollIntoView({ block: 'start' });
    } catch (e) { fill($('plans'), h('p', { class: 'notice error' }, e.message)); }
  }
  // ‹ ›: a week (Week), a school day (Days), a month (Month), or this class's next meeting (One class)
  function step(n) {
    if (S.view === 'grid') return go(addDays(S.day, n * 7));
    if (S.view === 'week') return go(MHSCalendar.nextSchoolDay(S.info.calendar, S.day, n) || addDays(S.day, n));
    if (S.view === 'month') { const m = Number(S.day.slice(0, 4)) * 12 + Number(S.day.slice(5, 7)) - 1 + n; return go(`${Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, '0')}-01`); }
    const to = classDay(S.block, S.day, n);
    return to ? go(to) : undefined;
  }
  $('range-prev').addEventListener('click', () => step(-1));
  $('range-next').addEventListener('click', () => step(1));
  $('range-today').addEventListener('click', () => go(today(), true));
  for (const [id, v] of [['tab-grid', 'grid'], ['tab-week', 'week'], ['tab-class', 'class'], ['tab-month', 'month']]) {
    $(id).addEventListener('click', () => { if (S.view !== v) { const from = S.view; S.view = v; S.pushNext = true; go((from === 'month' || (from === 'grid' && S.day === S.start)) && shownHasToday() ? today() : S.day); } }); // (a day picked on Days stays picked through the Week grid)
  }
  $('preview-btn').addEventListener('click', () => {
    if (!S.preview && S.pending.size) { toast('Wait a moment: a plan is still saving'); return; }
    S.preview = !S.preview; render();
  });
  $('copy-week').addEventListener('click', copyLastWeek);
  const inMenu = (id, fn) => $(id).addEventListener('click', (e) => { $('plan-menu').open = false; fn(e); });
  inMenu('menu-copy', copyLastWeek);
  inMenu('menu-flip', () => { D.flip = !D.flip; saveDisplay(); render(); });
  inMenu('menu-dense', () => { D.dense = !D.dense; saveDisplay(); render(); });
  inMenu('menu-student', () => { if (!S.preview && S.pending.size) { toast('Wait a moment: a plan is still saving'); return; } S.preview = !S.preview; render(); });
  inMenu('menu-trash', (e) => busy(e.currentTarget, openTrash));
  inMenu('menu-export', async () => { await flushAll(); openExport(); });
  inMenu('menu-import', openImport);
  inMenu('menu-student-link', () => {
    const url = `${location.origin}/teacher.html?t=${me.id}`;
    const box = h('input', { type: 'text', readonly: true, value: url, id: 'student-link-url', 'aria-label': 'Link for students', onfocus: (e) => e.target.select() });
    const dlg = h('dialog', { class: 'dialog share-dialog', 'aria-labelledby': 'student-link-title' },
      h('div', { class: 'dialog-head' }, h('h2', { id: 'student-link-title' }, 'Link for students'),
        h('button', { class: 'linklike', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, '×')),
      h('p', null, 'Post this link in Google Classroom. Students sign in with their school account and see your plans for the class they have with you.'),
      h('p', { class: 'small muted' }, 'They need you as the teacher of that class on My classes; the page tells them how if they haven\'t yet. Private plans are never shown.'),
      h('div', { class: 'share-row' }, box, h('button', { class: 'btn small', type: 'button', id: 'student-link-copy', onclick: () => copyText(url) }, 'Copy')),
      h('p', { class: 'student-link-see' }, h('a', { href: url, class: 'small' }, 'See what students see')));
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  });
  inMenu('menu-share', () => openShare('plans', { classes: plannable().map((b) => [b.key, S.classes[b.key].name + (norm(S.classes[b.key].name) === norm(b.label) ? '' : ` (${b.label})`)]), block: S.view === 'class' ? S.block : null }));
  $('plan-search').addEventListener('submit', (e) => { e.preventDefault(); const q = $('plan-q').value.trim(); if (q.length < 3) { toast('Type at least 3 letters to search', 'error'); return; } busy(e.submitter, () => search(q)); });
  inMenu('menu-print', async () => { await flushAll(); printWeek(); });
  inMenu('menu-savetpl', saveWeekTemplate);
  inMenu('menu-usetpl', useWeekTemplate);
  inMenu('menu-lessons', openLessons);
  inMenu('menu-google', (e) => busy(e.currentTarget, async () => { const r = await api('POST', '/api/integrations/google/calendar/sync'); toast(`Google Calendar updated (${r.created + r.updated} changed)`); }));
  $('print-btn').addEventListener('click', async () => { await flushAll(); printWeek(); });
  window.addEventListener('beforeunload', (e) => { if (S.pending.size) { e.preventDefault(); e.returnValue = ''; } });

  try {
    [S.info, S.classes, S.reach, S.courses, S.templates, S.google] = await Promise.all([loadCalendar(), api('GET', '/api/classes'), api('GET', '/api/plans/reach').catch(() => null),
      api('GET', '/api/plans/courses').catch(() => []), api('GET', '/api/plans/templates').catch(() => []), api('GET', '/api/integrations').catch(() => null)]);
  } catch (e) { fill($('plans'), h('p', { class: 'notice error' }, e.message)); return; }
  // ?day= opens that day (?date=, from Today, its week); otherwise the view used last time, at today
  addEventListener('popstate', () => {
    const p = new URLSearchParams(location.search);
    const v = p.get('view');
    S.view = ['grid', 'week', 'month', 'class'].includes(v) ? v : 'grid';
    if (p.get('class')) S.block = p.get('class');
    const day = p.get('day');
    go(day && MHSCalendar.parseDate(day) !== null ? day : today(), true);
  });
  let params = new URLSearchParams(location.search);
  const asked = [params.get('day'), params.get('date')].find((x) => x && MHSCalendar.parseDate(x) !== null) || null;
  if (!asked && !params.has('view')) { try { params = new URLSearchParams(localStorage.getItem(VIEW_KEY) || ''); } catch { /* storage blocked */ } }
  const wanted = params.get('view');
  S.view = ['grid', 'week', 'month', 'class'].includes(wanted) ? wanted : 'grid';
  S.block = params.get('class');
  go(asked || today(), true);
})();
