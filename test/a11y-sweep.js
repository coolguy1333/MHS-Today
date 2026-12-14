'use strict';
// Part of test/e2e.js: every page as every kind of person, on a phone (390 px) and a desktop (1280 px),
// in light and dark, and on two tablet widths (768 and 1024 px, light only: the layout is the same in dark). Fails on serious or critical axe violations, pages wider than the screen, tap targets
// smaller than 24 x 24 px (WCAG 2.5.8, with its inline-link and spacing exceptions), console errors, and
// headings that skip a level or a page without exactly one h1 and one <main>.
// The people and data come from test/seed.js (the same made-up school as `npm run demo`).
const { loadConfig } = require('../src/config');
const { createApp } = require('../src/app');
const cal = require('../public/js/calendar.js');
const { seed, DOMAIN } = require('./seed');
const { freePort } = require('./helpers');

const PAGES = ['/', '/simple.html', '/simple.html?schedule=1', '/schedule.html', '/classwork.html', '/calendar.html', '/events.html', '/groups.html',
  '/group.html?id=GROUP', '/friends.html', '/lunch.html', '/links.html', '/plans.html', '/teacher.html?t=none', '/account.html', '/feedback.html',
  '/about.html', '/terms.html', '/share.html', '/admin.html', '/login.html', '/offline.html', '/no-such-page'];
const ROLES = ['signedout', 'newstudent', 'student', 'verified', 'leader', 'pending', 'teacher', 'teacher2', 'admin', 'owner', 'senior'];
const SIZES = [{ name: 'phone', width: 390, height: 844, isMobile: true, hasTouch: true }, { name: 'desktop', width: 1280, height: 900 }];
// tablets: between the phone layout and the full one, where columns get squeezed (768 has the tab bar, 1024 the nav)
const TABLETS = [{ name: 'tablet', width: 768, height: 1024, isMobile: true, hasTouch: true }, { name: 'small laptop', width: 1024, height: 768 }];
const SCHEMES = ['light', 'dark'];
// Layouts change with the clock (finished periods, a weekend week, an advisory day), so a smaller set of
// people and pages is checked again at other moments of the seeded week (test/seed.js: Monday is Day A,
// Wednesday advisory). Times are school time; `day` counts from that Monday.
const PHASES = [{ name: 'advisory afternoon', day: 2, time: '13:30' }, { name: 'weekend', day: 5, time: '11:00' }];
const PHASE_ROLES = ['signedout', 'student', 'teacher', 'admin'];
const PHASE_PAGES = ['/', '/simple.html?schedule=1', '/schedule.html', '/classwork.html', '/calendar.html', '/plans.html'];
// Resource errors the pages expect (signed-out API calls, the 404 page itself, rate limits).
const EXPECTED = /Failed to load resource: the server responded with a status of (401|403|404|429)/;

