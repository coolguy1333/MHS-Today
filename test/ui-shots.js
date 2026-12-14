'use strict';
// Full-page screenshots of every page as every kind of person, to look at spacing and layout by eye.
// Not part of `npm test` or the e2e run. It needs the seeded demo running (never the real site):
//
//   DEMO_TIME=mid-hour npm run demo                      (in one terminal)
//   node test/ui-shots.js [out-dir] [--set=full|small|tablet] [--roles=a,b] [--pages=/,/plans.html]
//                         [--widths=390,1280] [--schemes=light,dark] [--tag=mid-hour]
//
//   full   every page x every person x ten widths x light and dark (thousands of pictures; the default)
//   small  the pages that change with the clock, four people, three widths: for other DEMO_TIME presets
//
// Files: <out>/<tag>/<role>/<page>-<width>-<scheme>.jpg, plus <out>/<tag>/report.json with what the script
// measured on each view (page wider than the screen, console errors, failed requests).
const fs = require('node:fs');
const path = require('node:path');
const { PAGES, ROLES } = require('./a11y-sweep');

const args = process.argv.slice(2);
const opt = (name, dflt) => { const a = args.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : dflt; };
const list = (name, dflt) => { const v = opt(name, ''); return v ? v.split(',').filter(Boolean) : dflt; };
const OUT = path.resolve(args.find((a) => !a.startsWith('--')) || 'ui-shots');
const PORT = Number(process.env.DEMO_PORT) || 3110;
const BASE = `http://127.0.0.1:${PORT}`;
const SIGNIN = `http://127.0.0.1:${PORT + 1}`;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(BASE)) throw new Error('ui-shots only talks to the local demo');

// Phones, a tablet, desktops, and both sides of the 860 px and 1000 px breakpoints in public/css/style.css.
const WIDTHS = [360, 390, 768, 859, 861, 999, 1001, 1024, 1280, 1440];
// Views the list in a11y-sweep.js reaches only by a click: the planner's tabs, the admin tabs, profile sections.
const EXTRA = ['/plans.html?view=week', '/plans.html?view=month', '/plans.html?view=class', '/account.html#privacy', '/account.html#alerts', '/account.html#account',
  ...['review', 'calendar', 'people', 'notices', 'words', 'links', 'feedback', 'audit', 'backup'].map((t) => `/admin.html#${t}`)];
const SETS = {
  full: { pages: [...PAGES, ...EXTRA], roles: ROLES, widths: WIDTHS },
  small: {
    pages: ['/', '/simple.html', '/simple.html?schedule=1', '/schedule.html', '/classwork.html', '/calendar.html', '/plans.html', '/plans.html?view=week', '/friends.html', '/lunch.html'],
    roles: ['signedout', 'student', 'teacher', 'senior'], widths: [390, 768, 1280]
  }
};
const set = SETS[opt('set', 'full')] || SETS.full;
const pages = list('pages', set.pages);
const roles = list('roles', set.roles);
const widths = list('widths', set.widths).map(Number);
const schemes = list('schemes', ['light', 'dark']);
const tag = opt('tag', process.env.DEMO_TIME || 'now');
const EXPECTED = /Failed to load resource: the server responded with a status of (401|403|404|429)/;
const slug = (p) => (p === '/' ? 'index' : p.replace(/^\//, '').replace(/\.html/, '').replace(/[^a-z0-9]+/gi, '-').replace(/-+$/, ''));

(async () => {
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const report = [];
  let lock = Promise.resolve(); // the demo signs in whoever was asked for last: one sign-in at a time
  const signIn = (page, role) => {
    const run = lock.then(async () => { await page.goto(`${SIGNIN}/demo/${role}`); await page.waitForLoadState('networkidle'); });
    lock = run.catch(() => {});
    return run;
  };
  const jobs = [];
  // role by role in turn, so one person rarely has two browsers at once (the demo limits requests per person)
  for (const width of widths) for (const scheme of schemes) for (const role of roles) jobs.push({ role, width, scheme });
  let done = 0;
  async function runJob({ role, width, scheme }) {
    const phone = width < 600;
    const context = await browser.newContext({ viewport: { width, height: phone ? 800 : 900 }, isMobile: phone, hasTouch: phone, colorScheme: scheme });
    const page = await context.newPage();
    let current = ''; let problems = [];
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !EXPECTED.test(m.text())) problems.push(`console.error: ${m.text().slice(0, 200)}`); });
    page.on('requestfailed', (r) => { if (!/ERR_ABORTED/.test(r.failure() ? r.failure().errorText : '')) problems.push(`request failed: ${r.url()}`); });
    page.on('dialog', (d) => d.dismiss());
    const dir = path.join(OUT, tag, role);
    fs.mkdirSync(dir, { recursive: true });
    try {
      if (role !== 'signedout') await signIn(page, role);
      let group = 'none';
      try { group = await page.evaluate(() => fetch('/api/groups').then((r) => r.json()).then((g) => ((g.groups || g).find((x) => x.name === 'Chess Club') || {}).id || 'none')); } catch { /* signed out */ }
      const seen = new Set();
      for (const p of pages) {
        problems = [];
        current = p.replace('GROUP', group);
        await page.goto('about:blank'); // so a change of #hash alone still loads the page afresh
        await page.goto(BASE + current);
        await page.waitForLoadState('networkidle');
        await page.waitForTimeout(200);
        const landed = new URL(page.url());
        const key = landed.pathname + landed.search + landed.hash;
        if (seen.has(key)) continue; // sent to a page already taken (signed out -> login)
        seen.add(key);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        if (over > 1) problems.push(`${over}px wider than the screen`);
        const file = path.join(dir, `${slug(p)}-${width}-${scheme}.jpg`);
        await page.screenshot({ path: file, fullPage: true, type: 'jpeg', quality: 80 });
        report.push({ role, page: p, landed: key, width, scheme, file: path.relative(OUT, file), problems });
        done++;
      }
    } catch (e) {
      report.push({ role, page: current, width, scheme, problems: [`could not finish: ${e.message.split('\n')[0]}`] });
    } finally { await context.close(); }
  }
  const queue = jobs.slice();
  await Promise.all(Array.from({ length: Number(opt('jobs', 6)) }, async () => { while (queue.length) await runJob(queue.shift()); }));
  await browser.close();
  fs.writeFileSync(path.join(OUT, tag, 'report.json'), JSON.stringify(report, null, 1));
  const bad = report.filter((r) => r.problems.length);
  console.log(`${done} screenshots in ${path.join(OUT, tag)}`);
  for (const r of bad) console.log(`[${r.role} ${r.width} ${r.scheme}] ${r.page}: ${r.problems.join('; ')}`);
  console.log(bad.length ? `${bad.length} views with problems (see report.json)` : 'nothing measured as broken (overflow, console, requests)');
})().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
