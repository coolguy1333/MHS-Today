// Lesson plans (teachers). Two ways to plan, same boxes underneath:
//   By week:  each school day of a week, with the classes that meet that day (from the day letter and
//             that day's schedule: advisory, early release and custom days show their own times).
//   By class: one class, every day it meets over four weeks, to lay out a unit.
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
    for (const el of [document.querySelector('.plan-tabs'), $('plan-head'), $('plan-tools'), $('plan-intro')]) if (el) el.hidden = true;
    fill($('plans'),
      h('p', { class: 'notice' }, 'Your teacher account is waiting for an MHS Today admin (the people who run the site) to check that it is really staff and approve it. You can write lesson plans once it is; your Today page will say so.'),
      h('p', null, 'Meanwhile, add the classes you teach on ', h('a', { href: 'schedule.html' }, 'My classes'), ', so they are ready to plan the moment you are approved.'));
    return;
  }
  const { addDays, dayInfo } = MHSCalendar;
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
    view: 'grid', block: null, start: null, preview: false, days: [], cells: [], courses: [], templates: [], google: null,
    boxes: new Map(), // 'date|block' -> the box on screen ({ set, box }), so "Same for Hour 5" can fill it
    pending: new Set(), // boxes with typing not saved yet
    undo: null, // { label, run }: the last removal, so it can be put back
    failed: new Set() // boxes whose last save failed
  };

  const today = () => schoolClock(S.info).date;
  const mondayOf = (d) => { const wd = utcDate(d).getUTCDay(); return addDays(d, wd === 0 ? 1 : wd === 6 ? 2 : 1 - wd); };
  const key = (d, b) => `${d}|${b}`;
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  // a prep or duty period: nothing for students to see, so no plan box
  const free = (name) => /\b(prep|planning|plan period|duty|office hours?)\b/i.test(name || '');
  const plannable = () => [...BLOCKS, ADV].filter((b) => S.classes[b.key] && !free(S.classes[b.key].name));
  const weeks = () => (S.view === 'class' ? 4 : 1);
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
  const blank = () => ({ text: '', objective: '', homework: '', assess: '', links: [], agenda: [], lesson: null, own: false, off: false });
  const clean = (x) => ({
    text: String((x && x.text) || '').trim(), objective: String((x && x.objective) || '').trim(), homework: String((x && x.homework) || '').trim(),
    assess: x && (x.assess === 'quiz' || x.assess === 'test') ? x.assess : '',
    links: ((x && x.links) || []).filter((l) => l && String(l.url || '').trim()).slice(0, 3).map((l) => ({ url: String(l.url).trim(), label: String(l.label || '').trim() })),
    agenda: ((x && x.agenda) || []).map((t) => String(t || '').trim()).filter(Boolean).slice(0, 8),
    lesson: x && Number.isInteger(x.lesson) ? x.lesson : null, own: !!(x && x.own), off: !!(x && x.off)
  });
  // a copy with no lesson number: for copying a plan to another day or class
  const plain = (x) => ({ ...clean(x), lesson: null, own: false, off: true });
  const isBlank = (x) => { const c = clean(x); return !c.text && !c.objective && !c.homework && !c.assess && !c.links.length && !c.agenda.length; };
  const same = (x, y) => JSON.stringify({ ...clean(x), off: false }) === JSON.stringify({ ...clean(y), off: false });
  const ASSESS = { quiz: 'Quiz', test: 'Test' };
  // the first line of a plan, as the calendar title shows it
  const headline = (x) => (x.objective || x.text || x.homework || '').split('\n')[0];
  const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
  // ---- saving
  function remember(d, b, plan, res) {
    const k = key(d, b);
    const src = res && !res.deleted && typeof res.text === 'string' ? res : plan; // what the server kept (a shared lesson may bring its own content)
    if (isBlank(src)) { delete S.plans[k]; delete S.meta[k]; } else { S.plans[k] = clean(src); S.meta[k] = metaOf(res); }
  }
  // what a save sends: the lesson number is left out unless it is set, or the day is marked "not a lesson" (null)
  function putParts(plan) {
    const c = clean(plan), body = { ...c };
    delete body.off;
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
    const res = await api('POST', '/api/plans/bulk', { plans: items.map((i) => ({ block: i.block, date: i.date, ...clean(i.plan), lesson: null })) }); // copies are ordinary plans, never new lessons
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
    const shown = S.view === 'grid' ? S.cells : [...S.boxes.keys()];
    if (!shown.length) { el.textContent = ''; return; }
    const planned = shown.filter((k) => S.plans[k]).length;
    const what = S.view === 'class' ? `${S.classes[S.block].name} classes planned in these four weeks` : S.view === 'grid' ? 'class days planned this week' : 'classes planned this week';
    const save = S.failed.size ? h('span', { class: 'bad' }, `${plural(S.failed.size, 'plan', 'plans')} not saved`)
      : S.pending.size ? 'Saving…' : 'All changes saved';
    const lost = S.days.reduce((n, d) => n + unseenBlocks(d, dayInfo(S.info.calendar, d)).filter((b) => S.view !== 'class' || b === S.block).length, 0);
    fill(el, h('strong', null, `${planned} of ${shown.length}`), ` ${what} · `, save,
      lost ? [' · ', h('span', { class: 'bad' }, `${plural(lost, 'plan', 'plans')} students won't see (the calendar changed; see below)`)] : null);
  }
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
      h('label', { class: 'small' }, 'Goal', goal), stepsWrap, h('label', { class: 'small' }, 'Homework', hw), h('label', { class: 'small' }, 'Quiz or test', assess),
      h('div', { class: 'plan-links' }, h('span', { class: 'small' }, 'Links (https only; students tap them)'),
        rows.map((r) => h('div', { class: 'plan-link-row' }, r.url, r.name)), addLink),
      h('p', { class: 'small muted' }, 'Links only, no file uploads. Students will see them. No student names or grades.'));
    const chips = h('span', { class: 'plan-chips small' });
    let open = false;
    const toggle = h('button', { class: 'linklike small plan-toggle', type: 'button', 'aria-expanded': 'false', onclick: () => { open = !open; layout(); } });
    // lessons: this plan's place in its course, shared with the other sections (see src/plans.js)
    const L = { lesson: init.lesson || null, own: !!init.own, off: false };
    const course = S.courses.find((c) => c.blocks.includes(b));
    function layout() {
      const cur = read();
      shown = Math.max(shown, 1, cur.links.length);
      rows.forEach((r, i) => { r.url.parentElement.hidden = i >= shown; });
      addLink.hidden = shown >= 3;
      more.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.textContent = open ? 'Hide goal, homework, quiz, links' : '+ Goal, homework, quiz, links';
      const bits = [cur.assess ? ASSESS[cur.assess] : null, cur.objective ? 'Goal' : null, cur.agenda.length ? plural(cur.agenda.length, 'step', 'steps') : null, cur.homework ? 'Homework' : null, cur.links.length ? plural(cur.links.length, 'link', 'links') : null].filter(Boolean);
      chips.textContent = open || !bits.length ? '' : bits.join(' · ');
    }
    const read = () => clean({ text: box.value, objective: goal.value, homework: hw.value, assess: assess.value, links: rows.map((r) => ({ url: r.url.value, label: r.name.value })), agenda: steps.map((x) => x.value), lesson: L.lesson, own: L.own, off: L.off });
    function write(plan) {
      const p = clean(plan);
      box.value = p.text; goal.value = p.objective; hw.value = p.homework; assess.value = p.assess;
      rows.forEach((r, i) => { r.url.value = p.links[i] ? p.links[i].url : ''; r.name.value = p.links[i] ? p.links[i].label : ''; });
      steps.length = 0; p.agenda.forEach((x) => addStep(x)); repaintSteps();
      L.lesson = p.lesson; L.own = p.own; L.off = p.off;
      if (p.objective || p.homework || p.assess || p.links.length || p.agenda.length) open = true;
      shown = Math.max(1, p.links.length);
      layout(); paintLesson();
    }

    const lessonBar = h('div', { class: 'plan-lesson', hidden: !course });
    let suggestion = null;
    function paintLesson() {
      if (!course) return;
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
          L.lesson = saved.lesson; L.own = saved.own; L.off = saved.lesson ? false : L.off;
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
        if (plan.lesson) { await savePlan(to, b, plan); await savePlan(d, b, blank()); } // a lesson keeps its number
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
        if (!confirm(`Skip a lesson on ${fmtLongDay(d)} for this class? Its later lessons count one back, so it picks up where it left off. The other classes are not changed.`)) return;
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
      skipBtn.hidden = !(course && (L.lesson || empty));
    }
    const onInput = () => { state.textContent = ''; S.pending.add(k); layout(); actions(); status(); clearTimeout(timer); timer = setTimeout(save, 800); };
    const wrap = h('div', { class: 'plan-box' }, lessonBar, box, h('div', { class: 'plan-more-bar' }, toggle, chips), more);
    wrap.addEventListener('input', onInput);
    wrap.addEventListener('change', onInput);
    wrap.addEventListener('focusout', (e) => { if (!wrap.contains(e.relatedTarget)) save(); });
    actions();
    S.boxes.set(k, { set, box, actions, flush: save });
    const actionEls = h('span', { class: 'plan-actions' }, copyBtn, sameBtns, laterBtn, moveBtn, clearBtn, skipBtn);
    if (opts.menu) return { main: [wrap, h('div', { class: 'plan-foot' }, state)], actionEls, moveInput, read, set, save, flush: save, empty: () => isBlank(read()) };
    return [wrap, h('div', { class: 'plan-foot' }, state, actionEls), moveInput];
  }

  // Exactly what students get for this class on this day: the "In class:" lines under the class on their
  // Today page (under the name they typed for it), and the entry on their calendar.
  function studentView(d, b) {
    const plan = S.plans[key(d, b)];
    const r = S.reach && S.reach.classes[b];
    const who = !r ? null : r.students ? `${plural(r.students, 'student sees', 'students see')} this.` : 'No students see this yet.';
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
    const fix = !r.students || r.otherNames.length || r.noTeacher || r.unsure || (r.otherBlocks || []).length || (r.namedDifferently || []).some((o) => o.yours) || (r.differentClass || []).length;
    return h('button', {
      class: 'reach-badge' + (r.students ? '' : ' none') + (fix ? ' fix' : ''), type: 'button',
      title: fix ? 'See who is missing and how to fix it' : 'Students who have this class on MHS Today',
      onclick: () => { S.block = block; if (S.view === 'class') render(); else { S.view = 'class'; go(S.start); } }
    }, r.students ? `${plural(r.students, 'student sees', 'students see')} it` : 'No students yet');
  }
  function reachPanel(block) {
    const r = S.reach && S.reach.classes[block];
    const c = S.classes[block], b = binfo(block);
    if (!r) return null;
    const last = S.reach.lastName || 'your last name';
    const lines = [];
    lines.push(h('p', null, r.students
      ? [h('strong', null, plural(r.students, 'student', 'students')), ` ${r.students === 1 ? 'has' : 'have'} you for ${b.label} on MHS Today and ${r.students === 1 ? 'sees' : 'see'} these plans.`]
      : [h('strong', null, 'No students see these plans yet.'), ` They will once they put "${last}" as the teacher of their ${b.label} class on My classes.`]));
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
    return h('div', { class: 'reach-panel' + (r.students ? '' : ' none') }, lines);
  }

  // ---- the two views
  function renderWeek(days) {
    const t = today();
    return h('div', { class: 'plan-week' }, days.map((d) => {
      const di = dayInfo(S.info.calendar, d);
      const kind = dayKind(di);
      const head = h('div', { class: 'pd-head' }, h('strong', null, d === t ? `Today · ${fmtShortDay(d)}` : fmtShortDay(d)),
        h('span', { class: 'small muted pd-kind' }, di.schoolDay ? [di.dayLetter ? `Day ${di.dayLetter}` : 'Day ?', kind ? [' ', h('span', { class: 'day-kind' }, kind)] : null] : di.label || 'No school'));
      let body;
      if (!di.schoolDay) body = h('p', { class: 'small muted' }, di.label ? `No school: ${di.label}.` : 'No school.');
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
          onclick: (e) => busy(e.currentTarget, async () => { if (plan.lesson) { await savePlan(d, b, blank()); await savePlan(next, b, plan); } else await savePlans([{ date: next, block: b, plan }, { date: d, block: b, plan: blank() }]); toast(`Moved to ${fmtShortDay(next)}`); render(); })
        }, `Move to next class (${fmtShortDay(next)})`) : null,
        h('button', {
          class: 'linklike small', type: 'button',
          onclick: (e) => busy(e.currentTarget, async () => { await savePlan(d, b, blank()); toast('Plan removed'); render(); })
        }, 'Remove it')));
  }
  const unseen = (d, di) => unseenBlocks(d, di).map((b) => unseenNote(d, di, b));
  function renderClass(days) {
    const block = S.block, c = S.classes[block], b = binfo(block), t = today();
    const rows = [];
    for (const d of days) {
      const di = dayInfo(S.info.calendar, d);
      if (!di.schoolDay) {
        if (di.reason !== 'weekend') rows.push(h('div', { class: 'plan-row off small muted' }, h('span', { class: 'pr-date' }, fmtShortDay(d)), di.label ? `No school: ${di.label}` : 'No school'));
        if (S.plans[key(d, block)]) rows.push(unseenNote(d, di, block));
        continue;
      }
      const m = di.dayLetter ? meetingOn(di) : null;
      const at = m && m.list.find((x) => x.block === block);
      if (m && !at) {
        const skip = m.skipped.find((x) => x.block === block);
        if (skip) rows.push(h('div', { class: 'plan-row off small muted' }, h('span', { class: 'pr-date' }, fmtShortDay(d)), `${dayKind(di)} schedule: Hour ${skip.hour} doesn't meet`));
        if (S.plans[key(d, block)]) rows.push(unseenNote(d, di, block));
        continue; // this class doesn't meet that day
      }
      const kind = dayKind(di);
      const when = at ? [`${di.dayLetter ? `Day ${di.dayLetter} · ` : ''}${hourOf(at)}`, h('br'), times(at.period), kind ? [' · ', h('span', { class: 'day-kind' }, kind)] : null] : 'Day letter not set yet';
      rows.push(h('div', { class: 'plan-row' + (d === t ? ' today' : '') + (d < t ? ' past' : '') },
        h('div', { class: 'pr-date' }, h('strong', null, d === t ? `Today · ${fmtShortDay(d)}` : fmtShortDay(d)), h('div', { class: 'small muted' }, when)),
        at ? h('div', { class: 'pd-class' }, planBox(d, block, b.key === ADVISORY ? c.name : `${c.name} (${b.label})`)) : h('p', { class: 'small muted' }, 'Plans can be added once an admin sets the day letter.')));
    }
    return [reachPanel(block), rows.length ? h('div', { class: 'plan-rows' }, rows) : h('p', { class: 'muted' }, `${c.name} doesn't meet in these weeks.`)];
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
        if (plan && !plan.lesson && plan.text !== SKIP_NOTE && !S.plans[key(d, b)]) out.push({ date: d, block: b, plan: plain(plan) });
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
  function printWeek() {
    const days = weekdays(S.start, 1);
    const mine = plannable();
    const cell = (d, b) => {
      const at = meetsOn(d, b.key);
      if (!at) return h('td', { class: 'pp-off' }, '–');
      const plan = S.plans[key(d, b.key)];
      return h('td', null, h('div', { class: 'small' }, hourOf(at)), plan ? planParts(plan, true) : h('span', { class: 'muted' }, ''));
    };
    fill($('print-area'),
      h('h1', null, `Lesson plans: week of ${short(days[0])}`),
      h('p', { class: 'small' }, `${me.name || 'Teacher'} · printed ${fmtShortDay(today())} · MHS Today`),
      h('table', { class: 'print-grid' },
        h('thead', null, h('tr', null, h('th', null, 'Class'), days.map((d) => { const di = dayInfo(S.info.calendar, d); return h('th', null, fmtShortDay(d), h('div', { class: 'small' }, di.schoolDay ? (di.dayLetter ? `Day ${di.dayLetter}` : '') : (di.label || 'No school'))); }))),
        h('tbody', null, mine.map((b) => h('tr', null, h('th', null, S.classes[b.key].name, h('div', { class: 'small' }, b.label)), days.map((d) => cell(d, b)))))));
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
        h('li', null, h('strong', null, 'Tap a class and day.'), ' Each class is a row; each day it meets is a box.'),
        h('li', null, h('strong', null, 'Type what the class is doing.'), ' It saves by itself. Goal, homework, quiz and links are one tap away.'),
        h('li', null, h('strong', null, 'Students see it on Today.'), ' The pop-up shows exactly what they see, and the badge on each class says how many students get it.')),
      h('p', { class: 'small muted' }, 'Teaching the same course in several hours? "More" has Lessons, so one lesson is written once for all of them.'),
      h('div', { class: 'row' },
        S.view === 'grid' ? h('button', { class: 'btn', type: 'button', onclick: () => { const c = document.querySelector('button.pg-cell'); if (c) c.click(); } }, 'Show me') : null,
        h('button', { class: 'btn secondary', type: 'button', onclick: () => { try { localStorage.setItem(INTRO_KEY, '1'); } catch { /* storage blocked */ } el.hidden = true; } }, 'Got it')));
  }

  // ---- the week grid: classes down, days across; tap a cell to edit that class on that day
  function renderGrid(days) {
    const t = today();
    const list = plannable();
    S.cells = [];
    const notSet = days.some((d) => { const di = dayInfo(S.info.calendar, d); return di.schoolDay && !di.dayLetter; });
    const head = h('div', { class: 'pg-head', 'aria-hidden': 'true' }, h('span'), days.map((d) => h('span', { class: 'pg-colhead' + (d === t ? ' today' : '') }, fmtShortDay(d))));
    const rows = list.map((b) => {
      const c = S.classes[b.key];
      const cells = days.map((d) => {
        const di = dayInfo(S.info.calendar, d);
        const m = di.schoolDay && di.dayLetter ? meetingOn(di).list.find((x) => x.block === b.key) : null;
        const dayLabel = h('span', { class: 'pg-day' }, d === t ? `Today · ${fmtShortDay(d)}` : fmtShortDay(d));
        if (!m) return h('div', { class: 'pg-cell off' }, dayLabel, h('span', { class: 'small muted' }, !di.schoolDay ? (di.label || 'No school') : !di.dayLetter ? 'Day not set' : '–'));
        const k = key(d, b.key);
        S.cells.push(k);
        const plan = S.plans[k];
        const what = plan ? (headline(plan) || (plan.agenda[0]) || 'Plan') : '';
        return h('button', {
          class: 'pg-cell' + (plan ? ' has' : '') + (d === t ? ' today' : ''), type: 'button', 'data-k': k,
          onclick: () => openSheet(d, b.key)
        }, h('span', { class: 'sr-only' }, `${c.name}, ${fmtLongDay(d)}: `), dayLabel,
        plan ? h('span', { class: 'pg-line' }, plan.assess ? h('span', { class: 'badge plan-assess' }, ASSESS[plan.assess]) : null, plan.assess ? ' ' : null, what) : h('span', { class: 'pg-add' }, '+ Plan'),
        h('span', { class: 'pg-meta small' }, [plan && plan.lesson ? `Lesson ${plan.lesson}${plan.own ? ' (own)' : ''}` : null, times(m.period)].filter(Boolean).join(' · ')));
      });
      return h('div', { class: 'pg-row' }, h('div', { class: 'pg-class' }, h('span', null, colorDot(b.color), h('strong', null, c.name)), h('span', { class: 'small muted' }, b.label), reachBadge(b.key)), cells);
    });
    return [
      notSet ? h('p', { class: 'small muted' }, "Some days don't have a day letter yet, so there's no telling which classes meet. An admin sets those.") : null,
      h('div', { class: 'pg' }, head, rows), days.map((d) => unseen(d, dayInfo(S.info.calendar, d)))
    ];
  }

  // ---- a pop-up (a sheet on a phone) for one class on one day
  function openPanel(title, ...body) {
    const dlg = h('dialog', { class: 'plan-sheet', 'aria-label': title });
    add(dlg, h('div', { class: 'sheet-head' }, h('h2', null, title)), body, h('div', { class: 'sheet-foot' }, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Done')));
    dlg.addEventListener('close', () => dlg.remove());
    add(document.body, dlg);
    dlg.showModal();
    return dlg;
  }
  function openSheet(d, b) {
    const c = S.classes[b], bi = binfo(b);
    const at = meetsOn(d, b);
    const dlg = h('dialog', { class: 'plan-sheet', 'aria-label': `${c.name}, ${fmtLongDay(d)}` });
    const preview = h('div', { class: 'plan-sheet-preview' });
    const paintPreview = () => fill(preview, h('div', { class: 'small muted' }, 'What students see'), studentView(d, b));
    const ed = planBox(d, b, c.name, { menu: true, onSaved: paintPreview, onChanged: () => dlg.close() });
    const menu = h('details', { class: 'plan-moremenu' }, h('summary', null, 'More: copy, move, templates'),
      h('div', { class: 'plan-moreitems' }, ed.actionEls, ed.moveInput, dayTemplates(ed), googleBlock(ed, d, b)));
    add(dlg,
      h('div', { class: 'sheet-head' }, h('div', null, h('h2', null, colorDot(bi.color), c.name),
        h('div', { class: 'small muted' }, [fmtLongDay(d), at ? `${hourOf(at)} ${times(at.period)}` : null].filter(Boolean).join(' · ')))),
      ed.main, menu, preview,
      h('div', { class: 'sheet-foot' }, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Done')));
    dlg.addEventListener('close', async () => {
      try { await ed.flush(); } catch { /* shown in the box */ }
      S.boxes.clear(); dlg.remove();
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
            : h('p', { class: 'small muted' }, 'No lessons yet: open a class day and choose "Make this Lesson 1".'))),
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
    for (const [id, v] of [['tab-grid', 'grid'], ['tab-week', 'week'], ['tab-class', 'class']]) {
      $(id).setAttribute('aria-selected', String(S.view === v));
      $(id).classList.toggle('on', S.view === v);
    }
    const q = new URLSearchParams({ view: S.view, ...(S.view === 'class' && S.block ? { class: S.block } : {}) });
    history.replaceState(null, '', `plans.html?${q}`);
    try { localStorage.setItem(VIEW_KEY, q.toString()); } catch { /* storage blocked */ }

    const days = weekdays(S.start, weeks());
    S.days = days;
    $('range-title').textContent = S.view === 'class' ? `${short(days[0])} – ${short(days[days.length - 1])}` : `Week of ${short(S.start)}`;
    $('range-prev').setAttribute('aria-label', S.view === 'class' ? 'Earlier weeks' : 'Previous week');
    $('range-next').setAttribute('aria-label', S.view === 'class' ? 'Later weeks' : 'Next week');
    const grid = S.view === 'grid';
    $('plan-basic').hidden = grid; $('plan-menu').hidden = !grid;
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
      onclick: () => { S.block = b.key; render(); }
    }, colorDot(b.color), S.classes[b.key].name, norm(S.classes[b.key].name) === norm(b.label) ? null : h('span', { class: 'small muted' }, ` ${b.label}`))));

    if (none) {
      fill($('plans'), h('div', { class: 'empty-state' },
        h('p', null, h('strong', null, 'No classes yet.'), ' Add the classes you teach (by color block) and they show up here, on the days they meet.'),
        h('a', { class: 'btn', href: 'schedule.html' }, 'Add my classes')));
      status();
      return;
    }
    if (S.view === 'class' && !S.block) { fill($('plans'), h('p', { class: 'muted' }, 'All your classes are prep or duty periods.')); status(); return; }
    fill($('plans'), S.view === 'class' ? renderClass(days) : S.view === 'grid' ? renderGrid(days) : renderWeek(days));
    intro();
    status();
  }

  async function load() {
    const end = addDays(S.start, weeks() * 7 - 1);
    // four weeks before too, so "Copy from last class" and "Copy last week" can find earlier plans
    const list = await api('GET', `/api/plans?from=${addDays(S.start, -28)}&to=${end}`);
    S.plans = {};
    S.meta = {};
    for (const x of list) { S.plans[key(x.date, x.block)] = clean(x); S.meta[key(x.date, x.block)] = metaOf(x); }
    render();
  }
  function go(start, jump) {
    if (S.pending.size && !confirm('Some plans are still saving. Leave them?')) return;
    S.pending.clear(); S.failed.clear();
    S.start = start;
    api('GET', '/api/plans/courses').then((c) => { S.courses = c; }).catch(() => {});
    fill($('plans'), h('p', { class: 'muted' }, 'Loading…'));
    load().then(() => {
      // on a phone the days are stacked: start at today's
      const t = document.querySelector('.plan-day.today, .plan-row.today');
      if (jump && t && window.matchMedia('(max-width: 1000px)').matches) t.scrollIntoView({ block: 'start' });
    }).catch((e) => fill($('plans'), h('p', { class: 'notice error' }, e.message)));
  }
  const step = (n) => go(addDays(S.start, n * 7 * weeks()));
  $('range-prev').addEventListener('click', () => step(-1));
  $('range-next').addEventListener('click', () => step(1));
  $('range-today').addEventListener('click', () => go(mondayOf(today()), true));
  $('tab-grid').addEventListener('click', () => { if (S.view !== 'grid') { S.view = 'grid'; go(S.start); } });
  $('tab-week').addEventListener('click', () => { if (S.view !== 'week') { S.view = 'week'; go(S.start); } });
  $('tab-class').addEventListener('click', () => { if (S.view !== 'class') { S.view = 'class'; go(S.start); } });
  $('preview-btn').addEventListener('click', () => {
    if (!S.preview && S.pending.size) { toast('Wait a moment: a plan is still saving'); return; }
    S.preview = !S.preview; render();
  });
  $('copy-week').addEventListener('click', copyLastWeek);
  const inMenu = (id, fn) => $(id).addEventListener('click', (e) => { $('plan-menu').open = false; fn(e); });
  inMenu('menu-copy', copyLastWeek);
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
  // ?date= (from Today) opens that week; otherwise the view used last time
  let params = new URLSearchParams(location.search);
  const asked = params.get('date');
  if (!asked && !params.has('view')) { try { params = new URLSearchParams(localStorage.getItem(VIEW_KEY) || ''); } catch { /* storage blocked */ } }
  const wanted = params.get('view');
  S.view = !asked && wanted === 'class' ? 'class' : wanted === 'week' ? 'week' : 'grid';
  S.block = params.get('class');
  go(mondayOf(asked && MHSCalendar.parseDate(asked) !== null ? asked : today()), true);
})();
