// Browser end-to-end check (not part of `npm test`; CI runs it as "Tests / browser"). Drives the real pages in Chromium against the
// real server and a mock Google, with the server's clock pinned to a school morning so the live countdown is
// predictable. Needs Playwright and axe:   npm i --no-save playwright @axe-core/playwright && npx playwright install chromium
//   node test/e2e.js            (set CHROMIUM_PATH to use an existing Chromium; screenshots go to $TMPDIR/mhs-e2e)
let chromium;
try { ({ chromium } = require('playwright')); } catch {
  console.error('Playwright is not installed. Run: npm i --no-save playwright && npx playwright install chromium');
  process.exit(2);
}
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const R = path.join(__dirname, '..');
const SHOTS = path.join(os.tmpdir(), 'mhs-e2e');
fs.mkdirSync(SHOTS, { recursive: true });
const { startApp } = require('./helpers');
const { startMockGoogle } = require('./mock-google');

// Server clock pinned to Thursday 2026-10-01, 10:00 AM in Chicago (15:00 UTC), ticking normally.
const FAKE = Date.parse('2026-10-01T15:00:00Z');
const realNow = Date.now; const t0 = realNow();
Date.now = () => FAKE + (realNow() - t0);

const problems = [];
const step = (m) => console.log('•', m);

