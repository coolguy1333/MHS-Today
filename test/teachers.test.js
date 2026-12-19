'use strict';
// Teacher accounts: picked at sign-up; their own classes (names only); Today and the groups they
// advise, nothing else. Groups invite a teacher as their advisor and the teacher accepts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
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
// The next school day: students only see a lesson plan on a day its class meets (with no day letters
// set, as in these tests, any school day counts; test/ics.test.js covers the letters).
function planDay() {
  const c = cal.emptyCalendar();
  let d = cal.addDays(cal.schoolNow('America/Chicago').date, 1);
  while (!cal.dayInfo(c, d).schoolDay) d = cal.addDays(d, 1);
  return d;
}
// A teacher sign-up, approved by an owner (new teacher accounts wait for that; see the test below).
async function teacher(ctx, n, extra) {
  const t = await as(ctx, n, { given_name: 'Jason', family_name: 'Wienke', ...extra }, { role: 'teacher' });
  const boss = await owner(ctx);
  assert.equal((await boss.put(`/api/admin/users/${(await t.me()).id}`, { teacherApproved: true })).status, 200);
  return t;
}

test('teachers: classes without rooms or teachers; none of the student parts; never found by students', async () => {
  const ctx = await startApp({ mock });
  const t = await teacher(ctx, 5);
  const kid = await as(ctx, 1, { given_name: 'Kim' });
  const me = await t.me();
  assert.equal(me.role, 'teacher');
  assert.equal(me.searchable, false);
  const classes = (await t.put('/api/classes', { red: { name: 'Machine Tool I', teacher: 'Wienke', room: '173' }, orange: { name: 'Prep', lunch: 'B' } })).data;
  assert.deepEqual(classes, { red: { name: 'Machine Tool I', teacher: '', room: '' }, orange: { name: 'Prep', teacher: '', room: '', lunch: 'B' } });
  assert.equal((await t.put('/api/me', { grade: 11, bio: 'Tech ed' })).data.grade, null, 'no grade for teachers');
  for (const [m, p] of [['GET', '/api/friends'], ['POST', '/api/friends/search'], ['GET', '/api/friends/suggestions'], ['GET', '/api/classwork'], ['GET', '/api/study'], ['POST', '/api/me/friend-code']]) {
    assert.equal((await t.call(m, p, m === 'GET' ? undefined : { q: 'Kim' })).status, 403, `${m} ${p}`);
  }
  assert.equal((await t.post('/api/events', { title: 'Open house', date: cal.addDays(cal.schoolNow('America/Chicago').date, 2) })).status, 403, 'only for groups they advise');
  assert.equal((await t.post('/api/groups', { name: 'Tech Club', kind: 'club', joinPolicy: 'open' })).status, 403);
  // students can't find or add a teacher
  assert.deepEqual((await kid.post('/api/friends/search', { q: 'Jason' })).data.results, []);
  assert.equal((await kid.post('/api/friends/request', { code: me.friendCode })).status, 404);
  assert.equal((await kid.post('/api/friends/request', { id: me.id })).status, 404);
  // the profile and feedback still work
  assert.equal((await t.post('/api/feedback', { type: 'idea', message: 'A teacher view is great' })).status, 200);
  // admins can fix the role someone picked
  const boss = await owner(ctx);
  const kidId = (await kid.me()).id;
  assert.equal((await boss.put(`/api/admin/users/${kidId}`, { role: 'admin' })).status, 400);
  const pal = await as(ctx, 3, { given_name: 'Pal' });
  await kid.post('/api/friends/request', { code: (await pal.me()).friendCode }); await pal.post('/api/friends/request', { code: (await kid.me()).friendCode });
  await kid.put('/api/classes', { red: { name: 'Art', teacher: 'Lee', room: '12' } });
  await boss.put(`/api/admin/users/${kidId}`, { role: 'teacher' });
  assert.equal((await kid.get('/api/friends')).status, 403);
  assert.deepEqual((await pal.get('/api/friends')).data.friends, [], 'a student made a teacher leaves friends lists');
  assert.deepEqual((await kid.get('/api/classes')).data.red, { name: 'Art', teacher: '', room: '' });
  await boss.put(`/api/admin/users/${kidId}`, { role: 'student' });
  assert.equal((await kid.me()).searchable, false, 'back to a student: name search off until they turn it on, like a new student');
  await boss.put(`/api/admin/users/${kidId}`, { role: 'teacher' });
  assert.equal((await boss.get('/api/admin/users')).data.find((u) => u.id === kidId).role, 'teacher');
});

