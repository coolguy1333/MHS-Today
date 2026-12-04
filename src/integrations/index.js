'use strict';
// Google integrations for teachers (Calendar, Tasks, Classroom), a framework that ships OFF.
//
//   INTEGRATIONS_GOOGLE=on  turns it on (and Google sign-in must be set up). Off (the default):
//   - no route here answers (except GET /api/integrations, which says { enabled: false }),
//   - no scope is ever requested and no request ever goes to Google (src/integrations/googleapi.js is the
//     only code that uses the network, and it refuses while off),
//   - the pages show nothing.
//
// Sign-in is not touched: this has its own consent round trip (POST .../connect -> Google ->
// GET .../callback) that asks only for the scopes of the feature being turned on (src/integrations/scopes.js).
// Refresh tokens are sealed with the secretbox (src/secretbox.js) in user.integrations.google and never
// leave the server or go in backups. Connections are revoked at Google, and forgotten here, when a teacher
// disconnects, is set back to "waiting for approval", is archived, or deletes their account.
const crypto = require('node:crypto');
const { createGoogleApi, ApiError } = require('./googleapi');
const { createRegistry } = require('./registry');
const scopes = require('./scopes');

const CB_PATH = '/api/integrations/google/callback';
const PENDING_MAX = 500;

module.exports = function integrations(app) {
  const { route, state, db, log, config, HttpError, bad, limiter, secrets, fetchFn, isTeacher, approvedTeacher, cleanText, checkWords, cal, today, bell, hasOwn, getUser } = app;
  const enabled = () => !!config.integrationsGoogle && !!config.google.clientId && !!config.google.clientSecret;
  const audit = (action, req, user, detail) => (app.audit ? app.audit(action, req, user, { detail: detail || null }) : undefined);
  const redirectUri = config.publicUrl + CB_PATH;
  const api = createGoogleApi({ config, fetchFn, enabled, redirectUri });
  const registry = createRegistry();
  const pending = new Map();   // consent state -> { uid, verifier, features, exp } (memory only, 10 minutes)
  const access = new Map();    // user id -> { token, exp } (memory only)
  const syncing = new Set();   // user ids with a sync running

  const conn = (u) => (u && u.integrations && u.integrations.google && typeof u.integrations.google.token === 'string' ? u.integrations.google : null);
  const eligible = (u) => !!u && isTeacher(u) && approvedTeacher(u) && !u.archived;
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
    if (!isTeacher(user)) throw new HttpError(403, 'Connected apps are for teachers');
    if (!approvedTeacher(user)) { disconnect(user, 'teacher not approved'); throw new HttpError(403, 'Your teacher account is waiting for an admin to approve it'); }
    return conn(user);
  }

  // One Google call for `user`, retried once with a fresh token. opts.allowGone: 404 -> null.
  async function call(user, method, url, body, opts = {}) {
    if (!limiter.hit(`integ-api:${user.id}`, 300, 3600e3)) throw new HttpError(429, 'Slow down a little');
    for (let attempt = 0; ; attempt++) {
      const token = await accessToken(user, attempt > 0);
      let r;
      try { r = await api.call(token, method, url, body); } catch (e) {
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
  const deps = { state, db, cal, today, bell, hasOwn, api, config, cleanText, checkWords, bad, HttpError };
  const calendar = registry.register(require('./providers/calendar')(deps));
  const tasks = registry.register(require('./providers/tasks')(deps));
  const classroom = registry.register(require('./providers/classroom')(deps));

  // what the pages see
  function view(user) {
    const c = conn(user);
    const granted = c ? scopes.grantedFeatures(c.scopes || []) : [];
    return {
      enabled: true,
      connected: !!c,
      features: scopes.ids().map((id) => ({
        id, title: scopes.FEATURES[id].title, summary: scopes.FEATURES[id].summary, touches: scopes.FEATURES[id].touches,
        on: granted.includes(id), ...(granted.includes(id) ? registry.get(id).status(user, c) : {})
      }))
    };
  }

  const need = (user, feature) => {
    const c = usable(user);
    if (!c || !scopes.grantedFeatures(c.scopes || []).includes(feature)) throw Object.assign(new HttpError(409, `Turn on ${scopes.FEATURES[feature].title} first`), { reconnect: true });
    return c;
  };

  route('GET', '/api/integrations', { auth: 'user' }, ({ user }) => {
    if (!enabled() || !eligible(user)) return { enabled: false };
    return view(user);
  });

  // Start turning features on: answers with the Google consent address for just those features.
  route('POST', '/api/integrations/google/connect', { auth: 'user' }, ({ user, body }) => {
    usable(user);
    const want = Array.isArray(body.features) ? [...new Set(body.features)] : [];
    if (!want.length || want.length > scopes.ids().length || want.some((f) => typeof f !== 'string' || !scopes.ids().includes(f))) throw bad('Pick what to turn on');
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

  // Google sends the teacher back here.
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
    if (!enabled()) throw new HttpError(404, 'Not found');
    if (!isTeacher(user)) throw new HttpError(403, 'Connected apps are for teachers');
    disconnect(user, 'by teacher', req);
    return { ok: true };
  });

  // Calendar: copy my lesson plans to my "MHS Today lesson plans" calendar
  route('POST', '/api/integrations/google/calendar/sync', { auth: 'user', auditBody: false }, async ({ user, req }) => {
    const c = need(user, 'calendar');
    if (!limiter.hit(`integ-sync:${user.id}`, 20, 3600e3)) throw new HttpError(429, 'You synced a lot just now. Try again later.');
    if (syncing.has(user.id)) throw new HttpError(409, 'A sync is already running');
    syncing.add(user.id);
    try {
      const r = await calendar.sync(ctx, user, c);
      audit('integrations: calendar sync', req, user, r);
      return r;
    } finally { syncing.delete(user.id); }
  });

  // Tasks: add to-dos to my "MHS Today" task list
  route('POST', '/api/integrations/google/tasks/push', { auth: 'user', auditBody: false }, async ({ user, body, req }) => {
    const c = need(user, 'tasks');
    if (!limiter.hit(`integ-tasks:${user.id}`, 60, 3600e3)) throw new HttpError(429, 'Slow down a little');
    const r = await tasks.push(ctx, user, c, body.items);
    audit('integrations: tasks pushed', req, user, r);
    return r;
  });

  // Classroom: my courses, linking one to a class, posting
  route('GET', '/api/integrations/google/classroom/courses', { auth: 'user' }, async ({ user }) => {
    need(user, 'classroom');
    if (!limiter.hit(`integ-courses:${user.id}`, 30, 3600e3)) throw new HttpError(429, 'Slow down a little');
    return { courses: await classroom.courses(ctx, user) };
  });
  route('PUT', '/api/integrations/google/classroom/map', { auth: 'user' }, async ({ user, body }) => {
    const c = need(user, 'classroom');
    return classroom.map(ctx, user, c, body.block, body.courseId === undefined ? null : body.courseId);
  });
  route('POST', '/api/integrations/google/classroom/post', { auth: 'user', auditBody: false }, async ({ user, body, req }) => {
    const c = need(user, 'classroom');
    if (!limiter.hit(`integ-post:${user.id}`, 30, 3600e3)) throw new HttpError(429, 'You posted a lot just now. Try again later.');
    const r = await classroom.post(ctx, user, c, body);
    audit('integrations: classroom post', req, user, { kind: r.kind, state: r.state, block: body.block });
    return r;
  });

  return {
    enabled, registry,
    // for tests and other modules: the registered providers
    providers: { calendar, tasks, classroom },
    status: () => ({ integrationsConnected: Object.values(state.users).filter(conn).length }),
    exportData: () => ({}),       // tokens and connections are never in backups
    importData() { access.clear(); },
    // the admin sets a teacher back to "waiting" (src/app.js calls this): the connection goes at once
    onTeacherApproval(user) { if (conn(user) && !eligible(user)) disconnect(user, 'teacher un-approved'); },
    maintain() {
      for (const u of Object.values(state.users)) if (conn(u) && !eligible(u)) disconnect(u, u.archived ? 'account archived' : 'teacher not approved');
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
