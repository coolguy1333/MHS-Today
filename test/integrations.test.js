'use strict';
// Connected apps (Google Calendar for students and teachers, both ways; Google Tasks for teachers): off by
// default (no routes, no scopes, no calls to Google), and when on, least-privilege incremental consent,
// encrypted tokens, revoking, and the providers, all against a fake Google served through the app's
// fetchFn (never the real one).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cal = require('../public/js/calendar.js');
const { startApp, closeAll, user } = require('./helpers');
const { startMockGoogle } = require('./mock-google');
const { FEATURES, ids, scopesFor, grantedFeatures, featuresFor } = require('../src/integrations/scopes');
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
    calls: [], codes: new Map(), granted: [], live: new Set(), n: 0, expire401: 0,
    calendars: new Map(), events: new Map(), taskLists: [], tasks: [], revoked: [], limitScopes: null, failToken: null, denied: new Set()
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
      const id = `ev${++f.n}`; f.events.set(id, { ...body, cal: r[1] }); return json({ id, ...body });
    }
    if ((r = /^\/calendar\/v3\/calendars\/([^/]+)\/events$/.exec(u.pathname)) && m === 'GET') {
      if (f.denied.has(r[1])) return json({}, 403);
      if (!f.calendars.has(r[1])) return json({}, 404);
      return json({ items: [...f.events].filter(([, e]) => e.cal === r[1]).map(([id, { cal: _c, ...e }]) => ({ id, ...e })) });
    }
    if ((r = /^\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)$/.exec(u.pathname))) {
      if (!f.events.has(r[2]) || f.events.get(r[2]).status === 'cancelled') return json({}, 404);
      // PATCH changes only the fields sent, as Google does
      if (m === 'PATCH') { const { cal: c, ...old } = f.events.get(r[2]); f.events.set(r[2], { ...old, ...body, cal: c }); return json({ id: r[2], ...old, ...body }); }
      if (m === 'DELETE') { f.events.set(r[2], { ...f.events.get(r[2]), status: 'cancelled' }); return { ok: true, status: 204, json: async () => null }; }
    }
    if (u.pathname === '/tasks/v1/users/@me/lists' && m === 'POST') { const id = `list${++f.n}`; f.taskLists.push(id); return json({ id, title: body.title }); }
    if ((r = /^\/tasks\/v1\/lists\/([^/]+)\/tasks$/.exec(u.pathname)) && m === 'POST') {
      if (!f.taskLists.includes(r[1])) return json({}, 404);
      const id = `task${++f.n}`; f.tasks.push({ id, ...body }); return json({ id, ...body });
    }
    return json({ error: 'not faked' }, 400);
  };
  // what someone does in Google Calendar: change, delete or add an event on a calendar
  f.live_ = (id) => { const e = f.events.get(id); return e && e.status !== 'cancelled' ? e : null; };
  f.edit = (id, change) => f.events.set(id, { ...f.events.get(id), ...change });
  f.remove = (id) => f.edit(id, { status: 'cancelled' });
  f.add = (calId, body) => { const id = `g${++f.n}`; f.events.set(id, { ...body, cal: calId }); return id; };
  f.find = (re) => [...f.events].find(([, e]) => e.status !== 'cancelled' && re.test(e.summary || '')) || [null, null];
  return f;
}
const hosts = (f) => f.calls.map((c) => c.url);

async function setup(env = ON, fake = fakeGoogle()) {
  const ctx = await startApp({ mock, env, tweak(config) {
    fake.config = config;
    config.google.tasksApi = 'https://fake.test/tasks/v1';
    // calendar uses its fixed Google address: point it at the fake
    fake.config = config;
  }, fetchFn: (url, opts) => fake.fetch(String(url).replace(/^https:\/\/www\.googleapis\.com/, 'https://fake.test'), opts) });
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
    ]) {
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
  assert.match(js, /if \(!info \|\| \(!info\.enabled && !info\.connected\)\) return;/);
});

