'use strict';
// Google Tasks: adds to-dos (for a teacher: "Grade quiz, Hour 2", or a plan's homework as a reminder)
// to a task list called "MHS Today" in the teacher's own Google Tasks. Only that list is touched.
// An item can carry a `key` (for example "plan-<id>"): sending the same key again doesn't add it twice.
const MAX_ITEMS = 20;
const MAX_KEPT = 500;
const LIST_TITLE = 'MHS Today';

module.exports = function tasksProvider({ db, cal, today, api, cleanText, checkWords, bad }) {
  const mine = (conn) => {
    if (!conn.tasks || typeof conn.tasks !== 'object') conn.tasks = { listId: null, sent: {} };
    if (!conn.tasks.sent) conn.tasks.sent = {};
    return conn.tasks;
  };

  // [{ title, notes?, due?: 'YYYY-MM-DD', key? }] -> cleaned items (the word filter applies, like everywhere)
  function clean(items) {
    if (!Array.isArray(items) || !items.length) throw bad('Pick something to send');
    if (items.length > MAX_ITEMS) throw bad(`Send up to ${MAX_ITEMS} to-dos at a time`);
    return items.map((i) => {
      const it = i && typeof i === 'object' ? i : {};
      const title = cleanText(it.title, 200);
      if (!title) throw bad('Give every to-do a title');
      const notes = cleanText(it.notes, 1000);
      checkWords(title, notes);
      let due = null;
      if (it.due !== undefined && it.due !== null && it.due !== '') {
        if (typeof it.due !== 'string' || cal.parseDate(it.due) === null || it.due < cal.addDays(today(), -366) || it.due > cal.addDays(today(), 732)) throw bad('Pick a valid due date');
        due = it.due;
      }
      const key = typeof it.key === 'string' && /^[\w:-]{1,80}$/.test(it.key) ? it.key : null;
      return { title, notes, due, key };
    });
  }

  async function ensureList(ctx, user, t) {
    if (t.listId) return t.listId;
    const made = await ctx.call(user, 'POST', `${api.tasksApi}/users/@me/lists`, { title: LIST_TITLE });
    if (!made || typeof made.id !== 'string') throw ctx.unreachable();
    t.listId = made.id; t.sent = {};
    db.save();
    return t.listId;
  }

  return {
    id: 'tasks',
    status: (user, conn) => ({ listCreated: !!(conn && conn.tasks && conn.tasks.listId) }),
    clean,
    async push(ctx, user, conn, items) {
      const t = mine(conn);
      const list = clean(items);
      let listId = await ensureList(ctx, user, t);
      const out = { added: 0, skipped: 0 };
      for (const it of list) {
        if (it.key && t.sent[it.key]) { out.skipped++; continue; }
        const body = { title: it.title, notes: it.notes || undefined, due: it.due ? `${it.due}T00:00:00.000Z` : undefined };
        let r = await ctx.call(user, 'POST', `${api.tasksApi}/lists/${encodeURIComponent(listId)}/tasks`, body, { allowGone: true });
        if (r === null) { // the teacher deleted our list: make it again
          t.listId = null; listId = await ensureList(ctx, user, t);
          r = await ctx.call(user, 'POST', `${api.tasksApi}/lists/${encodeURIComponent(listId)}/tasks`, body);
        }
        if (it.key && r && typeof r.id === 'string') {
          t.sent[it.key] = r.id;
          const keys = Object.keys(t.sent);
          if (keys.length > MAX_KEPT) for (const k of keys.slice(0, keys.length - MAX_KEPT)) delete t.sent[k];
        }
        out.added++;
      }
      db.save();
      return out;
    },
    disconnect(user, conn) { delete conn.tasks; }
  };
};