// In the page: tap targets under 24 x 24 px that don't qualify for an exception.
function smallTargets() {
  const SEL = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=tab], [tabindex]:not([tabindex="-1"])';
  const shown = (el) => {
    const s = getComputedStyle(el);
    if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    if (r.bottom < 0 || r.right < 0 || r.left > document.documentElement.scrollWidth) return false; // skip links waiting off screen
    return !el.closest('[hidden], details:not([open]) > :not(summary), [inert]');
  };
  const els = [...document.querySelectorAll(SEL)].filter(shown);
  // a control inside its label: the label is what you tap
  const area = (el) => {
    const label = el.closest('label');
    return (label && /^(INPUT|SELECT)$/.test(el.tagName) ? label : el).getBoundingClientRect();
  };
  const inline = (el) => {
    if (el.tagName !== 'A' || getComputedStyle(el).display !== 'inline') return false;
    const block = el.parentElement && el.parentElement.closest('p, li, td, dd, small, span, label, figcaption, .muted, .hint');
    return !!block && block.textContent.replace(el.textContent, '').trim().length > 0; // a link inside a sentence
  };
  const rects = els.map((el) => ({ el, r: area(el) }));
  const small = rects.filter(({ el, r }) => (r.width < 23.5 || r.height < 23.5) && !inline(el));
  const out = [];
  for (const t of small) {
    // spacing exception: a 24 px circle on its center touches no other target (or another small one's circle)
    const cx = t.r.left + t.r.width / 2; const cy = t.r.top + t.r.height / 2;
    const clash = rects.some((o) => {
      if (o === t || o.el.contains(t.el) || t.el.contains(o.el)) return false;
      const isSmall = small.includes(o);
      if (isSmall) {
        const ox = o.r.left + o.r.width / 2; const oy = o.r.top + o.r.height / 2;
        return Math.hypot(cx - ox, cy - oy) < 24;
      }
      const nx = Math.max(o.r.left, Math.min(cx, o.r.right)); const ny = Math.max(o.r.top, Math.min(cy, o.r.bottom));
      return Math.hypot(cx - nx, cy - ny) < 12;
    });
    if (clash) {
      const name = (t.el.getAttribute('aria-label') || t.el.textContent || t.el.id || t.el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
      out.push(`${t.el.tagName.toLowerCase()}${t.el.id ? '#' + t.el.id : ''} "${name}" ${Math.round(t.r.width)}x${Math.round(t.r.height)}`);
    }
  }
  return out;
}

// In the page: heading and landmark structure axe leaves to "best practice": one visible h1, no skipped
// heading levels (h1 -> h3), one <main>, and a language on <html>.
function structure() {
  const shown = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length) && !el.closest('[hidden], dialog:not([open])');
  const levels = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter(shown).map((el) => Number(el.tagName[1]));
  const out = [];
  const h1 = levels.filter((l) => l === 1).length;
  if (h1 !== 1) out.push(`${h1} visible h1 headings (want 1)`);
  for (let i = 1; i < levels.length; i++) if (levels[i] > levels[i - 1] + 1) out.push(`heading skips h${levels[i - 1]} -> h${levels[i]}`);
  if (document.querySelectorAll('main').length !== 1) out.push(`${document.querySelectorAll('main').length} <main> elements`);
  if (!document.documentElement.lang) out.push('no lang on <html>');
  return [...new Set(out)];
}

// 'YYYY-MM-DD' + 'HH:MM' in the school's time zone -> epoch ms (tries the two US offsets)
function zoned(date, time, tz) {
  for (const off of [5, 6]) {
    const ms = Date.parse(`${date}T${time}:00Z`) + off * 3600e3;
    const local = cal.schoolNow(tz, new Date(ms));
    if (local.date === date && Math.round(local.minutes) === Number(time.slice(0, 2)) * 60 + Number(time.slice(3))) return ms;
  }
  throw new Error(`no such school time ${date} ${time}`);
}

