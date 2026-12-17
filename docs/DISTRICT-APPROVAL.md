# Asking the district to approve MHS Today in Google Workspace

MHS Today is an independent student project. It is not run by the school or the district. This page
lists, in plain language, exactly what the project would ask the district's Google Workspace
administrator to allow, so the district can say yes, say no, or say yes to only part of it.

There are three parts. Only the first is needed for the site to work; the other two are optional and
can each be approved, limited or left off on their own.

| Part | Who | Needed? | Google permissions (scopes) |
| --- | --- | --- | --- |
| 1. Signing in | Everyone | Yes | `openid`, `email`, `profile` |
| 2. Google Tasks on Assignments | Students and teachers who choose to connect it | No (off today) | `https://www.googleapis.com/auth/tasks` |
| 3. Teachers' Connected apps | Approved teachers who choose to turn them on | No (off today) | Calendar, Tasks and Classroom scopes listed below |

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

When it is on, a student or teacher can press *Connect Google Tasks* on Assignments. Google then asks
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

## 3. Teachers' Connected apps (optional, off today)

### What teachers would get

**Today none of this is on.** The feature is switched off (`INTEGRATIONS_GOOGLE` is not set). While it
is off, MHS Today asks Google for no permissions and sends nothing to Google. Teachers see nothing about
it: the Google buttons on the lesson plans page (Send to Google Calendar, Add homework to Google Tasks,
Post to Classroom) and the Connected apps card on Profile stay hidden.

An approved teacher can turn on any of these three things, each on its own. Nobody is switched on
automatically, and students are never asked to connect anything under this part.

| Feature | What it does for a teacher |
| --- | --- |
| Google Calendar | Copies the teacher's own lesson plans onto a calendar called "MHS Today lesson plans" that MHS Today creates in their Google Calendar. |
| Google Tasks | Adds to-dos (for example "Grade quiz, Hour 2") to a task list called "MHS Today" in their own Google Tasks. |
| Google Classroom | Lists the Classroom courses the teacher teaches, lets them link a course to one of their classes, and posts an announcement or assignment they wrote on MHS Today. Posts made from the lesson plans page are always saved as drafts in Classroom; the teacher looks them over and publishes them in Classroom themselves. |

### Exactly what to ask for (the permissions, called scopes)

These are the only permissions MHS Today can ever request. Each is requested only when a teacher turns
on that feature, never together unless they turn on all three.

| Feature | Google permission (scope) | Why it is needed | What it can reach |
| --- | --- | --- | --- |
| Calendar | `https://www.googleapis.com/auth/calendar.app.created` | To make the lesson-plan calendar and add events to it. | Only calendars that MHS Today itself created. It cannot read, change or delete any of the teacher's other calendars or events. |
| Tasks | `https://www.googleapis.com/auth/tasks` | To add to-dos. Google has no narrower Tasks permission. | In practice MHS Today only creates and writes to its own "MHS Today" list; it never reads the teacher's other lists. The permission itself is wider than what the app does. |
| Classroom | `https://www.googleapis.com/auth/classroom.courses.readonly` | To show the courses the teacher teaches so they can pick one. | Course names and ids of courses the teacher teaches. |
| Classroom | `https://www.googleapis.com/auth/classroom.announcements` | To post an announcement the teacher wrote. | Announcements MHS Today creates. |
| Classroom | `https://www.googleapis.com/auth/classroom.coursework.students` | To post an assignment the teacher wrote. | Assignments MHS Today creates. MHS Today does not request student rosters, grades or submissions. |

None of the permissions include reading anyone's email, Drive files, contacts or student work.

### What data is touched

* Teacher side only: lesson plan text the teacher chooses to copy, to-dos the teacher sends, Classroom
  course names, and announcements/assignments the teacher writes.
* No student data is read from Google or sent to Google. Students' accounts, names, grades and
  submissions are never requested.
* The teacher's refresh token (the "keep me connected" key) is stored encrypted on the MHS Today server,
  is never shown in the browser and is never included in backups or data downloads.
* Every connect, disconnect and push to Google is recorded in the MHS Today audit log (what happened and
  when, not the plan text).

### Who can use it

Only teacher accounts that an MHS Today admin has approved. If an admin sets a teacher back to "waiting",
the teacher archives or deletes their account, the connection is cut and the token is revoked at Google.

### How the district can turn it on, limit it, or take it back

* **Allow or limit it:** in the Google Admin console, *Security > Access and data control > API controls*,
  mark MHS Today as trusted, or allow only some of the scopes above (for example Calendar only), or only
  for some organizational units (for example teachers).
* **Turn it on at MHS Today:** the owner sets `INTEGRATIONS_GOOGLE=on` and adds the redirect address
  `<site address>/api/integrations/google/callback` to the Google client. Until both happen, nothing runs.
* **Turn it off again:** remove the variable (or set anything other than `on`). Nothing is sent to Google
  from then on. Existing connections are kept dormant and can still be revoked.
* **Revoke access:** the district can remove MHS Today's access in the Admin console at any time, and
  each teacher can disconnect on their Profile page (this also revokes the token at Google) or at
  `myaccount.google.com/permissions`.

### Privacy statement (what we would tell teachers)

"Connected apps are optional. When you turn one on, MHS Today asks Google for only the permission that
feature needs. MHS Today uses it only to do what you ask (copy your lesson plans to a calendar, add your
to-dos, post to your Classroom course). It does not read your other Google data, and it does not use
student information from Google. You can disconnect at any time on your Profile page, and doing so tells
Google to cancel the permission. MHS Today is an independent student project and is not run by the
school or the district."
