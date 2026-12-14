// Shared helpers for every page (plain script: these functions are globals).
// Pages build their DOM with h() and never put untrusted text through innerHTML.

// ---- talking to the server ----------------------------------------------------
async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { 'X-Requested-With': 'mhs', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'same-origin'
    });
  } catch (e) {
    const err = new Error("Can't reach the server. Check your connection and try again.");
    err.network = true;
    throw err;
  }
  let data = null;
  try { data = await res.json(); } catch (e) { /* empty or non-JSON body */ }
  if (!res.ok) {
    const err = new Error((data && data.error) || `Something went wrong (${res.status})`);
    err.status = res.status;
    if (res.status === 401) goToLogin(); // session ended: sign in again and come back here
    if (data && data.mustAgree) goToTerms(); // the Privacy & Terms changed: read and agree first
    throw err;
  }
  return data;
}

// This page (and its query), to come back to after signing in or agreeing to the terms.
function hereForNext() {
  const page = location.pathname.split('/').pop() || 'index.html';
  return /^[a-z]+\.html$/.test(page) ? page + (/^\?[A-Za-z0-9_=&.-]{0,100}$/.test(location.search) ? location.search : '') + (/^#[a-z-]{1,20}$/.test(location.hash) ? location.hash : '') : 'index.html';
}
function goToLogin() { location.href = 'login.html?next=' + encodeURIComponent(hereForNext()); }
function goToTerms() {
  if (/terms\.html$/.test(location.pathname)) return;
  location.href = 'terms.html?agree=1&next=' + encodeURIComponent(hereForNext());
}

// ---- building DOM safely -------------------------------------------------------
// h('a', { href: '/x', class: 'btn', onclick: fn, dataset: { id: 1 } }, 'text', childNode, [more])
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'style') Object.assign(el.style, v); // via the CSS object model, which the CSP allows
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  return add(el, children);
}
// Appends strings (as text, never markup), nodes, and nested arrays of them; skips null/false.
// Use this instead of el.append(), which would turn null and arrays into the text "null" / "[object ...]".
function add(el, ...children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}
function clear(el) { el.replaceChildren(); return el; }
function fill(el, ...children) { return add(clear(el), children); }
function $(id) { return document.getElementById(id); }

function toast(message, kind) {
  let box = $('toasts');
  if (!box) {
    box = h('div', { id: 'toasts', role: 'status', 'aria-live': 'polite' });
    add(document.body, box);
  }
  // an open pop-up sits above the whole page (and dims it): the messages go in the browser's top layer
  // too, re-shown so they are above a pop-up opened since (browsers without popover keep the old place)
  if (box.showPopover) {
    try { box.popover = 'manual'; if (box.matches(':popover-open')) box.hidePopover(); box.showPopover(); } catch { /* stays in the page */ }
  }
  // the same message twice in a row is shown once
  if ([...box.children].some((x) => x.textContent === message)) return;
  const t = h('div', { class: 'toast' + (kind === 'error' ? ' error' : '') }, message);
  add(box, t);
  setTimeout(() => t.remove(), kind === 'error' ? 6000 : 2800);
}
// A lesson plan's parts as page content (Today, the plans preview, print): a Quiz/Test tag, the goal,
// what the class is doing, homework, and links (https only; anything else is not shown as a link).
function planParts(plan, plain) {
  const links = (plan.links || []).filter((l) => /^https:\/\//.test(l.url || ''));
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
  return [
    plan.assess ? h('span', { class: 'badge plan-assess' }, plan.assess === 'test' ? 'Test today' : 'Quiz today') : null,
    plan.assess ? ' ' : null,
    plan.title ? h('strong', { class: 'plan-title' }, plan.title, plan.text || plan.objective || plan.homework || (plan.agenda || []).length ? ': ' : '') : null,
    plan.objective ? h('div', { class: 'plan-goal' }, h('em', null, 'Goal: '), plan.objective) : null,
    plan.text ? h('span', null, plan.text) : null,
    (plan.agenda || []).length ? h('ol', { class: 'plan-agenda-list' }, plan.agenda.map((x) => h('li', null, x))) : null,
    plan.homework ? h('div', { class: 'plan-hw' }, h('em', null, 'Homework: '), plan.homework) : null,
    links.length ? h('div', { class: 'plan-link-list small' }, links.map((l) => (plain
      ? h('div', null, `${l.label || host(l.url)}: ${l.url}`)
      : h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer' }, `${l.label || host(l.url)} ↗`)))) : null
  ];
}
const showError = (e) => toast(e && e.message ? e.message : 'Something went wrong', 'error');

// Runs an async click/submit handler with the button disabled, reporting any error as a toast.
// A disabled button loses keyboard focus to the page, so a keyboard user would start over at the top
// after every save. When the button had focus, it gets it back afterwards (unless something else took
// it, like a dialog); a dialog it opened gives focus back to it when it closes.
let busyButton = null;
async function busy(button, fn) {
  const hadFocus = !!button && document.activeElement === button;
  if (hadFocus) busyButton = button;
  if (button) button.disabled = true;
  try { return await fn(); } catch (e) { showError(e); } finally {
    if (button) button.disabled = false;
    if (hadFocus && button.isConnected && lostFocus()) button.focus();
  }
}
const lostFocus = () => !document.activeElement || document.activeElement === document.body;
document.addEventListener('close', (e) => {
  if (e.target.tagName !== 'DIALOG') return;
  setTimeout(() => { if (busyButton && busyButton.isConnected && !busyButton.disabled && lostFocus()) busyButton.focus(); }, 0);
}, true);

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    const box = h('input', { value: text, readonly: true, class: 'sr-only', 'aria-hidden': 'true' });
    add(document.body, box);
    box.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e2) { /* fall through */ }
    box.remove();
    if (!ok) { toast("Couldn't copy automatically. Select it and press Ctrl+C.", 'error'); return false; }
  }
  toast('Copied');
  return true;
}

// ---- who is signed in ----------------------------------------------------------
let mePromise = null;
function getMe() { // { user | null, config }
  if (!mePromise) mePromise = api('GET', '/api/me').catch((e) => { mePromise = null; throw e; }); // don't cache a failure
  return mePromise;
}
// Teachers use Today (their own classes), the groups they advise, and their profile.
const isTeacher = (user) => !!user && user.role === 'teacher';
const TEACHER_PAGES = ['index', 'plans', 'teacher', 'calendar', 'groups', 'group', 'account', 'schedule', 'feedback', 'terms', 'about', 'admin', 'login'];
const pageName = () => (location.pathname.split('/').pop() || 'index.html').replace(/\.html$/, '') || 'index';
async function requireLogin() {
  const me = await getMe();
  if (!me.user) { goToLogin(); await new Promise(() => {}); }
  if (me.user.mustAgree && !/terms\.html$/.test(location.pathname)) { goToTerms(); await new Promise(() => {}); }
  if (isTeacher(me.user) && !TEACHER_PAGES.includes(pageName())) { location.replace('index.html'); await new Promise(() => {}); }
  document.body.classList.toggle('no-share', !me.user.canShare); // hides the Share buttons (see style.css)
  return me.user;
}

// Line icons for the phone tab bar (24x24, drawn with the text color).
const ICONS = {
  dashboard: 'M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
  events: 'M4 5h16v15H4z M4 10h16 M8 3v4 M16 3v4',
  calendar: 'M4 5h16v15H4z M4 10h16 M8 3v4 M16 3v4 M8 14h2 M14 14h2 M8 17h2',
  classwork: 'M9 11l3 3 8-8 M20 12v7a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h11',
  friends: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M2 21v-1a6 6 0 0 1 12 0v1 M16 3.5a4 4 0 0 1 0 7 M22 21v-1a6 6 0 0 0-4-5.6',
  groups: 'M5 21V4 M5 4h12l-2 4 2 4H5',
  plans: 'M6 3h11a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6z M9 8h6 M9 12h6 M9 16h4',
  more: 'M4 6h16 M4 12h16 M4 18h16',
  login: 'M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4 M10 17l5-5-5-5 M15 12H3'
};
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('class', 'icon');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}
async function signOut() {
  await forgetThisDevice(); // before signing out: removing the subscription needs the session
  try { await api('POST', '/api/logout', {}); } finally {
    await clearOfflineCopy();
    location.href = 'index.html';
  }
}

