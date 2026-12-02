'use strict';
// Main-goal walkthrough on the demo school (test/seed.js): students and teachers subscribe to every
// calendar link; each .ics must pass a strict RFC 5545 reader (test/ics.js) and hold exactly what that
// person may see, at the right school-time (America/Chicago) times, with no duplicates; changes at the
// source (a plan edited or cleared, a sign-up, a new or turned-off link) show up on the next fetch.
const test = require('node:test');
const assert = require('node:assert/strict');
const cal = require('../public/js/calendar.js');
const { startApp, closeAll, Client } = require('./helpers');
const { startMockGoogle } = require('./mock-google');
const { seed, DOMAIN } = require('./seed');
const { parseIcs } = require('./ics');

let mock;
test.before(async () => { mock = await startMockGoogle(); });
test.after(async () => { await mock.close(); });
test.afterEach(closeAll);

const PARTS = ['school', 'classes', 'events'];
const NAMES = { school: 'MHS Today · School days', classes: 'MHS Today · Classes & assignments', events: 'MHS Today · Events & clubs' };

async function school() {
  const ctx = await startApp({ mock, env: { ADMIN_EMAILS: `owner@${DOMAIN}`, ALLOWED_DOMAINS: DOMAIN, EVENT_POSTING: 'verified' } });
  const today = cal.schoolNow(ctx.config.tz).date;
  const s = await seed({ app: ctx.app, mock, base: ctx.local, today });
  // a calendar app: no cookies, no custom headers, just the link
  const fetchFeed = async (url) => {
    const res = await new Client(ctx.local).raw('GET', new URL(url).pathname, { xhr: false });
    return { status: res.status, type: res.headers.get('content-type'), text: await res.text() };
  };
  // every link for one person, parsed: { all, school, classes, events, links }
  const feeds = async (key) => {
    const c = s.clients[key];
    let links = (await c.get('/api/me/calendar')).data;
    if (!links.url) links = (await c.post('/api/me/calendar')).data;
    const out = { links };
    for (const [k, url] of [['all', links.url], ...PARTS.map((p) => [p, links.parts[p].url])]) {
      const r = await fetchFeed(url);
      assert.equal(r.status, 200, `${key} ${k}`);
      assert.match(r.type, /^text\/calendar; charset=utf-8/);
      out[k] = parseIcs(r.text, ctx.config.tz);
    }
    return out;
  };
  return { ctx, ...s, today, fetchFeed, feeds };
}

const titles = (f) => f.events.map((e) => e.SUMMARY);
const has = (f, re) => f.events.some((e) => re.test(e.SUMMARY));
const find = (f, re) => f.events.find((e) => re.test(e.SUMMARY));
const at = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

// what any subscriber's links must satisfy, whoever they are
function checkLinks(who, f) {
  assert.equal(f.all.props['X-WR-CALNAME'], 'MHS Today', who);
  // (a teacher's classes calendar may be named for what it holds: "MHS Today · Lesson plans")
  for (const p of PARTS) assert.ok([NAMES[p], ...(p === 'classes' ? ['MHS Today · Lesson plans'] : [])].includes(f[p].props['X-WR-CALNAME']), `${who} ${p}`);
  for (const k of ['all', ...PARTS]) assert.equal(f[k].props['X-WR-TIMEZONE'], 'America/Chicago');
  // the parts split the all-in-one feed exactly: nothing lost, nothing in two parts, same UIDs
  const uids = (k) => f[k].events.map((e) => e.UID);
  const split = PARTS.flatMap(uids);
  assert.equal(new Set(split).size, split.length, `${who}: an item in two parts`);
  assert.deepEqual([...split].sort(), uids('all').sort(), `${who}: the parts add up to the all-in-one link`);
  // nothing listed twice under another UID either (same title, same start)
  const seen = new Set();
  for (const e of f.all.events) {
    const k = `${e.SUMMARY}|${e.start.date}|${e.start.minutes}`;
    assert.ok(!seen.has(k), `${who}: "${e.SUMMARY}" on ${e.start.date} twice`);
    seen.add(k);
  }
  // school days: 7:00 to the last bell in school time, titled with the day letter; days off all day
  for (const e of f.school.events) {
    if (e.allDay) { assert.match(e.SUMMARY, /^No school/, `${who}: all-day school item`); continue; }
    assert.match(e.SUMMARY, /^Day [A-D]\b/);
    assert.equal(at(e.start.minutes), '07:00', `${e.SUMMARY} on ${e.start.date} starts 7:00 school time`);
    assert.equal(e.end.date, e.start.date);
    assert.ok(e.end.minutes >= 12 * 60 && e.end.minutes <= 15 * 60 + 30, `${e.SUMMARY} on ${e.start.date} ends at the last bell, not ${at(e.end.minutes)}`);
    if (/Early release/.test(e.SUMMARY)) assert.equal(at(e.end.minutes), '12:45');
  }
  // classes and lesson plans happen during the school day when they have a time
  for (const e of f.classes.events) if (!e.allDay) assert.ok(e.start.minutes >= 7 * 60 && e.end.minutes <= 18 * 60, `${who}: ${e.SUMMARY} at ${at(e.start.minutes)}`);
}