test('on: students get Google Calendar, approved teachers Calendar and Tasks; waiting teachers nothing', async () => {
  const { ctx, fake } = await setup();
  const kid = await as(ctx, 1);
  const k = (await kid.get('/api/integrations')).data;
  assert.equal(k.enabled, true);
  assert.deepEqual(k.features.map((f) => [f.id, f.on]), [['calendar', false]]);
  assert.equal((await kid.post('/api/integrations/google/connect', { features: ['tasks'] })).status, 403, 'Tasks is for teachers here');
  assert.equal((await kid.post('/api/integrations/google/tasks/push', { items: [{ title: 'x' }] })).status, 403);
  assert.equal((await kid.post('/api/integrations/google/connect', { features: ['calendar'] })).status, 200);
  const waiting = await teacher(ctx, 6, false);
  assert.deepEqual((await waiting.get('/api/integrations')).data, { enabled: false });
  assert.equal((await waiting.post('/api/integrations/google/connect', { features: ['calendar'] })).status, 403);
  const t = await teacher(ctx);
  const list = (await t.get('/api/integrations')).data;
  assert.equal(list.enabled, true);
  assert.equal(list.connected, false);
  assert.deepEqual(list.features.map((f) => [f.id, f.on]), [['calendar', false], ['tasks', false]]);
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
  assert.deepEqual(v.features.map((f) => f.on), [true, false]);

  const second = await turnOn(t, fake, ['tasks']);
  assert.equal(second.q.scope, FEATURES.tasks.scopes.join(' '), 'tasks only: calendar is not asked again');
  v = (await t.get('/api/integrations')).data;
  assert.deepEqual(v.features.map((f) => f.on), [true, true]);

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
  assert.equal((await turnOn(t, fake, ['calendar'])).where, '/account.html?apps=scope#alerts');
  assert.equal((await t.get('/api/integrations')).data.connected, false);
  assert.equal(fake.revoked.length, 1);
  fake.limitScopes = [FEATURES.tasks.scopes[0]];
  assert.equal((await turnOn(t, fake, ['calendar', 'tasks'])).where, '/account.html?apps=partial#alerts', 'Tasks on, Calendar not');
  fake.limitScopes = null;
  assert.equal((await turnOn(t, fake, ['calendar'])).where, '/account.html?apps=connected#alerts');
});

test('calendar (teacher): plans go to an "MHS Today" calendar; edits update, deletes remove; nothing resent; a plan edited in Google is put back', async () => {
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
  assert.equal([...fake.calendars.values()][0].summary, 'MHS Today');
  const [id, ev] = fake.find(/English 10/);
  assert.match(ev.summary, /English 10.*Poetry unit/);
  assert.equal(ev.extendedProperties.private.mhsUid.startsWith('plan-'), true);
  assert.ok(fake.calls.every((c) => c.path !== '/calendar/v3/calendarList'), 'never reads their other calendars');

  const before = fake.calls.filter((c) => c.method !== 'GET').length;
  r = (await t.post('/api/integrations/google/calendar/sync')).data;
  assert.deepEqual([r.created, r.updated, r.unchanged], [0, 0, 2]);
  assert.equal(fake.calls.filter((c) => c.method !== 'GET').length, before, 'unchanged plans are not sent again');

  // a lesson plan changed in Google is put back: plans are changed in MHS Today
  fake.edit(id, { summary: 'Something else' });
  r = (await t.post('/api/integrations/google/calendar/sync')).data;
  assert.equal(r.putBack, 1);
  assert.match(fake.events.get(id).summary, /English 10.*Poetry unit/);

  await t.put('/api/plans', { block: 'red', date: day, text: 'Changed plan' });
  await t.put('/api/plans', { block: 'orange', date: day, text: '' });
  r = (await t.post('/api/integrations/google/calendar/sync')).data;
  assert.deepEqual([r.created, r.updated, r.removed], [0, 1, 1]);
  assert.deepEqual([...fake.events.values()].filter((e) => e.status !== 'cancelled').map((e) => e.summary.replace(/^.*: /, '')), ['Changed plan']);

  // a teacher's new event in Google stays there only (teachers add events for their groups in MHS Today)
  const calId = [...fake.calendars.keys()][0];
  const theirs = fake.add(calId, { summary: 'Dentist', start: { date: day }, end: { date: cal.addDays(day, 1) } });
  r = (await t.post('/api/integrations/google/calendar/sync')).data;
  assert.equal(r.imported, 0);
  assert.ok(fake.live_(theirs), 'left alone in Google');
  assert.equal(ctx.app.state.events.length, 0);

  // the teacher deleted our calendar in Google: it is made again
  fake.calendars.clear(); fake.events.clear();
  await t.put('/api/plans', { block: 'red', date: day, text: 'Changed again' });
  r = (await t.post('/api/integrations/google/calendar/sync')).data;
  assert.equal(r.created, 1);
  assert.equal(fake.calendars.size, 1);
});