// The site header. Wide screens: every page in one bar. Phones: a slim top bar (logo + you) and
// a tab bar at the bottom with the four main pages and "More" for the rest. Signed out, there is
// only Today (every other page asks you to sign in).
function renderNav(active) {
  const nav = $('site-nav');
  if (!nav) return;
  // (your classes are part of your profile: the avatar link, then "My classes")
  const ALL = [
    ['index.html', 'Today', 'dashboard'], ['classwork.html', 'Assignments', 'classwork'],
    ['events.html', 'Events', 'events'], ['calendar.html', 'Calendar', 'calendar'], ['groups.html', 'Groups', 'groups'], ['lunch.html', 'Lunch', 'lunch'],
    ['friends.html', 'Friends', 'friends'], ['links.html', 'Links', 'links']
  ];
  let TABS = ['dashboard', 'classwork', 'events', 'friends'];
  const current = (key) => ({ class: key === active ? 'active' : null, 'aria-current': key === active ? 'page' : null });
  const wide = h('nav', { 'aria-label': 'Main', class: 'nav-wide' });
  const auth = h('span', { class: 'nav-auth' });
  fill(nav, h('a', { href: 'index.html', class: 'brand' }, h('img', { src: 'icon-167.png', alt: '', width: '28', height: '28' }), 'MHS Today'), wide, auth);
  // the page may draw the nav again (after a rename): replace the old bar and its listeners
  for (const el of document.querySelectorAll('body > .tabbar, body > .more-sheet')) el.remove();
  if (renderNav.off) renderNav.off.abort();
  renderNav.off = new AbortController();
  const { signal } = renderNav.off;

  getMe().catch(() => ({ user: null })).then((me) => {
    const user = me.user;
    if (user && user.mustAgree) goToTerms(); // signed in but hasn't agreed to the (latest) Privacy & Terms
    document.body.classList.toggle('teacher', isTeacher(user)); // pages hide .student-only parts
    renderFooter(user);
    // teachers: Today, Lesson plans, Calendar (their plans, groups and days off) and Groups (the ones they advise); signed out: Today
    const TEACHER_LINKS = [ALL[0], ['plans.html', 'Lesson plans', 'plans'], ...ALL.filter(([, , key]) => key === 'calendar' || key === 'groups')];
    const links = isTeacher(user) ? TEACHER_LINKS : user ? ALL : ALL.filter(([, , key]) => key === 'dashboard');
    if (isTeacher(user)) TABS = ['dashboard', 'plans', 'calendar', 'groups'];
    add(wide, links.map(([href, label, key]) => h('a', { href, ...current(key) }, label)));
    if (user) {
      add(auth,
        user.admin ? h('a', { href: 'admin.html', class: 'nav-admin' + (active === 'admin' ? ' active' : '') }, 'Admin') : null,
        h('a', { href: 'account.html', class: 'nav-me' + (active === 'account' ? ' active' : ''), 'aria-label': `${user.name}, your profile` }, avatarEl(user, 22), h('span', { class: 'nav-name' }, user.name)),
        h('button', { class: 'linklike nav-signout', type: 'button', onclick: signOut }, 'Sign out'));
    } else {
      add(auth, h('a', { href: 'login.html', class: 'nav-signin' + (active === 'login' ? ' active' : '') }, 'Sign in'));
    }

    // phone tab bar (+ the "More" sheet when signed in)
    const tabLink = ([href, label, key]) => h('a', { href, class: 'tab' + (key === active ? ' active' : ''), 'aria-current': key === active ? 'page' : null }, icon(key), h('span', null, label));
    let tabs;
    if (user) {
      const sheet = h('div', { class: 'more-sheet', id: 'more-sheet', hidden: true }, h('div', { class: 'sheet-links' },
        links.filter(([, , key]) => !TABS.includes(key)).map(([href, label, key]) => h('a', { href, ...current(key) }, label)),
        h('a', { href: 'account.html', ...current('account') }, 'Profile & my classes'),
        h('a', { href: 'feedback.html', ...current('feedback') }, 'Feedback', user.unreadFeedback ? h('span', { class: 'dot', 'aria-label': ' (new reply)' }) : null),
        user.admin ? h('a', { href: 'admin.html', ...current('admin') }, 'Admin') : null,
        h('button', { class: 'linklike', type: 'button', onclick: signOut }, 'Sign out')));
      const moreBtn = h('button', {
        type: 'button', class: 'tab' + (TABS.includes(active) ? '' : ' active'), 'aria-expanded': 'false', 'aria-controls': 'more-sheet',
        onclick: () => setSheet(sheet.hidden)
      }, icon('more'), h('span', null, 'More'));
      const setSheet = (open) => {
        sheet.hidden = !open;
        moreBtn.setAttribute('aria-expanded', String(open));
        if (open) sheet.querySelector('a, button').focus();
      };
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) { setSheet(false); moreBtn.focus(); } }, { signal });
      document.addEventListener('click', (e) => { if (!sheet.hidden && !sheet.contains(e.target) && !moreBtn.contains(e.target)) setSheet(false); }, { signal });
      document.body.append(sheet);
      tabs = [links.filter(([, , key]) => TABS.includes(key)).map(tabLink), moreBtn];
    } else {
      tabs = [tabLink(ALL[0]), tabLink(['login.html', 'Sign in', 'login'])];
    }
    document.body.append(h('nav', { class: 'tabbar', 'aria-label': 'Main' }, tabs));
    document.body.classList.add('has-tabbar');
  });
  renderBanner(nav);
}