test('walkthrough: students and teachers subscribe to every calendar link; each holds just what they may see', { timeout: 60000 }, async () => {
  const { today, feeds } = await school();

  // Student One: English 10 with Mx. One (Teacher One's Yellow class), Chess Club member, a to-do, a private event
  const one = await feeds('student');
  checkLinks('student', one);
  assert.ok(one.school.events.length > 50, 'months of school days');
  assert.ok(has(one.school, /^No school: Fall break$/));
  assert.ok(has(one.school, /^Day [A-D] · Early release$/));
  assert.ok(has(one.classes, /Poetry unit/), "the teacher's lesson plan");
  assert.ok(has(one.classes, /Figurative language quiz/), 'a quiz for my class');
  assert.ok(has(one.classes, /Unit 3 test/), 'a classmate\'s test for Algebra II with Mr. Two');
  assert.ok(has(one.classes, /Permission slip/), 'my own to-do');
  assert.ok(!has(one.classes, /Essay outline/), 'not the plan for a class I am not in');
  assert.ok(has(one.events, /Chess Club meeting/), "my group's event");
  assert.ok(has(one.events, /Study at the library/), 'my own private event');
  assert.ok(!has(one.events, /Fall pep rally/), 'a public event I have not signed up for stays on the Calendar page');
  const meeting = find(one.events, /Chess Club meeting/);
  assert.equal(meeting.start.date, cal.addDays(today, 1));
  assert.equal(at(meeting.start.minutes), '15:00', 'times are school time (America/Chicago)');
  assert.equal(meeting.LOCATION, 'Room 112');

  // Student Two: a friend of Student One, not invited to the private event, not in Chess Club
  const two = await feeds('verified');
  checkLinks('verified', two);
  assert.ok(!has(two.all, /Permission slip/), "someone else's to-do never shows");
  assert.ok(!has(two.all, /Study at the library/), "a private event I wasn't invited to");
  assert.ok(!has(two.all, /Chess Club meeting/), "another group's event");
  assert.ok(has(two.classes, /Study: Unit 3 review/), 'the study session I started');
  assert.ok(!has(one.classes, /Study: Unit 3 review/), "a study session I'm not going to");

  // Teacher One: school days, their own plans (both classes), the club they advise; nothing of the students'
  const teacher = await feeds('teacher');
  checkLinks('teacher', teacher);
  assert.ok(has(teacher.classes, /Poetry unit/) && has(teacher.classes, /Essay outline/), 'my plans for both classes');
  assert.ok(has(teacher.events, /Chess Club meeting/), 'the group I advise');
  for (const re of [/Permission slip/, /Figurative language quiz/, /Unit 3 test/, /Study/, /Fall pep rally/]) assert.ok(!has(teacher.all, re), `teacher feed has no ${re}`);
  // Teacher Two (no classes yet) and a teacher waiting for approval: just the school days
  for (const key of ['teacher2', 'pending']) {
    const f = await feeds(key);
    checkLinks(key, f);
    assert.deepEqual([f.classes.events.length, f.events.events.length], [0, 0], `${key}: only school days`);
    assert.ok(f.school.events.length > 50);
  }
  // nobody else has the English 11 plan: no student has Teacher One for Red
  for (const f of [one, two]) assert.ok(!titles(f.all).some((t) => /Essay outline/.test(t)));
});

