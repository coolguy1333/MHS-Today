'use strict';
// Part of test/e2e.js: the custom schedule editor (Admin → Calendar) in a real browser. Moving the
// lunch hour reflows the day; a new end time fits the periods or warns; overlaps are caught before
// saving; a half-built schedule survives a reload; lunch can be put in another period; it all persists.
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { loadConfig } = require('../src/config');
const { createApp } = require('../src/app');
const cal = require('../public/js/calendar.js');
const { seed, DOMAIN } = require('./seed');
const { freePort } = require('./helpers');

async function scheduleEditorE2e({ browser, mock, step, shots }) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhs-sched-'));
  const config = loadConfig({ SCHOOL_CALENDARS: 'off', PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, PUBLIC_URL: base, ADMIN_EMAILS: `owner@${DOMAIN}`, ALLOWED_DOMAINS: DOMAIN });
  mock.configure(config);
  const app = createApp(config, { log: () => {} });
  await app.listen();
  const problems = [];
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  try {
    const { byKey } = await seed({ app, mock, base, today: cal.schoolNow(config.tz).date });
    const ap = await context.newPage();
    ap.on('pageerror', (e) => problems.push(`[schedule editor] pageerror: ${e.message}`));
    ap.on('console', (m) => { if (m.type() === 'error' && !/status of (400|401|403|404|429)/.test(m.text())) problems.push(`[schedule editor] console.error: ${m.text()}`); });
    ap.on('dialog', (d) => d.accept());
    mock.identity = { ...byKey.owner.identity };
    await ap.goto(`${base}/auth/google`); await ap.waitForLoadState('networkidle');
    await ap.goto(`${base}/admin.html#calendar`); await ap.waitForSelector('#custom-new');
    const rows = ap.locator('#custom-editor .period-edit:not(.head)');
    const table = () => rows.evaluateAll((els) => els.map((r) => `${r.querySelector('[name=plabel]').value} ${r.querySelector('[name=start]').value}-${r.querySelector('[name=end]').value}`));
    const lunch = (l) => ap.evaluate((x) => `${document.querySelector(`[name=lunch-${x}-start]`).value}-${document.querySelector(`[name=lunch-${x}-end]`).value}`, l);
    const fixes = () => ap.locator('#custom-editor .custom-problems').innerText();

    await ap.click('#custom-new');
    await ap.fill('#custom-editor [name=label]', 'Late lunch');
    await ap.click('#custom-editor button:has-text("Regular")');
    assert.deepEqual(await table(), ['Hour 1 07:30-08:32', 'Hour 2 08:37-09:39', 'Hour 3 09:44-10:51', 'Hour 4 (+ Lunch) 10:56-12:31', 'Hour 5 12:36-13:38', 'Hour 6 13:43-14:45']);
    assert.equal(await lunch('B'), '11:31-11:56');

    // move the lunch hour one place later: both periods keep their length, the times and lunch follow
    await rows.nth(3).locator('.move-btn[aria-label$="later"]').click();
    assert.deepEqual(await table(), ['Hour 1 07:30-08:32', 'Hour 2 08:37-09:39', 'Hour 3 09:44-10:51', 'Hour 5 10:56-11:58', 'Hour 4 (+ Lunch) 12:03-13:38', 'Hour 6 13:43-14:45']);
    assert.equal(await lunch('B'), '12:38-13:03', 'still 35 minutes into Hour 4');
    assert.equal(await ap.locator('#custom-editor .custom-problems').isHidden(), true);

    // change one time: the rest of the day (and lunch) slides with it
    await rows.nth(0).locator('[name=end]').fill('08:42');
    assert.deepEqual((await table()).slice(0, 2), ['Hour 1 07:30-08:42', 'Hour 2 08:47-09:49']);
    assert.equal(await lunch('B'), '12:48-13:13');
    assert.equal(await ap.inputValue('#custom-editor [name=day-end]'), '14:55');

    // school ends earlier: too early warns and changes nothing; a possible time fits every period
    await ap.fill('#custom-editor [name=day-end]', '08:30');
    await ap.click('#custom-editor button:has-text("Fit the periods")');
    assert.match(await fixes(), /6 periods and their passing time need at least 85 minutes, but 7:30 AM to 8:30 AM is 60/);
    assert.equal((await table())[5], 'Hour 6 13:53-14:55', 'nothing moved');
    await ap.fill('#custom-editor [name=day-end]', '13:45');
    await ap.click('#custom-editor button:has-text("Fit the periods")');
    const fitted = await table();
    assert.match(fitted[0], /^Hour 1 07:30-/);
    assert.match(fitted[5], /-13:45$/);
    assert.equal(await ap.locator('#custom-editor .custom-problems').isHidden(), true, 'lunch still fits inside Hour 4');
    if (shots) await ap.locator('#custom-card').screenshot({ path: path.join(shots, 'schedule-editor.png') });

    // an overlap is caught as it's typed, and can't be saved
    await ap.uncheck('#custom-editor [name=keep-step]');
    await rows.nth(1).locator('[name=start]').fill('08:00');
    assert.match(await fixes(), /Hour 2 \(8:00 AM\) starts before Hour 1 ends/);
    await ap.click('#custom-editor button[type=submit]');
    await ap.waitForSelector('.toast.error');
    assert.equal(Object.values((await ap.evaluate(() => fetch('/api/calendar').then((r) => r.json()))).calendar.customTypes).some((t) => t.label === 'Late lunch'), false, 'not saved');

    // a reload doesn't lose the half-built schedule
    await ap.reload(); await ap.waitForSelector('#custom-editor:not([hidden]) [name=label]');
    assert.equal(await ap.inputValue('#custom-editor [name=label]'), 'Late lunch');
    assert.equal(await rows.count(), 6);
    assert.equal(await rows.nth(1).locator('[name=start]').inputValue(), '08:00');
    assert.equal(await ap.isChecked('#custom-editor [name=keep-step]'), false);
    await rows.nth(1).locator('[name=start]').fill(fitted[1].split(' ').pop().split('-')[0]);
    assert.equal(await ap.locator('#custom-editor .custom-problems').isHidden(), true);

    // lunch during Hour 5 instead: its times move into Hour 5, and that's what gets saved
    await ap.selectOption('#custom-editor [name=lunch-in]', { label: 'Hour 5' });
    const h5 = (await table())[3].split(' ').pop().split('-');
    assert.equal((await lunch('A')).split('-')[0], h5[0], 'A Lunch starts with Hour 5');
    assert.match(await fixes(), /Lunch .* has to be inside Hour 5/, 'the three lunches no longer fit in a shorter period: said so');
    for (const [l, a, b] of [['A', 0, 20], ['B', 15, 35], ['C', 30, 50]]) {
      const t = (n) => { const m = Number(h5[0].slice(0, 2)) * 60 + Number(h5[0].slice(3)) + n; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
      await ap.fill(`#custom-editor [name=lunch-${l}-start]`, t(a)); await ap.fill(`#custom-editor [name=lunch-${l}-end]`, t(b));
    }
    assert.equal(await ap.locator('#custom-editor .custom-problems').isHidden(), true);
    await ap.click('#custom-editor button[type=submit]');
    await ap.waitForFunction(() => /Late lunch/.test(document.querySelector('#custom-list').innerText));
    const saved = Object.values((await ap.evaluate(() => fetch('/api/calendar').then((r) => r.json()))).calendar.customTypes).find((t) => t.label === 'Late lunch');
    assert.deepEqual(saved.periods.map((p) => [p.hour, !!p.lunch]), [[1, false], [2, false], [3, false], [5, true], [4, false], [6, false]]);
    assert.equal(saved.lunches.A.start, h5[0]);
    assert.equal(await ap.evaluate(() => sessionStorage.getItem('mhs-schedule-draft')), null, 'the draft is gone once saved');
    // and it opens again exactly as saved, after a reload
    await ap.reload(); await ap.waitForSelector('#custom-list .list-row');
    assert.equal(await ap.locator('#custom-editor').isHidden(), true);
    await ap.click('#custom-list .list-row:has-text("Late lunch") button:has-text("Edit")');
    assert.deepEqual(await table(), saved.periods.map((p) => `${p.label} ${p.start}-${p.end}`));
    assert.equal(await ap.locator('#custom-editor [name=lunch-in] option:checked').innerText(), 'Hour 5');
    // an exam day built by hand, like the school's: exams by color, help sessions and an open-campus
    // lunch as periods that aren't classes (back to back with the exams), and no A/B/C lunches
    const want = require('../src/examdays').EXAM_DAYS['x-exam-1'];
    await ap.click('#custom-editor button:has-text("Cancel")');
    await ap.click('#custom-new');
    await ap.fill('#custom-editor [name=label]', 'Finals by hand');
    for (const [i, p] of want.periods.entries()) {
      await ap.click('#custom-editor button:has-text("+ Add period")');
      if (i === 0) await ap.uncheck('#custom-editor [name=keep-step]');
      const row = rows.nth(i);
      await row.locator('[name=plabel]').fill(p.label);
      await row.locator('[name=start]').fill(p.start);
      await row.locator('[name=end]').fill(p.end);
      await row.locator('[name=hour]').selectOption(p.block ? `b:${p.block}` : '');
    }
    assert.deepEqual(await table(), want.periods.map((p) => `${p.label} ${p.start}-${p.end}`));
    assert.equal(await ap.locator('#custom-editor [name=lunch-in] option:checked').innerText(), 'No lunch on this schedule');
    assert.equal(await ap.locator('#custom-editor .custom-problems').isHidden(), true, await fixes().catch(() => ''));
    await ap.click('#custom-editor button[type=submit]');
    await ap.waitForFunction(() => /Finals by hand/.test(document.querySelector('#custom-list').innerText));
    const finals = Object.values((await ap.evaluate(() => fetch('/api/calendar').then((r) => r.json()))).calendar.customTypes).find((t) => t.label === 'Finals by hand');
    assert.deepEqual(finals.periods, want.periods);
    assert.deepEqual(finals.lunches, {});
    step('schedule editor: an exam day typed in by hand (exams by color, help sessions, open-campus lunch, no A/B/C lunches) saves exactly');
    // a phone: the editor doesn't run off the side
    await ap.setViewportSize({ width: 360, height: 740 });
    assert.equal(await ap.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    step('schedule editor: move the lunch hour, times reflow; fit a new end time or warn; overlaps caught; survives a reload; lunch in another period; saved');
  } finally {
    await context.close().catch(() => {});
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  return problems;
}

module.exports = { scheduleEditorE2e };