// The top of your profile pages: who you are, and its sections (My classes is its own page).
const PROFILE_TABS = [['profile', 'Profile', 'account.html#profile'], ['classes', 'My classes', 'schedule.html'], ['privacy', 'Privacy', 'account.html#privacy'],
  ['alerts', 'Notifications & calendar', 'account.html#alerts'], ['account', 'Account', 'account.html#account']];
function renderProfileHeader(user, active) {
  fill($('hero'), avatarEl(user, 64), h('div', null, h('h1', null, user.name),
    h('div', { class: 'muted small' }, [user.pronouns, gradeText(user.grade)].filter(Boolean).join(' · ') || 'Your profile')));
  fill($('profile-tabs'), PROFILE_TABS.filter(([key]) => !(isTeacher(user) && key === 'privacy')).map(([key, label, href]) => h('a', { href, class: key === active ? 'active' : null, 'aria-current': key === active ? 'page' : null }, label)));
}

// ---- theme: follow the device (the default), or always light / always dark on this device --------
// js/theme.js applies the saved choice before the page paints; this changes it.
const THEMES = { auto: 'Match my device', light: 'Light', dark: 'Dark' };
function getTheme() {
  try { const t = localStorage.getItem('mhs-theme'); return t === 'light' || t === 'dark' ? t : 'auto'; } catch { return 'auto'; }
}
function setTheme(t) {
  const theme = hasTheme(t) ? t : 'auto';
  try { if (theme === 'auto') localStorage.removeItem('mhs-theme'); else localStorage.setItem('mhs-theme', theme); } catch { /* storage blocked: just this page */ }
  if (theme === 'auto') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', theme);
  for (const el of document.querySelectorAll('.theme-btn')) el.textContent = `Theme: ${THEMES[theme]}`;
  for (const el of document.querySelectorAll('select.theme-select')) el.value = theme;
}
const hasTheme = (t) => Object.prototype.hasOwnProperty.call(THEMES, t);

// The footer on every page: About, Privacy & Terms, Feedback, and the theme.
function renderFooter(user) {
  for (const old of document.querySelectorAll('body > .site-footer')) old.remove();
  const main = document.querySelector('main');
  if (!main) return;
  main.after(h('footer', { class: 'site-footer' },
    h('a', { href: 'about.html' }, 'About'), h('a', { href: 'terms.html' }, 'Privacy & Terms'),
    user ? h('a', { href: 'feedback.html' }, 'Feedback', user.unreadFeedback ? ' (new reply)' : '') : null,
    h('button', {
      class: 'linklike theme-btn', type: 'button', title: 'Switch between your device\'s setting, light and dark',
      onclick: () => { const order = Object.keys(THEMES); setTheme(order[(order.indexOf(getTheme()) + 1) % order.length]); }
    }, `Theme: ${THEMES[getTheme()]}`),
    h('span', { class: 'muted' }, 'An independent student project · not endorsed by MHS')));
}

// Admins' announcements, under the nav on every page. A closed one stays closed on this device.
function renderBanner(nav) {
  let closed = [];
  try { closed = JSON.parse(localStorage.getItem('mhs-closed-notices') || '[]'); } catch { /* storage blocked */ }
  api('GET', '/api/notices').then(({ announcements }) => {
    for (const old of document.querySelectorAll('.banners')) old.remove(); // the nav was drawn again
    const show = announcements.filter((a) => !closed.includes(a.id));
    if (!show.length) return;
    const box = h('div', { class: 'banners', role: 'region', 'aria-label': 'Announcements' }, show.map((a) => {
      const el = h('div', { class: 'banner' + (a.urgent ? ' urgent' : '') }, h('span', null, a.text),
        h('button', {
          class: 'linklike', type: 'button', 'aria-label': 'Hide this announcement',
          onclick: () => {
            el.remove();
            try { localStorage.setItem('mhs-closed-notices', JSON.stringify([...closed, a.id].slice(-50))); } catch { /* storage blocked */ }
          }
        }, '×'));
      return el;
    }));
    nav.after(box);
  }).catch(() => {});
}