test('walkthrough: calendar links follow changes at the source, and replaced or turned-off links stop', { timeout: 60000 }, async () => {
  const { clients, byKey, feeds, fetchFeed, ctx, today } = await school();
  const before = await feeds('student');
  const plan = find(before.classes, /Quiz on figurative language/);
  assert.ok(plan, 'the Tuesday plan');

  // the teacher edits that plan: same entry (same UID), new text; then clears it: gone
  const p = ctx.app.state.plans.find((x) => /Quiz on figurative language/.test(x.text));
  assert.equal((await clients.teacher.put('/api/plans', { block: p.block, date: p.date, text: 'Quiz moved to Thursday. Group work today.' })).status, 200);
  let now = await feeds('student');
  const edited = find(now.classes, /Quiz moved to Thursday/);
  assert.ok(edited, 'the edit shows up');
  assert.equal(edited.UID, plan.UID, 'same calendar entry, so the calendar app updates it instead of adding one');
  assert.ok(!has(now.classes, /Quiz on figurative language/));
  assert.equal((await clients.teacher.put('/api/plans', { block: p.block, date: p.date, text: '' })).status, 200);
  now = await feeds('student');
  assert.ok(!now.all.events.some((e) => e.UID === plan.UID), 'a cleared plan leaves the calendar');

  // signing up for a public event puts it in Events & clubs; taking your name off takes it out
  const wash = (await clients.verified.post('/api/events', { title: 'Car wash fundraiser', date: cal.addDays(today, 5), time: '09:30', visibility: 'public', signup: true })).data;
  assert.ok(wash.id, 'event posted');
  assert.ok(!has((await feeds('student')).events, /Car wash/));
  assert.equal((await clients.student.post(`/api/events/${wash.id}/signup`, { on: true })).status, 200);
  now = await feeds('student');
  assert.equal(at(find(now.events, /Car wash/).start.minutes), '09:30');
  assert.equal((await clients.student.post(`/api/events/${wash.id}/signup`, { on: false })).status, 200);
  assert.ok(!has((await feeds('student')).events, /Car wash/));

  // Student One leaves Chess Club: its meetings leave their calendar
  const chess = ctx.app.state.groups.find((g) => g.name === 'Chess Club');
  assert.equal((await clients.student.post(`/api/groups/${chess.id}/leave`)).status, 200);
  now = await feeds('student');
  assert.ok(!has(now.events, /Chess Club meeting/), "a group I left");

  // Make new links: every old one (all four) stops; Turn off: the new ones stop too
  const old = before.links;
  const fresh = (await clients.student.post('/api/me/calendar')).data;
  for (const url of [old.url, ...PARTS.map((k) => old.parts[k].url)]) assert.equal((await fetchFeed(url)).status, 404, 'old link stops');
  for (const url of [fresh.url, ...PARTS.map((k) => fresh.parts[k].url)]) assert.equal((await fetchFeed(url)).status, 200, 'new link works');
  assert.deepEqual((await clients.student.del('/api/me/calendar')).data, { url: null, parts: null });
  for (const url of [fresh.url, ...PARTS.map((k) => fresh.parts[k].url)]) assert.equal((await fetchFeed(url)).status, 404, 'turned off');
  // an archived (graduated) account's links stop until it's restored
  const two = await feeds('verified');
  ctx.app.state.users[byKey.verified.id].archived = { at: Date.now(), deleteAfter: Date.now() + 86400e3 };
  assert.equal((await fetchFeed(two.links.url)).status, 404);
  delete ctx.app.state.users[byKey.verified.id].archived;
  assert.equal((await fetchFeed(two.links.url)).status, 200);
});

test('the .ics reader used above is strict: it rejects what calendar apps may choke on', () => {
  const ok = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//x//y//EN', 'BEGIN:VEVENT', 'UID:a@x', 'DTSTAMP:20261001T000000Z',
    'DTSTART:20261001T150000Z', 'DTEND:20261001T160000Z', 'SUMMARY:Quiz\\, ch. 1', 'END:VEVENT', 'END:VCALENDAR'];
  const ics = (lines) => lines.join('\r\n') + '\r\n';
  const e = parseIcs(ics(ok)).events[0];
  assert.deepEqual([e.SUMMARY, e.start.date, at(e.start.minutes)], ['Quiz, ch. 1', '2026-10-01', '10:00']);
  const bad = {
    'bare LF': ok.join('\n') + '\n',
    'long line': ics(ok.map((l) => (l.startsWith('SUMMARY') ? `SUMMARY:${'x'.repeat(80)}` : l))),
    'unescaped comma': ics(ok.map((l) => (l.startsWith('SUMMARY') ? 'SUMMARY:a, b' : l))),
    'no UID': ics(ok.filter((l) => !l.startsWith('UID'))),
    'ends before it starts': ics(ok.map((l) => (l.startsWith('DTEND') ? 'DTEND:20261001T140000Z' : l))),
    'floating time': ics(ok.map((l) => (l.startsWith('DTSTART') ? 'DTSTART:20261001T150000' : l))),
    'date and time mixed': ics(ok.map((l) => (l.startsWith('DTEND') ? 'DTEND;VALUE=DATE:20261002' : l))),
    'same UID twice': ics([...ok.slice(0, 10), ...ok.slice(3, 10), 'END:VCALENDAR']),
    'unclosed event': ics(ok.filter((l) => l !== 'END:VEVENT'))
  };
  for (const [what, text] of Object.entries(bad)) assert.throws(() => parseIcs(text), /^Error: ics:/, what);
});
