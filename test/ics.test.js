'use strict';
// The private calendar feeds (/cal/<token>.ics and the -school, -classes and -events parts): valid
// RFC 5545 (checked by test/icscheck.js), class items at their block's time in school time, each item
// in exactly one part, updates and removals, and what each calendar says it holds.
const test = require('node:test');
const assert = require('node:assert/strict');
const cal = require('../public/js/calendar.js');
const { startApp, closeAll, user } = require('./helpers');
const { startMockGoogle } = require('./mock-google');
const { checkIcs, events, calendarProp } = require('./icscheck');

let mock;
test.before(async () => { mock = await startMockGoogle(); });
test.after(async () => { await mock.close(); });
test.afterEach(closeAll);

const TZ = 'America/Chicago';
async function as(ctx, n, extra, opts) {
  const c = ctx.client();
  assert.equal((await c.signIn(mock, user(n, extra), undefined, opts)).status, 302);
  return c;
}
const owner = (ctx) => as(ctx, 99, { email: 'admin@school.test', given_name: 'Ada' });
async function teacher(ctx, n, extra) {
  const t = await as(ctx, n, { given_name: 'Jason', family_name: 'Wienke', ...extra }, { role: 'teacher' });
  const boss = await owner(ctx);
  assert.equal((await boss.put(`/api/admin/users/${(await t.me()).id}`, { teacherApproved: true })).status, 200);
  return t;
}
const today = () => cal.schoolNow(TZ).date;
const weekday = (d) => new Date(cal.parseDate(d)).getUTCDay();
// the next Monday at least two days away, so every day of that week is in the future
function nextMonday() {
  let d = cal.addDays(today(), 2);
  while (weekday(d) !== 1) d = cal.addDays(d, 1);
  return d;
}
// UTC milliseconds -> 'YYYY-MM-DD HH:MM' in school time
function local(ms) {
  const n = cal.schoolNow(TZ, new Date(ms));
  return `${n.date} ${String(Math.floor(n.minutes / 60)).padStart(2, '0')}:${String(Math.round(n.minutes % 60)).padStart(2, '0')}`;
}
async function getFeed(ctx, url) {
  const res = await ctx.client().raw('GET', new URL(url).pathname, { xhr: false });
  assert.equal(res.status, 200);
  return { text: await res.text(), headers: res.headers };
}
// every feed of a person: { all, school, classes, events } as text, each checked against RFC 5545
async function allFeeds(ctx, c) {
  const f = (await c.get('/api/me/calendar')).data.url ? (await c.get('/api/me/calendar')).data : (await c.post('/api/me/calendar')).data;
  const out = { all: (await getFeed(ctx, f.url)).text };
  for (const k of Object.keys(f.parts)) out[k] = (await getFeed(ctx, f.parts[k].url)).text;
  for (const [k, text] of Object.entries(out)) assert.deepEqual(checkIcs(text), [], `the ${k} feed is valid iCalendar`);
  return out;
}
const find = (text, pred) => events(text).filter(pred);
const one = (text, pred, what) => { const l = find(text, pred); assert.equal(l.length, 1, `exactly one ${what}`); return l[0]; };

// A week: Monday is Day A (regular), Tuesday Day B (early release), Wednesday Day C (advisory day).
async function setupWeek(ctx, boss) {
  const mon = nextMonday();
  const tue = cal.addDays(mon, 1), wed = cal.addDays(mon, 2);
  assert.equal((await boss.put('/api/admin/calendar', { anchorDate: mon, anchorLetter: 'A', types: { [tue]: 'early_release', [wed]: 'advisory' } })).status, 200);
  return { mon, tue, wed };
}