// ---- installable app ----------------------------------------------------------------
// The service worker keeps an offline copy of the pages (and your schedule) and shows push notifications.
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });
}
// Stops this device's push notifications for the signed-in person (so a shared phone doesn't keep
// getting someone else's reminders after they sign out).
async function forgetThisDevice() {
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
    const sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
    if (!sub) return;
    await api('DELETE', '/api/push/subscribe?endpoint=' + encodeURIComponent(sub.endpoint)).catch(() => {});
    await sub.unsubscribe();
  } catch { /* push isn't available here */ }
}
async function clearOfflineCopy() {
  try { if ('caches' in window) for (const k of await caches.keys()) await caches.delete(k); } catch { /* nothing cached */ }
}
const isInstalled = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

// ---- calendar and time ---------------------------------------------------------
let calendarPromise = null;
// { tz, calendar, offset } - `offset` corrects for a wrong clock on the student's device.
function loadCalendar(force) {
  if (!calendarPromise || force) {
    calendarPromise = api('GET', '/api/calendar')
      .then((d) => { MHSBell.useCustom(d.calendar.customTypes); return { tz: d.tz, calendar: d.calendar, semesters: d.semesters || {}, offset: d.serverTime - Date.now() }; })
      .catch((e) => { calendarPromise = null; throw e; });
  }
  return calendarPromise;
}
function schoolClock(info) { return MHSCalendar.schoolNow(info.tz, new Date(Date.now() + info.offset)); } // { date, minutes }

const utcDate = (dateStr) => new Date(MHSCalendar.parseDate(dateStr));
const fmtLongDay = (d) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(utcDate(d));
const fmtShortDay = (d) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(utcDate(d));
function fmtRelativeDay(d, today) {
  if (d === today) return 'Today';
  if (d === MHSCalendar.addDays(today, 1)) return 'Tomorrow';
  if (d === MHSCalendar.addDays(today, -1)) return 'Yesterday';
  return fmtShortDay(d);
}
// "Due tomorrow", "Due Mon, Oct 5"
const fmtDue = (d, today) => `Due ${fmtRelativeDay(d, today).replace(/^(Today|Tomorrow)$/, (w) => w.toLowerCase())}`;
function fmtMinutes(mins) {
  const n = Math.max(1, Math.ceil(mins));
  const hrs = Math.floor(n / 60);
  return hrs ? `${hrs} h ${n % 60} min` : `${n} min`;
}
const SCHEDULE_NAMES = { daily: 'Daily schedule', advisory: 'Advisory day', early_release: 'Early release' };
// 'Advisory day', or a custom schedule's name ('MukReady')
const scheduleTitle = (key) => SCHEDULE_NAMES[key] || MHSBell.scheduleName(key);
const GROUP_KINDS = { club: 'Club', sport: 'Sport', group: 'Student group' };

// ---- classes and friends -------------------------------------------------------
// Same class = same name, and the same teacher (by last name) when both have one. Shared with the server.
const sameClass = (a, b) => MHSBell.sameClass(a, b);
// Classes are saved per color block; the day letter picks the block for each hour.
// Advisory (hour 'advisory') is saved as classes.advisory.
const classAt = (classes, letter, hour) => MHSBell.classAt(classes, letter, hour);
// What is a friend doing in `hour` on day `letter`? -> { text, muted }. `hour` can be the period
// itself (a custom day's period can be for a color, whatever the day letter).
function friendClassText(friend, letter, hour) {
  if (!friend.classes) return { text: 'Schedule hidden', muted: true };
  const c = hour && typeof hour === 'object' ? MHSBell.classFor(friend.classes, letter, hour) : classAt(friend.classes, letter, hour);
  if (hour && typeof hour === 'object') hour = hour.hour;
  if (MHSBell.outOfSchool(c)) return { text: 'Out of school', muted: true };
  if (!c && hour === 'advisory') return { text: 'Advisory', muted: false };
  if (!c) return { text: 'No class set', muted: true };
  return { text: c.name + (c.room ? ` · Rm ${c.room}` : ''), muted: false };
}
// A friend's lunch ('A' | 'B' | 'C' | null) on a day letter. Friends who share only their lunch
// send `lunches` ({ A: 'B', ... }) instead of their classes.
function friendLunch(friend, letter) {
  if (friend.lunches) return Object.prototype.hasOwnProperty.call(friend.lunches, letter) ? friend.lunches[letter] : null;
  return MHSBell.lunchFor(friend.classes, letter);
}
// "Same lunch as you (B)" etc. for a day letter, or null when either lunch is unknown.
function sharedLunchText(myClasses, friend, letter) {
  if (!letter) return null;
  const mine = MHSBell.lunchFor(myClasses, letter);
  const theirs = friendLunch(friend, letter);
  if (!theirs) return null;
  if (!mine) return { text: `${theirs} Lunch`, same: false };
  return { text: mine === theirs ? `Same lunch as you (${theirs})` : `${theirs} Lunch`, same: mine === theirs };
}
// What is happening at school right now? -> { now, day, status, cur? }
// status: 'no-school' | 'before-school' | 'in-class' | 'passing' | 'after-school'
function liveState(info) {
  const now = schoolClock(info);
  const day = MHSCalendar.dayInfo(info.calendar, now.date);
  if (!day.schoolDay) return { now, day, status: 'no-school' };
  const cur = MHSBell.getCurrentPeriod(day.scheduleType, now.minutes);
  return { now, day, cur, status: cur.status };
}
function friendNowText(friend, live) {
  if (!friend.classes && !friend.lunches) return { text: 'Schedule hidden', muted: true };
  if (live.status === 'no-school') return { text: 'No school today', muted: true };
  if (live.status === 'before-school') return { text: "School hasn't started", muted: true };
  if (live.status === 'after-school') return { text: "School's out", muted: true };
  if (live.status === 'passing') return { text: 'Passing period', muted: true };
  if (!MHSBell.isClassPeriod(live.cur.period)) return { text: live.cur.period.label, muted: false }; // not a class (a custom day's assembly…)
  if (MHSBell.isLunchPeriod(live.day.scheduleType, live.cur.period)) {
    const lunch = friendLunch(friend, live.day.dayLetter);
    if (MHSBell.atLunch(live.day.scheduleType, lunch, live.now.minutes)) return { text: `At ${lunch} Lunch`, muted: false };
  }
  if (!friend.classes) return { text: 'Shares lunch only', muted: true };
  return friendClassText(friend, live.day.dayLetter, live.cur.period);
}
// One event in a list: when, who can see it, its group, the sign-up list, and delete for organizers.
// `reload` runs after a change.
// ---- calendar links: everything in one, OR school days / classes / events as separate calendars ----
// Calendar apps never merge two calendars, so adding the all-in-one and the parts shows everything
// twice: the links are offered as two options. What each holds comes from the server (it differs
// for teachers); the texts here are only a fallback.
const CAL_PARTS = [['', 'Everything in one calendar', 'School days, classes and assignments, events and clubs together.'],
  ['school', 'School days', 'Each day\'s letter and hours, and days off.'],
  ['classes', 'Classes & assignments', 'Tests, assignments, lesson plans, to-dos and study sessions.'],
  ['events', 'Events & clubs', 'Your events and your groups\' events.']];
