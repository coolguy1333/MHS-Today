'use strict';
// Part of test/e2e.js: Simple mode's full schedule shows lunch as its own row with its own times.
// Signed in with a lunch set, it's your lunch (lit while you're eating); signed out, all three.
// Uses the clock test/e2e.js pinned (Thursday 2026-10-01, just after 10:00), which the seed makes an
// early-release Day D: Hour 4 is 9:54 – 11:09 with A Lunch 9:54 – 10:19, and the student has A Lunch.
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { loadConfig } = require('../src/config');
const { createApp } = require('../src/app');
const cal = require('../public/js/calendar.js');
const { seed, DOMAIN } = require('./seed');
const { freePort } = require('./helpers');

async function simpleLunchE2e({ browser, mock, step, shots }) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhs-lunchrow-'));
  const config = loadConfig({ SCHOOL_CALENDARS: 'off', PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, PUBLIC_URL: base, ADMIN_EMAILS: `owner@${DOMAIN}`, ALLOWED_DOMAINS: DOMAIN });
  mock.configure(config);
  const app = createApp(config, { log: () => {} });
  await app.listen();
  const problems = [];
  const contexts = [];
  try {
    const { byKey } = await seed({ app, mock, base, today: cal.schoolNow(config.tz).date });
    const mk = async (name) => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      contexts.push(context);
      const page = await context.newPage();
      page.on('pageerror', (e) => problems.push(`[${name}] pageerror: ${e.message}`));
      page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|403|404|429)/.test(m.text())) problems.push(`[${name}] console.error: ${m.text()}`); });
      return page;
    };
    const rows = (page) => page.locator('#sm-schedule li').evaluateAll((els) => els.map((li) => [li.querySelector('.sm-s-time').innerText, li.querySelector('.sm-s-name').innerText.replace(/\s+/g, ' ').trim(), li.className].join(' | ')));

    // signed out: every lunch has its own row, with its times, under Hour 4
    const anon = await mk('lunch row, signed out');
    await anon.goto(`${base}/simple?schedule=1`); await anon.waitForSelector('#sm-schedule li');
    const all = await rows(anon);
    const h4 = all.findIndex((r) => /Hour 4/.test(r));
    assert.match(all[h4], /^9:54 AM – 11:09 AM \| Hour 4 \(\+ Lunch\)/);
    assert.deepEqual(all.slice(h4 + 1, h4 + 4).map((r) => r.replace(/ \| sm-lunch.*$/, '')), ['9:54 AM – 10:19 AM | A Lunch · if it\'s yours', '10:19 AM – 10:44 AM | B Lunch · if it\'s yours', '10:44 AM – 11:09 AM | C Lunch · if it\'s yours']);
    assert.match(all[h4 + 4], /Hour 5/);
    assert.equal(all.filter((r) => /Lunch \|/.test(r) || /sm-lunch/.test(r)).length, 3);

    // signed in with A Lunch: one lunch row, lit while it's lunch (and Hour 4 isn't)
    const sp = await mk('lunch row, student');
    mock.identity = { ...byKey.student.identity };
    await sp.goto(`${base}/auth/google`); await sp.waitForLoadState('networkidle');
    await sp.goto(`${base}/simple?schedule=1`); await sp.waitForSelector('#sm-schedule li.sm-lunch');
    const mine = await rows(sp);
    const lunchRows = mine.filter((r) => /sm-lunch/.test(r));
    assert.equal(lunchRows.length, 1);
    assert.match(lunchRows[0], /^9:54 AM – 10:19 AM \| A Lunch \| sm-lunch now$/);
    assert.equal(mine.filter((r) => / now$/.test(r)).length, 1, 'only the lunch row is lit');
    assert.equal(await sp.locator('#sm-title').innerText(), 'A Lunch');
    assert.doesNotMatch(mine.find((r) => /Hour 4/.test(r)), /Lunch 9:54/, 'lunch is no longer squeezed into the Hour 4 row');
    // a 24-hour clock applies to the lunch row too
    await sp.goto(`${base}/simple?schedule=1&24h=1`); await sp.waitForSelector('#sm-schedule li.sm-lunch');
    assert.match((await rows(sp)).find((r) => /sm-lunch/.test(r)), /^9:54 – 10:19 \| A Lunch/);
    if (shots) await sp.screenshot({ path: path.join(shots, 'simple-lunch-row.png') });
    // a phone: nothing runs off the side
    await sp.setViewportSize({ width: 360, height: 740 });
    assert.equal(await sp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    step('simple mode: lunch is its own row with its own times (yours when signed in, all three when not)');
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  return problems;
}

module.exports = { simpleLunchE2e };
