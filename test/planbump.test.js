'use strict';
// The planner's Planbook-style moves on the server: a plan's title, "lock to this day" and "hide from
// students"; bumping a class or a whole day forward and back around locked plans, days off and exam
// days; clearing a day; dragging (move or copy, replace or bump); Undo; Recently deleted; search.
const test = require('node:test');
const assert = require('node:assert/strict');
const cal = require('../public/js/calendar.js');
const { startApp, closeAll, user } = require('./helpers');
const { startMockGoogle } = require('./mock-google');
const { events } = require('./icscheck');

let mock;
test.before(async () => { mock = await startMockGoogle(); });
test.after(async () => { await mock.close(); });
test.afterEach(closeAll);

async function as(ctx, n, extra, opts) {
  const c = ctx.client();
  assert.equal((await c.signIn(mock, user(n, extra), undefined, opts)).status, 302);
  return c;
}
// A school with a teacher (Red: English 10, Blue: English 11) and a student in both, and a calendar whose
// next Monday is Day A: Red meets Mon (A), Tue (B), Thu (D), Fri (A), next Mon (B), next Wed (D)…;
// Blue meets Tue (B), Wed (C), Thu (D), next Mon (B), next Tue (C)…
async function school(extraCal = {}) {
  const ctx = await startApp({ mock });
  const boss = await as(ctx, 99, { email: 'admin@school.test', given_name: 'Ada' });
  const t = await as(ctx, 5, { given_name: 'Jason', family_name: 'Wienke' }, { role: 'teacher' });
  assert.equal((await boss.put(`/api/admin/users/${(await t.me()).id}`, { teacherApproved: true })).status, 200);
  const kim = await as(ctx, 1, { given_name: 'Kim' });
  let mon = cal.addDays(cal.schoolNow('America/Chicago').date, 1);
  while (new Date(cal.parseDate(mon)).getUTCDay() !== 1) mon = cal.addDays(mon, 1);
  const day = (n) => cal.addDays(mon, n);
  const calendar = { anchorDate: mon, anchorLetter: 'A', ...(typeof extraCal === 'function' ? extraCal(day) : extraCal) };
  assert.equal((await boss.put('/api/admin/calendar', calendar)).status, 200);
  await t.put('/api/classes', { red: { name: 'English 10' }, blue: { name: 'English 11' } });
  await kim.put('/api/classes', { red: { name: 'English 10', teacher: 'Wienke' }, blue: { name: 'English 11', teacher: 'Wienke' } });
  const put = async (block, n, text, more = {}) => { const r = await t.put('/api/plans', { block, date: day(n), text, ...more }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
  const where = async (block = 'red') => (await t.get(`/api/plans?from=${day(-7)}&to=${day(60)}`)).data.filter((p) => p.block === block).map((p) => `${(cal.parseDate(p.date) - cal.parseDate(mon)) / 86400e3}:${p.text}`);
  return { ctx, boss, t, kim, day, put, where, calendar };
}

test('a plan has a title, can be locked to its day, and can be hidden from students', async () => {
  const { ctx, t, kim, boss, day, put } = await school();
  const p = await put('red', 0, 'Read chapters 4-5', { title: '  Winn-Dixie  read aloud ', locked: true, private: false });
  assert.deepEqual([p.title, p.locked, p.private], ['Winn-Dixie read aloud', true, false]);
  const seen = (await kim.get(`/api/plans?from=${day(0)}&to=${day(0)}`)).data;
  assert.equal(seen.length, 1);
  assert.equal(seen[0].title, 'Winn-Dixie read aloud');
  assert.equal('locked' in seen[0] || 'private' in seen[0], false, 'the flags are the teacher\'s business');
  // a title alone is a plan; the calendar entry leads with it
  await put('blue', 1, '', { title: 'Peer conferences' });
  const feeds = (await kim.post('/api/me/calendar')).data;
  const feed = () => fetch(feeds.parts.classes.url).then((r) => r.text()).then(events);
  assert.ok((await feed()).some((e) => /^Plan · English 11.*: Peer conferences$/.test(e.summary)));
  assert.match((await feed()).find((e) => /Winn-Dixie/.test(e.summary)).description, /Winn-Dixie read aloud\nRead chapters 4-5/);
  // hidden: only the teacher has it (list, calendar, and it can't be reported into view)
  const h = await put('red', 0, 'Read chapters 4-5', { private: true });
  assert.deepEqual([h.private, h.locked, h.title], [true, true, 'Winn-Dixie read aloud'], 'a field not sent keeps its value');
  assert.deepEqual((await kim.get(`/api/plans?from=${day(0)}&to=${day(0)}`)).data, []);
  assert.equal((await feed()).some((e) => /Winn-Dixie/.test(e.summary)), false);
  assert.equal((await kim.post('/api/reports', { kind: 'plan', ref: { id: h.id }, reason: 'spam' })).status, 404);
  assert.equal((await t.get(`/api/plans?from=${day(0)}&to=${day(0)}`)).data[0].private, true);
  // the word filter reads titles too; a backup keeps all three
  await boss.put('/api/admin/notices', { blockedWords: ['meanword'] });
  assert.equal((await t.put('/api/plans', { block: 'red', date: day(1), text: 'ok', title: 'a meanword title' })).status, 400);
  const backup = (await boss.get('/api/admin/backup')).data;
  assert.equal((await boss.post('/api/admin/restore', backup)).status, 200);
  const back = ctx.app.state.plans.find((x) => x.id === h.id);
  assert.deepEqual([back.title, back.locked, back.private], ['Winn-Dixie read aloud', true, true]);
});

test('bump one class forward: each plan goes to the class\'s next meeting, around a locked one; Undo puts it all back', async () => {
  const { t, day, put, where } = await school();
  await put('red', 0, 'L1'); await put('red', 1, 'L2'); await put('red', 3, 'Assembly', { locked: true }); await put('red', 4, 'L4');
  await put('blue', 1, 'B1');
  const before = await where();
  assert.deepEqual(before, ['0:L1', '1:L2', '3:Assembly', '4:L4']);
  const r = await t.post('/api/plans/bump', { date: day(0), block: 'red' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.moved, 3);
  assert.match(r.data.undo, /^English 10: plans from Mon, .* bumped forward$/);
  // Wed is Day C (Red doesn't meet), Thu holds the locked assembly: L2 goes to Fri, L4 to the next Monday
  assert.deepEqual(await where(), ['1:L1', '3:Assembly', '4:L2', '7:L4']);
  assert.deepEqual(await where('blue'), ['1:B1'], 'the other class is untouched');
  const u = (await t.post('/api/plans/undo')).data;
  assert.equal(u.undone, r.data.undo);
  assert.deepEqual(await where(), before);
  // the history goes on: every step before it can be taken back too, one at a time or several at once
  await t.post('/api/plans/bump', { date: day(0), block: 'red' });
  await put('blue', 2, 'B2');
  const steps = (await t.get('/api/plans/undo')).data.steps;
  assert.match(steps[0].label, /English 11, Wed, .*: plan edited/);
  assert.equal(steps[1].label, r.data.undo, 'newest first');
  assert.equal((await t.post('/api/plans/undo')).data.undone, steps[0].label);
  assert.deepEqual(await where('blue'), ['1:B1'], 'the edit after the bump is undone first');
  assert.deepEqual(await where(), ['1:L1', '3:Assembly', '4:L2', '7:L4']);
  assert.equal((await t.post('/api/plans/undo', { steps: 2 })).data.count, 2, 'the bump, and the plan written before it');
  assert.deepEqual(await where(), before);
  assert.deepEqual(await where('blue'), []);
  for (const bad of [{ date: 'soon' }, { date: day(0), block: 'green' }, { date: day(500) }]) assert.equal((await t.post('/api/plans/bump', bad)).status, 400, JSON.stringify(bad));
});

test('bump a whole day: only the classes that lost it move; a day got back pulls them in again', async () => {
  const { t, day, put, where } = await school();
  await put('red', 0, 'R1'); await put('red', 1, 'R2');
  await put('blue', 1, 'B1'); await put('blue', 2, 'B2');
  // Monday is lost: Red meets then, Blue doesn't
  let r = await t.post('/api/plans/bump', { date: day(0) });
  assert.equal(r.data.moved, 2);
  assert.match(r.data.undo, /^Plans from Mon/);
  assert.deepEqual(await where('red'), ['1:R1', '3:R2']);
  assert.deepEqual(await where('blue'), ['1:B1', '2:B2']);
  // Monday is back after all: its (now empty) slot closes up
  r = await t.post('/api/plans/bump', { date: day(0), dir: 'back' });
  assert.deepEqual(await where('red'), ['0:R1', '1:R2']);
  assert.deepEqual(await where('blue'), ['1:B1', '2:B2']);
  // one class back onto a day that still has a plan: refused, and why
  const no = await t.post('/api/plans/bump', { date: day(0), dir: 'back', block: 'red' });
  assert.equal(no.status, 400);
  assert.match(no.data.error, /still has a plan on that day/);
});

test('clear a day: its plans go to Recently deleted (locked ones stay); with "bump back" later plans close the gap', async () => {
  const { t, day, put, where } = await school();
  await put('red', 0, 'R1'); await put('red', 1, 'R2'); await put('red', 3, 'Field trip', { locked: true }); await put('red', 4, 'R4');
  await put('blue', 1, 'B1', { locked: true });
  let r = await t.post('/api/plans/clear-day', { date: day(1), bumpBack: true });
  assert.deepEqual([r.data.cleared, r.data.moved], [1, 1]);
  assert.deepEqual(await where(), ['0:R1', '1:R4', '3:Field trip'], 'R4 comes back one class day, past the locked trip');
  assert.deepEqual(await where('blue'), ['1:B1'], 'locked: not cleared');
  let trash = (await t.get('/api/plans/trash')).data;
  assert.deepEqual(trash.map((p) => [p.text, p.taken]), [['R2', true]]);
  // Undo: R2 is back and no longer "deleted"
  assert.equal((await t.post('/api/plans/undo')).status, 200);
  assert.deepEqual(await where(), ['0:R1', '1:R2', '3:Field trip', '4:R4']);
  assert.deepEqual((await t.get('/api/plans/trash')).data, []);
  // without bumping back, the rest stays put
  r = await t.post('/api/plans/clear-day', { date: day(0) });
  assert.deepEqual(await where(), ['1:R2', '3:Field trip', '4:R4']);
});

test('Recently deleted: a deleted plan can be put back for three days', async () => {
  const { ctx, t, kim, day, put, where } = await school();
  const p = await put('red', 0, 'Keep me', { title: 'Important', homework: 'p. 58' });
  assert.deepEqual((await t.put('/api/plans', { block: 'red', date: day(0), text: '', title: '', homework: '' })).data, { deleted: true });
  assert.deepEqual(await where(), []);
  let trash = (await t.get('/api/plans/trash')).data;
  assert.deepEqual(trash.map((x) => [x.title, x.text, x.homework, x.taken, x.hasClass]), [['Important', 'Keep me', 'p. 58', false, true]]);
  assert.equal((await kim.get('/api/plans/trash')).status, 403);
  // another plan took its place: say so instead of overwriting
  await put('red', 0, 'Newer');
  const clash = await t.post(`/api/plans/trash/${trash[0].id}/restore`);
  assert.equal(clash.status, 409);
  assert.match(clash.data.error, /has another plan on Mon/);
  await t.put('/api/plans', { block: 'red', date: day(0), text: '' });
  trash = (await t.get('/api/plans/trash')).data;
  assert.equal(trash.length, 2);
  const back = await t.post(`/api/plans/trash/${p.id}/restore`);
  assert.equal(back.status, 200, JSON.stringify(back.data));
  assert.deepEqual([back.data.title, back.data.text, back.data.homework], ['Important', 'Keep me', 'p. 58']);
  assert.deepEqual((await t.get('/api/plans/trash')).data.map((x) => x.text), ['Newer']);
  assert.equal((await t.post(`/api/plans/trash/${p.id}/restore`)).status, 404);
  // three days later it's gone for good
  const realNow = Date.now;
  const later = realNow() + 3 * 86400e3 + 60e3;
  Date.now = () => later;
  try { ctx.app.runMaintenance(); assert.equal(ctx.app.state.planTrash.length, 0); } finally { Date.now = realNow; }
});

test('dragging a plan: move or copy onto another day or class; replace what is there, or bump to make room', async () => {
  const { t, day, put, where } = await school();
  await put('red', 0, 'R1', { title: 'One', private: true }); await put('red', 1, 'R2'); await put('red', 3, 'R3');
  // copy Monday's Red plan to Blue on Tuesday: content only
  let r = await t.post('/api/plans/move', { from: { date: day(0), block: 'red' }, to: { date: day(1), block: 'blue' }, mode: 'copy' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.plan.block, r.data.plan.title, r.data.plan.text, r.data.plan.private, r.data.plan.className], ['blue', 'One', 'R1', true, 'English 11']);
  assert.deepEqual(await where(), ['0:R1', '1:R2', '3:R3']);
  // move Monday onto Tuesday and bump: R2 and R3 make room
  r = await t.post('/api/plans/move', { from: { date: day(0), block: 'red' }, to: { date: day(1), block: 'red' }, mode: 'move', bump: 'forward' });
  assert.deepEqual(await where(), ['1:R1', '3:R2', '4:R3']);
  assert.equal(r.data.plan.private, true, 'a moved plan keeps its flags');
  assert.match(r.data.undo, /English 10 plan moved to Tue/);
  await t.post('/api/plans/undo');
  assert.deepEqual(await where(), ['0:R1', '1:R2', '3:R3']);
  // move without bumping replaces; a locked target refuses
  await t.post('/api/plans/move', { from: { date: day(0), block: 'red' }, to: { date: day(1), block: 'red' }, mode: 'move' });
  assert.deepEqual(await where(), ['1:R1', '3:R3']);
  await put('red', 4, 'Locked', { locked: true });
  const no = await t.post('/api/plans/move', { from: { date: day(1), block: 'red' }, to: { date: day(4), block: 'red' }, mode: 'move' });
  assert.equal(no.status, 400);
  assert.match(no.data.error, /locked/);
  assert.deepEqual(await where(), ['1:R1', '3:R3', '4:Locked']);
  // back one day with "bump back": the later plans follow
  await t.put('/api/plans', { block: 'red', date: day(4), text: 'Locked', locked: false });
  r = await t.post('/api/plans/move', { from: { date: day(1), block: 'red' }, to: { date: day(0), block: 'red' }, mode: 'move', bump: 'back' });
  assert.deepEqual(await where(), ['0:R1', '1:R3', '3:Locked']);
  assert.equal((await t.post('/api/plans/move', { from: { date: day(0), block: 'red' }, to: { date: day(0), block: 'red' } })).status, 400);
  assert.equal((await t.post('/api/plans/move', { from: { date: day(2), block: 'red' }, to: { date: day(3), block: 'blue' } })).status, 404);
});

test('days off and exam days: a stranded plan is flagged, and a bump lands it on the next day the class really meets', async () => {
  const EXAM = { label: 'Exam day', lunches: {}, periods: [{ label: 'Blue exam', start: '07:30', end: '09:00', block: 'blue' }] };
  // Thursday (Day D) is an exam day for Blue only; Friday is off
  const { t, kim, boss, day, put, where, calendar } = await school((d) => ({ customTypes: { 'x-exam': EXAM }, types: { [d(3)]: 'x-exam' }, noSchool: { [d(4)]: 'Snow day' } }));
  await put('red', 1, 'R-Tue'); await put('red', 3, 'R-Thu'); await put('red', 4, 'R-Fri'); await put('blue', 3, 'Exam review');
  const mine = (await t.get(`/api/plans?from=${day(0)}&to=${day(10)}`)).data;
  assert.deepEqual(mine.filter((p) => p.block === 'red').map((p) => p.meets), [true, false, false], 'Red has no exam on Thursday and no school on Friday');
  assert.equal(mine.find((p) => p.block === 'blue').meets, true);
  assert.deepEqual((await kim.get(`/api/plans?from=${day(0)}&to=${day(10)}`)).data.map((p) => p.text).sort(), ['Exam review', 'R-Tue']);
  // bump Red from the exam day: both stranded plans go to real Red days (next week's Monday, Day A, and Tuesday, Day B:
  // the day off didn't use up a letter)
  const r = await t.post('/api/plans/bump', { date: day(3), block: 'red' });
  assert.equal(r.data.moved, 2);
  assert.deepEqual(await where(), ['1:R-Tue', '7:R-Thu', '8:R-Fri']);
  assert.deepEqual((await t.get(`/api/plans?from=${day(0)}&to=${day(10)}`)).data.filter((p) => p.block === 'red').map((p) => p.meets), [true, true, true]);
  // a day off added later strands a plan the same way; bumping the whole day moves just that class
  await boss.put('/api/admin/calendar', { ...calendar, noSchool: { ...calendar.noSchool, [day(1)]: 'Fog day' } });
  const whole = await t.post('/api/plans/bump', { date: day(1) });
  assert.equal(whole.status, 200, JSON.stringify(whole.data));
  assert.deepEqual(await where(), ['2:R-Tue', '8:R-Thu', '9:R-Fri'], 'Wednesday is Day B now; the plans behind it keep their order');
  assert.deepEqual(await where('blue'), ['3:Exam review']);
});

test('linked sections: a bump is "no new lesson that day", and back again', async () => {
  const { t, day, where } = await school();
  await t.put('/api/classes', { red: { name: 'Biology' }, pink: { name: 'Biology' } });
  assert.equal((await t.post('/api/plans/courses', { name: 'Biology', blocks: ['red', 'pink'] })).status, 200);
  for (const [n, text] of [[0, 'Cells'], [1, 'Mitosis'], [3, 'Lab']]) assert.equal((await t.put('/api/plans', { block: 'red', date: day(n), text })).status, 200);
  const lessons = async () => (await t.get(`/api/plans?from=${day(0)}&to=${day(14)}`)).data.filter((p) => p.block === 'red').map((p) => `${(cal.parseDate(p.date) - cal.parseDate(day(0))) / 86400e3}:${p.lesson || '-'}:${p.text}`);
  assert.deepEqual(await lessons(), ['0:1:Cells', '1:2:Mitosis', '3:3:Lab']);
  const r = await t.post('/api/plans/bump', { date: day(0), block: 'red' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(await lessons(), ['0:-:No new lesson today', '1:1:Cells', '3:2:Mitosis', '4:3:Lab']);
  assert.equal((await t.post('/api/plans/bump', { date: day(0), block: 'red', dir: 'back' })).status, 200);
  assert.deepEqual(await lessons(), ['0:1:Cells', '1:2:Mitosis', '3:3:Lab']);
  assert.ok(await where());
});

test('search finds a teacher\'s own plans by any of their words', async () => {
  const { t, kim, put } = await school();
  await put('red', 0, 'Mini-lesson on character traits', { title: 'Winn-Dixie, ch. 4-5' });
  await put('red', 1, 'Fractions on a number line', { homework: 'workbook p. 58' });
  await put('blue', 1, 'Character maps', { agenda: ['Warm-up', 'Partner talk'] });
  const find = async (q) => (await t.get(`/api/plans/search?q=${encodeURIComponent(q)}`)).data;
  assert.deepEqual((await find('character')).plans.map((p) => p.block), ['red', 'blue']);
  assert.deepEqual((await find('WORKBOOK 58')).plans.map((p) => p.text), ['Fractions on a number line']);
  assert.deepEqual((await find('partner talk')).plans.map((p) => p.text), ['Character maps']);
  assert.deepEqual((await find('winn')).total, 1);
  assert.deepEqual((await find('photosynthesis')).plans, []);
  assert.equal((await t.get('/api/plans/search?q=ab')).status, 400);
  assert.equal((await kim.get('/api/plans/search?q=character')).status, 403);
});

test('undo history: typing in one plan is one step, and the history (and Recently deleted) survive a restart', async () => {
  const { ctx, t, day, put, where } = await school();
  await put('red', 0, 'D'); await put('red', 0, 'Dr'); await put('red', 0, 'Draft');
  await put('red', 1, 'Next');
  await t.put('/api/plans', { block: 'red', date: day(1), text: '' }); // deleted: in Recently deleted
  const steps = (await t.get('/api/plans/undo')).data.steps;
  assert.equal(steps.length, 2, 'three saves of one plan are one step; the other plan (written, then deleted) another');
  await ctx.app.close();
  const { openDb } = require('../src/db');
  const db = openDb(ctx.dataDir);
  assert.equal(db.state.planUndo.length, 2, 'the history is in the saved file');
  assert.equal(db.state.planTrash.length, 1, 'and so are deleted plans');
  db.close && db.close();
});

test('undo history: undoing a deletion empties it from Recently deleted; nothing to undo is a 409', async () => {
  const { t, day, put, where } = await school();
  assert.equal((await t.post('/api/plans/undo')).status, 409);
  await put('red', 0, 'Keep me');
  await t.post('/api/plans/clear-day', { date: day(0), bumpBack: false });
  assert.deepEqual(await where(), []);
  assert.equal((await t.get('/api/plans/trash')).data.length, 1);
  await t.post('/api/plans/undo');
  assert.deepEqual(await where(), ['0:Keep me']);
  assert.equal((await t.get('/api/plans/trash')).data.length, 0);
  await t.post('/api/plans/undo');
  assert.deepEqual(await where(), []);
  assert.equal((await t.post('/api/plans/undo')).status, 409);
});

test('a teacher\'s own day off: plans bump past it, students get nothing for it, and it can be taken back', async () => {
  const { t, kim, day, put, where } = await school();
  await put('red', 0, 'L1'); await put('red', 1, 'L2');
  // Tuesday off with a sub: its plan goes to Thursday (Wed is Day C), and later bumps skip Tuesday
  const r = await t.put('/api/plans/days-off', { date: day(1), label: 'Sub day', bump: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.day, { date: day(1), label: 'Sub day' });
  assert.equal(r.data.moved, 1);
  assert.deepEqual(await where(), ['0:L1', '3:L2']);
  assert.deepEqual((await t.get('/api/plans/days-off')).data, [{ date: day(1), label: 'Sub day' }]);
  await t.post('/api/plans/bump', { date: day(0), block: 'red' });
  assert.deepEqual(await where(), ['3:L1', '4:L2'], 'the bump went around the day off');
  // a plan written on the day off anyway is the teacher's own: students don't get it
  await put('red', 1, 'Notes for the sub');
  const seen = (await kim.get(`/api/plans?from=${day(0)}&to=${day(5)}`)).data.map((p) => p.text);
  assert.deepEqual(seen.sort(), ['L1', 'L2']);
  await t.put('/api/plans', { block: 'red', date: day(1), text: '' });
  // back after all: the day is a class day again and the plans come back one class day
  const back = await t.post('/api/plans/days-off/remove', { date: day(1), pull: true });
  assert.equal(back.status, 200, JSON.stringify(back.data));
  assert.deepEqual(await where(), ['1:L1', '3:L2']);
  assert.deepEqual((await t.get('/api/plans/days-off')).data, []);
  // and Undo takes that back too, day off included
  await t.post('/api/plans/undo');
  assert.deepEqual((await t.get('/api/plans/days-off')).data, [{ date: day(1), label: 'Sub day' }]);
  assert.deepEqual(await where(), ['3:L1', '4:L2']);
  assert.equal((await t.post('/api/plans/days-off/remove', { date: day(2) })).status, 404);
  assert.equal((await kim.put('/api/plans/days-off', { date: day(1) })).status, 403);
});

test('bump from a day whose own plan is locked: nothing moves (no empty day is left behind)', async () => {
  const { t, day, put, where } = await school();
  await put('red', 0, 'Assembly', { locked: true }); await put('red', 1, 'L2'); await put('red', 3, 'L3');
  await put('blue', 0, 'B0'); await put('blue', 1, 'B1');
  const before = await where();
  const one = await t.post('/api/plans/bump', { date: day(0), block: 'red' });
  assert.equal(one.status, 400);
  assert.match(one.data.error, /locked to that day, so there is nothing to bump/);
  assert.deepEqual(await where(), before);
  // the whole day: the locked class stays as it is, the others are bumped
  const all = await t.post('/api/plans/bump', { date: day(0) });
  assert.equal(all.status, 200, JSON.stringify(all.data));
  assert.deepEqual(await where(), before, 'English 11 (red) is untouched');
  assert.notDeepEqual(await where('blue'), ['0:B0', '1:B1'], 'the other class moved');
});