// Google gets the https link: given webcal:// it fetches over plain http, sending the private link unencrypted.
const googleCalUrl = (url) => `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(url)}`;
// "Updated 3 hours ago" for a link a calendar app fetched lately (the server only reports recent fetches)
function fetchedText(t) {
  if (!t) return '';
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 60 ? 'in use: fetched just now' : `in use: fetched ${Math.round(m / 60)} ${m < 90 ? 'hour' : 'hours'} ago`;
}
function calendarLinksEl(feeds) {
  const row = ([key, label, fallback]) => {
    const f = key ? feeds.parts[key] : feeds;
    const name = key && f.name ? f.name.replace(/^MHS Today · /, '') : label; // a teacher's is "Lesson plans"
    return h('div', { class: 'cal-link-row' + (key ? '' : ' all'), 'data-part': key || 'all' },
      h('div', null, h('strong', null, name), h('div', { class: 'small muted' }, f.contains || fallback),
        f.lastFetched ? h('div', { class: 'small cal-fetched' }, fetchedText(f.lastFetched)) : null),
      h('div', { class: 'row nowrap' },
        h('a', { class: 'btn small', href: googleCalUrl(f.url), target: '_blank', rel: 'noopener noreferrer', 'aria-label': `Google: add ${name}` }, 'Google'),
        h('a', { class: 'btn small secondary', href: f.url.replace(/^https?:/, 'webcal:'), 'aria-label': `iPhone / Mac: add ${name}` }, 'iPhone / Mac'),
        h('button', { class: 'btn small secondary', type: 'button', 'aria-label': `Copy the ${name} link`, onclick: () => copyText(f.url) }, 'Copy')));
  };
  return h('div', { class: 'cal-links' },
    feeds.bothInUse ? h('p', { class: 'small cal-warn', role: 'status' }, h('strong', null, 'Your calendar app is fetching both option 1 and option 2, so things show up twice. '),
      'Remove one of them in your calendar app.') : null,
    h('p', { class: 'small' }, h('strong', null, 'Option 1: '), 'one calendar with everything (simplest).'),
    row(CAL_PARTS[0]),
    h('p', { class: 'small' }, h('strong', null, 'Option 2: '), 'separate calendars instead, each with its own color and on/off switch. Add the ones you want, ',
      h('strong', null, 'but not together with option 1'), ', or everything shows up twice.'),
    CAL_PARTS.slice(1).map(row),
    h('p', { class: 'small muted' }, 'These calendars show only what you can see in MHS Today. Your calendar app (Google, Apple…) downloads them and keeps a copy in your account there, so whoever you share that calendar with sees it too. Keep the links private: anyone who has one can see what\'s in it. Calendar apps check for changes every few hours, and edits or deletions here show up there after that; turning a link off stops the updates but doesn\'t delete the copy, so also remove the calendar in the app.'));
}

