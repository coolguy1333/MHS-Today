'use strict';
// Google integrations ("Connected apps"), a framework that ships OFF: Google Calendar for students and
// approved teachers (kept in step both ways, src/integrations/providers/calendar.js), and Google Tasks
// for approved teachers.
//
//   INTEGRATIONS_GOOGLE=on  turns it on (and Google sign-in must be set up). Off (the default):
//   - no route here answers (except GET /api/integrations, which says { enabled: false }, and DELETE
//     /api/integrations/google for someone who connected while it was on: disconnecting always works),
//   - no scope is ever requested and no request ever goes to Google (src/integrations/googleapi.js is the
//     only code that uses the network, and it refuses while off),
//   - the pages show nothing (someone still connected sees only a Disconnect button).
//
// Sign-in is not touched: this has its own consent round trip (POST .../connect -> Google ->
// GET .../callback) that asks only for the scopes of the feature being turned on (src/integrations/scopes.js).
// Refresh tokens are sealed with the secretbox (src/secretbox.js) in user.integrations.google and never
// leave the server or go in backups. Connections are revoked at Google, and forgotten here, when someone
// disconnects, is archived, or deletes their account, and when a teacher is set back to "waiting for approval".
// While on, everyone's calendar is also synced every SYNC_MINUTES, so changes made in Google come back
// without anyone pressing a button.
const crypto = require('node:crypto');
const { createGoogleApi, ApiError } = require('./googleapi');
const { createRegistry } = require('./registry');
const scopes = require('./scopes');

const CB_PATH = '/api/integrations/google/callback';
const PENDING_MAX = 500;
const SYNC_MINUTES = 15;

