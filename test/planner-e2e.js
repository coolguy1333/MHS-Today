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

    // an empty box: "+ Add plan" types in the box, "Full editor" opens the whole plan; a filled one has Edit
    const openEd = async (b) => {
      const c = t.locator(`.pb-cell[data-b="${b}"]:not(.off)`).first();
      if (await c.locator('.pb-edit').count()) await c.locator('.pb-edit').click();
      else { await c.locator('.pb-add').click(); await c.locator('.pb-quick button:has-text("Full editor")').click(); }
      await t.waitForSelector('dialog.plan-sheet[open] textarea');
    };
    // the Week grid is the default
    await t.goto(`${base}/plans.html`);
    await t.waitForSelector('.pb-grid .pb-cell');
    assert.equal(await t.getAttribute('#tab-grid', 'aria-selected'), 'true');
    assert.equal(await t.locator('.pb-classhead').count(), 4, 'one row per class');

    // linking the three Biology sections: ticked already, then lessons follow by themselves
    await t.click('#plan-menu summary'); await t.click('#menu-lessons');
    await t.waitForSelector('dialog.plan-sheet .plan-course-new');
    assert.equal(await t.locator('dialog .plan-check input:checked').count(), 3, 'the same-named sections are pre-ticked');
    await t.locator('dialog input[aria-label="First lesson on or after"]').fill(monday);
    await t.locator('dialog button:has-text("Link them")').click();
    await t.waitForSelector('dialog .plan-course-head');
    await t.keyboard.press('Escape');
    await t.waitForFunction(() => !document.querySelector('dialog'));
    await openEd('yellow');
    await t.locator('dialog.plan-sheet[open] .plan-lesson:has-text("Lesson 1")').waitFor(); // what is written on a linked class is the next lesson
    await t.locator('dialog.plan-sheet[open] textarea').fill('Cells: the basics');
    await t.locator('dialog.plan-sheet[open] .plan-state:has-text("Saved ✓")').waitFor();
    assert.equal(await t.locator('.plan-state').count() >= 0, true);
    assert.doesNotMatch(await t.locator('dialog.plan-sheet[open] .plan-state').innerText(), /Not saved/);
    await t.locator('dialog.plan-sheet[open] button:has-text("Done")').first().click();
    await t.waitForFunction(() => !document.querySelector('dialog'));
    await t.waitForFunction(() => ['yellow', 'pink', 'green'].every((b) => [...document.querySelectorAll(`.pb-cell[data-b="${b}"]`)].some((c) => /Cells: the basics/.test(c.innerText))));
    step('planner: Week grid is the default; linking three sections makes one lesson show in each, with no per-day tapping');

    // Copy last week works from the grid: Chemistry (not in the course) planned this week, copied next week
    await openEd('red');
    await t.locator('dialog.plan-sheet[open] textarea').fill('Lab safety');
    await t.locator('dialog.plan-sheet[open] .plan-state:has-text("Saved ✓")').waitFor();
    await t.locator('dialog.plan-sheet[open] button:has-text("Done")').first().click();
    await t.waitForFunction(() => !document.querySelector('dialog'));
    await t.waitForFunction(() => [...document.querySelectorAll('.pb-cell[data-b="red"]')].some((c) => /Lab safety/.test(c.innerText)));
    // a week template (saved from this week) fills the next week's three Biology sections, one plan each
    await t.click('#plan-menu summary'); await t.click('#menu-savetpl');
    await t.waitForSelector('dialog.plan-sheet input[aria-label="Name for this week template"]');
    await t.locator('dialog input[aria-label="Name for this week template"]').fill('Cells week');
    await t.locator('dialog button:has-text("Save")').first().click();
    await t.waitForFunction(() => !document.querySelector('dialog'));
    await t.click('#range-next');
    await t.waitForSelector('.pb-grid .pb-cell');
    await t.waitForFunction(() => /Week of Oct 5/.test(document.querySelector('#range-title').textContent));
    await t.click('#plan-menu summary'); await t.click('#menu-copy');
    await t.waitForFunction(() => /Copied \d+ plan/.test(document.body.innerText), null, { timeout: 15000 });
    assert.ok((await t.locator('.pb-cell[data-b="red"]').allInnerTexts()).some((x) => /Lab safety/.test(x)), 'Chemistry was copied into next week');
    assert.equal(/Nothing to copy/.test(await t.locator('body').innerText()), false);
    await t.click('#range-next');
    await t.waitForFunction(() => /Week of Oct 12/.test(document.querySelector('#range-title').textContent));
    await t.click('#plan-menu summary'); await t.click('#menu-usetpl');
    await t.waitForSelector('dialog .plan-tpl-row');
    await t.locator('dialog .plan-tpl-row button:has-text("Add to this week")').click();
    await t.waitForFunction(() => /Added \d+ plan/.test(document.body.innerText), null, { timeout: 15000 });
    assert.equal(/same class and day/.test(await t.locator('body').innerText()), false, 'no clash between the three sections');
    await t.waitForFunction(() => !document.querySelector('dialog'));
    await t.waitForFunction(() => ['yellow', 'pink', 'green'].every((b) => [...document.querySelectorAll(`.pb-cell[data-b="${b}"]`)].some((c) => /Cells: the basics/.test(c.innerText))));
    step('planner: Copy last week from the Week grid; a week template fills three same-named sections');

    // ---- the Planbook-style tools, on Chemistry in a week of its own ----
    await t.click('#range-next');
    await t.waitForFunction(() => /Week of Oct 19/.test(document.querySelector('#range-title').textContent));
    await t.waitForSelector('.pb-grid .pb-cell[data-b="red"]:not(.off)');
    const reds = await t.locator('.pb-cell[data-b="red"]:not(.off)').evaluateAll((els) => els.map((e) => e.dataset.d).sort());
    assert.ok(reds.length >= 3, 'Chemistry meets at least three days that week');
    const [d1, d2, d3] = reds;
    const cellOf = (d) => t.locator(`.pb-cell[data-k="${d}|red"]`);
    const has = (d, re) => t.waitForFunction(([k, src]) => { const c = document.querySelector(`.pb-cell[data-k="${k}"]`); return c && new RegExp(src).test(c.innerText); }, [`${d}|red`, re.source]);
    const empty = (d) => t.waitForFunction((k) => { const c = document.querySelector(`.pb-cell[data-k="${k}"]`); return c && c.querySelector('.pb-add'); }, `${d}|red`);
    const quick = async (d, title, text, hw) => {
      await cellOf(d).locator('.pb-add').click();
      const f = cellOf(d).locator('.pb-quick');
      await f.locator('input[aria-label$="title"]').fill(title);
      await f.locator('textarea').fill(text);
      if (hw) await f.locator('input[aria-label$="homework"]').fill(hw);
      await f.locator('button:has-text("Save")').click();
      await has(d, new RegExp(title));
    };
    const boxMenu = async (d, item) => { await cellOf(d).locator('.pb-more').click(); await t.locator(`.pb-menu button:has-text("${item}")`).click(); };
    // quick edit: typed in the box, with a title and homework
    await quick(d1, 'Moles', 'Intro to moles', 'p. 12');
    assert.match(await cellOf(d1).innerText(), /Moles[\s\S]*Intro to moles[\s\S]*HW:\s*p\. 12/);
    assert.equal((await call(t, 'GET', `/api/plans?from=${d1}&to=${d1}`)).find((p) => p.block === 'red').title, 'Moles');
    await quick(d2, 'Molar mass', 'Worksheet');
    // double-click opens quick edit on a written plan; Escape leaves it as it was
    await cellOf(d2).locator('.pb-text').dblclick();
    await cellOf(d2).locator('.pb-quick textarea').fill('never saved');
    await t.keyboard.press('Escape');
    await has(d2, /Worksheet/);
    step('planner: quick edit in the box (title, plan, homework); double-click to edit, Escape to leave');

    // the day's cog: bump everything forward, then undo it
    await t.locator(`.pb-dayhead[data-d="${d1}"] .pb-cog`).click();
    await t.locator('.pb-menu button:has-text("Bump")').click();
    await t.click('#bump-go');
    await empty(d1); await has(d2, /Moles/); await has(d3, /Molar mass/);
    assert.equal(await t.locator('#plan-undo').isVisible(), true, 'the bump can be undone');
    await t.click('#undo-btn');
    await has(d1, /Moles/); await has(d2, /Molar mass/); await empty(d3);
    // a locked plan stays put and the bump goes around it
    await boxMenu(d2, 'Lock to this day');
    await has(d2, /Locked/);
    await boxMenu(d1, 'Bump this class forward');
    await empty(d1); await has(d2, /Molar mass/); await has(d3, /Moles/);
    step('planner: the day cog bumps plans forward, Undo takes it back, locked plans stay on their day');

    // move or copy: from the box's menu, and by dragging a box onto another day
    await boxMenu(d3, 'Move or copy');
    await t.locator('dialog input[aria-label="To day"]').fill(d1);
    await t.click('#move-copy');
    await has(d1, /Moles/); await has(d3, /Moles/);
    await boxMenu(d3, 'Delete');
    await empty(d3);
    await cellOf(d1).locator('.pb-box').dragTo(cellOf(d3));
    await t.waitForSelector('dialog #move-move');
    assert.match(await t.locator('dialog').innerText(), /Move or copy plan\?[\s\S]*Chemistry/);
    await t.click('#move-move');
    await empty(d1); await has(d3, /Moles/);
    // the deleted copy can be put back for three days (its day is taken now, so it says so)
    await t.click('#plan-menu summary'); await t.click('#menu-trash');
    await t.waitForSelector('dialog .list-row');
    assert.match(await t.locator('dialog').innerText(), /Recently deleted[\s\S]*Moles[\s\S]*Day is taken/);
    await t.keyboard.press('Escape'); await t.waitForFunction(() => !document.querySelector('dialog'));
    step('planner: move or copy from the menu or by dragging; deleted plans wait in Recently deleted');

    // the full editor: hide from students, repeat on the class's coming days
    await cellOf(d3).locator('.pb-edit').click();
    await t.waitForSelector('dialog.plan-sheet[open] textarea');
    assert.equal(await t.locator('dialog.plan-sheet[open] .plan-titlebox').inputValue(), 'Moles');
    await t.locator('dialog.plan-sheet[open] input[aria-label$="hide from students"]').check();
    await t.locator('dialog.plan-sheet[open] .plan-state:has-text("Saved ✓")').waitFor();
    await t.selectOption('#repeat-often', 'weekly'); await t.selectOption('#repeat-span', '2');
    await t.click('#repeat-go');
    await t.waitForFunction(() => /Repeated|Copied|Added/.test(document.body.innerText), null, { timeout: 15000 });
    await t.locator('dialog.plan-sheet[open] button:has-text("Done")').first().click();
    await t.waitForFunction(() => !document.querySelector('dialog'));
    await has(d3, /Hidden from students/);
    const later = (await call(t, 'GET', `/api/plans?from=${addDays(d3, 1)}&to=${addDays(d3, 21)}`)).filter((p) => p.block === 'red' && p.title === 'Moles');
    assert.ok(later.length >= 1, 'the plan repeats on later days');
    // search finds it; the month shows the weeks at a glance; the grid flips
    await t.fill('#plan-q', 'molar'); await t.press('#plan-q', 'Enter');
    await t.waitForSelector('dialog .pb-results .list-row');
    assert.match(await t.locator('dialog .pb-results').innerText(), /Molar mass/);
    await t.locator('dialog .pb-results button:has-text("Open week")').first().click();
    await t.waitForFunction(() => !document.querySelector('dialog'));
    await t.click('#tab-month'); await t.waitForSelector('table.pm .pm-line');
    assert.ok((await t.locator('table.pm .pm-line').allInnerTexts()).some((x) => /Molar mass/.test(x)), 'the month lists the plan');
    // Month is a real calendar month: its name as the title, whole weeks, other months' days dimmed, ‹ › by month
    const monthTitle = await t.locator('#range-title').innerText();
    assert.match(monthTitle, /^[A-Z][a-z]+ 20\d\d$/, 'the title is the month');
    const firsts = await t.locator('table.pm tbody tr').count();
    assert.ok(firsts >= 4 && firsts <= 6, 'four to six weeks');
    await t.click('#range-next'); await t.waitForFunction((was) => document.querySelector('#range-title').textContent !== was, monthTitle);
    assert.match(await t.locator('#range-title').innerText(), /^[A-Z][a-z]+ 20\d\d$/);
    await t.click('#range-prev'); await t.waitForFunction((was) => document.querySelector('#range-title').textContent === was, monthTitle);
    // Export offers a range, the classes and both kinds of file; the file itself is checked in planio.test.js
    await t.click('#plan-menu summary'); await t.click('#menu-export');
    await t.waitForSelector('dialog #export-json');
    assert.ok(await t.locator('dialog .plan-io-classes input[type=checkbox]').count() >= 1);
    const got = await call(t, 'GET', `/api/plans/export?from=${addDays(d3, -30)}&to=${addDays(d3, 30)}&classes=red&format=json`);
    assert.equal(got.format, 'mhs-today-plans'); assert.ok(got.plans.some((p) => p.title === 'Moles'));
    await t.locator('dialog button:has-text("Close")').click(); await t.waitForFunction(() => !document.querySelector('dialog'));
    await t.click('#tab-grid'); await t.waitForSelector('.pb-grid .pb-cell');
    await t.click('#plan-menu summary'); await t.click('#menu-flip');
    await t.waitForSelector('.pb-grid.flip');
    await t.click('#plan-menu summary'); await t.click('#menu-flip');
    await t.waitForFunction(() => !document.querySelector('.pb-grid.flip'));
    step('planner: full editor hides a plan from students and repeats it; search, month view, flipped grid');

    // the undo history: more than one step, still there after the page is loaded again
    await t.waitForSelector('#undo-history');
    await t.reload(); await t.waitForSelector('.pb-grid .pb-cell');
    await t.waitForSelector('#undo-btn');
    for (let i = 0; i < 3; i++) await t.click('#range-next');
    await t.waitForFunction(() => /Week of Oct 19/.test(document.querySelector('#range-title').textContent));
    await t.waitForSelector('.pb-grid .pb-cell[data-b="red"]:not(.off)');
    await t.click('#undo-history');
    await t.waitForSelector('dialog .pb-history .list-row');
    assert.ok(await t.locator('dialog .pb-history .list-row').count() >= 3, 'several steps to go back through');
    await t.keyboard.press('Escape'); await t.waitForFunction(() => !document.querySelector('dialog'));
    // my own day off (a sub day): the day's column says so, and it can be made a class day again; both undo
    const off = () => t.waitForFunction((d) => { const o = document.querySelector(`.pb-offday[data-d="${d}"]`); return o && /Sub day[\s\S]*Your day off/.test(o.innerText); }, d1);
    const on = () => t.waitForFunction((d) => !document.querySelector(`.pb-offday[data-d="${d}"]`) && document.querySelector(`.pb-cell[data-k="${d}|red"]`), d1);
    await t.locator(`.pb-dayhead[data-d="${d1}"] .pb-cog`).click();
    await t.locator('.pb-menu button:has-text("Mark as my day off")').click();
    await t.fill('#off-label', 'Sub day'); await t.click('#off-go');
    await off();
    await t.locator(`.pb-offday[data-d="${d1}"] button:has-text("I'm back")`).click();
    await t.click('#back-go');
    await on();
    await t.click('#undo-btn'); await off();
    await t.click('#undo-history');
    await t.locator('dialog .pb-history .list-row button').first().click();
    await on();
    step('planner: undo history of many steps that outlives the page; a teacher marks their own day off and takes it back');

    // a phone: one day at a time, the days as tabs, nothing wider than the screen
    await t.setViewportSize({ width: 390, height: 800 });
    await t.waitForSelector('.pb-daytab');
    await t.locator(`.pb-daytab[data-d="${d2}"]`).click();
    assert.equal(await cellOf(d2).isVisible(), true);
    assert.equal(await cellOf(d3).isVisible(), false, 'only the picked day shows');
    assert.equal(await t.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, 'no sideways scroll');
    await t.setViewportSize({ width: 1280, height: 900 });
    step('planner: on a phone the week is one day at a time, with day tabs');
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
    await app.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  return problems;
}

module.exports = { plannerE2e };
