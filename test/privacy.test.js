'use strict';
// Privacy boundaries around teachers, lesson plans and calendar feeds: what someone sees in a feed
// never goes past what they see in the app, and teacher approval is the gate for reaching students.
const test = require('node:test');
const assert = require('node:assert/strict');
const cal = require('../public/js/calendar.js');
const { startApp, closeAll, user } = require('./helpers');
const { startMockGoogle } = require('./mock-google');

let mock;
test.before(async () => { mock = await startMockGoogle(); });
test.after(async () => { await mock.close(); });
test.afterEach(closeAll);

async function as(ctx, n, extra, opts) {
  const c = ctx.client();
  assert.equal((await c.signIn(mock, user(n, extra), undefined, opts)).status, 302);
  return c;
}
const owner = (ctx) => as(ctx, 99, { email: 'admin@school.test', given_name: 'Ada' });
async function approve(ctx, t) {
  const boss = await owner(ctx);
  assert.equal((await boss.put(`/api/admin/users/${(await t.me()).id}`, { teacherApproved: true })).status, 200);
}
async function feed(ctx, c, part = '') {
  let { url } = (await c.get('/api/me/calendar')).data;
  if (!url) url = (await c.post('/api/me/calendar')).data.url;
  const res = await ctx.client().raw('GET', new URL(url).pathname.replace('.ics', part ? `-${part}.ics` : '.ics'), { xhr: false });
  assert.equal(res.status, 200);
  return res.text();
}
const day = (n) => cal.addDays(cal.schoolNow('America/Chicago').date, n);
// students only see a plan on a day its class meets: the next school day (never a weekend, whatever day the tests run)
const schoolDay = () => cal.nextSchoolDay(cal.emptyCalendar(), cal.schoolNow('America/Chicago').date);

test('a teacher an admin sets back to waiting loses their advisor role (members, board, events, feed) until approved again', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const lead = await as(ctx, 1, { given_name: 'Lea' });
  const t = await as(ctx, 5, { given_name: 'Jo', family_name: 'Wienke' }, { role: 'teacher' });
  await approve(ctx, t);
  const tid = (await t.me()).id;
  const g = (await lead.post('/api/groups', { name: 'Robotics', kind: 'club', joinPolicy: 'open' })).data;
  await boss.put(`/api/admin/groups/${g.id}`, { approved: true });
  await lead.post(`/api/groups/${g.id}/advisor-invites`, { id: tid });
  assert.equal((await t.post(`/api/groups/${g.id}/advisor-invites/accept`)).data.myRole, 'advisor');
  assert.equal((await lead.post('/api/events', { title: 'Build night', date: day(2), time: '15:30', visibility: 'group', groupId: g.id })).status, 200);
  assert.match(await feed(ctx, t), /SUMMARY:Build night/, 'approved advisor: the group event is in their feed');

  // approved by mistake: set back to waiting
  assert.equal((await boss.put(`/api/admin/users/${tid}`, { teacherApproved: false })).status, 200);
  assert.deepEqual((await t.get('/api/groups')).data, [], 'no groups listed');
  assert.equal((await t.get(`/api/groups/${g.id}`)).status, 404, 'no members list');
  assert.equal((await t.get(`/api/groups/${g.id}/board`)).status, 404, 'no board');
  assert.equal((await t.post(`/api/groups/${g.id}/posts`, { text: 'hi' })).status, 404);
  assert.deepEqual((await t.get('/api/events')).data, [], 'no group events');
  assert.deepEqual((await t.get('/api/me/calendar/items')).data.items, []);
  assert.doesNotMatch(await feed(ctx, t), /Build night/, 'and none in the calendar feed');
  const ev = ctx.app.state.events.find((e) => e.title === 'Build night');
  assert.equal((await t.put(`/api/events/${ev.id}`, { title: 'Hacked', date: day(2) })).status, 404);
  // an invitation to another group shows (the card only), but can't be accepted while waiting
  const chess = (await lead.post('/api/groups', { name: 'Chess', kind: 'club', joinPolicy: 'open' })).data;
  await boss.put(`/api/admin/groups/${chess.id}`, { approved: true });
  ctx.app.state.groups.find((x) => x.id === chess.id).advisorInvites.push(tid);
  const card = (await t.get(`/api/groups/${chess.id}`)).data;
  assert.deepEqual([card.myRole, card.members], ['invited', null]);
  assert.equal((await t.post(`/api/groups/${chess.id}/advisor-invites/accept`)).status, 403);
  // admins still see them in the group, so approving them again puts them back
  const members = (await boss.get(`/api/groups/${g.id}`)).data.members;
  assert.ok(members.some((m) => m.id === tid && m.role === 'advisor'));

  // approved again: back as the advisor
  await boss.put(`/api/admin/users/${tid}`, { teacherApproved: true });
  assert.equal((await t.get(`/api/groups/${g.id}`)).data.myRole, 'advisor');
  assert.match(await feed(ctx, t), /SUMMARY:Build night/);
});