test('advisors: leaders invite a teacher, who sees only that group and accepts or declines', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const lead = await as(ctx, 1, { given_name: 'Lea' });
  const kid = await as(ctx, 2, { given_name: 'Kim' });
  const t = await teacher(ctx, 5);
  const t2 = await teacher(ctx, 6, { given_name: 'Erin', family_name: 'Cuellar' });
  const make = async (name) => {
    const id = (await lead.post('/api/groups', { name, kind: 'club', joinPolicy: 'open' })).data.id;
    await boss.put(`/api/admin/groups/${id}`, { approved: true });
    return id;
  };
  const robotics = await make('Robotics');
  const chess = await make('Chess');
  assert.deepEqual((await t.get('/api/groups')).data, [], 'teachers see no groups until invited');
  assert.equal((await t.get(`/api/groups/${robotics}`)).status, 404);
  assert.equal((await t.post(`/api/groups/${robotics}/join`)).status, 404);

  assert.equal((await kid.get(`/api/groups/${robotics}/teachers?q=wie`)).status, 403, 'members who are not leaders can not invite');
  const found = (await lead.get(`/api/groups/${robotics}/teachers?q=wie`)).data;
  assert.deepEqual(found.map((x) => x.name), ['Jason W.']);
  assert.deepEqual((await lead.get(`/api/groups/${robotics}/teachers?q=kim`)).data, [], 'students are not offered');
  assert.equal((await lead.post(`/api/groups/${robotics}/advisor-invites`, { id: (await kid.me()).id })).status, 404, 'only teachers');
  const g = (await lead.post(`/api/groups/${robotics}/advisor-invites`, { id: found[0].id })).data;
  assert.deepEqual(g.advisorInvites.map((x) => x.name), ['Jason W.']);
  await lead.post(`/api/groups/${chess}/advisor-invites`, { id: (await t2.me()).id });

  const list = (await t.get('/api/groups')).data;
  assert.deepEqual(list.map((x) => [x.name, x.myRole]), [['Robotics', 'invited']]);
  const tid = (await t.me()).id;
  const joined = (await t.post(`/api/groups/${robotics}/advisor-invites/accept`)).data;
  assert.equal(joined.myRole, 'advisor');
  assert.equal(joined.members.find((x) => x.id === tid).role, 'advisor');
  assert.deepEqual(joined.advisorInvites, [], 'advisors manage the group, invitations included');
  assert.equal((await t.post(`/api/groups/${robotics}/advisor-invites/accept`)).status, 404, 'once');
  // the advisor runs the group: posts, group events; and sees only their group's events
  assert.equal((await t.post(`/api/groups/${robotics}/posts`, { text: 'Build night moved to Thursday' })).status, 200);
  const day = cal.addDays(cal.schoolNow('America/Chicago').date, 2);
  assert.equal((await t.post('/api/events', { title: 'Build night', date: day, visibility: 'group', groupId: robotics })).status, 200);
  await boss.post('/api/events', { title: 'Homecoming', date: day });
  assert.deepEqual((await t.get('/api/events')).data.map((e) => e.title), ['Build night']);
  assert.ok((await kid.get('/api/events')).data.some((e) => e.title === 'Homecoming'), 'students still see everything');
  // declining, and a leader taking an invitation back
  const t2id = (await t2.me()).id;
  assert.equal((await t2.del(`/api/groups/${chess}/advisor-invites/${t2id}`)).status, 200);
  assert.deepEqual((await t2.get('/api/groups')).data, []);
  await lead.post(`/api/groups/${chess}/advisor-invites`, { id: t2id });
  await lead.del(`/api/groups/${chess}/advisor-invites/${t2id}`);
  assert.deepEqual((await t2.get('/api/groups')).data, []);
  // a backup keeps roles and invitations
  await lead.post(`/api/groups/${chess}/advisor-invites`, { id: t2id });
  const backup = (await boss.get('/api/admin/backup')).data;
  await boss.post('/api/admin/restore', backup);
  assert.equal((await t2.me()).role, 'teacher');
  assert.deepEqual((await t2.get('/api/groups')).data.map((x) => x.myRole), ['invited']);
});

