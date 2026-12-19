'use strict';
// HTTP app: security headers, Google sign-in, JSON API, static files.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const cal = require('../public/js/calendar.js');
const bell = require('../public/js/bellSchedule.js');
const avatars = require('../public/js/avatars.js');
const { openDb } = require('./db');
const { openSecretBox } = require('./secretbox');
const { openAudit, loadAuditKey } = require('./audit');
const { encryptBackup, decryptBackup, isEncryptedBackup, BackupCryptError } = require('./backupcrypt');
const { openVisits } = require('./visits');
const { createGoogle, AuthError, newPkce } = require('./google');
const { createMenu } = require('./menu');
const { createFilter } = require('./wordfilter');
const {
  cleanText, randomId, sha256hex, safeEqual, hasOwn, newFriendCode, normalizeFriendCode,
  parseCookies, serializeCookie, RateLimiter
} = require('./util');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
// The running release, as release-please wrote it into package.json (read once at start). A missing or
// unreadable package.json must never stop the app from starting: the health check then says "unknown".
function readVersion(file = path.join(__dirname, '..', 'package.json')) {
  try { return String(JSON.parse(fs.readFileSync(file, 'utf8')).version || 'unknown'); } catch { return 'unknown'; }
}
const APP_VERSION = readVersion();
const MB = 1024 * 1024;
const MAX_FRIENDS = 150;
const MAX_SESSIONS_PER_USER = 10;
const SEEN_EVERY = 5 * 60e3; // how often "last seen" is updated
// People you may know: whether you see suggestions, and whether you're suggested to friends of your
// friends. (Friends no longer see each other's schedules or lunches, and nobody is suggested through
// their classes: where a student is during the day is theirs alone.)
const SUGGEST_KEYS = ['show', 'viaFriends'];
// Fields from the removed schedule sharing, deleted from every account once (and never written again).
const REMOVED_USER_FIELDS = ['shareLevels', 'shareDefault', 'shareSchedule'];
const ROLES = ['student', 'teacher'];
// Why an account was archived: graduation, a year without signing in, or an owner said they left the school.
const ARCHIVE_REASONS = ['graduated', 'inactive', 'left'];
// Teachers use Today (their own classes) and the groups they advise; the rest is for students.
const STUDENT_ONLY = /^\/api\/(friends|study|classwork|tasks|todos|tools\/suggestions|me\/friend-code)(\/|$)/;
const GRADES = [9, 10, 11, 12];
const MAX_LINKS = 100;
const MAX_HIDDEN_SUGGESTIONS = 300;
// Starting list for the Links page (admins can change it). All from the MHS and district websites.
const DEFAULT_LINKS = [
  ['Tickets & events', 'MHS events ticketing', 'https://www.justagame.com/clients/12_caXiG', 'Buy tickets for games, concerts and other MHS events.'],
  ['Tickets & events', 'Athletic schedules', 'https://www.gobound.com/wi/schools/mukwonago', 'Game times and results for every MHS team.'],
  ['Tickets & events', 'Classic 8 conference', 'https://www.gobound.com/wi/conferences/classiceight', ''],
  ['Activities', 'Athletics & Activities', 'https://mhs.masd.k12.wi.us/Athletics--Activities/index.html', 'Teams, clubs and how to join.'],
  ['Activities', 'Booster Club', 'https://mhs.masd.k12.wi.us/Athletics--Activities/Athletics/Booster-Club/index.html', ''],
  ['Activities', 'Fine Arts', 'https://mhs.masd.k12.wi.us/Athletics--Activities/Activities/Fine-Arts/index.html', ''],
  ['School', 'Infinite Campus', 'https://mukwonagowi.infinitecampus.org/campus/portal/mukwonago.jsp', 'Grades, attendance and your official schedule.'],
  ['School', 'MHS calendar', 'https://mhs.masd.k12.wi.us/__catapult_pages/78502d00-3dcd-46f6-ad44-e5e7a9b512ad/Calendar.html', ''],
  ['School', 'Lunch menu', 'https://menus.healthepro.com/organizations/2534/sites/15466/menus/133305', "This week's high school lunches."],
  ['Counseling', 'Counseling', 'https://mhs.masd.k12.wi.us/Academics/Counseling/index.html', ''],
  ['Counseling', 'Course registration', 'https://mhs.masd.k12.wi.us/Academics/Counseling/Course-Registration/index.html', ''],
  ['Counseling', 'Scholarships & financial aid', 'https://mhs.masd.k12.wi.us/Academics/Counseling/Scholarships-and-Financial-Aid/index.html', '']
];

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (message) => new HttpError(400, message);
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8'
};

// Text files and JSON are sent compressed (Brotli or gzip, whichever the browser takes): the pages are
// about a third of the size on a slow school connection.
const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.json', '.svg', '.txt', '.webmanifest']);
function pickEncoding(req) {
  const accept = String(req.headers['accept-encoding'] || '').toLowerCase();
  const takes = (name) => new RegExp(`(^|,)\\s*${name}\\s*(;\\s*q=(?!0(\\.0*)?\\s*(,|$))[^,]*)?\\s*(,|$)`).test(accept);
  return takes('br') ? 'br' : takes('gzip') ? 'gzip' : null;
}