(async () => {
  const mock = await startMockGoogle();
  // EVENT_POSTING=verified is the real default (the test helper opens posting to everyone)
  const ctx = await startApp({ mock, env: { ALLOWED_DOMAINS: 'school.test', ADMIN_EMAILS: 'admin@school.test', EVENT_POSTING: 'verified' } });
  const base = ctx.local;
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});

  async function newUser(name, identity, opts = {}) {
    const context = await browser.newContext({ viewport: { width: 1100, height: 900 }, ...opts });
    const page = await context.newPage();
    page.on('pageerror', (e) => problems.push(`[${name}] pageerror: ${e.message}`));
    page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(`[${name}] console.${m.type()}: ${m.text()}`); });
    page.on('dialog', (d) => d.accept());
    return { name, context, page, identity };
  }
  async function signIn(u, next, role = 'student') {
    mock.identity = { email_verified: true, hd: 'school.test', ...u.identity };
    await u.page.goto(base + '/login.html' + (next ? `?next=${encodeURIComponent(next)}` : ''));
    await u.page.click('#google-btn');
    await u.page.waitForURL((url) => !/login\.html|\/auth\//.test(url.pathname), { timeout: 10000 });
    // first sign-in: read and agree to the Privacy & Terms, then on to where they were going
    await u.page.waitForLoadState('networkidle');
    if (/terms\.html/.test(u.page.url())) {
      if (await u.page.locator('#role-pick').isVisible()) await u.page.click(`#role-pick .choice:has(input[value="${role}"])`); // a new account: student or teacher
      await u.page.check('#agree-box');
      await u.page.click('#agree-btn');
      await u.page.waitForURL((url) => !/terms\.html/.test(url.pathname), { timeout: 10000 });
    }
  }
  const text = (p, sel) => p.locator(sel).innerText();

  // ---------------------------------------------------------------- anonymous visitor
  const anon = await newUser('anon', {});
  await anon.page.goto(base + '/');
  await anon.page.waitForSelector('#day-head h1');
  // the installable app: the manifest must load under the site's CSP (Chromium only fetches it on request)
  const manifest = await (await anon.page.context().newCDPSession(anon.page)).send('Page.getAppManifest');
  assert.ok(manifest.data && !(manifest.errors || []).length, 'web app manifest loads');
  step('anonymous dashboard: ' + (await text(anon.page, '#day-head')).replace(/\n+/g, ' | '));
  assert.match(await text(anon.page, '#day-head'), /Thursday, October 1/);
  assert.match(await text(anon.page, '#day-head'), /Day \?|day letter/i);
  assert.equal(await anon.page.locator('#friends-preview').count(), 0, 'no friends card on Today');
  // signed out, Today is the only page: the nav has just Today and Sign in, the rest ask you to sign in
  await anon.page.waitForSelector('.nav-auth a[href="login.html"]');
  assert.deepEqual(await anon.page.locator('.nav-wide a').allInnerTexts(), ['Today']);
  for (const pg of ['events', 'lunch', 'links', 'groups', 'calendar']) {
    await anon.page.goto(`${base}/${pg}.html`);
    await anon.page.waitForURL(new RegExp(`login\\.html\\?next=${pg}\\.html`));
  }
  await anon.page.goto(base + '/schedule.html');             // protected page sends you to sign in and remembers where you were going
  await anon.page.waitForURL(/login\.html\?next=schedule\.html/);
  step('protected page redirects to sign-in with next=');
  await anon.page.goto(base + '/login.html?error=domain');
  await anon.page.waitForSelector('#login-error:not([hidden])');
  assert.match(await text(anon.page, '#login-error'), /@school\.test/);
  assert.match(await text(anon.page, '#login-hint'), /school Google account \(@school\.test\)/);
  await anon.page.screenshot({ path: path.join(SHOTS, 'login-error.png') });

  // a Google account from another domain is turned away with a clear message
  await anon.page.goto(base + '/login.html');
  mock.identity = { sub: 'x', email: 'x@gmail.com', email_verified: true, given_name: 'Out', family_name: 'Sider' };
  await anon.page.click('#google-btn');
  await anon.page.waitForURL(/login\.html\?error=domain/);
  await anon.page.waitForSelector('#login-error:not([hidden])');
  step('outside domain rejected: ' + await text(anon.page, '#login-error'));

  // ---------------------------------------------------------------- admin sets up the calendar
  const admin = await newUser('admin', { sub: 'a1', email: 'admin@school.test', given_name: 'Ada', family_name: 'Min' });
  await signIn(admin);
  const ap = admin.page;
  await ap.waitForSelector('.nav-auth a[href="admin.html"]');
  step('admin signed in, nav shows Admin link');
  await ap.goto(base + '/admin.html');
  await ap.waitForSelector('#admin-body:not([hidden])');
  // the Overview shows only what needs fixing; everything else is under "Site settings"
  assert.match(await text(ap, '#problems'), /day letter has not been set/i);
  assert.doesNotMatch(await text(ap, '#problems'), /Google sign-in is configured|Workspace domains/);
  assert.match(await ap.locator('#setup').textContent(), /Google sign-in is configured[\s\S]*Only these Google Workspace domains/);
  const dayCell = (label) => ap.locator(`#month .mday[aria-label^="${label}:"]`);
  await ap.click('#tabs [data-tab="calendar"]');
  assert.match(ap.url(), /#calendar$/);
  await ap.fill('#anchor-date', '2026-09-28');
  await ap.selectOption('#anchor-letter', 'B');
  await ap.click('#anchor-form button');
  await ap.waitForFunction(() => !/day letter has not been set/i.test(document.querySelector('#problems').textContent));
  assert.match(await dayCell('Thursday, October 1').getAttribute('aria-label'), /Day A, Regular/); // Mon 9/28=B, Tue=C, Wed=D, Thu=A
  step('day letter rotation: Oct 1 is Day A (month calendar)');
  await ap.selectOption('select[aria-label="Wednesday schedule"]', 'advisory');
  await ap.waitForFunction(() => /Advisory/.test(document.querySelector('#month .mday[aria-label^="Wednesday, September 30:"]').getAttribute('aria-label')));
  await ap.fill('#ns-from', '2026-10-05'); await ap.fill('#ns-to', '2026-10-07'); await ap.fill('#ns-label', 'Fall break');
  await ap.click('#noschool-form button');
  await ap.waitForFunction(() => /Fall break/.test(document.querySelector('#noschool-list').innerText));
  assert.match(await dayCell('Monday, October 5').getAttribute('aria-label'), /Fall break/);
  assert.match(await dayCell('Thursday, October 8').getAttribute('aria-label'), /Day C/); // Fri 10/2=B, then 10/5-7 skipped, Thu 10/8 = C
  // one special day: click it in the month, pick Early release
  await dayCell('Friday, October 9').click();
  await ap.click('#day-panel button:has-text("Early release")');
  await ap.waitForFunction(() => /Early release/.test(document.querySelector('#type-list').innerText));
  assert.match(await dayCell('Friday, October 9').getAttribute('aria-label'), /Early release/);
  // a custom schedule pasted from Infinite Campus, used on a day; then a day off from the day panel
  await ap.click('#custom-new');
  await ap.fill('#custom-editor textarea', 'Day: MukReady\nPeriod Pre-Adv\nAdvisory (Juniors)\n7:30 AM - 8:05 AM\nPeriod Speaker1\nTrack #1\n8:10 AM - 8:40 AM\nPeriod Green\nEnglish\n10:56 AM - 12:31 PM\nPeriod Purple\nPhysics\n12:36 PM - 1:38 PM');
  await ap.click('#custom-editor button:has-text("Read it")');
  assert.equal(await ap.locator('#custom-editor .period-edit:not(.head)').count(), 4);
  await ap.click('#custom-editor button[type=submit]');
  await ap.waitForFunction(() => /MukReady/.test(document.querySelector('#custom-list').innerText));
  await dayCell('Monday, October 12').click();
  await ap.click('#day-panel button:has-text("MukReady")');
  await ap.waitForFunction(() => /MukReady/.test(document.querySelector('#month .mday[aria-label^="Monday, October 12:"]').getAttribute('aria-label')));
  await dayCell('Tuesday, October 13').click();
  await ap.click('#day-panel button:has-text("Day off")');
  await ap.waitForFunction(() => /No school/.test(document.querySelector('#month .mday[aria-label^="Tuesday, October 13:"]').getAttribute('aria-label')));
  await ap.fill('#day-panel input', 'In-service'); await ap.click('#day-panel button:has-text("Save name")');
  await ap.waitForFunction(() => /In-service/.test(document.querySelector('#noschool-list').innerText));
  step('calendar: weekday pattern, a break, a special day, a custom schedule from Infinite Campus, a day off; the month updates');
  // a tool added on the Admin page shows in the Tools section of Links
  await ap.click('#tabs [data-tab="links"]');
  await ap.waitForSelector('#tools-list .list-row');
  await ap.click('#tools-add');
  await ap.locator('#dlg').getByLabel('Name', { exact: true }).fill('GPA calculator');
  await ap.locator('#dlg').getByLabel('Web address (empty = coming soon)').fill('https://gpa.example.test/');
  await ap.locator('#dlg').getByLabel('What it does').fill('Work out your GPA');
  await ap.click('#dlg button[type=submit]');
  await ap.waitForFunction(() => /GPA calculator/.test(document.querySelector('#tools-list').innerText));
  assert.equal(await ap.locator('#dlg').isVisible(), false, 'the dialog closes after saving');
  await ap.screenshot({ path: path.join(SHOTS, 'admin.png'), fullPage: true });
  await ap.goto(base + '/links.html'); await ap.waitForSelector('#tools .link-card');
  assert.match(await text(ap, 'h1'), /^Links$/);
  assert.deepEqual((await ap.locator('#tools .link-card strong').allInnerTexts()), ['Class Cards', 'GPA calculator']);
  assert.equal(await ap.locator('#tools a.link-card').getAttribute('href'), 'https://gpa.example.test/');
  step('tools: added in Admin → Links & tools, shown in the Tools section of Links');

  // ---------------------------------------------------------------- two students
  const ann = await newUser('ann', { sub: 's1', email: 'ann@school.test', given_name: 'Ann', family_name: 'Lee' });
  const ben = await newUser('ben', { sub: 's2', email: 'ben@school.test', given_name: 'Ben', family_name: 'Ray' }, { viewport: { width: 390, height: 844 }, isMobile: true });
  await signIn(ann, 'schedule.html');
  assert.match(ann.page.url(), /schedule\.html$/);
  step('sign-in returned to the page the student wanted');
  const sp = ann.page;
  // one row per color block plus Advisory; Day A runs Yellow, Red, Pink, Green, Purple, Silver
  await sp.waitForSelector('#blocks [data-block="yellow"][data-field="name"]');
  assert.equal(await sp.locator('#blocks [data-field="name"]').count(), 9);
  const field = (block, f) => `#blocks [data-block="${block}"][data-field="${f}"]`;
  const fillBlock = async (block, name, teacher, room, lunch) => {
    await sp.fill(field(block, 'name'), name);
    if (teacher) await sp.fill(field(block, 'teacher'), teacher);
    if (room) await sp.fill(field(block, 'room'), room);
    if (lunch) await sp.selectOption(field(block, 'lunch'), lunch);
  };
  // the lunch picker is only on the Hour 4 blocks: Green (Day A) and Orange (Days B-D)
  assert.deepEqual(await sp.locator('#blocks [data-field="lunch"]').evaluateAll((els) => els.map((e) => e.dataset.block)), ['green', 'orange']);
  assert.deepEqual(await sp.locator(field('green', 'lunch') + ' option').evaluateAll((els) => els.map((e) => e.value)), ['', 'A', 'B', 'C']);
  assert.match(await text(sp, '#lunch-help'), /Green[\s\S]*Day A[\s\S]*Orange[\s\S]*Day B, Day C, Day D/);
  await fillBlock('yellow', 'English 10', 'Ms. Quill', '110');
  await fillBlock('red', 'Algebra II', 'Mr. Sum', '204');
  await fillBlock('pink', 'Chemistry', 'Dr. Mole', '305');
  await fillBlock('green', 'Spanish 2', 'Sra. Sol', '118', 'B');
  await fillBlock('orange', 'Health', 'Mr. Fit', '120', 'C');
  await sp.fill(field('purple', 'name'), '<img src=x onerror="window.__xss=1">');
  await sp.fill(field('advisory', 'teacher'), 'Erin Cuellar'); await sp.fill(field('advisory', 'room'), '119'); // no name: "Advisory"
  assert.match(await text(sp, '#save-state'), /Unsaved/);
  // the rotation grid follows what's typed: Pink is Hour 3 on Days A-C, Blue (unset) on Day D
  const gridRow = (hour) => sp.locator(`#rotation tbody tr:nth-child(${hour}) td`);
  assert.deepEqual((await gridRow(3).allInnerTexts()).map((t) => t.split('\n')[0]), ['Chemistry', 'Chemistry', 'Chemistry', 'Blue']);
  assert.match((await gridRow(4).allInnerTexts())[0], /Spanish 2[\s\S]*Green · B Lunch/);
  assert.match((await gridRow(4).allInnerTexts())[1], /Health[\s\S]*Orange · C Lunch/);
  await sp.click('#save-btn');
  await sp.waitForFunction(() => document.querySelector('#save-state').innerText === '');
  await sp.reload(); await sp.waitForSelector(field('yellow', 'name'));
  assert.equal(await sp.inputValue(field('pink', 'name')), 'Chemistry');
  assert.equal(await sp.inputValue(field('red', 'teacher')), 'Mr. Sum');
  assert.equal(await sp.inputValue(field('green', 'lunch')), 'B');
  assert.equal(await sp.inputValue(field('orange', 'lunch')), 'C');
  assert.deepEqual([await sp.inputValue(field('advisory', 'name')), await sp.inputValue(field('advisory', 'room'))], ['Advisory', '119']);
  assert.equal(await sp.inputValue(field('purple', 'name')), '<img src=x onerror="window.__xss=1">');
  assert.equal(await sp.evaluate(() => window.__xss), undefined, 'class names never execute as HTML');
  assert.equal(await sp.locator('#rotation img').count(), 0);
  // Clear all empties every block but saves nothing until Save
  await sp.click('#clear-btn');
  assert.equal(await sp.inputValue(field('pink', 'name')), '');
  assert.equal(await sp.inputValue(field('green', 'lunch')), '');
  assert.match(await text(sp, '#save-state'), /Unsaved/);
  await sp.reload(); await sp.waitForSelector(field('yellow', 'name'));
  assert.equal(await sp.inputValue(field('pink', 'name')), 'Chemistry');
  await sp.screenshot({ path: path.join(SHOTS, 'schedule.png'), fullPage: true });
  step('schedule: fill blocks + lunch, grid follows, save, reload persisted, clear all unsaved; HTML in a class name stays text');

  // dashboard with live status (Thu 10:00 AM = Hour 3)
  await sp.goto(base + '/index.html');
  await sp.waitForSelector('#setup-card:not([hidden])');
  assert.match(await text(sp, '#setup-card'), /Get set up[\s\S]*1 of 2 done[\s\S]*Add your classes[\s\S]*Add a friend/);
  assert.equal(await sp.locator('#setup-card li.done').count(), 1, 'classes are done');
  await sp.waitForSelector('#schedule-body tr.period-row.current');
  const status = await text(sp, '#status');
  step('dashboard now-card: ' + status.replace(/\n+/g, ' | '));
  assert.match(status, /Hour 3 · \d+ min left/);
  assert.match(status, /Chemistry \(Rm 305\)/);
  assert.match(status, /Next: Hour 4 \(\+ Lunch\) – Spanish 2 \(Rm 118\) at 10:56 AM/);
  assert.match(await text(sp, '#day-head'), /Thursday, October 1[\s\S]*Day A/);
  assert.match(await text(sp, '#schedule-body tr.current'), /Hour 3[\s\S]*9:44 AM – 10:51 AM[\s\S]*MTV & Announcements until 9:49 AM[\s\S]*Chemistry/);
  // Hour 4 on Day A is Green, so it shows Green's B Lunch time
  assert.match(await text(sp, '#schedule-body tr[data-hour="4"]'), /Spanish 2[\s\S]*Green[\s\S]*B Lunch 11:31 AM – 11:56 AM/);
  assert.equal(await sp.evaluate(() => window.__xss), undefined);
  await sp.screenshot({ path: path.join(SHOTS, 'dashboard-ann.png'), fullPage: true });
  // next school day: Fri 10/2 (Day B, Hour 4 = Orange, C Lunch) then skips the break to Thu 10/8 (Day C)
  await sp.click('button[aria-label="Next school day"]');
  assert.match(await text(sp, '#day-head'), /Friday, October 2[\s\S]*Day B/);
  assert.match(await text(sp, '#schedule-body tr[data-hour="4"]'), /Health[\s\S]*Orange[\s\S]*C Lunch 12:06 PM – 12:31 PM/);
  await sp.click('button[aria-label="Next school day"]');
  assert.match(await text(sp, '#day-head'), /Thursday, October 8[\s\S]*Day C/);
  await sp.click('button[aria-label="Next school day"]');
  assert.match(await text(sp, '#day-head'), /Friday, October 9[\s\S]*Early release/);
  assert.match(await text(sp, '#schedule-body tr[data-hour="4"]'), /Health[\s\S]*C Lunch 10:44 AM – 11:09 AM/); // early release lunch times
  assert.equal(await sp.locator('#status').isHidden(), true);
  await sp.click('button:has-text("Back to today")');
  assert.match(await text(sp, '#day-head'), /Thursday, October 1/);
  // two weeks at a glance: this week (Mon 9/28 - Fri 10/2) and next (fall break 10/5-7, early release 10/9)
  const weeks = await sp.locator('#weeks .wk-day').evaluateAll((els) => els.map((el) => { const c = el.cloneNode(true); c.querySelectorAll('.sr-only').forEach((x) => x.remove()); return c.textContent.replace(/\s+/g, ' ').trim(); }));
  assert.deepEqual(weeks, ['Mon 9/28 B', 'Tue 9/29 C', 'Wed 9/30 D Advisory', 'Thu 10/1 A', 'Fri 10/2 B',
    'Mon 10/5 – Fall break', 'Tue 10/6 – Fall break', 'Wed 10/7 – Fall break', 'Thu 10/8 C', 'Fri 10/9 D Early rel.']);
  assert.equal(await sp.locator('#weeks .wk-day.today').innerText().then((t) => t.split('\n')[0]), 'Thu 10/1');
  // each day's spoken name is what it shows, once: "Wed 9/30 Day D Advisory", not the date twice
  assert.equal(await sp.locator('#weeks button[aria-label]').count(), 0);
  assert.equal(await sp.getByRole('button', { name: 'Wed 9/30 Day D Advisory', exact: true }).count(), 1);
  assert.equal(await sp.getByRole('button', { name: 'Thu 10/1 Day A (today)', exact: true }).count(), 1);
  await sp.click('#weeks button:has-text("10/8")');
  assert.match(await text(sp, '#day-head'), /Thursday, October 8[\s\S]*Day C/);
  assert.equal(await sp.locator('#weeks .wk-day.viewing').count(), 1);
  await sp.click('button:has-text("Back to today")');
  await sp.click('button[aria-label="Previous school day"]'); // Wednesday = Advisory day
  assert.match(await text(sp, '#schedule-body tr[data-hour="advisory"]'), /Advisory[\s\S]*10:36 AM – 11:06 AM[\s\S]*Advisory · Rm 119[\s\S]*Erin Cuellar/);
  await sp.click('button:has-text("Back to today")');
  await sp.screenshot({ path: path.join(SHOTS, 'dashboard-weeks.png'), fullPage: true });
  step('day navigation skips the break; special schedule shown; advisory row; two-week calendar opens a day; back to today works');

  // ---------------------------------------------------------------- assignments: classmates' tests; Google Tasks "coming soon"
  await sp.goto(base + '/classwork.html'); await sp.waitForSelector('#class-card:not([hidden])');
  assert.equal(await sp.locator('#connect-card').isHidden(), true, 'Google Tasks stays out of the way while it is off');
  // my to-do list: add (Enter), check off, undo, edit
  assert.match(await text(sp, '#todos'), /Nothing yet/);
  assert.equal(await sp.inputValue('#td-due'), '2026-10-02', 'due the next school day unless you change it');
  await sp.fill('#td-title', 'Read ch. 4 <b>tonight</b>'); await sp.selectOption('#td-block', 'pink'); await sp.press('#td-title', 'Enter');
  await sp.waitForSelector('#todos .todo-row');
  assert.match(await text(sp, '#todos'), /Read ch\. 4 <b>tonight<\/b>[\s\S]*Due tomorrow · Chemistry/);
  assert.equal(await sp.locator('#todos b').count(), 0, 'typed HTML stays text');
  assert.equal(await sp.evaluate(() => document.activeElement.id), 'td-title', 'ready for the next one');
  await sp.fill('#td-title', 'Permission slip'); await sp.fill('#td-due', ''); await sp.click('#todo-form button[type=submit]');
  await sp.waitForSelector('#todos .todo-row >> nth=1');
  assert.equal(await text(sp, '#todo-count'), '2 to do');
  await sp.check('#todos .todo-row:has-text("Permission slip") input[type=checkbox]');
  await sp.waitForSelector('#todo-done:not([hidden])');
  assert.equal(await text(sp, '#todo-done-title'), 'Done (1)');
  await sp.click('#todo-done summary'); await sp.uncheck('#todos-done input[type=checkbox]');
  await sp.waitForFunction(() => document.querySelectorAll('#todos .todo-row').length === 2);
  await sp.click('#todos .todo-row:has-text("Permission slip") button:has-text("Delete")');
  await sp.waitForFunction(() => document.querySelectorAll('#todos .todo-row').length === 1);
  await sp.click('#class-add summary');
  await sp.selectOption('#ce-block', 'pink'); await sp.selectOption('#ce-kind', 'quiz');
  await sp.fill('#ce-title', 'Moles quiz'); await sp.fill('#ce-due', '2026-10-02');
  await sp.click('#class-form button[type=submit]');
  await sp.waitForSelector('#class-items .list-row:has-text("Moles quiz")');
  assert.match(await text(sp, '#class-items'), /Quiz[\s\S]*Moles quiz[\s\S]*Chemistry · Due tomorrow/);
  // fixed without deleting it: the person who added it edits it in place
  await sp.click('#class-items button:has-text("Edit")'); await sp.waitForSelector('dialog[open] form');
  await sp.locator('dialog[open] label:has-text("Title") input').fill('Moles quiz (ch. 4)');
  await sp.locator('dialog[open] label:has-text("Notes") textarea').fill('Calculators allowed');
  await sp.click('dialog[open] button[type=submit]');
  await sp.waitForSelector('#class-items .list-row:has-text("Moles quiz (ch. 4)")');
  assert.match(await text(sp, '#class-items'), /Calculators allowed/);
  assert.equal(await sp.locator('dialog[open]').count(), 0);
  // a classmate's test goes on my own list with one click, and shows once on Today
  await sp.click('#class-items button:has-text("Add to my list")');
  await sp.waitForSelector('#class-items :text("On my list ✓")');
  assert.match(await text(sp, '#todos'), /Quiz: Moles quiz \(ch\. 4\)[\s\S]*Due tomorrow · Chemistry/);
  assert.equal(await sp.locator('#study-card').isVisible(), true, 'study sessions still work');
  await sp.screenshot({ path: path.join(SHOTS, 'assignments.png'), fullPage: true });
  await sp.goto(base + '/index.html'); await sp.waitForSelector('#tasks-preview .list-row');
  assert.match(await text(sp, '#tasks-preview'), /Quiz[\s\S]*Moles quiz[\s\S]*Due tomorrow · Chemistry/);
  assert.equal(await sp.locator('#tasks-preview .list-row').count(), 2, 'the copied quiz is not listed twice');
  await sp.check('#tasks-preview .list-row:has-text("Read ch. 4") input[type=checkbox]'); // checked off right on Today
  await sp.waitForFunction(() => document.querySelectorAll('#tasks-preview .list-row').length === 1);
  assert.match(await text(sp, '#schedule-body tr[data-hour="3"]'), /Chemistry[\s\S]*Quiz Moles quiz \(ch\. 4\) · tomorrow/);
  step('assignments: my to-do list (add, check off, undo, delete; check off from Today); a classmate quiz shows on Assignments, Due soon and next to the class, and copies to my list');

  // ---------------------------------------------------------------- friends (Ben on a phone-sized screen)
  await sp.goto(base + '/friends.html'); await sp.waitForSelector('#my-code:not(:text("…"))');
  const annCode = (await text(sp, '#my-code')).replace('-', '');
  assert.match(annCode, /^[A-HJKMNP-Z2-9]{10}$/);
  await signIn(ben, `friends.html?code=${annCode}`);       // invite link flow: sign in, come back, confirm, send
  const bp = ben.page;
  await bp.waitForSelector('#confirm-box:not([hidden])');
  assert.match(await text(bp, '#confirm-box'), /Send a friend request to\s*Ann L\./);
  assert.doesNotMatch(bp.url(), /code=/, 'the code is removed from the address bar');
  await bp.click('#confirm-box button:has-text("Send request")');
  await bp.waitForFunction(() => /Ann L\.[\s\S]*Request sent/.test(document.querySelector('#requests').innerText));
  step('invite link: sign in -> confirm -> request sent');
  await sp.reload(); await sp.waitForSelector('#requests button:has-text("Accept")');
  assert.match(await text(sp, '#requests'), /Ben R\.\s*wants to be friends/);
  await sp.click('#requests button:has-text("Accept")');
  await sp.waitForFunction(() => /Ben R\./.test(document.querySelector('#friends').innerText));
  await sp.screenshot({ path: path.join(SHOTS, 'friends.png'), fullPage: true });
  // a wrong code gives a clear message, a malformed one too
  await sp.fill('#friend-code', 'AAAAA-AAAAA'); await sp.click('#find-form button');
  await sp.waitForSelector('#confirm-box.error');
  assert.match(await text(sp, '#confirm-box'), /No one has that code/);
  // Ben's Red block is Ann's Algebra (same class, different case), his Pink isn't, and he shares her B Lunch
  await bp.goto(base + '/schedule.html'); await bp.waitForSelector('#blocks [data-block="red"][data-field="name"]');
  await bp.fill('#blocks [data-block="red"][data-field="name"]', 'algebra ii');
  await bp.fill('#blocks [data-block="red"][data-field="teacher"]', 'Mr. Sum');
  await bp.fill('#blocks [data-block="pink"][data-field="name"]', 'Physics');
  await bp.fill('#blocks [data-block="pink"][data-field="room"]', '301');
  await bp.fill('#blocks [data-block="green"][data-field="name"]', 'Art');
  await bp.selectOption('#blocks [data-block="green"][data-field="lunch"]', 'B');
  await bp.click('#save-btn'); await bp.waitForFunction(() => document.querySelector('#save-state').innerText === '');
  await bp.goto(base + '/index.html'); await bp.waitForSelector('#schedule-body tr.current');
  assert.equal(await bp.locator('#friends-preview').count(), 0, 'no "friends right now" card');
  assert.match(await text(bp, '#schedule-body'), /Algebra/i);
  assert.doesNotMatch(await text(bp, 'main'), /Ann L\.|Chemistry|Rm 305/, 'nothing of a friend\'s schedule on Today');
  assert.match(await text(bp, '#schedule-body tr[data-hour="4"]'), /Art[\s\S]*B Lunch 11:31 AM – 11:56 AM/);
  assert.doesNotMatch(await text(bp, '#schedule-body'), /With |Lunch with/, 'no shared-class or lunch-buddy hints');
  await bp.goto(base + '/friends.html'); await bp.waitForSelector('#friends :text("Ann L.")');
  assert.doesNotMatch(await text(bp, '#friends'), /Chemistry|Rm 305|Lunch|Hour/, 'the friend list has no schedule');
  await bp.screenshot({ path: path.join(SHOTS, 'dashboard-ben-mobile.png'), fullPage: true });
  step('friends: accepted; a friend\'s classes, room and lunch are shown nowhere');

  // ---------------------------------------------------------------- events + XSS
  // posting is for admins and verified people by default: Ann can't until the admin verifies her
  const ep = ann.page;
  await ep.goto(base + '/events.html'); await ep.waitForSelector('#add-card:not([hidden])');
  assert.equal(await ep.locator('#add-card').getAttribute('open'), null, 'the form is tucked away until you want it');
  await ep.click('#add-card summary');
  // unverified: only private events for friends; no "Everyone" choice
  assert.equal(await ep.locator('#ev-visibility option[value="public"]').count(), 0);
  assert.match(await text(ep, '#post-note'), /admins, verified people/);
  await ap.goto(base + '/admin.html#people'); await ap.waitForSelector('#users .person-card');
  await ap.click('#users .person-card[aria-label^="Ann L."]');
  await ap.click('#dlg button[aria-label="Verify Ann L."]');
  await ap.waitForSelector('.toast:has-text("Ann L. can now post events")');
  await ap.keyboard.press('Escape');
  assert.match(await text(ap, '#users .person-card[aria-label^="Ann L."]'), /verified/);
  step('events: unverified student cannot post; admin verifies Ann');
  await ep.reload(); await ep.waitForSelector('#ev-visibility option[value="public"]', { state: 'attached' });
  await ep.click('#add-card summary');
  assert.equal(await ep.locator('#ev-limit').isHidden(), true, 'spots only with a sign-up list');
  await ep.selectOption('#ev-visibility', 'public');
  await ep.fill('#title', '<img src=x onerror="window.__xss2=1"> Pep rally');
  await ep.fill('#date', '2026-10-03'); await ep.fill('#time', '14:30'); await ep.fill('#description', '<script>window.__xss3=1</script>Gym');
  await ep.click('#event-form button[type=submit]');
  await ep.waitForSelector('#upcoming .list-row');
  assert.match(await text(ep, '#upcoming'), /Pep rally/);
  assert.match(await text(ep, '#upcoming'), /2:30 PM/);
  assert.match(await text(ep, '#upcoming'), /added by Ann L\./);
  await ep.screenshot({ path: path.join(SHOTS, 'events.png'), fullPage: true });
  assert.equal(await ep.evaluate(() => [window.__xss2, window.__xss3]).then((a) => a.join()), ',');
  assert.equal(await ep.locator('#upcoming img, #upcoming script').count(), 0);
  await bp.goto(base + '/events.html'); await bp.waitForSelector('#upcoming .list-row');
  assert.equal(await bp.locator('#upcoming button:has-text("Delete")').count(), 0, "students can't delete each other's events");
  assert.equal(await ep.locator('#upcoming button:has-text("Delete")').count(), 1);
  await ap.goto(base + '/events.html'); await ap.waitForSelector('#upcoming .list-row');
  assert.equal(await ap.locator('#upcoming button:has-text("Delete")').count(), 1, 'admins can delete any event');
  // the person who posted it changes it in place (others can't)
  assert.equal(await bp.locator('#upcoming button:has-text("Edit")').count(), 0);
  await ep.click('#upcoming button:has-text("Edit")'); await ep.waitForSelector('dialog[open] form');
  await ep.locator('dialog[open] label:has-text("Starts") input').fill('15:00');
  await ep.locator('dialog[open] label:has-text("Where") input').fill('Main gym');
  await ep.click('dialog[open] button[type=submit]');
  await ep.waitForSelector('#upcoming .list-row:has-text("3:00 PM")');
  assert.match(await text(ep, '#upcoming'), /Main gym/);
  assert.equal(await ep.locator('#upcoming img, #upcoming script').count(), 0);
  await ep.click('#upcoming button:has-text("Delete")');
  await ep.waitForFunction(() => /No upcoming events/.test(document.querySelector('#upcoming').innerText));
  step('events: HTML in titles/details stays text; delete rights are right');

  // ---------------------------------------------------------------- account: privacy, rename, delete
  await sp.goto(base + '/account.html'); await sp.waitForSelector('#name');
  await sp.fill('#name', 'Annie'); await sp.click('#profile-save');
  await sp.waitForFunction(() => (document.querySelector('.nav-me').getAttribute('aria-label') || '').includes('Annie')); // (the name itself shows on wide screens)
  assert.equal(await sp.locator('body > .tabbar').count(), 1, 'drawing the nav again replaces the tab bar');
  assert.match(await text(sp, '#hero'), /Annie/, 'the profile header follows the new name');
  assert.deepEqual(await sp.locator('#profile-tabs a').allInnerTexts(), ['Profile', 'My classes', 'Privacy', 'Notifications & calendar', 'Account']);
  await sp.click('#profile-tabs a:has-text("Privacy")');
  await sp.waitForSelector('#sec-privacy:not([hidden])');
  assert.equal(await sp.locator('#sec-profile').isHidden(), true, 'one section at a time');
  assert.equal(await sp.locator('#share, #share-default, #suggest-classes').count(), 0, 'no schedule-sharing controls');
  assert.equal(await sp.locator('#searchable').isChecked(), false, 'name search starts off for a new student');
  await sp.check('#searchable');
  await sp.waitForSelector('.toast:has-text("People can find you by name")');
  await bp.goto(base + '/friends.html'); await bp.waitForSelector('#friends :text("Annie")');
  await sp.click('#profile-tabs a:has-text("My classes")'); await sp.waitForURL(/schedule\.html/);
  assert.equal(await sp.locator('#profile-tabs a.active').innerText(), 'My classes');
  step('profile: sections (My classes is part of it); rename shows in the nav; no schedule sharing, name search starts off and can be turned on');

  // ---------------------------------------------------------------- calendar links: one calendar OR the parts, never both
  await sp.goto(base + '/account.html#alerts'); await sp.waitForSelector('#cal-body button');
  await sp.click('#cal-body button:has-text("Get my calendar links")');
  await sp.waitForSelector('#cal-body .cal-link-row[data-part="events"]');
  const calText = await text(sp, '#cal-body');
  assert.match(calText, /Option 1: one calendar with everything/);
  assert.match(calText, /Option 2: separate calendars instead.*but not together with option 1, or everything shows up twice/s);
  assert.match(calText, /downloads them and keeps a copy.*doesn't delete the copy/s, 'honest about what the calendar app keeps');
  assert.deepEqual(await sp.locator('#cal-body .cal-link-row').evaluateAll((rows) => rows.map((r) => r.dataset.part)), ['all', 'school', 'classes', 'events']);
  assert.match(await text(sp, '#cal-body .cal-link-row[data-part="classes"]'), /Tests, quizzes and assignments for your classes/, 'what each calendar holds, from the server');
  const gHref = await sp.getAttribute('#cal-body .cal-link-row[data-part="classes"] a:has-text("Google")', 'href');
  assert.match(gHref, /^https:\/\/calendar\.google\.com\/calendar\/r\?cid=http%3A%2F%2F127\.0\.0\.1%3A\d+%2Fcal%2F[0-9a-f]{48}-classes\.ics$/, 'Google gets the link itself, encoded');
  const feedRes = await sp.request.get(decodeURIComponent(gHref.split('cid=')[1]));
  assert.equal(feedRes.status(), 200);
  assert.deepEqual(require('./icscheck').checkIcs(await feedRes.text()), [], 'the classes calendar is valid iCalendar');
  await sp.goto(base + '/calendar.html'); await sp.waitForSelector('#google-cal');
  await sp.click('#google-cal'); await sp.waitForSelector('dialog[open] .cal-link-row[data-part="events"]');
  assert.match(await text(sp, 'dialog[open]'), /Option 2: .*not together with option 1/s);
  await sp.click('dialog[open] button[aria-label="Close"]');
  step('calendar links: one calendar or separate ones (not both), what each holds, Google link and a valid feed');

  // ---------------------------------------------------------------- a profile photo: shrunk in the page, approved by an admin
  await sp.goto(base + '/account.html'); await sp.waitForSelector('#photo-status');
  await sp.setInputFiles('#photo-file', path.join(R, 'public', 'app-icon-512.png'));
  // place it: zoom in, drag it a little, then use it
  await sp.waitForSelector('.crop-dialog[open] .crop-stage');
  await sp.locator('.crop-dialog input[type=range]').fill('1.5');
  const stage = await sp.locator('.crop-stage').boundingBox();
  await sp.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2); await sp.mouse.down();
  await sp.mouse.move(stage.x + stage.width / 2 + 30, stage.y + stage.height / 2 + 20, { steps: 4 }); await sp.mouse.up();
  await sp.click('.crop-dialog button:has-text("Use this photo")');
  await sp.waitForSelector('#photo-status:has-text("Waiting for an admin")');
  const pendingSrc = await sp.locator('#photo-status img').getAttribute('src');
  assert.match(pendingSrc, /^\/photos\/[0-9a-f]{32}\.jpg$/);
  const shrunk = await sp.evaluate(async (src) => { const b = await (await fetch(src)).blob(); const i = await createImageBitmap(b); return [b.type, i.width, i.height]; }, pendingSrc);
  assert.deepEqual(shrunk, ['image/jpeg', 256, 256], 'resized to a 256×256 JPEG before upload');
  await ap.goto(base + '/admin.html#review'); await ap.waitForSelector('#photo-queue .photo-item');
  await ap.click('#photo-queue button[aria-label="Approve Annie\'s photo"]');
  await ap.waitForSelector('.toast:has-text("Approved")');
  await bp.goto(base + '/friends.html'); await bp.waitForSelector('#friends img.avatar.photo');
  step('profile photo: placed and zoomed, uploaded (256×256), approved in Admin → Review, friends see it');

  // ---------------------------------------------------------------- feedback, answered in the app; the audit log
  await sp.goto(base + '/feedback.html'); await sp.waitForSelector('#feedback-form');
  await sp.click('.choice:has-text("An idea")'); // the tile is the choice
  assert.equal(await sp.locator('input[name="type"][value="idea"]').isChecked(), true);
  await sp.fill('#fb-message', 'Could Today show bus changes?');
  await sp.click('#feedback-form button[type=submit]');
  await sp.waitForSelector('#mine .feedback-item');
  assert.match(await text(sp, '#mine'), /An idea[\s\S]*Sent[\s\S]*Could Today show bus changes\?/);
  await ap.goto(base + '/admin.html#feedback'); await ap.waitForSelector('#fb-list .feedback-item');
  assert.match(await text(ap, '#count-feedback'), /^1$/);
  await ap.fill('#fb-list textarea', 'Good idea! We\'re on it.');
  await ap.click('#fb-list button:has-text("Send reply")');
  await ap.waitForSelector('.toast:has-text("Reply sent")');
  await sp.goto(base + '/index.html'); await sp.waitForSelector('#day-head .notice:has-text("We answered your feedback")');
  await sp.click('#day-head a[href="feedback.html"]');
  await sp.waitForSelector('#mine .reply');
  assert.match(await text(sp, '#mine .reply'), /Ada M\.[\s\S]*Good idea! We're on it\./);
  await ap.click('#tabs [data-tab="audit"]'); await ap.waitForSelector('#audit-rows tr');
  assert.match(await text(ap, '#audit-rows'), /Replied to feedback[\s\S]*Sent feedback/);
  await ap.fill('#audit-q', 'bus changes'); await ap.click('#audit-form button');
  await ap.waitForFunction(() => document.querySelectorAll('#audit-rows tr').length === 1);
  step('feedback: sent, answered in Admin, reply shown on Today and Feedback; audit log lists and searches it');
  await sp.screenshot({ path: path.join(SHOTS, 'account.png'), fullPage: true });

  // ---------------------------------------------------------------- backup + restore through the UI
  await ap.goto(base + '/admin.html#backup'); await ap.waitForSelector('#users .person-card', { state: 'attached' });
  assert.equal(await ap.locator('#users .person-card').count(), 3);
  const PASS = 'a long backup passphrase';
  await ap.fill('#backup-pass', PASS); await ap.fill('#backup-pass2', PASS);
  const [download] = await Promise.all([ap.waitForEvent('download'), ap.click('#backup-btn')]);
  const backupPath = path.join(SHOTS, 'backup.locked.json');
  await download.saveAs(backupPath);
  const locked = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
  assert.equal(locked.encrypted, true, 'the download is locked with the passphrase');
  assert.ok(!fs.readFileSync(backupPath, 'utf8').includes('@school.test'), 'nothing readable in the file');
  const backup = require('../src/backupcrypt').decryptBackup(locked, PASS);
  assert.equal(backup.users.length, 3);
  assert.equal(await ap.locator('#backup-tab').isVisible(), true, 'owners see the Backup tab');
  assert.ok(backup.users.every((u) => !('calendarToken' in u)), 'private calendar links left out by default');
  // a student leaves; the admin then restores the backup and gets them back
  const carl = await newUser('carl', { sub: 's3', email: 'carl@school.test', given_name: 'Carl', family_name: 'Fox' });
  await signIn(carl);
  await carl.page.goto(base + '/account.html#account'); await carl.page.waitForSelector('#sec-account:not([hidden])');
  await carl.page.fill('#confirm-delete', 'delete'); await carl.page.click('#delete-btn');
  await carl.page.waitForURL(/index\.html$/);
  assert.equal(Object.keys(ctx.app.state.users).length, 3);
  await ap.reload(); await ap.waitForSelector('#users .person-card', { state: 'attached' });
  await ap.setInputFiles('#restore-file', backupPath);
  assert.equal(await ap.locator('#restore-btn').isDisabled(), true);
  await ap.fill('#restore-confirm', 'RESTORE');
  await ap.fill('#restore-pass', PASS);
  await ap.click('#restore-btn');
  await ap.waitForSelector('.toast:has-text("Restored 3 people and 0 events")');
  await ap.waitForLoadState('load'); await ap.waitForSelector('#users .person-card', { state: 'attached' });   // the page reloads itself after a restore
  assert.equal(await ap.locator('#users .person-card').count(), 3);
  assert.equal(Object.keys(ctx.app.state.users).length, 3);
  step('backup downloaded; account deleted; restore through the UI brought everyone back');

  // ---------------------------------------------------------------- phones: no sideways scrolling anywhere
  const phone = await newUser('phone', { sub: 'a1', email: 'admin@school.test', given_name: 'Ada', family_name: 'Min' }, { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  await signIn(phone);
  for (const pg of ['index', 'schedule', 'classwork', 'lunch', 'events', 'calendar', 'groups', 'friends', 'links', 'account', 'admin', 'login', 'feedback', 'terms', 'about']) {
    await phone.page.goto(`${base}/${pg}.html`);
    await phone.page.waitForLoadState('networkidle');
    await phone.page.waitForTimeout(250);
    const w = await phone.page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, view: window.innerWidth }));
    if (w.scroll > w.view) {
      const culprit = await phone.page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1).slice(0, 4).map((e) => e.tagName + '.' + e.className + ' ' + Math.round(e.getBoundingClientRect().right)));
      problems.push(`[phone] ${pg}.html scrolls sideways (${w.scroll} > ${w.view}): ${culprit.join(', ')}`);
    }
    if (['index', 'schedule', 'classwork', 'groups', 'friends', 'admin'].includes(pg)) await phone.page.screenshot({ path: path.join(SHOTS, `phone-${pg}.png`), fullPage: true });
  }
  step('phone layout checked on every page');
  // phones get a tab bar at the bottom; "More" opens the other pages, Escape or a tap outside closes it
  const pp = phone.page;
  await pp.goto(base + '/index.html'); await pp.waitForSelector('.tabbar');
  assert.equal(await pp.locator('.nav-wide').isHidden(), true);
  assert.deepEqual(await pp.locator('.tabbar .tab').allInnerTexts(), ['Today', 'Assignments', 'Events', 'Friends', 'More']);
  assert.equal(await pp.locator('.tabbar a.active').innerText(), 'Today');
  await pp.click('.tabbar button.tab');
  assert.equal(await pp.locator('.tabbar button.tab').getAttribute('aria-expanded'), 'true');
  assert.deepEqual(await pp.locator('#more-sheet a, #more-sheet button').allInnerTexts(), ['Calendar', 'Groups', 'Lunch', 'Links', 'Profile & my classes', 'Feedback', 'Admin', 'Sign out']);
  await pp.keyboard.press('Escape');
  assert.equal(await pp.locator('#more-sheet').isHidden(), true);
  await pp.click('.tabbar button.tab'); await pp.click('#more-sheet a:has-text("Groups")');
  await pp.waitForURL(/groups\.html/);
  assert.match(await pp.locator('.tabbar button.tab').getAttribute('class'), /active/, 'More is lit on its pages');
  await pp.click('.tabbar button.tab'); await pp.click('#more-sheet a:has-text("Profile & my classes")'); await pp.waitForURL(/account\.html/);
  await pp.click('#profile-tabs a:has-text("My classes")'); await pp.waitForURL(/schedule\.html/);
  await pp.fill('#blocks [data-block="yellow"][data-field="room"]', '999');
  assert.equal(await pp.locator('#save-bar').evaluate((e) => getComputedStyle(e).position), 'sticky', 'Save stays in view with unsaved changes');
  step('phone: tab bar, More sheet (Escape closes, active page lit), profile → My classes, sticky Save');

  // ---------------------------------------------------------------- a teacher
  const tea = await newUser('teacher', { sub: 'teach-1', email: 'wienke@school.test', given_name: 'Jason', family_name: 'Wienke' });
  await signIn(tea, null, 'teacher');
  assert.deepEqual(await tea.page.locator('.nav-wide a').allInnerTexts(), ['Today', 'Lesson plans', 'Calendar', 'Groups']);
  // a new teacher account waits for an admin before it can write lesson plans
  await tea.page.goto(base + '/index.html'); await tea.page.waitForSelector('#day-head #teacher-waiting');
  assert.match(await text(tea.page, '#teacher-waiting'), /waiting for an MHS Today admin to approve it[\s\S]*The admins \(the people who run the site\) check[\s\S]*nothing else you need to do[\s\S]*Send the admins a note/, 'who approves and what happens next');
  assert.equal(await tea.page.locator('#setup-card').innerText().then((t) => /Write your first lesson plan/.test(t)), false, 'no plan step while waiting');
  await tea.page.goto(base + '/plans.html'); await tea.page.waitForSelector('#plans .notice:has-text("waiting for an MHS Today admin")');
  assert.equal(await tea.page.locator('.plan-day textarea, .plan-row textarea').count(), 0);
  assert.equal(await tea.page.locator('#plans a[href="schedule.html"]').count(), 1, 'meanwhile: add your classes');
  assert.equal(await tea.page.locator('#plan-head').isVisible(), false, 'no week to page through yet');
  await ap.goto(base + '/admin.html?fresh=1#overview'); await ap.waitForSelector('#queue .list-row:has-text("New teacher")'); // a real load (a new #hash alone wouldn't reload)
  await ap.click('#queue .list-row:has-text("New teacher") button:has-text("Approve")');
  await ap.waitForSelector('.toast:has-text("approved as a teacher")');
  step('teacher sign-up waits for approval; approved from Admin → Overview');
  await tea.page.goto(base + '/friends.html'); await tea.page.waitForURL(/index\.html/);
  await tea.page.waitForSelector('#teacher-approved'); // the moment they're approved, once
  assert.match(await text(tea.page, '#teacher-approved'), /You're approved as a teacher/);
  assert.equal(await tea.page.locator('#teacher-waiting').count(), 0);
  assert.match(await text(tea.page, '#setup-card'), /0 of 4 done[\s\S]*Add your classes[\s\S]*Write your first lesson plan[\s\S]*Tell your students[\s\S]*Ask them to put "Wienke"[\s\S]*Get your calendar link/);
  await tea.page.goto(base + '/schedule.html'); await tea.page.waitForSelector('[data-block="red"][data-field="name"]');
  assert.equal(await tea.page.locator('[data-field="teacher"], [data-field="room"], #import-card').count(), 0, 'class names only');
  await tea.page.fill('[data-block="red"][data-field="name"]', 'Machine Tool I');
  assert.match(await text(tea.page, '#classes-intro'), /Leave prep periods blank[\s\S]*Students see your lesson plans/);
  assert.equal(await tea.page.locator('#teacher-next').isVisible(), false, 'nothing to plan yet');
  await tea.page.click('#save-btn'); await tea.page.waitForSelector('.toast:has-text("Schedule saved")');
  await tea.page.waitForSelector('#teacher-next a[href="plans.html"]', { state: 'visible' }); // the way on to Lesson plans
  await tea.page.goto(base + '/index.html'); await tea.page.waitForSelector('#schedule-body tr');
  assert.match(await text(tea.page, '#schedule-body'), /Machine Tool I/);
  assert.equal(await tea.page.locator('#teacher-approved').count(), 0, 'said once');
  assert.match(await text(tea.page, '#setup-card'), /1 of 4 done/);
  assert.equal(await tea.page.locator('#friends-card').isVisible(), false);
  // a lesson plan for the first class that meets this week
  // (Days shows one day; ‹ › step a school day at a time)
  const dayOn = (label) => tea.page.locator(`.plan-day[aria-label="${label}"]`);
  const stepTo = async (label, btn = '#range-next') => {
    for (let i = 0; i < 12 && !(await dayOn(label).count()); i++) {
      const was = await text(tea.page, '#range-title');
      await tea.page.click(btn);
      await tea.page.waitForFunction((t) => document.querySelector('#range-title').textContent !== t && !/Loading/.test(document.querySelector('#plans').textContent), was);
    }
    await dayOn(label).waitFor();
  };
  await tea.page.goto(base + '/plans.html?view=week&day=2026-09-28'); await tea.page.waitForSelector('.plan-day textarea');
  assert.equal(await tea.page.locator('.plan-day').count(), 1, 'Days shows one day');
  assert.equal(await text(tea.page, '#range-title'), 'Monday, September 28');
  await tea.page.locator('.plan-day textarea').first().fill('Lathe safety quiz');
  await tea.page.waitForSelector('.plan-state:has-text("Saved")');
  assert.equal((await tea.page.evaluate(() => fetch('/api/plans').then((r) => r.json()))).length, 1);
  step('teacher: picked at sign-up; Today, Lesson plans and Groups only; classes without room or teacher; a lesson plan saved as they type');
  // who sees it: a student who typed the class name differently still gets the plan (same block, same teacher)
  const mo = await newUser('mo', { sub: 's-mt', email: 'mo@school.test', given_name: 'Mo', family_name: 'Tran' });
  await signIn(mo);
  await tea.page.reload(); await tea.page.waitForSelector('.plan-day textarea'); await tea.page.waitForLoadState('networkidle');
  assert.equal(await tea.page.locator('.reach-badge').count(), 0, 'no warning while no student has the class yet');
  assert.equal(await tea.page.locator('text=No students').count(), 0);
  await mo.page.evaluate(() => fetch('/api/classes', { method: 'PUT', headers: { 'X-Requested-With': 'mhs', 'Content-Type': 'application/json' }, body: JSON.stringify({ red: { name: 'Machine Tool 1', teacher: 'Mr. Wienke' } }) }));
  assert.equal((await mo.page.evaluate(() => fetch('/api/plans').then((r) => r.json()))).length, 1, 'the student sees the plan');
  await tea.page.reload(); await tea.page.waitForSelector('.reach-badge');
  assert.equal(await text(tea.page, '.reach-badge >> nth=0'), '1 student sees it');
  await tea.page.locator('.reach-badge').first().click();
  await tea.page.waitForSelector('.reach-panel');
  assert.equal(await tea.page.getAttribute('#tab-class', 'aria-selected'), 'true');
  assert.match(await text(tea.page, '.reach-panel'), /1 student has you for Red on MHS Today and sees these plans/);
  assert.match(await text(tea.page, '.reach-panel'), /1 student who sees these plans calls the class "Machine Tool 1"\. That's fine/, 'other spellings are listed');
  assert.match(await tea.page.locator('.plan-help').textContent(), /The class name only has to match when another teacher has your last name/, 'help: no "spelling never matters"');
  assert.match(await text(tea.page, '.reach-panel'), /Any student who lists you as the teacher of this color block[\s\S]*leave out student names, grades and other private details/, 'who can see it, and what not to write');
  // by class: one class day at a time; › goes to the next day Red meets; "Copy from last class" fills it
  const row = tea.page.locator('.plan-row:has(textarea)');
  assert.equal(await row.count(), 1, 'one class day on screen');
  assert.equal(await row.locator('textarea').inputValue(), 'Lathe safety quiz');
  assert.equal(await text(tea.page, '#range-title'), 'Monday, September 28');
  await tea.page.waitForSelector('.plan-lesson:has-text("Lesson 1")'); // numbered by itself
  await tea.page.click('#range-next'); // Tuesday is Day C (no Red): passed over
  await tea.page.waitForFunction(() => document.querySelector('#range-title').textContent === 'Wednesday, September 30');
  assert.match(tea.page.url(), /view=class&class=red&day=2026-09-30$/, 'the day is in the address');
  await row.locator('button:has-text("Copy from last class")').click();
  await tea.page.waitForFunction(() => document.querySelector('.plan-row textarea').value === 'Lathe safety quiz');
  await row.locator('.plan-state:has-text("Saved")').waitFor();
  assert.equal((await tea.page.evaluate(() => fetch('/api/plans').then((r) => r.json()))).length, 2);
  assert.equal(await row.locator('button:has-text("Copy from last class")').isVisible(), false, 'only offered for an empty box');
  await tea.page.waitForSelector('.plan-lesson:has-text("Lesson 2")');
  assert.match(await text(tea.page, '.plan-peeks'), /Last class · Mon, Sep 28\s*Lesson 1: Lathe safety quiz[\s\S]*Next class · Thu, Oct 1\s*No plan yet/);
  await tea.page.click('#range-prev');
  await tea.page.waitForFunction(() => document.querySelector('#range-title').textContent === 'Monday, September 28');
  await tea.page.click('#range-today'); // today (Thursday) has Red
  await tea.page.waitForFunction(() => document.querySelector('#range-title').textContent === 'Today · Thursday, October 1');
  await tea.page.reload(); await tea.page.waitForSelector('.plan-row textarea');
  await tea.page.screenshot({ path: path.join(SHOTS, 'plans-by-class.png'), fullPage: true });
  await tea.page.click('#tab-week'); await tea.page.waitForSelector('.plan-day textarea');
  await tea.page.screenshot({ path: path.join(SHOTS, 'plans-week.png'), fullPage: true });
  step('lesson plans: reach per class (by block and teacher, however the class is spelled), by-class view, copy from last class');
  // at a glance: how much of the week is planned and that it's saved; the day's schedule and the class's times
  assert.equal(await text(tea.page, '#plan-status'), '2 of 4 classes planned this week · All changes saved');
  const day = dayOn;
  assert.equal(await text(tea.page, '#range-title'), 'Today · Thursday, October 1');
  await stepTo('Wednesday, September 30', '#range-prev');
  assert.equal(await text(tea.page, '.plan-day[aria-label="Wednesday, September 30"] .day-kind'), 'Advisory');
  assert.match(await text(tea.page, '.plan-day[aria-label="Wednesday, September 30"] .pd-kind'), /^Day D Advisory$/, 'not "Day DAdvisory"');
  assert.match(await text(tea.page, '.plan-day[aria-label="Wednesday, September 30"]'), /8:32 AM – 9:29 AM/, 'Hour 2 on the advisory schedule');
  await stepTo('Monday, September 28', '#range-prev');
  assert.equal(await day('Monday, September 28').locator('.plan-state').first().innerText(), 'Saved');
  // Student view: exactly what students get, no boxes
  await tea.page.click('#preview-btn');
  assert.equal(await tea.page.getAttribute('#preview-btn', 'aria-pressed'), 'true');
  assert.equal(await tea.page.locator('.plan-day textarea').count(), 0);
  assert.equal(await day('Monday, September 28').locator('.plan-preview .plan-line').innerText(), 'In class: Lathe safety quiz');
  assert.equal(await day('Monday, September 28').locator('.pv-cal-title').innerText(), 'Plan · Machine Tool I, Hour 2: Lathe safety quiz', "the calendar entry's title");
  await stepTo('Thursday, October 1');
  assert.match(await day('Thursday, October 1').locator('.plan-preview').innerText(), /No plan/);
  assert.equal(await tea.page.locator('#copy-week').isVisible(), false);
  await tea.page.screenshot({ path: path.join(SHOTS, 'plans-student-view.png'), fullPage: true });
  await tea.page.click('#preview-btn'); await tea.page.waitForSelector('.plan-day textarea');
  // the rest of a plan: goal, homework, quiz, links (https only); students see them; print; undo
  {
    const thu = tea.page.locator('.plan-day[aria-label="Thursday, October 1"] .plan-box').first();
    await thu.locator('textarea').fill('Review for the quiz');
    await thu.locator('button[aria-expanded]').click();
    await thu.locator('input[aria-label$="goal"]').fill('Know the lathe parts');
    await thu.locator('input[aria-label$="homework"]').fill('Study the diagram');
    await thu.locator('select').selectOption('quiz');
    await thu.locator('input[aria-label$="link 1 address"]').fill('http://insecure.example.com/x');
    await tea.page.locator('.plan-day[aria-label="Thursday, October 1"] .plan-state:has-text("Not saved")').waitFor();
    assert.match(await text(tea.page, '.plan-day[aria-label="Thursday, October 1"] .plan-state'), /https/, 'an http link is refused, in words');
    await thu.locator('input[aria-label$="link 1 address"]').fill('https://example.com/lathe');
    await thu.locator('input[aria-label$="link 1 name"]').fill('Lathe diagram');
    await tea.page.locator('.plan-day[aria-label="Thursday, October 1"] .plan-state:has-text("Saved ✓")').waitFor();
    { const i = problems.findIndex((x) => /status of 400/.test(x)); assert.ok(i >= 0, 'the refused link was a 400'); problems.splice(i, 1); } // expected: the http link above
    const got = (await tea.page.evaluate(() => fetch('/api/plans?from=2026-10-01&to=2026-10-01').then((r) => r.json())))[0];
    assert.deepEqual([got.objective, got.homework, got.assess, got.links[0].url], ['Know the lathe parts', 'Study the diagram', 'quiz', 'https://example.com/lathe']);
    await tea.page.click('#preview-btn');
    const pv = tea.page.locator('.plan-day[aria-label="Thursday, October 1"] .plan-preview');
    assert.match(await pv.innerText(), /Quiz today[\s\S]*Goal: Know the lathe parts[\s\S]*Review for the quiz[\s\S]*Homework: Study the diagram[\s\S]*Lathe diagram/);
    assert.equal(await pv.locator('a[href="https://example.com/lathe"][rel="noopener noreferrer"]').count(), 1, 'links open safely');
    assert.match(await pv.locator('.pv-cal-title').innerText(), /Hour \d: Quiz · Know the lathe parts$/);
    await tea.page.click('#preview-btn'); await tea.page.waitForSelector('.plan-day textarea');
    // Print builds a class-by-day table for the week
    await tea.page.evaluate(() => { window.print = () => { window.__printed = true; }; });
    await tea.page.click('#print-btn');
    await tea.page.waitForFunction(() => window.__printed);
    assert.match(await text(tea.page, '#print-area .print-grid'), /Machine Tool I[\s\S]*Quiz today[\s\S]*Know the lathe parts/);
    // Clear removes it, and Undo puts it back
    await tea.page.locator('.plan-day[aria-label="Thursday, October 1"] .plan-actions button:has-text("Clear")').click();
    await tea.page.locator('.plan-day[aria-label="Thursday, October 1"] .plan-state button:has-text("Undo")').click();
    await tea.page.locator('.plan-day[aria-label="Thursday, October 1"] .plan-state:has-text("Saved ✓")').waitFor();
    assert.equal((await tea.page.evaluate(() => fetch('/api/plans?from=2026-10-01&to=2026-10-01').then((r) => r.json())))[0].assess, 'quiz', 'undo brought the whole plan back');
    await tea.page.evaluate(() => fetch('/api/plans/bulk', { method: 'POST', headers: { 'X-Requested-With': 'mhs', 'Content-Type': 'application/json' }, body: JSON.stringify({ plans: [{ block: 'red', date: '2026-10-01', text: '' }] }) }));
    step('lesson plans: goal, homework, quiz and https links; students see them; print week; undo');
  }
  // the week grid is the main view: tap a cell for the pop-up; steps, templates; Google shown only when on
  {
    await tea.page.goto(base + '/plans.html?view=grid'); await tea.page.waitForSelector('.pb-grid .pb-cell');
    assert.equal(await tea.page.getAttribute('#tab-grid', 'aria-selected'), 'true', 'the grid is the default');
    assert.equal(await tea.page.locator('#plan-menu').isVisible(), true);
    // an empty box: "+ Add plan" types right in the box, "Full editor" opens the whole plan
    const openEd = async (k) => {
      const c = tea.page.locator(`.pb-cell[data-k="${k}"]`);
      if (await c.locator('.pb-edit').count()) await c.locator('.pb-edit').click();
      else { await c.locator('.pb-add').click(); await c.locator('.pb-quick button:has-text("Full editor")').click(); }
      await tea.page.waitForSelector('dialog.plan-sheet[open] textarea');
    };
    const cell = tea.page.locator('.pb-cell[data-k="2026-10-01|red"]');
    assert.match(await cell.innerText(), /Add plan/);
    await openEd('2026-10-01|red');
    const sheet = tea.page.locator('dialog.plan-sheet[open]');
    await sheet.locator('textarea').fill('Grid plan');
    await sheet.locator('.plan-state:has-text("Saved ✓")').waitFor();
    await sheet.locator('button:has-text("+ Add a step")').click();
    await sheet.locator('input[aria-label$="step 1"]').fill('Warm up');
    await sheet.locator('button:has-text("+ Add a step")').click();
    await sheet.locator('input[aria-label$="step 2"]').fill('Practice');
    await sheet.locator('button[aria-label="Move step 2 up"]').click();
    await sheet.locator('.plan-state:has-text("Saved ✓")').waitFor();
    assert.deepEqual((await tea.page.evaluate(() => fetch('/api/plans?from=2026-10-01&to=2026-10-01').then((r) => r.json())))[0].agenda, ['Practice', 'Warm up'], 'steps reorder');
    assert.match(await sheet.locator('.plan-sheet-preview').innerText(), /1\. Practice|Practice/, 'students see the steps');
    assert.equal(await sheet.locator('.plan-google').count(), 0, 'no Google buttons while integrations are off');
    // save it as a template, then use it on a later day
    await sheet.locator('summary:has-text("More")').click();
    await sheet.locator('input[aria-label="Name for this template"]').fill('Practice day');
    await sheet.locator('button:has-text("Save as template")').click();
    await tea.page.waitForFunction(() => document.querySelector('dialog.plan-sheet select option[value]:not([value=""])'));
    await sheet.locator('button:has-text("Done")').first().click();
    await tea.page.waitForFunction(() => !document.querySelector('dialog'));
    await tea.page.waitForSelector('.pb-cell[data-k="2026-10-01|red"] .pb-box');
    assert.match(await tea.page.locator('.pb-cell[data-k="2026-10-01|red"]').innerText(), /Grid plan/, 'the box shows the plan');
    await openEd('2026-10-02|red');
    await tea.page.locator('dialog.plan-sheet[open] summary:has-text("More")').click();
    await tea.page.locator('dialog.plan-sheet[open] select[aria-label="Use a template"]').selectOption({ label: 'Practice day' });
    await tea.page.locator('dialog.plan-sheet[open] .plan-state:has-text("Saved ✓")').waitFor();
    assert.equal(await tea.page.locator('dialog.plan-sheet[open] textarea').first().inputValue(), 'Grid plan');
    await tea.page.screenshot({ path: path.join(SHOTS, 'plans-sheet.png') });
    await tea.page.locator('dialog.plan-sheet[open] button:has-text("Done")').first().click();
    await tea.page.waitForFunction(() => !document.querySelector('dialog'));
    await tea.page.screenshot({ path: path.join(SHOTS, 'plans-grid.png'), fullPage: true });
    // Google buttons appear only when the flag is on and a part is turned on (a stand-in for the server's answer)
    const calls = [];
    await tea.page.route('**/api/integrations', (r) => r.fulfill({ json: { enabled: true, connected: true, features: [{ id: 'calendar', on: true }, { id: 'tasks', on: true }] } }));
    await tea.page.route('**/api/integrations/google/**', (r) => { calls.push(`${r.request().method()} ${new URL(r.request().url()).pathname} ${r.request().postData() || ''}`); r.fulfill({ json: { added: 1, skipped: 0, kind: 'announcement', state: 'DRAFT', created: 0, updated: 1 } }); });
    await tea.page.reload(); await tea.page.waitForSelector('.pb-grid .pb-cell');
    await openEd('2026-10-01|red');
    await tea.page.locator('dialog.plan-sheet[open] summary:has-text("More")').click();
    assert.deepEqual(await tea.page.locator('dialog.plan-sheet[open] .plan-google button').allInnerTexts(), ['Send to Google Calendar', 'Add homework to Google Tasks']);
    await tea.page.locator('dialog.plan-sheet[open] button:has-text("Send to Google Calendar")').click();
    await tea.page.waitForFunction(() => /Sent to your Google Calendar/.test(document.body.innerText));
    assert.ok(calls.some((c) => /calendar\/sync/.test(c)), 'synced the calendar');
    await tea.page.unroute('**/api/integrations'); await tea.page.unroute('**/api/integrations/google/**');
    await tea.page.keyboard.press('Escape');
    await tea.page.waitForFunction(() => !document.querySelector('dialog'));
    await tea.page.evaluate(() => fetch('/api/plans/bulk', { method: 'POST', headers: { 'X-Requested-With': 'mhs', 'Content-Type': 'application/json' }, body: JSON.stringify({ plans: [{ block: 'red', date: '2026-10-01', text: '' }, { block: 'red', date: '2026-10-02', text: '' }] }) }));
    await tea.page.goto(base + '/plans.html?view=week'); await tea.page.waitForSelector('.plan-day textarea'); // the days view for the steps below
    step('lesson plans: week grid, pop-up editor, steps reorder, day templates; Google buttons only when on');
  }
  // a plan for a day the class doesn't meet (Tue: Day C has no Red): said plainly, and can be removed
  const put = (u, url, body) => u.page.evaluate(([x, b]) => fetch(x, { method: 'PUT', headers: { 'X-Requested-With': 'mhs', 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json()), [url, body]);
  await put(tea, '/api/plans', { block: 'red', date: '2026-09-29', text: 'Stray plan' });
  await tea.page.goto(base + '/plans.html?view=week&day=2026-09-29'); await tea.page.waitForSelector('.plan-day .plan-unseen');
  assert.match(await text(tea.page, '.plan-day[aria-label="Tuesday, September 29"] .plan-unseen'), /Students won't see your Machine Tool I plan for Tue, Sep 29: the class doesn't meet that day \(the school calendar changed\)/);
  assert.match(await text(tea.page, '#plan-status'), /1 plan students won't see \(the calendar changed; the Week view shows where\)/, 'said at the top too');
  assert.equal((await mo.page.evaluate(() => fetch('/api/plans?from=2026-09-29&to=2026-09-29').then((r) => r.json()))).length, 0, 'and indeed the student does not get it');
  await tea.page.click('.plan-day[aria-label="Tuesday, September 29"] .plan-unseen button:has-text("Remove it")');
  await tea.page.waitForFunction(() => !document.querySelector('.plan-unseen'));
  // By class too, with "Move to next class": the next meeting without a plan (Thu Oct 1)
  await put(tea, '/api/plans', { block: 'red', date: '2026-09-29', text: 'Stray plan' });
  await tea.page.goto(base + '/plans.html?view=class&class=red&day=2026-09-30'); await tea.page.waitForSelector('.plan-rows .plan-unseen'); // (said on the class day after it)
  await tea.page.click('.plan-unseen button:has-text("Move to next class (Thu, Oct 1)")');
  await tea.page.waitForFunction(() => !document.querySelector('.plan-unseen'));
  const moved = await tea.page.evaluate(() => fetch('/api/plans?from=2026-09-29&to=2026-10-01').then((r) => r.json()));
  assert.deepEqual(moved.filter((x) => x.text === 'Stray plan').map((x) => x.date), ['2026-10-01'], 'moved, not copied');
  await put(tea, '/api/plans', { block: 'red', date: '2026-10-01', text: '' });
  await tea.page.goto(base + '/plans.html?view=week'); await tea.page.waitForSelector('.plan-day textarea');
  // next week (a break, then early release): "Copy last week" fills the empty boxes, class by class
  await stepTo('Friday, October 2');
  await tea.page.click('#range-next'); // › passes over the weekend and the break
  await tea.page.waitForFunction(() => !/October 2/.test(document.querySelector('#range-title').textContent));
  assert.notEqual(await text(tea.page, '#range-title'), 'Monday, October 5', 'a day off is passed over');
  await tea.page.goto(base + '/plans.html?view=week&day=2026-10-05'); await tea.page.waitForSelector('.plan-day');
  assert.match(await text(tea.page, '.plan-day[aria-label="Monday, October 5"]'), /No school: Fall break/, 'a link to a day off still opens it');
  await stepTo('Friday, October 9'); await tea.page.waitForSelector('.plan-day[aria-label="Friday, October 9"] textarea');
  assert.equal(await text(tea.page, '.plan-day[aria-label="Friday, October 9"] .day-kind'), 'Early release');
  assert.match(await text(tea.page, '.plan-day[aria-label="Friday, October 9"]'), /every class is shorter[\s\S]*8:18 AM – 9:01 AM/);
  await tea.page.click('#copy-week');
  await tea.page.waitForFunction(() => document.querySelector('.plan-day[aria-label="Friday, October 9"] textarea').value === 'Lathe safety quiz');
  await tea.page.waitForFunction(() => /^1 of 1 classes planned this week · All changes saved$/.test(document.querySelector('#plan-status').textContent));
  assert.equal((await tea.page.evaluate(() => fetch('/api/plans').then((r) => r.json()))).length, 3);
  // why some students don't see it: one put the class in another color
  await mo.page.evaluate(() => fetch('/api/classes', { method: 'PUT', headers: { 'X-Requested-With': 'mhs', 'Content-Type': 'application/json' }, body: JSON.stringify({ red: { name: 'Machine Tool 1', teacher: 'Mr. Wienke' }, blue: { name: 'Machine Tool I', teacher: 'Wienke' } }) }));
  await tea.page.goto(base + '/plans.html?view=class&class=red'); await tea.page.waitForSelector('.reach-panel');
  assert.match(await text(tea.page, '.reach-panel'), /1 student has Machine Tool I with you in Blue, not Red, so they don't see these plans/);
  step('lesson plans: planned/saved status, day schedules and times, Student view, Copy last week, wrong-color hint');
  // a club asks the teacher to be its advisor: Today says so and leads to the invitation
  const call = (u, method, url, body) => u.page.evaluate(([m, x, b]) => fetch(x, { method: m, headers: { 'X-Requested-With': 'mhs', 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json()), [method, url, body]);
  const teaId = (await call(tea, 'GET', '/api/me')).user.id;
  const club = await call(mo, 'POST', '/api/groups', { name: 'Lathe Club', kind: 'club', joinPolicy: 'open' });
  await call(admin, 'PUT', `/api/admin/groups/${club.id}`, { approved: true });
  await call(mo, 'POST', `/api/groups/${club.id}/advisor-invites`, { id: teaId });
  await tea.page.goto(base + '/index.html'); await tea.page.waitForSelector('#advisor-invites');
  assert.match(await text(tea.page, '#advisor-invites'), /Lathe Club asked you to be its advisor/);
  await tea.page.click('#advisor-invites a'); await tea.page.waitForURL(/groups\.html/);
  await tea.page.click('.list-row:has-text("Lathe Club") button:has-text("Be the advisor"), button:has-text("Be the advisor")');
  await tea.page.waitForSelector('.toast:has-text("You\'re the advisor of Lathe Club")');
  await tea.page.goto(base + '/index.html'); await tea.page.waitForSelector('#schedule-body tr');
  assert.equal(await tea.page.locator('#advisor-invites').count(), 0, 'gone once accepted');
  step('teacher: an advisor invitation shows on Today and is accepted from Groups');
  // a calendar of their own: their plans, their groups, days off (not the students' kinds)
  await tea.page.goto(base + '/calendar.html'); await tea.page.waitForSelector('.cal-cell');
  assert.match(tea.page.url(), /calendar\.html$/, 'teachers stay on the Calendar page');
  assert.deepEqual(await tea.page.locator('#cal-filters button').allInnerTexts(), ['My lesson plans', 'My groups', 'Days off']);
  assert.match(await text(tea.page, '#cal-grid'), /Plan · Machine Tool I, Hour 2: Lathe safety quiz/);
  assert.match(await text(tea.page, '#cal-intro'), /Your lesson plans, the events of the groups you advise/);
  step('teacher: Calendar page with their own plans, groups and days off');
  // the teacher's advisory gets a plan box on advisory days, and their advisory students see it
  await call(tea, 'PUT', '/api/classes', { red: { name: 'Machine Tool I' }, advisory: { name: 'Advisory' } });
  await tea.page.goto(base + '/plans.html?view=week&date=2026-09-30');
  const advBox = tea.page.locator('.plan-day[aria-label="Wednesday, September 30"] textarea[aria-label^="Advisory"]');
  await advBox.waitFor();
  assert.match(await text(tea.page, '.plan-day[aria-label="Wednesday, September 30"]'), /Hour 2 · Machine Tool I[\s\S]*Advisory[\s\S]*10:36 AM – 11:06 AM/, 'in time order, with its time');
  await advBox.fill('College application talk');
  await tea.page.locator('.plan-day[aria-label="Wednesday, September 30"] .plan-state:has-text("Saved ✓")').last().waitFor();
  await stepTo('Thursday, October 1');
  assert.equal(await tea.page.locator('.plan-day[aria-label="Thursday, October 1"] textarea[aria-label^="Advisory"]').count(), 0, 'only on advisory days');
  await call(mo, 'PUT', '/api/classes', { red: { name: 'Machine Tool 1', teacher: 'Mr. Wienke' }, advisory: { name: 'Advisory', teacher: 'Wienke' } });
  assert.ok((await call(mo, 'GET', '/api/plans?from=2026-09-28&to=2026-10-02')).some((x) => x.block === 'advisory' && x.text === 'College application talk'), 'the advisory student sees it');
  step('teacher: Advisory planned on advisory days, seen by their advisory students');
  // a brand-new class: once its first plan saves, the next empty box offers "Copy from last class" (no reload)
  await call(tea, 'PUT', '/api/classes', { red: { name: 'Machine Tool I' }, pink: { name: 'Welding' }, advisory: { name: 'Advisory' } });
  await tea.page.goto(base + '/plans.html?view=week&date=2026-10-14');
  const weld = (day) => tea.page.locator(`.plan-day[aria-label="${day}"] .pd-class:has(textarea[aria-label^="Hour 3 · Welding"])`);
  await stepTo('Thursday, October 15');
  await weld('Thursday, October 15').locator('textarea').waitFor();
  assert.equal(await weld('Thursday, October 15').locator('button:has-text("Copy from last class")').isVisible(), false, 'nothing to copy yet');
  await stepTo('Wednesday, October 14', '#range-prev');
  await weld('Wednesday, October 14').locator('textarea').fill('Torch safety');
  await weld('Wednesday, October 14').locator('.plan-state:has-text("Saved ✓")').waitFor();
  await stepTo('Thursday, October 15');
  await weld('Thursday, October 15').locator('button:has-text("Copy from last class")').waitFor({ state: 'visible' });
  step('lesson plans: "Copy from last class" shows up on later boxes as soon as an earlier plan saves');
  // phone: the reach badge and the plan links are big enough to tap, and the links are small text
  await tea.page.setViewportSize({ width: 390, height: 844 });
  await tea.page.goto(base + '/plans.html?view=week'); await tea.page.waitForSelector('.reach-badge');
  assert.ok((await tea.page.locator('.reach-badge').first().boundingBox()).height >= 24, 'reach badge at least 24 px tall');
  await tea.page.goto(base + '/plans.html?view=week&day=2026-10-14'); await tea.page.waitForSelector('.plan-day[aria-label="Wednesday, October 14"] textarea');
  const copyLink = tea.page.locator('.plan-day[aria-label="Wednesday, October 14"] button:has-text("Copy from last class")').first();
  assert.ok((await copyLink.boundingBox()).height >= 24);
  assert.equal(await copyLink.evaluate((el) => getComputedStyle(el).fontSize), '14px');
  await tea.page.setViewportSize({ width: 1100, height: 900 });
  // calendar links: turning them off asks first
  await tea.page.goto(base + '/account.html#alerts'); await tea.page.click('#cal-body button:has-text("Get my calendar links")');
  const asked = [];
  tea.page.on('dialog', (d) => asked.push(d.message()));
  await tea.page.click('#cal-body button:has-text("Turn off")');
  await tea.page.waitForSelector('#cal-body button:has-text("Get my calendar links")');
  assert.ok(asked.some((m) => /Turn off your calendar links\?/.test(m)), 'Turn off asks first');
  step('teacher on a phone: 24 px reach badge and plan links; Turn off calendar links asks first');
  // a second Wienke: class names must now match; the one-click rename says plainly what it does
  const amy = await newUser('amy', { sub: 'teach-2', email: 'awienke@school.test', given_name: 'Amy', family_name: 'Wienke' });
  await signIn(amy, null, 'teacher');
  await call(admin, 'PUT', `/api/admin/users/${(await call(amy, 'GET', '/api/me')).user.id}`, { teacherApproved: true });
  await call(amy, 'PUT', '/api/classes', { red: { name: 'Art' }, advisory: { name: 'Advisory' } });
  await tea.page.goto(base + '/plans.html?view=class&class=red'); await tea.page.waitForSelector('.reach-panel');
  assert.match(await text(tea.page, '.reach-panel'), /Another teacher on MHS Today is also named Wienke[\s\S]*1 student with Wienke for Red calls it "Machine Tool 1"/);
  await tea.page.click('.reach-panel button:has-text("Rename my class to")');
  await tea.page.waitForFunction(() => /Machine Tool 1/.test(document.querySelector('.plan-class-btn.on').textContent));
  assert.ok(asked.some((m) => /The student who calls it "Machine Tool 1" will then see your plans/.test(m)), 'one student: "calls"');
  assert.match(await text(tea.page, '.reach-panel'), /1 student has you for Red on MHS Today and sees these plans/);
  // both Wienkes have an "Advisory": a student who lists just "Wienke" gets neither's plans, and the teacher is told why
  assert.deepEqual(await call(mo, 'GET', '/api/plans?from=2026-09-28&to=2026-10-02').then((l) => l.filter((x) => x.block === 'advisory')), [], 'which Wienke? no advisory plan');
  await tea.page.goto(base + '/plans.html?view=class&class=advisory'); await tea.page.waitForSelector('.reach-panel');
  assert.match(await text(tea.page, '.reach-panel'), /1 student lists "Wienke" for Advisory but doesn't get these plans[\s\S]*"Jason Wienke" or "J\. Wienke"/);
  await call(mo, 'PUT', '/api/classes', { red: { name: 'Machine Tool 1', teacher: 'Mr. Wienke' }, advisory: { name: 'Advisory', teacher: 'J. Wienke' } });
  assert.equal((await call(mo, 'GET', '/api/plans?from=2026-09-28&to=2026-10-02')).filter((x) => x.block === 'advisory').length, 1, '"J. Wienke": his again');
  step('lesson plans: shared last name, one-click rename with a clear confirm; advisories told apart by first name');

  // ---------------------------------------------------------------- look & feel: dark mode + keyboard
  const dark = await newUser('dark', { sub: 's1', email: 'ann@school.test', given_name: 'Ann', family_name: 'Lee' }, { colorScheme: 'dark' });
  await signIn(dark);
  await dark.page.goto(base + '/index.html'); await dark.page.waitForSelector('#schedule-body tr.current');
  await dark.page.screenshot({ path: path.join(SHOTS, 'dashboard-dark.png'), fullPage: true });
  // ---------------------------------------------------------------- Simple mode: its own page to bookmark or embed
  await sp.goto(base + '/index.html'); await sp.click('a.simple-open-btn'); await sp.waitForURL(/\/simple$/);
  await sp.waitForFunction(() => /Chemistry/.test(document.querySelector('#sm-title').textContent));
  const secsLeft = () => sp.evaluate(() => { const [m, s] = document.querySelector('#sm-left-num').textContent.split(':').map(Number); return m * 60 + s; });
  const s1 = await secsLeft(); await sp.waitForTimeout(2100); const s2 = await secsLeft();
  assert.ok(s1 - s2 === 2 || s1 - s2 === 3, `the countdown goes down once a second (${s1} -> ${s2})`);
  assert.equal(await sp.locator('#sm-next').isVisible(), false, 'what is next only when asked for');
  await sp.click('#sm-options-btn'); await sp.check('#opt-next'); await sp.check('#opt-schedule');
  assert.match(sp.url(), /\/simple\?next=1&schedule=1$/);
  assert.match(await text(sp, '#sm-next'), /^Next: Hour 4/);
  assert.match(await text(sp, '#sm-schedule li.now'), /Chemistry/);
  assert.ok(await sp.locator('#sm-schedule li.done').count() >= 2, 'earlier blocks are dimmed');
  await sp.screenshot({ path: path.join(SHOTS, 'simple-options.png') });
  // customizing: theme, color, size, heading, seconds, 24-hour clock, minutes only; all in the address and remembered
  await sp.selectOption('#opt-theme', 'light'); await sp.selectOption('#opt-accent', 'green'); await sp.selectOption('#opt-size', 'large');
  await sp.fill('#opt-heading', 'Room 214 <b>Mr. Lee</b>');
  await sp.check('#opt-seconds'); await sp.check('#opt-h24'); await sp.check('#opt-minutes'); await sp.uncheck('#opt-date');
  const q = new URL(sp.url()).searchParams;
  assert.deepEqual(Object.fromEntries(q), { next: '1', schedule: '1', date: '0', seconds: '1', '24h': '1', minutes: '1', theme: 'light', accent: 'green', size: 'large', heading: 'Room 214 <b>Mr. Lee</b>' });
  await sp.waitForFunction(() => /^\d{1,2}:\d{2}:\d{2}$/.test(document.querySelector('#sm-hm').textContent));
  assert.equal(await text(sp, '#sm-ampm'), '');
  assert.match(await text(sp, '#sm-left-num'), /^\d+ min$/);
  assert.equal(await text(sp, '#sm-heading'), 'Room 214 <b>Mr. Lee</b>', 'the heading is plain text');
  assert.equal(await sp.locator('#sm-heading b').count(), 0);
  assert.equal(await sp.locator('#sm-date').isVisible(), false);
  assert.match(await text(sp, '#sm-schedule li.now'), /^9:44 – 10:51/);
  assert.equal(await sp.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(244, 246, 251)');
  assert.equal(await sp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await sp.click('#sm-options-btn'); await sp.screenshot({ path: path.join(SHOTS, 'simple-custom.png') });
  await sp.goto(base + '/simple'); await sp.waitForFunction(() => document.querySelector('#sm-heading').textContent === 'Room 214 <b>Mr. Lee</b>'); // remembered on this device
  assert.match(sp.url(), /theme=light/);
  await sp.click('#sm-options-btn'); await sp.click('#opt-reset');
  assert.match(sp.url(), /\/simple$/);
  assert.equal(await sp.locator('#sm-heading').isVisible(), false);
  await sp.check('#opt-next'); await sp.check('#opt-schedule');
  await sp.goto(base + '/simple?schedule=1'); await sp.waitForSelector('#sm-schedule li.now');
  assert.equal(await sp.locator('#sm-next').isVisible(), false);
  await sp.setViewportSize({ width: 390, height: 800 }); await sp.screenshot({ path: path.join(SHOTS, 'simple-phone.png') });
  assert.equal(await sp.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scrolling on a phone');
  await sp.setViewportSize({ width: 1280, height: 800 });
  // on another website: Simple mode shows (signed out: the school's schedule), the rest of the site refuses to be framed
  const emb = await sp.context().newPage();
  emb.on('pageerror', (e) => problems.push(`[embed] ${e.message}`));
  // (another site: a second little server, reached as "localhost" so it is a different site from 127.0.0.1)
  const site = require('node:http').createServer((q, r) => { r.setHeader('Content-Type', 'text/html'); r.end(
    `<h1>Room 214</h1><iframe id="ok" src="${base}/simple?next=1" width="800" height="420"></iframe><iframe id="no" src="${base}/index.html" width="400" height="300"></iframe>`); });
  await new Promise((ok) => site.listen(0, '127.0.0.1', ok));
  await emb.goto(`http://localhost:${site.address().port}/`);
  const okFrame = await (await emb.waitForSelector('#ok')).contentFrame();
  await okFrame.waitForFunction(() => { const t = document.querySelector('#sm-title'), n = document.querySelector('#sm-next'); return t && t.textContent && n && !n.hidden; });
  assert.match(await okFrame.locator('#sm-title').innerText(), /^Hour 3/); // the viewer's own classes if their browser shares the sign-in, else the school's
  assert.equal(await okFrame.evaluate(() => document.body.classList.contains('framed') && document.querySelector('#sm-home').target), '_blank');
  await emb.waitForTimeout(500);
  const noFrame = await (await emb.$('#no')).contentFrame();
  assert.equal(await noFrame.evaluate(() => !!document.querySelector('#day-head')).catch(() => false), false, 'Today page is not framed');
  await emb.screenshot({ path: path.join(SHOTS, 'simple-embedded.png') });
  await emb.close(); site.close();
  step('simple mode: /simple opens from Today, ticks once a second, ?next=1 and ?schedule=1, theme/color/size/heading/seconds/24h/minutes kept in the link and remembered, reset, embeds on another site, other pages refuse framing');

  // theme: the device's by default; Light or Dark sticks on this device, on every page, before it paints
  const bg = (p) => p.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.equal(await bg(dark.page), 'rgb(14, 19, 32)', 'dark device: dark');
  await dark.page.click('.theme-btn'); // Match my device -> Light
  assert.equal(await text(dark.page, '.theme-btn'), 'Theme: Light');
  assert.equal(await bg(dark.page), 'rgb(244, 246, 251)');
  await dark.page.goto(base + '/account.html#account'); await dark.page.waitForSelector('#theme-select');
  assert.equal(await bg(dark.page), 'rgb(244, 246, 251)', 'still light on the next page');
  assert.equal(await dark.page.inputValue('#theme-select'), 'light');
  await sp.goto(base + '/account.html#account'); await sp.waitForSelector('#sec-account:not([hidden]) #theme-select');
  await sp.selectOption('#theme-select', 'dark');
  assert.equal(await bg(sp), 'rgb(14, 19, 32)', 'light device, Dark picked');
  assert.equal(await text(sp, '.theme-btn'), 'Theme: Dark');
  await sp.goto(base + '/schedule.html'); await sp.waitForSelector('#rotation td');
  assert.equal(await bg(sp), 'rgb(14, 19, 32)');
  // printing: just the rotation grid, in light colors, whatever the theme
  await sp.emulateMedia({ media: 'print' });
  await sp.evaluate(() => document.body.classList.add('print-rotation'));
  assert.equal(await bg(sp), 'rgb(255, 255, 255)');
  assert.deepEqual(await sp.evaluate(() => ['.nav', '.site-footer', '#print-btn', '#save-bar'].map((s) => { const el = document.querySelector(s); return !el || getComputedStyle(el).display === 'none' || !el.offsetParent; })), [true, true, true, true]);
  assert.equal(await sp.locator('#rotation').isVisible(), true);
  await sp.screenshot({ path: path.join(SHOTS, 'print-rotation.png'), fullPage: true });
  await sp.emulateMedia({ media: null }); await sp.evaluate(() => document.body.classList.remove('print-rotation'));
  await sp.selectOption('.theme-select, #theme-select', 'auto').catch(() => sp.evaluate(() => setTheme('auto')));
  step('theme: follows the device, or Light/Dark kept on this device (footer and Profile); print shows just the schedule');

  await sp.goto(base + '/index.html'); await sp.waitForSelector('#day-head h1');
  await sp.keyboard.press('Tab');
  assert.equal(await sp.evaluate(() => document.activeElement.className), 'skip-link');

  // the main goal end to end: a new teacher's week of plans, seen by a student on Today, the Calendar page and every calendar link
  problems.push(...await require('./walkthrough-e2e').walkthrough({ browser, mock, step }));
  problems.push(...await require('./planner-e2e').plannerE2e({ browser, mock, step }));
  problems.push(...await require('./examday-e2e').examDayE2e({ browser, mock, step, shots: SHOTS }));
  problems.push(...await require('./simplelunch-e2e').simpleLunchE2e({ browser, mock, step, shots: SHOTS }));
  problems.push(...await require('./scheduleeditor-e2e').scheduleEditorE2e({ browser, mock, step, shots: SHOTS }));
  problems.push(...await require('./shares-e2e').sharesE2e({ browser, mock, step, shots: SHOTS }));
  problems.push(...await require('./adminhost-e2e').adminHostE2e({ browser, mock, step, shots: SHOTS }));

  // every page x every kind of person x phone/desktop x light/dark: axe, overflow, tap targets, console
  const a11y = process.env.E2E_SKIP_SWEEP === '1' ? [] : await require('./a11y-sweep').sweep({ browser, mock, step });
  await browser.close(); await ctx.close(); await mock.close();
  if (a11y.length) {
    console.log(`\nACCESSIBILITY SWEEP (${a11y.length}):\n` + a11y.join('\n'));
    process.exitCode = 1;
  }
  const real = problems.filter((p) => !/Failed to load resource: the server responded with a status of (401|403|404|429)/.test(p));
  console.log(`Screenshots: ${SHOTS}`);
  console.log(real.length ? '\nPROBLEMS:\n' + real.join('\n') : '\nNo console errors, page errors or CSP violations.');
  if (real.length) process.exitCode = 1;
})().catch((e) => { console.error('\nE2E FAILED:', e.message.split('\n').slice(0, 12).join('\n')); console.error(String(e.stack || '').split('\n').filter((l) => /\/test\//.test(l)).slice(0, 4).join('\n')); process.exit(1); });