test('accounts from before roles are students', async () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'mhs-test-'));
  const id = '00000000000000ab';
  fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({
    version: 2, sessions: {}, events: [], calendar: cal.emptyCalendar(),
    users: { [id]: { id, sub: 's1', email: 'old@school.test', name: 'Old', created: 1, lastLogin: 1, friends: [], friendCode: 'ABCDEFGHJK', shareSchedule: true, classes: {} } }
  }));
  const ctx = await startApp({ mock, tweak: (cfg) => { cfg.dataDir = dir; } });
  assert.equal(ctx.app.state.users[id].role, 'student');
});

test('calendar page items: every event you can see, your classes\' tests, your study sessions; teachers only their groups', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const ann = await as(ctx, 1, { given_name: 'Ann' });
  const ben = await as(ctx, 2, { given_name: 'Ben' });
  const t = await teacher(ctx, 5);
  const day = cal.addDays(cal.schoolNow('America/Chicago').date, 3);
  await boss.post('/api/events', { title: 'Homecoming', date: day, time: '19:00', category: 'sports' });
  const gid = (await ann.post('/api/groups', { name: 'Robotics', kind: 'club', joinPolicy: 'open' })).data.id;
  await boss.put(`/api/admin/groups/${gid}`, { approved: true });
  await ann.post('/api/events', { title: 'Build night', date: day, visibility: 'group', groupId: gid });
  await ann.put('/api/classes', { yellow: { name: 'Chemistry', teacher: 'Mole' } });
  await ben.put('/api/classes', { yellow: { name: 'Chemistry', teacher: 'Mole' } });
  await ben.post('/api/classwork', { block: 'yellow', kind: 'quiz', title: 'Moles', due: day });
  const items = (await ann.get('/api/me/calendar/items')).data.items;
  assert.deepEqual(items.map((i) => [i.kind, i.title]).sort(), [['classwork', 'Quiz: Moles (Chemistry)'], ['event', 'Homecoming'], ['group', 'Build night']]);
  assert.equal(items.find((i) => i.kind === 'event').mine, false, 'shown on the page though it isn\'t in the calendar feed');
  assert.deepEqual((await ben.get('/api/me/calendar/items')).data.items.map((i) => i.title).sort(), ['Homecoming', 'Quiz: Moles (Chemistry)'], 'not a member: no group event');
  const lead = await ann.me();
  await ann.post(`/api/groups/${gid}/advisor-invites`, { id: (await t.me()).id });
  await t.post(`/api/groups/${gid}/advisor-invites/accept`);
  assert.deepEqual((await t.get('/api/me/calendar/items')).data.items.map((i) => i.title), ['Build night'], 'teachers: their groups only');
  assert.ok(lead.id);
});

test('lesson plans: a teacher writes what each class is doing; their students (same block, class and teacher) see it', async () => {
  const ctx = await startApp({ mock });
  const t = await teacher(ctx, 5); // Jason Wienke
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  const lee = await as(ctx, 2, { given_name: 'Lee' });
  const max = await as(ctx, 3, { given_name: 'Max' });
  await t.put('/api/classes', { red: { name: 'Machine Tool I' }, pink: { name: 'Engineering' } });
  await kim.put('/api/classes', { red: { name: 'Machine Tool I', teacher: 'Mr. Wienke' } });
  await lee.put('/api/classes', { red: { name: 'Machine Tool I', teacher: 'Smith' } });      // another teacher
  await max.put('/api/classes', { blue: { name: 'Machine Tool I', teacher: 'Wienke' } });    // another section (block)
  const day = planDay();
  assert.equal((await kim.put('/api/plans', { block: 'red', date: day, text: 'x' })).status, 403, 'only teachers');
  assert.equal((await t.put('/api/plans', { block: 'blue', date: day, text: 'x' })).status, 400, 'one of their classes');
  assert.equal((await t.put('/api/plans', { block: 'red', date: '2020-01-01', text: 'x' })).status, 400);
  const p = (await t.put('/api/plans', { block: 'red', date: day, text: '  Lathe safety quiz\nThen: facing cuts  ' })).data;
  assert.deepEqual([p.className, p.text, p.teacher], ['Machine Tool I', 'Lathe safety quiz\nThen: facing cuts', 'Jason W.']);
  await t.put('/api/plans', { block: 'red', date: day, text: 'Lathe safety quiz' }); // edit: still one plan
  await t.put('/api/plans', { block: 'pink', date: day, text: 'Sketching' });
  assert.deepEqual((await t.get('/api/plans')).data.map((x) => x.text), ['Lathe safety quiz', 'Sketching']);
  assert.deepEqual((await kim.get('/api/plans')).data.map((x) => [x.className, x.text, x.block]), [['Machine Tool I', 'Lathe safety quiz', 'red']]);
  assert.deepEqual((await lee.get('/api/plans')).data, []);
  assert.deepEqual((await max.get('/api/plans')).data, []);
  assert.ok((await kim.get('/api/me/calendar/items')).data.items.some((i) => i.kind === 'plan' && i.title === 'Plan · Machine Tool I: Lathe safety quiz'));
  // empty text removes it
  await t.put('/api/plans', { block: 'red', date: day, text: '   ' });
  assert.deepEqual((await kim.get('/api/plans')).data, []);
});