function createApp(config, { log = (...a) => console.log(new Date().toISOString(), ...a), fetchFn } = {}) {
  const db = openDb(config.dataDir, log);
  // kept (see prune), encrypted with the key in AUDIT_KEY_FILE; the school can see it if needed (src/audit.js)
  const auditLog = openAudit(config.dataDir, log, { key: loadAuditKey(config.auditKeyFile, config.dataDir, log) });
  if (!auditLog.encrypted) log('Warning: the activity log is not encrypted. Set AUDIT_KEY_FILE to a file outside DATA_DIR (see DOCS.md).');
  const visits = openVisits(config.dataDir, { today: () => cal.schoolNow(config.tz).date, log }); // daily visitor counts
  const secrets = openSecretBox(config.dataDir); // encrypts Google Tasks tokens at rest
  const state = db.state;
  const limiter = new RateLimiter();
  let seenDirty = false; // someone's lastSeen changed since the last save
  const loginKey = crypto.randomBytes(32); // signs the short-lived "sign-in in progress" cookie
  // __Host- cookies can't be set or overwritten from sibling subdomains (other sites hosted on the same domain).
  const SID = config.secure ? '__Host-mhs_sid' : 'mhs_sid';
  const PENDING = config.secure ? '__Host-mhs_login' : 'mhs_login';
  // The admin panel's own address (ADMIN_HOST): its own session cookie (host-only, SameSite=Strict,
  // ADMIN_SESSION_HOURS long), its own Google sign-in redirect, and nothing but the admin panel there.
  const ADMIN_SID = config.secure ? '__Host-mhs_admin' : 'mhs_admin';
  const ADMIN_SESSION_HOURS = 12;
  const onAdminHost = (req) => !!config.adminHost && !!req && String(req.headers.host || '').toLowerCase() === config.adminHost;
  const sidOf = (req) => (onAdminHost(req) ? ADMIN_SID : SID);
  const makeGoogle = (base) => createGoogle(config.google, { redirectUri: `${base}/auth/google/callback`, allowedDomains: config.allowedDomains, fetchFn });
  const google = config.google.clientId && config.google.clientSecret ? makeGoogle(config.publicUrl) : null;
  const adminGoogle = google && config.adminHost ? makeGoogle(config.adminUrl) : null;
  const googleFor = (req) => (onAdminHost(req) ? adminGoogle : google);

  const SECURITY_HEADERS = {
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
      "manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Robots-Tag': 'noindex, nofollow' // a school's events and pages are not for search engines
  };
  if (config.secure) SECURITY_HEADERS['Strict-Transport-Security'] = 'max-age=15552000';
  const menu = createMenu({ district: config.menu.district, menuId: config.menu.id, site: config.menu.site, fetchFn, log });
  const filter = createFilter(() => state.blockedWords || []);
  // Throws 400 if anything a student typed has a word that doesn't belong on a school site.
  function checkWords(...texts) {
    const w = filter.find(...texts);
    if (w) throw bad(`Please keep it school-appropriate ("${w}" isn't allowed here)`);
  }

  // ---------- small helpers ----------
  const today = () => cal.schoolNow(config.tz).date;
  // Owners are the ADMIN_EMAILS (always admins, can't be removed in the app); other admins are
  // people an admin promoted on the Admin page.
  const isOwner = (u) => !!u && config.adminEmails.has(u.email);
  const isAdmin = (u) => isOwner(u) || (!!u && u.adminGranted === true);
  // Events go on a board everyone sees, so by default only people an admin has verified may post.
  const canPostEvents = (u) => !!u && (isAdmin(u) || config.eventPosting === 'everyone' || (config.eventPosting === 'verified' && u.verified === true));
  const getUser = (id) => (typeof id === 'string' && hasOwn(state.users, id) ? state.users[id] : null);
  const userCount = () => Object.keys(state.users).length;

  function clientIp(req) {
    const fwd = config.trustProxy ? req.headers['x-real-ip'] : null;
    return String(fwd || req.socket.remoteAddress || 'unknown').split(',')[0].trim().slice(0, 64);
  }
  function addCookie(res, value) {
    const prev = res.getHeader('Set-Cookie');
    res.setHeader('Set-Cookie', prev ? [].concat(prev, value) : [value]);
  }
  const clearCookie = (res, name) => addCookie(res, serializeCookie(name, '', { maxAge: 0, secure: config.secure }));

  function sendJson(res, status, data, headers) {
    let body = Buffer.from(JSON.stringify(data));
    const extra = {};
    if (body.length > 1024 && res.mhsEncoding) { // bigger answers (the calendar, lists) go compressed; fast settings
      body = res.mhsEncoding === 'br'
        ? zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length } })
        : zlib.gzipSync(body, { level: 6 });
      extra['Content-Encoding'] = res.mhsEncoding;
      extra.Vary = 'Accept-Encoding';
    }
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length,
      'Cache-Control': 'no-store', ...extra, ...headers
    });
    res.end(res.mhsHead ? undefined : body);
  }
  function redirect(res, location) {
    res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' });
    res.end();
  }

  // Signed, tamper-proof blob for the sign-in cookie.
  const mac = (s) => crypto.createHmac('sha256', loginKey).update(s).digest('base64url');
  function sign(obj) {
    const body = Buffer.from(JSON.stringify(obj)).toString('base64url');
    return `${body}.${mac(body)}`;
  }
  function unsign(str) {
    const [body, tag] = String(str || '').split('.');
    if (!body || !tag || !safeEqual(tag, mac(body))) return null;
    try {
      const obj = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      return obj && obj.exp > Date.now() ? obj : null;
    } catch { return null; }
  }
  // Only same-site page names (optionally with a short query) may be used as a post-sign-in destination.
  function safeNext(next) {
    return typeof next === 'string' && /^[a-z]+\.html(\?[A-Za-z0-9_=&.-]{0,100})?(#[a-z-]{1,20})?$/.test(next) ? `/${next}` : '/index.html'; // (a section like #account comes back too)
  }

  // ---------- users, sessions ----------
  function currentUser(req) {
    const token = parseCookies(req.headers.cookie)[sidOf(req)];
    if (!token || token.length > 100) return null;
    const hash = sha256hex(token);
    const s = hasOwn(state.sessions, hash) ? state.sessions[hash] : null;
    if (!s || s.expires < Date.now()) return null;
    if (!!s.admin !== onAdminHost(req)) return null; // an admin-host session works only there, and the other way round
    const user = getUser(s.userId);
    // when they last used the site (not just signed in: a session lasts weeks). Noted at most every
    // five minutes, and saved with the next write or by the five-minute timer below.
    if (user && Date.now() - (user.lastSeen || 0) > SEEN_EVERY) { user.lastSeen = Date.now(); seenDirty = true; }
    return user;
  }
  function createSession(req, res, user) {
    const admin = onAdminHost(req);
    const name = admin ? ADMIN_SID : SID;
    const old = parseCookies(req.headers.cookie)[name];
    if (old) delete state.sessions[sha256hex(old)]; // never reuse a session across sign-ins
    const token = crypto.randomBytes(32).toString('base64url');
    const life = admin ? ADMIN_SESSION_HOURS * 3600 : config.sessionDays * 86400; // seconds
    state.sessions[sha256hex(token)] = { userId: user.id, expires: Date.now() + life * 1000, ...(admin ? { admin: true } : {}) };
    const mine = Object.entries(state.sessions).filter(([, s]) => s.userId === user.id).sort((a, b) => a[1].expires - b[1].expires);
    while (mine.length > MAX_SESSIONS_PER_USER) delete state.sessions[mine.shift()[0]];
    db.save();
    addCookie(res, serializeCookie(name, token, { maxAge: life, secure: config.secure, ...(admin ? { sameSite: 'Strict' } : {}) }));
  }
  function uniqueFriendCode() {
    for (;;) {
      const code = newFriendCode();
      if (!Object.values(state.users).some((u) => u.friendCode === code)) return code;
    }
  }
  // First and last name from Google. They are private: only name search and admins use them.
  function googleNames(claims) {
    let given = cleanText(claims.given_name, 30);
    let family = cleanText(claims.family_name, 40);
    if (!given) {
      const [first = '', ...rest] = cleanText(claims.name, 70).split(' ');
      given = first; family = rest.join(' ');
    }
    return { givenName: cleanText(given, 30), familyName: cleanText(family, 40) };
  }
  // Display name: first name + last initial ("Ann L.").
  function nameFrom(given, family) {
    if (given) return family ? `${given} ${Array.from(family)[0].toUpperCase()}.` : given;
    return 'Student';
  }
  // Fields added after the first release get their defaults (old db.json files, backups).
  // What a reset profile goes back to: Google first name and last initial, nothing else.
  const resetFields = (u) => ({ name: nameFrom(u.givenName, u.familyName), grade: null, bio: '', pronouns: '', interests: [], avatar: avatars.clean(null) });
  // Everyone agrees to the Privacy & Terms page before using the site; a new version asks again.
  // Change TERMS_VERSION (and the date on public/terms.html) whenever that page changes.
  const TERMS_VERSION = '2026-12-18';
  let feedbackFeature = null, photosFeature = null; // set up with the other features below
  // Semester 2: from its first day, everyone with classes is asked once (on Today) whether they are
  // still right, for SEMESTER_ASK_DAYS. The day is the one an admin set (state.school.semester2), or
  // else the first school day after the last day off the calendar names as the end of semester 1.
  const SEMESTER_ASK_DAYS = 45;
  const termDate = (key) => { const v = isPlainObject(state.school) ? state.school[key] : null; return typeof v === 'string' && cal.parseDate(v) !== null ? v : null; };
  function semester2Day() {
    const set = termDate('semester2');
    if (set) return set;
    const end1 = termDate('semester1End'); // the admin's last day of semester 1 comes before the calendar guess
    if (end1) return cal.nextSchoolDay(state.calendar, end1, 1);
    const ends = Object.entries((state.calendar && state.calendar.noSchool) || {}).filter(([, label]) => /\bsem(ester)?\.?\s*(1|one)\b/i.test(String(label))).map(([d]) => d).sort();
    return ends.length ? cal.nextSchoolDay(state.calendar, ends[ends.length - 1], 1) : null;
  }
  // The semester dates everything else uses: what an admin set, else worked out (null: not known).
  //   semester1End: last day of semester 1 (else the school day before semester 2 starts)
  //   semester2: first day of semester 2;  semester2End: last day of the school year (admin only)
  function semesters() {
    const semester2 = semester2Day();
    const semester1End = termDate('semester1End') || (semester2 ? cal.nextSchoolDay(state.calendar, semester2, -1) : null);
    return { semester1End, semester2, semester2End: termDate('semester2End') };
  }
  // the day to ask this person about (null: nothing to ask)
  function semesterPrompt(u) {
    const day = semester2Day(), t = today();
    const yearEnd = termDate('semester2End');
    if (!day || t < day || t > cal.addDays(day, SEMESTER_ASK_DAYS) || (yearEnd && t > yearEnd)) return null;
    // answered for this semester: also when its first day moved a little since (a snow day, a corrected date)
    if (typeof u.classesSemester === 'string' && u.classesSemester >= cal.addDays(day, -7) && u.classesSemester <= cal.addDays(day, 7)) return null;
    if (!Object.keys(u.classes || {}).length || cal.schoolNow(config.tz, new Date(u.created)).date >= day) return null; // nothing to update, or they joined this semester (school time)
    return day;
  }
  // may this person make public share links? (src/shares.js; teachers only until an admin picks)
  const canShare = (u) => { const m = state.school && state.school.publicSharing; return m === 'on' || (m !== 'off' && u.role === 'teacher' && u.teacherApproved !== false); };
  const agreedNow = (u) => !!u && isPlainObject(u.agreed) && u.agreed.version === TERMS_VERSION;
  function fillUserDefaults(u) {
    if (typeof u.givenName !== 'string') u.givenName = '';
    if (typeof u.familyName !== 'string') u.familyName = '';
    if (typeof u.searchable !== 'boolean') u.searchable = true;
    for (const k of REMOVED_USER_FIELDS) delete u[k];
    // 'student' or 'teacher', picked at sign-up (null until then); accounts from before roles are students
    if (!(ROLES.includes(u.role) || u.role === null)) u.role = 'student';
    // a teacher sign-up waits for an admin to approve it; teachers from before this are approved
    if (u.role === 'teacher' && typeof u.teacherApproved !== 'boolean') u.teacherApproved = true;
    if (u.role !== 'teacher') delete u.teacherApproved;
    // People you may know: whether you see suggestions, and how others may be shown you
    // (before these settings, only people in name search were suggested)
    if (!isPlainObject(u.suggest)) u.suggest = { show: true, viaFriends: u.searchable };
    for (const k of Object.keys(u.suggest)) if (!SUGGEST_KEYS.includes(k)) delete u.suggest[k]; // (viaClasses: removed)
    for (const k of SUGGEST_KEYS) if (typeof u.suggest[k] !== 'boolean') u.suggest[k] = true;
    if (!GRADES.includes(u.grade)) u.grade = null;
    if (typeof u.bio !== 'string') u.bio = '';
    if (typeof u.profileLocked !== 'boolean') u.profileLocked = false;
    if (typeof u.adminGranted !== 'boolean') u.adminGranted = false;
    if (typeof u.pronouns !== 'string') u.pronouns = '';
    if (!Array.isArray(u.interests)) u.interests = [];
    u.avatar = avatars.clean(u.avatar);
    if (!Array.isArray(u.hiddenSuggestions)) u.hiddenSuggestions = [];
    return u;
  }
  { // the removed schedule sharing: its stored settings go from every account, once
    const had = Object.values(state.users).filter((u) => REMOVED_USER_FIELDS.some((k) => hasOwn(u, k)) || (isPlainObject(u.suggest) && hasOwn(u.suggest, 'viaClasses'))).length;
    for (const u of Object.values(state.users)) fillUserDefaults(u);
    if (had) { db.save(); log(`Friend schedule sharing removed: its settings were deleted from ${had} accounts`); }
  }
  state.calendar = cal.cleanCalendar(state.calendar); // fills in anything newer than the saved file (customTypes)
  { // the final-exam days as the school runs them (src/examdays.js): replaces the first, hour-based ones, once
    const swapped = require('./examdays').upgradeExamDays(state.calendar);
    if (swapped.length) { state.calendar = cal.cleanCalendar(state.calendar); db.save(); log(`Exam day schedules updated: ${swapped.join(', ')}`); }
  }

  function upsertUser(claims) {
    const email = claims.email.toLowerCase();
    let user = Object.values(state.users).find((u) => u.sub === claims.sub);
    if (user && user.archived) throw new AuthError(`account archived (${user.archived.reason || 'graduated'})`, user.archived.reason === 'inactive' ? 'inactive' : user.archived.reason === 'left' ? 'left' : 'archived');
    const isNew = !user;
    const names = googleNames(claims);
    if (!user) {
      if (userCount() >= config.maxUsers) throw new AuthError('user limit reached', 'full');
      user = fillUserDefaults({
        id: randomId(), sub: claims.sub, email, name: nameFrom(names.givenName, names.familyName), created: Date.now(), lastLogin: 0,
        classes: {}, friends: [], friendCode: uniqueFriendCode(), verified: false, role: null,
        // name search starts off: a new account turns it on (sign-up step or Profile → Privacy)
        searchable: false,
        suggest: { show: true, viaFriends: true }
      });
      state.users[user.id] = user;
    }
    user.email = email; // follows the Google account if the address changes
    Object.assign(user, names);
    user.lastLogin = Date.now();
    user.lastSeen = user.lastLogin;
    return { user, isNew };
  }
  function deleteUser(id) {
    const gone = state.users[id];
    delete state.users[id];
    for (const [h, s] of Object.entries(state.sessions)) if (s.userId === id) delete state.sessions[h];
    for (const u of Object.values(state.users)) {
      u.friends = u.friends.filter((f) => f !== id);
      u.hiddenSuggestions = u.hiddenSuggestions.filter((f) => f !== id);
    }
    for (const f of features) f.forgetUser(id, gone);
    db.save();
  }
  const profile = (u) => ({
    id: u.id, name: u.name, admin: isAdmin(u), owner: isOwner(u), verified: u.verified === true, canPostEvents: canPostEvents(u),
    friendCode: u.friendCode, searchable: u.searchable, role: u.role,
    suggest: { ...u.suggest }, hiddenSuggestions: u.hiddenSuggestions.length,
    grade: u.grade, bio: u.bio, profileLocked: u.profileLocked, pronouns: u.pronouns, interests: u.interests, avatar: u.avatar,
    mustAgree: !agreedNow(u), termsVersion: TERMS_VERSION, canShare: canShare(u), semesterPrompt: semesterPrompt(u), teacherPending: u.role === 'teacher' && u.teacherApproved === false,
    photo: photoUrl(u), pendingPhoto: isPlainObject(u.photo) && u.photo.pending ? `/photos/${u.photo.pending}.jpg` : null,
    unreadFeedback: feedbackFeature ? feedbackFeature.unreadFor(u) : 0
  });
  // What anyone signed in may see of someone (search results, suggestions, requests).
  // an approved profile photo, if they have one (src/photos.js)
  const photoUrl = (u) => (isPlainObject(u.photo) && u.photo.approved ? `/photos/${u.photo.approved}.jpg` : null);
  const publicCard = (u) => ({ id: u.id, name: u.name, grade: u.grade, avatar: u.avatar, photo: photoUrl(u) });
  // Ids of people who are friends with `u` both ways.
  const confirmedFriends = (u) => u.friends.filter((id) => { const o = getUser(id); return o && !o.archived && o.friends.includes(u.id); });
  // What friends see: the card plus the rest of the profile. Never anyone's classes, rooms, lunch or
  // where they are: a student's schedule is seen only by that student.
  const friendCard = (u) => ({ ...publicCard(u), bio: u.bio, pronouns: u.pronouns, interests: u.interests });

  // ---------- validation ----------
  // Classes are keyed by color block: { yellow: { name, teacher, room }, green: { ..., lunch: 'A' } },
  // plus `advisory` ({ name, teacher, room }; the name defaults to "Advisory").
  function cleanClasses(input) {
    if (!isPlainObject(input)) throw bad('Invalid classes');
    const out = {};
    for (const block of [...bell.BLOCK_KEYS, bell.ADVISORY].filter((k) => hasOwn(input, k))) {
      const c = input[block];
      if (!isPlainObject(c)) continue;
      const teacher = cleanText(c.teacher, 60), room = cleanText(c.room, 20);
      const name = cleanText(c.name, 60) || (block === bell.ADVISORY && (teacher || room) ? 'Advisory' : '');
      if (!name) continue; // a blank name clears the block
      out[block] = { name, teacher, room };
      if (bell.LUNCH_BLOCKS.includes(block) && bell.LUNCH_NAMES.includes(c.lunch)) out[block].lunch = c.lunch;
    }
    return out;
  }
  function cleanGrade(v) {
    if (v === null || v === '') return null;
    const g = typeof v === 'string' && /^\d{1,2}$/.test(v) ? Number(v) : v;
    if (!GRADES.includes(g)) throw bad('Pick a grade from 9 to 12');
    return g;
  }
  // Profile fields anyone may send (name, grade, bio). Returns only the ones present.
  function cleanProfileFields(b) {
    const out = {};
    if (b.name !== undefined) {
      out.name = cleanText(b.name, 40);
      if (!out.name) throw bad('Enter a name');
    }
    if (b.grade !== undefined) out.grade = cleanGrade(b.grade);
    if (b.bio !== undefined) {
      if (typeof b.bio !== 'string') throw bad('Invalid bio');
      out.bio = cleanText(b.bio, 160);
    }
    if (b.pronouns !== undefined) {
      if (typeof b.pronouns !== 'string') throw bad('Invalid pronouns');
      out.pronouns = cleanText(b.pronouns, 20);
    }
    if (b.interests !== undefined) {
      if (!Array.isArray(b.interests) || b.interests.length > 10) throw bad('Invalid interests');
      const seen = new Set();
      out.interests = [];
      for (const i of b.interests) {
        const t = cleanText(i, 24);
        if (!t || seen.has(t.toLowerCase())) continue;
        seen.add(t.toLowerCase());
        out.interests.push(t);
      }
      if (out.interests.length > 5) throw bad('Pick up to 5 interests');
    }
    if (b.avatar !== undefined) {
      if (!isPlainObject(b.avatar)) throw bad('Invalid avatar');
      out.avatar = avatars.clean(b.avatar);
    }
    return out;
  }
  const { sameClass } = bell; // same name, same teacher (by last name) when both have one
  // Admin-managed links: validated like any user input; returns null for an invalid entry.
  // An http(s) address, normalized, or null.
  function cleanUrl(v) {
    const s = typeof v === 'string' ? v.trim() : '';
    let u;
    try { u = new URL(s); } catch { return null; }
    return s.length <= 500 && (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : null;
  }
  function cleanLink(l) {
    if (!isPlainObject(l)) return null;
    const title = cleanText(l.title, 80);
    const url = cleanUrl(l.url);
    if (!title || !url) return null;
    return {
      id: typeof l.id === 'string' && /^[0-9a-f]{16}$/.test(l.id) ? l.id : randomId(),
      title, url, category: cleanText(l.category, 40) || 'Other', description: cleanText(l.description, 160)
    };
  }
  if (!Array.isArray(state.links)) {
    state.links = DEFAULT_LINKS.map(([category, title, url, description]) => cleanLink({ category, title, url, description }));
    db.save();
  } else {
    state.links = state.links.map(cleanLink).filter(Boolean).slice(0, MAX_LINKS);
  }
  // Lowercase, accents removed, only letters/digits: 'José O\'Neil' -> ['jose', 'oneil']
  const nameWords = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/['\u2019.]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);


  // ---------- backup / restore ----------
  const SCHOOL_DATES = ['graduation', 'graduated', 'semester1End', 'semester2', 'semester2End'];
  const SCHOOL_KEYS = [...SCHOOL_DATES, 'publicSharing'];
  function exportData() {
    return {
      // 'mhs-hub' is the file format's id from before the rename: kept so old backups still restore
      app: 'mhs-hub', version: 2, exportedAt: new Date().toISOString(),
      users: Object.values(state.users).map((u) => ({
        id: u.id, sub: u.sub, email: u.email, name: u.name, created: u.created, lastLogin: u.lastLogin, lastSeen: u.lastSeen || u.lastLogin,
        classes: u.classes, friends: u.friends, friendCode: u.friendCode, verified: u.verified === true,
        givenName: u.givenName, familyName: u.familyName, searchable: u.searchable, suggest: u.suggest,
        grade: u.grade, bio: u.bio, profileLocked: u.profileLocked, adminGranted: u.adminGranted,
        pronouns: u.pronouns, interests: u.interests, avatar: u.avatar, hiddenSuggestions: u.hiddenSuggestions,
        calendarToken: u.calendarToken, agreed: u.agreed, photo: u.photo, archived: u.archived, role: u.role, teacherApproved: u.teacherApproved,
        classesSemester: u.classesSemester, schoolCalsOff: u.schoolCalsOff
      })),
      // the school's own settings (not the owner's test accounts)
      school: Object.fromEntries(SCHOOL_KEYS.filter((k) => isPlainObject(state.school) && state.school[k] != null).map((k) => [k, state.school[k]])),
      events: state.events,
      calendar: state.calendar,
      links: state.links,
      ...Object.assign({}, ...features.map((f) => f.exportData()))
    };
  }
  // Validates everything from the file as if it were fresh user input.
  function importData(data) {
    if (!isPlainObject(data) || data.app !== 'mhs-hub' || data.version !== 2) throw bad('That is not an MHS Today backup file');
    if (!Array.isArray(data.users) || data.users.length > config.maxUsers) throw bad('The backup has an invalid user list');
    const users = {};
    const subs = new Set();
    const codes = new Set();
    const friendIds = {};
    for (const u of data.users) {
      if (!isPlainObject(u) || typeof u.id !== 'string' || !/^[0-9a-f]{16}$/.test(u.id) || hasOwn(users, u.id)) throw bad('The backup has an invalid user');
      const sub = typeof u.sub === 'string' ? u.sub.slice(0, 255) : '';
      const email = typeof u.email === 'string' ? u.email.toLowerCase().slice(0, 254) : '';
      if (!sub || !email || subs.has(sub)) throw bad('The backup has an invalid or duplicate user');
      subs.add(sub);
      let code = normalizeFriendCode(u.friendCode);
      if (code && codes.has(code)) code = null;
      if (code) codes.add(code);
      friendIds[u.id] = Array.isArray(u.friends) ? u.friends : [];
      users[u.id] = fillUserDefaults({
        id: u.id, sub, email, name: cleanText(u.name, 40) || 'Student', created: num(u.created), lastLogin: num(u.lastLogin), lastSeen: Math.max(num(u.lastSeen), num(u.lastLogin)),
        classes: cleanClasses(isPlainObject(u.classes) ? u.classes : {}), friends: [], friendCode: code,
        verified: u.verified === true, givenName: cleanText(u.givenName, 30), familyName: cleanText(u.familyName, 40),
        searchable: u.searchable !== false, grade: GRADES.includes(u.grade) ? u.grade : null, bio: cleanText(u.bio, 160),
        role: ROLES.includes(u.role) ? u.role : u.role === null ? null : 'student',
        ...(u.role === 'teacher' && u.teacherApproved === false ? { teacherApproved: false } : {}), // a backup from before approvals: approved
        suggest: isPlainObject(u.suggest) ? Object.fromEntries(SUGGEST_KEYS.map((k) => [k, u.suggest[k] !== false])) : undefined,
        profileLocked: u.profileLocked === true, adminGranted: u.adminGranted === true, avatar: avatars.clean(u.avatar),
        photo: isPlainObject(u.photo) ? u.photo : null // checked against the files by src/photos.js
      });
      try {
        Object.assign(users[u.id], cleanProfileFields({
          pronouns: typeof u.pronouns === 'string' ? u.pronouns : '',
          interests: Array.isArray(u.interests) ? u.interests.slice(0, 5) : []
        }));
      } catch { /* keep the defaults */ }
      if (typeof u.calendarToken === 'string' && /^[0-9a-f]{48}$/.test(u.calendarToken)) users[u.id].calendarToken = u.calendarToken;
      if (isPlainObject(u.agreed) && typeof u.agreed.version === 'string' && u.agreed.version.length <= 20) users[u.id].agreed = { version: u.agreed.version, at: num(u.agreed.at) };
      if (isPlainObject(u.archived)) users[u.id].archived = { at: num(u.archived.at), deleteAfter: num(u.archived.deleteAfter), reason: ARCHIVE_REASONS.includes(u.archived.reason) ? u.archived.reason : 'graduated' };
      if (typeof u.classesSemester === 'string' && cal.parseDate(u.classesSemester) !== null) users[u.id].classesSemester = u.classesSemester;
      if (Array.isArray(u.schoolCalsOff)) users[u.id].schoolCalsOff = u.schoolCalsOff.filter((x) => typeof x === 'string' && /^[a-z0-9]{1,16}$/.test(x)).slice(0, 8);
      users[u.id].rawHidden = Array.isArray(u.hiddenSuggestions) ? u.hiddenSuggestions : [];
    }
    for (const u of Object.values(users)) {
      u.friends = [...new Set(friendIds[u.id].filter((f) => typeof f === 'string' && f !== u.id && hasOwn(users, f)))].slice(0, MAX_FRIENDS);
      u.hiddenSuggestions = [...new Set(u.rawHidden.filter((f) => typeof f === 'string' && f !== u.id && hasOwn(users, f)))].slice(0, MAX_HIDDEN_SUGGESTIONS);
      delete u.rawHidden;
      while (!u.friendCode) {
        const c = newFriendCode();
        if (!codes.has(c)) { codes.add(c); u.friendCode = c; }
      }
    }
    // Someone who already has an account here (the same Google account) keeps what this server knows
    // better than the file: their current email (it can't be changed by editing a backup), their
    // Google Tasks connection (never in backups) and their calendar link as it is now: a link they
    // replaced or turned off after the backup was made stays dead (the file's link only counts for
    // accounts this server doesn't have, like when moving to a new server).
    const bySub = new Map(Object.values(state.users).map((u) => [u.sub, u]));
    const here = new Set();
    for (const u of Object.values(users)) {
      const old = bySub.get(u.sub);
      if (!old) continue;
      here.add(u);
      u.email = old.email;
      if (old.googleTasks) u.googleTasks = old.googleTasks;
      if (old.integrations) u.integrations = old.integrations;
      // the devices that get notifications and what they asked for: the browsers still hold these subscriptions
      if (Array.isArray(old.pushSubs) && old.pushSubs.length) u.pushSubs = old.pushSubs;
      if (isPlainObject(old.notify)) u.notify = old.notify;
      if (old.calendarToken) u.calendarToken = old.calendarToken; else delete u.calendarToken;
    }
    // two accounts must not end up with the same calendar link (the account that has it here keeps it)
    const tokens = new Set([...here].map((u) => u.calendarToken).filter(Boolean));
    for (const u of Object.values(users)) {
      if (here.has(u) || !u.calendarToken) continue;
      if (tokens.has(u.calendarToken)) delete u.calendarToken; else tokens.add(u.calendarToken);
    }
    db.snapshot('before-restore'); // the previous data stays recoverable
    state.users = users;
    const counts = Object.assign({ events: 0, droppedEvents: 0 }, ...features.map((f) => f.importData(data, users) || {}));
    state.calendar = cal.cleanCalendar(data.calendar, today());
    if (isPlainObject(data.school)) { // (a backup from before these were kept: the settings here stay)
      const next = { ...(isPlainObject(state.school) ? state.school : {}) };
      for (const k of SCHOOL_DATES) { if (typeof data.school[k] === 'string' && cal.parseDate(data.school[k]) !== null) next[k] = data.school[k]; else delete next[k]; }
      if (['on', 'off', 'teachers'].includes(data.school.publicSharing)) next.publicSharing = data.school.publicSharing; else delete next.publicSharing;
      if (next.graduation === undefined) next.graduation = null;
      if (next.graduated === undefined) next.graduated = null;
      state.school = next;
    }
    if (Array.isArray(data.links)) state.links = data.links.map(cleanLink).filter(Boolean).slice(0, MAX_LINKS);
    for (const [h, s] of Object.entries(state.sessions)) if (!hasOwn(users, s.userId)) delete state.sessions[h];
    db.save();
    return { users: data.users.length, events: counts.events, droppedEvents: counts.droppedEvents };
  }

  // ---------- API routes ----------
  const routes = [];
  const features = []; // study sessions, Google Tasks, groups (and events), tools...: see below
  function route(method, pattern, opts, handler) {
    const names = [];
    const re = new RegExp('^' + pattern.replace(/:([a-z]+)/g, (_, n) => { names.push(n); return '([^/]+)'; }) + '$');
    // audit: false = not worth recording (look-ups, push settings); auditBody: false = record that it
    // happened but not what was sent (a whole backup file, someone's private Google Tasks)
    routes.push({ method, pattern, re, names, auth: opts.auth, maxBody: opts.maxBody, audit: opts.audit !== false, auditBody: opts.auditBody !== false, handler });
  }
  // Runs one API route as `user` without an HTTP request, with every check the route itself makes
  // (ownership, the word filter, its limits), and records it in the audit log as coming from `via`.
  // Used by the Google Calendar sync (src/integrations/) to bring a person's own edits back. Throws the
  // route's HttpError when it refuses.
  async function invoke(user, method, pathname, body = {}, via = 'Google Calendar') {
    const found = routes.find((r) => r.method === method && r.re.test(pathname));
    if (!found || found.auth !== 'user') throw new HttpError(404, 'Not found');
    if (!user || getUser(user.id) !== user || user.archived) throw new HttpError(401, 'Sign in first');
    if (!agreedNow(user)) throw Object.assign(new HttpError(403, 'Please read and agree to the Privacy & Terms first'), { mustAgree: true });
    if (user.role === 'teacher' && STUDENT_ONLY.test(pathname)) throw new HttpError(403, 'That part of MHS Today is for students');
    const m = found.re.exec(pathname);
    const params = {};
    found.names.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]); });
    const url = new URL(pathname, config.publicUrl);
    const result = await found.handler({ req: null, res: { writableEnded: false }, url, params, user, body });
    if (found.audit) audit(`${method} ${found.pattern} (from ${via})`, null, user, { target: Object.keys(params).length ? params : null, detail: found.auditBody ? auditDetail(body) : null });
    return result;
  }
  // The audit log: every change anyone makes, sign-ins, and refused admin attempts.
  const actorOf = (u) => (u ? { id: u.id, name: u.name, email: u.email } : null);
  function audit(action, req, user, { target = null, detail = null } = {}) {
    auditLog.record(action, { actor: actorOf(user), target, detail, ip: req ? clientIp(req) : null });
  }
  function auditDetail(body) {
    if (!isPlainObject(body) || !Object.keys(body).length) return null;
    try {
      const text = JSON.stringify(body);
      return text.length <= 2000 ? body : `${text.slice(0, 2000)}… (${text.length} characters)`;
    } catch { return '(could not be written out)'; } // the change is still logged
  }

  // Feature modules add their own routes and say how to back up, restore and tidy their data, and
  // what to remove when someone deletes their account.
  const shared = {
    route, state, db, log, config, HttpError, bad, isAdmin, isOwner, getUser, canPostEvents, cleanText, cleanUrl, randomId, limiter, clientIp, isTeacher: (u) => !!u && u.role === 'teacher',
    // a teacher whose account an admin has approved (new teacher sign-ups wait for that)
    approvedTeacher: (u) => !!u && u.role === 'teacher' && u.teacherApproved !== false,
    today, cal, bell, semesters, sameClass, isPlainObject, hasOwn, num, publicCard, confirmedFriends, checkWords, features, fetchFn, google, secrets, audit, invoke, agreedNow,
    // notify(userIds, kind, { title, body, url }): push notifications (set up by src/push.js below)
    notify: (...a) => (push ? push.notify(...a) : undefined)
  };
  let push = null;
  // reports first: the other features register what can be reported
  const reports = require('./reports')(shared);
  shared.reports = reports;
  reports.register('profile', {
    hide: false, // a reported profile stays up; an admin can reset it
    locate(ref, user) {
      const t = typeof ref.id === 'string' ? getUser(ref.id) : null;
      return t ? { id: t.id, ref: { id: t.id }, author: t.id, summary: [t.name, t.pronouns, t.bio, t.interests.join(', ')].filter(Boolean).join(' · '), link: '' } : null;
    },
    remove(ref) { const t = getUser(ref.id); if (t) { Object.assign(t, resetFields(t)); photosFeature.clear(t); db.save(); } },
    exists: (ref) => !!getUser(ref.id)
  });
  const calendarFeed = require('./icalendar')(shared);
  const tasks = require('./tasks')(shared);
  feedbackFeature = require('./feedback')(shared);
  photosFeature = require('./photos')(shared);
  const plansFeature = require('./plans')(shared), groupsFeature = require('./groups')(shared);
  const schoolCals = require('./schoolcals')(shared);
  const integrations = require('./integrations')(shared);
  features.push(reports, require('./study')(shared), require('./classevents')(shared), plansFeature, require('./todos')(shared), tasks, groupsFeature, require('./tools')(shared), require('./notices')(shared), feedbackFeature, photosFeature, schoolCals, calendarFeed, integrations);
  push = require('./push')(shared);
  features.push(push);
  features.push(require('./shares')(shared, { plans: plansFeature, groups: groupsFeature, calendarFeed }));
  for (const f of features) if (f.upgrade) f.upgrade();

  // What the host checks: fine while the server answers and its data is being saved.
  // Also says which release is running (the version in package.json), and nothing else about the server.
  route('GET', '/api/health', { auth: 'none' }, () => {
    if (db.failing()) throw new HttpError(503, 'Data is not being saved (see the server log)');
    return { ok: true, version: APP_VERSION };
  });

  route('GET', '/api/me', { auth: 'none' }, ({ req, user }) => ({
    user: user ? profile(user) : null,
    // adminUrl: the admin panel's own address (ADMIN_HOST), only there; adminLinks: whether this site shows
    // admins a way to the admin panel (not when it has its own address: the site keeps nothing of it)
    config: { siteUrl: config.publicUrl, adminUrl: onAdminHost(req) ? config.adminUrl : '', adminHost: onAdminHost(req), adminLinks: !config.adminHost || onAdminHost(req), signIn: !!google, testers: testerEmails().length > 0, allowedDomains: config.allowedDomains, eventPosting: config.eventPosting, tz: config.tz, assignments: tasks.enabled }
  }));
  route('PUT', '/api/me', { auth: 'user' }, ({ user, body }) => {
    const fields = cleanProfileFields(body);
    if (user.role === 'teacher' && fields.grade !== undefined) fields.grade = null; // teachers aren't in a grade
    checkWords(fields.name, fields.bio, fields.pronouns, fields.interests || []);
    if (Object.keys(fields).length && user.profileLocked) throw new HttpError(403, 'An admin has locked your profile, so it can\'t be changed right now');
    // Lesson plans reach students by the teacher's last name: from Google, or (when Google has none)
    // the last word of this display name. Once an admin has approved a teacher, that last name is
    // what they approved, so only an admin may change it (otherwise a teacher could take another
    // teacher's name and reach that teacher's students).
    if (fields.name !== undefined && user.role === 'teacher' && user.teacherApproved !== false && !bell.teacherKey(user.familyName)
      && bell.teacherKey(fields.name) !== bell.teacherKey(user.name)) {
      throw new HttpError(403, 'Students find your lesson plans by your last name, so an admin has to change it for you. You can still change the rest of your name.');
    }
    if (body.searchable !== undefined && typeof body.searchable !== 'boolean') throw bad('Invalid setting');
    if (body.suggest !== undefined && (!isPlainObject(body.suggest) || Object.entries(body.suggest).some(([k, v]) => !SUGGEST_KEYS.includes(k) || typeof v !== 'boolean'))) throw bad('Invalid setting');
    Object.assign(user, fields);
    if (body.searchable !== undefined) user.searchable = body.searchable;
    if (body.suggest !== undefined) Object.assign(user.suggest, body.suggest);
    db.save();
    return profile(user);
  });
  route('POST', '/api/me/friend-code', { auth: 'user' }, ({ user }) => {
    user.friendCode = uniqueFriendCode();
    db.save();
    return profile(user);
  });
  // "My classes are the same this semester": stops the semester 2 question
  route('POST', '/api/me/semester', { auth: 'user' }, ({ user }) => {
    const sem = semester2Day();
    if (sem && today() >= sem) { user.classesSemester = sem; db.save(); }
    return { ok: true };
  });
  route('POST', '/api/me/agree', { auth: 'user' }, ({ user, body }) => {
    if (body.version !== TERMS_VERSION) throw bad('Reload the page to see the latest Privacy & Terms');
    if (body.searchable !== undefined && typeof body.searchable !== 'boolean') throw bad('Invalid setting');
    if (user.role === null) { // a new account says whether it's a student or a teacher
      if (!ROLES.includes(body.role)) throw bad('Pick student or teacher');
      user.role = body.role;
      if (user.role === 'teacher') {
        user.searchable = false; user.suggest = { show: false, viaFriends: false };
        user.teacherApproved = false; // until an admin approves it (Admin → People): no lesson plans or advising yet
        log(`New teacher account waiting for approval: ${user.id}`);
      }
    }
    // the sign-up step's "let people find me by name" switch (students only; off unless they turn it on)
    if (body.searchable !== undefined && user.role === 'student' && !user.agreed) user.searchable = body.searchable;
    user.agreed = { version: TERMS_VERSION, at: Date.now() };
    db.save();
    return profile(user);
  });
  // Everything the site keeps about you, as one file (Privacy page → Download my data).
  route('GET', '/api/me/export', { auth: 'user' }, ({ user, res }) => {
    const friends = confirmedFriends(user).map(getUser).filter(Boolean).map((f) => f.name);
    const data = Object.assign({
      exported: new Date().toISOString(),
      account: {
        ...profile(user), email: user.email, nameFromGoogle: [user.givenName, user.familyName].filter(Boolean).join(' ') || null,
        created: user.created, lastLogin: user.lastLogin, lastSeen: user.lastSeen || user.lastLogin, agreed: user.agreed || null
      },
      classes: user.classes, friends, calendarLink: !!user.calendarToken,
      // devices that get notifications (how many); Google connections (yes or no)
      notificationDevices: Array.isArray(user.pushSubs) ? user.pushSubs.length : 0, notifications: user.notify || null,
      googleConnections: { tasks: !!(user.googleTasks && user.googleTasks.token), connectedApps: !!(user.integrations && user.integrations.google), keptCalendarId: (user.integrations && user.integrations.googleCalendar) || null }
    }, ...features.map((f) => (f.userData ? f.userData(user) : {})));
    const body = JSON.stringify(data, null, 2);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store',
      'Content-Disposition': 'attachment; filename="my-mhs-today-data.json"'
    });
    res.end(body);
  });
  route('DELETE', '/api/me', { auth: 'user' }, ({ user, res }) => {
    log(`Account deleted by its owner: ${user.id}`);
    deleteUser(user.id);
    clearCookie(res, SID);
    return { ok: true };
  });
  route('POST', '/api/logout', { auth: 'none' }, ({ req, res }) => {
    const token = parseCookies(req.headers.cookie)[sidOf(req)];
    if (token) { delete state.sessions[sha256hex(token)]; db.save(); }
    clearCookie(res, sidOf(req));
    return { ok: true };
  });

  route('GET', '/api/calendar', { auth: 'none' }, () => ({ tz: config.tz, serverTime: Date.now(), calendar: state.calendar, semesters: semesters() }));

  // Lunch menu for a day (default today). The server fetches it so pages never talk to other sites.
  route('GET', '/api/lunch', { auth: 'none' }, async ({ url }) => {
    const t = today();
    const date = url.searchParams.get('date') || t;
    if (cal.parseDate(date) === null || date < cal.addDays(t, -60) || date > cal.addDays(t, 60)) throw bad('Pick a date within two months');
    return { ...(await menu.day(date)), source: menu.pageUrl };
  });

  route('GET', '/api/links', { auth: 'none' }, () => state.links);

  route('GET', '/api/classes', { auth: 'user' }, ({ user }) => user.classes);
  route('PUT', '/api/classes', { auth: 'user' }, ({ user, body }) => {
    // a real schedule changes a few times a term; dozens of saves an hour would be someone trying
    // class names to see who turns up in suggestions
    if (!limiter.hit(`classes:${user.id}`, 30, 3600e3)) throw new HttpError(429, 'You\'ve changed your schedule a lot in the last hour. Try again later.');
    const classes = cleanClasses(body);
    // class names and rooms reach other people (friends, and teachers as "what students call the class"):
    // the word filter applies. Teacher names don't go through it: real last names can look like blocked words.
    checkWords(Object.values(classes).flatMap((c) => [c.name, c.room]));
    user.classes = classes;
    { const sem = semester2Day(); if (sem && today() >= sem) user.classesSemester = sem; } // saved in semester 2: not asked again
    if (user.role === 'teacher') for (const c of Object.values(user.classes)) { c.teacher = ''; c.room = ''; } // a teacher's own classes: just the names
    db.save();
    return user.classes;
  });

  // Friends: you add someone with their private code; they must add you back.
  const findByCode = (code) => {
    const c = normalizeFriendCode(code);
    return c ? Object.values(state.users).find((u) => u.friendCode === c && u.role !== 'teacher') || null : null;
  };
  route('GET', '/api/friends', { auth: 'user' }, ({ user }) => {
    const friends = [];
    const outgoing = [];
    const incoming = [];
    for (const id of user.friends) {
      const o = getUser(id);
      if (!o || o.archived) continue; // archived at graduation: hidden (they come back if restored)
      if (o.friends.includes(user.id)) friends.push(friendCard(o));
      else outgoing.push(publicCard(o));
    }
    for (const o of Object.values(state.users)) {
      if (!o.archived && o.friends.includes(user.id) && !user.friends.includes(o.id)) incoming.push(publicCard(o));
    }
    const byName = (a, b) => a.name.localeCompare(b.name);
    return { friends: friends.sort(byName), incoming: incoming.sort(byName), outgoing: outgoing.sort(byName) };
  });
  route('POST', '/api/friends/lookup', { auth: 'user', audit: false }, ({ user, body }) => {
    if (!limiter.hit(`flook:${user.id}`, 60, 3600e3)) throw new HttpError(429, 'Too many tries. Wait a bit and try again.');
    const other = findByCode(body.code);
    if (!other) throw new HttpError(404, 'No one has that code');
    if (other.id === user.id) throw bad("That's your own code");
    return { name: other.name };
  });
  // Name search: every word typed must start one of the person's names. Only people who allow it
  // are found, and results show the display name, never the full name or email.
  route('POST', '/api/friends/search', { auth: 'user', audit: false }, ({ user, body }) => {
    const words = nameWords(cleanText(body.q, 60)).slice(0, 4);
    if (words.join('').length < 2) throw bad('Type at least two letters of a name');
    if (!limiter.hit(`fsearch:${user.id}`, 120, 3600e3)) throw new HttpError(429, 'Too many searches. Wait a bit and try again.');
    const results = [];
    for (const o of Object.values(state.users)) {
      if (o.id === user.id || !o.searchable || o.archived || o.role === 'teacher') continue;
      const names = nameWords(`${o.givenName} ${o.familyName} ${o.name}`);
      if (!words.every((w) => names.some((n) => n.startsWith(w)))) continue;
      const mine = user.friends.includes(o.id), theirs = o.friends.includes(user.id);
      results.push({ ...publicCard(o), status: mine && theirs ? 'friends' : mine ? 'requested' : theirs ? 'incoming' : null });
    }
    results.sort((a, b) => a.name.localeCompare(b.name));
    return { results: results.slice(0, 20), more: results.length > 20 };
  });
  // Send a request by friend code, or by id for someone found in name search.
  route('POST', '/api/friends/request', { auth: 'user' }, ({ user, body }) => {
    if (!limiter.hit(`freq:${user.id}`, 30, 3600e3)) throw new HttpError(429, 'Too many requests. Wait a bit and try again.');
    let other;
    if (body.id !== undefined) {
      other = getUser(body.id);
      if (!other || other.archived || other.role === 'teacher' || !(other.searchable || other.friends.includes(user.id) || suggestReason(user, other))) throw new HttpError(404, 'That person can\'t be found');
      if (other.id === user.id) throw bad("That's you");
    } else {
      other = findByCode(body.code);
      if (!other) throw new HttpError(404, 'No one has that code');
      if (other.id === user.id) throw bad("That's your own code");
    }
    if (!user.friends.includes(other.id)) {
      if (user.friends.length >= MAX_FRIENDS) throw bad('Your friend list is full');
      user.friends.push(other.id);
      db.save();
    }
    return { status: other.friends.includes(user.id) ? 'friends' : 'requested', name: other.name };
  });
  route('POST', '/api/friends/:id/accept', { auth: 'user' }, ({ user, params }) => {
    const other = getUser(params.id);
    if (!other || !other.friends.includes(user.id)) throw new HttpError(404, 'That request is gone');
    if (!user.friends.includes(other.id)) {
      if (user.friends.length >= MAX_FRIENDS) throw bad('Your friend list is full');
      user.friends.push(other.id);
      db.save();
    }
    return { ok: true };
  });
  // People you may know: friends of your friends only, for people who allow it (Profile → Privacy).
  // Never through classes: a suggestion must not say anything about who is in which class.
  function suggestReason(user, o, myFriends = new Set(confirmedFriends(user))) {
    if (o.id === user.id || o.archived || o.role === 'teacher' || !o.suggest.viaFriends) return null;
    const mutual = confirmedFriends(o).filter((id) => myFriends.has(id)).length;
    return mutual ? { mutual } : null;
  }
  route('GET', '/api/friends/suggestions', { auth: 'user' }, ({ user }) => {
    if (!user.suggest.show) return { suggestions: [], off: true };
    const myFriends = new Set(confirmedFriends(user));
    const out = [];
    for (const o of Object.values(state.users)) {
      if (user.friends.includes(o.id) || o.friends.includes(user.id) || user.hiddenSuggestions.includes(o.id)) continue;
      const why = suggestReason(user, o, myFriends);
      if (why) out.push({ ...publicCard(o), ...why, score: why.mutual });
    }
    out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    return { suggestions: out.slice(0, 8).map(({ score, ...s }) => s) };
  });
  route('POST', '/api/friends/suggestions/:id/hide', { auth: 'user' }, ({ user, params }) => {
    if (!getUser(params.id)) throw new HttpError(404, 'That person can\'t be found');
    if (!user.hiddenSuggestions.includes(params.id)) {
      user.hiddenSuggestions.push(params.id);
      if (user.hiddenSuggestions.length > MAX_HIDDEN_SUGGESTIONS) user.hiddenSuggestions.shift();
      db.save();
    }
    return { ok: true };
  });
  route('DELETE', '/api/friends/suggestions/hidden', { auth: 'user' }, ({ user }) => {
    user.hiddenSuggestions = [];
    db.save();
    return profile(user);
  });

  // Unfriend, decline a request, or cancel one you sent.
  route('DELETE', '/api/friends/:id', { auth: 'user' }, ({ user, params }) => {
    const other = getUser(params.id);
    user.friends = user.friends.filter((f) => f !== params.id);
    if (other) other.friends = other.friends.filter((f) => f !== user.id);
    db.save();
    return { ok: true };
  });

  // Admin
  route('GET', '/api/admin/status', { auth: 'admin' }, () => ({
    publicUrl: config.publicUrl,
    redirectUri: `${config.publicUrl}/auth/google/callback`,
    adminUrl: config.adminUrl || null,
    adminRedirectUri: config.adminUrl ? `${config.adminUrl}/auth/google/callback` : null,
    signIn: !!google,
    allowedDomains: config.allowedDomains,
    admins: config.adminEmails.size,
    eventPosting: config.eventPosting,
    users: userCount(),
    events: state.events.length,
    ...Object.assign({}, ...features.map((f) => f.status())),
    lastSnapshot: db.lastSnapshot(),
    graduation: isPlainObject(state.school) ? state.school.graduation : null,
    semester2: termDate('semester2'), semester2Day: semester2Day(),
    semester1End: termDate('semester1End'), semester2End: termDate('semester2End'), semesters: semesters(),
    seniors: Object.values(state.users).filter((u) => u.grade === 12 && !u.archived && !isAdmin(u)).length,
    archived: Object.values(state.users).filter((u) => u.archived).length,
    teachersPending: Object.values(state.users).filter((u) => u.role === 'teacher' && u.teacherApproved === false && !u.archived).length,
    tz: config.tz,
    today: today(),
    secureCookies: config.secure
  }));
  // Email addresses and full Google names only for the owners (ADMIN_EMAILS); other admins see the
  // display name, like everyone else.
  route('GET', '/api/admin/users', { auth: 'admin' }, ({ user: viewer }) => Object.values(state.users)
    .map((u) => ({
      id: u.id, name: u.name, ...(isOwner(viewer) ? { email: u.email, fullName: `${u.givenName} ${u.familyName}`.trim() } : {}), created: u.created, lastLogin: u.lastLogin, lastSeen: Math.max(u.lastSeen || 0, u.lastLogin || 0), admin: isAdmin(u),
      teacherPending: u.role === 'teacher' && u.teacherApproved === false,
      verified: u.verified === true, friends: u.friends.length,
      grade: u.grade, bio: u.bio, profileLocked: u.profileLocked, searchable: u.searchable, role: u.role || 'student',
      owner: isOwner(u), pronouns: u.pronouns, interests: u.interests, avatar: u.avatar, photo: photoUrl(u),
      pendingPhoto: isPlainObject(u.photo) && u.photo.pending ? `/photos/${u.photo.pending}.jpg` : null,
      archived: u.archived ? { at: u.archived.at, deleteAfter: u.archived.deleteAfter, reason: u.archived.reason || 'graduated' } : null
    }))
    .sort((a, b) => b.lastSeen - a.lastSeen));
  // Admins can verify people, edit or reset anyone's profile, and lock a profile against changes.
  route('PUT', '/api/admin/users/:id', { auth: 'admin' }, ({ req, user, params, body }) => {
    const target = getUser(params.id);
    if (!target) throw new HttpError(404, 'No such user');
    // Owners (ADMIN_EMAILS) can only be changed by another owner, as with removing one.
    if (isOwner(target) && !isOwner(user)) throw new HttpError(403, 'Only an owner can change an owner');
    for (const k of ['verified', 'profileLocked', 'admin', 'teacherApproved']) if (body[k] !== undefined && typeof body[k] !== 'boolean') throw bad('Invalid setting');
    if (body.teacherApproved !== undefined) { // a teacher sign-up waiting for approval (or approved by mistake)
      if (target.role !== 'teacher') throw bad('Only teacher accounts need approval');
      target.teacherApproved = body.teacherApproved;
      log(`Teacher ${target.id} ${body.teacherApproved ? 'approved' : 'set back to waiting'} by admin ${user.id}`);
      for (const f of features) if (f.onTeacherApproval) f.onTeacherApproval(target);
      db.save();
      return { ok: true, teacherApproved: target.teacherApproved };
    }
    if (body.archived !== undefined) { // only un-archiving: someone archived by mistake (or back at school)
      if (body.archived !== false) throw bad('Invalid setting');
      delete target.archived;
      target.lastSeen = Date.now(); // a restored account starts a fresh year before it counts as inactive again
      log(`User ${target.id} un-archived by admin ${user.id}`);
      db.save();
      return { ok: true };
    }
    if (body.left !== undefined) { // an owner marks someone as having left the school: archived like a graduate
      if (body.left !== true) throw bad('Invalid setting');
      if (!isOwner(user)) { audit('refused (not an owner)', req, user, { target: 'mark as left the school' }); throw new HttpError(403, 'Only the site owners (ADMIN_EMAILS) can do that'); }
      if (isAdmin(target)) throw bad('Admins and owners can\'t be marked as having left. Remove their admin access first.');
      if (target.archived) throw bad('That account is already archived');
      archive(target, Date.now(), 'left');
      log(`User ${target.id} marked as having left the school by owner ${user.id}`);
      db.save();
      return { ok: true };
    }
    if (body.reset !== undefined && body.reset !== true) throw bad('Invalid setting');
    if (body.role !== undefined) { // someone who picked the wrong one at sign-up
      if (!ROLES.includes(body.role)) throw bad('Invalid setting');
      target.role = body.role;
      if (body.role === 'teacher') target.teacherApproved = true; else delete target.teacherApproved; // an admin made them one
      if (body.role === 'teacher') { // as if they'd signed up as one: no friends, not findable, class names only
        Object.assign(target, { searchable: false, suggest: { show: false, viaFriends: false }, grade: null });
        for (const o of Object.values(state.users)) o.friends = o.friends.filter((f) => f !== target.id);
        target.friends = [];
        for (const c of Object.values(target.classes)) { c.teacher = ''; c.room = ''; }
      } else Object.assign(target, { searchable: false, suggest: { show: true, viaFriends: true } }); // like a new student: name search off until they turn it on
      log(`User ${target.id} is now a ${body.role} (admin ${user.id})`);
      db.save();
      return { ok: true, role: target.role };
    }
    if (body.admin !== undefined) {
      if (isOwner(target)) throw bad('This person is an owner (in ADMIN_EMAILS); change that setting to remove them');
      if (target.id === user.id) throw bad("You can't change your own admin role");
    }
    const fields = body.reset ? resetFields(target) : cleanProfileFields(body);
    const changed = [...Object.keys(fields), ...['verified', 'profileLocked', 'admin'].filter((k) => body[k] !== undefined)];
    if (!changed.length) throw bad('Nothing to change');
    Object.assign(target, fields);
    if (body.reset) photosFeature.clear(target); // a reset removes their photo too
    if (body.verified !== undefined) target.verified = body.verified;
    if (body.profileLocked !== undefined) target.profileLocked = body.profileLocked;
    if (body.admin !== undefined) target.adminGranted = body.admin;
    log(`User ${target.id} ${body.reset ? 'profile reset' : `changed (${changed.join(', ')})`} by admin ${user.id}`);
    db.save();
    return {
      ok: true, verified: target.verified === true, name: target.name, grade: target.grade, bio: target.bio, profileLocked: target.profileLocked,
      pronouns: target.pronouns, interests: target.interests, avatar: target.avatar, admin: isAdmin(target)
    };
  });
  route('DELETE', '/api/admin/users/:id', { auth: 'admin' }, ({ user, params }) => {
    const target = getUser(params.id);
    if (!target) throw new HttpError(404, 'No such user');
    if (target.id === user.id) throw bad('Use the Account page to delete your own account');
    if (isOwner(target) && !isOwner(user)) throw new HttpError(403, 'Only an owner can remove an owner');
    log(`User ${target.id} removed by admin ${user.id}`);
    deleteUser(target.id);
    return { ok: true };
  });
  // The whole links list at once, in the order given.
  route('PUT', '/api/admin/links', { auth: 'admin' }, ({ user, body }) => {
    if (!Array.isArray(body.links) || body.links.length > MAX_LINKS) throw bad(`Send up to ${MAX_LINKS} links`);
    const links = body.links.map(cleanLink);
    const badAt = links.findIndex((l) => !l);
    if (badAt >= 0) throw bad(`Link ${badAt + 1} needs a title and a web address starting with https://`);
    state.links = links;
    log(`Links updated by admin ${user.id} (${links.length})`);
    db.save();
    return state.links;
  });
  route('PUT', '/api/admin/calendar', { auth: 'admin' }, ({ body }) => {
    // a custom schedule that can't be used as typed (periods that overlap, a 13th schedule…) is refused
    // with the reason: cleaning it up silently would save something else than what the admin sees
    const problems = cal.calendarProblems(body);
    if (problems.length) throw bad(problems[0]);
    state.calendar = cal.cleanCalendar(body, today());
    db.save();
    return state.calendar;
  });
  // Backups hold everyone's email and schedule, and a restore replaces everything: owners only
  // (ADMIN_EMAILS), like the audit log. Private calendar links (which work without signing in) are
  // left out unless the owner asks for them (?calendarLinks=1).
  // Test accounts: a few Google accounts from outside ALLOWED_DOMAINS that may sign in anyway (an owner
  // trying the site as a teacher or student with a personal account). Owners only; the email must still
  // be verified by Google. Kept in state.school.testerEmails.
  const MAX_TESTERS = 10;
  const testerEmails = () => (state.school && Array.isArray(state.school.testerEmails) ? state.school.testerEmails : []);
  const isTester = (claims) => typeof claims.email === 'string' && testerEmails().includes(claims.email.toLowerCase());
  route('GET', '/api/admin/testers', { auth: 'admin' }, ({ req, user }) => { ownerOnly(req, user, 'GET /api/admin/testers'); return { emails: testerEmails(), max: MAX_TESTERS, domains: config.allowedDomains }; });
  route('PUT', '/api/admin/testers', { auth: 'admin' }, ({ req, user, body }) => {
    ownerOnly(req, user, 'PUT /api/admin/testers');
    if (!Array.isArray(body.emails) || body.emails.length > MAX_TESTERS) throw bad(`List up to ${MAX_TESTERS} email addresses`);
    const emails = [];
    for (const v of body.emails) {
      const e = typeof v === 'string' ? v.trim().toLowerCase() : '';
      if (e.length > 254 || !/^[^\s@<>"']+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(e)) throw bad(`"${String(v).slice(0, 60)}" is not an email address`);
      if (!emails.includes(e)) emails.push(e);
    }
    state.school = { ...(isPlainObject(state.school) ? state.school : {}), testerEmails: emails };
    db.save();
    return { emails };
  });
  function ownerOnly(req, user, what) {
    if (isOwner(user)) return;
    audit('refused (not an owner)', req, user, { target: what });
    throw new HttpError(403, 'Only the site owners (ADMIN_EMAILS) can do that');
  }
  // The download is always locked with a passphrase the owner types (src/backupcrypt.js), so a copy
  // sitting in a Downloads folder can't be read. It's a POST so the passphrase never goes in an address.
  route('GET', '/api/admin/backup', { auth: 'admin' }, ({ req, user }) => {
    ownerOnly(req, user, 'GET /api/admin/backup');
    throw new HttpError(405, 'Backups are downloaded with a passphrase now: use the Backup tab on the Admin page');
  });
  route('POST', '/api/admin/backup', { auth: 'admin', audit: false }, ({ req, res, user, body }) => {
    ownerOnly(req, user, 'POST /api/admin/backup');
    const withLinks = body.calendarLinks === true;
    const data = exportData();
    if (!withLinks) for (const u of data.users) delete u.calendarToken;
    let locked;
    try { locked = encryptBackup(data, body.passphrase); } catch (e) { if (e instanceof BackupCryptError) throw bad(e.message); throw e; }
    audit('backup downloaded', req, user, { detail: { encrypted: true, ...(withLinks ? { calendarLinks: true } : {}) } });
    const body2 = JSON.stringify(locked);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body2), 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="mhs-today-backup-${new Date().toISOString().slice(0, 10)}.locked.json"`
    });
    res.end(body2);
  });
  // The audit log (owners only): newest first, 100 at a time, with a search and filters (kind of
  // action, who did it, school-day dates); or the whole file.
  const AUDIT_KINDS = {
    signin: (a) => /^sign-in|^POST \/api\/logout/.test(a),
    admin: (a) => /\/api\/admin|^refused|^backup|^audit log|^graduation|^archived/.test(a),
    profile: (a) => /\/api\/(me|classes)\b/.test(a),
    friends: (a) => /\/api\/friends/.test(a),
    events: (a) => /\/api\/(events|study|classwork)/.test(a),
    groups: (a) => /\/api\/groups/.test(a),
    reports: (a) => /\/api\/(reports|feedback)/.test(a)
  };
  const schoolDate = (iso) => cal.schoolNow(config.tz, new Date(iso)).date;
  route('GET', '/api/admin/audit', { auth: 'admin' }, ({ req, user, url }) => {
    if (!isOwner(user)) { audit('refused (not an owner)', req, user, { target: 'GET /api/admin/audit' }); throw new HttpError(403, 'Only owners can see the audit log'); }
    const p = url.searchParams;
    // every look at the log is itself recorded: who, when, and what they searched for or filtered by
    const asked = Object.fromEntries(['q', 'kind', 'who', 'from', 'to', 'before'].filter((k) => p.get(k)).map((k) => [k, String(p.get(k)).slice(0, 100)]));
    const kind = hasOwn(AUDIT_KINDS, p.get('kind')) ? AUDIT_KINDS[p.get('kind')] : null;
    const who = (p.get('who') || '').trim().toLowerCase().slice(0, 100);
    const from = cal.parseDate(p.get('from')) !== null ? p.get('from') : null;
    const to = cal.parseDate(p.get('to')) !== null ? p.get('to') : null;
    const keep = (e) => (!kind || kind(String(e.action))) && (!to || schoolDate(e.at) <= to)
      && (!who || (e.actor && `${e.actor.name} ${e.actor.email}`.toLowerCase().includes(who)));
    const before = url.searchParams.has('before') ? Number(url.searchParams.get('before')) : null;
    const result = auditLog.page({ before, limit: 100, q: (p.get('q') || '').slice(0, 100), keep, done: from ? (e) => schoolDate(e.at) < from : null });
    audit(Object.keys(asked).some((k) => k !== 'before') ? 'audit log searched' : 'audit log viewed', req, user, { detail: Object.keys(asked).length ? asked : null });
    return result;
  });
  // People (not bots) who opened a page, per day: src/visits.js
  route('GET', '/api/admin/visits', { auth: 'admin' }, () => ({ days: visits.recent(30, cal.addDays) }));
  route('GET', '/api/admin/audit/download', { auth: 'admin' }, ({ req, res, user, url }) => {
    if (!isOwner(user)) { audit('refused (not an owner)', req, user, { target: 'GET /api/admin/audit/download' }); throw new HttpError(403, 'Only owners can download the audit log'); }
    audit('audit log downloaded', req, user, { detail: { format: url.searchParams.get('format') === 'csv' ? 'csv' : 'jsonl' } });
    return auditLog.download(res, url.searchParams.get('format') === 'csv' ? 'csv' : 'jsonl');
  });
  // A locked backup comes with its passphrase ({ ...file, passphrase }); plain backups from before
  // still restore as they are.
  route('POST', '/api/admin/restore', { auth: 'admin', maxBody: 17 * MB, auditBody: false }, ({ req, user, body }) => {
    ownerOnly(req, user, 'POST /api/admin/restore');
    let data = body;
    if (isEncryptedBackup(body)) {
      try { data = decryptBackup(body, body.passphrase); } catch (e) { if (e instanceof BackupCryptError) throw bad(e.message); throw e; }
      if (tooDeep(data)) throw bad('That is nested too deeply');
    }
    const result = importData(data);
    log(`Data restored from a backup file by admin ${user.id}: ${result.users} users, ${result.events} events`);
    return result;
  });

  // ---------- request pipeline ----------
  // Nothing the app accepts is nested more than a few levels; a body thousands of levels deep would
  // overflow the stack wherever it is walked later (JSON.stringify for the audit log).
  const MAX_DEPTH = 32;
  function tooDeep(v) {
    let level = [v];
    for (let depth = 0; level.length; depth++) {
      if (depth > MAX_DEPTH) return true;
      const next = [];
      for (const x of level) if (x && typeof x === 'object') for (const y of Array.isArray(x) ? x : Object.values(x)) if (y && typeof y === 'object') next.push(y);
      level = next;
    }
    return false;
  }
  function readJson(req, max) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      let failed = false;
      req.on('data', (c) => {
        if (failed) return;
        size += c.length;
        if (size > max) { failed = true; chunks.length = 0; reject(new HttpError(413, 'That is too large to upload')); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        if (failed) return;
        if (!size) return resolve({});
        if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return reject(new HttpError(415, 'JSON only'));
        let v;
        try { v = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reject(bad('Invalid JSON')); }
        if (!isPlainObject(v)) return reject(bad('Expected a JSON object'));
        if (tooDeep(v)) return reject(bad('That is nested too deeply'));
        resolve(v);
      });
      req.on('error', reject);
    });
  }

  // State-changing requests must come from our own pages: a custom header (which
  // cross-site requests can't add without a CORS preflight we never approve), plus
  // a same-host Origin and a non-cross-site Fetch-Metadata check where browsers send them.
  function csrfCheck(req) {
    if (req.headers['x-requested-with'] !== 'mhs') throw new HttpError(403, 'Request blocked');
    if (req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'Request blocked');
    const origin = req.headers.origin;
    if (origin !== undefined) {
      let host;
      try { host = new URL(origin).host.toLowerCase(); } catch { throw new HttpError(403, 'Request blocked'); }
      const ok = new Set([config.publicHost]);
      if (req.headers.host) ok.add(String(req.headers.host).toLowerCase());
      if (config.trustProxy && req.headers['x-forwarded-host']) ok.add(String(req.headers['x-forwarded-host']).toLowerCase());
      if (!ok.has(host)) throw new HttpError(403, 'Request blocked');
    }
  }

  async function handleApi(req, res, url) {
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    if (method !== 'GET') csrfCheck(req);
    let match = null;
    let pathExists = false;
    for (const r of routes) {
      const m = r.re.exec(url.pathname);
      if (!m) continue;
      pathExists = true;
      if (r.method === method) { match = { r, m }; break; }
    }
    if (!match) throw new HttpError(pathExists ? 405 : 404, pathExists ? 'Method not allowed' : 'Not found');
    const { r, m } = match;
    const user = currentUser(req);
    if (r.auth !== 'none' && !user) throw new HttpError(401, 'Sign in first');
    if (r.auth === 'admin' && !isAdmin(user)) {
      if (method !== 'GET') audit('refused (not an admin)', req, user, { target: `${method} ${url.pathname}` });
      throw new HttpError(403, 'Admins only');
    }
    if (method !== 'GET' && user && !limiter.hit(`write:${user.id}`, 120, 60e3)) throw new HttpError(429, 'Slow down a little');
    if (method !== 'GET' && user && !agreedNow(user) && !['POST /api/me/agree', 'POST /api/logout', 'DELETE /api/me'].includes(`${method} ${r.pattern}`)) {
      throw Object.assign(new HttpError(403, 'Please read and agree to the Privacy & Terms first'), { mustAgree: true });
    }
    if (user && user.role === 'teacher' && STUDENT_ONLY.test(url.pathname)) throw new HttpError(403, 'That part of MHS Today is for students');
    const params = {};
    try { r.names.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]); }); } catch { throw bad('Bad request'); }
    const body = method === 'POST' || method === 'PUT' ? await readJson(req, r.maxBody || 100 * 1024) : {};
    // the upload took a while: the account may have been deleted, archived or lost its admin rights meanwhile
    if (user && (getUser(user.id) !== user || user.archived)) throw new HttpError(401, 'Sign in first');
    if (r.auth === 'admin' && !isAdmin(user)) throw new HttpError(403, 'Admins only');
    const result = await r.handler({ req, res, url, params, user, body });
    if (method !== 'GET' && r.audit) {
      audit(`${method} ${r.pattern}`, req, user, { target: Object.keys(params).length ? params : null, detail: r.auditBody ? auditDetail(body) : null });
    }
    if (!res.writableEnded) sendJson(res, 200, result);
  }

  // ---------- Google sign-in ----------
  function authStart(req, res, url) {
    if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed');
    const google = googleFor(req);
    if (!google) return redirect(res, '/login.html?error=config');
    if (!limiter.hit(`auth:${clientIp(req)}`, 300, 60e3)) return redirect(res, '/login.html?error=busy');
    // ?connect=tasks: a signed-in person allowing access to their Google Tasks (same round trip).
    const forTasks = url.searchParams.get('connect') === 'tasks' && !onAdminHost(req);
    const me = forTasks ? currentUser(req) : null;
    if (forTasks && !tasks.enabled) return redirect(res, '/classwork.html');
    if (forTasks && !me) return redirect(res, '/login.html?next=classwork.html');
    if (forTasks && me.role === 'teacher') return redirect(res, '/classwork.html'); // Assignments is for students
    const pkce = newPkce();
    const pending = {
      s: crypto.randomBytes(16).toString('base64url'), n: crypto.randomBytes(16).toString('base64url'),
      v: pkce.verifier, next: forTasks ? '/classwork.html' : safeNext(url.searchParams.get('next')), exp: Date.now() + 10 * 60e3,
      ...(forTasks ? { purpose: 'tasks', uid: me.id } : {})
    };
    addCookie(res, serializeCookie(PENDING, sign(pending), { maxAge: 600, secure: config.secure }));
    redirect(res, google.authUrl({
      state: pending.s, nonce: pending.n, challenge: pkce.challenge,
      ...(forTasks ? { scope: tasks.REQUEST_SCOPE, offline: true, loginHint: me.email } : {}),
      anyDomain: !forTasks && url.searchParams.get('tester') === '1' && testerEmails().length > 0 // a test account: don't ask Google for the school's accounts only
    }));
  }

  async function authCallback(req, res, url) {
    if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed');
    const google = googleFor(req);
    if (!google) return redirect(res, '/login.html?error=config');
    const pending = unsign(parseCookies(req.headers.cookie)[PENDING]);
    const forTasks = !!pending && pending.purpose === 'tasks' && !onAdminHost(req);
    const fail = (code) => {
      clearCookie(res, PENDING);
      return redirect(res, forTasks ? `/classwork.html?tasks=${code}` : `/login.html?error=${code}`);
    };
    if (!limiter.hit(`auth:${clientIp(req)}`, 300, 60e3)) return fail('busy');

    const q = url.searchParams;
    if (q.get('error')) return fail(q.get('error') === 'access_denied' ? 'denied' : 'failed');
    const code = q.get('code');
    // The cookie ties this callback to the browser that started the sign-in (stops login CSRF).
    if (!pending || !safeEqual(q.get('state') || '', pending.s)) return fail('state');
    if (!code || code.length > 2048) return fail('failed');
    if (forTasks) return connectTasks(req, res, pending, code, fail);
    try {
      const claims = await google.verifyIdToken(await google.exchangeCode(code, pending.v), pending.n);
      if (!google.domainAllowed(claims) && !isTester(claims)) {
        log(`Sign-in blocked: Google Workspace domain "${claims.hd || '(none: personal account)'}" is not in ALLOWED_DOMAINS (${config.allowedDomains.join(', ')})`);
        audit('sign-in refused (domain)', req, null, { detail: { email: claims.email, domain: claims.hd || null } });
        return fail('domain');
      }
      if (onAdminHost(req)) { // the admin panel's address: only existing admins, and no new accounts
        const known = Object.values(state.users).find((u) => u.sub === claims.sub);
        if (!known || known.archived || !isAdmin(known)) {
          audit('admin sign-in refused (not an admin)', req, known || null, { detail: known ? null : { email: claims.email } });
          return fail('notadmin');
        }
      }
      const { user, isNew } = upsertUser(claims);
      createSession(req, res, user);
      clearCookie(res, PENDING);
      log(`Signed in: user ${user.id}${isNew ? ' (new account)' : ''}`);
      audit(isNew ? 'sign-in (new account)' : onAdminHost(req) ? 'sign-in (admin panel)' : 'sign-in', req, user);
      return redirect(res, pending.next);
    } catch (e) {
      if (!(e instanceof AuthError)) log('Sign-in error:', e && e.stack || e);
      else log(`Sign-in failed: ${e.message}`);
      return fail(e instanceof AuthError ? e.code : 'failed');
    }
  }

  // The second half of "connect Google Tasks": only for the person who started it, and only for
  // their own Google account (the one they sign in with).
  async function connectTasks(req, res, pending, code, fail) {
    const user = currentUser(req);
    if (!user || user.id !== pending.uid) return fail('signin');
    let body;
    try {
      body = await google.exchangeTokens(code, pending.v);
      const claims = await google.verifyIdToken(body.id_token, pending.n);
      if (claims.sub !== user.sub) {
        if (body.refresh_token) google.revoke(body.refresh_token);
        return fail('account');
      }
      tasks.connect(user, body);
    } catch (e) {
      if (e instanceof tasks.ConnectError) {
        if (body && body.refresh_token) google.revoke(body.refresh_token);
        return fail(e.code);
      }
      log(`Connecting Google Tasks failed: ${e.message}`);
      return fail('failed');
    }
    clearCookie(res, PENDING);
    return redirect(res, '/classwork.html?tasks=connected');
  }

  // ---------- static files ----------
  // The site's own files, kept in memory (they are small and only change with a new version), each
  // compressed once per encoding instead of on every request.
  const staticCache = new Map(); // file -> { tag, raw, br, gzip }
  async function staticBody(file, tag, enc) {
    let c = staticCache.get(file);
    if (!c || c.tag !== tag) {
      c = { tag, raw: await fs.promises.readFile(file) };
      if (c.raw.length <= 2 * MB) staticCache.set(file, c); // anything bigger is just read each time
    }
    if (!enc) return c.raw;
    if (!c[enc]) {
      c[enc] = enc === 'br'
        ? zlib.brotliCompressSync(c.raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: c.raw.length } })
        : zlib.gzipSync(c.raw, { level: 9 });
    }
    return c[enc];
  }
  async function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      return res.end();
    }
    let rel;
    try { rel = decodeURIComponent(url.pathname); } catch { throw bad('Bad request'); }
    if (rel.includes('\0') || rel.includes('\\')) throw bad('Bad request');
    if (rel.endsWith('/')) rel += 'index.html';
    const candidates = [rel, `${rel}.html`]; // /events works as well as /events.html
    for (const c of candidates) {
      const file = path.join(PUBLIC_DIR, c);
      if (!file.startsWith(PUBLIC_DIR + path.sep) || path.basename(file).startsWith('.')) continue;
      let st;
      try { st = await fs.promises.stat(file); } catch { continue; }
      if (!st.isFile()) continue;
      const base = `${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}`;
      const ext = path.extname(file);
      const enc = COMPRESSIBLE.has(ext) && st.size > 512 ? pickEncoding(req) : null;
      const etag = `"${base}${enc ? `-${enc}` : ''}"`; // each form of the file has its own tag
      const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache', ETag: etag };
      if (COMPRESSIBLE.has(ext)) headers.Vary = 'Accept-Encoding';
      if (enc) headers['Content-Encoding'] = enc;
      if (path.basename(file) === 'simple.html') { // Simple mode can be embedded in other sites (a teacher's page, a hallway screen)
        res.setHeader('Content-Security-Policy', SECURITY_HEADERS['Content-Security-Policy'].replace("frame-ancestors 'none'", 'frame-ancestors *'));
        res.removeHeader('X-Frame-Options');
      }
      if (file.endsWith('.html') && !['404.html', 'offline.html'].includes(path.basename(file))) { // someone opened a page
        const viewer = currentUser(req);
        visits.hit(req, clientIp(req), viewer && viewer.id);
      }
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
      const data = await staticBody(file, base, enc);
      res.writeHead(200, { ...headers, 'Content-Length': data.length });
      return res.end(req.method === 'HEAD' ? undefined : data);
    }
    if (String(req.headers.accept || '').includes('text/html')) {
      try {
        const page = await fs.promises.readFile(path.join(PUBLIC_DIR, '404.html'));
        res.writeHead(404, { 'Content-Type': MIME['.html'], 'Content-Length': page.length, 'Cache-Control': 'no-cache' });
        return res.end(req.method === 'HEAD' ? undefined : page);
      } catch { /* fall through */ }
    }
    throw new HttpError(404, 'Not found');
  }

  // With ADMIN_HOST set, the admin panel lives only there and the admin host serves nothing else: these
  // are the admin page, the pages and scripts it loads, its sign-in, and the API calls it makes.
  const ADMIN_HOST_PATHS = [
    /^\/$/, /^\/(admin|login|terms|404)(\.html)?$/, /^\/css\/[a-z0-9-]+\.css$/, /^\/(app-)?icon-\d+\.png$/, /^\/robots\.txt$/,
    /^\/js\/(app|theme|avatars|bellSchedule|calendar|icimport|scheduleEdit)\.js$/, /^\/js\/pages\/(admin|login|terms)\.js$/,
    /^\/auth\/google(\/callback)?$/, /^\/photos\//,
    /^\/api\/admin\//, /^\/api\/(health|me|me\/agree|logout|calendar|links|tools|groups)$/, /^\/api\/groups\/[^/]+$/
  ];
  // ...and on the main site, nothing of the admin panel: its page, its script and its API answer 404.
  const ADMIN_ONLY_PATHS = [/^\/admin(\.html)?$/, /^\/js\/pages\/admin\.js$/, /^\/api\/admin(\/|$)/];
  function hostAllows(req, pathname) {
    if (!config.adminHost) return true;
    return onAdminHost(req) ? ADMIN_HOST_PATHS.some((re) => re.test(pathname)) : !ADMIN_ONLY_PATHS.some((re) => re.test(pathname));
  }

  async function handle(req, res) {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    res.mhsEncoding = pickEncoding(req);
    res.mhsHead = req.method === 'HEAD';
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { return sendJson(res, 400, { error: 'Bad request' }); }
    try {
      // the admin panel's address: its front page is the admin panel (also after signing in with no page asked for)
      if (onAdminHost(req) && ['/', '/index.html', '/index'].includes(url.pathname)) return redirect(res, '/admin.html');
      if (!hostAllows(req, url.pathname)) {
        if (url.pathname.startsWith('/api/')) throw new HttpError(404, 'Not found');
        return await serveStatic(req, res, new URL('/__nothing_here__', 'http://localhost')); // the 404 page
      }
      if (url.pathname === '/auth/google') return authStart(req, res, url);
      if (url.pathname === '/auth/google/callback') return await authCallback(req, res, url);
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      if (url.pathname.startsWith('/cal/')) return calendarFeed.feed(req, res, url);
      if (url.pathname.startsWith('/photos/')) return photosFeature.serve(req, res, url, currentUser(req));
      if (url.pathname === '/tools' || url.pathname === '/tools.html') return redirect(res, '/links.html#tools'); // tools are a section of Links
      return await serveStatic(req, res, url);
    } catch (e) {
      if (e instanceof HttpError) {
        if (e.status === 413) res.setHeader('Connection', 'close'); // don't wait for the rest of the upload
        return sendJson(res, e.status, { error: e.message, ...(e.mustAgree ? { mustAgree: true } : {}) });
      }
      log('Unhandled error:', (e && e.stack) || e);
      if (!res.headersSent) return sendJson(res, 500, { error: 'Something went wrong on the server' });
      res.end();
    }
  }

  // ---------- lifecycle ----------
  // Graduation: on the day an admin set, seniors' accounts (grade 12, not admins) are archived (they
  // can't sign in and disappear from search and friends lists) and everyone else moves up a grade.
  // The same happens to an account nobody has signed in to or used for INACTIVE_DAYS, and to someone
  // an owner marks as having left the school. Admins and owners are never archived this way.
  // Archived accounts are deleted ARCHIVE_DAYS later, unless an admin restores one.
  const ARCHIVE_DAYS = 90;
  const INACTIVE_DAYS = 365;
  function archive(u, now, reason) {
    u.archived = { at: now, deleteAfter: now + ARCHIVE_DAYS * 86400e3, reason };
    for (const [h, s] of Object.entries(state.sessions)) if (s.userId === u.id) delete state.sessions[h];
    auditLog.record(`archived (${reason === 'left' ? 'left the school' : reason})`, { target: { id: u.id, name: u.name } });
  }
  function graduate(now) {
    if (!isPlainObject(state.school)) state.school = { graduation: null, graduated: null };
    const day = state.school.graduation;
    // once a school year: a date corrected after graduation ran (June 5 -> June 6) must not run it again
    const ran = state.school.graduated;
    const sameYear = ran && cal.parseDate(ran) !== null && Math.abs(cal.parseDate(day || ran) - cal.parseDate(ran)) < 200 * 86400e3;
    if (day && today() >= day && ran !== day && sameYear) { state.school.graduated = day; db.save(); }
    else if (day && today() >= day && ran !== day) {
      let archived = 0, movedUp = 0;
      for (const u of Object.values(state.users)) {
        if (u.archived) continue;
        if (u.grade === 12 && !isAdmin(u)) {
          archive(u, now, 'graduated');
          archived++;
        } else if (GRADES.includes(u.grade) && u.grade < 12) { u.grade += 1; movedUp++; }
      }
      state.school.graduated = day;
      log(`Graduation (${day}): ${archived} senior accounts archived, ${movedUp} students moved up a grade`);
      auditLog.record('graduation', { detail: { date: day, archived, movedUp } });
    }
    // no sign-in for a year (an account with no dates at all, from an old backup, isn't guessed at)
    let inactive = 0;
    for (const u of Object.values(state.users)) {
      const last = Math.max(num(u.lastLogin), num(u.lastSeen), num(u.created));
      if (u.archived || isAdmin(u) || !last || now - last < INACTIVE_DAYS * 86400e3) continue;
      archive(u, now, 'inactive');
      inactive++;
    }
    if (inactive) log(`${inactive} accounts archived after a year without signing in`);
    for (const u of Object.values(state.users)) {
      if (u.archived && u.archived.deleteAfter < now) {
        auditLog.record('archived account deleted', { target: { id: u.id, name: u.name, email: u.email }, detail: { reason: u.archived.reason || 'graduated' } });
        deleteUser(u.id);
      }
    }
  }
  route('PUT', '/api/admin/school', { auth: 'admin' }, ({ body }) => {
    const next = { ...(isPlainObject(state.school) ? state.school : {}) };
    // how far back each date may be (a year's dates are still editable near its end)
    const BACK = { graduation: 7, semester2: 200, semester1End: 370, semester2End: 30 };
    for (const key of Object.keys(BACK)) { // (each only when sent)
      if (body[key] === undefined) continue;
      const day = body[key];
      if (day !== null && (typeof day !== 'string' || cal.parseDate(day) === null)) throw bad('Pick a valid date');
      if (day && (day < cal.addDays(today(), -BACK[key]) || day > cal.addDays(today(), 400))) throw bad('Pick a date in the next year');
      next[key] = day;
    }
    // the semester dates have to be in order
    const inOrder = (a, b, msg) => { if (next[a] && next[b] && next[a] >= next[b]) throw bad(msg); };
    inOrder('semester1End', 'semester2', 'Semester 2 has to start after the last day of semester 1');
    inOrder('semester2', 'semester2End', 'The last day of semester 2 has to be after its first day');
    inOrder('semester1End', 'semester2End', 'The last day of semester 2 has to be after the last day of semester 1');
    state.school = next;
    db.save();
    return state.school;
  });

  // Audit entries about deleted accounts go once they're older than AUDIT_KEEP_DELETED_DAYS (once a day).
  // "About" an account: something it did, or an admin's action on that person.
  const USER_TARGETED = /^(PUT|DELETE) \/api\/admin\/users\/:id(\/photo)?$|^archived account deleted$|^archived \(/;
  let auditPrunedOn = null;
  let auditPruning = null; // the tidy-up in progress, so close() can wait for it
  function pruneAudit() {
    if (!config.auditKeepDeletedDays) return Promise.resolve(0);
    auditPrunedOn = today();
    const run = auditLog.prune({
      before: Date.now() - config.auditKeepDeletedDays * 86400e3,
      gone: (id) => !hasOwn(state.users, id),
      about: (e) => (USER_TARGETED.test(e.action) && e.target && typeof e.target.id === 'string' ? e.target.id : null)
    }).then((n) => { if (n) log(`Audit log: removed ${n} entries about deleted accounts older than ${config.auditKeepDeletedDays} days`); return n; });
    const tracked = run.catch(() => {}).finally(() => { if (auditPruning === tracked) auditPruning = null; });
    auditPruning = tracked;
    return run;
  }
  function maintain() {
    const now = Date.now();
    if (auditPrunedOn !== today()) pruneAudit().catch((e) => log(`Audit log tidy-up failed: ${e.message}`));
    for (const [h, s] of Object.entries(state.sessions)) if (s.expires < now) delete state.sessions[h];
    graduate(now);
    for (const f of features) f.maintain();
    db.save();
    try { db.dailySnapshot(); } catch (e) { log(`Could not write the daily snapshot: ${e.message}`); }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => { log('Fatal request error:', e); try { res.destroy(); } catch { /* already gone */ } });
  });
  // Longer than a proxy's idle timeout, so the proxy never reuses a connection we already closed.
  server.keepAliveTimeout = 65e3;
  server.headersTimeout = 70e3;
  server.requestTimeout = 120e3;
  let timer = null;
  let reminderTimer = null;
  const runReminders = () => push.runReminders().catch((e) => log(`Reminders failed: ${e.message}`));
  const saveSeen = () => { if (seenDirty) { seenDirty = false; db.save(); } };

  function listen() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.port, config.host, () => {
        server.off('error', reject);
        maintain();
        timer = setInterval(maintain, 6 * 3600e3);
        timer.unref();
        reminderTimer = setInterval(() => { runReminders(); saveSeen(); }, 5 * 60e3);
        reminderTimer.unref();
        schoolCals.start();
        integrations.start();
        resolve(server.address().port);
      });
    });
  }
  function close() {
    return new Promise((resolve) => {
      if (timer) clearInterval(timer);
      if (reminderTimer) clearInterval(reminderTimer);
      schoolCals.stop();
      integrations.stop();
      const force = setTimeout(() => server.closeAllConnections(), 3000);
      force.unref();
      server.close(() => { // also fires if it was never listening
        clearTimeout(force);
        // Let a running audit tidy-up finish (at most 5 s) before its files are closed.
        const wait = new Promise((ok) => { const t = setTimeout(ok, 5000); t.unref(); (auditPruning || Promise.resolve()).then(ok); });
        wait.then(() => { saveSeen(); db.close(); auditLog.close(); visits.close(); resolve(); });
      });
      server.closeIdleConnections();
    });
  }

  return { server, listen, close, config, state, db, google: !!google, runReminders: () => push.runReminders(), runMaintenance: maintain, syncCalendars: () => integrations.syncAll(), pruneAudit, flush: () => db.flush() };
}

module.exports = { createApp, readVersion };
