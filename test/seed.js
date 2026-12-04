'use strict';
// The made-up school used by `npm run demo` (test/demo.js) and the accessibility sweep in test/e2e.js:
// one account per kind of person, plus groups, events, tests, plans, a waiting report and photo, day
// letters and days off. Everything goes through the real API with the mock Google; names are fake.
const { Client } = require('./helpers');

const addDays = (d, n) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const mondayOf = (d) => { const wd = new Date(`${d}T12:00:00Z`).getUTCDay(); return addDays(d, wd === 0 ? -6 : 1 - wd); };

// ---------------------------------------------------------------- the people (made-up names only)
const DOMAIN = 'school.test';
const person = (key, given, family, extra = {}) => ({ key, identity: { sub: `demo-${key}`, email: `${key}@${DOMAIN}`, email_verified: true, given_name: given, family_name: family, name: `${given} ${family}`, hd: DOMAIN }, ...extra });
const PEOPLE = Object.freeze([
  person('owner', 'Owner', 'One', { label: 'Owner (ADMIN_EMAILS: Audit log, Backup)' }),
  person('admin', 'Admin', 'One', { label: 'Admin (made one on the Admin page)' }),
  person('student', 'Student', 'One', { label: 'Student' }),
  person('verified', 'Student', 'Two', { label: 'Verified student (can post events)' }),
  person('leader', 'Leader', 'One', { label: 'Group leader (Chess Club)' }),
  person('newstudent', 'New', 'Student', { label: 'New student (hasn\'t accepted the terms: "Get set up")' }),
  person('teacher', 'Teacher', 'One', { label: 'Approved teacher, Chess Club advisor (lesson plans)' }),
  person('teacher2', 'Teacher', 'Two', { label: 'Approved teacher with no classes entered yet' }),
  person('pending', 'Teacher', 'Waiting', { label: 'Teacher waiting for approval' }),
  person('senior', 'Senior', 'One', { label: 'Senior archived after graduation' })
]);


