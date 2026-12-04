'use strict';
// `npm run demo` (test/demo.js): refuses production-looking settings, seeds every kind of person, and
// its sign-in links work; the real app has no demo sign-in.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { Client, freePort, startApp, closeAll } = require('./helpers');

const DEMO = path.join(__dirname, 'demo.js');
test.afterEach(closeAll);

function refused(env) {
  const r = spawnSync(process.execPath, [DEMO], { env: { ...process.env, GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', NODE_ENV: '', TRUST_PROXY: '', PUBLIC_URL: '', ...env }, encoding: 'utf8', timeout: 20000 });
  return { code: r.status, err: r.stderr };
}

test('the demo refuses to run with production settings or a real Google client', () => {
  for (const env of [{ NODE_ENV: 'production' }, { GOOGLE_CLIENT_ID: 'real-id.apps.googleusercontent.com' }, { GOOGLE_CLIENT_SECRET: 'x' }, { DEMO_TIME: 'someday' }, { DEMO_PORT: '80' },
    { TRUST_PROXY: 'true' }, { PUBLIC_URL: 'https://example.org' }]) {
    const r = refused(env);
    assert.equal(r.code, 1, JSON.stringify(env));
    assert.match(r.err, /Demo refused/, JSON.stringify(env));
  }
});

// starts the demo on a free port pair; resolves once it printed its links
async function startDemo(env) {
  for (let tries = 0; tries < 20; tries++) { // busy machines (several test runs at once) can take the next port
    const port = await freePort();
    if (port > 65000) continue;
    const child = spawn(process.execPath, [DEMO], { env: { ...process.env, GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', NODE_ENV: '', TRUST_PROXY: '', PUBLIC_URL: '', DEMO_PORT: String(port), ...env } });
    let out = ''; let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const ok = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 30000);
      const check = () => { if (/Stop with Ctrl\+C/.test(out)) { clearTimeout(timer); resolve(true); } };
      child.stdout.on('data', check);
      child.on('exit', () => { clearTimeout(timer); resolve(false); });
    });
    if (ok) return { child, port, out: () => out };
    child.kill('SIGKILL');
    if (!/EADDRINUSE|Cannot listen/.test(err + out)) throw new Error(`demo did not start: ${err || out}`);
  }
  throw new Error('no free port pair for the demo');
}
async function signInVia(link, base) {
  const c = new Client(base);
  const toApp = await fetch(link, { redirect: 'manual' });
  assert.equal(toApp.status, 302);
  const start = await c.raw('GET', new URL(toApp.headers.get('location')).pathname);
  const toGoogle = await fetch(start.headers.get('location'), { redirect: 'manual' });
  const cb = new URL(toGoogle.headers.get('location'));
  await c.raw('GET', cb.pathname + cb.search);
  return c;
}
const stop = (child) => new Promise((resolve) => { child.on('exit', (code) => resolve(code)); child.kill('SIGTERM'); });

test('the demo seeds one account per role and prints working sign-in links', { timeout: 90000 }, async () => {
  const { child, port, out } = await startDemo({ DEMO_TIME: 'mid-hour' });
  const base = `http://127.0.0.1:${port}`;
  try {
    const text = out();
    assert.match(text, /clock pinned to 10\/5\/2026, 10:00/);
    for (const k of ['owner', 'admin', 'student', 'verified', 'leader', 'newstudent', 'teacher', 'teacher2', 'pending', 'senior']) {
      assert.match(text, new RegExp(`http://127\\.0\\.0\\.1:${port + 1}/demo/${k}\\b`), k);
    }
    assert.doesNotMatch(text, /@/, 'no email addresses printed');
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal((await fetch(`${base}/demo/owner`)).status, 404, 'the app itself has no demo sign-in');

    const link = (k) => `http://127.0.0.1:${port + 1}/demo/${k}`;
    const teacher = await (await signInVia(link('teacher'), base)).me();
    assert.deepEqual([teacher.name.startsWith('Teacher'), teacher.role, teacher.teacherPending], [true, 'teacher', false]);
    assert.equal((await signInVia(link('pending'), base).then((c) => c.me())).teacherPending, true);
    assert.equal((await signInVia(link('newstudent'), base).then((c) => c.me())).mustAgree, true);
    const owner = await signInVia(link('owner'), base);
    const status = (await owner.get('/api/admin/status')).data;
    assert.ok(status.archived >= 1, 'an archived senior');
    assert.ok(status.teachersPending >= 1, 'a teacher waiting for approval');
    assert.ok((await owner.get('/api/admin/reports')).data.open.length >= 1, 'a report waiting in Review');
    assert.ok((await owner.get('/api/admin/photos')).data.length >= 1, 'a photo waiting for approval');
    const cal = (await owner.get('/api/calendar')).data.calendar;
    assert.ok(Object.keys(cal.noSchool).length >= 2 && cal.anchorLetter === 'A', 'day letters and days off');
    const student = await signInVia(link('student'), base);
    assert.ok((await student.get('/api/plans?from=2026-10-05&to=2026-10-09')).data.length >= 3, "the student sees their teacher's lesson plans");
    assert.equal((await signInVia(link('senior'), base).then((c) => c.me())), null, 'archived accounts stay signed out');

    // brand-new accounts: not seeded; every click is someone the app has never seen, at the real first sign-in
    for (const k of ['new-teacher', 'new-student']) assert.match(text, new RegExp(`http://127\\.0\\.0\\.1:${port + 1}/demo/${k}\\b`), k);
    assert.match(await (await fetch(`http://127.0.0.1:${port + 1}/demo`)).text(), /href="\/demo\/new-teacher"[\s\S]*href="\/demo\/new-student"/);
    const before = (await owner.get('/api/admin/users')).data.length;
    const fresh = [await signInVia(link('new-teacher'), base), await signInVia(link('new-teacher'), base), await signInVia(link('new-student'), base)];
    const mes = await Promise.all(fresh.map((c) => c.me()));
    assert.deepEqual(mes.map((m) => [m.mustAgree, m.role]), [[true, null], [true, null], [true, null]], 'first sign-in: terms and the role pick');
    assert.equal(new Set(mes.map((m) => m.id)).size, 3, 'a new person every time');
    assert.equal((await owner.get('/api/admin/users')).data.length, before + 3);
    assert.equal((await fresh[0].post('/api/me/agree', { version: mes[0].termsVersion, role: 'teacher' })).status, 200);
    assert.equal((await fresh[0].me()).teacherPending, true, 'a new teacher waits for approval');
  } finally {
    const dataLine = /Data: (\S+)/.exec(out());
    assert.equal(await stop(child), 0);
    if (dataLine) assert.equal(fs.existsSync(dataLine[1]), false, 'the temp data folder is removed on exit');
  }
});

test('the real app has no demo or mock sign-in route', async () => {
  const ctx = await startApp();
  for (const p of ['/demo', '/demo/owner', '/auth/mock']) assert.equal((await ctx.client().get(p)).status, 404, p);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8'), /mock-google|demo/);
});