test('feeds: tests, lesson plans and to-dos are at their class\'s time that day (school time), not all day', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const { mon, tue, wed } = await setupWeek(ctx, boss);
  const t = await teacher(ctx, 5); // Jason Wienke
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  await t.put('/api/classes', { red: { name: 'English 10' }, blue: { name: 'English 11' } });
  await kim.put('/api/classes', { red: { name: 'English 10', teacher: 'Mr. Wienke' }, blue: { name: 'English 11', teacher: 'Wienke' } });
  // Red is Hour 2 on Days A and B; Blue doesn't meet on Day A
  await t.put('/api/plans', { block: 'red', date: mon, text: 'Poetry unit: read pp. 40-52\nAnnotate two poems' });
  await t.put('/api/plans', { block: 'red', date: tue, text: 'Silent reading' });
  await t.put('/api/plans', { block: 'blue', date: mon, text: 'Essay outline' });
  await t.put('/api/plans', { block: 'blue', date: wed, text: 'Peer review' });
  assert.equal((await kim.post('/api/classwork', { block: 'red', kind: 'quiz', title: 'Figurative language', due: tue })).status, 200);
  assert.equal((await kim.post('/api/todos', { title: 'Bring the novel', due: mon, block: 'red' })).status, 200);
  assert.equal((await kim.post('/api/todos', { title: 'Permission slip', due: mon })).status, 200);

  assert.equal((await kim.post('/api/classwork', { block: 'blue', kind: 'test', title: 'Online essay', due: mon })).status, 200);

  const f = await allFeeds(ctx, kim);
  const span = (e) => [local(e.start), local(e.end)];
  const plan = one(f.classes, (e) => e.summary.startsWith('Plan · English 10, Hour 2: Poetry unit'), 'Monday plan');
  assert.equal(plan.allDay, false, 'a lesson plan has a time');
  assert.deepEqual(span(plan), [`${mon} 08:37`, `${mon} 09:39`], 'Hour 2 on a regular day');
  assert.match(plan.description, /Red, Hour 2 on Day A/);
  assert.match(plan.description, /Poetry unit: read pp\. 40-52\nAnnotate two poems/);
  assert.deepEqual(span(one(f.classes, (e) => e.summary === 'Plan · English 10, Hour 2: Silent reading', 'early-release plan')), [`${tue} 08:18`, `${tue} 09:01`], 'early release times');
  assert.deepEqual(span(one(f.classes, (e) => e.summary === 'Plan · English 11, Hour 2: Peer review', 'advisory-day plan')), [`${wed} 08:32`, `${wed} 09:29`], 'Blue is Hour 2 on Day C, advisory-day times');
  assert.deepEqual(find(f.classes, (e) => /Essay outline/.test(e.summary)), [], 'a plan for a day the class doesn\'t meet isn\'t shown to students');
  const noMeeting = one(f.classes, (e) => e.summary === 'Test: Online essay (English 11)', 'test on a day the class doesn\'t meet');
  assert.deepEqual([noMeeting.allDay, noMeeting.start], [true, mon], 'Blue doesn\'t meet on Day A: all day');
  assert.match(noMeeting.description, /^Blue doesn't meet on Day A$/, 'and says why');
  assert.deepEqual(span(one(f.classes, (e) => e.summary === 'Quiz: Figurative language (English 10)', 'quiz')), [`${tue} 08:18`, `${tue} 09:01`]);
  assert.deepEqual(span(one(f.classes, (e) => e.summary === 'To do: Bring the novel (English 10)', 'to-do for a class')), [`${mon} 08:37`, `${mon} 09:39`]);
  assert.equal(one(f.classes, (e) => e.summary === 'To do: Permission slip', 'to-do with no class').allDay, true, 'no class: all day');

  // the teacher's own feed: both classes at their own times; the plan for a day Blue doesn't meet
  // stays (all day), saying why
  const tf = await allFeeds(ctx, t);
  assert.deepEqual(span(one(tf.classes, (e) => e.summary.startsWith('Plan · English 10, Hour 2: Poetry unit'), 'teacher plan')), [`${mon} 08:37`, `${mon} 09:39`]);
  const tNoMeeting = one(tf.classes, (e) => e.summary === 'Plan · English 11: Essay outline', 'teacher\'s plan for a day the class doesn\'t meet');
  assert.deepEqual([tNoMeeting.allDay, tNoMeeting.description], [true, 'Blue doesn\'t meet on Day A\n\nEssay outline']);
  assert.deepEqual(find(tf.classes, (e) => /Quiz|To do|Test/.test(e.summary)), [], 'students\' quizzes and to-dos are not in the teacher\'s feed');

  // the Calendar page gets the same times
  const items = (await kim.get('/api/me/calendar/items')).data.items;
  const it = items.find((i) => i.kind === 'plan' && i.date === mon && i.title.startsWith('Plan · English 10'));
  assert.deepEqual([it.time, it.endTime], ['08:37', '09:39']);
  assert.equal(it.description, 'Lesson plan from Jason W.:\nPoetry unit: read pp. 40-52\nAnnotate two poems', 'the page shows the time itself; the block note is for calendar apps');
});