async function sweep({ browser, mock, step }) {
  let AxeBuilder;
  try { AxeBuilder = require('@axe-core/playwright').default; } catch {
    return ['@axe-core/playwright is not installed: npm i --no-save playwright @axe-core/playwright'];
  }
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const os = require('node:os'); const fs = require('node:fs'); const path = require('node:path');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhs-a11y-'));
  const config = loadConfig({ SCHOOL_CALENDARS: 'off', PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, PUBLIC_URL: base, ADMIN_EMAILS: `owner@${DOMAIN}`, ALLOWED_DOMAINS: DOMAIN, EVENT_POSTING: 'verified' });
  mock.configure(config);
  const app = createApp(config, { log: () => {} });
  await app.listen();
  const failures = [];
  try {
    const { byKey } = await seed({ app, mock, base, today: cal.schoolNow(config.tz).date });
    const groupId = app.state.groups.find((g) => g.name === 'Chess Club').id;
    // the mock signs in whoever mock.identity is when /auth/google is opened: one sign-in at a time
    let lock = Promise.resolve();
    const signIn = (page, key) => {
      const run = lock.then(async () => {
        mock.identity = { ...byKey[key].identity };
        await page.goto(`${base}/auth/google`);
        await page.waitForLoadState('networkidle');
      });
      lock = run.catch(() => {});
      return run;
    };
    const combos = [];
    for (const role of ROLES) for (const size of SIZES) for (const scheme of SCHEMES) combos.push({ role, size, scheme });
    for (const role of ROLES) for (const size of TABLETS) combos.push({ role, size, scheme: 'light' });
    let checked = 0;
    async function runCombo({ role, size, scheme, pages = PAGES, phase = '' }) {
      const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: !!size.isMobile, hasTouch: !!size.hasTouch, colorScheme: scheme });
      const page = await context.newPage();
      const where = (p) => `[${role} ${size.width} ${scheme}${phase ? ` ${phase}` : ''}] ${p}`;
      let current = '';
      page.on('pageerror', (e) => failures.push(`${where(current)} pageerror: ${e.message}`));
      page.on('console', (m) => { if (m.type() === 'error' && !EXPECTED.test(m.text())) failures.push(`${where(current)} console.error: ${m.text().slice(0, 200)}`); });
      page.on('dialog', (d) => d.dismiss());
      try {
        if (role !== 'signedout') await signIn(page, role);
        const seen = new Set();
        for (const p of pages) {
          current = p.replace('GROUP', groupId);
          await page.goto(base + current);
          await page.waitForLoadState('networkidle');
          await page.waitForTimeout(150); // let the page draw what it fetched
          const landed = new URL(page.url());
          const key = landed.pathname + landed.search;
          if (seen.has(key)) continue; // redirected to a page already checked (signed out -> login)
          seen.add(key);
          current = key;
          const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
          for (const v of axe.violations.filter((x) => ['serious', 'critical'].includes(x.impact))) {
            const c = v.id === 'color-contrast' && v.nodes[0].any[0] && v.nodes[0].any[0].data;
            const detail = c ? ` (${c.fgColor} on ${c.bgColor} = ${c.contrastRatio}:1, needs ${c.expectedContrastRatio})` : '';
            failures.push(`${where(key)} axe ${v.impact} ${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}${detail}`);
          }
          const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          if (over > 1) failures.push(`${where(key)} page is ${over}px wider than the screen`);
          for (const t of await page.evaluate(smallTargets)) failures.push(`${where(key)} tap target under 24x24: ${t}`);
          for (const t of await page.evaluate(structure)) failures.push(`${where(key)} ${t}`);
          checked++;
        }
      } catch (e) {
        failures.push(`${where(current)} could not finish: ${e.message.split('\n')[0]}`);
      } finally { await context.close(); }
    }
    const run = async (list) => { const queue = list.slice(); await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) await runCombo(queue.shift()); })); };
    await run(combos);
    // the same checks at other moments: the server's clock is moved (pages read the time from it)
    const pinned = Date.now;
    const { mondayOf, addDays } = require('./seed');
    const monday = mondayOf(cal.schoolNow(config.tz).date);
    let phaseViews = 0;
    try {
      for (const ph of PHASES) {
        const target = zoned(addDays(monday, ph.day), ph.time, config.tz);
        const offset = target - pinned();
        Date.now = () => pinned() + offset;
        const before = checked;
        const list = [];
        for (const role of PHASE_ROLES) for (const size of SIZES) for (const scheme of SCHEMES) list.push({ role, size, scheme, pages: PHASE_PAGES, phase: ph.name });
        await run(list);
        phaseViews += checked - before;
      }
    } finally { Date.now = pinned; }
    step(`accessibility sweep: ${checked - phaseViews} page views (${ROLES.length} roles x ${PAGES.length} pages x 390/1280 x light/dark and 768/1024 light), plus ${phaseViews} at ${PHASES.map((p) => p.name).join(' and ')}, with axe, overflow, tap targets, headings and console`);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  return [...new Set(failures)];
}

module.exports = { sweep, smallTargets, structure, PAGES, ROLES };
