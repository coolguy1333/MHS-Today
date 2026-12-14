// A teacher's lesson plans for their students (teacher.html?t=<teacher id>): the link a teacher posts
// in Google Classroom. You sign in like anywhere else, and see the plans for the classes where you
// list this teacher on My classes; if you don't yet, the page says how.
(async function () {
  renderNav('');
  const me = await requireLogin();
  const id = new URLSearchParams(location.search).get('t') || '';
  const title = $('tp-title'), sub = $('tp-sub'), body = $('tp-body');
  let r;
  try {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error('This link is not complete. Ask your teacher for it again.');
    r = await api('GET', `/api/plans/teacher/${id}`);
  } catch (e) {
    sub.textContent = '';
    fill(body, h('div', { class: 'card' }, h('p', null, e.message), h('p', null, h('a', { class: 'btn small secondary', href: 'index.html' }, 'Go to Today'))));
    return;
  }
  title.textContent = `${r.teacher.name}: lesson plans`;
  document.title = `${r.teacher.name}: lesson plans · MHS Today`;
  if (!r.listed) {
    sub.textContent = '';
    fill(body, h('div', { class: 'card' },
      isTeacher(me) ? [h('p', null, 'These plans are for this teacher\'s students. Your own plans, and the link for your students, are on Lesson plans.'), h('p', null, h('a', { class: 'btn small secondary', href: 'plans.html' }, 'Open Lesson plans'))]
        : [h('p', null, h('strong', null, 'One step first. '), `To see these plans, put "${r.teacher.lastName}" as the teacher of the class you have with them on My classes (in the right color block).`),
          h('p', { class: 'small muted' }, 'After that, the plans also show next to the class on Today and on your calendar.'),
          h('p', null, h('a', { class: 'btn', href: 'schedule.html' }, 'Open My classes'))]));
    return;
  }
  sub.textContent = r.self ? 'This is what your students see with this link (once they list you as their teacher).' : `For ${r.classes.map((c) => c.name).join(', ')}.`;
  const days = [...new Set(r.plans.map((p) => p.date))];
  const upcoming = days.filter((d) => d >= r.today), past = days.filter((d) => d < r.today).reverse();
  const dayCard = (d) => h('div', { class: 'card tp-day' + (d === r.today ? ' today' : '') },
    h('h2', null, d === r.today ? `Today · ${fmtLongDay(d)}` : fmtLongDay(d)),
    r.plans.filter((p) => p.date === d).map((p) => {
      const mine = r.classes.find((c) => c.block === p.block);
      return h('div', { class: 'tp-plan' },
        h('div', null, colorDot((MHSBell.blockInfo(p.block) || {}).color), h('strong', null, mine ? mine.name : p.className), p.hour ? h('span', { class: 'small muted' }, ` · Hour ${p.hour}`) : null),
        h('div', { class: 'plan-line' }, planParts(p)));
    }));
  fill(body,
    upcoming.length ? upcoming.map(dayCard) : h('div', { class: 'card' }, h('p', { class: 'muted' }, 'No plans are posted for the coming days yet.')),
    past.length ? h('details', { class: 'tp-past' }, h('summary', null, 'Earlier'), past.map(dayCard)) : null);
})();