test('lesson plans: students see them by block and teacher (the name only matters when two teachers share a last name); teachers see the reach and can rename', async () => {
  const ctx = await startApp({ mock });
  const t = await teacher(ctx, 5); // Jason Wienke
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  const lee = await as(ctx, 2, { given_name: 'Lee' });
  const max = await as(ctx, 3, { given_name: 'Max' });
  const ivy = await as(ctx, 4, { given_name: 'Ivy' });
  const zed = await as(ctx, 7, { given_name: 'Zed' });
  await t.put('/api/classes', { red: { name: 'Machine Tool I' }, pink: { name: 'Engineering' } });
  await kim.put('/api/classes', { red: { name: 'Machine Tool I', teacher: 'Mr. Wienke' }, pink: { name: 'Engineering 1', teacher: 'Wienke' } });
  await lee.put('/api/classes', { red: { name: 'machine tool i', teacher: 'Wienke, Jason' }, pink: { name: 'Engineering 1', teacher: 'Wienke' } });
  await max.put('/api/classes', { red: { name: 'Machine Tool I' } });                        // no teacher yet
  await ivy.put('/api/classes', { red: { name: 'Machine Tool I', teacher: 'Smith' } });      // someone else's section
  await zed.put('/api/classes', { blue: { name: 'Machine tool I', teacher: 'Wienke' } });     // the wrong color (he has no Blue class)
  const day = planDay();
  await t.put('/api/plans', { block: 'pink', date: day, text: 'Bridge build' });
  assert.equal((await kim.get('/api/plans/reach')).status, 403, 'teachers only');
  let r = (await t.get('/api/plans/reach')).data;
  assert.equal(r.lastName, 'Wienke');
  assert.deepEqual(r.classes.red, { students: 2, noTeacher: 1, unsure: 0, otherNames: [], otherBlocks: [{ block: 'blue', students: 1 }], namedDifferently: [], differentClass: [] }, 'Zed put it in Blue');
  assert.deepEqual(r.classes.pink, { students: 2, noTeacher: 0, unsure: 0, otherNames: [], otherBlocks: [], namedDifferently: [{ name: 'Engineering 1', students: 2 }], differentClass: [] },
    '"Engineering 1" is still his Pink class, and he is told they call it that');
  assert.deepEqual((await zed.get('/api/plans')).data, [], 'the wrong color: no plans');
  assert.equal(JSON.stringify(r).includes('Kim'), false, 'counts only, never who');
  assert.deepEqual((await kim.get('/api/plans')).data.map((x) => x.text), ['Bridge build']);
  assert.deepEqual((await ivy.get('/api/plans')).data, []);
  // a second Wienke: now the class name has to match to tell them apart
  const t2 = await teacher(ctx, 6, { given_name: 'Amy' });
  await t2.put('/api/classes', { pink: { name: 'Art' } });
  assert.deepEqual((await kim.get('/api/plans')).data, [], 'ambiguous: not seen');
  r = (await t.get('/api/plans/reach')).data;
  assert.deepEqual(r.classes.pink, { students: 0, noTeacher: 0, unsure: 0, otherNames: [{ name: 'Engineering 1', students: 2 }], otherBlocks: [], namedDifferently: [], differentClass: [] });
  // one click: use the students' name; the plan follows the class
  assert.equal((await kim.put('/api/plans/class-name', { block: 'pink', name: 'x' })).status, 403);
  assert.equal((await t.put('/api/plans/class-name', { block: 'blue', name: 'x' })).status, 400);
  assert.deepEqual((await t.put('/api/plans/class-name', { block: 'pink', name: 'Engineering 1' })).data, { block: 'pink', name: 'Engineering 1' });
  assert.equal((await t.get('/api/classes')).data.pink.name, 'Engineering 1');
  assert.deepEqual((await kim.get('/api/plans')).data.map((x) => [x.className, x.text]), [['Engineering 1', 'Bridge build']]);
  assert.equal((await t.get('/api/plans/reach')).data.classes.pink.students, 2);
  assert.equal((await t2.get('/api/plans/reach')).data.classes.pink.students, 0, "the other Wienke's Art class isn't theirs");
  // a student who put his Red class in Pink (where he teaches something else) is a wrong color too
  const ann = await as(ctx, 8, { given_name: 'Ann' });
  await ann.put('/api/classes', { pink: { name: 'Machine Tool I', teacher: 'Mr. Wienke' } });
  r = (await t.get('/api/plans/reach')).data;
  assert.deepEqual(r.classes.red.otherBlocks.find((o) => o.block === 'pink'), { block: 'pink', students: 1 });
  assert.deepEqual(r.classes.pink.otherBlocks, [], 'his Pink students are in the right color');
});