// ---- reporting something someone else posted ----
const REPORT_REASONS = [['mean', 'Mean or bullying'], ['inappropriate', 'Inappropriate'], ['spam', 'Spam or nonsense'], ['private', "Shares someone's private info"], ['other', 'Something else']];
// A small "Report" button; `what` names it for screen readers ("Pep rally", "Sam's post").
function reportButton(kind, ref, what) {
  return h('button', { class: 'linklike report-btn', type: 'button', 'aria-label': `Report ${what}`, onclick: () => openReport(kind, ref, what) }, 'Report');
}
function openReport(kind, ref, what) {
  const note = h('input', { type: 'text', maxlength: '300', placeholder: 'What happened? (optional)' });
  const dlg = h('dialog', { class: 'dialog', 'aria-labelledby': 'report-title' });
  const form = h('form', { class: 'stack' },
    h('div', { class: 'dialog-head' }, h('h2', { id: 'report-title' }, 'Report this?'),
      h('button', { class: 'linklike', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, '×')),
    h('p', { class: 'small muted' }, `Admins will look at ${what}. They won't tell anyone who reported it.`),
    h('fieldset', { class: 'stack plain' }, h('legend', { class: 'field-label' }, "What's wrong?"),
      REPORT_REASONS.map(([v, label], i) => h('label', { class: 'check' }, h('input', { type: 'radio', name: 'reason', value: v, checked: i === 0 }), h('span', null, label)))),
    h('label', null, h('span', null, 'Anything else'), note),
    h('div', { class: 'row' }, h('button', { class: 'btn danger', type: 'submit' }, 'Report'), h('button', { class: 'btn secondary', type: 'button', onclick: () => dlg.close() }, 'Cancel')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(e.submitter, async () => {
      const r = await api('POST', '/api/reports', { kind, ref, reason: form.querySelector('input[name=reason]:checked').value, note: note.value });
      dlg.close();
      toast(r.already ? 'You already reported this. Admins will take a look.' : 'Thanks for telling us. Admins will take a look.');
    });
  });
  add(dlg, form);
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}
const hiddenBadge = (x) => (x.hidden ? h('span', { class: 'badge urgent', title: 'Hidden because people reported it; an admin will check it' }, 'Hidden (reported)') : null);

// ---- events ----
const EVENT_CATEGORIES = { school: 'School', sports: 'Sports', clubs: 'Clubs', community: 'Community', holidays: 'Holidays' };
const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// multi-day events end on endDate; repeating ones on their last week
const eventEnd = (e) => (e.repeat ? e.repeat.until : e.endDate || e.date);
// "Today · 3:00 – 5:00 PM", "Fri, Oct 23 – Sun, Oct 25", "Fri, Oct 23, 7:00 PM – Sat, Oct 24, 1:00 AM",
// "Every Tue & Thu · 3:00 – 4:30 PM · next Thu, Oct 22"
function fmtEventWhen(e, today) {
  const t = (x) => MHSBell.formatTime(x);
  const day = (d) => fmtRelativeDay(d, today);
  if (e.repeat) {
    const days = e.repeat.days.map((d) => WEEKDAY_SHORT[d]);
    const list = days.length > 1 ? `${days.slice(0, -1).join(', ')} & ${days[days.length - 1]}` : days[0];
    return `Every ${list}${e.time ? ` · ${t(e.time)}${e.endTime ? ` – ${t(e.endTime)}` : ''}` : ''}${e.next ? ` · next ${day(e.next).replace(/^(Today|Tomorrow)$/, (w) => w.toLowerCase())}` : ' · no more meetings'}`;
  }
  if (!e.endDate) return day(e.date) + (e.time ? ` · ${t(e.time)}${e.endTime ? ` – ${t(e.endTime)}` : ''}` : '');
  if (!e.time) return `${day(e.date)} – ${day(e.endDate)}`;
  return `${day(e.date)}, ${t(e.time)} – ${day(e.endDate)}${e.endTime ? `, ${t(e.endTime)}` : ''}`;
}
// "Repeats every week" for the event forms: the weekdays, until when, and whether to skip days off.
// `dateInput` is the form's start date (its weekday is ticked when repeating is turned on).
function repeatPicker(dateInput) {
  const on = h('input', { type: 'checkbox' });
  const dayBoxes = [1, 2, 3, 4, 5, 6, 0].map((d) => h('input', { type: 'checkbox', value: String(d), 'aria-label': `Repeat on ${WEEKDAY_SHORT[d]}` }));
  const until = h('input', { type: 'date', 'aria-label': 'Repeat until' });
  const skip = h('input', { type: 'checkbox', checked: true });
  const box = h('div', { class: 'repeat-box', hidden: true },
    h('div', { class: 'day-checks' }, dayBoxes.map((b, i) => h('label', { class: 'day-check' }, b, h('span', null, WEEKDAY_SHORT[[1, 2, 3, 4, 5, 6, 0][i]])))),
    h('label', null, h('span', null, 'Until'), until),
    h('label', { class: 'check' }, skip, h('span', null, 'Skip days with no school')));
  on.addEventListener('change', () => {
    box.hidden = !on.checked;
    if (on.checked && dateInput.value && !dayBoxes.some((b) => b.checked)) {
      const wd = utcDate(dateInput.value).getUTCDay();
      dayBoxes.find((b) => b.value === String(wd)).checked = true;
    }
    if (on.checked && dateInput.value && !until.value) until.value = MHSCalendar.addDays(dateInput.value, 56); // about two months
  });
  return {
    el: h('div', { class: 'wide repeat' }, h('label', { class: 'check' }, on, h('span', null, 'Repeats every week (meetings, practices)')), box),
    value: () => (on.checked ? { days: dayBoxes.filter((b) => b.checked).map((b) => Number(b.value)), until: until.value, skipNoSchool: skip.checked } : null),
    reset() { on.checked = false; box.hidden = true; for (const b of dayBoxes) b.checked = false; until.value = ''; skip.checked = true; }
  };
}

// A small form in a dialog, filled with `values`; `save(values)` runs on Save (an error keeps it open).
// fields: [{ key, label, type: 'text' | 'date' | 'time' | 'number' | 'textarea' | 'select', options: [[value, label]], attrs, wide }]
function editDialog(title, fields, values, save) {
  const dlg = h('dialog', { class: 'dialog', 'aria-labelledby': 'edit-title' });
  const inputs = {};
  const form = h('form', { class: 'form-grid' },
    fields.map((f) => {
      const el = f.type === 'textarea' ? h('textarea', { rows: '3', ...f.attrs })
        : f.type === 'select' ? h('select', f.attrs, f.options.map(([v, label]) => h('option', { value: v }, label)))
          : h('input', { type: f.type || 'text', ...f.attrs });
      el.value = values[f.key] == null ? '' : String(values[f.key]);
      inputs[f.key] = el;
      return h('label', { class: f.wide ? 'wide' : null }, h('span', null, f.label), el);
    }),
    h('div', { class: 'wide row' }, h('button', { class: 'btn', type: 'submit' }, 'Save changes'), h('button', { class: 'btn secondary', type: 'button', onclick: () => dlg.close() }, 'Cancel')));
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    busy(ev.submitter, async () => {
      await save(Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value])));
      dlg.close();
    });
  });
  add(dlg, h('div', { class: 'dialog-head' }, h('h2', { id: 'edit-title' }, title),
    h('button', { class: 'linklike', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, '×')), form);
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  const first = form.querySelector('input, textarea, select');
  if (first) first.focus();
}

