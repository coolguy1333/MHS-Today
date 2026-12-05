'use strict';
// The docs and the in-app help stay true to the code: the README's Variables table matches webmanager.json
// and what src/config.js reads; links in README.md, DOCS.md and the pages resolve (files and #anchors);
// the About page's teacher guide and "Which calendar link do I use?" name every calendar link the app offers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const R = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(R, f), 'utf8');
const README = read('README.md');
const DOCS = read('DOCS.md');
const PAGES = fs.readdirSync(path.join(R, 'public')).filter((f) => f.endsWith('.html'));

// A markdown table as a renderer sees it: the header row, then the rows right below it with the same
// indentation (a row indented differently ends the table, or isn't one at all inside a list).
function table(md, header) {
  const lines = md.split('\n');
  const at = lines.findIndex((l) => l.trimStart().startsWith(header));
  assert.ok(at >= 0, `table "${header}" exists`);
  const indent = lines[at].match(/^ */)[0];
  const rows = [];
  for (let i = at + 2; i < lines.length && lines[i].startsWith(indent + '|'); i++) {
    rows.push(lines[i].slice(indent.length).split('|').slice(1, -1).map((c) => c.trim()));
  }
  return rows;
}

test('README Variables table = webmanager.json env = what src/config.js reads', () => {
  const wm = JSON.parse(read('webmanager.json'));
  assert.equal(wm.type, 'app');
  assert.equal(wm.health, '/api/health');
  const declared = wm.env.map((e) => e.name).sort();
  const documented = table(README, '| Variable |').flatMap(([names]) => [...names.matchAll(/`([A-Z_]+)`/g)].map((m) => m[1])).sort();
  assert.deepEqual(documented, declared, 'every webmanager.json variable has a README row, in one unbroken table');
  const config = read('src/config.js');
  for (const name of declared) assert.match(config, new RegExp(`env\\.${name}\\b`), `${name} is read by src/config.js`);
  for (const e of wm.env) {
    assert.ok(e.description && e.description.length > 10, `${e.name} has a description`);
    if (e.choices) assert.ok(e.choices.includes(e.default), `${e.name}'s default is one of its choices`);
  }
});

