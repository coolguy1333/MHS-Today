'use strict';
// A small RFC 5545 (iCalendar) checker for the calendar feeds, strict where calendar apps are picky.
// checkIcs(text) returns a list of problems ([] = valid) and parseIcs(text) the parsed calendar:
//   { props: [...], components: [{ name, props: [{ name, params, value }], components }] }
// It checks: CRLF line ends, lines folded at 75 octets without splitting a UTF-8 character, content
// line syntax, BEGIN/END nesting, the required properties (VERSION, PRODID; UID, DTSTAMP, DTSTART in
// each VEVENT), property counts, DATE / DATE-TIME / UTC value types, DTEND after DTSTART with the same
// value type, TZID references to a VTIMEZONE, TEXT escaping (\\ \; \, \n) and unique UIDs.

const NAME = /^[A-Za-z0-9-]+$/;
const DATE = /^(\d{4})(\d{2})(\d{2})$/;
const DATE_TIME = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/;
const TEXT_PROPS = new Set(['SUMMARY', 'DESCRIPTION', 'LOCATION', 'COMMENT', 'CONTACT', 'X-WR-CALNAME', 'X-WR-CALDESC', 'NAME', 'TZNAME']);
// properties that may appear at most once in a VEVENT (RFC 5545 3.6.1)
const ONCE_IN_EVENT = ['DTSTAMP', 'UID', 'DTSTART', 'CLASS', 'CREATED', 'DESCRIPTION', 'GEO', 'LAST-MODIFIED', 'LOCATION', 'ORGANIZER',
  'PRIORITY', 'SEQUENCE', 'STATUS', 'SUMMARY', 'TRANSP', 'URL', 'RECURRENCE-ID', 'DTEND', 'DURATION'];

// one content line -> { name, params, value } (params: { NAME: [values] })
function parseLine(line) {
  let i = 0;
  const readName = () => { const s = i; while (i < line.length && /[A-Za-z0-9-]/.test(line[i])) i++; return line.slice(s, i); };
  const name = readName();
  if (!NAME.test(name)) throw new Error(`bad property name in "${line.slice(0, 40)}"`);
  const params = {};
  while (line[i] === ';') {
    i++;
    const p = readName();
    if (!p || line[i] !== '=') throw new Error(`bad parameter in "${line.slice(0, 40)}"`);
    i++;
    const values = [];
    for (;;) {
      if (line[i] === '"') {
        const end = line.indexOf('"', i + 1);
        if (end < 0) throw new Error(`unclosed quote in "${line.slice(0, 40)}"`);
        values.push(line.slice(i + 1, end)); i = end + 1;
      } else {
        const s = i;
        while (i < line.length && !'";:,'.includes(line[i])) i++;
        values.push(line.slice(s, i));
      }
      if (line[i] !== ',') break;
      i++;
    }
    params[p.toUpperCase()] = values;
  }
  if (line[i] !== ':') throw new Error(`missing ":" in "${line.slice(0, 40)}"`);
  return { name: name.toUpperCase(), params, value: line.slice(i + 1) };
}

// the octets of the file -> unfolded content lines (and problems found on the way)
function unfold(text, problems) {
  const buf = Buffer.from(text, 'utf8');
  if (!text.endsWith('\r\n')) problems.push('the file must end with CRLF');
  if (/\r(?!\n)|(?<!\r)\n/.test(text)) problems.push('every line must end with CRLF (found a bare CR or LF)');
  const physical = [];
  let start = 0;
  for (let i = 0; i < buf.length - 1; i++) {
    if (buf[i] === 13 && buf[i + 1] === 10) { physical.push(buf.subarray(start, i)); start = i + 2; i++; }
  }
  if (start < buf.length) physical.push(buf.subarray(start));
  const dec = new TextDecoder('utf-8', { fatal: true });
  const lines = [];
  physical.forEach((b, n) => {
    if (b.length > 75) problems.push(`line ${n + 1} is ${b.length} octets (max 75)`);
    let s;
    try { s = dec.decode(b); } catch { problems.push(`line ${n + 1} splits a UTF-8 character (or is not UTF-8)`); s = b.toString('utf8'); }
    if (s[0] === ' ' || s[0] === '\t') {
      if (!lines.length) problems.push('the file starts with a continuation line');
      else lines[lines.length - 1] += s.slice(1);
    } else if (s !== '' || n < physical.length - 1) lines.push(s);
  });
  return lines;
}

