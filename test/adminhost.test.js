'use strict';
// ADMIN_HOST: the admin panel on its own address, with its own sign-in and session; the main site
// keeps nothing of it. (In these tests the site is 127.0.0.1:<port> and the admin host localhost:<port>.)
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, closeAll, Client, user } = require('./helpers');
const { startMockGoogle } = require('./mock-google');
const { loadConfig } = require('../src/config');

let mock;
test.before(async () => { mock = await startMockGoogle(); });
test.after(async () => { await mock.close(); });
test.afterEach(closeAll);

const withAdminHost = () => startApp({ mock, tweak: (c) => { c.adminHost = `localhost:${c.port}`; c.adminUrl = `http://localhost:${c.port}`; } });
const adminClient = (ctx) => new Client(`http://localhost:${ctx.config.port}`);
async function as(ctx, n, extra, client = ctx.client()) {
  assert.equal((await client.signIn(mock, user(n, extra))).status, 302);
  return client;
}
const OWNER = { email: 'admin@school.test', given_name: 'Ada' };

test('ADMIN_HOST is checked: a host name, different from the site', () => {
  const base = { PUBLIC_URL: 'https://mhstoday.example', PORT: '8080' };
  assert.equal(loadConfig({ ...base, ADMIN_HOST: 'Admin.MHSToday.example' }).adminUrl, 'https://admin.mhstoday.example');
  assert.equal(loadConfig(base).adminHost, '');
  for (const bad of ['https://admin.mhstoday.example', 'admin.mhstoday.example/x', 'mhstoday.example', 'a b']) {
    assert.throws(() => loadConfig({ ...base, ADMIN_HOST: bad }), /ADMIN_HOST/, bad);
  }
});

test('main site: the admin page, its script and every /api/admin route answer 404, even for owners', async () => {
  const ctx = await withAdminHost();
  const boss = await as(ctx, 99, OWNER);
  for (const p of ['/admin.html', '/admin', '/js/pages/admin.js']) assert.equal((await boss.raw('GET', p)).status, 404, p);
  for (const p of ['/api/admin/status', '/api/admin/users', '/api/admin/audit']) assert.equal((await boss.get(p)).status, 404, p);
  assert.equal((await boss.post('/api/admin/backup', { passphrase: 'x'.repeat(12) })).status, 404);
  // the rest of the site works as usual, and keeps nothing of the admin panel: not even its address or a link
  assert.equal((await boss.raw('GET', '/index.html')).status, 200);
  const me = (await boss.get('/api/me')).data;
  assert.equal(me.user.admin, true);
  assert.equal(me.config.adminUrl, '');
  assert.equal(me.config.adminLinks, false);
  assert.equal(me.config.adminHost, false);
  assert.doesNotMatch(JSON.stringify(me), /localhost/);
});

test('admin host: own sign-in (admins only, no new accounts), own Strict 12-hour cookie, and nothing but the admin panel', async () => {
  const ctx = await withAdminHost();
  await as(ctx, 99, OWNER); // the owner's account exists on the site
  const kid = await as(ctx, 1);
  const a = adminClient(ctx);

  // signing in there goes through Google with the admin host's own redirect address
  const start = await a.raw('GET', '/auth/google');
  assert.match(decodeURIComponent(start.headers.get('location')), new RegExp(`redirect_uri=http://localhost:${ctx.config.port}/auth/google/callback`));
  const res = await a.signIn(mock, user(99, OWNER));
  assert.equal(res.status, 302);
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith('mhs_admin='));
  assert.ok(cookie, 'its own cookie');
  assert.match(cookie, /SameSite=Strict/); assert.match(cookie, /Max-Age=43200/); assert.doesNotMatch(cookie, /Domain=/i);
  assert.equal((await a.get('/api/admin/status')).status, 200);
  const session = Object.values(ctx.app.state.sessions).find((s) => s.admin);
  assert.ok(session.expires - Date.now() <= 12 * 3600e3 && session.expires - Date.now() > 11 * 3600e3);
  assert.equal((await a.raw('GET', '/admin.html')).status, 200);
  for (const p of ['/', '/index.html', '/index']) assert.equal((await a.raw('GET', p)).headers.get('location'), '/admin.html', p); // its front page (also after a sign-in with no page asked for)
  // the admin host serves nothing else
  for (const p of ['/events.html', '/friends.html', '/js/pages/friends.js', '/cal/abc.ics', '/share.html']) assert.equal((await a.raw('GET', p)).status, 404, p);
  for (const p of ['/api/friends', '/api/classes', '/api/events', '/api/me/export']) assert.equal((await a.get(p)).status, 404, p);
  // a site session doesn't work on the admin host, and an admin-host session doesn't work on the site
  const siteCookie = [...(await as(ctx, 99, OWNER)).jar].find(([k]) => k === 'mhs_sid');
  const mixed = adminClient(ctx); mixed.jar.set(...siteCookie);
  assert.equal((await mixed.get('/api/admin/status')).status, 401);
  const other = ctx.client(); other.jar.set('mhs_sid', a.jar.get('mhs_admin'));
  assert.equal((await other.get('/api/me')).data.user, null);

  // students can't sign in there, and no account is made for someone new
  const k = adminClient(ctx);
  assert.equal((await k.signIn(mock, user(1))).headers.get('location'), '/login.html?error=notadmin');
  assert.equal((await k.get('/api/admin/status')).status, 401);
  const before = Object.keys(ctx.app.state.users).length;
  assert.equal((await adminClient(ctx).signIn(mock, user(55))).headers.get('location'), '/login.html?error=notadmin');
  assert.equal(Object.keys(ctx.app.state.users).length, before);
  assert.ok((await kid.me()), 'their own site session is untouched');

  // owner-only things stay owner-only there too
  const helperSite = await as(ctx, 2, { given_name: 'Hal' });
  const ownerAdmin = a;
  await ownerAdmin.put(`/api/admin/users/${(await helperSite.me()).id}`, { admin: true });
  const helper = await as(ctx, 2, { given_name: 'Hal' }, adminClient(ctx));
  assert.equal((await helper.get('/api/admin/users')).status, 200);
  assert.equal((await helper.get('/api/admin/audit')).status, 403);
  assert.equal((await helper.post('/api/admin/backup', { passphrase: 'x'.repeat(12) })).status, 403);
  // signing out ends only the admin-host session
  await a.post('/api/logout');
  assert.equal((await a.get('/api/admin/status')).status, 401);
});

test('without ADMIN_HOST everything works on the one site, as before', async () => {
  const ctx = await startApp({ mock });
  const boss = await as(ctx, 99, OWNER);
  assert.equal((await boss.raw('GET', '/admin.html')).status, 200);
  assert.equal((await boss.get('/api/admin/status')).status, 200);
  assert.equal((await boss.get('/api/me')).data.config.adminUrl, '');
  assert.equal((await boss.get('/api/me')).data.config.adminLinks, true);
});
