'use strict';
// Reads settings from environment variables (WebManager sets PORT, HOST,
// DATA_DIR, PUBLIC_URL and TRUST_PROXY itself; the rest come from the app's
// Variables page, see webmanager.json).
const path = require('node:path');

const list = (v) => String(v || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

function loadConfig(env = process.env) {
  const port = Number(env.PORT) || 8080;
  const publicUrl = String(env.PUBLIC_URL || `http://localhost:${port}`).trim().replace(/\/+$/, '');
  let url;
  try { url = new URL(publicUrl); } catch { throw new Error(`PUBLIC_URL is not a valid URL: ${publicUrl}`); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`PUBLIC_URL must start with http:// or https://: ${publicUrl}`);

  const tz = env.SCHOOL_TZ || 'America/Chicago';
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch { throw new Error(`SCHOOL_TZ is not a valid time zone: ${tz}`); }

  // The admin panel's own address (ADMIN_HOST, a host name like admin.example.com): when set, the admin
  // page and every /api/admin route work only there, with their own sign-in and session (src/app.js).
  const adminHost = String(env.ADMIN_HOST || '').trim().toLowerCase().replace(/\/+$/, '');
  if (adminHost && !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/.test(adminHost)) {
    throw new Error(`ADMIN_HOST must be a host name like admin.example.com (no https:// or path): ${env.ADMIN_HOST}`);
  }
  if (adminHost && adminHost === url.host.toLowerCase()) throw new Error('ADMIN_HOST must be a different host from PUBLIC_URL');

  return {
    port,
    adminHost,
    adminUrl: adminHost ? `${url.protocol}//${adminHost}` : '',
    host: env.HOST || '0.0.0.0',
    dataDir: env.DATA_DIR || path.join(__dirname, '..', 'data'),
    publicUrl,
    publicHost: url.host.toLowerCase(),
    secure: url.protocol === 'https:',
    // Behind WebManager's Nginx: believe X-Real-IP (Nginx overwrites it).
    trustProxy: env.TRUST_PROXY === 'true',
    tz,
    google: {
      clientId: String(env.GOOGLE_CLIENT_ID || '').trim(),
      clientSecret: String(env.GOOGLE_CLIENT_SECRET || '').trim(),
      authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      jwksUrl: 'https://www.googleapis.com/oauth2/v3/certs',
      revokeUrl: 'https://oauth2.googleapis.com/revoke',
      tasksApi: 'https://tasks.googleapis.com/tasks/v1',
      issuers: ['https://accounts.google.com', 'accounts.google.com']
    },
    adminEmails: new Set(list(env.ADMIN_EMAILS)),
    allowedDomains: list(env.ALLOWED_DOMAINS).map((d) => d.replace(/^@/, '')),
    // verified (default): admins and people an admin has verified; everyone: any signed-in student; admins: admins only.
    eventPosting: ['everyone', 'admins'].includes(env.EVENT_POSTING) ? env.EVENT_POSTING : 'verified',
    // Lunch menu on Health-e Pro / My School Menus (the ids are in the menu page's address:
    // menus.healthepro.com/organizations/<district>/sites/<site>/menus/<id>). The site is only for
    // the "see the full menu" link. Defaults: Mukwonago Area School District, Mukwonago High School
    // Lunch Menu. MENU_ID=off turns it off.
    menu: (() => {
      const district = /^\d{1,9}$/.test(env.MENU_DISTRICT || '') ? env.MENU_DISTRICT : '2534';
      const id = env.MENU_ID === 'off' ? '' : /^\d{1,9}$/.test(env.MENU_ID || '') ? env.MENU_ID : '133305';
      const site = /^\d{1,9}$/.test(env.MENU_SITE || '') ? env.MENU_SITE : district === '2534' && id === '133305' ? '15466' : '';
      return { district, id, site };
    })(),
    // Assignments from Google Tasks: off ("coming soon") until the district allows the Tasks API.
    // GOOGLE_TASKS=on turns it on.
    googleTasks: env.GOOGLE_TASKS === 'on',
    // Connected apps, two-way Google Calendar (students, teachers) and Google Tasks (teachers) (src/integrations/): off until the
    // district approves them. INTEGRATIONS_GOOGLE=on turns them on; off asks Google for nothing.
    integrationsGoogle: env.INTEGRATIONS_GOOGLE === 'on',
    // The built-in school calendars (src/schoolcals.js): the server reads the public Google Calendars an
    // admin lists (the high school's, guidance, the PAC and the district by default) every few hours.
    // SCHOOL_CALENDARS=off asks Google for nothing.
    schoolCalendars: env.SCHOOL_CALENDARS !== 'off',
    // Audit log entries about an account that has been deleted are removed this many days after they
    // happened (AUDIT_KEEP_DELETED_DAYS; default 365, 0 = keep them forever).
    // The activity log's encryption key: a file outside DATA_DIR, readable only by the app (src/audit.js).
    // Made on first start if it doesn't exist. Unset: the log is kept unencrypted (a warning is logged).
    auditKeyFile: String(env.AUDIT_KEY_FILE || '').trim(),
    auditKeepDeletedDays: /^\d{1,5}$/.test(String(env.AUDIT_KEEP_DELETED_DAYS || '').trim()) ? Number(String(env.AUDIT_KEEP_DELETED_DAYS).trim()) : 365,
    sessionDays: 60,
    maxUsers: 5000,
    maxEvents: 3000
  };
}

module.exports = { loadConfig };