function parseIcs(text, problems = []) {
  const root = { name: 'ROOT', props: [], components: [] };
  const stack = [root];
  for (const line of unfold(text, problems)) {
    let p;
    try { p = parseLine(line); } catch (e) { problems.push(e.message); continue; }
    const top = stack[stack.length - 1];
    if (p.name === 'BEGIN') {
      const c = { name: p.value.toUpperCase(), props: [], components: [] };
      top.components.push(c); stack.push(c);
    } else if (p.name === 'END') {
      if (top.name !== p.value.toUpperCase()) problems.push(`END:${p.value} closes ${top.name}`);
      else stack.pop();
    } else if (top === root) problems.push(`property ${p.name} outside VCALENDAR`);
    else top.props.push(p);
  }
  if (stack.length !== 1) problems.push(`${stack[stack.length - 1].name} is never closed`);
  return root;
}

// TEXT: only \\ \; \, \n \N escapes; no raw ; or , ; no control characters but tab
function checkText(p, where, problems) {
  const v = p.value;
  for (let i = 0; i < v.length; i++) {
    const ch = v[i];
    if (ch === '\\') {
      if (!'\\;,nN'.includes(v[i + 1] || '')) problems.push(`${where} ${p.name}: bad escape "\\${v[i + 1] || ''}"`);
      i++;
    } else if (ch === ';' || ch === ',') problems.push(`${where} ${p.name}: unescaped "${ch}"`);
    else if (/[\x00-\x08\x0a-\x1f\x7f]/.test(ch)) problems.push(`${where} ${p.name}: control character`);
  }
}
const unescapeText = (v) => v.replace(/\\([\\;,nN])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));