module.exports = function integrations(app) {
  const { route, state, db, log, config, HttpError, bad, limiter, secrets, fetchFn, isTeacher, approvedTeacher, cleanText, checkWords, cal, today, bell, hasOwn, getUser, features, invoke } = app;
  const agreed = (u) => (typeof app.agreedNow === 'function' ? app.agreedNow(u) : true);
  // a connection made for permissions this version no longer asks for (Google Classroom, before 2.13)
  const known = new Set(scopes.scopesFor(Object.keys(scopes.FEATURES)));
  const stale = (c) => (c.scopes || []).some((s) => !known.has(s));
  const enabled = () => !!config.integrationsGoogle && !!config.google.clientId && !!config.google.clientSecret;
  const audit = (action, req, user, detail) => (app.audit ? app.audit(action, req, user, { detail: detail || null }) : undefined);
  const redirectUri = config.publicUrl + CB_PATH;
  const api = createGoogleApi({ config, fetchFn, enabled, redirectUri });
  const registry = createRegistry();
  const pending = new Map();   // consent state -> { uid, verifier, features, exp } (memory only, 10 minutes)
  const access = new Map();    // user id -> { token, exp } (memory only)
  const syncing = new Set();   // user ids with a sync running

  const conn = (u) => (u && u.integrations && u.integrations.google && typeof u.integrations.google.token === 'string' ? u.integrations.google : null);
  // students, and teachers an admin has approved; each may turn on only the features for their role
  const eligible = (u) => !!u && !u.archived && (!isTeacher(u) || approvedTeacher(u));
  const allowed = (u) => scopes.featuresFor(isTeacher(u) ? 'teacher' : 'student');
  const unreachable = () => new HttpError(502, "Couldn't reach Google. Try again in a minute.");
  const reconnect = () => Object.assign(new HttpError(409, 'Google was disconnected. Connect it again.'), { reconnect: true });

  // ---- the grant ----
  // Forget the connection here, and ask Google to forget the token (that revoke is the one request that
  // is still allowed to leave when the flag has been turned off since: it only takes access away).
  function disconnect(user, why, req) {
    const c = conn(user);
    access.delete(user.id);
    if (!c) return false;
    const refreshToken = secrets.open(c.token);
    for (const p of registry.list()) if (p.disconnect) p.disconnect(user, c);
    delete user.integrations.google;
    if (!Object.keys(user.integrations).length) delete user.integrations;
    db.save();
    if (refreshToken) api.revoke(refreshToken, true);
    log(`Google integrations disconnected (${why}): user ${user.id}`);
    audit(`integrations: disconnected (${why})`, req || null, user);
    return true;
  }

  async function accessToken(user, fresh) {
    const c = conn(user);
    if (!c) throw reconnect();
    const cached = access.get(user.id);
    if (!fresh && cached && cached.exp > Date.now()) return cached.token;
    const refreshToken = secrets.open(c.token);
    if (!refreshToken) { disconnect(user, 'key changed'); throw reconnect(); }
    try {
      const r = await api.refresh(refreshToken);
      access.set(user.id, { token: r.access_token, exp: Date.now() + (Number(r.expires_in) || 3600) * 1000 - 60e3 });
      return r.access_token;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'revoked') { disconnect(user, 'revoked at Google'); throw reconnect(); }
      log(`Google integrations: token refresh failed: ${e.message}`);
      throw unreachable();
    }
  }

  // Who may use it right now, checked on every call: a teacher who is no longer approved loses the
  // connection on the spot, whatever else happened.
  function usable(user) {
    if (!enabled()) throw new HttpError(404, 'Not found');
    if (isTeacher(user) && !approvedTeacher(user)) { disconnect(user, 'teacher not approved'); throw new HttpError(403, 'Your teacher account is waiting for an admin to approve it'); }
    if (!eligible(user)) throw new HttpError(403, 'Not available for this account');
    return conn(user);
  }

  // One Google call for `user`, retried once with a fresh token. opts.allowGone: 404 -> null;
  // opts.allowDenied: 403 -> null too (asking after a calendar from an earlier connection).
  async function call(user, method, url, body, opts = {}) {
    if (!limiter.hit(`integ-api:${user.id}`, 300, 3600e3)) throw new HttpError(429, 'Slow down a little');
    for (let attempt = 0; ; attempt++) {
      const token = await accessToken(user, attempt > 0);
      let r;
      try { r = await api.call(token, method, url, body); } catch (e) {
        if (opts.allowDenied && e instanceof ApiError && e.status === 403) return null;
        log(`Google integrations: ${method} ${new URL(url).host} failed: ${e.message}`);
        throw unreachable();
      }
      if (r.unauthorized) {
        access.delete(user.id);
        if (attempt === 0) continue;
        throw reconnect();
      }
      if (r.gone) {
        if (opts.allowGone) return null;
        throw new HttpError(404, 'That no longer exists in Google');
      }
      return r.data;
    }
  }
  const ctx = { call, api, unreachable };

  // ---- providers ----
  const deps = { state, db, cal, today, bell, hasOwn, api, config, cleanText, checkWords, bad, HttpError, features, invoke, isTeacher };
  const calendar = registry.register(require('./providers/calendar')(deps));
  const tasks = registry.register(require('./providers/tasks')(deps));

  // what the pages see
  function view(user) {
    const c = conn(user);
    const granted = c ? scopes.grantedFeatures(c.scopes || []) : [];
    return {
      enabled: true,
      connected: !!c,
      features: allowed(user).map((id) => ({
        id, title: scopes.FEATURES[id].title, summary: scopes.FEATURES[id].summary, touches: scopes.FEATURES[id].touches,
        on: granted.includes(id), ...(granted.includes(id) ? registry.get(id).status(user, c) : {})
      }))
    };
  }

  const need = (user, feature) => {
    const c = usable(user);
    if (!allowed(user).includes(feature)) throw new HttpError(403, `${scopes.FEATURES[feature].title} is not available for this account`);
    if (!c || !scopes.grantedFeatures(c.scopes || []).includes(feature)) throw Object.assign(new HttpError(409, `Turn on ${scopes.FEATURES[feature].title} first`), { reconnect: true });
    return c;
  };

  route('GET', '/api/integrations', { auth: 'user' }, ({ user }) => {
    // (switched off while someone was connected: they can still disconnect, and are told so)
    if (!enabled()) return conn(user) ? { enabled: false, connected: true } : { enabled: false };
    if (!eligible(user)) return { enabled: false };
    return view(user);
  });

  // Start turning features on: answers with the Google consent address for just those features.
  route('POST', '/api/integrations/google/connect', { auth: 'user' }, ({ user, body }) => {
    usable(user);
    const want = Array.isArray(body.features) ? [...new Set(body.features)] : [];
    if (!want.length || want.length > scopes.ids().length || want.some((f) => typeof f !== 'string' || !scopes.ids().includes(f))) throw bad('Pick what to turn on');
    if (want.some((f) => !allowed(user).includes(f))) throw new HttpError(403, 'That is not available for this account');
    if (!limiter.hit(`integ-connect:${user.id}`, 20, 3600e3)) throw new HttpError(429, 'Too many tries. Wait a bit and try again.');
    const now = Date.now();
    for (const [k, v] of pending) if (v.exp < now) pending.delete(k);
    if (pending.size >= PENDING_MAX) throw new HttpError(429, 'Busy right now. Try again in a minute.');
    const pkce = api.newPkce();
    const s = crypto.randomBytes(16).toString('base64url');
    pending.set(s, { uid: user.id, verifier: pkce.verifier, features: want, exp: now + 10 * 60e3 });
    audit('integrations: consent started', null, user, { features: want });
    return { url: api.authUrl({ state: s, challenge: pkce.challenge, scopes: scopes.scopesFor(want), loginHint: user.email }) };
  });

  // Google sends the person back here.
  route('GET', CB_PATH, { auth: 'none' }, async ({ res, url, user, req }) => {
    const back = (code) => { res.writeHead(302, { Location: `/account.html?apps=${code}#alerts`, 'Cache-Control': 'no-store' }); res.end(); };
    if (!enabled()) { res.writeHead(302, { Location: '/account.html', 'Cache-Control': 'no-store' }); res.end(); return; }
    if (!user) { res.writeHead(302, { Location: '/login.html?next=account.html', 'Cache-Control': 'no-store' }); res.end(); return; }
    const q = url.searchParams;
    const p = pending.get(q.get('state') || '');
    if (p) pending.delete(q.get('state'));
    if (!p || p.exp < Date.now() || p.uid !== user.id) return back('state');
    if (!eligible(user)) return back('approval');
    if (q.get('error')) return back(q.get('error') === 'access_denied' ? 'denied' : 'failed');
    const code = q.get('code');
    if (!code || code.length > 2048) return back('failed');
    if (!limiter.hit(`integ-cb:${user.id}`, 20, 3600e3)) return back('busy');
    let tok;
    try { tok = await api.exchange(code, p.verifier); } catch (e) { log(`Google integrations: code exchange failed: ${e.message}`); return back('failed'); }
    const asked = scopes.scopesFor(p.features);
    const got = String(tok.scope || '').split(' ').filter((s) => asked.includes(s) || (conn(user) && (conn(user).scopes || []).includes(s)));
    const before = conn(user);
    const refreshToken = typeof tok.refresh_token === 'string' && tok.refresh_token ? tok.refresh_token : null;
    const granted = [...new Set([...(before ? before.scopes || [] : []), ...got])];
    const turnedOn = p.features.filter((f) => scopes.FEATURES[f].scopes.every((s) => granted.includes(s)));
    if (!refreshToken && !before) { return back('offline'); }
    if (!turnedOn.length) { if (refreshToken && !before) api.revoke(refreshToken, true); return back('scope'); }
    if (!user.integrations || typeof user.integrations !== 'object') user.integrations = {};
    user.integrations.google = { ...(before || {}), token: secrets.seal(refreshToken || secrets.open(before.token)), scopes: granted, connected: before ? before.connected : Date.now() };
    if (typeof tok.access_token === 'string') access.set(user.id, { token: tok.access_token, exp: Date.now() + (Number(tok.expires_in) || 3600) * 1000 - 60e3 });
    db.save();
    log(`Google integrations connected (${turnedOn.join(', ')}): user ${user.id}`);
    audit('integrations: connected', req, user, { features: turnedOn });
    return back(turnedOn.length === p.features.length ? 'connected' : 'partial');
  });

  route('DELETE', '/api/integrations/google', { auth: 'user' }, ({ user, req }) => {
    // works while switched off too, for someone still connected: it only takes access away
    if (!enabled() && !conn(user)) throw new HttpError(404, 'Not found');
    disconnect(user, isTeacher(user) ? 'by teacher' : 'by student', req);
    return { ok: true };
  });

  // Calendar: bring my changes back from my "MHS Today" calendar, and send what changed here
  async function syncCalendar(user, c, req) {
    if (syncing.has(user.id)) throw new HttpError(409, 'A sync is already running');
    syncing.add(user.id);
    try {
      const r = await calendar.sync(ctx, user, c);
      if (r.created || r.updated || r.removed || r.fromGoogle || r.putBack || r.imported) audit('integrations: calendar sync', req, user, r);
      return r;
    } finally { syncing.delete(user.id); }
  }
  route('POST', '/api/integrations/google/calendar/sync', { auth: 'user', auditBody: false }, async ({ user, req }) => {
    const c = need(user, 'calendar');
    if (!limiter.hit(`integ-sync:${user.id}`, 20, 3600e3)) throw new HttpError(429, 'You synced a lot just now. Try again later.');
    return syncCalendar(user, c, req);
  });
  // everyone with Google Calendar on, one after another (the timer below)
  let running = null;
  async function syncAll() {
    if (!enabled() || running) return running;
    running = (async () => {
      for (const u of Object.values(state.users)) {
        const c = conn(u);
        // (someone who hasn't agreed to the current Privacy & Terms is left alone until they have)
        if (!c || !eligible(u) || !agreed(u) || stale(c) || !scopes.grantedFeatures(c.scopes || []).includes('calendar') || syncing.has(u.id)) continue;
        try { await syncCalendar(u, c, null); } catch (e) { if (!e.mustAgree && !(e instanceof HttpError)) log(`Google Calendar sync failed for user ${u.id}: ${e.message}`); }
      }
    })().finally(() => { running = null; });
    return running;
  }
  let timer = null;

  // Tasks: add to-dos to my "MHS Today" task list
  route('POST', '/api/integrations/google/tasks/push', { auth: 'user', auditBody: false }, async ({ user, body, req }) => {
    const c = need(user, 'tasks');
    if (!limiter.hit(`integ-tasks:${user.id}`, 60, 3600e3)) throw new HttpError(429, 'Slow down a little');
    const r = await tasks.push(ctx, user, c, body.items);
    audit('integrations: tasks pushed', req, user, r);
    return r;
  });

  return {
    enabled, registry,
    // for tests and other modules: the registered providers
    providers: { calendar, tasks },
    syncAll,
    start() { if (!timer) { timer = setInterval(() => { syncAll(); }, SYNC_MINUTES * 60e3); timer.unref(); } },
    stop() { if (timer) clearInterval(timer); timer = null; },
    status: () => ({ integrationsConnected: Object.values(state.users).filter(conn).length }),
    exportData: () => ({}),       // tokens and connections are never in backups
    importData() { access.clear(); },
    // the admin sets a teacher back to "waiting" (src/app.js calls this): the connection goes at once
    onTeacherApproval(user) { if (conn(user) && !eligible(user)) disconnect(user, 'teacher un-approved'); },
    maintain() {
      for (const u of Object.values(state.users)) {
        if (conn(u) && !eligible(u)) disconnect(u, u.archived ? 'account archived' : 'teacher not approved');
        else if (conn(u) && stale(conn(u))) disconnect(u, 'permissions changed'); // they connect again, and Google asks afresh
        // (a teacher who became a student still holds the teachers' Tasks permission)
        else if (conn(u) && scopes.grantedFeatures(conn(u).scopes || []).some((f) => !allowed(u).includes(f))) disconnect(u, 'role changed');
      }
      for (const [k, v] of pending) if (v.exp < Date.now()) pending.delete(k);
    },
    forgetUser(id, gone) {
      access.delete(id);
      const c = conn(gone);
      const t = c ? secrets.open(c.token) : null;
      if (t) api.revoke(t, true);
    }
  };
};
