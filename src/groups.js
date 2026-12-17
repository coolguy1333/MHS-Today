'use strict';
// Groups (clubs, sports, student groups) and events.
//
// Groups: anyone can start one; it is listed only after an admin approves it. Its creator is a
// leader. Leaders edit the group, accept join requests, promote other leaders and post its events.
//
// Events are one of:
//   public   everyone (posting follows EVENT_POSTING; leaders of approved groups may post for their group)
//   group    only that group's members
//   private  only the person who made it and the friends they invited
// Any event can have a sign-up list (optionally limited). Everyone who can see the event sees how
// many signed up; organizers (the author, the group's leaders) and admins see who.
//
// Each group also has a board for its members: posts with replies (leaders can mark a post as an
// announcement, which notifies members) and polls (leaders ask, members vote once, may change it).
const KINDS = ['club', 'sport', 'group'];
const ROLE_ORDER = ['advisor', 'leader', 'member'];
const VISIBILITY = ['public', 'group', 'private'];
// What kind of event it is (a filter on the Events page). Group events default to their group's kind.
const CATEGORIES = ['school', 'sports', 'clubs', 'community', 'holidays'];
const KIND_CATEGORY = { club: 'clubs', sport: 'sports', group: 'clubs' };
const MAX_EVENT_DAYS = 31; // a multi-day event spans at most this many days
const EVENT_KEEP_DAYS = 60;   // events are removed this long after their date
const MAX_GROUPS = 500;
const MAX_MEMBERS = 1000;
const MAX_GROUP_LINKS = 10;
const MAX_INVITEES = 100;
const MAX_SIGNUP = 500;
const MAX_POSTS = 300;
const MAX_REPLIES = 100;
const MAX_POLLS = 50;