// a DTSTART/DTEND-like property -> { kind: 'date' | 'utc' | 'zoned' | 'floating', key } or null (problem pushed)
function when(p, where, problems, tzids) {
  const type = (p.params.VALUE || ['DATE-TIME'])[0].toUpperCase();
  if (type === 'DATE') {
    const m = DATE.exec(p.value);
    if (!m || !validYmd(m)) { problems.push(`${where} ${p.name}: "${p.value}" is not a DATE`); return null; }
    if (p.params.TZID) problems.push(`${where} ${p.name}: a DATE has no TZID`);
    return { kind: 'date', key: p.value };
  }
  if (type !== 'DATE-TIME') { problems.push(`${where} ${p.name}: VALUE=${type} is not allowed`); return null; }
  const m = DATE_TIME.exec(p.value);
  if (!m || !validYmd(m) || +m[4] > 23 || +m[5] > 59 || +m[6] > 60) { problems.push(`${where} ${p.name}: "${p.value}" is not a DATE-TIME`); return null; }
  if (p.params.TZID) {
    if (m[7]) problems.push(`${where} ${p.name}: a UTC time ("Z") can't have a TZID`);
    if (!tzids.has(p.params.TZID[0])) problems.push(`${where} ${p.name}: TZID=${p.params.TZID[0]} has no VTIMEZONE`);
    return { kind: 'zoned', key: p.value.replace('Z', '') };
  }
  return { kind: m[7] ? 'utc' : 'floating', key: p.value.replace('Z', '') };
}
function validYmd(m) {
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

function checkIcs(text, { allowFloating = false } = {}) {
  const problems = [];
  const root = parseIcs(text, problems);
  if (root.components.length !== 1 || root.components[0].name !== 'VCALENDAR') {
    problems.push('the file must hold exactly one VCALENDAR');
    return problems;
  }
  const vcal = root.components[0];
  const count = (c, n) => c.props.filter((p) => p.name === n).length;
  for (const n of ['VERSION', 'PRODID']) if (count(vcal, n) !== 1) problems.push(`VCALENDAR needs exactly one ${n}`);
  const version = vcal.props.find((p) => p.name === 'VERSION');
  if (version && version.value !== '2.0') problems.push('VERSION must be 2.0');
  for (const p of vcal.props) if (TEXT_PROPS.has(p.name)) checkText(p, 'VCALENDAR', problems);

  const tzids = new Set();
  for (const tz of vcal.components.filter((c) => c.name === 'VTIMEZONE')) {
    const id = tz.props.find((p) => p.name === 'TZID');
    if (!id) problems.push('VTIMEZONE needs a TZID'); else tzids.add(id.value);
    const parts = tz.components.filter((c) => c.name === 'STANDARD' || c.name === 'DAYLIGHT');
    if (!parts.length) problems.push('VTIMEZONE needs a STANDARD or DAYLIGHT part');
    for (const part of parts) {
      for (const n of ['DTSTART', 'TZOFFSETFROM', 'TZOFFSETTO']) if (count(part, n) !== 1) problems.push(`VTIMEZONE ${part.name} needs exactly one ${n}`);
      for (const p of part.props.filter((x) => x.name.startsWith('TZOFFSET'))) if (!/^[+-]\d{4}(\d{2})?$/.test(p.value)) problems.push(`bad ${p.name} "${p.value}"`);
    }
  }

  const uids = new Set();
  vcal.components.forEach((ev, n) => {
    if (ev.name === 'VTIMEZONE') return;
    const where = `${ev.name} #${n + 1}`;
    if (ev.name !== 'VEVENT') { problems.push(`${where}: unexpected component`); return; }
    for (const name of ONCE_IN_EVENT) if (count(ev, name) > 1) problems.push(`${where}: more than one ${name}`);
    for (const name of ['UID', 'DTSTAMP', 'DTSTART']) if (count(ev, name) !== 1) problems.push(`${where}: needs exactly one ${name}`);
    if (count(ev, 'DTEND') && count(ev, 'DURATION')) problems.push(`${where}: DTEND and DURATION together`);
    const uid = ev.props.find((p) => p.name === 'UID');
    if (uid) {
      if (!uid.value) problems.push(`${where}: empty UID`);
      if (uids.has(uid.value)) problems.push(`${where}: UID ${uid.value} is used twice`);
      uids.add(uid.value);
    }
    for (const p of ev.props) {
      if (TEXT_PROPS.has(p.name)) checkText(p, where, problems);
      if (['DTSTAMP', 'LAST-MODIFIED', 'CREATED'].includes(p.name) && !/^\d{8}T\d{6}Z$/.test(p.value)) problems.push(`${where} ${p.name}: must be a UTC DATE-TIME`);
      if (p.name === 'SEQUENCE' && !/^\d+$/.test(p.value)) problems.push(`${where} SEQUENCE: must be a non-negative integer`);
      if (p.name === 'TRANSP' && !['OPAQUE', 'TRANSPARENT'].includes(p.value)) problems.push(`${where} TRANSP: "${p.value}"`);
    }
    const s = ev.props.find((p) => p.name === 'DTSTART'), e = ev.props.find((p) => p.name === 'DTEND');
    const a = s && when(s, where, problems, tzids), b = e && when(e, where, problems, tzids);
    if (!allowFloating) for (const x of [a, b]) if (x && x.kind === 'floating') problems.push(`${where}: a floating time (no Z or TZID) means "whatever zone the reader is in"`);
    if (a && b) {
      if ((a.kind === 'date') !== (b.kind === 'date')) problems.push(`${where}: DTSTART and DTEND must both be dates or both be times`);
      else if (a.kind === b.kind && b.key <= a.key) problems.push(`${where}: DTEND must be after DTSTART`);
    }
  });
  return problems;
}

// The events of a feed as plain objects: { uid, summary, description, location, start, end, allDay, … }
// start/end: 'YYYY-MM-DD' for dates, UTC milliseconds for UTC times.
function events(text) {
  const vcal = parseIcs(text).components[0];
  const toValue = (p) => {
    if (!p) return null;
    const d = DATE.exec(p.value);
    if (d && (p.params.VALUE || [])[0] === 'DATE') return `${d[1]}-${d[2]}-${d[3]}`;
    const t = DATE_TIME.exec(p.value);
    return t && t[7] ? Date.UTC(+t[1], +t[2] - 1, +t[3], +t[4], +t[5], +t[6]) : p.value;
  };
  return vcal.components.filter((c) => c.name === 'VEVENT').map((ev) => {
    const get = (n) => ev.props.find((p) => p.name === n);
    const text = (n) => (get(n) ? unescapeText(get(n).value) : null);
    return {
      uid: get('UID') && get('UID').value, summary: text('SUMMARY'), description: text('DESCRIPTION'), location: text('LOCATION'),
      start: toValue(get('DTSTART')), end: toValue(get('DTEND')), allDay: (get('DTSTART').params.VALUE || [])[0] === 'DATE',
      transp: get('TRANSP') ? get('TRANSP').value : null, lastModified: get('LAST-MODIFIED') ? get('LAST-MODIFIED').value : null
    };
  });
}
const calendarProp = (text, name) => { const p = parseIcs(text).components[0].props.find((x) => x.name === name); return p ? unescapeText(p.value) : null; };

module.exports = { checkIcs, parseIcs, events, calendarProp, unescapeText };
