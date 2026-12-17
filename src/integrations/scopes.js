'use strict';
// Every Google permission MHS Today can ever ask for, in one table. Nothing outside this table is
// requested, and nothing is requested at all unless INTEGRATIONS_GOOGLE=on. Each feature asks only for
// its own scopes, at the moment someone turns that feature on (incremental authorization): turning on
// Google Calendar never asks for Tasks, and a teacher who never turns Tasks on is never asked.
// `roles` says who may turn a feature on: students, and approved teachers.
// docs/DISTRICT-APPROVAL.md is written from this table (test/integrations.test.js keeps them in step).
const G = 'https://www.googleapis.com/auth/';

const FEATURES = {
  calendar: {
    title: 'Google Calendar',
    roles: ['student', 'teacher'],
    summary: 'Keeps a calendar called "MHS Today" in your Google Calendar in step with MHS Today, both ways: what you change there on your own things comes back here.',
    // calendar.app.created: only calendars this app made itself. It can't read, change or delete anything
    // else on someone's calendars (calendar.events would be able to touch every event).
    scopes: [`${G}calendar.app.created`],
    touches: 'Only the "MHS Today" calendar it makes. Your other calendars and events are never read or changed.'
  },
  tasks: {
    title: 'Google Tasks',
    roles: ['teacher'],
    summary: 'Adds to-dos to your own Google Tasks (for example "Grade quiz, Hour 2").',
    scopes: [`${G}tasks`],
    touches: 'A task list called "MHS Today" is created, and the to-dos you send are added to it. Your other task lists are not read.'
  }
};

const ids = () => Object.keys(FEATURES);
const scopesFor = (features) => [...new Set(features.flatMap((f) => FEATURES[f].scopes))];
// the features whose every scope is in `granted`
const grantedFeatures = (granted) => ids().filter((f) => FEATURES[f].scopes.every((s) => granted.includes(s)));
// the features someone in `role` ('student' | 'teacher') may turn on
const featuresFor = (role) => ids().filter((f) => FEATURES[f].roles.includes(role));

module.exports = { FEATURES, ids, scopesFor, grantedFeatures, featuresFor };
