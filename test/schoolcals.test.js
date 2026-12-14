'use strict';
// The built-in school calendars: reading iCal files, and the fetch, settings and per-person switches.
const test = require('node:test');
const assert = require('node:assert/strict');
const cal = require('../public/js/calendar.js');
const { readEvents } = require('../src/icsread');
const { startApp, closeAll, user } = require('./helpers');
const { startMockGoogle } = require('./mock-google');
const { checkIcs, events: icsEvents } = require('./icscheck');

let mock;
test.before(async () => { mock = await startMockGoogle(); });
test.after(async () => { await mock.close(); });
test.afterEach(closeAll);

const ics = (...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-TIMEZONE:America/Chicago', ...events.flatMap((e) => ['BEGIN:VEVENT', ...e, 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n');
const TZ = 'America/Chicago';
const read = (text, from = '2026-08-01', to = '2027-07-31') => readEvents(text, { tz: TZ, from, to });

test('icsread: all-day, timed (UTC and local), several days, folded and escaped text, HTML dropped', () => {
  const got = read(ics(
    ['UID:a', 'DTSTART;VALUE=DATE:20261119', 'DTEND;VALUE=DATE:20261123', 'SUMMARY:MHS Musical: The Drowsy\\, Chaperone'],
    ['UID:b', 'DTSTART:20261207T010000Z', 'DTEND:20261207T030000Z', 'SUMMARY:MHS Band', '  Concert', 'LOCATION:PAC\; main stage', 'DESCRIPTION:<p>Free <b>tickets</b></p><script>alert(1)</script>\\nDoors at 6:30 &amp; snacks'],
    ['UID:c', 'DTSTART;TZID=America/New_York:20270115T090000', 'DURATION:PT90M', 'SUMMARY:College visit'],
    ['UID:d', 'DTSTART;VALUE=DATE:20270301', 'SUMMARY:One day'],
    ['UID:e', 'DTSTART:20270310T150000', 'SUMMARY:Floating time'],
    ['UID:x', 'DTSTART;VALUE=DATE:20270302', 'STATUS:CANCELLED', 'SUMMARY:Cancelled'],
    ['UID:y', 'DTSTART;VALUE=DATE:20250302', 'SUMMARY:Long ago'],
    ['UID:z', 'DTSTART;VALUE=DATE:20279902', 'SUMMARY:Not a date'],
    ['UID:n', 'DTSTART;VALUE=DATE:20270303'] // no title
  ));
  assert.deepEqual(got.map((e) => [e.title, e.date, e.time, e.endDate, e.endTime]), [
    ['MHS Musical: The Drowsy, Chaperone', '2026-11-19', null, '2026-11-22', null],
    ['MHS Band Concert', '2026-12-06', '19:00', null, '21:00'], // 1 AM UTC is the evening before in Chicago
    ['College visit', '2027-01-15', '08:00', null, '09:30'], // 9 AM Eastern
    ['One day', '2027-03-01', null, null, null],
    ['Floating time', '2027-03-10', '15:00', null, '16:00']
  ]);
  assert.equal(got[1].location, 'PAC; main stage');
  assert.equal(got[1].description, 'Free tickets\nalert(1)\nDoors at 6:30 & snacks');
});

