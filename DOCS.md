# MHS Today: how it works

## Layout

```
server.js            starts the app; exits with a clear message on bad settings
src/config.js        environment variables -> settings
src/app.js           security headers, Google sign-in routes, JSON API, static files
src/google.js        Google OpenID Connect (code flow + PKCE, ID-token verification), token refresh and revoke
src/secretbox.js     AES-256-GCM for secrets at rest (key in $DATA_DIR/secret.key)
src/audit.js         the audit log ($DATA_DIR/audit.log, JSON lines; paging, search, CSV download; deleted accounts' entries tidied after a year)
src/feedback.js      in-app feedback: students send, admins reply
src/db.js            db.json: atomic writes, daily snapshots, old-format archive
src/util.js          text cleaning, cookies, rate limiter, friend codes
src/menu.js          lunch menu from Health-e Pro (My School Menus), cached per month
src/tasks.js         Assignments: connect Google Tasks, and the server-side Tasks API proxy (off unless GOOGLE_TASKS=on)
src/integrations/  teachers' Connected apps: Google Calendar, Tasks, Classroom (off unless INTEGRATIONS_GOOGLE=on; docs/DISTRICT-APPROVAL.md)
src/todos.js         each student's own to-do list (private)
src/study.js         study sessions
src/groups.js        groups and events (visibility, invitations, sign-up lists)
src/tools.js         the Tools section on Links and students' tool suggestions
src/notices.js       announcement banners, countdowns, admin-added blocked words
src/wordfilter.js    the word filter (whole words, common disguises undone)
public/js/icimport.js  reads a schedule copied from Infinite Campus ("Period Yellow", "Teacher: Last, First", "Lunch: B …") into color blocks, in the browser
src/icalendar.js     private calendar feeds (/cal/<token>.ics)
src/push.js          notification settings, subscriptions and reminders (every 5 minutes)
src/webpush.js       Web Push without dependencies: VAPID (RFC 8292) and aes128gcm encryption (RFC 8291)
public/sw.js, public/manifest.webmanifest   installable app: offline copy and showing notifications
public/              the pages; js/calendar.js, js/bellSchedule.js and js/avatars.js are shared with the server
public/js/pages/     one script per page (no inline scripts anywhere)
test/                node:test suites, a mock Google, and helpers
Dockerfile, webmanager.json   what WebManager needs to run it as an app
```

## The school calendar

`public/js/calendar.js` is loaded by the browser **and** `require`d by the server, so both always agree. A calendar is plain data (saved from the Admin page):

```
anchorDate, anchorLetter   the first school day on/after anchorDate is this letter
noSchool      { 'YYYY-MM-DD': 'Fall break' }   weekends are implicit
types         { 'YYYY-MM-DD': 'advisory' | 'early_release' | 'daily' | 'x-…' }   one-day overrides
weekdayTypes  { '3': 'advisory' }   repeating pattern, 1 = Monday
customTypes   { 'x-mukready': { label, periods: [{ label, start, end, hour, info? }], lunches: { A: { start, end }, … } } }
```

**Custom day schedules** (Admin → Calendar → Custom day schedules) are for days like MukReady. Each period is an `hour` (1-6: the color block that meets in that hour on the day letter), `'advisory'`, or `null` (not a class: pages show its name, plus `info` if set, and friends show as "in" that period). Lunch times the admin doesn't set follow Hour 4, the same distance in as on a regular day. Up to 12 schedules of 16 periods; deleting one sends its days back to their usual schedule. The browser registers them with `MHSBell.useCustom()` when the calendar loads; the calendar feed reads them from `state.calendar`.

The editor can read one day pasted from Infinite Campus (`MHSImport.parseDay`, in the browser only): `Period Green`-style periods become hours (the day letter whose rotation fits the colors in order), periods named Adv or holding an Advisory class become advisory, and the rest (Speaker1…) become named periods. Class names, teachers and rooms are dropped. A `Lunch: A 10:56-11:21` line sets the lunch times, and `Start:`/`Complete:` dates are offered as days to use the schedule on.

The letter advances one step per school day (a weekday not listed in `noSchool`). "Today" and the live period are computed in the school's time zone, using the server's clock so a wrong phone clock doesn't matter. Bell times, the color-block rotation and lunch times are in `public/js/bellSchedule.js`. MTV & Announcements (9:44–9:49) is the start of Hour 3, not a passing period. A class named Early Release, Late Arrival, Late Start, Work Release or Release Time (`MHSBell.outOfSchool`) means the student isn't at school then: pages say "Out of school", and it never makes two people classmates.

## Lunch menu

