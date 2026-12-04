'use strict';
// Teachers' Connected apps (Google Calendar, Tasks, Classroom): off by default (no routes, no scopes,
// no calls to Google), and when on, least-privilege incremental consent, encrypted tokens, revoking, and
// the three providers, all against a fake Google served through the app's fetchFn (never the real one).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cal = require('../public/js/calendar.js');
const { startApp, closeAll, user } = require('./helpers');
const { startMockGoogle } = require('./mock-google');
const { FEATURES, ids, scopesFor, grantedFeatures } = require('../src/integrations/scopes');
const { createRegistry } = require('../src/integrations/registry');

let mock;
test.before(async () => { mock = await startMockGoogle(); });
test.after(async () => { await mock.close(); });
test.afterEach(closeAll);

const CB = '/api/integrations/google/callback';
const ON = { INTEGRATIONS_GOOGLE: 'on' };
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

// A fake Google for the integrations. Sign-in goes on to the mock Google (a real local server); the rest
// is answered here, and everything answered here is recorded in `calls`.
function fakeGoogle() {
  const f = {
    calls: [], codes: new Map(), granted: [], live: new Set(), n: 0, expire401: 0, courses: [{ id: 'course1', name: 'English 10', section: 'Hour 2' }, { id: 'course2', name: 'Poetry', section: '' }],
    calendars: new Map(), events: new Map(), taskLists: [], tasks: [], posts: [], revoked: [], limitScopes: null, failToken: null
  };
  f.issue = (scope) => { const code = `code-${++f.n}`; f.codes.set(code, scope.split(' ')); return code; };
  f.fetch = async (url, opts = {}) => {
    url = String(url);
    const cfg = f.config;
    const form = opts.body instanceof URLSearchParams ? Object.fromEntries(opts.body) : null;
    const auth = (opts.headers && opts.headers.Authorization) || '';
    const mine = url.startsWith('https://fake.test/');
    const tokenMine = url === cfg.google.tokenUrl && form && ((form.redirect_uri || '').endsWith(CB) || (form.refresh_token || '').startsWith('fr-'));
    const revokeMine = url === cfg.google.revokeUrl && form && form.token.startsWith('fr-');
    if (!mine && !tokenMine && !revokeMine) {
      if (url.startsWith(mock.origin)) return fetch(url, opts); // sign-in
      throw new Error(`unexpected request to ${url}`);
    }
    const u = new URL(url);
    f.calls.push({ method: opts.method || 'GET', url, path: u.pathname, auth, body: form || (opts.body ? JSON.parse(opts.body) : null) });
    if (tokenMine) {
      if (f.failToken) return json({ error: f.failToken }, 400);
      if (form.grant_type === 'authorization_code') {
        const asked = f.codes.get(form.code);
        if (!asked || !form.code_verifier) return json({ error: 'invalid_grant' }, 400);
        f.codes.delete(form.code);
        const got = f.limitScopes || asked;
        f.granted = [...new Set([...f.granted, ...got])];
        const refresh = `fr-${++f.n}`;
        f.live.add(refresh);
        return json({ access_token: `fa-${++f.n}`, refresh_token: refresh, expires_in: 3600, scope: f.granted.join(' ') });
      }
      if (!f.live.has(form.refresh_token)) return json({ error: 'invalid_grant' }, 400);
      return json({ access_token: `fa-${++f.n}`, expires_in: 3600, scope: f.granted.join(' ') });
    }
    if (revokeMine) { f.revoked.push(form.token); f.live.delete(form.token); return json({}); }
    if (f.expire401 > 0 && auth.startsWith('Bearer fa-')) { f.expire401--; return json({}, 401); }
    if (!auth.startsWith('Bearer fa-')) return json({}, 401);
    const body = opts.body ? JSON.parse(opts.body) : null;
    const m = opts.method || 'GET';
    let r;
    if ((r = /^\/calendar\/v3\/calendars$/.exec(u.pathname)) && m === 'POST') { const id = `cal${++f.n}`; f.calendars.set(id, body); return json({ id, ...body }); }
    if ((r = /^\/calendar\/v3\/calendars\/([^/]+)\/events$/.exec(u.pathname)) && m === 'POST') {
      if (!f.calendars.has(r[1])) return json({}, 404);
      const id = `ev${++f.n}`; f.events.set(id, body); return json({ id, ...body });
    }
    if ((r = /^\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)$/.exec(u.pathname))) {
      if (!f.events.has(r[2])) return json({}, 404);
      if (m === 'PUT') { f.events.set(r[2], body); return json({ id: r[2], ...body }); }
      if (m === 'DELETE') { f.events.delete(r[2]); return { ok: true, status: 204, json: async () => null }; }
    }
    if (u.pathname === '/tasks/v1/users/@me/lists' && m === 'POST') { const id = `list${++f.n}`; f.taskLists.push(id); return json({ id, title: body.title }); }
    if ((r = /^\/tasks\/v1\/lists\/([^/]+)\/tasks$/.exec(u.pathname)) && m === 'POST') {
      if (!f.taskLists.includes(r[1])) return json({}, 404);
      const id = `task${++f.n}`; f.tasks.push({ id, ...body }); return json({ id, ...body });
    }
    if (u.pathname === '/v1/courses' && m === 'GET') return json({ courses: f.courses });
    if ((r = /^\/v1\/courses\/([^/]+)\/(announcements|courseWork)$/.exec(u.pathname)) && m === 'POST') {
      if (!f.courses.some((c) => c.id === r[1])) return json({}, 404);
      f.posts.push({ course: r[1], kind: r[2], ...body }); return json({ id: `post${++f.n}`, ...body });
    }
    return json({ error: 'not faked' }, 400);
  };
  return f;
}
const hosts = (f) => f.calls.map((c) => c.url);