test('new teacher accounts wait for an admin: no lesson plans or advising until approved; existing teachers stay approved', async () => {
  const ctx = await startApp({ mock });
  const boss = await owner(ctx);
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  const fake = await as(ctx, 7, { given_name: 'Pat', family_name: 'Wienke' }, { role: 'teacher' }); // anyone can pick "teacher"
  const me = await fake.me();
  assert.deepEqual([me.role, me.teacherPending], ['teacher', true]);
  assert.equal((await fake.get('/api/friends')).status, 403, 'still no student features');
  await fake.put('/api/classes', { red: { name: 'Machine Tool I' } });
  await kim.put('/api/classes', { red: { name: 'Machine Tool I', teacher: 'Wienke' } });
  const day = planDay();
  for (const [m, p, b] of [['PUT', '/api/plans', { block: 'red', date: day, text: 'Fake plan' }], ['GET', '/api/plans/reach'], ['PUT', '/api/plans/class-name', { block: 'red', name: 'X' }]]) {
    const r = await fake.call(m, p, b);
    assert.equal(r.status, 403, `${m} ${p}`);
    assert.match(r.data.error, /waiting for an admin/);
  }
  // group leaders can't find or invite them, and an old invitation can't be accepted
  const ann = await as(ctx, 2, { given_name: 'Ann' });
  const g = (await ann.post('/api/groups', { name: 'Robotics', kind: 'club', joinPolicy: 'open' })).data;
  await boss.put(`/api/admin/groups/${g.id}`, { approved: true });
  assert.deepEqual((await ann.get(`/api/groups/${g.id}/teachers?q=wienke`)).data, []);
  assert.equal((await ann.post(`/api/groups/${g.id}/advisor-invites`, { id: me.id })).status, 404);
  ctx.app.state.groups.find((x) => x.id === g.id).advisorInvites.push(me.id); // as if invited before
  assert.equal((await fake.post(`/api/groups/${g.id}/advisor-invites/accept`)).status, 403);
  // admins see who's waiting, and approve (only teacher accounts)
  assert.equal((await boss.get('/api/admin/status')).data.teachersPending, 1);
  assert.equal((await boss.get('/api/admin/users')).data.find((u) => u.id === me.id).teacherPending, true);
  assert.equal((await kim.put(`/api/admin/users/${me.id}`, { teacherApproved: true })).status, 403);
  assert.equal((await boss.put(`/api/admin/users/${(await kim.me()).id}`, { teacherApproved: true })).status, 400, 'students need no approval');
  assert.equal((await boss.put(`/api/admin/users/${me.id}`, { teacherApproved: 'yes' })).status, 400);
  assert.deepEqual((await boss.put(`/api/admin/users/${me.id}`, { teacherApproved: true })).data, { ok: true, teacherApproved: true });
  assert.equal((await fake.me()).teacherPending, false);
  assert.equal((await fake.put('/api/plans', { block: 'red', date: day, text: 'Lathe safety' })).status, 200);
  assert.deepEqual((await kim.get('/api/plans')).data.map((x) => x.text), ['Lathe safety']);
  assert.equal((await boss.get('/api/admin/status')).data.teachersPending, 0);
  // an admin making someone a teacher approves them; back to student clears it
  const lee = await as(ctx, 3, { given_name: 'Lee' });
  const leeId = (await lee.me()).id;
  await boss.put(`/api/admin/users/${leeId}`, { role: 'teacher' });
  assert.equal((await lee.me()).teacherPending, false);
  await boss.put(`/api/admin/users/${leeId}`, { role: 'student' });
  assert.equal(ctx.app.state.users[leeId].teacherApproved, undefined);
  assert.deepEqual((await lee.me()).suggest, { show: true, viaFriends: true }, 'back to student: suggestions like a new student');
  // a teacher saved before approvals existed (no flag) counts as approved, on start and in a restore
  const waiting = await as(ctx, 8, { given_name: 'New' }, { role: 'teacher' });
  const backup = (await boss.get('/api/admin/backup')).data;
  const old = backup.users.find((u) => u.id === me.id);
  delete old.teacherApproved;
  assert.equal((await boss.post('/api/admin/restore', backup)).status, 200);
  assert.equal((await fake.me()).teacherPending, false);
  assert.equal((await waiting.me()).teacherPending, true, 'still waiting after a restore');
});

