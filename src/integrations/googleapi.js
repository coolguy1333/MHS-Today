'use strict';
// The only place in the integrations code that touches the network. Every request goes through
// request(), which refuses unless the flag is on, so with INTEGRATIONS_GOOGLE off there are zero calls
// to Google (test/integrations.test.js counts them with a fake fetch). Tests pass a fake fetchFn.
const crypto = require('node:crypto');

const CALENDAR = 'https://www.googleapis.com/calendar/v3';

class ApiError extends Error {
  // code: 'revoked' (grant is gone) | 'http' | 'network' | 'disabled'
  constructor(message, code, status) { super(message); this.code = code; this.status = status; }
}

function createGoogleApi({ config, fetchFn, enabled, redirectUri }) {
  const g = config.google;

  async function request(url, opts = {}, force = false) {
    if (!force && !enabled()) throw new ApiError('Google integrations are off', 'disabled');
    try {
      return await (fetchFn || fetch)(url, { redirect: 'error', signal: AbortSignal.timeout(10000), ...opts });
    } catch (e) {
      throw new ApiError(`network: ${e.message}`, 'network');
    }
  }

  const newPkce = () => {
    const verifier = crypto.randomBytes(32).toString('base64url');
    return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
  };

  // Only the scopes of the features being turned on; Google adds what was granted earlier
  // (include_granted_scopes), so the grant grows one feature at a time.
  function authUrl({ state, challenge, scopes, loginHint }) {
    const u = new URL(g.authUrl);
    const params = {
      client_id: g.clientId, redirect_uri: redirectUri, response_type: 'code', scope: scopes.join(' '), state,
      code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true'
    };
    if (loginHint) params.login_hint = loginHint;
    u.search = new URLSearchParams(params).toString();
    return u.toString();
  }

  async function token(form) {
    const res = await request(g.tokenUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ client_id: g.clientId, client_secret: g.clientSecret, ...form })
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body || typeof body !== 'object') {
      const err = body && body.error ? String(body.error) : String(res.status);
      throw new ApiError(`Google rejected the token request (${err})`, err === 'invalid_grant' ? 'revoked' : 'http', res.status);
    }
    return body;
  }
  const exchange = (code, verifier) => token({ code, redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: verifier });
  const refresh = (refreshToken) => token({ grant_type: 'refresh_token', refresh_token: refreshToken });
  // best effort
  // (force: still allowed after the flag was turned off, because it only takes access away)
  async function revoke(tokenText) {
    try { await request(g.revokeUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: tokenText }) }, true); } catch { /* deleted here either way */ }
  }

  // One authorized JSON call: { data } | { unauthorized } (refresh and retry once) | { gone }.
  async function call(accessToken, method, url, body) {
    const res = await request(url, {
      method, headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    if (res.status === 401) return { unauthorized: true };
    if (res.status === 404 || res.status === 410) return { gone: true };
    if (!res.ok) throw new ApiError(`Google answered ${res.status}`, 'http', res.status);
    if (res.status === 204) return { data: null };
    // an answer that isn't JSON is a failure, never "nothing there": a sync must not act on it
    let data;
    try { data = await res.json(); } catch { throw new ApiError('Google sent an answer that is not JSON', 'http', res.status); }
    return { data };
  }

  return { authUrl, newPkce, exchange, refresh, revoke, call, CALENDAR, tasksApi: g.tasksApi };
}

module.exports = { createGoogleApi, ApiError };