test('lesson plans: students only see a plan on a day its class meets (not on a day off, even one added later)', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const { mon, tue } = await setupWeek(ctx, boss);
  const t = await teacher(ctx, 5);
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  await t.put('/api/classes', { red: { name: 'English 10' }, blue: { name: 'English 11' } });
  await kim.put('/api/classes', { red: { name: 'English 10', teacher: 'Wienke' }, blue: { name: 'English 11', teacher: 'Wienke' } });
  await t.put('/api/plans', { block: 'red', date: mon, text: 'Poetry' });
  await t.put('/api/plans', { block: 'red', date: tue, text: 'Reading' });
  await t.put('/api/plans', { block: 'blue', date: mon, text: 'Essay outline' }); // Blue doesn't meet on Day A
  await t.put('/api/plans', { block: 'red', date: cal.addDays(mon, 5), text: 'Saturday?' });
  const range = `?from=${mon}&to=${cal.addDays(mon, 6)}`;
  const studentSees = async () => (await kim.get(`/api/plans${range}`)).data.map((p) => p.text);
  assert.deepEqual(await studentSees(), ['Poetry', 'Reading']);
  const mine = (await t.get(`/api/plans${range}`)).data;
  assert.deepEqual(mine.map((p) => [p.text, p.meets, p.hour]), [['Poetry', true, 2], ['Essay outline', false, null], ['Reading', true, 2], ['Saturday?', false, null]], 'the teacher sees every plan, and which ones students don\'t');
  // a day off added after the plan was written: it leaves students' Today, Calendar and feeds
  await boss.put('/api/admin/calendar', { anchorDate: mon, anchorLetter: 'A', types: { [tue]: 'early_release' }, noSchool: { [tue]: 'Snow day' } });
  assert.deepEqual(await studentSees(), ['Poetry']);
  assert.ok(!(await kim.get('/api/me/calendar/items')).data.items.some((i) => i.kind === 'plan' && i.date === tue));
  assert.deepEqual(find((await allFeeds(ctx, kim)).all, (e) => e.uid.startsWith('plan-') && e.start === tue), []);
  const tPlan = one((await allFeeds(ctx, t)).classes, (e) => e.summary === 'Plan · English 10: Reading', 'teacher\'s plan on the new day off');
  assert.deepEqual([tPlan.allDay, tPlan.description], [true, 'No school that day (Snow day)\n\nReading']);
});

