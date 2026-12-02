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

if (process.env.NODE_ENV === 'production') fail('NODE_ENV is production. The demo is for a developer computer only.');
for (const k of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']) {
  if (String(process.env[k] || '').trim()) fail(`${k} is set. The demo only uses the built-in mock Google; unset it first.`);
}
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
const mondayOf = (d) => { const wd = new Date(`${d}T12:00:00Z`).getUTCDay(); return addDays(d, wd === 0 ? -6 : 1 - wd); };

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

// ---------------------------------------------------------------- the people (made-up names only)
const DOMAIN = 'school.test';
const person = (key, given, family, extra = {}) => ({ key, identity: { sub: `demo-${key}`, email: `${key}@${DOMAIN}`, email_verified: true, given_name: given, family_name: family, name: `${given} ${family}`, hd: DOMAIN }, ...extra });
const PEOPLE = [
  person('owner', 'Owner', 'One', { label: 'Owner (ADMIN_EMAILS: Audit log, Backup)' }),
  person('admin', 'Admin', 'One', { label: 'Admin (made one on the Admin page)' }),
  person('student', 'Student', 'One', { label: 'Student' }),
  person('verified', 'Student', 'Two', { label: 'Verified student (can post events)' }),
  person('leader', 'Leader', 'One', { label: 'Group leader (Chess Club)' }),
  person('newstudent', 'New', 'Student', { label: 'New student (hasn\'t accepted the terms: "Get set up")' }),
  person('teacher', 'Teacher', 'One', { label: 'Approved teacher, Chess Club advisor (lesson plans)' }),
  person('teacher2', 'Teacher', 'Two', { label: 'Approved teacher with no classes entered yet' }),
  person('pending', 'Teacher', 'Waiting', { label: 'Teacher waiting for approval' }),
  person('senior', 'Senior', 'One', { label: 'Senior archived after graduation' })
];
const byKey = Object.fromEntries(PEOPLE.map((p) => [p.key, p]));

