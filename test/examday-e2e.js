'use strict';
// Part of test/e2e.js: an exam day in a real browser. An admin makes "Exam day" in the schedule editor
// with periods that go by color (Pink exam, then Yellow exam) and uses it today; a student then sees
// their own Yellow class in the Yellow exam on Today, in the countdown and in Simple mode, and the
// teacher's planner has the class at the exam's time. Uses the clock test/e2e.js pinned
// (Thursday 2026-10-01, 10:00, which the seed makes a Day D: Yellow would be Hour 1, Pink not at all).
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { loadConfig } = require('../src/config');
const { createApp } = require('../src/app');
const cal = require('../public/js/calendar.js');
const { seed, DOMAIN } = require('./seed');
const { freePort } = require('./helpers');

async function examDayE2e({ browser, mock, step, shots }) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhs-exam-'));
  const config = loadConfig({ SCHOOL_CALENDARS: 'off', PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, PUBLIC_URL: base, ADMIN_EMAILS: `owner@${DOMAIN}`, ALLOWED_DOMAINS: DOMAIN, EVENT_POSTING: 'verified' });
  mock.configure(config);
  const app = createApp(config, { log: () => {} });
  await app.listen();
  const problems = [];
  const contexts = [];
  try {
    const today = cal.schoolNow(config.tz).date;
    const { byKey } = await seed({ app, mock, base, today });
    const mk = async (name, who) => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      contexts.push(context);
      const page = await context.newPage();
      page.on('pageerror', (e) => problems.push(`[${name}] pageerror: ${e.message}`));
      page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|403|404|429)/.test(m.text())) problems.push(`[${name}] console.error: ${m.text()}`); });
      page.on('dialog', (d) => d.accept());
      mock.identity = { ...byKey[who].identity };
      await page.goto(`${base}/auth/google`); await page.waitForLoadState('networkidle');
      return page;
    };
    const call = (page, method, url, body) => page.evaluate(([m, u, b]) => fetch(u, { method: m, headers: { 'X-Requested-With': 'mhs', 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then((r) => r.json()), [method, url, body]);

    // the admin makes the exam schedule in the editor: two periods, each for a color
    const ap = await mk('exam owner', 'owner');
    await ap.goto(`${base}/admin.html#calendar`); await ap.waitForSelector('#custom-new');
    await ap.click('#custom-new');
    await ap.fill('#custom-editor [name=label]', 'Exam day');
    const rows = ap.locator('#custom-editor .period-edit:not(.head)');
    for (const [i, name, start, end, what] of [[0, 'Pink exam', '07:30', '09:00', 'b:pink'], [1, 'Yellow exam', '09:10', '10:40', 'b:yellow']]) {
      await ap.click('#custom-editor button:has-text("+ Add period")');
      await rows.nth(i).locator('[name=plabel]').fill(name);
      await rows.nth(i).locator('[name=start]').fill(start);
      await rows.nth(i).locator('[name=end]').fill(end);
      await rows.nth(i).locator('[name=hour]').selectOption(what);
    }
    await ap.click('#custom-editor button[type=submit]');
    await ap.waitForFunction(() => /Exam day/.test(document.querySelector('#custom-list').innerText));
    const saved = (await call(ap, 'GET', '/api/calendar')).calendar;
    const key = Object.keys(saved.customTypes).find((k) => saved.customTypes[k].label === 'Exam day');
    assert.deepEqual(saved.customTypes[key].periods.map((p) => [p.label, p.block, p.hour]), [['Pink exam', 'pink', null], ['Yellow exam', 'yellow', null]]);
    // it opens again with the colors still chosen
    await ap.click('#custom-list .list-row:has-text("Exam day") button:has-text("Edit")');
    assert.deepEqual(await rows.evaluateAll((els) => els.map((r) => r.querySelector('[name=hour]').value)), ['b:pink', 'b:yellow']);
    assert.equal((await call(ap, 'PUT', '/api/admin/calendar', { ...saved, types: { ...saved.types, [today]: key } })).error, undefined);
    assert.equal(cal.dayInfo(saved, today).dayLetter, 'D', 'a Day D: by hours, Yellow would be Hour 1 and Pink would not meet');

    // the student (Yellow: English 10, Pink: Chemistry) at 10:00: in the Yellow exam
    const sp = await mk('exam student', 'student');
    await sp.goto(`${base}/index.html`); await sp.waitForSelector('#schedule-body tr.period-row');
    const table = await sp.locator('#schedule-body tr.period-row').evaluateAll((trs) => trs.map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()));
    assert.equal(table.length, 2);
    assert.match(table[0], /^Pink exam 7:30 AM – 9:00 AM Chemistry/);
    assert.match(table[1], /^Yellow exam 9:10 AM – 10:40 AM English 10/);
    assert.match(await sp.locator('#day-head').innerText(), /Exam day/);
    await sp.waitForSelector('#status:not([hidden])');
    const status = (await sp.locator('#status').innerText()).replace(/\s+/g, ' ');
    assert.match(status, /Yellow exam · \d+ min left/); // (the suite's clock keeps ticking from 10:00)
    assert.match(status, /English 10 \(Rm 110\)/);
    assert.match(status, /Last period of the day/);
    assert.equal(await sp.locator('#schedule-body tr.period-row.current').innerText().then((x) => /Yellow exam/.test(x)), true, 'the current row is the Yellow exam');
    if (shots) await sp.screenshot({ path: path.join(shots, 'exam-day-today.png'), fullPage: true });
    // Simple mode: the countdown names the right class, and the full schedule lists both exams
    await sp.goto(`${base}/simple?schedule=1`); await sp.waitForFunction(() => /English 10/.test(document.querySelector('#sm-title').textContent));
    assert.equal(await sp.locator('#sm-title').innerText(), 'Yellow exam – English 10');
    assert.match(await sp.locator('#sm-left-num').innerText(), /^[123]\d:\d\d$/);
    assert.deepEqual(await sp.locator('#sm-schedule li .sm-s-name').allInnerTexts(), ['Pink exam – Chemistry', 'Yellow exam – English 10']);

    // the teacher (Yellow: English 10, Red: English 11): English 10 meets today at the exam's time, English 11 doesn't
    const tp = await mk('exam teacher', 'teacher');
    await tp.goto(`${base}/plans.html?view=week&date=${today}`); await tp.waitForSelector('.plan-day');
    const day = (await tp.locator('.plan-day.today').innerText()).replace(/\s+/g, ' ');
    assert.match(day, /Yellow exam · English 10/);
    assert.match(day, /9:10 AM – 10:40 AM/);
    assert.doesNotMatch(day, /Hour null|undefined/);
    step('exam day: periods by color in the schedule editor; Today, the countdown, Simple mode and the planner show the right class');
  } finally {
    for (const c of contexts) await c.close().catch(() => {});
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  return problems;
}

module.exports = { examDayE2e };