test('feeds: valid RFC 5545 with every kind of entry and awkward text, for a student and a teacher', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const { mon, tue } = await setupWeek(ctx, boss);
  const t = await teacher(ctx, 5);
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  const ben = await as(ctx, 2, { given_name: 'Ben' });
  await t.put('/api/classes', { red: { name: 'English 10; Honors, \\ section' } });
  await kim.put('/api/classes', { red: { name: 'English 10; Honors, \\ section', teacher: 'Wienke' }, yellow: { name: 'Chemistry', teacher: 'Mole' } });
  await ben.put('/api/classes', { yellow: { name: 'Chemistry', teacher: 'Mole' } });
  const long = '🧪 Lab safety, goggles; gloves \\ aprons — très important ' + 'ünïcödé 🎉 '.repeat(12);
  await t.put('/api/plans', { block: 'red', date: mon, text: `${long}\nLine two, with; punctuation\n\nLine four` });
  await ben.post('/api/classwork', { block: 'yellow', kind: 'test', title: long.slice(0, 90), due: tue, notes: 'Bring a calculator, pencil; eraser' });
  await kim.post('/api/todos', { title: 'Read, then; write \\ reflect', due: tue, notes: 'Two pages\nDouble spaced' });
  await kim.post('/api/study', { block: 'yellow', title: 'Moles, mass; molarity', date: tue, time: '15:15', place: 'Library, room 2', notes: long.slice(0, 200) });
  await kim.post('/api/study', { block: 'yellow', title: 'No time set', date: tue });
  const gid = (await kim.post('/api/groups', { name: 'Robotics, Inc; Team', kind: 'club', joinPolicy: 'open' })).data.id;
  await boss.put(`/api/admin/groups/${gid}`, { approved: true });
  await kim.post('/api/events', { title: 'Build night', date: mon, time: '18:00', endTime: '20:30', visibility: 'group', groupId: gid, location: 'Room 173, east wing', description: long });
  await kim.post('/api/events', { title: 'Practice', date: mon, time: '15:30', endTime: '17:00', visibility: 'group', groupId: gid, repeat: { days: [1, 3], until: cal.addDays(mon, 14) } });
  await kim.post('/api/events', { title: 'Trip', date: mon, endDate: cal.addDays(mon, 2), visibility: 'private' });
  await kim.post('/api/events', { title: 'Overnight lock-in', date: tue, time: '20:00', endDate: cal.addDays(tue, 1), endTime: '07:00', visibility: 'private' });
  await boss.put('/api/admin/calendar', { anchorDate: mon, anchorLetter: 'A', noSchool: { [cal.addDays(mon, 4)]: 'Fall break, day 1; no classes \\ office open' } });
  const f = await allFeeds(ctx, kim);
  await allFeeds(ctx, t);
  // the escaped text comes back exactly
  assert.ok(find(f.all, (e) => e.summary === 'To do: Read, then; write \\ reflect').length);
  assert.ok(find(f.all, (e) => /Line two, with; punctuation\n\nLine four$/.test(e.description)).length, 'line breaks in a plan survive');
  assert.ok(find(f.all, (e) => e.summary === 'No school: Fall break, day 1; no classes \\ office open').length);
  assert.ok(find(f.all, (e) => e.location === 'Room 173, east wing').length);
  const lockIn = one(f.all, (e) => e.summary === 'Overnight lock-in', 'overnight event');
  assert.deepEqual([local(lockIn.start), local(lockIn.end)], [`${tue} 20:00`, `${cal.addDays(tue, 1)} 07:00`]);
  const study = one(f.all, (e) => e.summary === 'Study: No time set (Chemistry)', 'study session without a time');
  assert.equal(study.allDay, true);
  assert.equal(calendarProp(f.all, 'X-WR-TIMEZONE'), TZ);
});

test('feeds: each item is in exactly one part, with the same UID as in the all-in-one feed; each calendar says what it holds', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const { mon, tue } = await setupWeek(ctx, boss);
  const t = await teacher(ctx, 5);
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  await t.put('/api/classes', { red: { name: 'English 10' } });
  await kim.put('/api/classes', { red: { name: 'English 10', teacher: 'Wienke' } });
  await t.put('/api/plans', { block: 'red', date: mon, text: 'Poetry' });
  await kim.post('/api/classwork', { block: 'red', kind: 'quiz', title: 'Poems', due: tue });
  await kim.post('/api/todos', { title: 'Novel', due: tue });
  await kim.post('/api/study', { block: 'red', title: 'Review', date: tue, time: '15:00' });
  await kim.post('/api/events', { title: 'Party', date: mon, time: '18:00', visibility: 'private' });
  await boss.put('/api/admin/calendar', { anchorDate: mon, anchorLetter: 'A', noSchool: { [cal.addDays(mon, 4)]: 'Break' } });
  const f = await allFeeds(ctx, kim);
  const uids = (text) => events(text).map((e) => e.uid);
  const parts = ['school', 'classes', 'events'].flatMap((k) => uids(f[k]));
  assert.equal(new Set(parts).size, parts.length, 'no item is in two parts');
  assert.deepEqual([...parts].sort(), uids(f.all).sort(), 'the parts together are exactly the all-in-one feed');
  for (const kind of ['plan-', 'cw-', 'todo-', 'study-', 'ev-', 'day-', 'noschool-']) assert.ok(parts.some((u) => u.startsWith(kind)), kind);

  // names and descriptions: on the page and inside each calendar
  const kf = (await kim.get('/api/me/calendar')).data;
  assert.equal(kf.name, 'MHS Today');
  assert.match(kf.contains, /^School days, classes & assignments, and events & clubs, all in one calendar\./);
  assert.match(kf.parts.classes.contains, /Tests, quizzes and assignments.*lesson plans.*to-dos.*study sessions/);
  assert.match(kf.parts.events.contains, /signed up for/);
  assert.match(kf.parts.school.contains, /day letter/);
  assert.equal(calendarProp(f.classes, 'X-WR-CALNAME'), 'MHS Today · Classes & assignments');
  assert.match(calendarProp(f.classes, 'X-WR-CALDESC'), /^Tests, quizzes and assignments/);
  assert.match(calendarProp(f.all, 'X-WR-CALDESC'), /^School days, classes & assignments, and events & clubs, all in one calendar\./);
  assert.match(calendarProp(f.events, 'X-WR-CALDESC'), /Private: anyone with this link can see it/);
  // a teacher's calendars describe a teacher's contents
  const tf = (await t.post('/api/me/calendar')).data;
  assert.match(tf.parts.classes.contains, /^Your lesson plans/);
  assert.equal(tf.parts.classes.name, 'MHS Today · Lesson plans', 'a teacher\'s classes calendar is called what it holds');
  assert.match(tf.contains, /^School days, lesson plans, and events/);
  assert.equal(calendarProp((await getFeed(ctx, tf.parts.classes.url)).text, 'X-WR-CALNAME'), 'MHS Today · Lesson plans');
  assert.equal(kf.parts.classes.name, 'MHS Today · Classes & assignments');
  assert.match(tf.parts.events.contains, /groups you advise/);
  // each download has its own file name
  const res = await getFeed(ctx, kf.parts.school.url);
  assert.match(res.headers.get('content-disposition'), /filename="mhs-today-school\.ics"/);
  assert.match((await getFeed(ctx, kf.url)).headers.get('content-disposition'), /filename="mhs-today\.ics"/);
});

