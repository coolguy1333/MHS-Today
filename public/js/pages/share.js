// A public share link (share.html#t=<token>): a read-only page for anyone with the link, signed in
// or not. What it holds is decided by the server (src/shares.js); this page only draws it.
(async function () {
  const { dayInfo, addDays } = MHSCalendar;
  const { formatTime } = MHSBell;
  const token = (location.hash.match(/t=([0-9a-f]{48})/) || [])[1];
  const body = $('share-body');
  addEventListener('hashchange', () => location.reload()); // another share link pasted into the same tab
  const gone = (msg) => { $('share-title').textContent = 'This link doesn\'t work'; $('share-sub').textContent = msg || 'It may have been turned off or run out. Ask the person who sent it for a new one.'; fill(body, h('p', null, h('a', { class: 'btn secondary', href: '/' }, 'Open MHS Today'))); };
  if (!token) return gone('The link is not complete. Copy all of it and try again.');
  let data, info;
  try {
    [data, info] = await Promise.all([api('GET', `/api/share/${token}`), api('GET', '/api/calendar')]);
  } catch (e) { return gone(e.status === 404 || e.status === undefined ? null : e.message); }
  info.offset = info.serverTime - Date.now();
  MHSBell.useCustom(info.calendar.customTypes);
  const now = schoolClock(info), today = now.date;
  const school = ['school', 'events', 'lunch', 'links'].includes(data.kind);
  document.title = `${data.title} · MHS Today`;
  $('share-title').textContent = data.title;
  $('share-sub').textContent = school ? 'Marshfield High School, on MHS Today' : `Shared by ${data.by}`;
  const foot = $('share-foot');
  foot.hidden = false;
  fill(foot, 'A read-only page from MHS Today, an independent student project. ', data.expires ? `This link works until ${fmtLongDay(new Date(data.expires).toISOString().slice(0, 10))}. ` : '', h('a', { href: 'index.html' }, 'Open MHS Today'));

  const card = (title, ...kids) => h('section', { class: 'card' }, title ? h('h2', null, title) : null, kids);
  const dayLine = (d) => { const di = dayInfo(info.calendar, d); return di.schoolDay ? [di.dayLetter ? `Day ${di.dayLetter}` : '', scheduleTitle(di.scheduleType)].filter(Boolean).join(' · ') : (di.label || (di.reason === 'weekend' ? 'Weekend' : 'No school')); };
  const dayHead = (d) => h('h3', { class: 'share-day' + (d === today ? ' today' : '') }, d === today ? `Today · ${fmtLongDay(d)}` : fmtLongDay(d), h('span', { class: 'small muted' }, ` ${dayLine(d)}`));
  const mondayOf = (d) => addDays(d, -((new Date(MHSCalendar.parseDate(d)).getUTCDay() + 6) % 7));
  const byDay = (list) => { const m = new Map(); for (const x of list) { if (!m.has(x.date)) m.set(x.date, []); m.get(x.date).push(x); } return m; };
  const colorOf = (b) => (b === MHSBell.ADVISORY ? null : (MHSBell.blockInfo(b) || {}).color);

  // ---- a teacher's lesson plans: week by week, this week first (earlier weeks folded away)
  function plans() {
    const days = byDay(data.plans);
    const weeks = new Map();
    for (const d of days.keys()) { const w = mondayOf(d); if (!weeks.has(w)) weeks.set(w, []); weeks.get(w).push(d); }
    const thisWeek = mondayOf(today);
    const week = (w, ds) => h('section', { class: 'card share-week' }, h('h2', null, w === thisWeek ? 'This week' : `Week of ${fmtShortDay(w).replace(/^\w+, /, '')}`),
      ds.sort().map((d) => h('div', { class: 'share-dayblock' }, dayHead(d),
        days.get(d).map((p) => { const box = h('div', { class: 'share-plan' }, h('div', { class: 'share-class' }, colorDot(colorOf(p.block)), (data.classes[p.block] || {}).name || p.name), planParts(p)); return box; }))));
    const list = [...weeks].sort((a, b) => a[0].localeCompare(b[0]));
    const past = list.filter(([w]) => w < thisWeek), coming = list.filter(([w]) => w >= thisWeek);
    return [
      coming.length ? coming.map(([w, ds]) => week(w, ds)) : card(null, h('p', { class: 'muted' }, 'No plans are posted for this week or later yet.')),
      past.length ? h('details', { class: 'card' }, h('summary', null, 'Earlier weeks'), past.reverse().map(([w, ds]) => week(w, ds))) : null
    ];
  }
  // ---- a calendar: what is on, day by day, with the school's days off
  function calendar() {
    const items = data.items.filter((i) => (i.endDate || i.date) >= today);
    const days = byDay(items);
    for (let d = today, n = 0; n < 60; d = addDays(d, 1), n++) { const di = dayInfo(info.calendar, d); if (!di.schoolDay && di.reason !== 'weekend' && !days.has(d)) days.set(d, []); }
    const list = [...days].sort((a, b) => a[0].localeCompare(b[0])).slice(0, 120);
    const KIND = { plan: 'Lesson plan', todo: 'To-do', classwork: 'Classwork', event: 'Event', group: 'Group' };
    return card('Coming up', list.length ? list.map(([d, its]) => h('div', { class: 'share-dayblock' }, dayHead(d),
      its.map((i) => h('div', { class: 'share-item' },
        h('span', { class: 'share-time small' }, i.time ? formatTime(i.time) + (i.endTime && !i.endDate ? ` – ${formatTime(i.endTime)}` : '') : 'All day'),
        h('div', null, h('strong', null, i.title), h('span', { class: 'badge muted' }, KIND[i.kind] || ''),
          i.location ? h('div', { class: 'small muted' }, i.location) : null,
          i.description ? h('div', { class: 'small' }, i.description) : null)))))
      : h('p', { class: 'muted' }, 'Nothing is on the calendar yet.'));
  }
  // ---- a day's bell schedule, with someone's classes in it when given
  function bells(d, classes) {
    const di = dayInfo(info.calendar, d);
    if (!di.schoolDay) return h('p', { class: 'muted' }, dayLine(d));
    const sched = MHSBell.SCHEDULES[di.scheduleType] || MHSBell.SCHEDULES.daily;
    const lunchOf = classes ? MHSBell.lunchFor(classes, di.dayLetter) : null;
    return h('table', { class: 'share-bells' }, h('tbody', null, sched.periods.flatMap((p) => {
      const c = classes ? MHSBell.classFor(classes, di.dayLetter, p) : null;
      const blk = MHSBell.periodBlock(p, di.dayLetter);
      const rows = [h('tr', null, h('th', { scope: 'row' }, `${formatTime(p.start)} – ${formatTime(p.end)}`),
        h('td', null, blk && colorOf(blk) ? colorDot(colorOf(blk)) : null, p.label, c && c.name ? h('strong', null, ` · ${c.name}`) : null, c && c.room ? h('span', { class: 'small muted' }, ` · Room ${c.room}`) : null))];
      if (MHSBell.isLunchPeriod(di.scheduleType, p)) for (const l of (lunchOf ? [lunchOf] : MHSBell.LUNCH_NAMES)) { const t = MHSBell.lunchTimes(di.scheduleType, l); if (t) rows.push(h('tr', { class: 'share-lunch' }, h('th', { scope: 'row' }, `${formatTime(t.start)} – ${formatTime(t.end)}`), h('td', null, `${l} Lunch`))); }
      return rows;
    })));
  }
  const nextSchool = () => (dayInfo(info.calendar, today).schoolDay ? today : MHSCalendar.nextSchoolDay(info.calendar, today) || today);
  function schedule() {
    const d = nextSchool();
    const keys = Object.keys(data.classes);
    return [
      card(d === today ? 'Today' : fmtLongDay(d), h('p', { class: 'small muted' }, dayLine(d)), keys.length ? bells(d, data.classes) : h('p', { class: 'muted' }, 'No classes have been entered yet.')),
      keys.length ? card('Classes', h('ul', { class: 'share-classes' }, keys.map((b) => h('li', null, colorDot(colorOf(b)), h('strong', null, data.classes[b].name),
        h('span', { class: 'small muted' }, ` · ${b === MHSBell.ADVISORY ? 'Advisory' : MHSBell.blockInfo(b).label}${data.classes[b].room ? ` · Room ${data.classes[b].room}` : ''}${data.classes[b].lunch ? ` · ${data.classes[b].lunch} Lunch` : ''}`))))) : null
    ];
  }
  const eventList = (events) => (events.length ? events.map((e) => h('div', { class: 'list-row' }, h('div', null, h('strong', null, e.title), e.group ? h('span', { class: 'badge muted' }, e.group) : null,
    h('div', { class: 'small muted' }, fmtEventWhen(e, today) + (e.location ? ` · ${e.location}` : '')), e.description ? h('div', { class: 'small' }, e.description) : null)))
    : h('p', { class: 'muted' }, 'No public events are coming up.'));
  function group() {
    const g = data.group;
    return [
      card(null, g.description ? h('p', null, g.description) : null,
        h('p', { class: 'small muted' }, [g.kind ? g.kind[0].toUpperCase() + g.kind.slice(1) : '', `${g.memberCount} ${g.memberCount === 1 ? 'member' : 'members'}`].filter(Boolean).join(' · ')),
        g.links.length ? h('div', { class: 'row share-links' }, g.links.map((l) => h('a', { class: 'btn small secondary', href: l.url, target: '_blank', rel: 'noopener noreferrer' }, `${l.title} ↗`))) : null),
      card('Events', eventList(data.events))
    ];
  }
  function schoolCal() {
    const d = nextSchool();
    const rows = [];
    for (let x = today, n = 0; n < 28; x = addDays(x, 1), n++) { const di = dayInfo(info.calendar, x); if (di.reason === 'weekend') continue; rows.push(h('tr', { class: di.schoolDay ? null : 'off' }, h('th', { scope: 'row' }, fmtShortDay(x)), h('td', null, dayLine(x)))); }
    return [card(`${d === today ? 'Today' : fmtLongDay(d)}: bell schedule`, h('p', { class: 'small muted' }, dayLine(d)), bells(d, null)),
      card('The next four weeks', h('table', { class: 'share-bells' }, h('tbody', null, rows)))];
  }
  async function lunch() {
    const d = nextSchool();
    const box = card(`Lunch · ${fmtLongDay(d)}`, h('p', { class: 'muted' }, 'Loading…'));
    api('GET', `/api/lunch?date=${d}`).then((m) => fill(box, h('h2', null, `Lunch · ${fmtLongDay(d)}`), m.available
      ? m.sections.map((s) => h('section', { class: 'menu-section' }, s.title ? h('h3', null, s.title) : null, h('ul', { class: 'menu-items' }, s.items.map((it) => h('li', { class: it.kind === 'note' ? 'note' : null }, it.name)))))
      : h('p', { class: 'muted' }, 'No lunch menu is posted for this day.'))).catch(() => fill(box, h('p', { class: 'muted' }, 'The menu could not be loaded.')));
    return box;
  }
  function links() {
    const host = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
    const one = (title, url, description) => (url ? h('a', { class: 'link-card', href: url, target: '_blank', rel: 'noopener noreferrer' }, h('strong', null, title), h('span', { class: 'small muted' }, description || host(url))) : null);
    const groups = new Map();
    for (const l of data.links) { if (!groups.has(l.category)) groups.set(l.category, []); groups.get(l.category).push(l); }
    return [data.tools.some((t) => t.url) ? card('Tools', h('div', { class: 'link-grid' }, data.tools.map((t) => one(t.name, t.url, t.description)))) : null,
      [...groups].map(([cat, items]) => card(cat, h('div', { class: 'link-grid' }, items.map((l) => one(l.title, l.url, l.description)))))];
  }
  const draw = { plans, calendar, schedule, group, school: schoolCal, events: () => card(null, eventList(data.events)), lunch, links };
  fill(body, await draw[data.kind]());
})();
