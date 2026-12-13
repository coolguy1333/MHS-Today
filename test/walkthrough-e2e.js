'use strict';
// Part of test/e2e.js (the main goal, in the browser): on the demo school (test/seed.js), a brand-new
// teacher signs up, waits, is approved by an admin, enters two sections of a class, plans a whole
// week (one section copied to the other with "Same for Hour …"), and sees how many students it
// reaches; a new student adds that teacher's class and sees the plan next to the class on Today, on
// the Calendar page, and in every calendar link (each .ics read with test/ics.js). A classmate with a
// different teacher sees none of it. Uses the clock test/e2e.js pinned (Thursday 2026-10-01, 10:00).
const assert = require('node:assert/strict');
const { loadConfig } = require('../src/config');
const { createApp } = require('../src/app');
const cal = require('../public/js/calendar.js');
const { seed, DOMAIN, mondayOf, addDays } = require('./seed');
const { freePort } = require('./helpers');
const { parseIcs } = require('./ics');

async function walkthrough({ browser, mock, step }) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const os = require('node:os'); const fs = require('node:fs'); const path = require('node:path');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhs-walk-'));
  const config = loadConfig({ SCHOOL_CALENDARS: 'off', PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, PUBLIC_URL: base, ADMIN_EMAILS: `owner@${DOMAIN}`, ALLOWED_DOMAINS: DOMAIN, EVENT_POSTING: 'verified' });
  mock.configure(config);
  const app = createApp(config, { log: () => {} });
  await app.listen();
  const problems = [];
  const contexts = [];
  try {
    const today = cal.schoolNow(config.tz).date;
    const { byKey } = await seed({ app, mock, base, today });
    const monday = mondayOf(today);
    const week = [0, 1, 2, 3, 4].map((n) => addDays(monday, n));

    async function person(name, identity) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      contexts.push(context);
      const page = await context.newPage();
      page.on('pageerror', (e) => problems.push(`[${name}] pageerror: ${e.message}`));
      page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|403|404|429)/.test(m.text())) problems.push(`[${name}] console.error: ${m.text()}`); });
      page.on('dialog', (d) => d.accept());
      return { page, identity };
    }
    // the real sign-in page; a new account picks student or teacher on the Privacy & Terms page
    async function signUp(u, role) {
      mock.identity = { email_verified: true, hd: DOMAIN, ...u.identity };
      await u.page.goto(`${base}/login.html`);
      await u.page.click('#google-btn');
      await u.page.waitForURL(/terms\.html/);
      await u.page.click(`#role-pick .choice:has(input[value="${role}"])`);
      await u.page.check('#agree-box');
      await u.page.click('#agree-btn');
      await u.page.waitForURL((url) => !/terms\.html/.test(url.pathname));
    }
    async function signIn(u) {
      mock.identity = { ...u.identity };
      await u.page.goto(`${base}/auth/google`);
      await u.page.waitForLoadState('networkidle');
    }
    const json = (u, p) => u.page.evaluate((url) => fetch(url).then((r) => r.json()), p);

    // ---------------------------------------------------------------- a new teacher signs up and waits
    const t = await person('new teacher', { sub: 'walk-teacher', email: `rvale@${DOMAIN}`, given_name: 'Robin', family_name: 'Vale', name: 'Robin Vale' });
    await signUp(t, 'teacher');
    await t.page.goto(`${base}/index.html`);
    await t.page.waitForSelector('.notice:has-text("waiting for an MHS Today admin")');
    await t.page.goto(`${base}/plans.html?view=week`);
    await t.page.waitForSelector('#plans .notice:has-text("waiting for an MHS Today admin")');
    assert.equal(await t.page.locator('#plans textarea').count(), 0, 'no plans before approval');

    // an admin approves it from Admin → Overview
    const owner = await person('owner', byKey.owner.identity);
    await signIn(owner);
    await owner.page.goto(`${base}/admin.html#overview`);
    const row = owner.page.locator('#queue .list-row:has-text("Robin")');
    await row.locator('button:has-text("Approve")').click();
    await owner.page.waitForSelector('.toast:has-text("approved as a teacher")');
    step('walkthrough: a new teacher signs up, sees why plans are locked, and is approved from Admin → Overview');

    // ---------------------------------------------------------------- classes, then a week of plans
    await t.page.goto(`${base}/plans.html?view=week`);
    await t.page.locator('#plans a[href="schedule.html"]').click(); // "add your classes first"
    await t.page.waitForSelector('[data-block="yellow"][data-field="name"]');
    // Biology in Yellow (Days A, C, D) and Pink (Days A, B, C): both meet on Monday (Day A)
    await t.page.fill('[data-block="yellow"][data-field="name"]', 'Biology');
    await t.page.fill('[data-block="pink"][data-field="name"]', 'Biology');
    await t.page.click('#save-btn');
    await t.page.waitForSelector('.toast:has-text("Schedule saved")');
    await t.page.goto(`${base}/plans.html?view=week&date=${monday}`);
    await t.page.waitForSelector('.plan-day textarea');
    // Days shows one day; › steps through the school week
    const day = t.page.locator('.plan-day');
    assert.equal(await day.count(), 1, 'one day at a time');
    const planText = (d) => `Biology ${d}: lab ${week.indexOf(d) + 1}`;
    let expected = 0;
    for (const d of week) {
      await t.page.goto(`${base}/plans.html?view=week&day=${d}`);
      await t.page.waitForSelector('.plan-day');
      const box = day.locator('textarea').first();
      if (!(await box.count())) continue;
      await box.fill(planText(d));
      await box.blur(); // leaving the box saves it
      expected++;
      await t.page.waitForFunction(([from, to, n]) => fetch(`/api/plans?from=${from}&to=${to}`).then((r) => r.json()).then((p) => p.length >= n),
        [monday, week[4], expected], { timeout: 10000, polling: 200 });
    }
    await t.page.goto(`${base}/plans.html?view=week&day=${monday}`);
    await t.page.waitForSelector('.plan-day textarea');
    const days = { nth: () => day };
    assert.ok(expected >= 4, `Biology meets at least four days this week (${expected})`);
    // Monday: the other section gets the same plan with one click
    const same = days.nth(0).locator('button:has-text("Same for Hour")').first();
    await same.click();
    await t.page.waitForSelector('.toast:has-text("has the same plan")');
    const mine = await json(t, `/api/plans?from=${monday}&to=${week[4]}`);
    assert.equal(mine.length, expected + 1);
    assert.equal(mine.filter((p) => p.date === monday).length, 2, 'both Monday sections');
    assert.ok(mine.filter((p) => p.date === monday).every((p) => p.text === planText(monday)));
    step(`walkthrough: classes entered from the plans page; ${expected} days planned in By week, one copied to the other section`);

    // ---------------------------------------------------------------- a student adds the class and sees it
    const s = await person('new student', { sub: 'walk-student', email: `sfour@${DOMAIN}`, given_name: 'Sky', family_name: 'Four', name: 'Sky Four' });
    await signUp(s, 'student');
    await s.page.goto(`${base}/schedule.html`);
    await s.page.waitForSelector('[data-block="yellow"][data-field="name"]');
    await s.page.fill('[data-block="yellow"][data-field="name"]', 'Bio'); // spelled differently: block + teacher is what counts
    await s.page.fill('[data-block="yellow"][data-field="teacher"]', 'Ms. Vale');
    // by keyboard: after saving, focus is back on Save, not at the top of the page
    await s.page.focus('#save-btn');
    await s.page.keyboard.press('Enter');
    await s.page.waitForSelector('.toast:has-text("Schedule saved")');
    await s.page.waitForFunction(() => !document.querySelector('#save-btn').disabled);
    assert.equal(await s.page.evaluate(() => document.activeElement && document.activeElement.id), 'save-btn', 'focus stays on Save');

    // the teacher sees that one student gets the Yellow plans
    await t.page.reload();
    await t.page.waitForSelector('.reach-badge');
    assert.match(await t.page.locator('.reach-badge').first().innerText(), /^1 student sees it/);

    // Today: the plan for today's Yellow class, next to it
    await s.page.goto(`${base}/index.html`);
    await s.page.waitForSelector('#schedule-body .plan-line');
    assert.match(await s.page.locator('#schedule-body').innerText(), new RegExp(`In class: ${planText(today)}`));
    // the Calendar page: every Yellow plan of the week, and not the Pink one (not their class)
    await s.page.goto(`${base}/calendar.html`);
    await s.page.waitForSelector('#cal-grid .cal-chip');
    const grid = await s.page.locator('#cal-grid').innerText();
    const yellow = mine.filter((p) => p.block === 'yellow');
    for (const p of yellow) assert.ok(grid.includes(p.text), `calendar shows ${p.date}`);
    assert.equal((await json(s, `/api/plans?from=${monday}&to=${week[4]}`)).length, yellow.length, 'only the Yellow section');
    step(`walkthrough: a student with "Ms. Vale" in Yellow sees today's plan on Today and all ${yellow.length} on the Calendar page`);

    // every calendar link, from the "Add to Google Calendar" dialog (opened by keyboard), read like a calendar app would
    await s.page.focus('#google-cal');
    await s.page.keyboard.press('Enter');
    await s.page.waitForSelector('dialog .cal-link-row');
    assert.ok(await s.page.evaluate(() => !!document.activeElement.closest('dialog[open]')), 'focus moves into the dialog');
    const links = await s.page.locator('dialog .cal-link-row a[href^="webcal:"]').evaluateAll((as) => as.map((a) => a.getAttribute('href').replace(/^webcal:/, 'http:')));
    assert.equal(links.length, 4, 'all-in-one plus three parts');
    const feeds = [];
    for (const url of links) {
      const res = await fetch(url);
      assert.equal(res.status, 200, url.replace(/[0-9a-f]{48}/, '<token>'));
      feeds.push(parseIcs(await res.text(), config.tz));
    }
    const [all, ...parts] = feeds;
    for (const p of yellow) {
      const inAll = all.events.filter((e) => e.SUMMARY.includes(p.text));
      assert.equal(inAll.length, 1, `${p.date} once in the all-in-one calendar`);
      assert.equal(inAll[0].start.date, p.date, 'on its day');
      assert.equal(parts.flatMap((f) => f.events).filter((e) => e.SUMMARY.includes(p.text)).length, 1, `${p.date} in exactly one part`);
    }
    await s.page.keyboard.press('Escape');
    await s.page.waitForFunction(() => !document.querySelector('dialog'));
    await s.page.waitForFunction(() => document.activeElement && document.activeElement.id === 'google-cal', null, { timeout: 2000 })
      .catch(() => { throw new Error('closing the dialog should put focus back on "Add to Google Calendar"'); });
    step('walkthrough: the student\'s four calendar links parse as RFC 5545 and hold each plan once, on its day; keyboard focus comes back after Save and the dialog');

    // a classmate with another teacher for Yellow: none of it, anywhere
    const other = await person('student one', byKey.student.identity);
    await signIn(other);
    assert.equal((await json(other, `/api/plans?from=${monday}&to=${week[4]}`)).filter((p) => /^Biology /.test(p.text)).length, 0);
    await other.page.goto(`${base}/calendar.html`);
    await other.page.waitForSelector('#cal-grid .cal-chip');
    assert.ok(!(await other.page.locator('#cal-grid').innerText()).includes('lab 1'), 'not on another student\'s calendar');
    step('walkthrough: a student with another Yellow teacher sees none of these plans');
  } catch (e) {
    problems.push(`walkthrough failed: ${e.message.split('\n').slice(0, 4).join(' ')}`);
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  return problems;
}

module.exports = { walkthrough };