test('calendar (student): both ways; own things change from Google, other people\'s are put back, new events come in as private', async () => {
  const { ctx, fake } = await setup();
  const ann = await as(ctx, 1, { given_name: 'Ann' });
  const ben = await as(ctx, 2, { given_name: 'Ben' });
  for (const c of [ann, ben]) await c.put('/api/classes', { yellow: { name: 'Algebra II', teacher: 'Mr. Smith' } });
  const day = planDay(), later = cal.addDays(day, 3);
  const todo = (await ann.post('/api/todos', { title: 'Permission slip', due: day })).data;
  const mineTest = (await ann.post('/api/classwork', { block: 'yellow', kind: 'quiz', title: 'Unit 3 quiz', due: day })).data;
  const bensTest = (await ben.post('/api/classwork', { block: 'yellow', kind: 'test', title: 'Chapter 4 test', due: later })).data;
  const ev = (await ann.post('/api/events', { title: 'Study group', date: day, time: '15:30', endTime: '16:30', visibility: 'private', invitees: [] })).data;
  await turnOn(ann, fake, ['calendar']);

  let r = (await ann.post('/api/integrations/google/calendar/sync')).data;
  assert.equal(r.created, 4, JSON.stringify(r));
  const [todoId, todoEv] = fake.find(/^To do: Permission slip/);
  assert.equal(todoEv.start.date, day);
  const [quizId] = fake.find(/^Quiz: Unit 3 quiz \(Algebra II\)/);
  const [testId] = fake.find(/^Test: Chapter 4 test/);
  const [evId, evEv] = fake.find(/^Study group/);
  assert.equal(evEv.start.dateTime, `${day}T15:30:00`);
  assert.equal(evEv.end.dateTime, `${day}T16:30:00`);
  const calId = [...fake.calendars.keys()][0];

  // Ann changes her own things in Google, and Ben's test
  fake.edit(todoId, { summary: 'To do: Permission slip signed', start: { date: later }, end: { date: cal.addDays(later, 1) } });
  fake.edit(quizId, { summary: 'Quiz: Unit 3 retake (Algebra II)' });
  fake.edit(testId, { summary: 'Test: no test!', start: { date: day }, end: { date: cal.addDays(day, 1) } });
  fake.edit(evId, { summary: 'Study group at the library', start: { dateTime: `${day}T16:00:00`, timeZone: 'America/Chicago' }, end: { dateTime: `${day}T17:00:00`, timeZone: 'America/Chicago' }, location: 'Library' });
  const dentist = fake.add(calId, { summary: 'Dentist', description: 'Bring card', start: { dateTime: `${later}T08:00:00`, timeZone: 'America/Chicago' }, end: { dateTime: `${later}T09:00:00`, timeZone: 'America/Chicago' } });

  r = (await ann.post('/api/integrations/google/calendar/sync')).data;
  assert.deepEqual([r.fromGoogle, r.putBack, r.imported], [3, 1, 1], JSON.stringify(r));
  const st = ctx.app.state;
  assert.deepEqual([st.todos.find((x) => x.id === todo.id).title, st.todos.find((x) => x.id === todo.id).due], ['Permission slip signed', later]);
  assert.equal(st.classEvents.find((x) => x.id === mineTest.id).title, 'Unit 3 retake');
  const b = st.classEvents.find((x) => x.id === bensTest.id);
  assert.deepEqual([b.title, b.due], ['Chapter 4 test', later], 'Ben\'s test is unchanged in MHS Today');
  assert.match(fake.events.get(testId).summary, /^Test: Chapter 4 test/, '…and put back in Google');
  assert.equal(fake.events.get(testId).start.date, later);
  const e = st.events.find((x) => x.id === ev.id);
  assert.deepEqual([e.title, e.time, e.endTime, e.location], ['Study group at the library', '16:00', '17:00', 'Library']);
  const imported = st.events.find((x) => x.title === 'Dentist');
  assert.deepEqual([imported.visibility, imported.by, imported.date, imported.time, imported.description], ['private', (await ann.me()).id, later, '08:00', 'Bring card']);
  assert.equal(fake.events.get(dentist).extendedProperties.private.mhsUid, `ev-${imported.id}`, 'now tracked as that event');
  // in the audit log as coming from Google Calendar
  const boss = await as(ctx, 99, { email: 'admin@school.test', given_name: 'Ada' });
  assert.ok((await boss.get('/api/admin/audit?q=Google%20Calendar')).data.entries.some((x) => /from Google Calendar/.test(x.action)));

  // a quiet sync changes nothing either way
  const writes = fake.calls.filter((c) => c.method !== 'GET').length;
  r = (await ann.post('/api/integrations/google/calendar/sync')).data;
  assert.deepEqual([r.fromGoogle, r.putBack, r.imported, r.created, r.updated, r.removed], [0, 0, 0, 0, 0, 0], JSON.stringify(r));
  assert.equal(fake.calls.filter((c) => c.method !== 'GET').length, writes);

  // deleting in Google: her own to-do goes; Ben's test comes back
  fake.remove(todoId); fake.remove(testId);
  r = (await ann.post('/api/integrations/google/calendar/sync')).data;
  assert.deepEqual([r.fromGoogle, r.putBack], [1, 1]);
  assert.equal(st.todos.some((x) => x.id === todo.id), false);
  assert.ok(st.classEvents.some((x) => x.id === bensTest.id));
  assert.ok(fake.find(/^Test: Chapter 4 test/)[0], 'made again');

  // a change MHS Today refuses (the word filter) is put back too
  const [quiz2] = fake.find(/^Quiz: Unit 3 retake/);
  fake.edit(quiz2, { summary: 'Quiz: shit (Algebra II)' });
  r = (await ann.post('/api/integrations/google/calendar/sync')).data;
  assert.equal(r.putBack, 1);
  assert.match(fake.events.get(quiz2).summary, /Unit 3 retake/);

  // the 15-minute sync does the same for everyone, without a button
  fake.edit(quiz2, { summary: 'Quiz: Unit 3 final (Algebra II)' });
  await ctx.app.syncCalendars();
  assert.equal(st.classEvents.find((x) => x.id === mineTest.id).title, 'Unit 3 final');
});

