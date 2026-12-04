'use strict';
// Every Google permission MHS Today can ever ask for, in one table. Nothing outside this table is
// requested, and nothing is requested at all unless INTEGRATIONS_GOOGLE=on. Each feature asks only for
// its own scopes, at the moment a teacher turns that feature on (incremental authorization): turning on
// Google Calendar never asks for Classroom, and a teacher who never turns Classroom on is never asked.
// docs/DISTRICT-APPROVAL.md is written from this table (test/integrations.test.js keeps them in step).
const G = 'https://www.googleapis.com/auth/';

const FEATURES = {
  calendar: {
    title: 'Google Calendar',
    summary: 'Copies your lesson plans onto a calendar called "MHS Today lesson plans" that MHS Today makes in your Google Calendar.',
    // calendar.app.created: only calendars this app made itself. It can't read, change or delete anything
    // else on the teacher's calendars (calendar.events would be able to touch every event).
    scopes: [`${G}calendar.app.created`],
    touches: 'The lesson plans you choose to copy (class name, day, plan text). Nothing is read back except the app\'s own calendar.'
  },
  tasks: {
    title: 'Google Tasks',
    summary: 'Adds to-dos to your own Google Tasks (for example "Grade quiz, Hour 2").',
    scopes: [`${G}tasks`],
    touches: 'A task list called "MHS Today" is created, and the to-dos you send are added to it. Your other task lists are not read.'
  },
  classroom: {
    title: 'Google Classroom',
    summary: 'Lists your Classroom courses so you can link each to one of your classes, and posts announcements and assignments you write here.',
    scopes: [`${G}classroom.courses.readonly`, `${G}classroom.announcements`, `${G}classroom.coursework.students`],
    touches: 'The names of courses you teach, and the announcements and assignments you post. Student names, grades and submissions are never requested.'
  }
};

const ids = () => Object.keys(FEATURES);
const scopesFor = (features) => [...new Set(features.flatMap((f) => FEATURES[f].scopes))];
// the features whose every scope is in `granted`
const grantedFeatures = (granted) => ids().filter((f) => FEATURES[f].scopes.every((s) => granted.includes(s)));

module.exports = { FEATURES, ids, scopesFor, grantedFeatures };