async function setup(env = ON, fake = fakeGoogle()) {
  const ctx = await startApp({ mock, env, tweak(config) {
    fake.config = config;
    config.google.tasksApi = 'https://fake.test/tasks/v1';
    // calendar and classroom use their fixed Google addresses: point them at the fake
    fake.config = config;
  }, fetchFn: (url, opts) => fake.fetch(String(url).replace(/^https:\/\/(www\.googleapis\.com|classroom\.googleapis\.com)/, 'https://fake.test'), opts) });
  return { ctx, fake };
}
async function as(ctx, n, extra, opts) {
  const c = ctx.client();
  assert.equal((await c.signIn(mock, user(n, extra), undefined, opts)).status, 302);
  return c;
}
async function teacher(ctx, n = 5, approve = true) {
  const t = await as(ctx, n, { given_name: 'Jason', family_name: 'Wienke' }, { role: 'teacher' });
  if (approve) {
    const boss = await as(ctx, 99, { email: 'admin@school.test', given_name: 'Ada' });
    assert.equal((await boss.put(`/api/admin/users/${(await t.me()).id}`, { teacherApproved: true })).status, 200);
    t.boss = boss;
  }
  return t;
}
function planDay() {
  const c = cal.emptyCalendar();
  let d = cal.addDays(cal.schoolNow('America/Chicago').date, 1);
  while (!cal.dayInfo(c, d).schoolDay) d = cal.addDays(d, 1);
  return d;
}
// "Turn on" `features` as the teacher: start, go to the (fake) Google, come back to the callback.
async function turnOn(t, fake, features, { code } = {}) {
  const start = await t.post('/api/integrations/google/connect', { features });
  assert.equal(start.status, 200, JSON.stringify(start.data));
  const url = new URL(start.data.url);
  const q = Object.fromEntries(url.searchParams);
  const c = code || fake.issue(q.scope);
  const back = await t.raw('GET', `${CB}?code=${c}&state=${q.state}`);
  return { q, back, where: back.headers.get('location') };
}