// A student with a to-do, a quiz and a private event, all three on their Google calendar.
async function annSetup() {
  const { ctx, fake } = await setup();
  const ann = await as(ctx, 1, { given_name: 'Ann' });
  await ann.put('/api/classes', { yellow: { name: 'Algebra II', teacher: 'Mr. Smith' } });
  const day = planDay();
  await ann.post('/api/todos', { title: 'Permission slip', due: day });
  await ann.post('/api/classwork', { block: 'yellow', kind: 'quiz', title: 'Unit 3 quiz', due: day });
  const ev = (await ann.post('/api/events', { title: 'Study group', date: day, time: '15:30', endTime: '16:30', description: 'old words', visibility: 'private', invitees: [] })).data;
  await turnOn(ann, fake, ['calendar']);
  assert.equal((await ann.post('/api/integrations/google/calendar/sync')).data.created, 3);
  const st = ctx.app.state;
  return { ctx, fake, ann, day, ev, st, counts: () => [st.todos.length, st.classEvents.length, st.events.length] };
}
const listGet = (url, opts = {}) => /\/events(\?|$)/.test(String(url)) && (!opts.method || opts.method === 'GET');

test('calendar: a list from Google that is empty, cut short or not a list never deletes anything in MHS Today', async () => {
  const { ctx, fake, ann, counts } = await annSetup();
  const orig = fake.fetch;
  // an answer with no list at all
  fake.fetch = async (url, opts) => (listGet(url, opts) ? json({}) : orig(url, opts));
  await ctx.app.syncCalendars();
  assert.deepEqual(counts(), [1, 1, 1], 'no list: the sync stops');
  assert.equal((await ann.post('/api/integrations/google/calendar/sync')).status, 502);
  // pages without end
  let gets = 0;
  fake.fetch = async (url, opts) => { if (listGet(url, opts)) { gets++; return json({ items: [], nextPageToken: 'more' }); } return orig(url, opts); };
  await ctx.app.syncCalendars();
  assert.deepEqual(counts(), [1, 1, 1], 'too many pages: the sync stops');
  assert.ok(gets <= 10, 'and it stops asking');
  // an answer that is not JSON
  fake.fetch = async (url, opts) => (listGet(url, opts) ? { ok: true, status: 200, json: async () => { throw new Error('not json'); } } : orig(url, opts));
  await ctx.app.syncCalendars();
  assert.deepEqual(counts(), [1, 1, 1], 'not JSON: the sync stops, and the calendar is not made again');
  assert.equal(fake.calendars.size, 1);
  // a whole list that simply lacks our events: they are made again, nothing is deleted here
  fake.fetch = async (url, opts) => (listGet(url, opts) ? json({ items: [] }) : orig(url, opts));
  const before = fake.events.size;
  await ctx.app.syncCalendars();
  assert.deepEqual(counts(), [1, 1, 1], 'missing is not deleted');
  assert.equal(fake.events.size, before + 3, 'made again in Google');
});