module.exports = function groups(app) {
  const {
    route, state, db, log, config, HttpError, bad, isAdmin, getUser, canPostEvents, cleanText, cleanUrl, randomId, limiter, clientIp,
    today, cal, isPlainObject, hasOwn, num, publicCard, confirmedFriends, checkWords, notify, reports, isTeacher, approvedTeacher
  } = app;
  if (!Array.isArray(state.groups)) state.groups = [];
  const isId = (v) => typeof v === 'string' && /^[0-9a-f]{16}$/.test(v);

  // ---------- groups ----------
  const findGroup = (id) => state.groups.find((g) => g.id === id) || null;
  // A teacher an admin set back to waiting for approval keeps their place in the group's list (so
  // approving them again restores it) but has no role in the meantime: no members, board, events or
  // notifications, and no say over the group.
  const onHold = (id) => { const u = getUser(id); return !!u && isTeacher(u) && !approvedTeacher(u); };
  const roleIn = (g, user) => (user && hasOwn(g.members, user.id) && !onHold(user.id) ? g.members[user.id] : null);
  // Roles: 'member', 'leader' (students who run it) and 'advisor' (a staff advisor: same powers as a
  // leader, but only admins can make or unmake one).
  const MANAGERS = ['leader', 'advisor'];
  const isLeader = (g, user) => MANAGERS.includes(roleIn(g, user));
  const canManage = (g, user) => isLeader(g, user) || isAdmin(user);
  const leaders = (g) => Object.keys(g.members).filter((id) => MANAGERS.includes(g.members[id]) && !onHold(id));
  // Teachers join only as advisors, when a group's leaders invite them (advisorInvites: teacher ids).
  const invitedTo = (g, user) => !!user && g.advisorInvites.includes(user.id);
  // Students see every approved group; a pending one only its members and admins. Teachers see only
  // the groups they advise or are invited to.
  const canSeeGroup = (g, user) => (g.approved && !isTeacher(user)) || !!roleIn(g, user) || isAdmin(user) || invitedTo(g, user);

  function cleanGroupFields(b, partial) {
    const out = {};
    if (!partial || b.name !== undefined) {
      out.name = cleanText(b.name, 60);
      if (!out.name) throw bad('Give the group a name');
    }
    if (!partial || b.kind !== undefined) {
      if (!KINDS.includes(b.kind)) throw bad('Pick club, sport or student group');
      out.kind = b.kind;
    }
    if (!partial || b.description !== undefined) out.description = cleanText(b.description, 600);
    // the staff advisor's name, shown on the group page (whether or not they use MHS Today)
    if (!partial || b.advisor !== undefined) out.advisor = cleanText(b.advisor, 60);
    if (!partial || b.joinPolicy !== undefined) {
      if (!['open', 'approval'].includes(b.joinPolicy)) throw bad('Pick who can join');
      out.joinPolicy = b.joinPolicy;
    }
    if (!partial || b.links !== undefined) {
      const links = b.links === undefined ? [] : b.links;
      if (!Array.isArray(links) || links.length > MAX_GROUP_LINKS) throw bad(`Add up to ${MAX_GROUP_LINKS} links`);
      out.links = links.map((l, i) => {
        const title = isPlainObject(l) ? cleanText(l.title, 60) : '';
        const url = isPlainObject(l) ? cleanUrl(l.url) : null;
        if (!title || !url) throw bad(`Link ${i + 1} needs a title and a web address starting with https://`);
        return { title, url };
      });
    }
    return out;
  }
  function nameTaken(name, exceptId) {
    const n = name.toLowerCase();
    return state.groups.some((g) => g.id !== exceptId && g.name.toLowerCase() === n);
  }

  function groupCard(g, user) {
    const role = roleIn(g, user);
    return {
      id: g.id, name: g.name, kind: g.kind, description: g.description, joinPolicy: g.joinPolicy, approved: g.approved, advisor: g.advisor || '',
      memberCount: Object.keys(g.members).length,
      myRole: role || (user && g.requests.includes(user.id) ? 'requested' : invitedTo(g, user) ? 'invited' : null)
    };
  }
  function groupDetail(g, user) {
    const manage = canManage(g, user);
    const seeMembers = !!roleIn(g, user) || isAdmin(user);
    return {
      ...groupCard(g, user), links: g.links, canManage: manage,
      members: seeMembers
        ? Object.entries(g.members).map(([id, role]) => (getUser(id) ? { ...publicCard(getUser(id)), role } : null)).filter(Boolean)
          .sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) || a.name.localeCompare(b.name))
        : null,
      requests: manage ? g.requests.map(getUser).filter(Boolean).map(publicCard) : null,
      advisorInvites: manage ? g.advisorInvites.map(getUser).filter(Boolean).map(publicCard) : null
    };
  }
  const groupOr404 = (id, user) => {
    const g = findGroup(id);
    if (!g || !canSeeGroup(g, user)) throw new HttpError(404, 'Group not found');
    return g;
  };
  function deleteGroup(g) {
    state.groups = state.groups.filter((x) => x !== g);
    state.events = state.events.filter((e) => e.groupId !== g.id);
  }

  route('GET', '/api/groups', { auth: 'user' }, ({ user }) => state.groups
    .filter((g) => canSeeGroup(g, user))
    .map((g) => groupCard(g, user))
    .sort((a, b) => a.name.localeCompare(b.name)));

  route('GET', '/api/groups/:id', { auth: 'user' }, ({ user, params }) => groupDetail(groupOr404(params.id, user), user));

  route('POST', '/api/groups', { auth: 'user' }, ({ user, body }) => {
    if (isTeacher(user)) throw new HttpError(403, 'Students start groups; their leaders can invite you as the advisor');
    const f = cleanGroupFields(body, false);
    checkWords(f.name, f.description, f.links.map((l) => l.title));
    if (nameTaken(f.name)) throw new HttpError(409, 'There is already a group with that name');
    if (state.groups.length >= MAX_GROUPS) throw bad('There are too many groups');
    if (!isAdmin(user) && !limiter.hit(`group:${user.id}`, 3, 86400e3)) throw new HttpError(429, 'You can start up to 3 groups a day');
    const g = { id: randomId(), ...f, approved: isAdmin(user), members: { [user.id]: 'leader' }, requests: [], advisorInvites: [], posts: [], polls: [], by: user.id, created: Date.now() };
    state.groups.push(g);
    log(`Group ${g.id} created by ${user.id}${g.approved ? '' : ' (waiting for approval)'}`);
    db.save();
    return groupDetail(g, user);
  });

  route('PUT', '/api/groups/:id', { auth: 'user' }, ({ user, params, body }) => {
    const g = groupOr404(params.id, user);
    if (!canManage(g, user)) throw new HttpError(403, 'Only leaders can change the group');
    const f = cleanGroupFields(body, true);
    checkWords(f.name, f.description, (f.links || []).map((l) => l.title));
    if (f.name && nameTaken(f.name, g.id)) throw new HttpError(409, 'There is already a group with that name');
    Object.assign(g, f);
    if (f.joinPolicy === 'open' && g.requests.length) {
      for (const id of g.requests) if (Object.keys(g.members).length < MAX_MEMBERS) g.members[id] = 'member';
      g.requests = [];
    }
    db.save();
    return groupDetail(g, user);
  });

  route('DELETE', '/api/groups/:id', { auth: 'user' }, ({ user, params }) => {
    const g = groupOr404(params.id, user);
    if (!canManage(g, user)) throw new HttpError(403, 'Only leaders can delete the group');
    deleteGroup(g);
    log(`Group ${g.id} deleted by ${user.id}`);
    db.save();
    return { ok: true };
  });

  route('POST', '/api/groups/:id/join', { auth: 'user' }, ({ user, params }) => {
    const g = groupOr404(params.id, user);
    if (isTeacher(user)) throw new HttpError(403, 'Teachers join a group when its leaders invite them as the advisor');
    if (!g.approved) throw bad('This group is waiting for an admin to approve it');
    if (!roleIn(g, user) && !g.requests.includes(user.id)) {
      if (Object.keys(g.members).length >= MAX_MEMBERS) throw bad('This group is full');
      if (g.joinPolicy === 'open') g.members[user.id] = 'member';
      else g.requests.push(user.id);
      db.save();
    }
    return groupDetail(g, user);
  });

  route('POST', '/api/groups/:id/leave', { auth: 'user' }, ({ user, params }) => {
    const g = groupOr404(params.id, user);
    g.requests = g.requests.filter((id) => id !== user.id);
    if (roleIn(g, user)) {
      const others = Object.keys(g.members).filter((id) => id !== user.id);
      if (isLeader(g, user) && others.length && leaders(g).length === 1) throw bad('Make someone else a leader before you leave');
      delete g.members[user.id];
      if (!others.length) { deleteGroup(g); log(`Group ${g.id} removed: its last member left`); }
    }
    db.save();
    return { ok: true };
  });

  // Leaders: accept a request (role 'member'), promote/demote ('leader'/'member'), or remove (role null).
  route('PUT', '/api/groups/:id/members/:uid', { auth: 'user' }, ({ user, params, body }) => {
    const g = groupOr404(params.id, user);
    if (!canManage(g, user)) throw new HttpError(403, 'Only leaders can manage members');
    const target = getUser(params.uid);
    const known = target && (hasOwn(g.members, target.id) || g.requests.includes(target.id));
    if (!known) throw new HttpError(404, 'Not a member and no request');
    if (body.role !== null && !['leader', 'member', 'advisor'].includes(body.role)) throw bad('Invalid role');
    if ((body.role === 'advisor' || g.members[target.id] === 'advisor') && body.role !== g.members[target.id] && !isAdmin(user)) {
      throw new HttpError(403, 'Only admins can make someone an advisor or change an advisor');
    }
    if (MANAGERS.includes(g.members[target.id]) && !MANAGERS.includes(body.role) && leaders(g).length === 1) throw bad('A group needs at least one leader');
    g.requests = g.requests.filter((id) => id !== target.id);
    if (body.role === null) delete g.members[target.id];
    else {
      if (!hasOwn(g.members, target.id) && Object.keys(g.members).length >= MAX_MEMBERS) throw bad('This group is full');
      g.members[target.id] = body.role;
    }
    db.save();
    return groupDetail(g, user);
  });

  // ---------- advisors: leaders invite a teacher; the teacher accepts (or declines) ----------
  // Teachers to invite, by name (leaders only; teachers are staff, so leaders may find them).
  route('GET', '/api/groups/:id/teachers', { auth: 'user' }, ({ user, params, url }) => {
    const g = groupOr404(params.id, user);
    if (!canManage(g, user)) throw new HttpError(403, 'Only leaders can invite an advisor');
    const q = cleanText(url.searchParams.get('q'), 60).toLowerCase();
    if (q.length < 2) return [];
    return Object.values(state.users)
      .filter((u) => approvedTeacher(u) && !u.archived && !hasOwn(g.members, u.id) && !g.advisorInvites.includes(u.id)
        && `${u.name} ${u.givenName} ${u.familyName}`.toLowerCase().includes(q))
      .slice(0, 10).map(publicCard);
  });
  route('POST', '/api/groups/:id/advisor-invites', { auth: 'user' }, ({ user, params, body }) => {
    const g = groupOr404(params.id, user);
    if (!canManage(g, user)) throw new HttpError(403, 'Only leaders can invite an advisor');
    const t = getUser(body.id);
    if (!t || !approvedTeacher(t) || t.archived) throw new HttpError(404, 'That teacher isn\'t on MHS Today');
    if (hasOwn(g.members, t.id)) throw bad(`${t.name} is already in the group`);
    if (!g.advisorInvites.includes(t.id)) {
      if (g.advisorInvites.length >= 20) throw bad('Too many invitations are waiting');
      // (inviting, taking back and inviting again must not become a way to ring a teacher's phone all day)
      if (!isAdmin(user) && !limiter.hit(`advisor-invite:${user.id}`, 10, 3600e3)) throw new HttpError(429, 'That is a lot of invitations. Try again in an hour.');
      g.advisorInvites.push(t.id);
      if (g.approved) notify([t.id], 'groups', { title: `${g.name} invited you`, body: 'Be the group\'s advisor on MHS Today.', url: '/groups.html' });
      db.save();
    }
    return groupDetail(g, user);
  });
  // Leaders take an invitation back; the teacher declines it.
  route('DELETE', '/api/groups/:id/advisor-invites/:uid', { auth: 'user' }, ({ user, params }) => {
    const g = groupOr404(params.id, user);
    if (!canManage(g, user) && user.id !== params.uid) throw new HttpError(403, 'Only leaders can take back an invitation');
    g.advisorInvites = g.advisorInvites.filter((id) => id !== params.uid);
    db.save();
    return { ok: true };
  });
  route('POST', '/api/groups/:id/advisor-invites/accept', { auth: 'user' }, ({ user, params }) => {
    const g = groupOr404(params.id, user);
    if (!invitedTo(g, user)) throw new HttpError(404, 'That invitation is gone');
    if (!approvedTeacher(user)) throw new HttpError(403, 'Your teacher account is waiting for an admin to approve it');
    if (Object.keys(g.members).length >= MAX_MEMBERS) throw bad('This group is full');
    g.advisorInvites = g.advisorInvites.filter((id) => id !== user.id);
    g.requests = g.requests.filter((id) => id !== user.id);
    g.members[user.id] = 'advisor';
    log(`${user.id} is now an advisor of group ${g.id}`);
    db.save();
    return groupDetail(g, user);
  });

  route('PUT', '/api/admin/groups/:id', { auth: 'admin' }, ({ user, params, body }) => {
    const g = findGroup(params.id);
    if (!g) throw new HttpError(404, 'Group not found');
    if (typeof body.approved !== 'boolean') throw bad('Invalid setting');
    g.approved = body.approved;
    log(`Group ${g.id} ${g.approved ? 'approved' : 'unapproved'} by admin ${user.id}`);
    db.save();
    return groupDetail(g, user);
  });

  // ---------- the board: posts, replies, polls ----------
  const card = (id) => (getUser(id) ? publicCard(getUser(id)) : { id: null, name: 'Former student', grade: null, avatar: null });
  const boardOr403 = (id, user) => {
    const g = groupOr404(id, user);
    if (!roleIn(g, user) && !isAdmin(user)) throw new HttpError(403, 'Join the group to see its board');
    return g;
  };
  const canRemove = (g, user, authorId) => authorId === user.id || canManage(g, user);
  // Reported things (three reports) are hidden from everyone but their author and admins.
  const shows = (kind, x, user) => reports.visible(kind, x.id, x.by, user);
  function boardView(g, user) {
    return {
      posts: g.posts.filter((p) => shows('post', p, user)).sort((a, b) => (b.announcement - a.announcement) || b.created - a.created).map((p) => ({
        id: p.id, text: p.text, announcement: p.announcement, created: p.created, by: card(p.by), canDelete: canRemove(g, user, p.by),
        mine: p.by === user.id, hidden: reports.hidden('post', p.id),
        replies: p.replies.filter((r) => shows('reply', r, user)).map((r) => ({
          id: r.id, text: r.text, created: r.created, by: card(r.by), canDelete: canRemove(g, user, r.by), mine: r.by === user.id, hidden: reports.hidden('reply', r.id)
        }))
      })),
      polls: g.polls.filter((p) => shows('poll', p, user)).sort((a, b) => b.created - a.created).map((p) => {
        const counts = p.options.map(() => 0);
        for (const v of Object.values(p.votes)) if (counts[v] !== undefined) counts[v]++;
        return {
          id: p.id, question: p.question, options: p.options, counts, closed: p.closed, created: p.created, by: card(p.by),
          myVote: hasOwn(p.votes, user.id) ? p.votes[user.id] : null, canManage: canManage(g, user), mine: p.by === user.id, hidden: reports.hidden('poll', p.id)
        };
      })
    };
  }
  const postText = (t) => {
    // each line is cleaned on its own so line breaks survive; at most one blank line in a row
    const lines = (typeof t === 'string' ? t.split(/\r?\n/) : []).map((l) => cleanText(l, 1000));
    const text = Array.from(lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()).slice(0, 1000).join('').trim();
    if (!text) throw bad('Write something first');
    checkWords(text);
    return text;
  };

  route('GET', '/api/groups/:id/board', { auth: 'user' }, ({ user, params }) => boardView(boardOr403(params.id, user), user));

  route('POST', '/api/groups/:id/posts', { auth: 'user' }, ({ user, params, body }) => {
    const g = boardOr403(params.id, user);
    const announcement = body.announcement === true;
    if (announcement && !canManage(g, user)) throw new HttpError(403, 'Only leaders can post announcements');
    const text = postText(body.text);
    if (!isAdmin(user) && !limiter.hit(`post:${user.id}`, 30, 3600e3)) throw new HttpError(429, 'Slow down a little');
    g.posts.push({ id: randomId(), by: user.id, text, announcement, created: Date.now(), replies: [] });
    if (g.posts.length > MAX_POSTS) { // drop the oldest ordinary post
      const i = g.posts.findIndex((p) => !p.announcement);
      g.posts.splice(i >= 0 ? i : 0, 1);
    }
    db.save();
    if (announcement) {
      notify(Object.keys(g.members).filter((id) => id !== user.id && !onHold(id)), 'groups',
        { title: `${g.name}: announcement`, body: text.slice(0, 180), url: `/group.html?id=${g.id}` });
    }
    return boardView(g, user);
  });
  route('POST', '/api/groups/:id/posts/:pid/replies', { auth: 'user' }, ({ user, params, body }) => {
    const g = boardOr403(params.id, user);
    const p = g.posts.find((x) => x.id === params.pid);
    if (!p) throw new HttpError(404, 'Post not found');
    if (p.replies.length >= MAX_REPLIES) throw bad('This post has too many replies');
    const text = postText(body.text);
    if (!isAdmin(user) && !limiter.hit(`post:${user.id}`, 30, 3600e3)) throw new HttpError(429, 'Slow down a little');
    p.replies.push({ id: randomId(), by: user.id, text, created: Date.now() });
    db.save();
    return boardView(g, user);
  });
  route('DELETE', '/api/groups/:id/posts/:pid', { auth: 'user' }, ({ user, params }) => {
    const g = boardOr403(params.id, user);
    const i = g.posts.findIndex((x) => x.id === params.pid);
    if (i < 0) throw new HttpError(404, 'Post not found');
    if (!canRemove(g, user, g.posts[i].by)) throw new HttpError(403, 'You can only delete your own posts');
    g.posts.splice(i, 1);
    db.save();
    return boardView(g, user);
  });
  route('DELETE', '/api/groups/:id/posts/:pid/replies/:rid', { auth: 'user' }, ({ user, params }) => {
    const g = boardOr403(params.id, user);
    const p = g.posts.find((x) => x.id === params.pid);
    const i = p ? p.replies.findIndex((r) => r.id === params.rid) : -1;
    if (i < 0) throw new HttpError(404, 'Reply not found');
    if (!canRemove(g, user, p.replies[i].by)) throw new HttpError(403, 'You can only delete your own replies');
    p.replies.splice(i, 1);
    db.save();
    return boardView(g, user);
  });

  route('POST', '/api/groups/:id/polls', { auth: 'user' }, ({ user, params, body }) => {
    const g = boardOr403(params.id, user);
    if (!canManage(g, user)) throw new HttpError(403, 'Only leaders can start polls');
    const question = cleanText(body.question, 200);
    if (!question) throw bad('Ask a question');
    const options = Array.isArray(body.options) ? [...new Set(body.options.map((o) => cleanText(o, 80)).filter(Boolean))] : [];
    if (options.length < 2 || options.length > 8) throw bad('Give 2 to 8 different choices');
    checkWords(question, options);
    if (g.polls.length >= MAX_POLLS) g.polls.shift();
    g.polls.push({ id: randomId(), by: user.id, question, options, votes: {}, closed: false, created: Date.now() });
    db.save();
    return boardView(g, user);
  });
  route('POST', '/api/groups/:id/polls/:pid/vote', { auth: 'user' }, ({ user, params, body }) => {
    const g = boardOr403(params.id, user);
    const p = g.polls.find((x) => x.id === params.pid);
    if (!p) throw new HttpError(404, 'Poll not found');
    if (p.closed) throw bad('This poll is closed');
    if (!Number.isInteger(body.choice) || body.choice < 0 || body.choice >= p.options.length) throw bad('Pick one of the choices');
    p.votes[user.id] = body.choice;
    db.save();
    return boardView(g, user);
  });
  route('PUT', '/api/groups/:id/polls/:pid', { auth: 'user' }, ({ user, params, body }) => {
    const g = boardOr403(params.id, user);
    const p = g.polls.find((x) => x.id === params.pid);
    if (!p) throw new HttpError(404, 'Poll not found');
    if (!canManage(g, user)) throw new HttpError(403, 'Only leaders can close polls');
    if (typeof body.closed !== 'boolean') throw bad('Invalid setting');
    p.closed = body.closed;
    db.save();
    return boardView(g, user);
  });
  route('DELETE', '/api/groups/:id/polls/:pid', { auth: 'user' }, ({ user, params }) => {
    const g = boardOr403(params.id, user);
    if (!canManage(g, user)) throw new HttpError(403, 'Only leaders can delete polls');
    g.polls = g.polls.filter((x) => x.id !== params.pid);
    db.save();
    return boardView(g, user);
  });

  // ---------- events ----------
  const organizers = (e) => {
    const g = e.groupId ? findGroup(e.groupId) : null;
    return new Set([e.by, ...(g ? leaders(g) : [])]);
  };
  const canEdit = (e, user) => !!user && (organizers(e).has(user.id) || isAdmin(user));
  function canSee(e, user) {
    if (e.visibility === 'public') return true;
    if (!user) return false;
    if (e.visibility === 'group') { const g = findGroup(e.groupId); return !!g && (!!roleIn(g, user) || isAdmin(user)); }
    return e.by === user.id || e.invitees.includes(user.id);
  }

  // Returns the cleaned event fields or throws 400. `daysBack` = how far in the past a date may be.
  // An event can have an end time, and end on a later day (endDate, null = same day).
  const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
  function cleanEventFields(b, daysBack = 7, fallbackCategory = 'school') {
    const title = cleanText(b.title, 120);
    if (!title) throw bad('Give the event a title');
    const date = typeof b.date === 'string' ? b.date : '';
    if (cal.parseDate(date) === null) throw bad('Pick a valid date');
    const t = today();
    if (date < cal.addDays(t, -daysBack) || date > cal.addDays(t, 365 * 3)) throw bad('That date is too far away');
    const time = typeof b.time === 'string' ? b.time : '';
    if (time && !TIME.test(time)) throw bad('Invalid time');
    let endDate = typeof b.endDate === 'string' && b.endDate ? b.endDate : null;
    if (endDate !== null) {
      if (cal.parseDate(endDate) === null) throw bad('Pick a valid end date');
      if (endDate < date) throw bad('The event can\'t end before it starts');
      if (endDate > cal.addDays(date, MAX_EVENT_DAYS - 1)) throw bad(`An event can last up to ${MAX_EVENT_DAYS} days`);
      if (endDate === date) endDate = null;
    }
    const endTime = typeof b.endTime === 'string' ? b.endTime : '';
    if (endTime && !TIME.test(endTime)) throw bad('Invalid end time');
    if (endTime && !time) throw bad('Add a start time to give the event an end time');
    if (endTime && !endDate && endTime <= time) throw bad('The end time must be after the start time');
    const category = CATEGORIES.includes(b.category) ? b.category : fallbackCategory;
    // repeating weekly (club meetings, practices): on these weekdays until a date, usually not on no-school days
    let repeat = null;
    if (b.repeat !== undefined && b.repeat !== null && b.repeat !== false) {
      if (!isPlainObject(b.repeat)) throw bad('Invalid repeat');
      const days = [...new Set((Array.isArray(b.repeat.days) ? b.repeat.days : []).map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
      if (!days.length) throw bad('Pick the days it repeats on');
      const until = typeof b.repeat.until === 'string' ? b.repeat.until : '';
      if (cal.parseDate(until) === null || until < date) throw bad('Pick when it stops repeating (on or after the first day)');
      if (until > cal.addDays(date, 366)) throw bad('A repeating event can go on for up to a year');
      if (endDate) throw bad('A repeating event can\'t also last several days');
      repeat = { days, until, skipNoSchool: b.repeat.skipNoSchool !== false };
    }
    return { title, date, time, endDate, endTime, repeat, category, location: cleanText(b.location, 120), description: cleanText(b.description, 500) };
  }
  // The dates an event happens on between `from` and `to` (a repeating one: each matching weekday).
  function occurrences(e, from, to) {
    if (!e.repeat) return e.date >= from && e.date <= to ? [e.date] : [];
    const out = [];
    const last = e.repeat.until < to ? e.repeat.until : to;
    for (let d = e.date > from ? e.date : from, n = 0; d <= last && n < 400; d = cal.addDays(d, 1), n++) {
      if (!e.repeat.days.includes(new Date(cal.parseDate(d)).getUTCDay())) continue;
      if (e.repeat.skipNoSchool && !cal.dayInfo(state.calendar, d).schoolDay) continue;
      out.push(d);
    }
    return out;
  }
  const nextOf = (e) => (e.repeat ? occurrences(e, today(), e.repeat.until)[0] || null : null);
  const lastDay = (e) => (e.repeat ? e.repeat.until : e.endDate || e.date);
  function cleanSignup(s) {
    if (s === undefined || s === null || s === false) return null;
    if (s === true) return { limit: 0, people: [] };
    if (!isPlainObject(s)) throw bad('Invalid sign-up list');
    const limit = s.limit === undefined || s.limit === null || s.limit === '' ? 0 : Number(s.limit);
    if (!Number.isInteger(limit) || limit < 0 || limit > MAX_SIGNUP) throw bad(`A sign-up limit is a number from 1 to ${MAX_SIGNUP} (or empty for no limit)`);
    return { limit, people: [] };
  }

  // in date order; a repeating event sorts by its next meeting. The key (and the next meeting, which
  // walks the calendar) is worked out once per event, not on every comparison.
  function inDateOrder(list) {
    return list.map((e) => { const next = nextOf(e); return { e, next, key: `${e.repeat ? next || e.repeat.until : e.date} ${e.time}` }; })
      .sort((a, b) => a.key.localeCompare(b.key));
  }
  function eventView(e, user, next = nextOf(e)) {
    const g = e.groupId ? findGroup(e.groupId) : null;
    const org = !!user && (organizers(e).has(user.id) || isAdmin(user));
    const author = getUser(e.by);
    return {
      id: e.id, title: e.title, date: e.date, time: e.time, endDate: e.endDate, endTime: e.endTime, category: e.category, location: e.location,
      repeat: e.repeat, next,
      description: e.description, visibility: e.visibility,
      group: g ? { id: g.id, name: g.name } : null,
      by: user ? (author ? author.name : 'Former student') : undefined,
      mine: canEdit(e, user), own: !!user && e.by === user.id, hidden: reports.hidden('event', e.id),
      invitees: org && e.visibility === 'private' ? e.invitees.map(getUser).filter(Boolean).map(publicCard) : undefined,
      signup: e.signup ? {
        limit: e.signup.limit, count: e.signup.people.length, me: !!user && e.signup.people.includes(user.id),
        people: org ? e.signup.people.map(getUser).filter(Boolean).map(publicCard) : undefined
      } : null
    };
  }

  // Everything the viewer may see; ?group=<id> for one group's calendar.
  route('GET', '/api/events', { auth: 'none' }, ({ req, user, url }) => {
    // the pages ask every few minutes; far more than that is a script. Signed out, a whole school can
    // share one address, so that limit is much higher.
    if (!(user ? limiter.hit(`events:${user.id}`, 60, 60e3) : limiter.hit(`events-ip:${clientIp(req)}`, 600, 60e3))) throw new HttpError(429, 'Slow down a little');
    const only = url.searchParams.get('group');
    return inDateOrder(state.events
      .filter((e) => canSee(e, user) && reports.visible('event', e.id, e.by, user) && (!only || e.groupId === only)
        && (!isTeacher(user) || (e.groupId && findGroup(e.groupId) && roleIn(findGroup(e.groupId), user))))) // teachers: their groups' events
      .map(({ e, next }) => eventView(e, user, next));
  });

  route('POST', '/api/events', { auth: 'user' }, ({ user, body }) => {
    const visibility = body.visibility === undefined ? 'public' : body.visibility;
    if (!VISIBILITY.includes(visibility)) throw bad('Pick who can see the event');
    let groupId = null;
    if (body.groupId !== undefined && body.groupId !== null && body.groupId !== '') {
      const g = findGroup(body.groupId);
      if (!g || !canManage(g, user)) throw new HttpError(403, 'Only leaders can add events for this group');
      if (visibility === 'public' && !g.approved) throw bad('A group needs an admin\'s approval before it can post public events');
      groupId = g.id;
    }
    if (visibility === 'group' && !groupId) throw bad('Pick a group');
    if (isTeacher(user) && !groupId) throw new HttpError(403, 'Teachers add events for the groups they advise');
    if (visibility === 'public' && !groupId && !canPostEvents(user)) {
      throw new HttpError(403, config.eventPosting === 'admins' ? 'Only admins can add events' : 'Only verified people can add events. Ask an admin to verify you.');
    }
    let invitees = [];
    if (visibility === 'private') {
      if (groupId) throw bad('A private event can\'t belong to a group');
      const list = body.invitees === undefined ? [] : body.invitees;
      if (!Array.isArray(list) || list.length > MAX_INVITEES) throw bad(`Invite up to ${MAX_INVITEES} friends`);
      const friends = new Set(confirmedFriends(user));
      invitees = [...new Set(list)];
      if (!invitees.every((id) => friends.has(id))) throw bad('You can only invite your friends');
    }
    const g = groupId ? findGroup(groupId) : null;
    const fields = cleanEventFields(body, 7, g ? KIND_CATEGORY[g.kind] : 'school');
    checkWords(fields.title, fields.description, fields.location);
    const signup = cleanSignup(body.signup);
    if (state.events.length >= config.maxEvents) throw bad('The events board is full');
    if (!isAdmin(user) && !limiter.hit(`event:${user.id}`, 10, 86400e3)) throw new HttpError(429, 'You can add up to 10 events a day');
    const ev = { id: randomId(), ...fields, by: user.id, created: Date.now(), visibility, groupId, invitees, signup };
    state.events.push(ev);
    db.save();
    return { id: ev.id };
  });

  // Change an event without deleting it (and losing its sign-ups): its organizers or an admin. Who
  // can see it (everyone, a group, invited friends) stays as it was; the sign-up list can get a new
  // limit (`signup: { limit }`), be added (`true`), or be removed (`null`).
  route('PUT', '/api/events/:id', { auth: 'user' }, ({ user, params, body }) => {
    const e = state.events.find((x) => x.id === params.id);
    if (!e || !canSee(e, user)) throw new HttpError(404, 'Event not found');
    if (!canEdit(e, user)) throw new HttpError(403, 'Only the organizers (or an admin) can change this event');
    // an event that began a while ago (a weekly meeting, a trip under way) keeps its first day
    const began = Math.round((cal.parseDate(today()) - cal.parseDate(e.date)) / 86400e3);
    const fields = cleanEventFields(body, Math.max(7, Number.isFinite(began) ? began : 7), e.category);
    checkWords(fields.title, fields.description, fields.location);
    // everything is checked before anything is changed
    let signup = e.signup;
    if (body.signup === null || body.signup === false) signup = null;
    else if (body.signup !== undefined) {
      const s = cleanSignup(body.signup);
      if (e.signup && s.limit && e.signup.people.length > s.limit) throw bad(`${e.signup.people.length} people already signed up, so the limit can't be lower than that`);
      signup = { limit: s.limit, people: e.signup ? e.signup.people : [] };
    }
    Object.assign(e, fields, { edited: Date.now(), signup });
    db.save();
    return eventView(e, user);
  });
  route('DELETE', '/api/events/:id', { auth: 'user' }, ({ user, params }) => {
    const i = state.events.findIndex((e) => e.id === params.id);
    if (i < 0) throw new HttpError(404, 'Event not found');
    if (!canEdit(state.events[i], user)) throw new HttpError(403, 'You can only delete your own events');
    state.events.splice(i, 1);
    db.save();
    return { ok: true };
  });

  route('POST', '/api/events/:id/signup', { auth: 'user' }, ({ user, params, body }) => {
    const e = state.events.find((x) => x.id === params.id);
    if (!e || !canSee(e, user)) throw new HttpError(404, 'Event not found');
    if (!e.signup) throw bad('This event has no sign-up list');
    if (typeof body.on !== 'boolean') throw bad('Invalid request');
    const has = e.signup.people.includes(user.id);
    if (body.on && !has) {
      if (e.signup.limit && e.signup.people.length >= e.signup.limit) throw new HttpError(409, 'This sign-up list is full');
      e.signup.people.push(user.id);
    } else if (!body.on && has) e.signup.people = e.signup.people.filter((id) => id !== user.id);
    db.save();
    return eventView(e, user);
  });

  // ---------- what can be reported ----------
  const groupLink = (g) => `/group.html?id=${g.id}`;
  const onBoard = (ref, user) => { // the group, if `user` can see its board
    const g = isId(ref.group) ? findGroup(ref.group) : null;
    return g && (roleIn(g, user) || isAdmin(user)) ? g : null;
  };
  reports.register('event', {
    locate(ref, user) {
      const e = state.events.find((x) => x.id === ref.id);
      return e && canSee(e, user) ? { id: e.id, ref: { id: e.id }, author: e.by, summary: [e.title, e.location, e.description].filter(Boolean).join(' · '), link: '/events.html' } : null;
    },
    remove(ref) { state.events = state.events.filter((e) => e.id !== ref.id); },
    exists: (ref) => state.events.some((e) => e.id === ref.id)
  });
  reports.register('post', {
    locate(ref, user) {
      const g = onBoard(ref, user);
      const p = g && g.posts.find((x) => x.id === ref.id);
      return p ? { id: p.id, ref: { group: g.id, id: p.id }, author: p.by, summary: `${g.name}: ${p.text}`, link: groupLink(g) } : null;
    },
    remove(ref) { const g = findGroup(ref.group); if (g) g.posts = g.posts.filter((p) => p.id !== ref.id); },
    exists: (ref) => { const g = findGroup(ref.group); return !!g && g.posts.some((p) => p.id === ref.id); }
  });
  const replyAt = (g, ref) => { const p = g && g.posts.find((x) => x.id === ref.post); return p ? [p, p.replies.find((r) => r.id === ref.id)] : [null, null]; };
  reports.register('reply', {
    locate(ref, user) {
      const g = onBoard(ref, user);
      const [, r] = replyAt(g, ref);
      return r ? { id: r.id, ref: { group: g.id, post: ref.post, id: r.id }, author: r.by, summary: `${g.name} (reply): ${r.text}`, link: groupLink(g) } : null;
    },
    remove(ref) { const [p] = replyAt(findGroup(ref.group), ref); if (p) p.replies = p.replies.filter((r) => r.id !== ref.id); },
    exists: (ref) => !!replyAt(findGroup(ref.group), ref)[1]
  });
  reports.register('poll', {
    locate(ref, user) {
      const g = onBoard(ref, user);
      const p = g && g.polls.find((x) => x.id === ref.id);
      return p ? { id: p.id, ref: { group: g.id, id: p.id }, author: p.by, summary: `${g.name} (poll): ${p.question} – ${p.options.join(' / ')}`, link: groupLink(g) } : null;
    },
    remove(ref) { const g = findGroup(ref.group); if (g) g.polls = g.polls.filter((p) => p.id !== ref.id); },
    exists: (ref) => { const g = findGroup(ref.group); return !!g && g.polls.some((p) => p.id === ref.id); }
  });

  // ---------- backup, cleanup ----------
  // Events for someone's calendar feed: theirs, ones they signed up for or were invited to, and their groups'.
  const mineForCalendar = (e, user) => e.by === user.id || e.invitees.includes(user.id) || (e.signup && e.signup.people.includes(user.id))
    || (e.groupId && !!findGroup(e.groupId) && !!roleIn(findGroup(e.groupId), user));
  return {
    // timed events and who to remind: the author, people signed up, people invited
    eventsForReminders: () => state.events.filter((e) => e.time && !reports.hidden('event', e.id)).flatMap((e) => (e.repeat ? occurrences(e, today(), today()) : [e.date]).map((d) => ({
      id: e.repeat ? `${e.id}-${d}` : e.id, date: d, time: e.time, title: e.title,
      people: [...new Set([e.by, ...e.invitees, ...(e.signup ? e.signup.people : [])].filter(Boolean))]
    }))),
    // the calendar feed: your events (made, invited, signed up, your groups'); `all`: every event you can see
    calendarItems: (user, { all = false } = {}) => state.events.filter((e) => canSee(e, user) && reports.visible('event', e.id, e.by, user) && (all ? !isTeacher(user) || (e.groupId && findGroup(e.groupId) && roleIn(findGroup(e.groupId), user)) : mineForCalendar(e, user))).flatMap((e) => {
      const g = e.groupId ? findGroup(e.groupId) : null;
      const item = (date, uid) => ({
        uid, kind: g ? 'group' : 'event', modified: e.edited || e.created, category: e.category, group: g ? g.name : null, mine: !!mineForCalendar(e, user), details: e.description,
        date, time: e.time || null, endDate: e.endDate, endTime: e.endTime, title: e.title, location: e.location,
        description: [g ? g.name : '', e.description].filter(Boolean).join(': ')
      });
      // each meeting of a repeating event is its own calendar entry (two weeks back, six months ahead)
      return e.repeat ? occurrences(e, cal.addDays(today(), -14), cal.addDays(today(), 180)).map((d) => item(d, `ev-${e.id}-${d}`)) : [item(e.date, `ev-${e.id}`)];
    }),
    // for a share link (src/shares.js): an approved group as a stranger may see it, when `user` leads or
    // advises it; and its public events, soonest first. Never its members.
    publicGroup(id, user) {
      const g = findGroup(id);
      return g && g.approved && canManage(g, user) && roleIn(g, user) ? { id: g.id, name: g.name, kind: g.kind, description: g.description, memberCount: Object.keys(g.members).length, links: g.links || [] } : null;
    },
    publicEvents: (groupId) => inDateOrder(state.events.filter((e) => (groupId ? e.groupId === groupId : true) && e.visibility === 'public' && (e.repeat ? e.repeat.until : e.endDate || e.date) >= cal.addDays(today(), -1) && reports.visible('event', e.id, e.by, null)))
      .slice(0, 300).map(({ e, next }) => ({ id: e.id, title: e.title, date: e.date, time: e.time, endDate: e.endDate, endTime: e.endTime, location: e.location, description: e.description, category: e.category, repeat: e.repeat, next, group: e.groupId && findGroup(e.groupId) ? findGroup(e.groupId).name : null })),
    status: () => ({ groups: state.groups.length, pendingGroups: state.groups.filter((g) => !g.approved).length }),
    // Download my data: my events, sign-ups and invitations, my groups and what I wrote or voted there
    userData: (user) => {
      const evt = (e) => ({ title: e.title, date: e.date, time: e.time || null });
      const mine = state.groups.filter((g) => hasOwn(g.members, user.id));
      return {
        eventsMade: state.events.filter((e) => e.by === user.id).map((e) => ({ ...evt(e), endDate: e.endDate || null, location: e.location || '', description: e.description || '', visibility: e.visibility })),
        eventSignUps: state.events.filter((e) => e.signup && e.signup.people.includes(user.id)).map(evt),
        eventInvitations: state.events.filter((e) => e.invitees.includes(user.id)).map(evt),
        groups: mine.map((g) => ({ name: g.name, role: g.members[user.id] })),
        groupPosts: state.groups.flatMap((g) => g.posts.filter((p) => p.by === user.id).map((p) => ({ group: g.name, text: p.text, created: p.created }))),
        groupReplies: state.groups.flatMap((g) => g.posts.flatMap((p) => p.replies.filter((r) => r.by === user.id).map((r) => ({ group: g.name, text: r.text, created: r.created })))),
        pollsMade: state.groups.flatMap((g) => g.polls.filter((p) => p.by === user.id).map((p) => ({ group: g.name, question: p.question, options: p.options }))),
        pollVotes: state.groups.flatMap((g) => g.polls.filter((p) => hasOwn(p.votes, user.id)).map((p) => ({ group: g.name, question: p.question, choice: p.options[p.votes[user.id]] !== undefined ? p.options[p.votes[user.id]] : p.votes[user.id] })))
      };
    },
    exportData: () => ({ groups: state.groups }),
    importData(data, users) {
      const out = [];
      for (const g of Array.isArray(data.groups) ? data.groups.slice(0, MAX_GROUPS) : []) {
        try {
          if (!isPlainObject(g) || !isId(g.id) || out.some((x) => x.id === g.id)) continue;
          const f = cleanGroupFields(g, false);
          if (out.some((x) => x.name.toLowerCase() === f.name.toLowerCase())) continue;
          const members = {};
          for (const [id, role] of Object.entries(isPlainObject(g.members) ? g.members : {})) {
            if (hasOwn(users, id) && ['leader', 'member', 'advisor'].includes(role)) members[id] = role;
          }
          const ids = Object.keys(members);
          if (!ids.length) continue;
          if (!ids.some((id) => MANAGERS.includes(members[id]))) members[ids[0]] = 'leader';
          const text = (t) => cleanText(t, 1000);
          const posts = (Array.isArray(g.posts) ? g.posts : []).filter((p) => isPlainObject(p) && isId(p.id) && text(p.text)).slice(-MAX_POSTS).map((p) => ({
            id: p.id, by: hasOwn(users, p.by) ? p.by : null, text: text(p.text), announcement: p.announcement === true, created: num(p.created),
            replies: (Array.isArray(p.replies) ? p.replies : []).filter((r) => isPlainObject(r) && isId(r.id) && text(r.text)).slice(-MAX_REPLIES)
              .map((r) => ({ id: r.id, by: hasOwn(users, r.by) ? r.by : null, text: text(r.text), created: num(r.created) }))
          }));
          const polls = (Array.isArray(g.polls) ? g.polls : []).filter((p) => isPlainObject(p) && isId(p.id) && Array.isArray(p.options)).slice(-MAX_POLLS).map((p) => {
            const options = p.options.map((o) => cleanText(o, 80)).filter(Boolean).slice(0, 8);
            const votes = {};
            for (const [id, v] of Object.entries(isPlainObject(p.votes) ? p.votes : {})) if (hasOwn(users, id) && Number.isInteger(v) && v >= 0 && v < options.length) votes[id] = v;
            return { id: p.id, by: hasOwn(users, p.by) ? p.by : null, question: cleanText(p.question, 200) || 'Poll', options, votes, closed: p.closed === true, created: num(p.created) };
          }).filter((p) => p.options.length >= 2);
          out.push({
            id: g.id, ...f, approved: g.approved === true, members,
            requests: Array.isArray(g.requests) ? [...new Set(g.requests.filter((id) => hasOwn(users, id) && !hasOwn(members, id)))] : [],
            advisorInvites: Array.isArray(g.advisorInvites) ? [...new Set(g.advisorInvites.filter((id) => hasOwn(users, id) && users[id].role === 'teacher' && !hasOwn(members, id)))].slice(0, 20) : [],
            posts, polls, by: hasOwn(users, g.by) ? g.by : null, created: num(g.created)
          });
        } catch { /* skip invalid groups */ }
      }
      state.groups = out;
      // events: validated like fresh input, against the restored people and groups
      const events = [];
      let dropped = 0;
      for (const e of Array.isArray(data.events) ? data.events.slice(0, config.maxEvents) : []) {
        try {
          if (!isPlainObject(e) || !isId(e.id)) throw bad('id');
          const visibility = VISIBILITY.includes(e.visibility) ? e.visibility : 'public';
          const g = e.groupId ? out.find((x) => x.id === e.groupId) : null;
          if (visibility === 'group' && !g) throw bad('group');
          const by = hasOwn(users, e.by) ? e.by : null;
          if (visibility === 'private' && !by) throw bad('author');
          const signup = isPlainObject(e.signup) ? cleanSignup({ limit: e.signup.limit }) : null;
          if (signup && Array.isArray(e.signup.people)) signup.people = [...new Set(e.signup.people.filter((id) => hasOwn(users, id)))];
          events.push({
            id: e.id, ...cleanEventFields(e, EVENT_KEEP_DAYS, g ? KIND_CATEGORY[g.kind] : 'school'), by, created: num(e.created), visibility, groupId: g ? g.id : null,
            invitees: visibility === 'private' && Array.isArray(e.invitees) ? [...new Set(e.invitees.filter((id) => hasOwn(users, id)))].slice(0, MAX_INVITEES) : [],
            signup
          });
        } catch { dropped++; }
      }
      state.events = events;
      return { events: events.length, droppedEvents: dropped };
    },
    maintain() {
      const cutoff = cal.addDays(today(), -EVENT_KEEP_DAYS);
      state.events = state.events.filter((e) => lastDay(e) >= cutoff);
    },
    forgetUser(id) {
      state.events = state.events.filter((e) => e.by !== id);
      for (const e of state.events) {
        e.invitees = e.invitees.filter((x) => x !== id);
        if (e.signup) e.signup.people = e.signup.people.filter((x) => x !== id);
      }
      for (const g of [...state.groups]) {
        g.requests = g.requests.filter((x) => x !== id);
        g.advisorInvites = g.advisorInvites.filter((x) => x !== id);
        g.posts = g.posts.filter((p) => p.by !== id);
        for (const p of g.posts) p.replies = p.replies.filter((r) => r.by !== id);
        for (const p of g.polls) delete p.votes[id];
        if (!hasOwn(g.members, id)) continue;
        delete g.members[id];
        const ids = Object.keys(g.members);
        if (!ids.length) deleteGroup(g);
        else if (!ids.some((x) => MANAGERS.includes(g.members[x]))) g.members[ids[0]] = 'leader';
      }
    },
    // Events saved before groups existed are public, with no group, invitees or sign-up list.
    upgrade() {
      for (const g of state.groups) {
        if (!Array.isArray(g.posts)) g.posts = [];
        if (!Array.isArray(g.polls)) g.polls = [];
        if (!Array.isArray(g.advisorInvites)) g.advisorInvites = [];
      }
      for (const e of state.events) {
        if (!VISIBILITY.includes(e.visibility)) e.visibility = 'public';
        if (e.groupId === undefined) e.groupId = null;
        if (!Array.isArray(e.invitees)) e.invitees = [];
        if (e.signup === undefined) e.signup = null;
        // added with end times and categories
        if (e.endDate === undefined) e.endDate = null;
        if (e.repeat === undefined) e.repeat = null;
        if (typeof e.endTime !== 'string') e.endTime = '';
        if (typeof e.location !== 'string') e.location = '';
        if (!CATEGORIES.includes(e.category)) { const g = e.groupId ? findGroup(e.groupId) : null; e.category = g ? KIND_CATEGORY[g.kind] : 'school'; }
      }
    }
  };
};
