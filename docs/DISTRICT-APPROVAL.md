# Asking the district to approve MHS Today in Google Workspace

MHS Today is an independent student project. It is not run by the school or the district. This page
is written for the district's technology and student-privacy reviewers. It says, in plain language,
what the project asks the district to allow, what information the site keeps, who can see it, and what
the district can control, so the district can say yes, say no, or say yes to only part of it.

Lines marked **[Owner to fill in]** are facts only the person who runs the site can supply. They are
listed again in [the last section](#before-sending-what-the-owner-still-has-to-fill-in). Nothing on
this page is a legal promise unless the owner and the district put it in writing.

## At a glance

**What is asked:** let students and staff sign in to MHS Today with their school Google account.
Two optional Google connections exist; both are switched off and can be decided later or never.

| Part | Who | Needed? | Google permissions (scopes) |
| --- | --- | --- | --- |
| 1. Signing in | Everyone | Yes | `openid`, `email`, `profile` |
| 2. Google Tasks on Assignments | Students who choose to connect it | No (off today) | `https://www.googleapis.com/auth/tasks` |
| 3. Connected apps: Google Calendar | Students and approved teachers who choose to turn it on | No (off today) | `https://www.googleapis.com/auth/calendar.app.created` |
| 3. Connected apps: Google Tasks | Approved teachers who choose to turn it on | No (off today) | `https://www.googleapis.com/auth/tasks` |

MHS Today does not use Google Classroom and never asks for any Classroom permission. It cannot read
Gmail, Drive, contacts or a person's other calendars.

Five facts:

* **Information kept:** name and school email from Google, plus what people type in themselves
  (classes, to-dos, events, posts). No grades, attendance, discipline, student ID numbers, home
  addresses or phone numbers, and no connection to Infinite Campus or any other school system.
* **Where:** on MHS Today's own server, not the school's. **[Owner to fill in: hosting provider or
  location, and who has access to the server.]**
* **Who can see everything:** the site's admins and owners. **[Owner to fill in: how many, and whether
  they are students or adults.]** See [Who can see what](#who-can-see-what).
* **Money and tracking:** free, no ads, nothing sold, no analytics or trackers.
* **Leaving:** anyone can download their data and delete their account at any time; seniors are
  removed 90 days after graduation.

## Who runs it and who to contact

* MHS Today is made and run by students. It is not run by, part of, or endorsed by Mukwonago High
  School or the Mukwonago Area School District, and every page of the site says so. Approving it in
  the Google Admin console lets people sign in; it does not make it a district service.
* Contact for school and district staff: `contact@mhstoday.com`.
* **[Owner to fill in: the name of the person responsible, whether an adult (parent, guardian or
  staff sponsor) stands behind the project, who would sign an agreement if the district asks for one,
  and how fast the contact address is answered.]**
* Privacy & Terms, as every user sees and agrees to them: the `/terms.html` page of the site
  ([source](../public/terms.html)).

## What the site does

Personal tools:

* Today's bell schedule with a live countdown, day letters (A/B/C/D), days off, the lunch menu.
* A person's own classes, typed in by them (or pasted from their own Infinite Campus schedule; the site
  never connects to Infinite Campus).
* A private to-do list, a calendar, and optional reminders.

Features where students see each other's content:

* **Friends:** two students who both agree can see each other's classes and lunch. Each person chooses
  what friends see, or turns sharing off.
* **Groups (clubs):** a group appears only after an admin approves it. Members can post on the group's
  board, reply, and vote in polls.
* **Events:** school-wide events can be posted only by admins and people an admin has verified. Anyone
  can make a private event and invite friends.
* **Tests and assignments, study sessions:** a student can post a test date or a study session for a
  class; classmates who list the same class see it.
* **Profile:** a display name (first name and last initial by default), an avatar, and optionally
  grade, pronouns, a short bio, interests and a photo. A photo is shown only after an admin approves it.

There is no private one-to-one messaging anywhere on the site.

Teachers: enter the classes they teach, write lesson plans that their own students see, and advise
groups that invite them. A teacher account does nothing until an admin approves it. Teachers have no
friends list and cannot be added as a friend.

## What information is kept