test('feeds: a change updates the same entry (same UID, newer LAST-MODIFIED); a removal drops it', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const { mon } = await setupWeek(ctx, boss);
  const t = await teacher(ctx, 5);
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  await t.put('/api/classes', { red: { name: 'English 10' } });
  await kim.put('/api/classes', { red: { name: 'English 10', teacher: 'Wienke' } });
  await t.put('/api/plans', { block: 'red', date: mon, text: 'Poetry' });
  const ev = (await kim.post('/api/events', { title: 'Party', date: mon, time: '18:00', visibility: 'private' })).data;
  let f = await allFeeds(ctx, kim);
  const plan1 = one(f.all, (e) => e.uid.startsWith('plan-'), 'plan');
  const ev1 = one(f.all, (e) => e.summary === 'Party', 'event');
  assert.match(plan1.lastModified, /^\d{8}T\d{6}Z$/);
  assert.match(ev1.lastModified, /^\d{8}T\d{6}Z$/);
  await new Promise((r) => setTimeout(r, 1100));
  await t.put('/api/plans', { block: 'red', date: mon, text: 'Short stories' });
  await kim.put(`/api/events/${ev.id}`, { title: 'Party (moved)', date: mon, time: '19:00', visibility: 'private' });
  f = await allFeeds(ctx, kim);
  const plan2 = one(f.all, (e) => e.uid === plan1.uid, 'the same plan');
  assert.equal(plan2.summary, 'Plan · English 10, Hour 2: Short stories');
  assert.ok(plan2.lastModified > plan1.lastModified, 'LAST-MODIFIED moves forward');
  const ev2 = one(f.all, (e) => e.uid === ev1.uid, 'the same event');
  assert.deepEqual([ev2.summary, local(ev2.start).slice(-5)], ['Party (moved)', '19:00']);
  assert.ok(ev2.lastModified > ev1.lastModified);
  await t.put('/api/plans', { block: 'red', date: mon, text: '' });
  await kim.del(`/api/events/${ev.id}`);
  f = await allFeeds(ctx, kim);
  assert.deepEqual(find(f.all, (e) => e.uid === plan1.uid || e.uid === ev1.uid), [], 'removed from the feed');
});