`src/menu.js` reads the public Health-e Pro API that myschoolmenus.com uses (`/api/organizations/<district>/menus/<menu>/year/<y>/month/<m>/date_overwrites`). Each month is fetched by the server (the answer is read with a 2 MB cap, so a huge or endless one is cut off instead of filling memory), cached for an hour, and the last good copy is kept if the service is down, so pages never contact another site (the CSP stays `connect-src 'self'`). Counters ("Grab n Go ($3.85)") become sections; "Or" lines are kept as notes.

## Friends: search and sharing levels

Name search matches every typed word against the start of the person's Google first/last name or display name (accents and punctuation ignored), skips people who turned search off, and returns only display names and grades (120 searches an hour per person). `shareDefault` (`full`, `lunch` or `none`, set in Profile → Privacy) is what friends see unless `shareLevels` has their id: `full` = classes and lunch, `lunch` = only which lunch you have on each day letter (sent as `lunches: { A: 'B', ... }`), `none` = nothing. Picking the default for a friend removes their entry, so they follow the default again. The Profile → Privacy "Let friends see my schedule" switch overrides every level.

## Feature modules

`src/study.js`, `src/tasks.js`, `src/groups.js`, `src/tools.js` and the others each get a small toolkit from `createApp` (`route`, `state`, `db`, user helpers…), add their routes, and return `exportData`, `importData(data, users)`, `maintain()`, `forgetUser(id, user)` and `status()`, which backups, restores, the six-hourly cleanup, account deletion and the Admin status use.

**My to-do list** (`src/todos.js`): `{ id, by, title, due | null, block | null, notes, done: time | 0, created }` in `state.todos`, up to 200 open and 500 in all (finished ones included) per person. `GET /api/todos` (open ones soonest first, undated last, then done ones), `POST /api/todos { title, due, block, notes }` (the same title and due date twice keeps one), `PUT /api/todos/:id` (any of the fields, or `{ done }`), `DELETE /api/todos/:id`. Students only; someone else's id answers 404, admins included, and the audit log records that a change happened but not what it said. Open, dated ones are calendar items (`kind: 'todo'`, in the classes feed) and go in the evening-before reminder (not twice when it was copied from a class event with "Add to my list", which titles it `Quiz: <title>`). Done ones are removed after 14 days, never-done ones 120 days past due. In backups, exports and account deletion like the rest.

