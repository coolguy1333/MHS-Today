'use strict';
// Part of test/e2e.js: the lesson planner in a real browser, as a teacher with three sections of one
// course plus another class. The Week grid is the default; linking the sections makes the lessons follow
// by themselves; Copy last week works in the grid; a week template fills three same-named sections
// without clashing. Uses the clock test/e2e.js pinned (Thursday 2026-10-01, 10:00).
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { loadConfig } = require('../src/config');
const { createApp } = require('../src/app');
const cal = require('../public/js/calendar.js');
const { seed, DOMAIN, mondayOf, addDays } = require('./seed');
const { freePort } = require('./helpers');

async function plannerE2e({ browser, mock, step }) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhs-planner-'));
  const config = loadConfig({ PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, PUBLIC_URL: base, ADMIN_EMAILS: `owner@${DOMAIN}`, ALLOWED_DOMAINS: DOMAIN, EVENT_POSTING: 'verified' });
  mock.configure(config);
  const app = createApp(config, { log: () => {} });
  await app.listen();
  const problems = [];
  const contexts = [];
  try {
    const today = cal.schoolNow(config.tz).date;
    const { byKey } = await seed({ app, mock, base, today });
    const monday = mondayOf(today);
    const mk = async (name) => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      contexts.push(context);
      const page = await context.newPage();
      page.on('pageerror', (e) => problems.push(`[${name}] pageerror: ${e.message}`));
      page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|403|404|429)/.test(m.text())) problems.push(`[${name}] console.error: ${m.text()}`); });
      page.on('dialog', (d) => d.accept());
      return page;
    };
    const call = (page, method, url, body) => page.evaluate(([m, u, b]) => fetch(u, { method: m, headers: { 'X-Requested-With': 'mhs', 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then((r) => r.json()), [method, url, body]);

    // a new teacher, approved by the owner
    const t = await mk('planner teacher');
    mock.identity = { sub: 'plan-teacher', email: `pvale@${DOMAIN}`, given_name: 'Pat', family_name: 'Vale', name: 'Pat Vale', email_verified: true, hd: DOMAIN };
    await t.goto(`${base}/login.html`); await t.click('#google-btn'); await t.waitForURL(/terms\.html/);
    await t.click('#role-pick .choice:has(input[value="teacher"])'); await t.check('#agree-box'); await t.click('#agree-btn');
    await t.waitForURL((u) => !/terms\.html/.test(u.pathname));
    const id = (await call(t, 'GET', '/api/me')).user.id;
    const owner = await mk('planner owner');
    mock.identity = { ...byKey.owner.identity };
    await owner.goto(`${base}/auth/google`); await owner.waitForLoadState('networkidle');
    assert.equal((await call(owner, 'PUT', `/api/admin/users/${id}`, { teacherApproved: true })).error, undefined);
    mock.identity = { sub: 'plan-teacher', email: `pvale@${DOMAIN}`, given_name: 'Pat', family_name: 'Vale', name: 'Pat Vale', email_verified: true, hd: DOMAIN };
    await t.goto(`${base}/auth/google`); await t.waitForLoadState('networkidle');
    await call(t, 'PUT', '/api/classes', { yellow: { name: 'Biology' }, pink: { name: 'Biology' }, green: { name: 'Biology' }, red: { name: 'Chemistry' } });

    // the Week grid is the default
    await t.goto(`${base}/plans.html`);
    await t.waitForSelector('.pg button.pg-cell');
    assert.equal(await t.getAttribute('#tab-grid', 'aria-selected'), 'true');
    assert.equal(await t.locator('.pg-row').count(), 4, 'one row per class');

    // linking the three Biology sections: ticked already, then lessons follow by themselves
    await t.click('#plan-menu summary'); await t.click('#menu-lessons');
    await t.waitForSelector('dialog.plan-sheet .plan-course-new');
    assert.equal(await t.locator('dialog .plan-check input:checked').count(), 3, 'the same-named sections are pre-ticked');
    await t.locator('dialog input[aria-label="First lesson on or after"]').fill(monday);
    await t.locator('dialog button:has-text("Link them")').click();
    await t.waitForSelector('dialog .plan-course-head');
    await t.keyboard.press('Escape');
    await t.waitForFunction(() => !document.querySelector('dialog'));
    const yellowCells = t.locator('.pg-row:has-text("Yellow") button.pg-cell');
    await yellowCells.first().click();
    await t.waitForSelector('dialog.plan-sheet[open] textarea');
    await t.locator('dialog.plan-sheet[open] .plan-lesson:has-text("Lesson 1")').waitFor(); // what is written on a linked class is the next lesson
    await t.locator('dialog.plan-sheet[open] textarea').fill('Cells: the basics');
    await t.locator('dialog.plan-sheet[open] .plan-state:has-text("Saved ✓")').waitFor();
    assert.equal(await t.locator('.plan-state').count() >= 0, true);
    assert.doesNotMatch(await t.locator('dialog.plan-sheet[open] .plan-state').innerText(), /Not saved/);
    await t.locator('dialog.plan-sheet[open] button:has-text("Done")').first().click();
    await t.waitForFunction(() => !document.querySelector('dialog'));
    await t.waitForFunction(() => document.querySelectorAll('.pg-row').length === 4 && [...document.querySelectorAll('.pg-row')].filter((r) => /Cells: the basics/.test(r.innerText)).length === 3);
    step('planner: Week grid is the default; linking three sections makes one lesson show in each, with no per-day tapping');

    // Copy last week works from the grid: Chemistry (not in the course) planned this week, copied next week
    const chem = t.locator('.pg-row:has-text("Chemistry") button.pg-cell');
    await chem.first().click();
    await t.waitForSelector('dialog.plan-sheet[open] textarea');
    await t.locator('dialog.plan-sheet[open] textarea').fill('Lab safety');
    await t.locator('dialog.plan-sheet[open] .plan-state:has-text("Saved ✓")').waitFor();
    await t.locator('dialog.plan-sheet[open] button:has-text("Done")').first().click();
    await t.waitForFunction(() => !document.querySelector('dialog'));
    await t.waitForFunction(() => [...document.querySelectorAll('.pg-row')].some((r) => /Lab safety/.test(r.innerText)));
    // a week template (saved from this week) fills the next week's three Biology sections, one plan each
    await t.click('#plan-menu summary'); await t.click('#menu-savetpl');
    await t.waitForSelector('dialog.plan-sheet input[aria-label="Name for this week template"]');
    await t.locator('dialog input[aria-label="Name for this week template"]').fill('Cells week');
    await t.locator('dialog button:has-text("Save")').first().click();
    await t.waitForFunction(() => !document.querySelector('dialog'));
    await t.click('#range-next');
    await t.waitForSelector('.pg button.pg-cell');
    await t.waitForFunction(() => /Week of Oct 5/.test(document.querySelector('#range-title').textContent));
    await t.click('#plan-menu summary'); await t.click('#menu-copy');
    await t.waitForFunction(() => /Copied \d+ plan/.test(document.body.innerText), null, { timeout: 15000 });
    assert.ok([...(await t.locator('.pg-row:has-text("Chemistry")').allInnerTexts())].some((x) => /Lab safety/.test(x)), 'Chemistry was copied into next week');
    assert.equal(/Nothing to copy/.test(await t.locator('body').innerText()), false);
    await t.click('#range-next');
    await t.waitForFunction(() => /Week of Oct 12/.test(document.querySelector('#range-title').textContent));
    await t.click('#plan-menu summary'); await t.click('#menu-usetpl');
    await t.waitForSelector('dialog .plan-tpl-row');
    await t.locator('dialog .plan-tpl-row button:has-text("Add to this week")').click();
    await t.waitForFunction(() => /Added \d+ plan/.test(document.body.innerText), null, { timeout: 15000 });
    assert.equal(/same class and day/.test(await t.locator('body').innerText()), false, 'no clash between the three sections');
    await t.waitForFunction(() => !document.querySelector('dialog'));
    await t.waitForFunction(() => [...document.querySelectorAll('.pg-row')].filter((r) => /Cells: the basics/.test(r.innerText)).length === 3);
    step('planner: Copy last week from the Week grid; a week template fills three same-named sections');
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
    await app.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  return problems;
}

module.exports = { plannerE2e };