test('an approved teacher with no last name from Google can\'t change the last name their lesson plans are matched by', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  // two real teachers; the first has no family name at Google, so their display name gives it
  const t = await as(ctx, 5, { given_name: 'Pat', family_name: '' }, { role: 'teacher' });
  assert.equal((await t.put('/api/me', { name: 'Mr. Wienke' })).status, 200, 'while waiting for approval the name can be set');
  await approve(ctx, t);
  const lopez = await as(ctx, 6, { given_name: 'Ana', family_name: 'Lopez' }, { role: 'teacher' });
  await approve(ctx, lopez);
  await t.put('/api/classes', { red: { name: 'Biology' } });
  await lopez.put('/api/classes', { blue: { name: 'Chemistry' } });
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  await kim.put('/api/classes', { red: { name: 'Biology', teacher: 'Lopez' } }); // Lopez's student, in Red

  const r = await t.put('/api/me', { name: 'Ms. Lopez' });
  assert.equal(r.status, 403, 'taking another teacher\'s last name is refused');
  assert.match(r.data.error, /admin/);
  assert.equal((await t.me()).name, 'Mr. Wienke');
  assert.equal((await t.put('/api/plans', { block: 'red', date: day(1), text: 'Not for you' })).status, 200);
  assert.deepEqual((await kim.get('/api/plans')).data, [], 'Lopez\'s student never sees another teacher\'s plan');
  assert.equal((await t.get('/api/plans/reach')).data.classes.red.students, 0);
  // the rest of the name can change; an admin can change all of it
  assert.equal((await t.put('/api/me', { name: 'Pat Wienke' })).status, 200);
  assert.equal((await t.put('/api/me', { bio: 'Biology' })).status, 200, 'other profile fields are fine');
  assert.equal((await boss.put(`/api/admin/users/${(await t.me()).id}`, { name: 'Pat Lopez-Wienke' })).status, 200);
  // a teacher whose last name comes from Google can change the display name: plans use the Google name
  assert.equal((await lopez.put('/api/me', { name: 'Coach Ana' })).status, 200);
  await lopez.put('/api/classes', { red: { name: 'Biology' } });
  await lopez.put('/api/plans', { block: 'red', date: schoolDay(), text: 'Cells' });
  assert.deepEqual((await kim.get('/api/plans')).data.map((p) => p.text), ['Cells']);
});

test('renaming a class from the lesson plans page shares the schedule-change budget', async () => {
  const ctx = await startApp({ mock });
  const t = await as(ctx, 5, { given_name: 'Jo', family_name: 'Wienke' }, { role: 'teacher' });
  await approve(ctx, t);
  await t.put('/api/classes', { red: { name: 'Biology' } });
  let last;
  for (let i = 0; i < 31; i++) last = await t.put('/api/plans/class-name', { block: 'red', name: `Biology ${i}` });
  assert.equal(last.status, 429, 'not an unlimited way to try class names');
  assert.equal((await t.put('/api/classes', { red: { name: 'Biology' } })).status, 429, 'one budget with My Schedule');
});

