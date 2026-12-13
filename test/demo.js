'use strict';
// A seeded local demo: `npm run demo`. Starts the real app on 127.0.0.1 with the mock Google (test/
// mock-google.js), a temporary data folder that is removed on exit, and one account per kind of person,
// all with made-up names. Prints a sign-in link for each. For trying the site and for reviews; it never
// talks to Google and refuses to run anywhere that looks like production.
//
//   DEMO_PORT=3110 npm run demo                 the app on http://127.0.0.1:3110 (sign-in links on port + 1)
//   DEMO_TIME=mid-hour npm run demo             pin the server clock to a moment (it then ticks normally):
//     a preset (see PHASES below) in a fixed demo week, or a time such as 2026-10-05T10:00 (school time zone)
//     or 2026-10-05T15:00:00Z. Without DEMO_TIME the real clock is used and the demo is seeded around today.
//   DEMO_KEEP=1                                 keep the data folder when the demo stops (its path is printed)
//
// The mock sign-in exists only in this script: the real server (server.js) has no such route.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

if (process.env.NODE_ENV === 'production') fail('NODE_ENV is production. The demo is for a developer computer only.');
for (const k of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']) {
  if (String(process.env[k] || '').trim()) fail(`${k} is set. The demo only uses the built-in mock Google; unset it first.`);
}
// what the host (WebManager) sets for the real site: a demo started there would be a demo in production
if (process.env.TRUST_PROXY === 'true') fail('TRUST_PROXY is true, as on the real site. The demo is for a developer computer only.');
if (/^\s*https:/i.test(process.env.PUBLIC_URL || '')) fail('PUBLIC_URL is an https address, as on the real site. The demo is for a developer computer only.');
function fail(msg) { console.error(`Demo refused: ${msg}`); process.exit(1); }

const TZ = 'America/Chicago';
const DEMO_PORT = Number(process.env.DEMO_PORT) || 3110;
if (!Number.isInteger(DEMO_PORT) || DEMO_PORT < 1024 || DEMO_PORT > 65534) fail('DEMO_PORT must be a number from 1024 to 65534.');
const SIGNIN_PORT = DEMO_PORT + 1;