// [text](target) in markdown; href="…" in HTML
const mdLinks = (md) => [...md.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);
const htmlLinks = (html) => [...html.matchAll(/\shref="([^"]+)"/g)].map((m) => m[1]);
const ids = (html) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
// a fragment in a page: a static id, or a section/tab the page shows by hash (account.html#alerts -> #sec-alerts,
// admin.html#links -> data-tab="links")
const anchors = (html) => new Set([...ids(html), ...[...ids(html)].map((i) => i.replace(/^sec-/, '')), ...[...html.matchAll(/data-tab="([^"]+)"/g)].map((m) => m[1])]);
function checkLocal(from, target, problems) {
  if (/^(https?:|mailto:|webcal:|data:)/.test(target) || target.startsWith('/api/') || target.startsWith('/auth/')) return;
  const [file, hash] = target.split('#');
  const dir = from.startsWith('public/') ? 'public' : '.';
  const rel = file ? (file.startsWith('/') ? path.join('public', file) : path.join(dir, file)) : from;
  const abs = path.join(R, rel.split('?')[0]);
  if (!fs.existsSync(abs)) { problems.push(`${from}: ${target} (no ${rel})`); return; }
  if (hash && abs.endsWith('.html')) {
    const html = fs.readFileSync(abs, 'utf8');
    const script = path.join(R, 'public/js/pages', path.basename(abs).replace('.html', '.js'));
    const drawn = fs.existsSync(script) ? [...fs.readFileSync(script, 'utf8').matchAll(/\bid: [^,}]*?'([\w-]+)'/g)].map((m) => m[1]) : []; // ids the page script draws
    if (!anchors(html).has(hash) && !drawn.includes(hash)) problems.push(`${from}: ${target} (no #${hash} in ${path.basename(abs)})`);
  }
}

test('links in README.md, DOCS.md and the pages lead somewhere', () => {
  const problems = [];
  for (const [f, md] of [['README.md', README], ['DOCS.md', DOCS]]) for (const l of mdLinks(md)) checkLocal(f, l, problems);
  // the README and DOCS point at pages by `page.html#anchor` too
  for (const [f, md] of [['README.md', README], ['DOCS.md', DOCS]]) {
    for (const m of md.matchAll(/`([a-z]+\.html#[a-z-]+)`/g)) checkLocal(f, `public/${m[1]}`, problems);
  }
  for (const page of PAGES) for (const l of htmlLinks(read(`public/${page}`))) checkLocal(`public/${page}`, l, problems);
  // links the page scripts draw: h('a', { href: 'page.html#anchor' })
  for (const js of fs.readdirSync(path.join(R, 'public/js/pages'))) {
    for (const m of read(`public/js/pages/${js}`).matchAll(/href: '([a-z]+\.html(?:#[\w-]+)?)'/g)) checkLocal(`public/${js}`, m[1], problems);
  }
  assert.deepEqual(problems, []);
  // the help is one tap away wherever the calendar links are handed out
  assert.match(read('public/account.html'), /href="about\.html#calendar-links"/);
  assert.match(read('public/js/pages/calendar.js'), /href: 'about\.html#calendar-links'/);
});

test('the About page has the teacher guide and says which calendar link to use', () => {
  const about = read('public/about.html');
  const section = (id) => {
    const m = new RegExp(`<div class="card prose" id="${id}">([\\s\\S]*?)\\n    </div>`).exec(about);
    assert.ok(m, `#${id} section`);
    return m[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
  };
  const guide = section('teachers');
  for (const step of [/pick Teacher/, /checks that every new teacher account is staff/, /Profile → My classes/, /Week grid/, /One class/, /Goal/, /Homework/, /Quiz or test/, /Copy to later days/, /Move to another day/, /Print week/, /template/, /Lesson 5/, /Only this class/, /Skip this day/, /Insert before/, /Delete/, /on or after/, /Not a lesson/, /off right now/,
    /Copy from last class/, /Same for Hour/, /Copy last week/, /Student view/, /another color/, /You're approved as a teacher/, /Get set up/, /tell your students/, /Move to next class/, /first name or initial/, /advisory/, /Calendar page shows your lesson plans/, /lists you as the teacher/, /private information/, /how many students see it/, /Today page/, /Groups/]) {
    assert.match(guide, step);
  }
  // the buttons and views the guide names are really on the Lesson plans page
  const plansPage = read('public/plans.html') + read('public/js/pages/plans.js');
  for (const label of ['>Week<', '>Days<', '>One class<', 'Copy to', 'Move to another day', 'Print week', 'Only this class', 'Skip this day', 'Insert before', 'Delete lesson', 'Not a lesson', 'Lesson 1 is on or after', 'Lessons for several hours', 'Use or manage templates', 'Add a step', 'Send to Google Calendar', 'Add homework to Google Tasks', 'Post to Classroom', 'Copy from last class', 'Same for Hour', 'Copy last week', 'Student view', 'Move to next class', 'Remove it', "won't see"]) {
    assert.ok(plansPage.includes(label), `the plans page still has "${label}"`);
  }
  // and the Today and Calendar wording it quotes
  const today = read('public/js/pages/index.js');
  for (const label of ["You're approved as a teacher", 'Get set up', 'Add your classes', 'Write your first lesson plan', 'Tell your students', 'Get your calendar link', 'Send the admins a note']) {
    assert.ok(today.includes(label), `Today still says "${label}"`);
  }
  assert.ok(read('public/js/pages/calendar.js').includes('Your lesson plans, the events of the groups you advise, and days off'), 'teacher Calendar intro');
  // the names the app shows for the four links (public/js/app.js) and the feeds' own names (src/icalendar.js)
  const help = section('calendar-links');
  const appJs = read('public/js/app.js');
  const parts = [...appJs.match(/const CAL_PARTS = \[([\s\S]*?)\];/)[1].matchAll(/\['(\w*)', '([^']+)'/g)].map((m) => ({ key: m[1], name: m[2] }));
  assert.equal(parts.length, 4);
  const feedNames = [...read('src/icalendar.js').matchAll(/name: 'MHS Today · ([^']+)'/g)].map((m) => m[1]);
  assert.equal(feedNames.length, 3);
  for (const { name } of parts) assert.ok(help.includes(name), `About explains "${name}"`);
  for (const name of feedNames) assert.ok(help.includes(name), `About names the "${name}" calendar`);
  for (const must of [/either/, /twice/, /anyone with a link/i, /Make new links/, /Turn off/, /only you/, /even without signing in/, /every student who lists that teacher/]) assert.match(help, must);
  // and the README says the same, with each feed's address
  const rows = table(README, '| Link |');
  assert.deepEqual(rows.map((r) => r[0].replace(/ \(.*$/, '')), parts.map((p) => p.name));
  for (const { key } of parts.filter((p) => p.key)) assert.ok(rows.some((r) => r[0].includes(`-${key}.ics`)), `README row for -${key}.ics`);
});

test('CI: every job has a time limit, and Tests runs the syntax check, npm test and the browser test with axe', () => {
  const dir = path.join(R, '.github/workflows');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.yml'))) {
    const yml = fs.readFileSync(path.join(dir, f), 'utf8');
    const jobs = yml.slice(yml.indexOf('\njobs:\n')).split(/\n(?= {2}[\w-]+:\n)/).slice(1);
    assert.ok(jobs.length, `${f} has jobs`);
    for (const job of jobs) assert.match(job, /\n {4}timeout-minutes: \d+\n/, `${f}: job ${job.trim().split(':')[0]} has timeout-minutes`);
  }
  const tests = fs.readFileSync(path.join(dir, 'test.yml'), 'utf8');
  for (const must of ['node --check', 'npm test', '@axe-core/playwright', 'npm run test:e2e', 'pull_request']) assert.ok(tests.includes(must), `test.yml: ${must}`);
  assert.match(tests, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/, 'runs on main are never cancelled');
});

test('the planner help in README and DOCS names what the page really has, and says the Google buttons are off', () => {
  const page = read('public/plans.html') + read('public/js/pages/plans.js');
  for (const label of ['Copy to', 'Move to another day', 'Print week', 'Only this class', 'Skip this day', 'Insert before', 'Lessons for several hours', 'Send to Google Calendar', 'Add homework to Google Tasks', 'Post to Classroom']) {
    assert.ok(page.includes(label), `the plans page has "${label}"`);
    if (label !== 'Copy to') assert.ok(README.includes(label.replace(' (as a draft)', '')), `README names "${label}"`);
  }
  assert.match(README, /Google buttons are off/);
  assert.match(DOCS, /with `INTEGRATIONS_GOOGLE` off, none exist/);
  assert.match(read('docs/DISTRICT-APPROVAL.md'), /Google buttons on the lesson plans page/);
});