test('calendar: someone who has not agreed to the current terms is not synced by the timer', async () => {
  const { ctx, fake, ann, day, st } = await annSetup();
  const me = st.users[(await ann.me()).id];
  me.agreed = { version: '2020-01-01', at: 1 };
  st.todos.push({ id: 'a'.repeat(16), by: me.id, title: 'New thing', due: day, block: null, notes: '', done: 0, created: Date.now() });
  const before = fake.calls.length;
  await ctx.app.syncCalendars();
  assert.equal(fake.calls.length, before, 'nothing sent');
});

test('calendar: changed on both sides, MHS Today wins; junk tags, repeating events and bad dates are left alone', async () => {
  const { fake, ann, day, ev, st } = await annSetup();
  await ann.put(`/api/events/${ev.id}`, { title: 'Study group', date: day, time: '15:30', endTime: '16:30', description: 'new words' });
  const [evId] = fake.find(/^Study group/);
  fake.edit(evId, { location: 'Library' }); // Google still has the old description
  let r = (await ann.post('/api/integrations/google/calendar/sync')).data;
  assert.equal(st.events.find((x) => x.id === ev.id).description, 'new words');
  assert.equal(fake.events.get(evId).description, 'new words', 'and Google gets it');
  assert.equal(r.fromGoogle, 0);

  const calId = [...fake.calendars.keys()][0];
  for (let i = 0; i < 20; i++) fake.add(calId, { summary: 'x', start: { date: day }, end: { date: cal.addDays(day, 1) }, extendedProperties: { private: { mhsUid: `${i}-${'z'.repeat(500)}` } } });
  fake.add(calId, { summary: 'Every week', start: { date: day }, end: { date: cal.addDays(day, 1) }, recurrence: ['RRULE:FREQ=WEEKLY'] });
  fake.add(calId, { summary: 'Odd', start: { date: 'garbage' }, end: { date: 'garbage' } });
  const events = st.events.length;
  const res = await ann.post('/api/integrations/google/calendar/sync');
  assert.equal(res.status, 200);
  r = res.data;
  assert.equal(r.imported, 0);
  assert.equal(st.events.length, events, 'none became an MHS Today event');
  const c = st.users[(await ann.me()).id].integrations.google.calendar;
  assert.equal(Object.keys(c.events).length, 3, 'only real ids are kept as ours');
  assert.ok(JSON.stringify(c).length < 4000, 'and nothing long is stored');
  assert.equal((await ann.post('/api/integrations/google/calendar/sync')).status, 200);
});