// ---------------------------------------------------------------- the clock
// The demo week (presets): Mon 2026-10-05 is Day A; Wednesday is an advisory day, Thursday early
// release, Friday a custom "Assembly" schedule; the next Monday and Tuesday are a break.
const PRESET_MONDAY = '2026-10-05';
// [day offset from the demo Monday, school-time HH:MM, what it shows]
const PHASES = {
  'before-school': [0, '07:00', 'before Hour 1 on a regular day'],
  'mid-hour': [0, '10:00', 'in the middle of Hour 3'],
  passing: [0, '10:53', 'passing period between Hour 3 and Hour 4'],
  'a-lunch': [0, '11:00', 'A Lunch (Student One)'],
  'b-lunch': [0, '11:40', 'B Lunch (Student Two)'],
  'c-lunch': [0, '12:15', 'C Lunch (Leader One)'],
  advisory: [2, '10:45', 'advisory period on an advisory day'],
  'early-release': [3, '10:00', 'an early-release day'],
  custom: [4, '09:00', 'a custom-schedule day (Assembly)'],
  'after-school': [0, '15:30', 'after school on a regular day'],
  weekend: [5, '12:00', 'Saturday'],
  'no-school': [7, '10:00', 'a day off (Fall break)'],
  'after-graduation': [9, '13:00', 'graduation day, afternoon (seniors archived)']
};
const pad = (n) => String(n).padStart(2, '0');
const addDays = (d, n) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
// the school time zone's wall clock -> UTC milliseconds
function schoolTime(date, hm) {
  const guess = Date.parse(`${date}T${hm}:00Z`);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
  const shown = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00Z`);
  return guess - (shown - guess);
}
const schoolDate = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(ms));
const { mondayOf } = require('./seed');

const timeArg = String(process.env.DEMO_TIME || '').trim();
let pinned = null; let phase = null;
if (timeArg) {
  if (Object.prototype.hasOwnProperty.call(PHASES, timeArg)) {
    phase = timeArg;
    pinned = schoolTime(addDays(PRESET_MONDAY, PHASES[timeArg][0]), PHASES[timeArg][1]);
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(timeArg)) pinned = schoolTime(timeArg.slice(0, 10), timeArg.slice(11));
  else if (!Number.isNaN(Date.parse(timeArg)) && /[zZ]|[+-]\d{2}:?\d{2}$/.test(timeArg)) pinned = Date.parse(timeArg);
  else fail(`DEMO_TIME "${timeArg}" is not a preset (${Object.keys(PHASES).join(', ')}) or a time like 2026-10-05T10:00.`);
}
if (pinned !== null) { // the server's clock, pinned like test/e2e.js does, ticking from there
  const realNow = Date.now; const t0 = realNow();
  Date.now = () => pinned + (realNow() - t0);
}
const today = schoolDate(Date.now());
const monday = phase ? PRESET_MONDAY : mondayOf(today);

(async () => {
  const { startMockGoogle } = require('./mock-google');
  const { seed, DOMAIN } = require('./seed');
  const { loadConfig } = require('../src/config');
  const { createApp } = require('../src/app');

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhs-demo-'));
  const mock = await startMockGoogle({ port: SIGNIN_PORT });
  const base = `http://127.0.0.1:${DEMO_PORT}`;
  const config = loadConfig({
    PORT: String(DEMO_PORT), HOST: '127.0.0.1', DATA_DIR: dataDir, PUBLIC_URL: base,
    ADMIN_EMAILS: `owner@${DOMAIN}`, ALLOWED_DOMAINS: DOMAIN, EVENT_POSTING: 'verified', SCHOOL_CALENDARS: 'off'
  });
  mock.configure(config);
  const quiet = process.env.DEMO_LOG === '1' ? (...a) => console.log(new Date().toISOString(), ...a) : () => {};
  const app = createApp(config, { log: quiet });
  try { await app.listen(); } catch (e) { cleanup(); fail(`Cannot listen on ${base}: ${e.message}`); }

  let stopping = false;
  function cleanup() {
    if (process.env.DEMO_KEEP === '1') console.log(`Data kept in ${dataDir}`);
    else fs.rmSync(dataDir, { recursive: true, force: true });
  }
  async function stop() {
    if (stopping) process.exit(1);
    stopping = true;
    setTimeout(() => process.exit(1), 5000).unref();
    try { await app.close(); } catch { /* already closed */ }
    await mock.close();
    cleanup();
    process.exit(0);
  }
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  const { people: PEOPLE, byKey } = await seed({ app, mock, base, today, monday, graduate: phase === 'after-graduation' });
  // ---------------------------------------------------------------- sign-in links (on the mock's port)
  const signinBase = `http://127.0.0.1:${SIGNIN_PORT}`;
  // A brand-new person on every click: an identity the app has never seen (not in the seed), so a real
  // first sign-in can be walked: Privacy & Terms, picking student or teacher, waiting for approval…
  const FRESH = { 'new-teacher': ['Teacher', ['Vale', 'Quill', 'Rowan', 'Birch', 'Hale', 'Moss']], 'new-student': ['Student', ['Avery', 'Brook', 'Casey', 'Drew', 'Emery', 'Finley']] };
  const FRESH_LABELS = { 'new-teacher': 'Brand-new account, never signed in (walk a teacher sign-up)', 'new-student': 'Brand-new account, never signed in (walk a student sign-up)' };
  let freshCount = 0;
  const freshIdentity = (kind) => {
    const [given, names] = FRESH[kind];
    const n = freshCount++;
    const family = names[n % names.length] + (n >= names.length ? String(Math.floor(n / names.length) + 1) : '');
    const key = `${kind}-${n}-${crypto.randomBytes(3).toString('hex')}`;
    return { sub: `demo-${key}`, email: `${key}@${DOMAIN}`, email_verified: true, given_name: given, family_name: family, name: `${given} ${family}`, hd: DOMAIN };
  };
  mock.extraRoute = (req, res, url) => {
    const m = /^\/demo\/([a-z0-9-]+)$/.exec(url.pathname);
    if (url.pathname === '/demo' || url.pathname === '/demo/') {
      const rows = PEOPLE.map((p) => `<li><a href="/demo/${p.key}">${p.label}</a> (${p.identity.name})</li>`).join('')
        + Object.entries(FRESH_LABELS).map(([k, label]) => `<li><a href="/demo/${k}">${label}</a></li>`).join('');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><meta charset="utf-8"><title>MHS Today demo sign-in</title><h1>Sign in to the demo as</h1><ul>${rows}<li><a href="${base}/">Signed out</a></li></ul><p>Each link replaces the current sign-in in this browser. Use a private window or another browser profile to be two people at once.</p>`);
      return true;
    }
    if (!m) return false;
    if (FRESH[m[1]]) {
      mock.identity = freshIdentity(m[1]);
      res.writeHead(302, { Location: `${base}/auth/google` });
      res.end();
      return true;
    }
    const p = byKey[m[1]];
    if (!p) { res.writeHead(404); res.end('No such demo account'); return true; }
    mock.identity = { ...p.identity };
    res.writeHead(302, { Location: `${base}/auth/google` });
    res.end();
    return true;
  };

  const when = pinned === null ? 'real clock' : `clock pinned to ${new Date(Date.now()).toLocaleString('en-US', { timeZone: TZ })}${phase ? ` (${phase}: ${PHASES[phase][2]})` : ''}`;
  console.log(`\nMHS Today demo on ${base}  (${when})`);
  console.log(`Data: ${dataDir} (removed on exit${process.env.DEMO_KEEP === '1' ? ', kept: DEMO_KEEP=1' : ''})`);
  console.log(`All sign-in links: ${signinBase}/demo\n`);
  for (const p of PEOPLE) console.log(`  ${p.label.padEnd(58)} ${signinBase}/demo/${p.key}`);
  for (const [k, label] of Object.entries(FRESH_LABELS)) console.log(`  ${label.padEnd(58)} ${signinBase}/demo/${k}`);
  console.log(`  ${'Signed out'.padEnd(58)} ${base}/`);
  console.log(`\nPresets for DEMO_TIME: ${Object.keys(PHASES).join(', ')}`);
  console.log('Stop with Ctrl+C.');
})().catch((e) => { console.error(`Demo failed: ${e.stack || e.message}`); process.exit(1); });