test('sign-up: picking "Teacher" says what a teacher account does and that an admin checks it first', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'terms.html'), 'utf8');
  const hint = html.slice(html.indexOf('value="teacher"'), html.indexOf('</fieldset>', html.indexOf('value="teacher"')));
  assert.match(hint, /lesson plans/);
  assert.match(hint, /admin checks each new teacher account first/);
  assert.match(html, /Teachers: the names of the classes you teach, and your lesson plans/, 'what teachers add');
  assert.match(html, /lesson plans are seen by the students who list that teacher[^<]*never who/, 'who sees a plan');
  assert.match(html, /teachers and staff follow the district's staff expectations/, 'not only the student code of conduct');
});

test('lesson plans reach: with one teacher of that last name, a student who calls the class by another of his classes doesn\'t see it and is pointed out', async () => {
  const ctx = await startApp({ mock });
  const t = await teacher(ctx, 5);
  const leo = await as(ctx, 1, { given_name: 'Leo' });
  await t.put('/api/classes', { yellow: { name: 'English 10' }, red: { name: 'English 11' } });
  await leo.put('/api/classes', { yellow: { name: 'English 11', teacher: 'Mx. Wienke' } }); // his English 11 is Red
  const r = (await t.get('/api/plans/reach')).data;
  assert.equal(r.classes.yellow.students, 0, 'English 11 is clearly not English 10, so Leo doesn\'t get those plans (N7)');
  assert.deepEqual(r.classes.yellow.namedDifferently, []);
  assert.deepEqual(r.classes.yellow.differentClass, [{ name: 'English 11', students: 1, yours: 'red' }], 'pointed out, with the color where it belongs');
  assert.deepEqual(r.classes.red.otherBlocks, [{ block: 'yellow', students: 1 }]);
});

