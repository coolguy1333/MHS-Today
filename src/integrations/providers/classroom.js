'use strict';
// Google Classroom: list the courses the teacher teaches, map a course to one of their class sections
// (a color block), and post an announcement or an assignment to it. Posts are saved as DRAFTS in
// Classroom unless the teacher says publish, so nothing reaches students by accident. Only courses the
// teacher teaches can be mapped (checked against Google's list), student rosters and grades are never read.
const COURSE_ID = /^[A-Za-z0-9_-]{1,100}$/;

module.exports = function classroomProvider({ db, cal, today, bell, hasOwn, api, cleanText, checkWords, bad, HttpError }) {
  const mine = (conn) => {
    if (!conn.classroom || typeof conn.classroom !== 'object') conn.classroom = { map: {} };
    if (!conn.classroom.map) conn.classroom.map = {};
    return conn.classroom;
  };

  async function courses(ctx, user) {
    const r = await ctx.call(user, 'GET', `${api.CLASSROOM}/courses?teacherId=me&courseStates=ACTIVE&pageSize=50`);
    return ((r && r.courses) || []).filter((c) => c && typeof c.id === 'string' && COURSE_ID.test(c.id))
      .map((c) => ({ id: c.id, name: cleanText(c.name, 100) || '(no name)', section: cleanText(c.section, 100) })).slice(0, 50);
  }
  const blockOf = (user, block) => {
    if (typeof block !== 'string' || !bell.BLOCK_KEYS.includes(block) || !hasOwn(user.classes, block)) throw bad('Pick one of your classes');
    return block;
  };

  return {
    id: 'classroom',
    status: (user, conn) => {
      const map = (conn && conn.classroom && conn.classroom.map) || {};
      return { mapped: Object.entries(map).filter(([b]) => hasOwn(user.classes, b)).map(([block, m]) => ({ block, className: user.classes[block].name, courseId: m.courseId, courseName: m.name })) };
    },
    courses,
    // map (or, with courseId = null, unmap) a class to a Classroom course
    async map(ctx, user, conn, block, courseId) {
      const c = mine(conn);
      blockOf(user, block);
      if (courseId === null || courseId === '') { delete c.map[block]; db.save(); return { block, courseId: null }; }
      if (typeof courseId !== 'string' || !COURSE_ID.test(courseId)) throw bad('Pick one of your Classroom courses');
      const found = (await courses(ctx, user)).find((x) => x.id === courseId);
      if (!found) throw bad('Pick one of your Classroom courses');
      c.map[block] = { courseId, name: found.name };
      db.save();
      return { block, courseId, courseName: found.name };
    },
    // { block, kind: 'announcement'|'assignment', title (assignment), text, due?, publish? }
    async post(ctx, user, conn, body) {
      const c = mine(conn);
      const block = blockOf(user, body.block);
      const m = c.map[block];
      if (!m) throw bad('Link this class to a Classroom course first');
      const kind = body.kind === 'assignment' ? 'assignment' : body.kind === 'announcement' ? 'announcement' : null;
      if (!kind) throw bad('Choose announcement or assignment');
      const text = cleanText(body.text, 2000);
      const title = cleanText(body.title, 100);
      if (kind === 'announcement' && !text) throw bad('Write the announcement');
      if (kind === 'assignment' && !title) throw bad('Give the assignment a title');
      checkWords(text, title);
      const state = body.publish === true ? 'PUBLISHED' : 'DRAFT';
      const id = encodeURIComponent(m.courseId);
      if (kind === 'announcement') {
        const r = await ctx.call(user, 'POST', `${api.CLASSROOM}/courses/${id}/announcements`, { text, state }, { allowGone: true });
        if (r === null) { delete c.map[block]; db.save(); throw new HttpError(409, 'That Classroom course is gone. Link the class to a course again.'); }
        return { kind, state, id: r && r.id };
      }
      const work = { title, description: text || undefined, workType: 'ASSIGNMENT', state, maxPoints: undefined };
      if (body.due !== undefined && body.due !== null && body.due !== '') {
        if (typeof body.due !== 'string' || cal.parseDate(body.due) === null || body.due < today() || body.due > cal.addDays(today(), 732)) throw bad('Pick a due date from today on');
        const [year, month, day] = body.due.split('-').map(Number);
        work.dueDate = { year, month, day };
        work.dueTime = { hours: 23, minutes: 59 }; // Classroom wants both; this is UTC, so late on that day
      }
      const r = await ctx.call(user, 'POST', `${api.CLASSROOM}/courses/${id}/courseWork`, work, { allowGone: true });
      if (r === null) { delete c.map[block]; db.save(); throw new HttpError(409, 'That Classroom course is gone. Link the class to a course again.'); }
      return { kind, state, id: r && r.id };
    },
    disconnect(user, conn) { delete conn.classroom; }
  };
};