(async () => {
  const { startMockGoogle } = require('./mock-google');
  const { Client } = require('./helpers');
  const { loadConfig } = require('../src/config');
  const { createApp } = require('../src/app');

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhs-demo-'));
  const mock = await startMockGoogle({ port: SIGNIN_PORT });
  const base = `http://127.0.0.1:${DEMO_PORT}`;
  const config = loadConfig({
    PORT: String(DEMO_PORT), HOST: '127.0.0.1', DATA_DIR: dataDir, PUBLIC_URL: base,
    ADMIN_EMAILS: `owner@${DOMAIN}`, ALLOWED_DOMAINS: DOMAIN, EVENT_POSTING: 'verified'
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

  // ---------------------------------------------------------------- seed through the real API
  const clients = {};
  const as = (key) => clients[key];
  const must = async (what, p) => {
    const r = await p;
    if (r.status >= 300) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
    return r.data;
  };
  for (const p of PEOPLE) {
    const c = new Client(base);
    const role = ['teacher', 'teacher2', 'pending'].includes(p.key) ? 'teacher' : 'student';
    await c.signIn(mock, p.identity, null, { agree: p.key !== 'newstudent', role });
    clients[p.key] = c;
    p.id = (await c.me()).id;
  }
  const owner = as('owner');

  // school calendar: Monday is Day A; Wed advisory, Thu early release, Fri a custom schedule; a break next Mon-Tue
  const calendar = {
    anchorDate: monday, anchorLetter: 'A',
    customTypes: {
      'x-assembly': {
        label: 'Assembly',
        periods: [
          { label: 'Hour 1', hour: 1, start: '07:30', end: '08:20' }, { label: 'Hour 2', hour: 2, start: '08:25', end: '09:15' },
          { label: 'Assembly', start: '09:20', end: '10:20', info: 'Everyone in the gym' },
          { label: 'Hour 3', hour: 3, start: '10:25', end: '11:15' }, { label: 'Hour 4', hour: 4, start: '11:20', end: '12:50' },
          { label: 'Hour 5', hour: 5, start: '12:55', end: '13:50' }, { label: 'Hour 6', hour: 6, start: '13:55', end: '14:45' }
        ]
      }
    },
    types: { [addDays(monday, 2)]: 'advisory', [addDays(monday, 3)]: 'early_release', [addDays(monday, 4)]: 'x-assembly' },
    noSchool: { [addDays(monday, 7)]: 'Fall break', [addDays(monday, 8)]: 'Fall break', [addDays(monday, 18)]: 'Teacher in-service' }
  };
  await must('calendar', owner.put('/api/admin/calendar', calendar));
  await must('make admin', owner.put(`/api/admin/users/${byKey.admin.id}`, { admin: true }));
  await must('verify', owner.put(`/api/admin/users/${byKey.verified.id}`, { verified: true }));
  for (const k of ['teacher', 'teacher2']) await must('approve teacher', owner.put(`/api/admin/users/${k === 'teacher' ? byKey.teacher.id : byKey.teacher2.id}`, { teacherApproved: true }));

  // profiles and classes
  const grades = { student: 10, verified: 11, leader: 11, senior: 12 };
  for (const [k, grade] of Object.entries(grades)) await must('grade', as(k).put('/api/me', { grade }));
  const cls = (name, teacher, room, lunch) => ({ name, teacher, room, ...(lunch ? { lunch } : {}) });
  await must('classes', as('student').put('/api/classes', {
    yellow: cls('English 10', 'Mx. One', '110'), red: cls('Algebra II', 'Mr. Two', '204'), pink: cls('Chemistry', 'Dr. Three', '305'),
    green: cls('Spanish 2', 'Sra. Four', '118', 'A'), orange: cls('Health', 'Mr. Five', '120', 'A'), purple: cls('Art 1', 'Ms. Six', '140'),
    silver: cls('Phy Ed', 'Coach Seven', 'Gym'), blue: cls('US History', 'Mr. Eight', '212'), advisory: cls('Advisory', 'Mx. One', '110')
  }));
  await must('classes', as('verified').put('/api/classes', {
    yellow: cls('English 10', 'One', '110'), red: cls('Algebra II', 'Mr. Two', '204'), pink: cls('Physics', 'Dr. Nine', '301'),
    green: cls('Spanish 2', 'Sra. Four', '118', 'B'), orange: cls('Band', 'Mr. Ten', '150', 'B'), blue: cls('Biology', 'Teacher Two', '220')
  }));
  await must('classes', as('leader').put('/api/classes', {
    yellow: cls('English 11', 'Mx. One', '112'), red: cls('Geometry', 'Mr. Two', '206'), green: cls('Choir', 'Ms. Eleven', '160', 'C'), orange: cls('Health', 'Mr. Five', '120', 'C')
  }));
  await must('classes', as('senior').put('/api/classes', { yellow: cls('English 12', 'Mx. One', '114') }));
  // Teacher One teaches English 10 (Yellow) and English 11 (Red); Teacher Two hasn't entered classes yet.
  await must('teacher classes', as('teacher').put('/api/classes', { yellow: { name: 'English 10' }, red: { name: 'English 11' }, advisory: { name: 'Advisory' } }));

  // lesson plans for this week and next (Yellow); one for English 11
  const plans = [
    [0, 'yellow', 'Poetry unit: read pp. 40-52 and annotate two poems.'], [1, 'yellow', 'Quiz on figurative language (15 min), then group work.'],
    [2, 'yellow', 'Advisory day: shorter class. Finish poem analysis.'], [3, 'yellow', 'Early release: silent reading, bring your novel.'],
    [9, 'yellow', 'Start the short story unit.'], [1, 'red', 'Essay outline due at the start of class.']
  ];
  for (const [d, block, text] of plans) await must('plan', as('teacher').put('/api/plans', { block, date: addDays(monday, d), text }));

  // friends: Student One and Student Two
  const code = async (k) => (await as(k).me()).friendCode;
  await must('friend', as('student').post('/api/friends/request', { code: await code('verified') }));
  await must('friend', as('verified').post('/api/friends/request', { code: await code('student') }));

  // groups: Chess Club (approved, Teacher One advises, Student One is a member), Robotics (waiting for approval)
  const chess = (await must('group', as('leader').post('/api/groups', { name: 'Chess Club', kind: 'club', joinPolicy: 'open', description: 'Casual and tournament chess. Everyone welcome.' }))).id;
  await must('approve group', owner.put(`/api/admin/groups/${chess}`, { approved: true }));
  await must('join', as('student').post(`/api/groups/${chess}/join`));
  await must('invite advisor', as('leader').post(`/api/groups/${chess}/advisor-invites`, { id: byKey.teacher.id }));
  await must('accept advisor', as('teacher').post(`/api/groups/${chess}/advisor-invites/accept`));
  await must('group', as('verified').post('/api/groups', { name: 'Robotics', kind: 'club', joinPolicy: 'approval' }));

  // events: public (verified), private for friends, a group event with a time
  const future = (n) => addDays(today, n);
  await must('event', as('verified').post('/api/events', { title: 'Fall pep rally', date: future(2), time: '14:00', location: 'Main gym', visibility: 'public' }));
  await must('event', as('student').post('/api/events', { title: 'Study at the library', date: future(3), time: '15:30', visibility: 'private', invitees: [] }));
  await must('event', as('leader').post('/api/events', { title: 'Chess Club meeting', date: future(1), time: '15:00', location: 'Room 112', visibility: 'group', groupId: chess }));

  // tests and quizzes, a study session, a to-do
  await must('classwork', as('student').post('/api/classwork', { block: 'yellow', kind: 'quiz', title: 'Figurative language quiz', due: future(1) }));
  await must('classwork', as('verified').post('/api/classwork', { block: 'red', kind: 'test', title: 'Unit 3 test', due: future(4), notes: 'Sections 3.1-3.4' }));
  const study = await must('study', as('verified').post('/api/study', { block: 'red', title: 'Unit 3 review', date: future(3) }));
  await must('todo', as('student').post('/api/todos', { title: 'Permission slip', due: future(1) }));

  // waiting for an admin: a report (Review) and a profile photo
  await must('report', as('student').post('/api/reports', { kind: 'study', ref: { id: study.id } }));
  const jpeg = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(600, 7), Buffer.from([0xff, 0xd9])]).toString('base64')}`;
  await must('photo', as('verified').post('/api/me/photo', { image: jpeg }));

  // graduation: Senior One is archived (as graduation day does); the after-graduation preset runs the real thing
  if (phase === 'after-graduation') {
    await must('graduation', owner.put('/api/admin/school', { graduation: addDays(monday, 9) }));
    app.runMaintenance();
  } else {
    const s = app.state.users[byKey.senior.id];
    s.archived = { at: Date.now(), deleteAfter: Date.now() + 90 * 86400e3 };
    for (const [h, sess] of Object.entries(app.state.sessions)) if (sess.userId === s.id) delete app.state.sessions[h];
    app.db.save();
  }
  app.flush();

  // ---------------------------------------------------------------- sign-in links (on the mock's port)
  const signinBase = `http://127.0.0.1:${SIGNIN_PORT}`;
  mock.extraRoute = (req, res, url) => {
    const m = /^\/demo\/([a-z0-9]+)$/.exec(url.pathname);
    if (url.pathname === '/demo' || url.pathname === '/demo/') {
      const rows = PEOPLE.map((p) => `<li><a href="/demo/${p.key}">${p.label}</a> (${p.identity.name})</li>`).join('');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><meta charset="utf-8"><title>MHS Today demo sign-in</title><h1>Sign in to the demo as</h1><ul>${rows}<li><a href="${base}/">Signed out</a></li></ul><p>Each link replaces the current sign-in in this browser. Use a private window or another browser profile to be two people at once.</p>`);
      return true;
    }
    if (!m) return false;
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
  console.log(`  ${'Signed out'.padEnd(58)} ${base}/`);
  console.log(`\nPresets for DEMO_TIME: ${Object.keys(PHASES).join(', ')}`);
  console.log('Stop with Ctrl+C.');
})().catch((e) => { console.error(`Demo failed: ${e.stack || e.message}`); process.exit(1); });