test('lesson plans: a teacher can plan their advisory; their advisory students see it', async () => {
  const ctx = await startApp({ mock });
  const t = await teacher(ctx, 5);
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  const max = await as(ctx, 3, { given_name: 'Max' });
  await t.put('/api/classes', { red: { name: 'Machine Tool I' }, advisory: { name: 'Advisory' } });
  await kim.put('/api/classes', { advisory: { name: 'Advisory', teacher: 'Mr. Wienke', room: '119' } });
  await max.put('/api/classes', { advisory: { name: 'Advisory', teacher: 'Smith' } });
  // an advisory day (a weekday soon), and a regular day after it
  let day = cal.addDays(cal.schoolNow('America/Chicago').date, 1);
  while ([0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay())) day = cal.addDays(day, 1);
  let regular = cal.addDays(day, 1);
  while ([0, 6].includes(new Date(`${regular}T12:00:00Z`).getUTCDay())) regular = cal.addDays(regular, 1);
  assert.equal((await (await owner(ctx)).put('/api/admin/calendar', { anchorDate: day, anchorLetter: 'A', types: { [day]: 'advisory' } })).status, 200);
  const p = await t.put('/api/plans', { block: 'advisory', date: day, text: 'College application talk' });
  assert.equal(p.status, 200);
  assert.equal(p.data.block, 'advisory');
  assert.equal(p.data.meets, true, 'advisory meets on an advisory day');
  assert.equal((await t.put('/api/plans', { block: 'advisory', date: regular, text: 'No advisory today' })).data.meets, false, 'not on a regular day');
  assert.deepEqual((await kim.get('/api/plans')).data.map((x) => [x.block, x.text]), [['advisory', 'College application talk']]);
  assert.deepEqual((await max.get('/api/plans')).data, [], "another teacher's advisory");
  assert.ok((await kim.get('/api/me/calendar/items')).data.items.some((i) => i.kind === 'plan' && i.title === 'Plan · Advisory: College application talk'));
  assert.equal((await t.get('/api/plans/reach')).data.classes.advisory.students, 1);
  // only their own advisory
  const t2 = await teacher(ctx, 6, { family_name: 'Ortiz' });
  await t2.put('/api/classes', { red: { name: 'Art' } });
  assert.equal((await t2.put('/api/plans', { block: 'advisory', date: day, text: 'x' })).status, 400, 'no advisory class');
});

test('lesson plans: two teachers with one last name and an advisory each: a student only gets the plan when their teacher field says which', async () => {
  const ctx = await startApp({ mock });
  const jason = await teacher(ctx, 5); // Jason Wienke
  const amy = await teacher(ctx, 6, { given_name: 'Amy' }); // Amy Wienke
  await jason.put('/api/classes', { red: { name: 'Machine Tool I' }, advisory: { name: 'Advisory' } });
  await amy.put('/api/classes', { blue: { name: 'Art' }, advisory: { name: 'Advisory' } });
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  const lee = await as(ctx, 2, { given_name: 'Lee' });
  const max = await as(ctx, 3, { given_name: 'Max' });
  await kim.put('/api/classes', { advisory: { name: 'Advisory', teacher: 'Wienke' } }); // which Wienke?
  await lee.put('/api/classes', { advisory: { name: 'Advisory', teacher: 'Mr. Jason Wienke' } });
  await max.put('/api/classes', { advisory: { name: 'Advisory', teacher: 'Wienke, A.' } });
  let day = cal.addDays(cal.schoolNow('America/Chicago').date, 1);
  while ([0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay())) day = cal.addDays(day, 1);
  assert.equal((await (await owner(ctx)).put('/api/admin/calendar', { anchorDate: day, anchorLetter: 'A', types: { [day]: 'advisory' } })).status, 200);
  await jason.put('/api/plans', { block: 'advisory', date: day, text: 'Jason: college talk' });
  await amy.put('/api/plans', { block: 'advisory', date: day, text: 'Amy: field day forms' });
  assert.deepEqual((await kim.get('/api/plans')).data, [], "can't tell which Wienke: no one's plan");
  assert.deepEqual((await lee.get('/api/plans')).data.map((x) => x.text), ['Jason: college talk']);
  assert.deepEqual((await max.get('/api/plans')).data.map((x) => x.text), ['Amy: field day forms']);
  const ivy = await as(ctx, 4, { given_name: 'Ivy' });
  await ivy.put('/api/classes', { advisory: { name: 'Advisory', teacher: 'Wienke, Jason' } });
  assert.deepEqual((await ivy.get('/api/plans')).data.map((x) => x.text), ['Jason: college talk'], '"Wienke, Jason" counts too');
  assert.ok(!(await kim.get('/api/me/calendar/items')).data.items.some((i) => i.kind === 'plan'), 'nor on their calendar');
  const r = (await jason.get('/api/plans/reach')).data.classes.advisory;
  assert.equal(r.students, 2);
  assert.equal(r.unsure, 1, "counted as can't tell which teacher");
  // a color block where only one Wienke teaches that class still needs nothing more
  const zed = await as(ctx, 7, { given_name: 'Zed' });
  await zed.put('/api/classes', { red: { name: 'Machine Tool I', teacher: 'Wienke' } });
  assert.equal((await jason.get('/api/plans/reach')).data.classes.red.students, 1);
});