test('study sessions in the calendar feed: only while you\'re in that class, and not while hidden by reports', async () => {
  const ctx = await startApp({ mock });
  const cls = { yellow: { name: 'Algebra II', teacher: 'Ng' } };
  const people = [];
  for (const n of [1, 2, 3, 4, 6]) people.push(await as(ctx, n, { given_name: `P${n}` })); // one at a time: one mock Google
  const [ann, ben, c1, c2, c3] = people;
  for (const c of [ann, ben, c1, c2, c3]) await c.put('/api/classes', cls);
  const s = (await ann.post('/api/study', { block: 'yellow', title: 'Quiz prep', date: day(1), time: '15:00', place: 'Library' })).data;
  await ben.post(`/api/study/${s.id}/going`, { on: true });
  assert.match(await feed(ctx, ben, 'classes'), /Study: Quiz prep/);
  // three classmates report it: hidden from everyone but its author (and admins) until reviewed
  for (const c of [c1, c2, c3]) assert.equal((await c.post('/api/reports', { kind: 'study', ref: { id: s.id }, reason: 'spam' })).status, 200);
  assert.deepEqual((await ben.get('/api/study')).data, [], 'the app hides it');
  assert.doesNotMatch(await feed(ctx, ben, 'classes'), /Quiz prep/, 'so does the feed');
  assert.doesNotMatch(await feed(ctx, ben), /Quiz prep/);
  assert.ok(!(await ben.get('/api/me/calendar/items')).data.items.some((i) => i.kind === 'study'), 'and the Calendar page');
  assert.match(await feed(ctx, ann, 'classes'), /Study: Quiz prep/, 'the author still sees it');
  // a session you were going to, after you leave the class
  const s2 = (await ann.post('/api/study', { block: 'yellow', title: 'Review night', date: day(2), time: '18:00' })).data;
  await ben.post(`/api/study/${s2.id}/going`, { on: true });
  assert.match(await feed(ctx, ben), /Review night/);
  await ben.put('/api/classes', { yellow: { name: 'Geometry', teacher: 'Ng' } });
  assert.doesNotMatch(await feed(ctx, ben), /Review night/, 'not in your class any more: gone, as in the app');
});

test('teacher last names with accents or apostrophes match only that name (plans never reach another teacher\'s students)', async () => {
  const bell = require('../public/js/bellSchedule.js');
  assert.equal(bell.teacherKey('Mrs. Juárez'), 'juarez');
  assert.equal(bell.teacherKey("O'Brien, Pat"), 'obrien');
  assert.notEqual(bell.teacherKey('Pérez'), bell.teacherKey('Juárez'));
  const ctx = await startApp({ mock });
  const t = await as(ctx, 5, { given_name: 'Rosa', family_name: 'Juárez' }, { role: 'teacher' });
  await approve(ctx, t);
  await t.put('/api/classes', { red: { name: 'Spanish 2' } });
  await t.put('/api/plans', { block: 'red', date: schoolDay(), text: 'Capítulo 3' });
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  const lee = await as(ctx, 2, { given_name: 'Lee' });
  await kim.put('/api/classes', { red: { name: 'Art', teacher: 'Mr. Pérez' } }); // a different teacher
  await lee.put('/api/classes', { red: { name: 'Spanish 2', teacher: 'Juarez' } }); // typed without the accent
  assert.deepEqual((await kim.get('/api/plans')).data, [], 'Mr. Pérez\'s student sees nothing of Ms. Juárez');
  assert.deepEqual((await lee.get('/api/plans')).data.map((p) => p.text), ['Capítulo 3']);
  assert.equal((await t.get('/api/plans/reach')).data.classes.red.students, 1);
});

test('lesson plans: one teacher can\'t use up the site\'s total; the total is bigger', async () => {
  const ctx = await startApp({ mock });
  const t = await as(ctx, 5, { given_name: 'Jo', family_name: 'Wienke' }, { role: 'teacher' });
  const t2 = await as(ctx, 6, { given_name: 'Ana', family_name: 'Lopez' }, { role: 'teacher' });
  await approve(ctx, t); await approve(ctx, t2);
  await t.put('/api/classes', { red: { name: 'Biology' }, blue: { name: 'Lab' } });
  await t2.put('/api/classes', { red: { name: 'Art' } });
  const tid = (await t.me()).id;
  // as if this teacher had already saved 1,500 plans (and the site 20,000 in all, the old limit)
  const filler = (by, n, from) => Array.from({ length: n }, (_, i) => ({ id: (from + i).toString(16).padStart(16, '0'), by, block: 'blue', name: 'x', date: day(-50 + (i % 400)), text: 'x', updated: 1 }));
  ctx.app.state.plans.push(...filler(tid, 1500, 0), ...filler('f'.repeat(16), 18500, 1e6));
  const r = await t.put('/api/plans', { block: 'red', date: day(1), text: 'One more' });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /most one teacher can have/);
  const p = ctx.app.state.plans.find((x) => x.by === tid);
  assert.equal((await t.put('/api/plans', { block: 'blue', date: p.date, text: 'Edited' })).status, 200, 'changing a saved plan still works');
  assert.equal((await t2.put('/api/plans', { block: 'red', date: day(1), text: 'Shading' })).status, 200, 'other teachers still can');
  // the whole site: 30,000
  ctx.app.state.plans.push(...filler('e'.repeat(16), 30000 - ctx.app.state.plans.length, 2e6));
  const full = await t2.put('/api/plans', { block: 'red', date: day(2), text: 'Color' });
  assert.equal(full.status, 400);
  assert.match(full.data.error, /too many lesson plans on MHS Today/);
});