// Change an event: when, where, what, and its sign-up limit (who can see it stays the same).
function editEvent(e, reload) {
  const fields = [
    { key: 'title', label: 'Title', attrs: { maxlength: '120', required: true }, wide: true },
    { key: 'date', label: e.repeat ? 'First day' : 'Date', type: 'date', attrs: { required: true } },
    { key: 'time', label: 'Starts (optional)', type: 'time' },
    e.repeat ? { key: 'until', label: 'Repeats until', type: 'date', attrs: { required: true } } : { key: 'endDate', label: 'Ends on (optional, for several days)', type: 'date' },
    { key: 'endTime', label: 'Ends (optional)', type: 'time' },
    { key: 'location', label: 'Where (optional)', attrs: { maxlength: '120' }, wide: true },
    { key: 'category', label: 'Kind', type: 'select', options: Object.entries(EVENT_CATEGORIES) },
    e.signup ? { key: 'limit', label: 'Sign-up limit (empty = no limit)', type: 'number', attrs: { min: '1', max: '500' } } : null,
    { key: 'description', label: 'Details (optional)', type: 'textarea', attrs: { maxlength: '500' }, wide: true }
  ].filter(Boolean);
  editDialog(`Edit "${e.title}"`, fields, { ...e, until: e.repeat && e.repeat.until, limit: e.signup && e.signup.limit ? e.signup.limit : '' }, async (v) => {
    await api('PUT', `/api/events/${e.id}`, {
      title: v.title, date: v.date, time: v.time, endTime: v.endTime, location: v.location, category: v.category, description: v.description,
      endDate: e.repeat ? null : v.endDate || null,
      repeat: e.repeat ? { ...e.repeat, until: v.until } : null,
      ...(e.signup ? { signup: { limit: v.limit ? Number(v.limit) : 0 } } : {})
    });
    toast('Event updated');
    await reload();
  });
}

function eventRow(e, today, reload) {
  const VIS = { group: 'Group members', private: 'Private' };
  const s = e.signup;
  const signupLine = s ? h('div', { class: 'signup-line small' },
    h('span', { class: 'muted' }, s.limit ? `${s.count} of ${s.limit} signed up` : `${s.count} signed up`),
    e.by === undefined ? h('a', { href: 'login.html?next=events.html' }, 'Sign in to sign up') : h('button', {
      class: 'btn small' + (s.me ? ' secondary' : ''), type: 'button', disabled: !s.me && s.limit > 0 && s.count >= s.limit,
      onclick: (ev) => busy(ev.currentTarget, async () => {
        await api('POST', `/api/events/${e.id}/signup`, { on: !s.me });
        toast(s.me ? 'Taken off the list' : "You're signed up");
        await reload();
      })
    }, s.me ? 'Cancel my spot' : s.limit > 0 && s.count >= s.limit ? 'Full' : 'Sign up'),
    s.people && s.people.length ? h('span', { class: 'muted' }, `· ${s.people.map((p) => p.name).join(', ')}`) : null) : null;
  return h('div', { class: 'list-row' },
    h('div', null,
      h('strong', null, e.title),
      EVENT_CATEGORIES[e.category] ? [' ', h('span', { class: `badge cat cat-${e.category}` }, EVENT_CATEGORIES[e.category])] : null,
      e.hidden ? [' ', hiddenBadge(e)] : null,
      VIS[e.visibility] ? [' ', h('span', { class: 'badge vis' }, VIS[e.visibility])] : null,
      h('div', { class: 'small muted' },
        fmtEventWhen(e, today),
        e.location ? [' · ', h('span', { class: 'where' }, e.location)] : null,
        e.group ? [' · ', h('a', { href: `group.html?id=${encodeURIComponent(e.group.id)}` }, e.group.name)] : null,
        e.by ? ` · added by ${e.by}` : ''),
      e.description ? h('div', { class: 'small' }, e.description) : null,
      e.invitees && e.invitees.length ? h('div', { class: 'small muted' }, `Invited: ${e.invitees.map((p) => p.name).join(', ')}`) : null,
      signupLine),
    h('div', { class: 'row nowrap small row-actions' },
      e.by !== undefined && !e.own ? reportButton('event', { id: e.id }, `"${e.title}"`) : null,
      e.mine ? h('button', { class: 'linklike', type: 'button', 'aria-label': `Edit ${e.title}`, onclick: () => editEvent(e, reload) }, 'Edit') : null,
      e.mine ? h('button', {
      class: 'linklike danger', type: 'button', 'aria-label': `Delete ${e.title}`,
      onclick: (ev) => busy(ev.currentTarget, async () => {
        if (!confirm(`Delete "${e.title}"?`)) return;
        await api('DELETE', '/api/events/' + e.id);
        toast('Event deleted');
        await reload();
      })
    }, 'Delete') : null));
}