// app: from createApp; base: where it listens; today: the school's date now; monday: the week to build
// around (Day A); graduate: run graduation (the after-graduation phase) instead of archiving Senior One.
async function seed({ app, mock, base, today, monday = mondayOf(today), graduate = false }) {
  const people = PEOPLE.map((p) => ({ ...p }));
  const byKey = Object.fromEntries(people.map((p) => [p.key, p]));
  // ---------------------------------------------------------------- seed through the real API
  const clients = {};
  const as = (key) => clients[key];
  const must = async (what, p) => {
    const r = await p;
    if (r.status >= 300) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
    return r.data;
  };
  for (const p of people) {
    const c = new Client(base);
    const role = ['teacher', 'teacher2', 'pending'].includes(p.key) ? 'teacher' : 'student';
    await c.signIn(mock, p.identity, null, { agree: p.key !== 'newstudent', role });
    clients[p.key] = c;
    p.id = (await c.me()).id;
  }
  const owner = as('owner');

  // school calendar: Monday is Day A; Wed advisory, Thu early release, Fri a custom schedule; a break next Mon-Tue
  const calendar = {
    anchorDate: monday, anchorLetter: 'A',
    customTypes: {
      'x-assembly': {
        label: 'Assembly',
        periods: [
          { label: 'Hour 1', hour: 1, start: '07:30', end: '08:20' }, { label: 'Hour 2', hour: 2, start: '08:25', end: '09:15' },
          { label: 'Assembly', start: '09:20', end: '10:20', info: 'Everyone in the gym' },
          { label: 'Hour 3', hour: 3, start: '10:25', end: '11:15' }, { label: 'Hour 4', hour: 4, start: '11:20', end: '12:50' },
          { label: 'Hour 5', hour: 5, start: '12:55', end: '13:50' }, { label: 'Hour 6', hour: 6, start: '13:55', end: '14:45' }
        ]
      }
    },
    types: { [addDays(monday, 2)]: 'advisory', [addDays(monday, 3)]: 'early_release', [addDays(monday, 4)]: 'x-assembly' },
    noSchool: { [addDays(monday, 7)]: 'Fall break', [addDays(monday, 8)]: 'Fall break', [addDays(monday, 18)]: 'Teacher in-service' }
  };
  await must('calendar', owner.put('/api/admin/calendar', calendar));
  await must('make admin', owner.put(`/api/admin/users/${byKey.admin.id}`, { admin: true }));
  await must('verify', owner.put(`/api/admin/users/${byKey.verified.id}`, { verified: true }));
  for (const k of ['teacher', 'teacher2']) await must('approve teacher', owner.put(`/api/admin/users/${k === 'teacher' ? byKey.teacher.id : byKey.teacher2.id}`, { teacherApproved: true }));

  // profiles and classes
  const grades = { student: 10, verified: 11, leader: 11, senior: 12 };
  for (const [k, grade] of Object.entries(grades)) await must('grade', as(k).put('/api/me', { grade }));
  const cls = (name, teacher, room, lunch) => ({ name, teacher, room, ...(lunch ? { lunch } : {}) });
  await must('classes', as('student').put('/api/classes', {
    yellow: cls('English 10', 'Mx. One', '110'), red: cls('Algebra II', 'Mr. Two', '204'), pink: cls('Chemistry', 'Dr. Three', '305'),
    green: cls('Spanish 2', 'Sra. Four', '118', 'A'), orange: cls('Health', 'Mr. Five', '120', 'A'), purple: cls('Art 1', 'Ms. Six', '140'),
    silver: cls('Phy Ed', 'Coach Seven', 'Gym'), blue: cls('US History', 'Mr. Eight', '212'), advisory: cls('Advisory', 'Mx. One', '110')
  }));
  await must('classes', as('verified').put('/api/classes', {
    yellow: cls('English 10', 'One', '110'), red: cls('Algebra II', 'Mr. Two', '204'), pink: cls('Physics', 'Dr. Nine', '301'),
    green: cls('Spanish 2', 'Sra. Four', '118', 'B'), orange: cls('Band', 'Mr. Ten', '150', 'B'), blue: cls('Biology', 'Teacher Two', '220')
  }));
  await must('classes', as('leader').put('/api/classes', {
    yellow: cls('English 11', 'Mx. One', '112'), red: cls('Geometry', 'Mr. Two', '206'), green: cls('Choir', 'Ms. Eleven', '160', 'C'), orange: cls('Health', 'Mr. Five', '120', 'C')
  }));
  await must('classes', as('senior').put('/api/classes', { yellow: cls('English 12', 'Mx. One', '114') }));
  // Teacher One teaches English 10 (Yellow) and English 11 (Red); Teacher Two hasn't entered classes yet.
  await must('teacher classes', as('teacher').put('/api/classes', { yellow: { name: 'English 10' }, red: { name: 'English 11' }, advisory: { name: 'Advisory' } }));

  // lesson plans for this week and next (Yellow); one for English 11.
  // Deliberate: day 1 (Tuesday, Day B) and day 9 (the next Day B) are days Yellow doesn't meet, so those
  // two English 10 plans are ones students never get. They keep that hidden-plan case in every demo and
  // in the accessibility sweep.
  const plans = [
    [0, 'yellow', 'Poetry unit: read pp. 40-52 and annotate two poems.'], [1, 'yellow', 'Quiz on figurative language (15 min), then group work.'],
    [2, 'yellow', 'Advisory day: shorter class. Finish poem analysis.'], [3, 'yellow', 'Early release: silent reading, bring your novel.'],
    [9, 'yellow', 'Start the short story unit.'], [1, 'red', 'Essay outline due at the start of class.']
  ];
  for (const [d, block, text] of plans) await must('plan', as('teacher').put('/api/plans', { block, date: addDays(monday, d), text }));

  // friends: Student One and Student Two
  const code = async (k) => (await as(k).me()).friendCode;
  await must('friend', as('student').post('/api/friends/request', { code: await code('verified') }));
  await must('friend', as('verified').post('/api/friends/request', { code: await code('student') }));

  // groups: Chess Club (approved, Teacher One advises, Student One is a member), Robotics (waiting for approval)
  const chess = (await must('group', as('leader').post('/api/groups', { name: 'Chess Club', kind: 'club', joinPolicy: 'open', description: 'Casual and tournament chess. Everyone welcome.' }))).id;
  await must('approve group', owner.put(`/api/admin/groups/${chess}`, { approved: true }));
  await must('join', as('student').post(`/api/groups/${chess}/join`));
  await must('invite advisor', as('leader').post(`/api/groups/${chess}/advisor-invites`, { id: byKey.teacher.id }));
  await must('accept advisor', as('teacher').post(`/api/groups/${chess}/advisor-invites/accept`));
  await must('group', as('verified').post('/api/groups', { name: 'Robotics', kind: 'club', joinPolicy: 'approval' }));

  // events: public (verified), private for friends, a group event with a time
  const future = (n) => addDays(today, n);
  await must('event', as('verified').post('/api/events', { title: 'Fall pep rally', date: future(2), time: '14:00', location: 'Main gym', visibility: 'public' }));
  await must('event', as('student').post('/api/events', { title: 'Study at the library', date: future(3), time: '15:30', visibility: 'private', invitees: [] }));
  await must('event', as('leader').post('/api/events', { title: 'Chess Club meeting', date: future(1), time: '15:00', location: 'Room 112', visibility: 'group', groupId: chess }));

  // tests and quizzes, a study session, a to-do
  await must('classwork', as('student').post('/api/classwork', { block: 'yellow', kind: 'quiz', title: 'Figurative language quiz', due: future(1) }));
  await must('classwork', as('verified').post('/api/classwork', { block: 'red', kind: 'test', title: 'Unit 3 test', due: future(4), notes: 'Sections 3.1-3.4' }));
  const study = await must('study', as('verified').post('/api/study', { block: 'red', title: 'Unit 3 review', date: future(3) }));
  await must('todo', as('student').post('/api/todos', { title: 'Permission slip', due: future(1) }));

  // waiting for an admin: a report (Review) and a profile photo
  await must('report', as('student').post('/api/reports', { kind: 'study', ref: { id: study.id } }));
  const jpeg = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(600, 7), Buffer.from([0xff, 0xd9])]).toString('base64')}`;
  await must('photo', as('verified').post('/api/me/photo', { image: jpeg }));

  // graduation: Senior One is archived (as graduation day does); the after-graduation preset runs the real thing
  if (graduate) {
    await must('graduation', owner.put('/api/admin/school', { graduation: addDays(monday, 9) }));
    app.runMaintenance();
  } else {
    const s = app.state.users[byKey.senior.id];
    s.archived = { at: Date.now(), deleteAfter: Date.now() + 90 * 86400e3 };
    for (const [h, sess] of Object.entries(app.state.sessions)) if (sess.userId === s.id) delete app.state.sessions[h];
    app.db.save();
  }
  app.flush();

  return { people, byKey, clients };
}

module.exports = { seed, PEOPLE, DOMAIN, addDays, mondayOf };