test('teacher last names: a hyphenated name is one name, never matched by just its last part', async () => {
  const bell = require('../public/js/bellSchedule.js');
  assert.equal(bell.teacherKey('Mrs. Lopez-Wienke'), 'lopezwienke');
  assert.equal(bell.teacherKey('Lopez - Wienke'), 'lopezwienke');
  assert.notEqual(bell.teacherKey('Lopez-Wienke'), bell.teacherKey('Wienke'));
  const ctx = await startApp({ mock });
  const t = await as(ctx, 5, { given_name: 'Ana', family_name: 'Lopez-Wienke' }, { role: 'teacher' });
  await approve(ctx, t);
  await t.put('/api/classes', { red: { name: 'Biology' } });
  await t.put('/api/plans', { block: 'red', date: schoolDay(), text: 'Cells' });
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  const lee = await as(ctx, 2, { given_name: 'Lee' });
  await kim.put('/api/classes', { red: { name: 'Biology', teacher: 'Mr. Wienke' } }); // a different teacher
  await lee.put('/api/classes', { red: { name: 'Biology', teacher: 'Lopez-Wienke' } });
  assert.deepEqual((await kim.get('/api/plans')).data, [], 'Mr. Wienke\'s student sees nothing of Ms. Lopez-Wienke');
  assert.deepEqual((await lee.get('/api/plans')).data.map((p) => p.text), ['Cells']);
});