| Information | Where it comes from | Who can see it |
| --- | --- | --- |
| Full name, school email address, Google account ID | Google, at sign-in | Admins (name and email). Other people see only the display name. |
| Display name, grade, avatar, approved photo | The person | Any signed-in person |
| Pronouns, bio, interests (all optional) | The person | Their friends, and admins |
| Classes: name, teacher, room, lunch | The person | Friends, as far as the person allows. Teachers see only how many students list their class, never who. |
| Friends and sharing choices | The person | The person. Admins see a count. |
| To-dos | The person | The person only (owners could read them in a backup, see below) |
| Events, sign-ups, group posts, replies, poll votes, tests and assignments, study sessions | The person | Whoever the item is for (everyone, a group, invited friends, classmates), and admins |
| Lesson plans (teachers) | The teacher | Students who list that teacher's class |
| Feedback sent to the site, and reports of a post or person | The person | Admins |
| Date of first sign-in, last sign-in, last time seen | The site | Admins |
| Notification settings and the browser's notification address | The person's device | Nobody |
| The record of activity (next section) | The site | Owners only |

Not collected: grades, attendance, discipline, student ID numbers, date of birth, home address,
phone number, location, payment details, or anything from Infinite Campus or another school system.

Cookies: one sign-in cookie (kept 60 days, cannot be read by scripts), and one short-lived cookie
during sign-in. No advertising or tracking cookies. The pages load nothing from any other website:
no outside fonts, scripts or analytics.

### The record of activity

The site keeps a record of sign-ins and of every change made on the site: who did it, when, from
which network address, and what was sent (for example the text of a post), up to 2,000 characters per
entry. To-dos and photos are left out. Only the owners can read it. Admin and owner actions are
recorded too, including downloading a backup or this record. It exists so that a bullying or safety
concern can be looked into.

## Who can see what

* **Other students:** see what the table above says, and nothing else. Name search shows display name,
  grade and avatar, and a person can turn that off.
* **Teachers:** see their own classes and plans, and the boards of groups they advise. They do not see
  student accounts.
* **Admins:** can see every account's name and email, profile, sign-in dates, any group's board and
  members, posted events, reports and feedback, and photos waiting for approval. They can remove posts
  and limit or remove accounts. They cannot see other people's to-dos or private events.