**Assignments (Google Tasks)** are off unless `GOOGLE_TASKS=on`: then `/api/tasks` answers `{ available: false, comingSoon: true }` (the page just doesn't show the Google Tasks cards), connecting redirects back, and no reminders are sent. When on, `/auth/google?connect=tasks` runs a second Google round trip for the signed-in person only, asking for `openid email https://www.googleapis.com/auth/tasks` with `access_type=offline` and `prompt=consent` (and `login_hint` = their email). The callback must come back in the same browser session, for the same Google `sub`, with the Tasks scope ticked and a refresh token; otherwise the token is revoked and the Assignments page says why (`?tasks=scope|account|offline|denied|signin|failed`). The refresh token is sealed with AES-256-GCM (`src/secretbox.js`) in `user.googleTasks`; access tokens live only in memory. Pages call `/api/tasks`; the server calls `https://tasks.googleapis.com/tasks/v1` (open tasks from up to 10 lists, soonest first), so the CSP stays same-origin. If Google says the grant is gone (`invalid_grant`), the connection is forgotten and the page offers to connect again. Disconnecting and deleting an account revoke the token at Google. Tokens are never exported; an in-app restore keeps connections for matching `sub`s.

**Connected apps (teachers: Google Calendar, Tasks, Classroom)** are off unless `INTEGRATIONS_GOOGLE=on` (and sign-in is set up). Off: `GET /api/integrations` answers `{ enabled: false }`, every other route under `/api/integrations` answers 404, the Profile page shows nothing, no scope is requested and `src/integrations/googleapi.js` (the only code that uses the network, always through the server's `fetchFn`) refuses to send anything, so Google is never contacted. On: an approved teacher turns on one feature at a time; each asks Google for only that feature's scopes (`src/integrations/scopes.js`, incremental: `include_granted_scopes`) in its own round trip that doesn't touch sign-in (`POST /api/integrations/google/connect` -> Google -> `GET /api/integrations/google/callback`; the redirect address `PUBLIC_URL/api/integrations/google/callback` must be added to the Google client). The refresh token is sealed with the secretbox in `user.integrations.google`, access tokens are memory-only, tokens and connections are never exported, and each Google call is rate limited and refreshed once on a 401. The connection is revoked at Google and forgotten when the teacher disconnects, an admin sets them back to waiting for approval (`onTeacherApproval`, and checked again on every call and in the 6-hourly maintenance), their account is archived, or they delete their account; connecting, disconnecting and each push are in the audit log (without plan text). Providers (`src/integrations/providers/`) register with `src/integrations/registry.js`: Calendar copies lesson plans as all-day events onto a calendar the app makes (`calendar.app.created`), Tasks adds to-dos to a list called "MHS Today", Classroom lists courses the teacher teaches, links one to a class and posts announcements or assignments as drafts unless `publish: true`. What to ask the district: `docs/DISTRICT-APPROVAL.md`.

**Study sessions** are stored with the class's name and teacher; you see one when one of your classes is the same class (same name, and the same teacher when both have one). They leave the Study list the day after their date, stay in calendars for 14 days, and are then removed by the cleanup.

**Groups**: `{ id, name, kind: club|sport|group, description, links, joinPolicy: open|approval, approved, members: { userId: 'leader'|'member' }, requests: [ids] }`. Unapproved groups are visible only to their members and admins. A group always keeps a leader; if the last person leaves or is deleted, the group and its events go too.

**Events**: `visibility` is `public` (posting follows `EVENT_POSTING`, or the poster leads an approved group the event belongs to), `group` (members only; posted by its leaders) or `private` (the author and `invitees`, who must be their friends). `signup: { limit (0 = none), people }`; organizers (author, group leaders) and admins see names, everyone else the count.

## Reminders, calendar sync and the installable app

**Push**: each device that turns notifications on sends its subscription (endpoint + keys); endpoints must belong to a real browser push service (Apple, Google, Mozilla, Microsoft). Messages are encrypted for the device and signed with the server's VAPID key (`state.vapid`, made on first start, never exported). A 404/410 from the push service removes that device. Reminders run every five minutes: between 6 and 9 pm school time, one message per person listing what's due tomorrow: class events for their classes, plus their Google Tasks when that's on (the `classwork` preference); and about an hour before any timed event they made, signed up for or were invited to, or a study session they're going to. `state.sentReminders` makes each go out once. Group announcements notify members straight away. People choose the kinds in Profile → Notifications.

**Events** have `date`, `time`, `endDate` (null = same day; at most 31 days), `endTime` (needs `time`; after it on single-day events), `location` (a room or address) and `category` (`school`, `sports`, `clubs`, `community`, `holidays`; a group's events default to its kind: sports → sports, everything else → clubs). Multi-day events stay "upcoming" until their last day and are cleaned up 60 days after it.

**Teachers**: `user.role` is `student` or `teacher` (`null` for a new account until it agrees to the terms: `POST /api/me/agree { version, role }`; accounts from before roles are students; admins can change it with `PUT /api/admin/users/:id { role }`). A teacher sign-up gets `teacherApproved: false` until an admin approves it (`PUT /api/admin/users/:id { teacherApproved: true }`, Admin → Overview); while waiting it can't write or count lesson plans, rename classes for them, be found or invited as an advisor, or accept an invitation, and it doesn't count toward last-name matching. Teachers saved before approvals existed, and anyone an admin makes a teacher, are approved. For teachers the server refuses the student parts (`/api/friends*`, `/api/study*`, `/api/classwork*`, `/api/tasks*`, tool ideas, friend codes: 403), saves their classes without teacher or room, keeps them out of name search, suggestions and friend requests, shows them only the events of groups they belong to, and never shows them class events. Groups: teachers see only groups they're in or invited to and can't start or join one; leaders (and admins) find teachers by name (`GET /api/groups/:id/teachers?q=`), invite one (`POST /api/groups/:id/advisor-invites { id }`, kept in `group.advisorInvites`), and take it back (`DELETE …/advisor-invites/:uid`, which is also how the teacher declines); the teacher accepts with `POST …/advisor-invites/accept` and becomes `advisor`. Pages: teachers get Today, Lesson plans, Calendar (their plans, the groups they advise, days off) and Groups in the nav, other pages send them to Today, and parts marked `.student-only` are hidden (`body.teacher`).

**Simple mode** (`public/simple.html`, `js/pages/simple.js`): options live in the address, only the ones that differ from the default: `next=1`, `schedule=1`, `date=0`, `seconds=1`, `24h=1`, `minutes=1`, `theme=black|light`, `accent=blue|green|pink|plain`, `size=small|large`, `heading=` (60 characters, shown as text). A bare `/simple` (not in a frame) uses the last choices saved in `localStorage` (`mhs-simple`). Theme, color and size are `sm-theme-*`, `sm-accent-*`, `sm-size-*` classes on `<body>` that set CSS variables.

**Last seen**: `user.lastSeen` is when the person last used the site while signed in (any request with their session; updated at most every five minutes and saved with the next five-minute reminder run, so it doesn't rewrite `db.json` on every click). `lastLogin` is the last Google sign-in. Admin → People shows and sorts by last seen, and its "inactive" filter uses it.

**Visitors** (`src/visits.js`): opening a page (an `.html` file) counts when the browser looks like a person (`Mozilla/…`, sends a language, not a bot, script, preview or prefetch). A visitor is a salted hash of the address and browser (the salt changes daily); signed-in people are counted once more by a hash of their id. Only daily totals `{ visitors, signedIn, views }` are kept (400 days) in `$DATA_DIR/visits.json`, written at most once a minute. `GET /api/admin/visits` gives the last 30 days.

**Lesson plans** (`src/plans.js`): `{ id, by: teacherId, block, name, date, text, objective, homework, assess, links }` (the last four are optional; plans saved before them have only `text`), one per teacher, block and day; `block` is a color block or `advisory` (the teacher's advisory, planned on days that have one). `PUT /api/plans { block, date, text, objective?, homework?, assess?, links? }` (teachers only; one of their classes; `objective` 200 and `homework` 300 characters, `assess` `quiz` or `test`, up to 3 `links: [{ url, label }]` that must be plain `https://` addresses with a real host name, no sign-in details, port or IP; all parts go through the word filter; a part left out keeps its value, so older pages that send only `text` don't wipe it; a plan with nothing left in it is removed), and `POST /api/plans/bulk { plans: [{ block, date, ...parts }] }` (1 to 60, all checked first and saved together or not at all, 60 requests an hour; used for copy and move); `GET /api/plans?from&to` gives teachers their own and students the ones for their classes: a class in the same block whose teacher (last name) is the plan's teacher (Google last name, or the last word of their display name); a teacher has one class per block, so the class name has to match only when another teacher shares that last name. Shown next to the class on Today, on the Calendar page and in the classes feed; removed 60 days after their day. `GET /api/plans/reach` (teachers) gives, per class, how many students match (`students`), how many have the class in that block with no teacher (`noTeacher`), and, when the last name is shared (so names must match), the other names students with this teacher use for it (`otherNames: [{ name, students }]`, top 3); students who put one of the teacher's classes (by name) in another color (`otherBlocks: [{ block, students }]`); and what students who do see the plans call the class when it differs (`namedDifferently: [{ name, students, yours? }]`, top 3; `yours` is the block when that name is another of the teacher's classes, likely the wrong color): counts only. `PUT /api/plans/class-name { block, name }` renames the teacher's class and their plans for it. The page (`plans.js`) has a week view and a four-week view of one class, each class at its times for that day's schedule (advisory, early release, custom days; hours a custom day skips are listed); a status line (how many are planned, whether everything is saved); "Student view" (what students get on Today and their calendar); "Copy last week" (empty boxes only). It loads four weeks before the range too, for "Copy from last class" and "Copy last week", and warns before leaving with unsaved typing. Teachers also have the Calendar page (their plans, their groups' events, days off).

**Calendar page**: `GET /api/me/calendar/items` returns what the calendar feed has, but with every event the person can see (`kind`: `event`, `group`, `classwork`, `study`; `mine` says if it's also in their feed). Day letters and days off come from `/api/calendar`. "Add to Google Calendar" makes the private calendar link if needed and opens Google Calendar's subscribe page with it.

**Audit log** (`src/audit.js`): every successful POST/PUT/DELETE through the API is appended to `$DATA_DIR/audit.log` as `{ at, action: "<METHOD> <route pattern>", actor: { id, name, email }, target: <route params>, detail: <request body, cut at 2000 characters>, ip }`, plus sign-ins (`sign-in`, `sign-in (new account)`, `sign-in refused (domain)`), refused admin attempts and backup/audit downloads. Routes opt out with `audit: false` (look-ups, push settings) or keep the body out with `auditBody: false` (a restore file, someone's Google Tasks). The file is never rotated; once a day the cleanup removes entries about deleted accounts (their own actions, and admin actions on them) older than `AUDIT_KEEP_DELETED_DAYS` (default 365, `0` keeps everything), rewriting the file while new entries wait in memory. It is not in in-app backups, and is readable only by owners (`ADMIN_EMAILS`): newest first, 100 at a time, read backwards from the end so memory stays small, with a text search and filters (`kind`: signin, admin, profile, friends, events, groups, reports; `who`: name or email; `from`/`to`: school dates, where `from` stops the backwards read early); or downloaded whole as CSV (formula-safe) or JSON lines.

**Reports** (`src/reports.js`): content kinds register `locate(ref, user)` (null if `user` can't see it), `remove(ref)` and `exists(ref)`; `POST /api/reports { kind, ref, reason, note }`. Reports on the same thing (open, not yet handled) collect in one entry; three different reporters set `hidden`, and lists then show it only to its author (marked hidden) and admins. Admins keep (unhide) or remove it (`profile` reports never hide; removing resets the profile). Kinds: `event`, `post`, `reply`, `poll` (`ref.group`), `study`, `classwork`, `profile`. Handled reports are kept a year; reports aren't in backups.

**Class events** (`src/classevents.js`): `{ block, name, teacher, kind: test|quiz|assignment|project, title, due, notes, by }`. Visible when you have a class (in any block) with the same name and the same teacher (by last name; both must have one); each person sees it under their own block. `PUT /api/classwork/:id { kind, title, due, notes }` changes one in place (the person who added it, or an admin; same checks as adding). They leave the lists and Today once their due day has passed, stay on the Calendar page and in calendar feeds for 14 days after it, and then the cleanup removes them.

**Repeating events**: `repeat: { days: [0-6], until, skipNoSchool }` (no `endDate`; up to a year). Lists sort by the next meeting (`next`), calendar feeds get one entry per meeting (`ev-<id>-<date>`), reminders go out per meeting, and the event is cleaned up two months after `until`.

**Photos** (`src/photos.js`): `POST /api/me/photo { image: data:image/jpeg;base64 }` (the page lets the person drag and zoom the photo in a circle, then makes a 256×256 JPEG; at most 150 KB, must start like a JPEG). Files are `$DATA_DIR/photos/<32 hex>.jpg`; `user.photo = { approved, pending }`. `GET /photos/<id>.jpg` serves an approved photo to anyone signed in and a pending one only to its owner and admins; never to signed-out visitors. Unused files are removed by the six-hourly cleanup.

**Advisors and graduation**: group roles are `member`, `leader` and `advisor` (leader powers; only admins set or unset it); groups also have an `advisor` name. `state.school.graduation` (set in Admin → People): on that day the six-hourly cleanup archives grade-12 non-admins (`user.archived = { at, deleteAfter: +90 days }`: no sign-in, hidden from search, suggestions and friends lists, sessions ended) and moves grades 9–11 up one, once per date; archived accounts are deleted after `deleteAfter`. Both are in the audit log.

**Privacy & Terms**: `TERMS_VERSION` in `src/app.js` (match the date on `public/terms.html`). Until someone agrees to the current version (`POST /api/me/agree`), every change except agreeing, signing out and deleting the account answers 403 with `mustAgree`, and pages send them to `terms.html?agree=1&next=…`. The agreement is kept in backups.

**Feedback**: `{ type: bug|idea|question|other, message, page, status: new|seen|done, replies: [{ by, text, at }], unread }`. A reply marks it unread for the sender (shown on Today and the Feedback page, and pushed as a notification); finished feedback is removed a year after it was last touched; deleting an account removes theirs.

**Calendar feed**: `/cal/<48 hex>.ics` has everything; `/cal/<token>-school.ics` (school days, days off), `-classes.ics` (class events, lesson plans, study sessions) and `-events.ics` (events, group events) are the same items split up, each with its own `X-WR-CALNAME`, so each can be its own Google calendar. Writing into someone's Google Calendar directly would need the Calendar API with a sensitive scope (and the district's approval, like Tasks), so the site offers subscribed calendars instead. Calendar apps can't sign in, so the token is the key; it can be replaced or turned off, and it stops working while the account is archived. Every school day from two weeks back to six months ahead is an event from 7:00 to that day's last bell (14:45, or 12:45 on early release), titled with the day letter (`Day B`, `Day C · Early release`, `Day D · Advisory day`), so admin changes to the calendar show up on the next sync. Timed items are converted from school time to UTC; lines are folded at 75 bytes.

What each item is, which feed has it, and for how long (`UID` is `<prefix>@mhs-hub`, the same in the all-in-one feed and its part, so one calendar app never gets two copies from one link):

| Item (`kind`) | Feed part | Whose | Window | UID |
|---|---|---|---|---|
| School day (`school`) | `-school` | everyone | 2 weeks back to 6 months ahead | `day-<date>` |
| Day off (`school`) | `-school` | everyone | from 30 days back | `noschool-<date>` |
| Test, quiz, assignment, project (`classwork`) | `-classes` | people with that class (same name and teacher) | from 2 weeks back (they leave Assignments the day after they're due) | `cw-<id>` |
| Lesson plan (`plan`) | `-classes` | the teacher who wrote it, and any student who lists that teacher on that block (matched by what students type, not a roster; see Lesson plans) | from 2 weeks back | `plan-<id>` |
| Study session (`study`) | `-classes` | people who said they're going (while still in that class) | from 2 weeks back (they leave the Study list the next day) | `study-<id>` |
| To-do with a due date (`todo`) | `-classes` | only its owner; open ones | from 2 weeks back | `todo-<id>` |
| Event (`event`) / group event (`group`) | `-events` | events the person made, signed up for or was invited to, and their groups' events (one hidden by reports stays only in its author's) | until cleanup; each meeting of a repeating event 2 weeks back to 6 months ahead | `ev-<id>` or `ev-<id>-<date>` |

Items tied to a class (tests and assignments, lesson plans, to-dos with a class) are placed at that class's block time that day in school time, with titles like `Plan · English 10, Hour 1: …`; a lesson plan on a day its block doesn't meet is left out. Teachers' feeds have school days, their own lesson plans (their classes calendar is named `MHS Today · Lesson plans`) and their groups' events. Feeds answer with `Cache-Control: private, max-age=300` and ask for a refresh every hour (`REFRESH-INTERVAL`); each link can be fetched 240 times an hour. Subscribing to both the all-in-one link and the parts shows items twice, because calendar apps keep separate calendars apart; the pages and the README say to pick one or the other.

**Installable**: `manifest.webmanifest` plus `sw.js`, which goes to the network first and falls back to its copy offline (pages, scripts, and a few API answers such as your classes and the calendar). Signing out deletes the copy.

**Word filter**: whole words only (so "assess" passes), with common disguises undone (`sh1t`, `$hit`, `f u c k`, `fuuuck`); a few words also catch any ending (`fucking`). It runs on what students type: profiles, events, study sessions, groups, posts, polls and tool ideas.

## Admins, profiles and suggestions

Owners are the `ADMIN_EMAILS`; they are always admins and can't be demoted or removed in the app (except an owner removing another owner's account). Any admin can promote someone (`adminGranted`) or demote another non-owner admin, but not themselves.

Profiles: avatars are an emoji from a fixed list (or initials) on one of eight colors (`public/js/avatars.js`, no uploads). Non-friends (search, suggestions, requests) see only the card: display name, grade, avatar. Friends also see pronouns, bio and interests.

People you may know: confirmed friends of your confirmed friends ("2 mutual friends") and people with the same class in the same block (which class is never said). A shared class only counts with a mutual friend or with two or more shared classes, so typing in one class name can't list who's in it; schedule saves are limited to 30 an hour. Each person's `suggest` settings (Profile → Privacy) decide this: `show` (see suggestions at all), `viaFriends` and `viaClasses` (be suggested through mutual friends or classes; new accounts start with `viaClasses` off, accounts from before keep theirs). Classes only count when that person shares their schedule, a suggested person can be sent a request even if they're out of name search, and anyone you already asked, who asked you, or whom you hid is left out ("Show them again" in Privacy clears the hidden list). Score = mutual × 3 + shared classes × 2, top 8.

## Color blocks and lunch

Classes match between people when the names match and the teachers' last names match (or one side has no teacher): `MHSBell.sameClass`, shared by the server and the pages. Classes are saved per color block, not per day: `classes = { yellow: { name, teacher, room }, green: { name, teacher, room, lunch: 'A' }, ... }`. `ROTATION[letter][hour - 1]` (from the MHS Daily Schedule grid) says which block meets in each hour, so each class is entered once. Lunch is inside Hour 4, so it is stored on the blocks that meet in Hour 4 (`LUNCH_BLOCKS`: Green on Day A, Orange on B–D); `lunchFor(classes, letter)` gives someone's lunch for a day, and `LUNCHES` has the A/B/C times for each schedule type.

## Data (`$DATA_DIR/db.json`)

Written atomically (temp file, fsync, rename), mode 0600. Shape: `users` (id → `{ sub, email, name, classes, friends: [ids], friendCode, shareSchedule, verified, givenName, familyName, searchable, shareLevels: { friendId: 'lunch' | 'none' }, grade, bio, profileLocked, pronouns, interests: [..5], avatar: { emoji, color }, adminGranted, hiddenSuggestions: [ids] }`, plus `links` (the Links page). `givenName`/`familyName` come from Google, are refreshed at each sign-in, and are only used for name search and shown to admins), `sessions` (SHA-256 of the cookie token → user and expiry), `events`, `calendar`. A friendship exists when both people list each other. An older password-based `db.json` (first release) is archived to `backups/db.old-format-*.json` and the app starts empty.

## API

State-changing requests must send `X-Requested-With: mhs` (and `Content-Type: application/json` when there is a body).

| Route | Who | Purpose |
|---|---|---|
| `GET /auth/google`, `/auth/google/callback` | anyone | Sign-in |
| `GET /api/health` `/api/me` `/api/calendar` `/api/events` | anyone | Health (`{ ok: true, version }`, the running release from `package.json`; 503 once saving fails), current user + settings, calendar, events (author names only for signed-in viewers; `/api/events` is limited to 60 a minute per person, 600 per address signed out) |
| `POST /api/logout` | anyone | End the session |
| `PUT /api/me`, `POST /api/me/friend-code`, `DELETE /api/me` | signed in | Name/privacy, new friend code, delete account |
| `GET/PUT /api/classes` | signed in | Own classes |
| `GET /api/lunch?date=` | anyone | Lunch menu for a day (today by default, up to 60 days either way) |
| `GET /api/links`, `GET /api/tools` | anyone | The important links; the tools |
| `POST /api/me/agree` (`{ version }`), `GET /api/me/export` | signed in | Agree to the Privacy & Terms; download my data |
| `POST /api/feedback` (`{ type, message, page }`), `GET /api/feedback` | signed in | Send feedback; your feedback and the replies |
| `GET /api/admin/feedback`, `PUT /api/admin/feedback/:id` (`{ status }`), `POST /api/admin/feedback/:id/reply` (`{ text }`), `DELETE /api/admin/feedback/:id` | admin | The feedback inbox |
| `POST /api/reports` (`{ kind, ref, reason, note }`) | signed in | Report something someone else posted |
| `GET /api/admin/reports`, `POST /api/admin/reports/:id/keep` `remove` | admin | The review queue |
| `GET/POST /api/classwork` (`{ block, kind, title, due, notes }`), `PUT/DELETE /api/classwork/:id` | signed in (edit/delete: author or admin) | Class events for your classes |
| `POST/DELETE /api/me/photo`, `GET /photos/<id>.jpg` | signed in | Your photo; photos |
| `GET /api/admin/photos`, `POST /api/admin/photos/:uid/approve` `reject`, `DELETE /api/admin/users/:id/photo` | admin | Photos to approve |
| `PUT /api/admin/school` (`{ graduation }`), `PUT /api/admin/users/:id` (`{ archived: false }`) | admin | Graduation day; restore an archived account |
| `GET /api/admin/audit?q=&before=`, `GET /api/admin/audit/download?format=csv` | owners | The audit log |
| `GET /auth/google?connect=tasks` | signed in | Connect Google Tasks (when `GOOGLE_TASKS=on`) |
| `GET /api/integrations`, `POST /api/integrations/google/connect` (`{ features }`), `GET /api/integrations/google/callback`, `DELETE /api/integrations/google` | approved teachers (and `INTEGRATIONS_GOOGLE=on`) | Connected apps; off, `GET` answers `{ enabled: false }` and the rest 404 |
| `POST /api/integrations/google/calendar/sync`, `POST .../tasks/push` (`{ items }`), `GET .../classroom/courses`, `PUT .../classroom/map` (`{ block, courseId }`), `POST .../classroom/post` | approved teachers, feature turned on | Copy plans to Google Calendar; add Google Tasks; link a class to a Classroom course and post to it (drafts unless `publish: true`) |
| `GET/POST /api/todos` (`{ title, due, block, notes }`), `PUT /api/todos/:id` (those, or `{ done }`), `DELETE /api/todos/:id` | signed in (students; your own only) | My to-do list |
| `GET/POST /api/tasks` (`{ title, due, notes, listId }`), `PUT /api/tasks/:list/:task` (`{ done }`), `DELETE /api/tasks/connection` | signed in (and connected) | Your Google Tasks: open tasks, add, check off, disconnect |
| `GET/POST /api/groups`, `GET/PUT/DELETE /api/groups/:id`, `POST /api/groups/:id/join` `leave`, `PUT /api/groups/:id/members/:uid` (`{ role: 'leader' \| 'member' \| null }`) | signed in (changes: leaders or admins) | Groups |
| `GET /api/events?group=`, `POST /api/events` (`{ title, date, time, endDate, endTime, location, category, description, visibility, groupId, invitees, signup }`), `POST /api/events/:id/signup` (`{ on }`) | events you can see; posting rules below | Events |
| `POST /api/tools/suggestions` | signed in | Suggest a tool |
| `GET /api/notices` | anyone | Today's announcements and upcoming countdowns |
| `GET/POST/DELETE /api/me/calendar`, `GET /cal/<token>.ics` | signed in; the feed needs only its token | Private calendar link (make, replace, turn off) and the feed |
| `GET /api/push`, `POST/DELETE /api/push/subscribe`, `PUT /api/push/prefs`, `POST /api/push/test` | signed in | Notifications per device and which kinds |
| `GET/POST /api/study`, `POST /api/study/:id/going`, `DELETE /api/study/:id` | signed in | Study sessions for your classes |
| `GET /api/groups/:id/board`, `POST /api/groups/:id/posts` (`{ text, announcement }`), `POST …/posts/:pid/replies`, `DELETE …/posts/:pid[/replies/:rid]`, `POST /api/groups/:id/polls`, `POST …/polls/:pid/vote` (`{ choice }`), `PUT/DELETE …/polls/:pid` | members (announcements, polls: leaders) | Group board |
| `POST /api/events`, `PUT/DELETE /api/events/:id` | post: admins and verified people (see `EVENT_POSTING`); edit/delete: the person who posted it, the group's leaders for a group event, or an admin | Events (an edit keeps who can see it and who signed up; a sign-up limit can't go below the people already signed up) |
| `GET /api/friends`, `POST /api/friends/lookup`, `POST /api/friends/search` (`{ q }`), `POST /api/friends/request` (`{ code }` or `{ id }`), `POST /api/friends/:id/accept`, `PUT /api/friends/:id` (`{ level }`), `DELETE /api/friends/:id`, `GET /api/friends/suggestions`, `POST /api/friends/suggestions/:id/hide` | signed in | Friends |
| `GET /api/admin/status` `users`, `PUT /api/admin/users/:id` (`{ admin, verified, name, pronouns, grade, bio, interests, avatar, profileLocked, reset }`), `PUT /api/admin/links` (`{ links }`), `PUT /api/admin/tools` (`{ tools }`), `GET /api/admin/tool-suggestions`, `POST /api/admin/tool-suggestions/:id/accept`, `DELETE /api/admin/tool-suggestions/:id`, `PUT /api/admin/groups/:id` (`{ approved }`), `GET/PUT /api/admin/notices` (`{ announcements, countdowns, blockedWords }`), `DELETE /api/admin/users/:id`, `PUT /api/admin/calendar` | admin | Admin |
| `GET /api/admin/backup` (`?calendarLinks=1` to include private calendar links), `POST /api/admin/restore` | owners (`ADMIN_EMAILS`) | Backup and restore; a restore keeps existing accounts' emails, Google Tasks connections and current calendar links (a link replaced or turned off after the backup stays off) |

## Security design

- **Sign-in**: authorization-code flow with PKCE, `state` and `nonce`. The pending-login cookie is signed and ties the callback to the browser that started it (no login CSRF). The ID token's RS256 signature (Google's published keys), issuer, audience, expiry and nonce are checked; the email must be verified. Accounts are keyed by Google's `sub`, not the email. `ALLOWED_DOMAINS` checks the token's Workspace `hd` claim, never the email suffix. Admins are the verified emails in `ADMIN_EMAILS`.
- **Sessions**: random 256-bit token in an `HttpOnly; SameSite=Lax` cookie (`Secure` and `__Host-` prefixed over https, so sibling subdomains can't plant cookies). Only the token's hash is stored. Sign-in rotates the session, sign-out deletes it on the server, 10 sessions per person, 60-day expiry.
- **Running in production**: text files and JSON answers over 1 KB are sent Brotli- or gzip-compressed (`Vary: Accept-Encoding`; each form has its own `ETag`); the site's files are held in memory and compressed once. `GET /api/health` answers 503 once saving `db.json` has been failing for a minute (full disk, read-only volume), so the host's health check notices; saving is retried every 5 seconds and the log says when it works again. SIGTERM/SIGINT finish requests in flight and save before exiting (forced after 10 seconds); an uncaught exception is logged, data is saved, and the process exits non-zero for the host to restart. `test/fuzz.test.js` sends malformed and hostile requests to every route as each kind of person and fails on any 5xx.
- **Theme**: `public/js/theme.js` (loaded in `<head>` before the stylesheet) sets `data-theme="light|dark"` on `<html>` from `localStorage['mhs-theme']`; the stylesheet's dark rules apply under `prefers-color-scheme: dark` unless Light was picked, or always when Dark was. `setTheme()` in `app.js` changes it (footer button, Profile → Account). `@media print` shows content only, in light colors.
- **Requests**: custom-header + same-host `Origin` + `Sec-Fetch-Site` checks on every write; no CORS. Strict CSP (`script-src 'self'`, `style-src 'self'`, no inline code), `frame-ancestors 'none'` and `X-Frame-Options: DENY` on everything except `/simple` (Simple mode, which other sites may embed: `frame-ancestors *`; it has no buttons that change anything, and the session cookie is `SameSite=Lax`, so a box on another site is normally signed out), nosniff, same-origin referrer/resource policies, HSTS over https, `noindex`.
- **No XSS by construction**: pages build DOM with `h()` (text nodes); `innerHTML` is never used. Text from users is stripped of control, zero-width and bidi-override characters and length-limited on the server.
- **Abuse limits**: 120 writes/minute per person, 10 events/day per student, friend-code lookups and requests limited per hour, sign-in throttled per address (generous, because a school shares one address), caps on users, events and friends. Client address comes from `X-Real-IP` only when `TRUST_PROXY=true` (WebManager's Nginx overwrites it).
- **Data handling**: default display name is first name + last initial; emails are never sent to other students; friend codes can be regenerated; deleting an account removes the person, their events, sessions and friend links; nothing sensitive is logged.

## Adding a tool

Add an entry to `TOOLS` in `public/js/pages/tools.js`; an empty `url` shows "Coming soon".

## Limits

One JSON file in memory: comfortable for a school (a 3,000-student database with full schedules idles around 130 MB, hence the 512 MB container limit), not for huge sites. Restore files are limited to 12 MB and accounts to 5,000; lesson plans to 1,500 per teacher and 30,000 in all. Login throttling and rate limits are in memory and reset on restart.