test('icsread: repeats with INTERVAL, COUNT, UNTIL, BYDAY, EXDATE and a changed date', () => {
  const titles = (list, t) => list.filter((e) => e.title === t).map((e) => `${e.date} ${e.time || ''}`.trim());
  const got = read(ics(
    // every other Monday and Wednesday, 4 times
    ['UID:w', 'DTSTART;TZID=America/Chicago:20260907T180000', 'DTEND;TZID=America/Chicago:20260907T190000', 'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=4', 'SUMMARY:Club'],
    // the third Monday of the month until January, but not in November; December's moved to a Tuesday
    ['UID:m', 'DTSTART;TZID=America/Chicago:20260921T180000', 'DTEND;TZID=America/Chicago:20260921T200000', 'RRULE:FREQ=MONTHLY;BYDAY=3MO;UNTIL=20270119T055959Z', 'EXDATE;TZID=America/Chicago:20261116T180000', 'SUMMARY:School Board Meeting'],
    ['UID:m', 'RECURRENCE-ID;TZID=America/Chicago:20261221T180000', 'DTSTART;TZID=America/Chicago:20261222T173000', 'DTEND;TZID=America/Chicago:20261222T193000', 'SUMMARY:School Board Meeting (moved)'],
    // daily across the change to standard time: still 7:30 by the clock
    ['UID:d', 'DTSTART;TZID=America/Chicago:20261030T073000', 'DURATION:PT30M', 'RRULE:FREQ=DAILY;COUNT=4', 'SUMMARY:Morning'],
    // yearly, all day; the last weekday of the month
    ['UID:y', 'DTSTART;VALUE=DATE:20200214', 'RRULE:FREQ=YEARLY', 'SUMMARY:Valentine'],
    ['UID:l', 'DTSTART;VALUE=DATE:20260930', 'RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=3', 'SUMMARY:Last weekday'],
    // a rule that never ends stops at the window
    ['UID:f', 'DTSTART;VALUE=DATE:20100101', 'RRULE:FREQ=DAILY', 'SUMMARY:Forever']
  ), '2026-09-01', '2027-06-30');
  assert.deepEqual(titles(got, 'Club'), ['2026-09-07 18:00', '2026-09-09 18:00', '2026-09-21 18:00', '2026-09-23 18:00']);
  assert.deepEqual(titles(got, 'School Board Meeting'), ['2026-09-21 18:00', '2026-10-19 18:00', '2027-01-18 18:00']);
  assert.deepEqual(titles(got, 'School Board Meeting (moved)'), ['2026-12-22 17:30']);
  assert.deepEqual(titles(got, 'Morning'), ['2026-10-30 07:30', '2026-10-31 07:30', '2026-11-01 07:30', '2026-11-02 07:30']);
  assert.deepEqual(titles(got, 'Valentine'), ['2027-02-14']);
  assert.deepEqual(titles(got, 'Last weekday'), ['2026-09-30', '2026-10-30', '2026-11-30']);
  const forever = titles(got, 'Forever');
  assert.ok(forever.length > 250 && forever.length <= 800 && forever[0] >= '2026-09-01', 'bounded by the window and a limit');
});

test('icsread: junk in, nothing out, quickly', () => {
  assert.deepEqual(read(''), []);
  assert.deepEqual(read('<html>Sign in</html>'), []);
  assert.deepEqual(read('BEGIN:VEVENT\r\nDTSTART:garbage\r\nSUMMARY:x\r\nEND:VEVENT'), []);
  const t = Date.now();
  read(ics(...Array.from({ length: 3000 }, (_, i) => [`UID:${i}`, 'DTSTART;VALUE=DATE:20000101', 'RRULE:FREQ=DAILY;INTERVAL=1', `SUMMARY:E${i}`])));
  assert.ok(Date.now() - t < 5000, 'thousands of endless rules stay fast');
});

// the app with school calendars on, and Google's calendar files faked
async function withCalendars(files) {
  const asked = [];
  const fetchFn = (url, opts) => {
    const u = String(url);
    if (!u.startsWith('https://calendar.google.com/')) return fetch(url, opts); // (sign-in goes to the mock Google)
    asked.push({ url: u, redirect: opts && opts.redirect });
    const id = decodeURIComponent(/\/ical\/([^/]+)\/public\/basic\.ics$/.exec(u)[1]);
    const f = files[id];
    if (f === undefined) return Promise.resolve(new Response('Not Found', { status: 404 }));
    if (f instanceof Response) return Promise.resolve(f);
    return Promise.resolve(new Response(f, { status: 200, headers: { 'content-type': 'text/calendar; charset=UTF-8' } }));
  };
  const ctx = await startApp({ mock, fetchFn, env: { SCHOOL_CALENDARS: 'on' } });
  const boss = ctx.client(); await boss.signIn(mock, user(99, { email: 'admin@school.test' }));
  const kim = ctx.client(); await kim.signIn(mock, user(1));
  return { ctx, boss, kim, asked };
}
const MHS = 'c_2silba3akipm7khie3d0neh9ec@group.calendar.google.com', PAC = 'masd.k12.wi.us_os0gg6a3q7r3av2umbd8uick48@group.calendar.google.com', DISTRICT = 'mukwonagoareaschools@masd.k12.wi.us';
const ymd = (d) => d.replace(/-/g, '');

