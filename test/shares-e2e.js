'use strict';
// Part of test/e2e.js: public share links in a real browser. A student shares their schedule and
// calendar, a teacher their lesson plans; someone who isn't signed in opens the links; a link is turned
// off by its owner, and all of them by an admin. Uses the clock test/e2e.js pinned (Thu 2026-10-01).
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { loadConfig } = require('../src/config');
const { createApp } = require('../src/app');
const cal = require('../public/js/calendar.js');
const { seed, DOMAIN } = require('./seed');
const { freePort } = require('./helpers');

async function sharesE2e({ browser, mock, step, shots }) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhs-shares-'));
  const config = loadConfig({ SCHOOL_CALENDARS: 'off', PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, PUBLIC_URL: base, ADMIN_EMAILS: `owner@${DOMAIN}`, ALLOWED_DOMAINS: DOMAIN, EVENT_POSTING: 'verified' });
  mock.configure(config);
  const app = createApp(config, { log: () => {} });
  await app.listen();
  const problems = [];
  const contexts = [];
  try {
    const today = cal.schoolNow(config.tz).date;
    const { byKey } = await seed({ app, mock, base, today });
    const mk = async (name, viewport = { width: 1280, height: 900 }) => {
      const context = await browser.newContext({ viewport });
      contexts.push(context);
      const page = await context.newPage();
      page.on('pageerror', (e) => problems.push(`[${name}] pageerror: ${e.message}`));
      page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|403|404|429)/.test(m.text())) problems.push(`[${name}] console.error: ${m.text()}`); });
      page.on('dialog', (d) => d.accept());
      return page;
    };
    const call = (page, method, url, body) => page.evaluate(([m, u, b]) => fetch(u, { method: m, headers: { 'X-Requested-With': 'mhs', 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then((r) => r.json()), [method, url, body]);
    const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, name), fullPage: true }); };
    // make a link in the open Share dialog, and give back its address
    const make = async (page, expires) => {
      await page.waitForSelector('dialog.share-dialog #share-make');
      if (expires) await page.selectOption('#share-expires', expires);
      await page.click('#share-make');
      await page.waitForSelector('dialog.share-dialog .share-url');
      const url = await page.locator('dialog.share-dialog .share-url').first().inputValue();
      assert.match(url, /\/share\.html#t=[0-9a-f]{48}$/);
      return url;
    };
    const anon = await mk('share: signed out');
    const open = async (url, page = anon) => { await page.goto('about:blank'); await page.goto(url); await page.waitForFunction(() => !/Loading/.test(document.querySelector('#share-sub').textContent)); };

    // a student: their schedule, from My classes
    const sp = await mk('share: student');
    mock.identity = { ...byKey.student.identity };
    await sp.goto(`${base}/auth/google`); await sp.waitForLoadState('networkidle');
    // until an admin allows it, students get no Share button
    await sp.goto(`${base}/schedule.html`); await sp.waitForSelector('#share-schedule', { state: 'attached' });
    await sp.waitForFunction(() => document.body.classList.contains('no-share'));
    assert.equal(await sp.locator('#share-schedule').isVisible(), false);
    app.state.school.publicSharing = 'on';
    await sp.goto(`${base}/schedule.html`); await sp.click('#share-schedule');
    const schedUrl = await make(sp, 'never');
    await shot(sp, 'share-dialog.png');
    await sp.keyboard.press('Escape');
    await open(schedUrl);
    assert.equal(await anon.locator('#share-title').innerText(), 'Class schedule');
    assert.match(await anon.locator('#share-sub').innerText(), /^Shared by \S+$/, 'a student is named by first name only');
    assert.ok(await anon.locator('.share-bells tr').count() >= 4, 'the day\'s bell schedule');
    assert.ok(await anon.locator('.share-classes li').count() >= 1, 'their classes');
    assert.equal(await anon.locator('#site-nav a[href="friends.html"]').count(), 0, 'no signed-in navigation');
    await shot(anon, 'share-schedule.png');
    // and their calendar, from the Calendar page
    await sp.goto(`${base}/calendar.html`); await sp.click('#share-cal');
    const calUrl = await make(sp, '7');
    await sp.keyboard.press('Escape');
    await open(calUrl);
    assert.equal(await anon.locator('#share-title').innerText(), 'Calendar');
    assert.match(await anon.locator('#share-foot').innerText(), /This link works until/);
    await shot(anon, 'share-calendar.png');
    step('share links: a student shares their schedule and calendar; a signed-out visitor reads them');

    // a teacher: lesson plans (never the ones hidden from students)
    const t = await mk('share: teacher');
    mock.identity = { sub: 'share-teacher', email: `svale@${DOMAIN}`, given_name: 'Sam', family_name: 'Vale', name: 'Sam Vale', email_verified: true, hd: DOMAIN };
    await t.goto(`${base}/login.html`); await t.click('#google-btn'); await t.waitForURL(/terms\.html/);
    await t.click('#role-pick .choice:has(input[value="teacher"])'); await t.check('#agree-box'); await t.click('#agree-btn');
    await t.waitForURL((u) => !/terms\.html/.test(u.pathname));
    const id = (await call(t, 'GET', '/api/me')).user.id;
    const owner = await mk('share: owner');
    mock.identity = { ...byKey.owner.identity };
    await owner.goto(`${base}/auth/google`); await owner.waitForLoadState('networkidle');
    assert.equal((await call(owner, 'PUT', `/api/admin/users/${id}`, { teacherApproved: true })).error, undefined);
    mock.identity = { sub: 'share-teacher', email: `svale@${DOMAIN}`, given_name: 'Sam', family_name: 'Vale', name: 'Sam Vale', email_verified: true, hd: DOMAIN };
    await t.goto(`${base}/auth/google`); await t.waitForLoadState('networkidle');
    await call(t, 'PUT', '/api/classes', { red: { name: 'Chemistry' } });
    await t.goto(`${base}/plans.html`); await t.waitForSelector('.pb-grid .pb-cell[data-b="red"]:not(.off)');
    const reds = await t.locator('.pb-cell[data-b="red"]:not(.off)').evaluateAll((els) => els.map((e) => e.dataset.d).sort());
    assert.equal((await call(t, 'PUT', '/api/plans', { block: 'red', date: reds[0], title: 'Moles', text: 'Intro to moles', homework: 'p. 12' })).error, undefined);
    assert.equal((await call(t, 'PUT', '/api/plans', { block: 'red', date: reds[1], text: 'Sub folder is in the top drawer', private: true })).error, undefined);
    await t.click('#plan-menu summary'); await t.click('#menu-share');
    await t.waitForSelector('#share-block');
    const planUrl = await make(t, '30');
    await t.keyboard.press('Escape');
    await open(planUrl);
    assert.equal(await anon.locator('#share-title').innerText(), 'Lesson plans');
    const text = await anon.locator('#share-body').innerText();
    assert.match(text, /Chemistry[\s\S]*Moles[\s\S]*Intro to moles[\s\S]*p\. 12/i);
    assert.doesNotMatch(text, /top drawer/, 'a plan hidden from students is not on the public page');
    await shot(anon, 'share-plans.png');
    // on a phone: nothing wider than the screen
    const phone = await mk('share: phone', { width: 390, height: 800 });
    for (const u of [planUrl, schedUrl, calUrl]) { await open(u, phone); assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, `no sideways scroll: ${u}`); }
    step('share links: a teacher shares lesson plans from the planner; hidden plans stay out; fits a phone');

    // the link for students (for Google Classroom): sign-in needed, and the teacher on My classes
    await t.click('#plan-menu summary'); await t.click('#menu-student-link');
    const sUrl = await t.inputValue('#student-link-url');
    await shot(t, 'student-link-dialog.png');
    assert.match(sUrl, /\/teacher\.html\?t=[A-Za-z0-9_-]+$/);
    await t.keyboard.press('Escape');
    await anon.goto(sUrl); await anon.waitForURL(/login\.html\?next=teacher\.html/);
    await sp.goto(sUrl); await sp.waitForSelector('#tp-body .card');
    assert.match(await sp.locator('#tp-body').innerText(), /One step first[\s\S]*"Vale"[\s\S]*My classes/);
    const mineNow = await call(sp, 'GET', '/api/classes');
    assert.equal((await call(sp, 'PUT', '/api/classes', { ...mineNow, red: { name: 'Chem', teacher: 'Vale' } })).error, undefined);
    await sp.reload(); await sp.waitForSelector('.tp-plan', { state: 'attached' });
    if (await sp.locator('.tp-past:not([open]) summary').count()) await sp.click('.tp-past summary'); // (this week's earlier days are folded away)
    const seen = await sp.locator('#main').innerText();
    assert.match(seen, /Sam V\.: lesson plans[\s\S]*Chem[\s\S]*Moles[\s\S]*Intro to moles/);
    assert.doesNotMatch(seen, /top drawer/, 'a private plan is never on the students\' page');
    await shot(sp, 'teacher-link.png');
    await sp.setViewportSize({ width: 390, height: 800 }); await sp.emulateMedia({ colorScheme: 'dark' }); await shot(sp, 'teacher-link-phone-dark.png'); await sp.emulateMedia({ colorScheme: 'light' }); await sp.setViewportSize({ width: 1280, height: 900 });
    await t.goto(sUrl); await t.waitForSelector('.tp-plan', { state: 'attached' });
    assert.match(await t.locator('#tp-sub').innerText(), /what your students see/);
    await sp.setViewportSize({ width: 390, height: 800 });
    assert.equal(await sp.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false);
    await sp.setViewportSize({ width: 1280, height: 900 });
    step('link for students: a teacher copies it from the planner; signed-out people are sent to sign in; a student sees the plans once the teacher is on My classes');

    // semester 2 has started: Today asks once whether the classes are still right
    const semDay = cal.schoolNow(config.tz).date;
    for (const u of Object.values(app.state.users)) u.created = Date.now() - 200 * 86400e3;
    app.state.school.semester2 = semDay;
    await sp.goto(`${base}/index.html`); await sp.waitForSelector('#semester-note');
    assert.match(await sp.locator('#semester-note').innerText(), /Semester 2 has started\.[\s\S]*Update my classes[\s\S]*They're the same/);
    await shot(sp, 'semester-note.png');
    await sp.setViewportSize({ width: 390, height: 800 });
    assert.equal(await sp.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false);
    await shot(sp, 'semester-note-phone.png');
    await sp.setViewportSize({ width: 1280, height: 900 });
    assert.equal(await sp.locator('#semester-update').getAttribute('href'), 'schedule.html');
    await sp.click('#semester-same');
    await sp.waitForSelector('#semester-note', { state: 'detached' });
    await sp.reload(); await sp.waitForSelector('#schedule-body tr');
    assert.equal(await sp.locator('#semester-note').count(), 0, 'answered: not asked again');
    await t.goto(`${base}/index.html`); await t.waitForSelector('#semester-note');
    assert.match(await t.locator('#semester-note').innerText(), /classes you teach still the same/);
    // the admin's cards for it, and for test accounts (owners)
    const adm = await mk('share: admin cards');
    mock.identity = { ...byKey.owner.identity };
    await adm.goto(`${base}/auth/google`); await adm.waitForLoadState('networkidle');
    await adm.goto(`${base}/admin.html#people`); await adm.waitForSelector('#semester-card');
    await adm.locator('#semester-card summary').click(); await adm.locator('#testers-card summary').click();
    await adm.waitForFunction(() => /asked about their classes since/.test(document.querySelector('#semester-note').textContent) && /No test accounts/.test(document.querySelector('#testers-note').textContent));
    if (shots) { await adm.locator('#semester-card').screenshot({ path: path.join(shots, 'admin-semester.png') }); await adm.locator('#testers-card').screenshot({ path: path.join(shots, 'admin-testers.png') }); }
    await adm.setViewportSize({ width: 390, height: 800 });
    assert.equal(await adm.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false);
    if (shots) { await adm.locator('#semester-card').screenshot({ path: path.join(shots, 'admin-semester-phone.png') }); await adm.locator('#testers-card').screenshot({ path: path.join(shots, 'admin-testers-phone.png') }); }
    app.state.school.semester2 = null;
    step('semester 2: Today asks students and teachers once to check their classes; "They\'re the same" answers it');

    // the owner of a link turns it off on their profile; an admin turns public links off for everyone
    await sp.goto(`${base}/account.html#account`); await sp.waitForSelector('#share-all .share-row');
    assert.equal(await sp.locator('#share-all .share-row').count(), 2);
    assert.match(await sp.locator('#share-all').innerText(), /opened once/);
    await sp.locator('#share-all .share-row:has-text("Class schedule") button:has-text("Turn off")').click();
    await sp.waitForFunction(() => document.querySelectorAll('#share-all .share-row').length === 1);
    await open(schedUrl);
    assert.equal(await anon.locator('#share-title').innerText(), 'This link doesn\'t work');
    await open(calUrl);
    assert.equal(await anon.locator('#share-title').innerText(), 'Calendar', 'the other link still works');
    await owner.goto(`${base}/admin.html#people`); await owner.waitForSelector('#shares-card');
    await owner.locator('#shares-card summary').click();
    await owner.waitForSelector('#shares-list .list-row');
    assert.equal(await owner.locator('#shares-list .list-row').count(), 2);
    await owner.selectOption('#shares-mode', 'teachers');
    await owner.waitForFunction(() => /Saved/.test(document.body.innerText));
    await open(calUrl);
    assert.equal(await anon.locator('#share-title').innerText(), 'This link doesn\'t work', 'students\' links stop when sharing is for teachers only');
    await open(planUrl);
    assert.equal(await anon.locator('#share-title').innerText(), 'Lesson plans');
    await owner.locator('#shares-list .list-row:has-text("Lesson plans") button:has-text("Turn off")').click();
    await owner.waitForFunction(() => !/Lesson plans/.test(document.querySelector('#shares-list').innerText));
    await open(planUrl);
    assert.equal(await anon.locator('#share-title').innerText(), 'This link doesn\'t work');
    step('share links: turned off by the owner on their profile, by an admin one by one, or for all students');
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
    await app.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  return problems;
}

module.exports = { sharesE2e };