test('an archived account\'s photo is hidden like the account (admins still see it)', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const sam = await as(ctx, 1, { given_name: 'Sam' });
  const ben = await as(ctx, 2, { given_name: 'Ben' });
  const img = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(600, 1), Buffer.from([0xff, 0xd9])]).toString('base64')}`;
  const url = (await sam.post('/api/me/photo', { image: img })).data.pendingPhoto;
  const samId = (await sam.me()).id;
  await boss.post(`/api/admin/photos/${samId}/approve`);
  const get = async (c) => (await c.raw('GET', url, { xhr: false })).status;
  assert.equal(await get(ben), 200);
  await sam.put('/api/me', { grade: 12 });
  await boss.put('/api/admin/school', { graduation: cal.schoolNow('America/Chicago').date });
  ctx.app.runMaintenance();
  assert.ok(ctx.app.state.users[samId].archived);
  assert.equal(await get(ben), 404, 'archived: gone for everyone else');
  assert.equal(await get(boss), 200, 'admins still see it');
  await boss.put(`/api/admin/users/${samId}`, { archived: false });
  assert.equal(await get(ben), 200, 'restored: back');
});

test('restoring an older backup never brings back a calendar link that was replaced or turned off', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const ann = await as(ctx, 1, { given_name: 'Ann' });
  const ben = await as(ctx, 2, { given_name: 'Ben' });
  const oldAnn = (await ann.post('/api/me/calendar')).data.url;
  const oldBen = (await ben.post('/api/me/calendar')).data.url;
  const backup = (await boss.get('/api/admin/backup?calendarLinks=1')).data;
  const newAnn = (await ann.post('/api/me/calendar')).data.url; // Ann's link leaked: she made a new one
  await ben.del('/api/me/calendar'); // Ben turned his off
  assert.equal((await boss.post('/api/admin/restore', backup)).status, 200);
  assert.equal((await fetch(oldAnn)).status, 404, 'the replaced link stays dead');
  assert.equal((await fetch(newAnn)).status, 200, 'the current one keeps working');
  assert.equal((await fetch(oldBen)).status, 404, 'a link turned off stays off');
  assert.deepEqual((await ben.get('/api/me/calendar')).data, { url: null, parts: null });
  // an account this server doesn't have (moving to a new server) takes the file's link
  const token = /\/cal\/([0-9a-f]{48})\.ics$/.exec(oldBen)[1];
  const moved = JSON.parse(JSON.stringify(backup));
  const benRow = moved.users.find((u) => u.calendarToken === token);
  moved.users.push({ ...benRow, id: 'abcdefabcdefabcd', sub: 'sub-moved', email: 'moved@school.test', friendCode: null, friends: [] });
  delete benRow.calendarToken;
  assert.equal((await boss.post('/api/admin/restore', moved)).status, 200);
  assert.equal(ctx.app.state.users.abcdefabcdefabcd.calendarToken, token);
});

test('class names and rooms go through the word filter (teachers see what students call a class); teacher names do not', async () => {
  const ctx = await startApp({ mock });
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  for (const bad of [{ red: { name: 'Shit class', teacher: 'Lee' } }, { red: { name: 'Biology', teacher: 'Lee', room: 'fuck' } }]) {
    const r = await kim.put('/api/classes', bad);
    assert.equal(r.status, 400);
    assert.match(r.data.error, /school-appropriate/);
  }
  assert.equal((await kim.put('/api/classes', { red: { name: 'Biology', teacher: 'Mrs. Dick', room: '12' } })).status, 200, 'a real last name that looks like a blocked word');
  // names typed before the filter ran never reach a teacher's suggestions
  const t = await as(ctx, 5, { given_name: 'Jo', family_name: 'Wienke' }, { role: 'teacher' });
  await approve(ctx, t);
  const t2 = await as(ctx, 6, { given_name: 'Al', family_name: 'Wienke' }, { role: 'teacher' });
  await approve(ctx, t2);
  await t.put('/api/classes', { red: { name: 'Biology' } });
  ctx.app.state.users[(await kim.me()).id].classes = { red: { name: 'Shit class', teacher: 'Wienke', room: '' } };
  const lee = await as(ctx, 2, { given_name: 'Lee' });
  await lee.put('/api/classes', { red: { name: 'Bio 1', teacher: 'Wienke' } });
  assert.deepEqual((await t.get('/api/plans/reach')).data.classes.red.otherNames.map((o) => o.name), ['Bio 1']);
  // the same for "what else students call it" when only one teacher has the last name
  const boss = await owner(ctx);
  await boss.del(`/api/admin/users/${(await t2.me()).id}`);
  const r = (await t.get('/api/plans/reach')).data.classes.red;
  // "Bio 1" could be Biology, so Lee sees the plans; the unfiltered "Shit class" is a different class (not
  // Biology) and, being unfiltered, is never listed for the teacher
  assert.equal(r.students, 1, 'Lee still sees the plans');
  assert.deepEqual(r.namedDifferently.map((o) => o.name), ['Bio 1']);
  assert.deepEqual(r.differentClass, [], 'a name typed before the filter ran is not shown');
});

test('students can report a lesson plan: three reports hide it from students until an admin reviews it', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const t = await as(ctx, 5, { given_name: 'Jo', family_name: 'Wienke' }, { role: 'teacher' });
  await approve(ctx, t);
  await t.put('/api/classes', { red: { name: 'Biology' } });
  const p = (await t.put('/api/plans', { block: 'red', date: schoolDay(), text: 'Something students object to' })).data;
  const kids = [];
  for (const n of [1, 2, 3, 4]) {
    const c = await as(ctx, n, { given_name: `K${n}` });
    await c.put('/api/classes', { red: { name: 'Biology', teacher: 'Wienke' } });
    kids.push(c);
  }
  const out = await as(ctx, 6, { given_name: 'Out' }); // not in the class
  assert.equal((await out.post('/api/reports', { kind: 'plan', ref: { id: p.id } })).status, 404, 'only students who see it');
  assert.equal((await t.post('/api/reports', { kind: 'plan', ref: { id: p.id } })).status, 400, 'not your own');
  for (const c of kids.slice(0, 3)) assert.equal((await c.post('/api/reports', { kind: 'plan', ref: { id: p.id }, reason: 'inappropriate' })).status, 200);
  assert.deepEqual((await kids[3].get('/api/plans')).data, [], 'hidden from students');
  assert.ok(!(await kids[3].get('/api/me/calendar/items')).data.items.some((i) => i.kind === 'plan'), 'and their calendar');
  assert.deepEqual((await t.get('/api/plans')).data.map((x) => [x.text, x.hidden]), [['Something students object to', true]], 'the teacher sees it, marked hidden');
  const r = (await boss.get('/api/admin/reports')).data.open.find((x) => x.kind === 'plan');
  assert.match(r.summary, /Biology .*Something students object to/);
  await boss.post(`/api/admin/reports/${r.id}/keep`);
  assert.equal((await kids[3].get('/api/plans')).data.length, 1, 'kept: back for students');
});