test('school calendars: fetched from Google\'s public iCal address only, labelled, de-duplicated, per person', async () => {
  const now = cal.schoolNow(TZ).date;
  let mon = cal.addDays(now, 7); while (new Date(cal.parseDate(mon)).getUTCDay() !== 1) mon = cal.addDays(mon, 1);
  const off = cal.addDays(mon, 1), early = cal.addDays(mon, 2);
  const { ctx, boss, kim, asked } = await withCalendars({
    [MHS]: ics(['UID:1', `DTSTART;VALUE=DATE:${ymd(mon)}`, 'SUMMARY:Picture retakes'], ['UID:2', `DTSTART;VALUE=DATE:${ymd(off)}`, 'SUMMARY:No School'], ['UID:3', `DTSTART;VALUE=DATE:${ymd(early)}`, 'SUMMARY:Early Release']),
    [PAC]: ics(['UID:1', `DTSTART;TZID=America/Chicago:${ymd(mon)}T190000`, `DTEND;TZID=America/Chicago:${ymd(mon)}T210000`, 'SUMMARY:MHS Band Concert', 'LOCATION:PAC']),
    [DISTRICT]: ics(['UID:9', `DTSTART;VALUE=DATE:${ymd(mon)}`, 'SUMMARY:Picture Retakes'], ['UID:8', `DTSTART;VALUE=DATE:${ymd(off)}`, 'SUMMARY:Board meeting'])
    // (guidance: not there, like a calendar that isn't public)
  });
  await boss.put('/api/admin/calendar', { anchorDate: mon, anchorLetter: 'A', noSchool: { [off]: 'Teacher work day' }, types: { [early]: 'early_release' } });
  const st = await boss.post('/api/admin/school-calendars/refresh', {});
  assert.equal(st.status, 200);
  assert.deepEqual(st.data.calendars.map((c) => [c.label, c.ok, c.events]), [['MHS', true, 3], ['Guidance', false, 0], ['PAC', true, 1], ['District', true, 2]]);
  assert.match(st.data.calendars[1].error, /not public/);
  assert.ok(asked.length === 4 && asked.every((a) => /^https:\/\/calendar\.google\.com\/calendar\/ical\/[^/]+\/public\/basic\.ics$/.test(a.url) && a.redirect === 'manual'), 'only Google\'s public iCal address, no redirects followed');
  assert.ok(asked[0].url.includes(encodeURIComponent(MHS)));
  // the Calendar page's items: labelled; the day off and early release the admin calendar already has are left out; the district's copy too
  const items = (await kim.get('/api/me/calendar/items')).data.items.filter((i) => i.kind === 'cal');
  assert.deepEqual(items.map((i) => [i.calendar, i.title, i.date, i.time]), [['MHS', 'Picture retakes', mon, null], ['PAC', 'MHS Band Concert', mon, '19:00'], ['District', 'Board meeting', off, null]]);
  // Today's endpoint, one day
  assert.deepEqual((await kim.get(`/api/school-calendars/day?date=${mon}`)).data.events.map((e) => e.title), ['Picture retakes', 'MHS Band Concert']);
  // the personal calendar feed: in the events calendar, titled with the calendar's label
  const links = (await kim.post('/api/me/calendar', {})).data;
  const feed = await (await fetch(links.parts.events.url)).text();
  checkIcs(feed);
  assert.ok(icsEvents(feed).some((e) => e.summary === 'PAC: MHS Band Concert' && e.location === 'PAC'));
  assert.ok(!/Band Concert/.test(await (await fetch(links.parts.school.url)).text()));
  // each person turns each calendar on or off
  const mine = await kim.get('/api/me/school-calendars');
  assert.deepEqual(mine.data.calendars.map((c) => [c.id, c.on]), [['mhs', true], ['guidance', true], ['pac', true], ['district', true]]);
  assert.equal((await kim.put('/api/me/school-calendars', { off: ['pac', 'nope', 'mhs'] })).status, 200);
  assert.deepEqual((await kim.get('/api/me/calendar/items')).data.items.filter((i) => i.kind === 'cal').map((i) => [i.calendar, i.title]), [['District', 'Picture Retakes'], ['District', 'Board meeting']], 'with MHS off, the district\'s own copy shows');
  assert.ok(!/Band Concert/.test(await (await fetch(links.parts.events.url)).text()));
  assert.deepEqual((await boss.get('/api/me/calendar/items')).data.items.filter((i) => i.kind === 'cal').length, 3, 'someone else is not changed');
  assert.equal((await kim.put('/api/me/school-calendars', { off: 'pac' })).status, 400);
  assert.equal((await kim.put('/api/me/school-calendars', { off: [] })).status, 200);
  assert.equal(ctx.app.state.users[(await kim.me()).id].schoolCalsOff, undefined);
});