test('feeds: a study session hidden after a report leaves the calendars of the people going', async () => {
  const ctx = await startApp({ mock });
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  const ben = await as(ctx, 2, { given_name: 'Ben' });
  const others = [await as(ctx, 3, { given_name: 'Cy' }), await as(ctx, 4, { given_name: 'Dee' })];
  for (const c of [kim, ben, ...others]) await c.put('/api/classes', { yellow: { name: 'Chemistry', teacher: 'Mole' } });
  const s = (await kim.post('/api/study', { block: 'yellow', title: 'Silly title', date: cal.addDays(today(), 2), time: '15:00' })).data;
  await ben.post(`/api/study/${s.id}/going`, { on: true });
  assert.equal(find((await allFeeds(ctx, ben)).all, (e) => e.uid === `study-${s.id}@mhs-hub`).length, 1);
  // three classmates report it: hidden until an admin looks
  for (const c of [ben, ...others]) assert.equal((await c.post('/api/reports', { kind: 'study', ref: { id: s.id }, reason: 'inappropriate' })).status, 200);
  assert.deepEqual((await ben.get('/api/study')).data, [], 'hidden on the Study list');
  assert.deepEqual(find((await allFeeds(ctx, ben)).all, (e) => e.uid === `study-${s.id}@mhs-hub`), [], 'and in the feed');
  assert.ok(!(await ben.get('/api/me/calendar/items')).data.items.some((i) => i.kind === 'study'), 'and on the Calendar page');
  assert.equal(find((await allFeeds(ctx, kim)).all, (e) => e.uid === `study-${s.id}@mhs-hub`).length, 1, 'its author still sees it');
});

test('feeds: a break is one all-day entry over the weekend, not one per day; weekend days off are left out', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  const mon = nextMonday();
  const fri = cal.addDays(mon, 4);
  const next = (n) => cal.addDays(mon, 7 + n);
  await boss.put('/api/admin/calendar', {
    anchorDate: mon, anchorLetter: 'A',
    noSchool: { [fri]: 'Fall break', [next(0)]: 'Fall break', [next(1)]: 'Fall break', [next(2)]: 'Teacher day', [cal.addDays(mon, 12)]: 'Saturday thing', [next(14)]: '' }
  });
  const f = await allFeeds(ctx, kim);
  const off = find(f.school, (e) => e.uid.startsWith('noschool-'));
  assert.deepEqual(off.map((e) => [e.summary, e.start, e.end, e.transp]), [
    ['No school: Fall break', fri, next(2), 'TRANSPARENT'],
    ['No school: Teacher day', next(2), next(3), 'TRANSPARENT'],
    ['No school', next(14), next(15), 'TRANSPARENT']
  ]);
  assert.equal(off[0].uid, `noschool-${fri}@mhs-hub`, 'a break keeps the UID of its first day');
});

test('feeds: last week\'s tests and study sessions stay in calendars for two weeks (gone from the lists the next day)', async () => {
  const ctx = await startApp({ mock });
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  await kim.put('/api/classes', { yellow: { name: 'Chemistry', teacher: 'Mole' } });
  const due = cal.addDays(today(), 1);
  const quiz = (await kim.post('/api/classwork', { block: 'yellow', kind: 'quiz', title: 'Moles', due })).data;
  const study = (await kim.post('/api/study', { block: 'yellow', title: 'Review', date: due, time: '15:00' })).data;
  const realNow = Date.now;
  const later = (days) => { Date.now = () => realNow() + days * 86400e3; ctx.app.runMaintenance(); };
  const inFeed = async () => events((await allFeeds(ctx, kim)).all).map((e) => e.uid).filter((u) => u === `cw-${quiz.id}@mhs-hub` || u === `study-${study.id}@mhs-hub`).sort();
  try {
    later(4); // three days after
    assert.deepEqual((await kim.get('/api/classwork')).data, [], 'gone from the Assignments list');
    assert.deepEqual((await kim.get('/api/study')).data, [], 'and from the Study list');
    assert.deepEqual(await inFeed(), [`cw-${quiz.id}@mhs-hub`, `study-${study.id}@mhs-hub`], 'still in the calendar');
    assert.ok((await kim.get('/api/me/calendar/items')).data.items.some((i) => i.title === 'Quiz: Moles (Chemistry)'), 'and on the Calendar page');
    later(16); // over two weeks after: cleaned up
    assert.deepEqual(await inFeed(), []);
    assert.equal(ctx.app.state.classEvents.length + ctx.app.state.studySessions.length, 0);
  } finally { Date.now = realNow; }
});

// the next date when the school's clocks change (the UTC offset at noon differs from the day before)
function nextDstChange() {
  const offset = (d) => { const ms = Date.parse(`${d}T12:00:00Z`); const n = cal.schoolNow(TZ, new Date(ms)); return n.minutes - 12 * 60 + (n.date < d ? -1440 : n.date > d ? 1440 : 0); };
  let d = cal.addDays(today(), 1);
  for (let i = 0; i < 400 && offset(d) === offset(cal.addDays(d, -1)); i++) d = cal.addDays(d, 1);
  return d;
}

