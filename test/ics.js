'use strict';
// The calendar feeds as the walkthroughs read them: first validated by test/icscheck.js (the one RFC 5545
// checker, also used by test/ics.test.js), then flattened into events with their times turned back into
// school time. It throws on any problem, including a few stricter rules of its own (UTC times only).
//   parseIcs(text, tz) -> { props: { NAME: value }, events: [{ UID, SUMMARY, start, end, allDay, ... }] }
const cal = require('../public/js/calendar.js');
const { checkIcs } = require('./icscheck');

const NAME = /^[A-Z0-9-]+$/;
const DATE = /^(\d{4})(\d{2})(\d{2})$/;
const UTC = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;
const TEXT_PROPS = new Set(['SUMMARY', 'DESCRIPTION', 'LOCATION', 'X-WR-CALNAME']);
const ONCE = ['UID', 'DTSTAMP', 'DTSTART', 'SUMMARY']; // required, at most once, in every event here
const AT_MOST_ONCE = ['DTEND', 'DURATION', 'DESCRIPTION', 'LOCATION', 'TRANSP', 'CLASS', 'STATUS', 'SEQUENCE', 'LAST-MODIFIED', 'CREATED', 'URL'];

function fail(msg, line) { throw new Error(`ics: ${msg}${line !== undefined ? ` (line ${line + 1})` : ''}`); }

// TEXT values: only \\ \; \, \n \N escapes; no bare ; or , (RFC 5545 3.3.11)
function unescapeText(v, i) {
  let out = '';
  for (let k = 0; k < v.length; k++) {
    const c = v[k];
    if (c === '\\') {
      const n = v[++k];
      if (n === 'n' || n === 'N') out += '\n';
      else if (n === '\\' || n === ';' || n === ',') out += n;
      else fail(`bad escape \\${n}`, i);
    } else if (c === ';' || c === ',') fail(`unescaped "${c}" in a text value`, i);
    else out += c;
  }
  return out;
}

// "20261005T150000Z" or "20261005" -> { date, minutes } in school time, plus epoch ms
function when(v, isDate, tz, i) {
  if (isDate) {
    const m = DATE.exec(v); if (!m) fail(`bad DATE ${v}`, i);
    const date = `${m[1]}-${m[2]}-${m[3]}`;
    if (cal.parseDate(date) === null) fail(`impossible date ${v}`, i);
    return { date, minutes: null, ms: Date.UTC(+m[1], +m[2] - 1, +m[3]) };
  }
  const m = UTC.exec(v); if (!m) fail(`DATE-TIME must be UTC (…Z): ${v}`, i);
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, '') !== v.slice(0, 15)) fail(`impossible DATE-TIME ${v}`, i);
  const local = cal.schoolNow(tz, new Date(ms));
  return { date: local.date, minutes: Math.round(local.minutes), ms };
}

function parseIcs(text, tz = 'America/Chicago') {
  const problems = typeof text === 'string' ? checkIcs(text) : ['not text'];
  if (problems.length) fail(problems.slice(0, 5).join('; '));
  if (typeof text !== 'string' || !text.endsWith('\r\n')) fail('must end with CRLF');
  if (/[^\r]\n|\r(?!\n)/.test(text)) fail('every line must end with CRLF');
  const physical = text.slice(0, -2).split('\r\n');
  physical.forEach((l, i) => { if (Buffer.byteLength(l) > 75) fail(`line longer than 75 octets`, i); });
  // unfold: a line starting with a space or tab continues the one before
  const lines = [];
  physical.forEach((l, i) => {
    if (/^[ \t]/.test(l)) { if (!lines.length) fail('continuation without a line', i); lines[lines.length - 1].text += l.slice(1); } else lines.push({ text: l, i });
  });
  const stack = [];
  const props = {};
  const events = [];
  let ev = null;
  for (const { text: l, i } of lines) {
    const colon = l.indexOf(':');
    if (colon < 1) fail(`not "NAME:value": ${l.slice(0, 40)}`, i);
    const [name, ...params] = l.slice(0, colon).split(';');
    const value = l.slice(colon + 1);
    if (!NAME.test(name)) fail(`bad property name ${name}`, i);
    const param = Object.fromEntries(params.map((p) => { const [k, v] = p.split('='); if (!NAME.test(k || '') || v === undefined) fail(`bad parameter ${p}`, i); return [k, v]; }));
    if (/[\x00-\x08\x0a-\x1f\x7f]/.test(value)) fail('control character in a value', i);
    if (name === 'BEGIN') { stack.push(value); if (value === 'VEVENT') { if (stack.join('/') !== 'VCALENDAR/VEVENT') fail('VEVENT outside VCALENDAR', i); ev = { _count: {}, _line: i }; } continue; }
    if (name === 'END') {
      if (stack.pop() !== value) fail(`END:${value} doesn't close what was opened`, i);
      if (value === 'VEVENT') { events.push(finish(ev, tz)); ev = null; }
      continue;
    }
    if (!stack.length) fail('property outside VCALENDAR', i);
    const target = ev || props;
    if (ev) ev._count[name] = (ev._count[name] || 0) + 1;
    else if (name in props) fail(`${name} twice in the calendar`, i);
    target[name] = TEXT_PROPS.has(name) ? unescapeText(value, i) : value;
    if (ev && (name === 'DTSTART' || name === 'DTEND')) ev[`_${name}`] = { value, isDate: param.VALUE === 'DATE', i };
    if (param.VALUE && !['DATE', 'DATE-TIME', 'DURATION'].includes(param.VALUE)) fail(`odd VALUE=${param.VALUE}`, i);
  }
  if (stack.length) fail(`unclosed ${stack.join('/')}`);
  if (props.VERSION !== '2.0') fail('VERSION:2.0 is required');
  if (!props.PRODID) fail('PRODID is required');
  const uids = new Set();
  for (const e of events) { if (uids.has(e.UID)) fail(`UID ${e.UID} twice in one calendar`); uids.add(e.UID); }
  return { props, events };
}

function finish(ev, tz) {
  for (const n of ONCE) if (ev._count[n] !== 1) fail(`an event needs exactly one ${n} (has ${ev._count[n] || 0})`, ev._line);
  for (const n of AT_MOST_ONCE) if (ev._count[n] > 1) fail(`${n} more than once in an event`, ev._line);
  if (ev._count.DTEND && ev._count.DURATION) fail('DTEND and DURATION together', ev._line);
  if (!UTC.test(ev.DTSTAMP)) fail('DTSTAMP must be UTC', ev._line);
  const s = ev._DTSTART;
  const start = when(s.value, s.isDate, tz, s.i);
  let end = null;
  if (ev._DTEND) {
    if (ev._DTEND.isDate !== s.isDate) fail('DTSTART and DTEND must both be dates or both be times', ev._DTEND.i);
    end = when(ev._DTEND.value, ev._DTEND.isDate, tz, ev._DTEND.i);
    if (end.ms <= start.ms) fail(`DTEND is not after DTSTART (${ev.SUMMARY})`, ev._DTEND.i);
  }
  const out = { ...ev, start, end, allDay: s.isDate };
  for (const k of Object.keys(out)) if (k.startsWith('_')) delete out[k];
  return out;
}

module.exports = { parseIcs };
