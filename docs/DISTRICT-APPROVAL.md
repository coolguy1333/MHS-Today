# Asking the district to approve MHS Today in Google Workspace

MHS Today is an independent student project. It is not run by the school or the district. This page
lists, in plain language, exactly what the project would ask the district's Google Workspace
administrator to allow, so the district can say yes, say no, or say yes to only part of it.

There are three parts. Only the first is needed for the site to work; the other two are optional and
can each be approved, limited or left off on their own.

| Part | Who | Needed? | Google permissions (scopes) |
| --- | --- | --- | --- |
| 1. Signing in | Everyone | Yes | `openid`, `email`, `profile` |
| 2. Google Tasks on Assignments | Students who choose to connect it | No (off today) | `https://www.googleapis.com/auth/tasks` |
| 3. Connected apps: Google Calendar | Students and approved teachers who choose to turn it on | No (off today) | `https://www.googleapis.com/auth/calendar.app.created` |
| 3. Connected apps: Google Tasks | Approved teachers who choose to turn it on | No (off today) | `https://www.googleapis.com/auth/tasks` |

MHS Today does not use Google Classroom and never asks for any Classroom permission.

Everything is approved in the Google Admin console under *Security > Access and data control > API
controls > Manage third-party app access*, by adding MHS Today's OAuth client ID as a trusted app. The
district can limit any scope or organizational unit there, and remove access at any time.

## 1. Signing in (needed)

Everyone signs in with their school Google account. Sign-in asks Google only for `openid`, `email` and
`profile`: MHS Today gets the person's name, school email address and Google account ID, and nothing
else. It never sees the Google password, and it cannot read Gmail, Drive, Classroom, Calendar, contacts
or any other Google data. No Google token is kept after sign-in; the person gets an MHS Today session
cookie instead.

## 2. Google Tasks on Assignments (optional, off today)

Every student already has a built-in to-do list on the Assignments page that never touches Google. This
optional feature would also show a person's own Google Tasks there. It is switched off
(`GOOGLE_TASKS` is not set); while it is off, nobody is asked to connect anything.

When it is on, a student can press *Connect Google Tasks* on Assignments. Google then asks
them to allow `https://www.googleapis.com/auth/tasks`. Google has no narrower Tasks permission, so this
one lets MHS Today see and edit all of that person's own tasks. What MHS Today actually does with it:

* **Reads** the person's unfinished tasks from up to 10 of their task lists, to show them on Assignments.
  The tasks are fetched live each time and are not stored on the MHS Today server.
* **Adds** a task the person types, to the list they pick.
* **Checks off or un-checks** a task when the person does that on Assignments.
* Never deletes tasks or lists, never shares them with anyone else, and only ever touches the account of
  the person who connected it.

The refresh token (the "keep me connected" key) is stored encrypted on the server, never shown in the
browser, and never included in data downloads. The person can disconnect on Assignments at any time,
which also revokes the permission at Google.

## 3. Connected apps (optional, off today)

**Today none of this is on.** The feature is switched off (`INTEGRATIONS_GOOGLE` is not set). While it
is off, MHS Today asks Google for no permissions and sends nothing to Google. Nobody sees anything about
it: the Google buttons on the lesson plans page (Send to Google Calendar, Add homework to Google Tasks)
and the Connected apps card on Profile stay hidden.

When it is on, each person can turn these on, each on its own, from Profile. Nobody is switched on
automatically.

| Feature | Who | What it does |
| --- | --- | --- |
| Google Calendar | Students and approved teachers | Keeps a calendar called "MHS Today", which MHS Today creates in the person's Google Calendar, in step with MHS Today, both ways (below). |
| Google Tasks | Approved teachers | Adds to-dos (for example "Grade quiz, Hour 2") to a task list called "MHS Today" in their own Google Tasks. |

### Exactly what to ask for (the permissions, called scopes)

These are the only permissions MHS Today can ever request. Each is requested only when a person turns
on that feature, never together unless they turn on both.

| Feature | Google permission (scope) | Why it is needed | What it can reach |
| --- | --- | --- | --- |
| Calendar | `https://www.googleapis.com/auth/calendar.app.created` | To make the "MHS Today" calendar, keep its events up to date, and read back changes made on it. | Only the calendar MHS Today itself created. It cannot read, change or delete any of the person's other calendars or events. |
| Tasks (teachers) | `https://www.googleapis.com/auth/tasks` | To add to-dos. Google has no narrower Tasks permission. | In practice MHS Today only creates and writes to its own "MHS Today" list; it never reads the teacher's other lists. The permission itself is wider than what the app does. |

None of the permissions include reading anyone's email, Drive files, contacts, Classroom, other calendars
or student work.

### How the Google Calendar sync works

The "MHS Today" calendar holds what the person's MHS Today calendar already shows: tests and assignments
for their classes, their own to-dos with a due date, study sessions, events they made, joined or were
invited to, the school's public calendars they have on, and (teachers) their own lesson plans. It syncs
every 15 minutes and when they press *Sync now*.

* **Their own things can be changed from Google.** Moving, renaming or deleting their own one-time event,
  their own to-do, or a test or assignment they added changes it in MHS Today too. The change goes through
  the same checks as on the site (the word filter, date limits, who may change what) and is recorded in
  the activity log as coming from Google Calendar.
* **Everything else is put back.** A change in Google to a classmate's test, a teacher's lesson plan, a
  school calendar event, a repeating event, or a change MHS Today refuses, is undone at the next sync, so
  nobody's calendar shows wrong information and nobody can change someone else's things from Google.
* **New events.** A new event a student makes on the "MHS Today" calendar becomes a private MHS Today
  event that only they (and friends they invite) can see. A teacher's new event stays in Google only.

### What data is touched

* Calendar: the items listed above, for that one person, on the one calendar MHS Today made. Nothing is
  read from any other calendar.
* Tasks: only to-dos the teacher sends.
* The refresh token (the "keep me connected" key) is stored encrypted on the MHS Today server, is never
  shown in the browser and is never included in backups or data downloads.
* Every connect, disconnect and sync that changed something is recorded in the MHS Today activity log.

### Who can use it

Students, and teacher accounts that an MHS Today admin has approved. If an admin sets a teacher back to
"waiting", or a person's account is archived or deleted, the connection is cut and the token is revoked at
Google.

### How the district can turn it on, limit it, or take it back

* **Allow or limit it:** in the Google Admin console, *Security > Access and data control > API controls*,
  mark MHS Today as trusted, or allow only some of the scopes above (for example Calendar only), or only
  for some organizational units (for example teachers).
* **Turn it on at MHS Today:** the owner sets `INTEGRATIONS_GOOGLE=on` and adds the redirect address
  `<site address>/api/integrations/google/callback` to the Google client. Until both happen, nothing runs.
* **Turn it off again:** remove the variable (or set anything other than `on`). Nothing is sent to Google
  from then on. Existing connections are kept dormant and can still be revoked.
* **Revoke access:** the district can remove MHS Today's access in the Admin console at any time, and
  each person can disconnect on their Profile page (this also revokes the token at Google) or at
  `myaccount.google.com/permissions`.

### Privacy statement (what we would tell people)

"Connected apps are optional. When you turn one on, MHS Today asks Google for only the permission that
feature needs, and uses it only to keep your "MHS Today" calendar in step (or, for teachers, to add your
to-dos). It never reads your other calendars or any other Google data. You can disconnect at any time on
your Profile page, and doing so tells Google to cancel the permission. MHS Today is an independent student
project and is not run by the school or the district."