test('feeds: times stay right across a daylight-saving change, also at a time the change skips', async () => {
  const ctx = await startApp({ mock });
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  const change = nextDstChange(); // a Sunday
  const before = cal.addDays(change, -2), after = cal.addDays(change, 1);
  for (const [d, title] of [[before, 'Friday game'], [after, 'Monday practice']]) {
    assert.equal((await kim.post('/api/events', { title, date: d, time: '09:00', endTime: '10:30', visibility: 'private' })).status, 200);
  }
  assert.equal((await kim.post('/api/events', { title: 'Night owl', date: change, time: '02:30', visibility: 'private' })).status, 200);
  const f = await allFeeds(ctx, kim); // valid: DTEND after DTSTART everywhere
  for (const [d, title] of [[before, 'Friday game'], [after, 'Monday practice']]) {
    const e = one(f.all, (x) => x.summary === title, title);
    assert.deepEqual([local(e.start), local(e.end)], [`${d} 09:00`, `${d} 10:30`], `${title} is at 9:00 school time`);
  }
  const owl = one(f.all, (x) => x.summary === 'Night owl', 'event at 2:30');
  assert.ok(owl.end > owl.start);
  assert.equal(local(owl.start).slice(0, 10), change);
  // school days on both sides start at 7:00 school time
  for (const d of [before, after]) {
    const day = one(f.school, (x) => x.uid === `day-${d}@mhs-hub`, `school day ${d}`);
    assert.equal(local(day.start), `${d} 07:00`);
  }
});

test('feeds: a teacher\'s feed has the events of the groups they advise, and nothing of groups they don\'t', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const t = await teacher(ctx, 5);
  const ann = await as(ctx, 1, { given_name: 'Ann' });
  const day = cal.addDays(today(), 3);
  const mk = async (name) => { const id = (await ann.post('/api/groups', { name, kind: 'club', joinPolicy: 'open' })).data.id; await boss.put(`/api/admin/groups/${id}`, { approved: true }); return id; };
  const robotics = await mk('Robotics'), chess = await mk('Chess');
  await ann.post('/api/events', { title: 'Build night', date: day, time: '18:00', visibility: 'group', groupId: robotics });
  await ann.post('/api/events', { title: 'Chess meet', date: day, time: '18:00', visibility: 'group', groupId: chess });
  await ann.post('/api/events', { title: 'Pep rally', date: day, time: '14:00' });
  await ann.post(`/api/groups/${robotics}/advisor-invites`, { id: (await t.me()).id });
  assert.equal((await t.post(`/api/groups/${robotics}/advisor-invites/accept`)).status, 200);
  const f = await allFeeds(ctx, t);
  assert.deepEqual(events(f.events).map((e) => e.summary), ['Build night']);
  assert.equal(one(f.events, (e) => e.summary === 'Build night', 'advised group event').description, 'Robotics');
  assert.deepEqual(events(f.classes), [], 'no lesson plans yet: an empty but valid calendar');
});

test('feeds: on a custom schedule, plans follow its hours; with no hours linked, nobody can tell, so students still see them (all day)', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const t = await teacher(ctx, 5);
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  const mon = nextMonday(), tue = cal.addDays(mon, 1);
  assert.equal((await boss.put('/api/admin/calendar', {
    anchorDate: mon, anchorLetter: 'A', types: { [mon]: 'x-assembly', [tue]: 'x-testing' },
    customTypes: {
      'x-assembly': { label: 'Assembly', periods: [{ label: 'Hour 1', hour: 1, start: '07:30', end: '08:10' }, { label: 'Hour 2', hour: 2, start: '08:15', end: '08:55' }, { label: 'Assembly', start: '09:00', end: '10:00' }] },
      'x-testing': { label: 'State testing', periods: [{ label: 'Morning', start: '07:30', end: '11:00' }, { label: 'Afternoon', start: '11:30', end: '14:45' }] }
    }
  })).status, 200);
  await t.put('/api/classes', { red: { name: 'English 10' } });
  await kim.put('/api/classes', { red: { name: 'English 10', teacher: 'Wienke' } });
  await t.put('/api/plans', { block: 'red', date: mon, text: 'Short day' });
  await t.put('/api/plans', { block: 'red', date: tue, text: 'Testing day' });
  assert.deepEqual((await kim.get(`/api/plans?from=${mon}&to=${tue}`)).data.map((p) => p.text), ['Short day', 'Testing day']);
  const f = await allFeeds(ctx, kim);
  const short = one(f.classes, (e) => e.summary === 'Plan · English 10, Hour 2: Short day', 'plan on the assembly day');
  assert.deepEqual([local(short.start), local(short.end)], [`${mon} 08:15`, `${mon} 08:55`]);
  const testing = one(f.classes, (e) => e.summary === 'Plan · English 10: Testing day', 'plan on a schedule with no hours');
  assert.deepEqual([testing.allDay, testing.description], [true, 'Lesson plan from Jason W.:\nTesting day'], 'all day, no "doesn\'t meet" note');
  assert.equal(one(f.school, (e) => e.uid === `day-${tue}@mhs-hub`, 'testing day').summary, 'Day B · State testing');
});