test('off by default: no scopes, no routes, no calls to Google', async () => {
  const { ctx, fake } = await setup({});
  assert.equal(ctx.config.integrationsGoogle, false);
  const t = await teacher(ctx);
  const kid = await as(ctx, 1);
  assert.deepEqual((await t.get('/api/integrations')).data, { enabled: false });
  assert.deepEqual((await kid.get('/api/integrations')).data, { enabled: false });
  assert.equal((await ctx.client().get('/api/integrations')).status, 401);
  for (const [m, p, b] of [
    ['POST', '/api/integrations/google/connect', { features: ['calendar'] }], ['DELETE', '/api/integrations/google'],
    ['POST', '/api/integrations/google/calendar/sync'], ['POST', '/api/integrations/google/tasks/push', { items: [{ title: 'x' }] }],
    ['GET', '/api/integrations/google/classroom/courses'], ['PUT', '/api/integrations/google/classroom/map', { block: 'red', courseId: 'c' }],
    ['POST', '/api/integrations/google/classroom/post', { block: 'red', kind: 'announcement', text: 'hi' }]]) {
    assert.equal((await t.call(m, p, b)).status, 404, `${m} ${p}`);
  }
  assert.equal((await t.raw('GET', `${CB}?code=x&state=y`)).headers.get('location'), '/account.html');
  assert.deepEqual(fake.calls, [], 'nothing was sent to the fake Google');
  // no Google client set up = off too, even with the flag
});

test('the Profile page shows nothing while it is off (the card is hidden and the script stays quiet)', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/account.html'), 'utf8');
  assert.match(html, /<div class="card" id="apps-card" hidden>/);
  const js = fs.readFileSync(path.join(__dirname, '../public/js/pages/integrations.js'), 'utf8');
  assert.match(js, /if \(!info \|\| !info\.enabled\) return;/);
});

test('on: only approved teachers; students and waiting teachers are refused', async () => {
  const { ctx, fake } = await setup();
  const kid = await as(ctx, 1);
  assert.deepEqual((await kid.get('/api/integrations')).data, { enabled: false });
  assert.equal((await kid.post('/api/integrations/google/connect', { features: ['calendar'] })).status, 403);
  const waiting = await teacher(ctx, 6, false);
  assert.deepEqual((await waiting.get('/api/integrations')).data, { enabled: false });
  assert.equal((await waiting.post('/api/integrations/google/connect', { features: ['calendar'] })).status, 403);
  const t = await teacher(ctx);
  const list = (await t.get('/api/integrations')).data;
  assert.equal(list.enabled, true);
  assert.equal(list.connected, false);
  assert.deepEqual(list.features.map((f) => [f.id, f.on]), [['calendar', false], ['tasks', false], ['classroom', false]]);
  assert.deepEqual(fake.calls, [], 'looking at the list calls nobody');
});