test('school calendars: an admin swaps them by calendar ID; never another address; a bad answer keeps the last good copy', async () => {
  const day = cal.addDays(cal.schoolNow(TZ).date, 3);
  const files = { [MHS]: ics(['UID:1', `DTSTART;VALUE=DATE:${ymd(day)}`, 'SUMMARY:First']), 'band@group.calendar.google.com': ics(['UID:1', `DTSTART;VALUE=DATE:${ymd(day)}`, 'SUMMARY:Band trip']) };
  const { ctx, boss, kim, asked } = await withCalendars(files);
  await boss.post('/api/admin/school-calendars/refresh', {});
  assert.equal((await kim.get('/api/admin/school-calendars')).status, 403);
  assert.equal((await kim.put('/api/admin/school-calendars', { reset: true })).status, 403);
  const list = (await boss.get('/api/admin/school-calendars')).data;
  assert.equal(list.defaults, true);
  // only something shaped like a calendar ID is accepted: no addresses, hosts or paths
  for (const calendarId of ['https://evil.example/x.ics', 'http://169.254.169.254/latest', 'evil.example/a@b', '../../etc/passwd', 'a b@c.com', 'x@localhost', '', 7]) {
    assert.equal((await boss.put('/api/admin/school-calendars', { calendars: [{ id: 'x', label: 'X', name: 'X', calendarId }] })).status, 400, String(calendarId));
  }
  assert.equal((await boss.put('/api/admin/school-calendars', { calendars: [{ id: 'a', label: 'A', calendarId: MHS }, { id: 'a', label: 'B', calendarId: PAC }] })).status, 400, 'the same id twice');
  assert.equal((await boss.put('/api/admin/school-calendars', { calendars: Array.from({ length: 9 }, (_, i) => ({ id: `c${i}`, label: `C${i}`, calendarId: `c${i}@group.calendar.google.com` })) })).status, 400);
  const put = await boss.put('/api/admin/school-calendars', { calendars: [{ id: 'mhs', label: 'MHS', name: 'High school', calendarId: MHS }, { id: 'band', label: 'Band', name: 'Band boosters', calendarId: 'band@group.calendar.google.com' }] });
  assert.equal(put.status, 200);
  assert.equal(put.data.defaults, false);
  const st = (await boss.post('/api/admin/school-calendars/refresh', {})).data;
  assert.deepEqual(st.calendars.map((c) => [c.label, c.ok, c.events]), [['MHS', true, 1], ['Band', true, 1]]);
  assert.ok(asked.every((a) => a.url.startsWith('https://calendar.google.com/calendar/ical/')));
  assert.deepEqual((await kim.get(`/api/school-calendars/day?date=${day}`)).data.events.map((e) => [e.calendar, e.title]), [['MHS', 'First'], ['Band', 'Band trip']]);
  // Google answers with a sign-in redirect, a web page, or something huge: the last good copy stays, and the admin is told
  for (const [bad, why] of [[new Response('', { status: 302, headers: { location: 'https://accounts.google.com/' } }), /not public/], [new Response('<html>oops</html>', { status: 200 }), /not a calendar file/],
    [new Response(`BEGIN:VCALENDAR\r\n${'X'.repeat(5 * 1024 * 1024)}`, { status: 200 }), /too large/], [new Response('nope', { status: 500 }), /answered 500/]]) {
    files[MHS] = bad;
    const again = (await boss.post('/api/admin/school-calendars/refresh', {})).data.calendars[0];
    assert.deepEqual([again.ok, again.events], [false, 1]);
    assert.match(again.error, why);
  }
  assert.deepEqual((await kim.get(`/api/school-calendars/day?date=${day}`)).data.events.map((e) => e.title), ['First', 'Band trip']);
  // the list is in the backup and comes back with a restore; reset goes back to the built-in four
  const backup = (await boss.get('/api/admin/backup')).data;
  assert.equal(backup.schoolCalendars.length, 2);
  assert.equal((await boss.put('/api/admin/school-calendars', { reset: true })).data.calendars.length, 4);
  assert.equal(ctx.app.state.school.calendars, undefined);
});