* **Owners** (the admins named in the server's settings): everything admins can, plus the record of
  activity and a full backup of the site's data. A backup contains everything in the table above.
* **Anyone on the internet, without signing in:** school-wide events (the poster's name is hidden),
  the bell schedule and lunch menu, and pages someone chose to share by link (below).
* **[Owner to fill in: who the admins and owners are today (how many, students or adults), and how
  they are chosen and removed. If the district wants a staff member to have an owner account for
  oversight, say whether that is offered.]**

Links people can choose to make: a private calendar link (so a phone's calendar app can show their
MHS Today calendar) and, for teachers unless an admin allows more, a read-only public link to their
lesson plans, schedule or a group they advise. Anyone who has such a link can open it; the person can
turn it off at any time, and admins can turn any link off. Students are never named in full on a
public link.

## Keeping students safe

* **Word filter:** posts, names and profile text are checked against a list of blocked words, which
  admins can extend. It catches common profanity and slurs. It is a first line of defense, not a
  guarantee, and it does not recognise threats or signs of self-harm.
* **Approved first:** groups, profile photos and teacher accounts need an admin's approval. Posting a
  school-wide event needs an admin to have verified the person.
* **Not approved first:** posts and replies on a group's board, and private events.
* **Reporting:** every post, event and profile has a Report button. When three different people report
  the same thing it is hidden at once until an admin decides. Admins see reports on the Admin page.
* **Limits:** at most 10 events a day per student, limits on how fast anyone can post or send friend
  requests.
* **The school can look:** the Privacy & Terms tell every user that the owners can show the school or
  district the relevant part of the site and of the record of activity when there is a bullying or
  safety concern. Users agree to follow the student code of conduct on the site.
* **[Owner to fill in: who reviews reports and how quickly, what happens in the summer, and which
  member of school staff a serious concern (bullying, a threat, self-harm) is passed to and how.]**

## Where it lives and how it is protected

* **[Owner to fill in: where the server is (provider or location), who can reach it, whether its disk
  is encrypted, and how it is kept up to date.]**
* The site is served over https only when its address is https, which it is in production. No passwords
  are stored: sign-in is done by Google, and MHS Today keeps only a scrambled (hashed) copy of the
  sign-in cookie.
* Who can sign in: the owner can limit sign-in to the district's Google domain (`ALLOWED_DOMAINS`).
  Owners can also list up to 10 outside test accounts. **[Owner to fill in: the value set in
  production, and the test accounts, if any.]**
* The site's data is one file on the server, readable only by the site's own process. Google
  connection keys (parts 2 and 3) are also encrypted; the encryption key is a separate file on the same
  server.
* Backups: the server keeps a copy from each of the last 7 days. Owners can download a backup.
  **[Owner to fill in: where downloaded and host backups are kept, and for how long.]**
* The site uses no outside code libraries when it runs. Every change is tested automatically
  (over 350 checks of the server, and the real pages in a browser) before it goes live. The source code is
  public, so the district can inspect it. No outside security review has been done.

## How long things are kept, and how they are deleted

* **Delete my account** (Profile): removes the person's profile, classes, friends, to-dos, events,
  posts, replies, votes, lesson plans, photos and Google connections straight away.
* **Download my data** (Privacy & Terms): a file with what the site keeps about the person.
* **Graduation:** seniors' accounts are closed on graduation day and deleted 90 days later.
* **Old items go on their own:** finished to-dos after 14 days, tests and study sessions 14 days after
  their date, events 60 days after they end, lesson plans 60 days after their date, handled reports
  and feedback after a year.
* **The record of activity:** entries about a deleted account are removed a year after they happened.
  Entries about existing accounts are kept.
* **Backups:** a deleted account can remain in the server's daily copies for up to 7 days, and in any
  backup an owner downloaded earlier.
* An account that is simply no longer used stays until its owner or an admin deletes it, or until
  graduation.
* **[Owner to fill in: what happens to the data if the district withdraws approval or the project
  ends, and how soon.]**

## Who else receives information

* **Google:** for sign-in. With parts 2 or 3 on, what those sections describe. If a person adds their
  private calendar link to Google Calendar or Apple Calendar, that company's servers fetch that
  person's calendar from MHS Today.
* **Browser notification services** (Apple, Google, Mozilla, Microsoft): if a person turns on
  reminders, the reminder passes through their browser's service, encrypted so the service cannot
  read it.
* **[Owner to fill in: the hosting provider, if there is one.]**
* The server also reads the lunch menu (from the district's menu provider) and the school's public
  Google calendars. Nothing about any user is sent when it does.
* Nobody else. No ads, no sale of information, no analytics.

## Parents and guardians

The site is meant for high school students (grades 9 to 12) and staff. It does not ask for age and
has no separate parent accounts. A parent or guardian can ask to see or delete their child's
information by writing to `contact@mhstoday.com`. **[Owner to fill in: how such a request is checked
and answered. The district decides whether it wants parents told or asked before students use the
site.]**

## If something goes wrong

**[Owner to fill in: who tells the district, and how quickly, if information is exposed or the site is
broken into, and what will be shared.]** The record of activity and the server's logs are available to
help find out what happened. If the site is down or wrong, official school sources apply; the site
tells users this.

## Accessibility

Every page is checked automatically, for every kind of account, on phone and desktop sizes and in
light and dark colors, against the WCAG 2.2 A and AA rules that can be tested by a program, and for
touch-target size. The pages need JavaScript. No manual screen-reader review has been done. Barriers
can be reported to `contact@mhstoday.com` or through the site's Feedback page.

## Continuity, cost and license

* Free for students, staff and the district. **[Owner to fill in: who pays for the server and the
  address.]**
* It is a student project and may change or stop; the Terms say so. **[Owner to fill in: who takes
  over when the current owner graduates, or how the site is shut down and its data destroyed.]**
* The source code is public under the PolyForm Noncommercial 1.0.0 license (free to read and use for
  non-commercial purposes, provided as is, with no warranty).

## What the district controls

* In the Google Admin console (*Security > Access and data control > API controls > Manage third-party
  app access*) the district adds MHS Today's OAuth client ID and gives it an access setting for the
  organizational units it chooses (for example students and staff, or staff only). Google's help
  describes the settings as: **Trusted** (sign-in allowed, the app may ask for any Google data),
  **Limited** (sign-in allowed, the app may ask only for unrestricted Google data), **Specific Google
  data** (only the permissions the administrator lists) and **Blocked**.
* In Google Workspace for Education, users the district has designated as under 18 are blocked from
  any outside app that has no access setting yet; they see a prompt to request access, and an
  administrator reviews the request. Google's help also says the organization is responsible for
  getting parental consent, where the law requires it, before letting those users use an outside app.
  (Source: Google Workspace Admin Help, "Manage access to unconfigured third-party apps for users
  designated as under 18", https://support.google.com/a/answer/13288950, read December 2026. Google
  changes these settings from time to time; its help page is the reference.)
* The district can remove that access at any time, which stops sign-in immediately.
* The district can ask the owners for the relevant records when it needs to look into something, and
  can ask for any post or account to be removed.
* **[Owner to fill in: the OAuth client ID, whether the Google Cloud project's app is set to Internal
  or External, who owns that project, and whether Google has verified the app.]**

---

# Technical detail: the Google permissions

## 1. Signing in (needed)

Sign-in asks Google only for `openid`, `email` and `profile`: MHS Today gets the person's name, school
email address and Google account ID, and nothing else. It never sees the Google password, and it cannot
read Gmail, Drive, Classroom, Calendar, contacts or any other Google data. No Google token is kept
after sign-in; the person gets an MHS Today session cookie instead. The redirect address registered
with Google is `<site address>/auth/google/callback`.

## 2. Google Tasks on Assignments (optional, off today)

Every student already has a built-in to-do list on the Assignments page that does not use Google
Tasks. This optional feature would also show a student's own Google Tasks there. It is switched off
(`GOOGLE_TASKS` is not set); while it is off, nobody is asked to connect anything.

When it is on, a student can press *Connect Google Tasks* on Assignments. Google then asks
them to allow `https://www.googleapis.com/auth/tasks`. Google has no narrower Tasks permission, so this
one lets MHS Today see and edit all of that person's own tasks. What MHS Today actually does with it:

* **Reads** the person's unfinished tasks from up to 10 of their task lists, to show them on Assignments.
  The tasks are fetched live each time and are not stored on the MHS Today server. (The person's own
  browser keeps a copy for offline use until they sign out.)
* **Reminds**, if the person turned on evening reminders: the server looks up their tasks due the next
  day and sends the titles to their own device as a notification.
* **Adds** a task the person types, to the list they pick.
* **Checks off or un-checks** a task when the person does that on Assignments.
* Never deletes tasks or lists, never shares them with anyone else, and only ever touches the account of
  the person who connected it.

The refresh token (the "keep me connected" key) is stored encrypted on the server, never shown in the
browser, and never included in data downloads or downloaded backups. The person can disconnect on
Assignments at any time, which also asks Google to cancel the permission. The connection is also cut
when the account is archived or deleted, or stops being a student account.

## 3. Connected apps (optional, off today)

**Today none of this is on.** The feature is switched off (`INTEGRATIONS_GOOGLE` is not set). While it
is off, this feature asks Google for no permissions and sends no data to Google. Nobody sees anything
about it: the Google buttons on the lesson plans page (Send to Google Calendar, Add homework to Google
Tasks) and the Connected apps card on Profile stay hidden. (Signing in, and reading the school's
public calendars, are separate and described above.)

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
or student work. Parts 2 and 3 use the same Google client, so the Tasks permission is one line in the
Admin console; the district can still allow it for staff only by organizational unit, and the owner
turns each part on separately.

### How the Google Calendar sync works

The "MHS Today" calendar holds what the person's MHS Today calendar already shows, from two weeks back
to about six months ahead: tests and assignments for their classes, their own to-dos with a due date,
study sessions, events they made, joined or were invited to, their groups' events, the school's public
calendars they have on, and lesson plans (a teacher's own; for a student, the plans their teachers
wrote for their classes). It syncs every 15 minutes and when they press *Sync now*.

* **Their own things can be changed from Google.** Moving, renaming or deleting their own one-time event,
  their own to-do, or a test or assignment they added changes it in MHS Today too. The change goes through
  the same checks as on the site (the word filter, date limits, who may change what) and is recorded in
  the record of activity as coming from Google Calendar.
* **Everything else is put back.** A change in Google to a classmate's test, a teacher's lesson plan, a
  school calendar event, a repeating event, or a change MHS Today refuses, is undone at the next sync, so
  nobody's calendar shows wrong information and nobody can change from Google anything they could not
  change on the site itself.
* **New events.** A new event a student makes on the "MHS Today" calendar becomes a private MHS Today
  event that only they (and friends they invite) can see. A teacher's new event stays in Google only, and
  so does an event MHS Today refuses (for example because of the word filter).
* **What the person set in Google stays.** When MHS Today updates an event that is already on the
  calendar, it sends only its own fields (title, notes, place, time), so guests, reminders and the
  colour the person chose in Google are kept.
* **Connecting again.** Disconnecting leaves the "MHS Today" calendar in the person's Google account.
  MHS Today keeps only that calendar's ID (no events and no key), so connecting again continues with
  the same calendar instead of making a second one. The ID is deleted with the account.

### What data is touched

* Calendar: the items listed above, for that one person, on the one calendar MHS Today made. Nothing is
  read from any other calendar.
* Tasks: only to-dos the teacher sends.
* The refresh token (the "keep me connected" key) is stored encrypted on the MHS Today server, is never
  shown in the browser and is never included in data downloads or downloaded backups. The server's own
  daily copies hold it only in encrypted form.
* Every connect, disconnect and sync that changed something is written to the record of activity.

### Who can use it

Students, and teacher accounts that an MHS Today admin has approved. If an admin sets a teacher back to
"waiting", or a person's account is archived or deleted, the connection is cut and MHS Today asks Google
to cancel the token.

### How the district can turn it on, limit it, or take it back

* **Allow or limit it:** in the Google Admin console, mark MHS Today as trusted or limited, for all or
  only some organizational units (for example teachers only).
* **Turn it on at MHS Today:** the owner sets `INTEGRATIONS_GOOGLE=on`, enables the Google Calendar and
  Tasks APIs in the Google Cloud project, and adds the redirect address
  `<site address>/api/integrations/google/callback` to the Google client. Until then, nothing runs.
* **Turn it off again:** remove the variable (or set anything other than `on`). No data is sent to
  Google from then on. Stored connections stay, encrypted and unused, until the person disconnects
  (the Profile page still shows a Disconnect button to anyone who is connected, and pressing it asks
  Google to cancel the token), their account is archived or deleted, or they remove access at
  `myaccount.google.com/permissions`.
* **Revoke access:** the district can remove MHS Today's access in the Admin console at any time, and
  each person can disconnect on their Profile page (this also asks Google to cancel the token) or at
  `myaccount.google.com/permissions`. Because parts 2 and 3 share one Google client, cancelling one
  connection at Google can cancel the other too; the person can simply connect it again.

### Privacy statement (what we would tell people)

"Connected apps are optional. When you turn one on, MHS Today asks Google for only the permission that
feature needs, and uses it only to keep your "MHS Today" calendar in step (or, for teachers, to add your
to-dos). It never reads your other calendars or any other Google data. You can disconnect at any time on
your Profile page, and doing so tells Google to cancel the permission. MHS Today is an independent student
project and is not run by the school or the district."

---

## Before sending: what the owner still has to fill in

Replace every **[Owner to fill in]** above. In short:

1. Who is responsible: name, an adult who stands behind the project, who would sign an agreement.
2. Hosting: provider or location, who has access, disk encryption, updates, where backups are kept.
3. Production settings: the sign-in domain limit and any outside test accounts.
4. Admins and owners: how many, students or adults, how chosen; whether a staff oversight account is
   offered.
5. Safety: who reviews reports and how fast, and the school staff member serious concerns go to.
6. Parents: how a parent's request is handled.
7. Incidents: who is told, and how quickly.
8. Continuity: who takes over or how the site shuts down; what happens to data if approval is withdrawn.
9. Google: the OAuth client ID, Internal or External, project owner, verification status.
10. Who pays for the server and the address.