// A round avatar: the person's emoji, or their initials, on their color.
function avatarEl(person, size = 32) {
  if (person && person.photo) { // an approved profile photo
    return h('img', { class: 'avatar photo', src: person.photo, alt: '', width: String(size), height: String(size), loading: 'lazy', style: { width: `${size}px`, height: `${size}px` } });
  }
  const a = MHSAvatars.clean(person && person.avatar);
  // the initials or emoji are drawn by CSS (data-glyph), so they never become part of a link's or
  // button's text: the name next to it is what's read and matched (WCAG 2.5.3)
  return h('span', {
    class: 'avatar', 'aria-hidden': 'true', 'data-glyph': a.emoji || MHSAvatars.initials(person && person.name),
    style: { background: MHSAvatars.COLORS[a.color], width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * (a.emoji ? 0.55 : 0.4))}px` }
  });
}
const gradeText = (g) => (g ? `${g}th grade` : null);
// A friend's profile in a pop-up: avatar, name, pronouns, grade, bio, interests.
function showProfileCard(p) {
  const close = h('button', { class: 'btn small secondary', type: 'button' }, 'Close');
  const dlg = h('dialog', { class: 'profile-card', 'aria-label': `${p.name}'s profile` },
    h('div', { class: 'profile-head' }, avatarEl(p, 64),
      h('div', null, h('h2', null, p.name),
        h('div', { class: 'muted' }, [p.pronouns, gradeText(p.grade)].filter(Boolean).join(' · ') || null))),
    p.bio ? h('p', null, p.bio) : null,
    p.interests && p.interests.length ? h('div', { class: 'chips' }, p.interests.map((i) => h('span', { class: 'chip' }, i))) : null,
    !p.bio && !(p.interests && p.interests.length) ? h('p', { class: 'muted small' }, "They haven't filled in their profile yet.") : null,
    h('div', { class: 'row' }, close));
  close.addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); }); // click outside the card
  document.body.append(dlg);
  dlg.showModal();
}
function colorDot(color) {
  const d = h('span', { class: 'dot', 'aria-hidden': 'true' });
  if (/^#[0-9a-fA-F]{6}$/.test(color || '')) d.style.background = color;
  else d.classList.add('dot-none'); // no color of its own (Advisory): the site's color, as in the week grid
  return d;
}

// ---- public share links (src/shares.js) ----------------------------------------------
// A read-only page anyone with the link can open without signing in. `openShare('plans', { block })`
// shows this person's links of that kind, makes new ones and turns them off.
const SHARE_WHAT = {
  plans: 'Your lesson plans, as students see them: this week onward, read-only. Plans you hid from students are never in it.',
  calendar: 'Your calendar: school days, public events, and your own plans, to-dos and classwork posts. Never other people\'s posts, private events or study sessions.',
  schedule: 'Your classes by color block with their rooms, on the bell schedule. No teacher names.',
  group: 'What the group is and its public events. Never its members.',
  school: 'The school calendar: day letters, days off and each day\'s bell schedule.',
  events: 'The school\'s public events.',
  lunch: 'The lunch menu.',
  links: 'The school\'s links and tools.'
};
const SHARE_EXPIRES = [['30', 'for 30 days'], ['7', 'for a week'], ['180', 'for 6 months'], ['365', 'for a year'], ['never', 'until I turn it off']];
function shareRow(l, reload) {
  const box = h('input', { type: 'text', readonly: true, value: l.url, class: 'share-url', 'aria-label': `Public link: ${l.title}` });
  box.addEventListener('focus', () => box.select());
  return h('div', { class: 'share-row' },
    h('div', { class: 'share-meta' }, h('strong', null, l.title),
      h('span', { class: 'small muted' }, ` · ${l.expires ? `works until ${fmtShortDay(new Date(l.expires).toISOString().slice(0, 10))}` : 'no end date'} · opened ${l.views === 1 ? 'once' : `${l.views} times`}`)),
    h('div', { class: 'share-acts' }, box,
      h('button', { class: 'btn small', type: 'button', onclick: () => copyText(l.url) }, 'Copy'),
      h('a', { class: 'btn small secondary', href: l.url, target: '_blank', rel: 'noopener' }, 'Open'),
      h('button', { class: 'btn small danger', type: 'button', 'aria-label': `Turn off the link: ${l.title}`, onclick: (e) => busy(e.currentTarget, async () => { await api('DELETE', `/api/shares/${l.id}`); toast('Link turned off'); reload(); }) }, 'Turn off')));
}
function openShare(kind, opts = {}) {
  const dlg = h('dialog', { class: 'dialog share-dialog', 'aria-labelledby': 'share-title' });
  const list = h('div', { class: 'share-list', 'aria-live': 'polite' });
  const how = h('select', { id: 'share-expires', 'aria-label': 'How long the link works' }, SHARE_EXPIRES.map(([v, t]) => h('option', { value: v }, t)));
  // lesson plans: every class or one of them
  const which = kind === 'plans' && opts.classes ? h('select', { id: 'share-block', 'aria-label': 'Which classes' }, h('option', { value: '' }, 'All my classes'),
    opts.classes.map(([k, name]) => h('option', { value: k, selected: k === opts.block }, name))) : null;
  const make = h('button', { class: 'btn', type: 'button', id: 'share-make' }, 'Make a link');
  const form = h('div', { class: 'share-new' }, which, h('label', { class: 'small', for: 'share-expires' }, 'It works'), how, make);
  const note = h('p', { class: 'notice', hidden: true });
  async function reload() {
    const r = await api('GET', '/api/shares');
    const mine = r.links.filter((l) => l.kind === kind && (kind !== 'group' || l.group === opts.group));
    fill(list, mine.length ? mine.map((l) => shareRow(l, reload)) : h('p', { class: 'small muted' }, 'No link yet.'));
    form.hidden = !r.allowed;
    note.hidden = r.allowed;
    note.textContent = r.mode === 'off' ? 'Public links are turned off for this school.' : 'Public links are for teachers at this school.';
  }
  make.addEventListener('click', (e) => busy(e.currentTarget, async () => {
    const l = await api('POST', '/api/shares', { kind, expires: how.value, ...(which && which.value ? { block: which.value } : {}), ...(opts.group ? { group: opts.group } : {}) });
    await reload();
    copyText(l.url);
  }));
  add(dlg, h('div', { class: 'dialog-head' }, h('h2', { id: 'share-title' }, 'Share a public link'),
    h('button', { class: 'linklike', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, '×')),
  h('p', null, 'Anyone with the link can open it without signing in. It is read-only, and you can turn it off at any time.'),
  h('p', { class: 'small muted' }, SHARE_WHAT[kind]), list, note, form);
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  reload().catch(showError);
  return dlg;
}
const shareButton = (kind, opts, text) => h('button', { class: 'btn small secondary share-btn', type: 'button', onclick: () => openShare(kind, typeof opts === 'function' ? opts() : opts) }, text || 'Share');