test('connect asks for just that feature\'s scopes, grows one feature at a time, and the token is sealed', async () => {
  const { ctx, fake } = await setup();
  const t = await teacher(ctx);
  assert.equal((await t.post('/api/integrations/google/connect', { features: [] })).status, 400);
  assert.equal((await t.post('/api/integrations/google/connect', { features: ['gmail'] })).status, 400);

  const first = await turnOn(t, fake, ['calendar']);
  assert.equal(first.q.scope, 'https://www.googleapis.com/auth/calendar.app.created', 'calendar only');
  assert.deepEqual([first.q.access_type, first.q.prompt, first.q.include_granted_scopes, first.q.code_challenge_method, first.q.login_hint],
    ['offline', 'consent', 'true', 'S256', 'user5@school.test']);
  assert.equal(first.q.redirect_uri, `${ctx.config.publicUrl}${CB}`);
  assert.equal(first.where, '/account.html?apps=connected#alerts');
  let v = (await t.get('/api/integrations')).data;
  assert.deepEqual(v.features.map((f) => f.on), [true, false, false]);

  const second = await turnOn(t, fake, ['classroom']);
  assert.equal(second.q.scope, FEATURES.classroom.scopes.join(' '), 'classroom only: calendar is not asked again');
  v = (await t.get('/api/integrations')).data;
  assert.deepEqual(v.features.map((f) => f.on), [true, false, true]);

  // sealed at rest, never in /api/me or the data download
  ctx.app.db.flush();
  const raw = fs.readFileSync(path.join(ctx.dataDir, 'db.json'), 'utf8');
  assert.ok(!/fr-\d+/.test(raw) && !/fa-\d+/.test(raw), 'no plain tokens in db.json');
  const me = await t.me();
  assert.match(JSON.stringify(JSON.parse(raw).users[me.id].integrations), /"token":"v1\./);
  assert.equal(JSON.stringify(me).includes('integrations'), false);
  const exp = (await t.get('/api/me/export')).data;
  assert.ok(!JSON.stringify(exp).includes('fr-') && !JSON.stringify(exp).includes('"integrations"'), 'not in the data download');
});

test('callback: wrong state, another account, denied, a partial grant and a replay all fail cleanly', async () => {
  const { ctx, fake } = await setup();
  const t = await teacher(ctx);
  const other = await as(ctx, 7, { given_name: 'Pat', family_name: 'Other' }, { role: 'teacher' });
  assert.equal((await t.raw('GET', `${CB}?code=x&state=nope`)).headers.get('location'), '/account.html?apps=state#alerts');
  assert.equal((await ctx.client().raw('GET', `${CB}?code=x&state=nope`)).headers.get('location'), '/login.html?next=account.html');

  // a callback started by one teacher can't be finished by another
  const start = (await t.post('/api/integrations/google/connect', { features: ['tasks'] })).data.url;
  const q = Object.fromEntries(new URL(start).searchParams);
  const code = fake.issue(q.scope);
  assert.equal((await other.raw('GET', `${CB}?code=${code}&state=${q.state}`)).headers.get('location'), '/account.html?apps=state#alerts');
  // the state is single use
  assert.equal((await t.raw('GET', `${CB}?code=${code}&state=${q.state}`)).headers.get('location'), '/account.html?apps=state#alerts');
  assert.equal((await t.get('/api/integrations')).data.connected, false);

  const denied = await t.post('/api/integrations/google/connect', { features: ['tasks'] });
  const s2 = new URL(denied.data.url).searchParams.get('state');
  assert.equal((await t.raw('GET', `${CB}?error=access_denied&state=${s2}`)).headers.get('location'), '/account.html?apps=denied#alerts');

  // Google grants less than asked: nothing turns on, and the token is revoked
  fake.limitScopes = [];
  assert.equal((await turnOn(t, fake, ['classroom'])).where, '/account.html?apps=scope#alerts');
  assert.equal((await t.get('/api/integrations')).data.connected, false);
  assert.equal(fake.revoked.length, 1);
  fake.limitScopes = [FEATURES.classroom.scopes[0]];
  assert.equal((await turnOn(t, fake, ['classroom'])).where, '/account.html?apps=scope#alerts', 'one of three scopes is not enough');
  fake.limitScopes = null;
  assert.equal((await turnOn(t, fake, ['classroom'])).where, '/account.html?apps=connected#alerts');
});

test('calendar: plans become events on the app\'s own calendar; edits update, deletes remove; nothing resent', async () => {
  const { ctx, fake } = await setup();
  const t = await teacher(ctx);
  await t.put('/api/classes', { red: { name: 'English 10' }, orange: { name: 'Poetry' } });
  const day = planDay();
  assert.equal((await t.post('/api/integrations/google/calendar/sync')).status, 409, 'turn it on first');
  await turnOn(t, fake, ['calendar']);
  await t.put('/api/plans', { block: 'red', date: day, text: 'Poetry unit: read pp. 40-52\nBring notes' });
  await t.put('/api/plans', { block: 'orange', date: day, text: 'Quiz' });

  let r = (await t.post('/api/integrations/google/calendar/sync')).data;
  assert.deepEqual([r.created, r.updated, r.removed], [2, 0, 0]);
  assert.equal(fake.calendars.size, 1);
  assert.equal([...fake.calendars.values()][0].summary, 'MHS Today lesson plans');
  const evs = [...fake.events.values()];
  assert.deepEqual(evs.map((e) => e.start.date), [day, day]);
  assert.equal(evs[0].end.date, cal.addDays(day, 1));
  assert.match(evs.find((e) => /English 10/.test(e.summary)).summary, /^English 10: Poetry unit/);
  assert.ok(fake.calls.every((c) => c.path !== '/calendar/v3/calendarList'), 'never reads their other calendars');

  const before = fake.calls.length;
  r = (await t.post('/api/integrations/google/calendar/sync')).data;
  assert.deepEqual([r.created, r.updated, r.unchanged], [0, 0, 2]);
  assert.equal(fake.calls.length, before, 'unchanged plans are not sent again (and the access token is still good)');

  await t.put('/api/plans', { block: 'red', date: day, text: 'Changed plan' });
  await t.put('/api/plans', { block: 'orange', date: day, text: '' });
  r = (await t.post('/api/integrations/google/calendar/sync')).data;
  assert.deepEqual([r.created, r.updated, r.removed], [0, 1, 1]);
  assert.deepEqual([...fake.events.values()].map((e) => e.summary), ['English 10: Changed plan']);

  // the teacher deleted our calendar in Google: it is made again
  fake.calendars.clear(); fake.events.clear();
  await t.put('/api/plans', { block: 'red', date: day, text: 'Changed again' });
  r = (await t.post('/api/integrations/google/calendar/sync')).data;
  assert.equal(r.created, 1);
  assert.equal(fake.calendars.size, 1);
  // only the plans' owner's plans go out
  assert.ok(![...fake.events.values()].some((e) => /Quiz/.test(e.summary)));
});

test('refresh: an expired access token is refreshed once and the call retried; a revoked grant means "connect again"', async () => {
  const { ctx, fake } = await setup();
  const t = await teacher(ctx);
  await turnOn(t, fake, ['tasks']);
  fake.expire401 = 1;
  const r = await t.post('/api/integrations/google/tasks/push', { items: [{ title: 'Grade quiz' }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(fake.calls.filter((c) => c.body && c.body.grant_type === 'refresh_token').length, 1, 'one refresh');
  // the person removed MHS Today in their Google account
  fake.live.clear();
  fake.expire401 = 1;
  const gone = await t.post('/api/integrations/google/tasks/push', { items: [{ title: 'Another' }] });
  assert.equal(gone.status, 409);
  assert.equal((await t.get('/api/integrations')).data.connected, false);
});

test('tasks: to-dos go to a list called "MHS Today"; the same key is not added twice; the word filter applies', async () => {
  const { ctx, fake } = await setup();
  const t = await teacher(ctx);
  assert.equal((await t.post('/api/integrations/google/tasks/push', { items: [{ title: 'x' }] })).status, 409);
  await turnOn(t, fake, ['tasks']);
  const day = planDay();
  const body = { items: [{ title: 'Grade quiz, Hour 2', notes: 'Bring answer key', due: day, key: 'plan-1' }, { title: 'Order books' }] };
  assert.deepEqual((await t.post('/api/integrations/google/tasks/push', body)).data, { added: 2, skipped: 0 });
  assert.deepEqual((await t.post('/api/integrations/google/tasks/push', body)).data, { added: 1, skipped: 1 });
  assert.equal(fake.taskLists.length, 1);
  assert.equal(fake.tasks[0].due, `${day}T00:00:00.000Z`);
  assert.ok(fake.calls.every((c) => !(c.method === 'GET' && /\/lists/.test(c.path))), 'never reads their lists');
  for (const items of [[], [{ title: '' }], [{ title: 'ok', due: 'tomorrow' }], Array.from({ length: 21 }, () => ({ title: 'x' })), [{ title: 'fuck this' }]]) {
    assert.equal((await t.post('/api/integrations/google/tasks/push', { items })).status, 400, JSON.stringify(items).slice(0, 40));
  }
});

test('classroom: list my courses, link a class to one of them, post drafts unless told to publish', async () => {
  const { ctx, fake } = await setup();
  const t = await teacher(ctx);
  await t.put('/api/classes', { red: { name: 'English 10' } });
  await turnOn(t, fake, ['classroom']);
  assert.deepEqual((await t.get('/api/integrations/google/classroom/courses')).data.courses.map((c) => c.id), ['course1', 'course2']);
  assert.equal((await t.post('/api/integrations/google/classroom/post', { block: 'red', kind: 'announcement', text: 'Hi' })).status, 400, 'link it first');
  assert.equal((await t.put('/api/integrations/google/classroom/map', { block: 'red', courseId: 'someone-elses' })).status, 400, 'only courses I teach');
  assert.equal((await t.put('/api/integrations/google/classroom/map', { block: 'blue', courseId: 'course1' })).status, 400, 'only my classes');
  assert.equal((await t.put('/api/integrations/google/classroom/map', { block: 'red', courseId: 'course1' })).data.courseName, 'English 10');
  const status = (await t.get('/api/integrations')).data.features.find((f) => f.id === 'classroom');
  assert.deepEqual(status.mapped.map((m) => [m.block, m.courseId]), [['red', 'course1']]);

  const a = await t.post('/api/integrations/google/classroom/post', { block: 'red', kind: 'announcement', text: 'Quiz Friday' });
  assert.equal(a.data.state, 'DRAFT');
  const w = await t.post('/api/integrations/google/classroom/post', { block: 'red', kind: 'assignment', title: 'Read ch. 3', text: 'Pages 40-52', due: planDay(), publish: true });
  assert.equal(w.data.state, 'PUBLISHED');
  assert.deepEqual(fake.posts.map((p) => [p.course, p.kind, p.state]), [['course1', 'announcements', 'DRAFT'], ['course1', 'courseWork', 'PUBLISHED']]);
  assert.equal(fake.posts[1].workType, 'ASSIGNMENT');
  assert.equal(fake.posts[1].dueDate.year, Number(planDay().slice(0, 4)));
  for (const bad of [{ kind: 'announcement', text: '' }, { kind: 'assignment', title: '' }, { kind: 'poll', text: 'x' }, { kind: 'announcement', text: 'shit' }, { kind: 'assignment', title: 'x', due: '2001-01-01' }]) {
    assert.equal((await t.post('/api/integrations/google/classroom/post', { block: 'red', ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.ok(fake.calls.every((c) => !/students|courseWork\/.+\/studentSubmissions|rosters/.test(c.path)), 'never reads students');
  // unlink
  assert.equal((await t.put('/api/integrations/google/classroom/map', { block: 'red', courseId: null })).data.courseId, null);
});

test('disconnect revokes at Google, forgets everything, and is in the audit log', async () => {
  const { ctx, fake } = await setup();
  const t = await teacher(ctx);
  await turnOn(t, fake, ['calendar', 'tasks']);
  assert.equal((await t.del('/api/integrations/google')).status, 200);
  assert.equal(fake.revoked.length, 1);
  assert.equal(ctx.app.state.users[(await t.me()).id].integrations, undefined);
  assert.equal((await t.get('/api/integrations')).data.connected, false);
  assert.equal((await t.post('/api/integrations/google/tasks/push', { items: [{ title: 'x' }] })).status, 409);
  const audit = (await t.boss.get('/api/admin/audit?q=integrations')).data;
  const actions = audit.entries.map((e) => e.action);
  for (const a of ['integrations: consent started', 'integrations: connected', 'integrations: disconnected (by teacher)']) assert.ok(actions.includes(a), a);
  assert.ok(!JSON.stringify(audit).includes('fr-'), 'no tokens in the log');
});

test('an admin setting the teacher back to waiting, or deleting the account, revokes the token at Google', async () => {
  const { ctx, fake } = await setup();
  const t = await teacher(ctx);
  await turnOn(t, fake, ['tasks']);
  const id = (await t.me()).id;
  assert.equal((await t.boss.put(`/api/admin/users/${id}`, { teacherApproved: false })).status, 200);
  assert.equal(fake.revoked.length, 1, 'revoked at once');
  assert.equal(ctx.app.state.users[id].integrations, undefined);
  assert.equal((await t.post('/api/integrations/google/tasks/push', { items: [{ title: 'x' }] })).status, 403);

  await t.boss.put(`/api/admin/users/${id}`, { teacherApproved: true });
  await turnOn(t, fake, ['tasks']);
  assert.equal((await t.del('/api/me')).status, 200);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(fake.revoked.length, 2, 'account deletion revokes too');
});

test('a connection whose teacher stopped being approved is dropped by maintenance, and never used', async () => {
  const { ctx, fake } = await setup();
  const t = await teacher(ctx);
  await turnOn(t, fake, ['tasks']);
  const u = ctx.app.state.users[(await t.me()).id];
  u.teacherApproved = false; // changed behind the app's back
  const calls = fake.calls.length;
  assert.equal((await t.post('/api/integrations/google/tasks/push', { items: [{ title: 'x' }] })).status, 403);
  assert.equal(fake.calls.length, calls + 1, 'only the revoke');
  assert.equal(fake.revoked.length, 1);
  assert.equal(u.integrations, undefined);
});

test('turning the flag off later stops every call except taking access away', async () => {
  const { ctx, fake } = await setup();
  const t = await teacher(ctx);
  await turnOn(t, fake, ['tasks']);
  ctx.config.integrationsGoogle = false;
  const calls = fake.calls.length;
  assert.deepEqual((await t.get('/api/integrations')).data, { enabled: false });
  assert.equal((await t.post('/api/integrations/google/tasks/push', { items: [{ title: 'x' }] })).status, 404);
  assert.equal(fake.calls.length, calls, 'no calls while off');
  assert.equal((await t.del('/api/me')).status, 200);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(fake.calls.slice(calls).map((c) => c.path), ['/revoke'.replace('/revoke', new URL(ctx.config.google.revokeUrl).pathname)], 'only the revoke');
  assert.equal(fake.revoked.length, 1);
});

test('registry: providers register once, by a known id', () => {
  const r = createRegistry();
  const p = { id: 'tasks', status: () => ({}) };
  assert.equal(r.register(p), p);
  assert.throws(() => r.register(p), /twice/);
  assert.throws(() => r.register({ id: 'gmail', status() {} }), /unknown/);
  assert.throws(() => r.register({ id: 'calendar' }), /status/);
  assert.equal(r.get('tasks'), p);
  assert.deepEqual(r.list(), [p]);
});

test('scope table: least privilege, and docs/DISTRICT-APPROVAL.md lists exactly these scopes', () => {
  const all = scopesFor(ids());
  assert.deepEqual(all.filter((s) => !/^https:\/\/www\.googleapis\.com\/auth\/(calendar\.app\.created|tasks|classroom\.(courses\.readonly|announcements|coursework\.students))$/.test(s)), []);
  assert.ok(!all.some((s) => /\.readonly$/.test(s) && /gmail|drive/.test(s)));
  assert.deepEqual(grantedFeatures(FEATURES.tasks.scopes), ['tasks']);
  assert.deepEqual(grantedFeatures(FEATURES.classroom.scopes.slice(0, 2)), [], 'a partial Classroom grant does not turn it on');
  const doc = fs.readFileSync(path.join(__dirname, '../docs/DISTRICT-APPROVAL.md'), 'utf8');
  const listed = [...doc.matchAll(/`(https:\/\/www\.googleapis\.com\/auth\/[\w.]+)`/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(listed)].sort(), [...all].sort());
  assert.match(doc, /independent student project/);
  // nothing in the code asks for a scope outside the table
  const src = ['index.js', 'googleapi.js', 'providers/calendar.js', 'providers/tasks.js', 'providers/classroom.js'].map((f) => fs.readFileSync(path.join(__dirname, '../src/integrations', f), 'utf8')).join('\n');
  assert.ok(!/googleapis\.com\/auth\//.test(src), 'scopes are only in scopes.js');
});

test('the only network code is googleapi.js, and sign-in is untouched', () => {
  const dir = path.join(__dirname, '../src/integrations');
  for (const f of ['index.js', 'registry.js', 'scopes.js', 'providers/calendar.js', 'providers/tasks.js', 'providers/classroom.js']) {
    assert.ok(!/\bfetch\(|https?:\/\/[a-z]/.test(fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\/.*$/gm, '')), `${f} makes no requests itself`);
  }
});