test('school calendars: SCHOOL_CALENDARS=off asks Google for nothing', async () => {
  let asked = 0;
  const ctx = await startApp({ mock, fetchFn: (url, opts) => { if (String(url).includes('calendar.google.com')) asked++; return fetch(url, opts); } });
  const boss = ctx.client(); await boss.signIn(mock, user(99, { email: 'admin@school.test' }));
  const st = await boss.post('/api/admin/school-calendars/refresh', {});
  assert.deepEqual([st.status, st.data.enabled, asked], [200, false, 0]);
  assert.deepEqual((await boss.get('/api/me/calendar/items')).data.items.filter((i) => i.kind === 'cal'), []);
});

test('school calendars: on a day off, only titles that say "no school" are dropped, not things to go to', async () => {
  const now = cal.schoolNow(TZ).date;
  let mon = cal.addDays(now, 7); while (new Date(cal.parseDate(mon)).getUTCDay() !== 1) mon = cal.addDays(mon, 1);
  const tue = cal.addDays(mon, 1);
  const { boss, kim } = await withCalendars({
    [MHS]: ics(
      ['UID:1', `DTSTART;VALUE=DATE:${ymd(mon)}`, 'SUMMARY:Winter Break'],
      ['UID:2', `DTSTART;VALUE=DATE:${ymd(mon)}`, 'SUMMARY:No School - Winter Break'],
      ['UID:3', `DTSTART;VALUE=DATE:${ymd(mon)}`, 'SUMMARY:Holiday Hoops Tournament'],
      ['UID:4', `DTSTART;TZID=America/Chicago:${ymd(tue)}T180000`, 'SUMMARY:Winter Break Alumni Game'],
      ['UID:5', `DTSTART;VALUE=DATE:${ymd(tue)}`, 'SUMMARY:Teacher In-Service'])
  });
  await boss.put('/api/admin/calendar', { anchorDate: cal.addDays(mon, -7), anchorLetter: 'A', noSchool: { [mon]: 'Winter break', [tue]: 'Winter break' } });
  await boss.post('/api/admin/school-calendars/refresh', {});
  const titles = (await kim.get('/api/me/calendar/items')).data.items.filter((i) => i.kind === 'cal').map((i) => i.title);
  assert.deepEqual(titles.sort(), ['Holiday Hoops Tournament', 'Winter Break Alumni Game']);
});

test('school calendars: a calendar added while the others are being read is read right after', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const asked = [];
  const fetchFn = async (url, opts) => {
    const u = String(url);
    if (!u.startsWith('https://calendar.google.com/')) return fetch(url, opts);
    asked.push(decodeURIComponent(/\/ical\/([^/]+)\//.exec(u)[1]));
    if (asked.length === 1) await gate; // the first read is slow
    return new Response(ics(['UID:1', 'DTSTART;VALUE=DATE:20991231', 'SUMMARY:x']), { status: 200, headers: { 'content-type': 'text/calendar' } });
  };
  const ctx = await startApp({ mock, fetchFn, env: { SCHOOL_CALENDARS: 'on' } });
  const boss = ctx.client(); await boss.signIn(mock, user(99, { email: 'admin@school.test' }));
  await boss.put('/api/admin/school-calendars', { calendars: [{ id: 'a', label: 'A', name: 'A', calendarId: 'a@group.calendar.google.com' }] });
  while (!asked.length) await new Promise((r) => setTimeout(r, 5));
  await boss.put('/api/admin/school-calendars', { calendars: [{ id: 'a', label: 'A', name: 'A', calendarId: 'a@group.calendar.google.com' }, { id: 'b', label: 'B', name: 'B', calendarId: 'new@group.calendar.google.com' }] });
  release();
  const st = await boss.post('/api/admin/school-calendars/refresh', {});
  assert.ok(asked.includes('new@group.calendar.google.com'));
  assert.equal(st.data.calendars.find((c) => c.id === 'b').ok, true);
});