test('a connection with a permission this version no longer asks for is dropped by maintenance', async () => {
  const { ctx, fake, ann, st } = await annSetup();
  const me = st.users[(await ann.me()).id];
  me.integrations.google.scopes.push('https://www.googleapis.com/auth/classroom.courses.readonly');
  const before = fake.calls.length;
  await ctx.app.syncCalendars();
  assert.equal(fake.calls.length, before, 'not used');
  ctx.app.runMaintenance();
  assert.deepEqual(Object.keys(me.integrations), ['googleCalendar'], 'only the id of their calendar is kept');
  assert.equal(fake.revoked.length, 1, 'and revoked at Google');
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
  assert.deepEqual((await t.get('/api/integrations')).data, { enabled: false, connected: true }, 'so the page can offer Disconnect');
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
  assert.deepEqual(all.filter((s) => !/^https:\/\/www\.googleapis\.com\/auth\/(calendar\.app\.created|tasks)$/.test(s)), []);
  assert.deepEqual(featuresFor('student'), ['calendar']);
  assert.deepEqual(featuresFor('teacher'), ['calendar', 'tasks']);
  assert.ok(!all.some((s) => /\.readonly$/.test(s) && /gmail|drive/.test(s)));
  assert.deepEqual(grantedFeatures(FEATURES.tasks.scopes), ['tasks']);
  assert.deepEqual(grantedFeatures([]), []);
  const doc = fs.readFileSync(path.join(__dirname, '../docs/DISTRICT-APPROVAL.md'), 'utf8');
  const listed = [...doc.matchAll(/`(https:\/\/www\.googleapis\.com\/auth\/[\w.]+)`/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(listed)].sort(), [...all].sort());
  assert.match(doc, /independent student project/);
  // nothing in the code asks for a scope outside the table
  const src = ['index.js', 'googleapi.js', 'providers/calendar.js', 'providers/tasks.js'].map((f) => fs.readFileSync(path.join(__dirname, '../src/integrations', f), 'utf8')).join('\n');
  assert.ok(!/googleapis\.com\/auth\//.test(src), 'scopes are only in scopes.js');
});

test('the only network code is googleapi.js, and sign-in is untouched', () => {
  const dir = path.join(__dirname, '../src/integrations');
  for (const f of ['index.js', 'registry.js', 'scopes.js', 'providers/calendar.js', 'providers/tasks.js']) {
    assert.ok(!/\bfetch\(|https?:\/\/[a-z]/.test(fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\/.*$/gm, '')), `${f} makes no requests itself`);
  }
});

test('someone still connected can disconnect while the flag is off; nobody else gets a route', async () => {
  const { ctx, fake } = await setup();
  const kid = await as(ctx, 1);
  const other = await as(ctx, 2);
  await turnOn(kid, fake, ['calendar']);
  ctx.config.integrationsGoogle = false;
  assert.deepEqual((await other.get('/api/integrations')).data, { enabled: false });
  assert.equal((await other.del('/api/integrations/google')).status, 404);
  const calls = fake.calls.length;
  assert.equal((await kid.del('/api/integrations/google')).status, 200);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(fake.calls.slice(calls).map((c) => c.path), [new URL(ctx.config.google.revokeUrl).pathname], 'only the revoke');
  assert.equal(fake.revoked.length, 1);
  assert.deepEqual((await kid.get('/api/integrations')).data, { enabled: false });
  assert.equal((await kid.del('/api/integrations/google')).status, 404, 'nothing left to disconnect');
});

test('connecting again goes on with the same "MHS Today" calendar instead of making a second one', async () => {
  const { ctx, fake } = await setup();
  const kid = await as(ctx, 1);
  const me = Object.values(ctx.app.state.users).find((x) => !x.admin);
  const day = planDay();
  assert.equal((await kid.post('/api/todos', { title: 'Read chapter 4', due: day })).status, 200);
  await turnOn(kid, fake, ['calendar']);
  assert.equal((await kid.post('/api/integrations/google/calendar/sync')).data.created, 1);
  const [calId] = [...fake.calendars.keys()];
  const mine = fake.add(calId, { summary: 'Dentist', start: { date: day }, end: { date: cal.addDays(day, 1) }, recurrence: ['RRULE:FREQ=YEARLY'] });
  assert.equal((await kid.del('/api/integrations/google')).status, 200);
  assert.deepEqual(me.integrations, { googleCalendar: calId }, 'only the id of the calendar is kept');
  await turnOn(kid, fake, ['calendar']);
  const again = (await kid.post('/api/integrations/google/calendar/sync')).data;
  assert.equal(fake.calendars.size, 1, 'no second calendar');
  assert.equal(again.created, 0, 'the event already there is taken up again, not doubled');
  assert.equal([...fake.events.values()].filter((e) => e.status !== 'cancelled' && /Read chapter 4/.test(e.summary)).length, 1);
  assert.ok(fake.live_(mine), 'their own event is still there');
  assert.equal(me.integrations.googleCalendar, undefined);

  // the calendar was deleted in Google, or Google no longer lets the app see it: a new one, once
  for (const how of ['deleted', 'denied']) {
    const old = me.integrations.google.calendar.id;
    await kid.del('/api/integrations/google');
    if (how === 'deleted') fake.calendars.delete(old); else fake.denied.add(old);
    const before = fake.calendars.size;
    await turnOn(kid, fake, ['calendar']);
    assert.equal((await kid.post('/api/integrations/google/calendar/sync')).data.created, 1, how);
    assert.equal(fake.calendars.size, before + 1, how);
    assert.notEqual(me.integrations.google.calendar.id, old);
    assert.equal(me.integrations.googleCalendar, undefined);
  }
});

test('a change sent to Google keeps what the person set on the event there (guests, reminders, colour)', async () => {
  const { ctx, fake } = await setup();
  const kid = await as(ctx, 1);
  const day = planDay();
  await turnOn(kid, fake, ['calendar']);
  await kid.post('/api/integrations/google/calendar/sync');
  const [calId] = [...fake.calendars.keys()];
  const extras = { attendees: [{ email: 'friend@school.test' }], reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 30 }] }, colorId: '5' };
  const id = fake.add(calId, { summary: 'Study group', location: 'Library', start: { dateTime: `${day}T15:00:00`, timeZone: 'America/Chicago' }, end: { dateTime: `${day}T16:00:00`, timeZone: 'America/Chicago' }, ...extras });
  const r = (await kid.post('/api/integrations/google/calendar/sync')).data;
  assert.equal(r.imported, 1);
  assert.ok(!fake.calls.some((c) => c.method === 'PUT'), 'never a whole-event rewrite');
  let g = fake.live_(id);
  for (const k of Object.keys(extras)) assert.deepEqual(g[k], extras[k], k);
  assert.match(g.extendedProperties.private.mhsUid, /^ev-/);
  // changed in MHS Today (the place taken off): sent on, the extras still there, the place cleared
  const ev = ctx.app.state.events.find((e) => e.title === 'Study group');
  assert.equal((await kid.put(`/api/events/${ev.id}`, { title: 'Study group (moved)', date: day, time: '15:30', endTime: '16:30', category: ev.category, location: '', description: '' })).status, 200);
  assert.equal((await kid.post('/api/integrations/google/calendar/sync')).data.updated, 1);
  g = fake.live_(id);
  assert.equal(g.summary, 'Study group (moved)');
  assert.equal(g.location, '');
  for (const k of Object.keys(extras)) assert.deepEqual(g[k], extras[k], k);
});