test('bellSchedule.blockPeriod: colors follow the day letter; advisory meets on days with an advisory period, at its time', () => {
  const bell = require('../public/js/bellSchedule.js');
  const day = (scheduleType, dayLetter, schoolDay = true) => ({ schoolDay, dayLetter, scheduleType });
  assert.deepEqual(bell.blockPeriod(day('daily', 'A'), 'red', {}), bell.SCHEDULES.daily.periods[1], 'Red is Hour 2 on Day A');
  assert.equal(bell.blockPeriod(day('daily', 'A'), 'blue', {}), null, 'Blue skips Day A');
  assert.equal(bell.blockPeriod(day('daily', 'A', false), 'red', {}), null, 'no school');
  const adv = bell.blockPeriod(day('advisory', 'C'), bell.ADVISORY, {});
  assert.deepEqual([adv.start, adv.end], ['10:36', '11:06'], 'advisory period on an advisory day');
  assert.equal(bell.blockPeriod(day('advisory', null), bell.ADVISORY, {}).start, '10:36', 'no day letter needed');
  assert.equal(bell.blockPeriod(day('daily', 'A'), bell.ADVISORY, {}), null, 'no advisory on a regular day');
  const custom = { 'x-pep': { label: 'Pep', periods: [{ label: 'Advisory', hour: 'advisory', start: '07:30', end: '08:00' }, { label: 'Rally', hour: null, start: '08:05', end: '09:00' }] } };
  assert.equal(bell.blockPeriod(day('x-pep', 'B'), bell.ADVISORY, custom).start, '07:30', 'a custom schedule\'s advisory period');
  assert.equal(bell.classHoursKnown(day('x-pep', 'B'), custom, 'red'), true, 'it links an hour, so Red not meeting is known');
  assert.equal(bell.classHoursKnown(day('advisory', null), {}, 'red'), false, 'no day letters: unknown for colors');
  assert.equal(bell.classHoursKnown(day('advisory', null), {}, bell.ADVISORY), true, 'but known for advisory');
});

test('feeds: the page learns which calendars an app fetched lately, and when the all-in-one and a part are both in use', async () => {
  const ctx = await startApp({ mock });
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  let f = (await kim.post('/api/me/calendar')).data;
  assert.deepEqual([f.lastFetched, f.parts.school.lastFetched, f.bothInUse], [null, null, false], 'nothing fetched yet');
  await getFeed(ctx, f.parts.school.url);
  f = (await kim.get('/api/me/calendar')).data;
  assert.equal(typeof f.parts.school.lastFetched, 'number', 'the school calendar works');
  assert.deepEqual([f.lastFetched, f.parts.events.lastFetched, f.bothInUse], [null, null, false]);
  await getFeed(ctx, f.url);
  f = (await kim.get('/api/me/calendar')).data;
  assert.equal(f.bothInUse, true, 'the all-in-one and a part: everything may show twice');
  // new links start fresh
  f = (await kim.post('/api/me/calendar')).data;
  assert.deepEqual([f.lastFetched, f.parts.school.lastFetched, f.bothInUse], [null, null, false]);
  // only the last three days count
  await getFeed(ctx, f.url); await getFeed(ctx, f.parts.classes.url);
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 4 * 86400e3;
    f = (await kim.get('/api/me/calendar')).data;
    assert.deepEqual([f.lastFetched, f.parts.classes.lastFetched, f.bothInUse], [null, null, false]);
  } finally { Date.now = realNow; }
});
