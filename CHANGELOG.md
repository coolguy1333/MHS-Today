# Changelog

## [3.0.2](https://github.com/mhstoday/MHS-Today/compare/v3.0.1...v3.0.2) (2026-12-19)


### Bug Fixes

* make the admin address a site of its own ([739c870](https://github.com/mhstoday/MHS-Today/commit/739c870b8cfe471b2bb3d0f4195422f05bfd9a61))
* make the admin address a site of its own ([920c6b6](https://github.com/mhstoday/MHS-Today/commit/920c6b6f39d41a60bbded073c34b148bcb5aa6ea))

## [3.0.1](https://github.com/mhstoday/MHS-Today/compare/v3.0.0...v3.0.1) (2026-12-19)


### Bug Fixes

* point repository links at the new organization ([13691d7](https://github.com/mhstoday/MHS-Today/commit/13691d75b84770cf1d01e1e3422d06aadf37890c))
* point repository links at the new organization ([bc6e48e](https://github.com/mhstoday/MHS-Today/commit/bc6e48e7f5bf77b8f5600624574929d469828159))

## [3.0.0](https://github.com/coolguy1333/MHS-Today/compare/v2.13.2...v3.0.0) (2026-12-19)


### ⚠ BREAKING CHANGES

* GET /api/admin/backup is replaced by POST /api/admin/backup { passphrase, calendarLinks }.
* GET /api/events returns 401 when signed out.
* PUT /api/friends/:id is gone, and /api/friends no longer returns classes, lunches or levels.

### Features

* archive accounts unused for a year, and when an owner marks someone as having left ([5cbc2d1](https://github.com/coolguy1333/MHS-Today/commit/5cbc2d1eda8442e2fba5e0a89ecc1140cd2a82cc))
* deploy files for a plain Linux server ([d4c51c3](https://github.com/coolguy1333/MHS-Today/commit/d4c51c34b1fad0b11183f7a7df7cfa30d4d5e06c))
* encrypt the activity log at rest and record every look at it ([a3f4a9e](https://github.com/coolguy1333/MHS-Today/commit/a3f4a9eec8371d477c4f523b6c15931126474b56))
* events are for signed-in school accounts only ([361c099](https://github.com/coolguy1333/MHS-Today/commit/361c09997c304a139f044ab07e1972308f33206f))
* friends no longer see each other's schedules, classes or lunches ([52a65ea](https://github.com/coolguy1333/MHS-Today/commit/52a65ea7b85f14a79aeb9d2cece8eeaaa44488b5))
* lock the owner's backup download with a passphrase ([b901bc0](https://github.com/coolguy1333/MHS-Today/commit/b901bc01a38f5b90ff28ab4e62a1ea1557ad0b70))
* only owners see email addresses and full Google names ([1e8201d](https://github.com/coolguy1333/MHS-Today/commit/1e8201d72309033e56d646415c8e78d3837bc8ef))
* the admin panel can live on its own address (ADMIN_HOST) ([c8960f1](https://github.com/coolguy1333/MHS-Today/commit/c8960f1a7e5577d9feb5e3eaf608e614c8ccbd4b))
* the Privacy & Terms, About page and docs say exactly what the app does ([add5134](https://github.com/coolguy1333/MHS-Today/commit/add51346bab3d33b75a2112600683fbea3aae6c6))


### Bug Fixes

* the Today page asks for events only when signed in ([b9a9f97](https://github.com/coolguy1333/MHS-Today/commit/b9a9f97311199ec99739019782f92bf2d746cf27))

## [2.13.2](https://github.com/coolguy1333/MHS-Today/compare/v2.13.1...v2.13.2) (2026-12-17)


### Bug Fixes

* keep one Google calendar on reconnect, keep guests, allow disconnect while off ([f97166b](https://github.com/coolguy1333/MHS-Today/commit/f97166b2cf3438cf55dda040aff92693b2f30f33))
* keep one Google calendar on reconnect, keep guests, allow disconnect while off ([cc16199](https://github.com/coolguy1333/MHS-Today/commit/cc1619976a7c4b05b21b4be5a5880e4f555a60b7))

## [2.13.1](https://github.com/coolguy1333/MHS-Today/compare/v2.13.0...v2.13.1) (2026-12-17)


### Bug Fixes

* calendar sync data loss, Google Tasks role checks, and the district approval documents ([b34882d](https://github.com/coolguy1333/MHS-Today/commit/b34882d98bef7dc67f6926c9d1726d58a577ab0e))
* **calendar:** a half answer from Google never deletes things in MHS Today ([7993d26](https://github.com/coolguy1333/MHS-Today/commit/7993d265b5fd6a9b241c4c5725b39a250eebb19f))
* students-only Google Tasks connect, and a fuller Download my data ([923c726](https://github.com/coolguy1333/MHS-Today/commit/923c726c33d3fda591c58ded0af1095844cee6a8))

## [2.13.0](https://github.com/coolguy1333/MHS-Today/compare/v2.12.5...v2.13.0) (2026-12-17)


### Features

* two-way Google Calendar for students and teachers, drop Google Classroom ([be1677e](https://github.com/coolguy1333/MHS-Today/commit/be1677e73c770142047802b6b416c535833dea1c))
* two-way Google Calendar for students and teachers, drop Google Classroom ([1fe77fa](https://github.com/coolguy1333/MHS-Today/commit/1fe77fa33ee5d54a1a5aea3b2985fa9f4aae4a63))

## [2.12.5](https://github.com/coolguy1333/MHS-Today/compare/v2.12.4...v2.12.5) (2026-12-17)


### Bug Fixes

* explain sign-in and Google connections for the district, add a contact address ([0f25e2a](https://github.com/coolguy1333/MHS-Today/commit/0f25e2ab4d64a0d4a7c684002171b8c3e8d42180))
* explain sign-in and Google connections for the district, add a contact address ([398eb30](https://github.com/coolguy1333/MHS-Today/commit/398eb30b226bb670a42eac384e7976e9959fbd89))

## [2.12.4](https://github.com/coolguy1333/MHS-Today/compare/v2.12.3...v2.12.4) (2026-12-15)


### Bug Fixes

* remove owner-specific setup details ([7d1cb76](https://github.com/coolguy1333/MHS-Today/commit/7d1cb7628e1b596f840f007a0176b73faaee98b5))
* remove owner-specific setup details ([0a591fc](https://github.com/coolguy1333/MHS-Today/commit/0a591fc8151b74a9cebdd4c35515d0205b464f52))

## [2.12.3](https://github.com/coolguy1333/MHS-Today/compare/v2.12.2...v2.12.3) (2026-12-14)


### Bug Fixes

* replace personal email with routing address ([e18559c](https://github.com/coolguy1333/MHS-Today/commit/e18559c217b749d9ae93fa0a7ee04d86d44b7c59))
* replace personal email with routing address ([6f96e43](https://github.com/coolguy1333/MHS-Today/commit/6f96e4311484a6681c5ad05a3f890c1a31bc56d4))

## [2.12.2](https://github.com/coolguy1333/MHS-Today/compare/v2.12.1...v2.12.2) (2026-12-14)


### Bug Fixes

* **calendar:** no repeated text, even rows, month limits and earlier days on phones ([71eeddd](https://github.com/coolguy1333/MHS-Today/commit/71eeddd3edb9a3104c1cadb91bac6e5d9a7e1ca0))
* everything left from the bug hunt (plans, calendar, spacing, addresses) ([4ee1a9f](https://github.com/coolguy1333/MHS-Today/commit/4ee1a9f41e3bac7743fbe6364d8a91526230d9be))
* keep the day, admin tab and page section in the address ([4af0ec0](https://github.com/coolguy1333/MHS-Today/commit/4af0ec04b576cb02d81faeb27b374ec1dfece044))
* **plans:** editor layout, grouped More menu, month status and locked bumps ([36155a7](https://github.com/coolguy1333/MHS-Today/commit/36155a784715540ed8e6d91f414d5378d3b9441f))
* **ui:** spacing, wrapping and wording on the remaining pages ([7ae0865](https://github.com/coolguy1333/MHS-Today/commit/7ae0865a2d8bedbd384a234f0d6c9bd2cf8e5a0e))

## [2.12.1](https://github.com/coolguy1333/MHS-Today/compare/v2.12.0...v2.12.1) (2026-12-14)


### Bug Fixes

* class names like Constructor no longer answer 500, and lesson numbers restart each school year ([670e2a3](https://github.com/coolguy1333/MHS-Today/commit/670e2a30b5fd104d6b1bf53035152f6a4c775b94))
* deeply nested requests are refused, graduation runs once a year, restore keeps push devices ([9aea36b](https://github.com/coolguy1333/MHS-Today/commit/9aea36b9152ab0cfccb6861fb99ea1290fcd7c8c))
* even spacing on every page and width, plus the bugs from the visual check ([770775e](https://github.com/coolguy1333/MHS-Today/commit/770775e5c0384f0b9dd4469f5709cfaffbbefdf0))
* one spacing scale for every gap, margin and padding, with even card rhythm ([e803fe0](https://github.com/coolguy1333/MHS-Today/commit/e803fe02ddb841569ee9f5f4a4b59df6ebc1a345))
* pages keep your place, and stop losing or hiding things ([2d6b56f](https://github.com/coolguy1333/MHS-Today/commit/2d6b56f8d6783ff392e679dd554175772959294d))
* refused event and notice edits change nothing, and events that began weeks ago can be edited ([862a743](https://github.com/coolguy1333/MHS-Today/commit/862a743b25219c08f29512671a8f31a38dee556d))
* saving the calendar never shifts day letters when year-old days off are dropped ([4930c1b](https://github.com/coolguy1333/MHS-Today/commit/4930c1bc0f00ce09bc7f77b87e9b947c6856d89f))
* school calendar reader can't be stalled by a repeat rule and reads long-running rules right ([c71a1fb](https://github.com/coolguy1333/MHS-Today/commit/c71a1fb7dc122c638e041fe18ac8b952b1024f67))
* server audit findings (audit log bypass, 500s, graduation, day letters, calendar reader) ([a64536a](https://github.com/coolguy1333/MHS-Today/commit/a64536a571affef6a6fd13ee7afad223679db5d7))
* tables that scroll sideways on a phone can be reached with the keyboard ([169d956](https://github.com/coolguy1333/MHS-Today/commit/169d95610c64128b6d543ec7b56f1e24912b504f))

## [2.12.0](https://github.com/coolguy1333/MHS-Today/compare/v2.11.0...v2.12.0) (2026-12-13)


### Features

* admin sets the last day of semester 1 and of the school year ([c27f9b9](https://github.com/coolguy1333/MHS-Today/commit/c27f9b9342777a630a74c3717c776bd4a39ec743))
* built-in school calendars (MHS, Guidance, PAC, District) on Calendar, Today and calendar links ([3098ab2](https://github.com/coolguy1333/MHS-Today/commit/3098ab2ce43a43a42071cffce33fe3bc8ffd4d5d))
* day letters are a list of fixes, so setting one never changes earlier days ([de835ce](https://github.com/coolguy1333/MHS-Today/commit/de835cec7ca10aef2d27f4429cb17934506878bd))
* every class gets lesson numbers automatically, without linking ([155dc70](https://github.com/coolguy1333/MHS-Today/commit/155dc70547ed04ea42eb44f7a4526e83699b5beb))
* planner shows one day in Days and One class, a real month, and exports and imports plans ([c6ded9e](https://github.com/coolguy1333/MHS-Today/commit/c6ded9ef9e8e5360a13aaa79f648cea3d7572253))
* semester dates, letter fixes, one-day planner views, plan export/import and school calendars ([f8697b5](https://github.com/coolguy1333/MHS-Today/commit/f8697b51eb76f4cdc2386c557efd5b0d22f4a558))


### Bug Fixes

* calendar page offers no school calendar filters when school calendars are off ([4189033](https://github.com/coolguy1333/MHS-Today/commit/418903379e5562dc9fae300bd0def11008c39bbb))

## [2.11.0](https://github.com/coolguy1333/MHS-Today/compare/v2.10.0...v2.11.0) (2026-12-10)


### Features

* ask everyone on the Today page to check their classes when semester 2 starts ([f34b796](https://github.com/coolguy1333/MHS-Today/commit/f34b796540202efd9ced4b70bb2457102190517a))
* ask everyone on the Today page to check their classes when semester 2 starts ([1ada9e6](https://github.com/coolguy1333/MHS-Today/commit/1ada9e66f936aec6d5a6cd5d45a2c307cc88dc07))

## [2.10.0](https://github.com/coolguy1333/MHS-Today/compare/v2.9.0...v2.10.0) (2026-12-10)


### Features

* sign-in link to a teacher's plans for students; drop the no-students warning ([803ff20](https://github.com/coolguy1333/MHS-Today/commit/803ff2001525e6610f6923da108990c66ef1fbd9))
* sign-in link to a teacher's plans for students; drop the no-students warning ([e14e978](https://github.com/coolguy1333/MHS-Today/commit/e14e978c70370474f777537f5660d52be132aab2))


### Bug Fixes

* exam days follow the school's final exam schedule, by color ([da055e7](https://github.com/coolguy1333/MHS-Today/commit/da055e7d17ef67f26ebdc91b232c5c9513a7dce4))
* exam days follow the school's final exam schedule, by color ([87433cd](https://github.com/coolguy1333/MHS-Today/commit/87433cd3709e6d2b33d4cf5d9e58c4d9c662743c))

## [2.9.0](https://github.com/coolguy1333/MHS-Today/compare/v2.8.1...v2.9.0) (2026-12-10)


### Features

* owners can list test accounts that sign in from outside the school domain ([313f630](https://github.com/coolguy1333/MHS-Today/commit/313f6303861c4755e82c8ffcfc728ef25e307fec))
* owners can list test accounts that sign in from outside the school domain ([39c9b9a](https://github.com/coolguy1333/MHS-Today/commit/39c9b9ac4e8b897a7249d93415b00e85b349994b))

## [2.8.1](https://github.com/coolguy1333/MHS-Today/compare/v2.8.0...v2.8.1) (2026-12-10)


### Bug Fixes

* undo keeps a renamed class's name, lunch needs a class period, advisory dot color ([088c548](https://github.com/coolguy1333/MHS-Today/commit/088c54882436305543aac509c83528405d7262d4))
* undo keeps a renamed class's name, lunch needs a class period, advisory dot color ([f967af5](https://github.com/coolguy1333/MHS-Today/commit/f967af51c730f34018739c4de5ad0f27f33e9c17))

## [2.8.0](https://github.com/coolguy1333/MHS-Today/compare/v2.7.0...v2.8.0) (2026-12-10)


### Features

* public links are for teachers only by default, and the terms page covers them ([df145e1](https://github.com/coolguy1333/MHS-Today/commit/df145e18a1f883f68e292ce4c04e2eb64b4df19e))
* public links are for teachers only by default, and the terms page covers them ([f4d0d28](https://github.com/coolguy1333/MHS-Today/commit/f4d0d2849d393731f2ac0d2ab7f89769d813ef82))

## [2.7.0](https://github.com/coolguy1333/MHS-Today/compare/v2.6.1...v2.7.0) (2026-12-10)


### Features

* custom schedule editor reflows times, moves lunch and validates ([d7afb59](https://github.com/coolguy1333/MHS-Today/commit/d7afb59c26e2e2bcf8381eb533351d4b6da31549))
* custom schedule editor reflows times, moves lunch and validates ([dc8cb87](https://github.com/coolguy1333/MHS-Today/commit/dc8cb87f8fc733b8e66c5c368ce8394643c67a15))
* planner week grid with quick edit, drag to move, day menu, bump and undo ([568a205](https://github.com/coolguy1333/MHS-Today/commit/568a205479998be953a214a765ca2f3dd14a341e))
* planner week grid with quick edit, drag to move, day menu, bump and undo ([2a55460](https://github.com/coolguy1333/MHS-Today/commit/2a55460422c3e915d4cbeb35dc87bc780bfa7062))
* plans can be titled, locked, hidden, bumped, cleared and undone ([2450916](https://github.com/coolguy1333/MHS-Today/commit/2450916463c2cc044b0a0dd26430401edbf57fc5))
* public share links for plans, calendar, schedule, groups and school pages ([be90204](https://github.com/coolguy1333/MHS-Today/commit/be9020479dbf7f685390363286cd3072a10d322c))
* public share links for plans, calendar, schedule, groups and school pages ([f405025](https://github.com/coolguy1333/MHS-Today/commit/f405025cd6468276c70b7578910f72f114b2c40a))
* show lunch as its own row in Simple mode's full schedule ([d28d0a3](https://github.com/coolguy1333/MHS-Today/commit/d28d0a3e8b48ef070720ad09627fb2f424261f19))
* show lunch as its own row in Simple mode's full schedule ([fad44fb](https://github.com/coolguy1333/MHS-Today/commit/fad44fb8642348d591548b41c79da298dab6ca98))
* undo history that survives a restart, and a teacher's own days off ([1caa841](https://github.com/coolguy1333/MHS-Today/commit/1caa8416e54bfc8715e1f37656d31144cf934110))
* undo history that survives a restart, and a teacher's own days off ([d9db7fc](https://github.com/coolguy1333/MHS-Today/commit/d9db7fc1fc362ad6f9e660d8e0d61676d3908ee7))


### Bug Fixes

* close privacy and consistency gaps found in review of share links and the planner ([157decb](https://github.com/coolguy1333/MHS-Today/commit/157decb46708a4d2ddcdf9f84c6adde3f9a033b7))
* exam days show each class in its own exam period ([0e5f52f](https://github.com/coolguy1333/MHS-Today/commit/0e5f52fa716bd256259961b05ae629b84d98e4db))
* exam days show each class in its own exam period ([55a26fb](https://github.com/coolguy1333/MHS-Today/commit/55a26fba208037485b73759a892d9377e89d75ab))

## [2.6.1](https://github.com/coolguy1333/MHS-Today/compare/v2.6.0...v2.6.1) (2026-12-05)


### Bug Fixes

* handle audit tidy-up write errors and let shutdown wait for it ([d8b3e3e](https://github.com/coolguy1333/MHS-Today/commit/d8b3e3ed589f6681910f647cdefcbd82fe3ded1f))
* handle audit tidy-up write errors and let shutdown wait for it ([a9a4134](https://github.com/coolguy1333/MHS-Today/commit/a9a413476f5352fa0d03608dd463e23f6ca6a337))
* only an owner can change an owner's role or profile ([f91be5a](https://github.com/coolguy1333/MHS-Today/commit/f91be5a051ab80cdc622377b556c46e05706757a))
* only an owner can change an owner's role or profile ([e986bb5](https://github.com/coolguy1333/MHS-Today/commit/e986bb54a387fd4131044b228ebb4984a9570b56))

## [2.6.0](https://github.com/coolguy1333/MHS-Today/compare/v2.5.0...v2.6.0) (2026-12-05)


### Features

* **plans:** delete a lesson with undo, and document lesson start date ([8a2f716](https://github.com/coolguy1333/MHS-Today/commit/8a2f716ef7539ed3feda010daa5c2c5e4634e4c6))
* **plans:** delete a lesson, docs, Days and One class checks ([245a196](https://github.com/coolguy1333/MHS-Today/commit/245a196b94c7620cfa0ecd6559bf88d8652df85f))


### Bug Fixes

* **plans:** keep skip notes out of templates and student views ([d519a42](https://github.com/coolguy1333/MHS-Today/commit/d519a425b2dd60f5d59230d84414f10db5c8e901))
* **plans:** show empty lessons in the list and left-align narrow Days links ([8edb60a](https://github.com/coolguy1333/MHS-Today/commit/8edb60aeadcc17b3f6736e2edf8289a28e36cb00))

## [2.5.0](https://github.com/coolguy1333/MHS-Today/compare/v2.4.0...v2.5.0) (2026-12-05)


### Features

* linked sections follow lessons automatically ([d1033fe](https://github.com/coolguy1333/MHS-Today/commit/d1033feea8677f1dd51bed99b290a6ee330f6187))


### Bug Fixes

* planner templates, copy week and automatic lesson sync ([c075a3f](https://github.com/coolguy1333/MHS-Today/commit/c075a3f516fd6f3826f20f6ee8c9e99be598b034))
* week templates per section, copy week from the grid, automatic lesson sync in the pop-up ([f7fe3f3](https://github.com/coolguy1333/MHS-Today/commit/f7fe3f3ae54f9a8cb498f1c04b315e59e039accc))

## [2.4.0](https://github.com/coolguy1333/MHS-Today/compare/v2.3.0...v2.4.0) (2026-12-04)


### Features

* course lessons shared across linked sections ([78f0151](https://github.com/coolguy1333/MHS-Today/commit/78f0151998d73adb19b88544958891402b371f99))
* google integrations framework for teachers, off by default ([46bc6b2](https://github.com/coolguy1333/MHS-Today/commit/46bc6b265c3fba3109db2e3e00f3defeb5d24cf8))
* google integrations framework for teachers, off by default ([4d9aded](https://github.com/coolguy1333/MHS-Today/commit/4d9aded083b34ab5a5539f14921c52f6c29b570a))
* plan agenda steps and day or week templates ([eaa5590](https://github.com/coolguy1333/MHS-Today/commit/eaa5590738aa35d9df2620b9a67ed07f50c53e3f))
* plan workspace with goal, homework, quiz, links, print and undo ([0ca403b](https://github.com/coolguy1333/MHS-Today/commit/0ca403be95256517b316b44eea5ad9fef81c1400))
* structured lesson plan fields and bulk save ([b5d7e93](https://github.com/coolguy1333/MHS-Today/commit/b5d7e9330c9f3eb56f30fc94b2c971e763066d95))
* teacher lesson plan workspace ([4ed1e4f](https://github.com/coolguy1333/MHS-Today/commit/4ed1e4f6c0cd893f0019a2ce11925442557432a9))
* teacher planner grid, lesson sync and templates ([0d83076](https://github.com/coolguy1333/MHS-Today/commit/0d830766cf3c95db104a27f47f942f85f6533aa7))
* week grid, pop-up editor, templates, lessons, steps and optional google buttons ([64b5b83](https://github.com/coolguy1333/MHS-Today/commit/64b5b836da1d1fb03113ccd08390b5f203708052))


### Bug Fixes

* make bulk plan saves and lesson changes all-or-nothing ([5d89699](https://github.com/coolguy1333/MHS-Today/commit/5d896992472f9c8e9bef5367b8de353a29ea091e))
* scope plan print styles to the plans page, document plan parts ([f2f2c05](https://github.com/coolguy1333/MHS-Today/commit/f2f2c051875deb7597cc9ffc0636a1f3295f72df))

## [2.3.0](https://github.com/coolguy1333/MHS-Today/compare/v2.2.0...v2.3.0) (2026-12-04)


### Features

* calendar page for teachers and lesson plans for their advisory ([4e91c3b](https://github.com/coolguy1333/MHS-Today/commit/4e91c3b2b4f3155f466adcab1cf44b3f7993e614))
* report button on the lesson plan line of Today ([70e1b30](https://github.com/coolguy1333/MHS-Today/commit/70e1b305e8eded7b6391558a6c01f9216458af19))
* student view uses the feed title; plans students won't see are called out ([d8247e0](https://github.com/coolguy1333/MHS-Today/commit/d8247e0cc9beab5eb2644c3194ed413f785438aa))
* teacher onboarding, calendar and advisory plans ([c4d7cef](https://github.com/coolguy1333/MHS-Today/commit/c4d7ceff104b90e9e21cdf42280f0a32e0c13ebf))
* tell teachers who approves them, when they're approved, and what's next ([7f5ccf3](https://github.com/coolguy1333/MHS-Today/commit/7f5ccf33c6c76a31a5c602cf702ddeee810bed37))
* tell the page which calendar links an app fetched lately ([85b4f4b](https://github.com/coolguy1333/MHS-Today/commit/85b4f4bafaa7b7274327a433003da0c15aff6a6b))


### Bug Fixes

* 24 px reach badge, small plan links, confirm Turn off, strip names ([4de24a6](https://github.com/coolguy1333/MHS-Today/commit/4de24a611596b4049f8eefb591606e04c0304dbc))
* a clearly different class in that color doesn't get the plans ([2848a06](https://github.com/coolguy1333/MHS-Today/commit/2848a060922bc999512140e9ec2dc6ae7049c208))
* calendars keep recent tests; advisory and custom schedules ([6385e4f](https://github.com/coolguy1333/MHS-Today/commit/6385e4f0a62145cf2e4e3860b669627ab96b755b))
* copy offer appears without reload; say who can see plans and what to leave out ([ecc8ee6](https://github.com/coolguy1333/MHS-Today/commit/ecc8ee6f759440ea60856235297d797b79822755))
* keep "waiting for an MHS Today admin" in the waiting teacher's notice ([6cb2b0d](https://github.com/coolguy1333/MHS-Today/commit/6cb2b0d2996e96faf266f9840b87edb348fb3022))
* plan caps per teacher and safer restores ([5613116](https://github.com/coolguy1333/MHS-Today/commit/56131160d20cfc1f052a22bb460d5c0ee38b8ca3))
* plans help no longer says spelling never matters ([a1cd0d5](https://github.com/coolguy1333/MHS-Today/commit/a1cd0d586488022b23fc7cddf67579f183b97606))
* plans only reach students whose class name could be that class ([b7518bc](https://github.com/coolguy1333/MHS-Today/commit/b7518bcb77682f11dfbbedd2c670ad4e2f7221a7))
* rename confirm says "the student who calls it" for one student ([49a1945](https://github.com/coolguy1333/MHS-Today/commit/49a1945832a6da92e52eeab53f1185529440d3ed))
* shared last name: advisory plans only reach students who name the teacher ([2e13159](https://github.com/coolguy1333/MHS-Today/commit/2e131591c3d5809f768952fef8d8ea1fd57afbf2))
* word filter on class names; lesson plans can be reported ([28b1acb](https://github.com/coolguy1333/MHS-Today/commit/28b1acb695ec85009d846175394847424b6ddce2))
* word filter on class names; students can report a lesson plan ([dd8fe13](https://github.com/coolguy1333/MHS-Today/commit/dd8fe13b4d96bd2bd2dc0852a940a132b3fa90fe))

## [2.2.0](https://github.com/coolguy1333/MHS-Today/compare/v2.1.1...v2.2.0) (2026-12-02)


### Features

* clearer teacher setup and lesson plans ([db749b0](https://github.com/coolguy1333/MHS-Today/commit/db749b0a360034062d12f6eaa439a0ddc745f234))


### Bug Fixes

* calendar feeds: block times, no duplicates, valid iCalendar ([7ebceeb](https://github.com/coolguy1333/MHS-Today/commit/7ebceeb22013b7635c8fa60b87ce4e4b9f2989df))
* finished periods in Simple mode and past plan rows keep readable contrast ([ec9b517](https://github.com/coolguy1333/MHS-Today/commit/ec9b51725eef8bfbfc8f9d06d6afd4703ee412f3))
* say that calendar apps keep a copy of a subscribed calendar ([5ce31b6](https://github.com/coolguy1333/MHS-Today/commit/5ce31b6a042877a53ef9cbad4e5cd542882f35e3))
* students see a lesson plan only on a day its class meets ([e4cd193](https://github.com/coolguy1333/MHS-Today/commit/e4cd193b25e23048d9d99ea1346863ee68efe9b7))
* tighter privacy for plans and calendar feeds ([5a1bd03](https://github.com/coolguy1333/MHS-Today/commit/5a1bd03245ea849b7f71f5d952b81f8dac3aa056))

## [2.1.1](https://github.com/coolguy1333/MHS-Today/compare/v2.1.0...v2.1.1) (2026-12-02)


### Bug Fixes

* copy package.json into the image so the app starts ([4742873](https://github.com/coolguy1333/MHS-Today/commit/4742873781787c5f5aa41bec95b59e743fd8f895))
* copy package.json into the image so the app starts ([f873384](https://github.com/coolguy1333/MHS-Today/commit/f873384ea33e0b9be2861dfbc053d2151f6f5eef))

## [2.1.0](https://github.com/coolguy1333/MHS-Today/compare/v2.0.1...v2.1.0) (2026-12-02)


### Features

* accessibility sweep of every page and role in the browser test ([827f2c1](https://github.com/coolguy1333/MHS-Today/commit/827f2c12e06cbedc67c5915d159c8630bcc40e68))
* health check reports the running version ([3e2cf75](https://github.com/coolguy1333/MHS-Today/commit/3e2cf75c4291c230174865ed0269194e3672861d))
* seeded local demo with npm run demo ([2aac31a](https://github.com/coolguy1333/MHS-Today/commit/2aac31ac0ff541bd81cadb5db19e0e184457f14e))
* version in the health check, a seeded demo and an accessibility sweep ([84f7588](https://github.com/coolguy1333/MHS-Today/commit/84f7588c71c0bdfd801f5bd018b13fbd27e304f2))


### Bug Fixes

* contrast, tap targets and spoken names the sweep found ([9db6421](https://github.com/coolguy1333/MHS-Today/commit/9db64213aa0b6258d5ae2c953cb447d004d5e7ab))

## [2.0.1](https://github.com/coolguy1333/MHS-Today/compare/v2.0.0...v2.0.1) (2026-11-30)


### Bug Fixes

* cap each to-do list at 500 items, finished ones included ([3503b3b](https://github.com/coolguy1333/MHS-Today/commit/3503b3b9b838fee549c6ac614f5c6cafa8c50875))
* owner-only backups, teacher approval, safer class suggestions ([ff9fbcb](https://github.com/coolguy1333/MHS-Today/commit/ff9fbcb443334e3dfda44ff789bbfbf3771d7f56))
* security and bug fixes ([491a026](https://github.com/coolguy1333/MHS-Today/commit/491a02687edbf2131a0cc4cf4003e755f96a7bd0))
* sort events once, remember day letters, rate-limit the events list ([27029c1](https://github.com/coolguy1333/MHS-Today/commit/27029c1d048ae66297675e2a6610468612a2990c))
* stop archived calendar links, cap the menu read, tidy old audit entries ([e189c79](https://github.com/coolguy1333/MHS-Today/commit/e189c79c004ade0079b8add131894372606db16a))
