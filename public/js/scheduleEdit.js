// The arithmetic behind the custom schedule editor (Admin → Calendar): moving a period, changing a
// time or the end of the school day, and keeping the rest of the day (and lunch) in step.
// Loaded by the browser (<script>) and by the tests (require). Everything here is pure: periods and
// lunches in, new periods and lunches out. Times are 'HH:MM'.
//   periods  [{ label, start, end, hour, block?, lunch?, info? }]   in time order
//   lunches  { A: { start, end }, B: …, C: … }   (inside the period lunch happens in)
(function (root) {
  'use strict';
  const MIN_PERIOD = 10; // minutes: the shortest a period can be squeezed to
  const LUNCH_HOUR = 4;
  const toMin = (t) => { const [h, m] = String(t || '').split(':').map(Number); return h * 60 + m; };
  const toTime = (n) => { const m = Math.max(0, Math.min(23 * 60 + 59, Math.round(n))); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
  const ok = (t) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
  const len = (p) => toMin(p.end) - toMin(p.start);
  const timed = (periods) => periods.every((p) => ok(p.start) && ok(p.end) && p.start < p.end);
  const fmt = (t) => { const [h, m] = t.split(':').map(Number); return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

  // Which period lunch happens in: the one marked `lunch`, else Hour 4, else none (-1).
  function lunchIndex(periods) {
    const marked = periods.findIndex((p) => p.lunch === true);
    return marked >= 0 ? marked : periods.findIndex((p) => p.hour === LUNCH_HOUR);
  }
  const shiftLunches = (lunches, delta) => Object.fromEntries(Object.entries(lunches || {}).map(([l, t]) => [l, t && ok(t.start) && ok(t.end) ? { start: toTime(toMin(t.start) + delta), end: toTime(toMin(t.end) + delta) } : t]));
  // lunches follow the period they're in: moved by as much as its start moved
  function carryLunch(before, after, lunches) {
    const a = lunchIndex(before);
    if (a < 0) return { ...(lunches || {}) };
    const host = before[a];
    const now = after.find((p) => p === host || (p.label === host.label && p.hour === host.hour && p.block === host.block && p.lunch === host.lunch && len(p) === len(host)));
    return now ? shiftLunches(lunches, toMin(now.start) - toMin(host.start)) : { ...(lunches || {}) };
  }

  // Move the period at `from` to place `to`. The day still starts when it did, every period keeps its
  // length, the passing times stay where they were in the day (the gap after the 2nd period is still
  // the gap after whatever is now 2nd), and lunch rides along inside its period.
  function move(periods, lunches, from, to) {
    if (!timed(periods) || from === to || from < 0 || to < 0 || from >= periods.length || to >= periods.length) return { periods: periods.map((p) => ({ ...p })), lunches: { ...(lunches || {}) } };
    const gaps = periods.slice(1).map((p, i) => Math.max(0, toMin(p.start) - toMin(periods[i].end)));
    const order = [...periods];
    const [x] = order.splice(from, 1);
    order.splice(to, 0, x);
    let t = toMin(periods[0].start);
    const marks = new Map();
    const out = order.map((p, i) => {
      const start = t, end = start + len(p);
      t = end + (gaps[i] || 0);
      const q = { ...p, start: toTime(start), end: toTime(end) };
      marks.set(p, q);
      return q;
    });
    const a = lunchIndex(periods);
    const delta = a >= 0 ? toMin(marks.get(periods[a]).start) - toMin(periods[a].start) : 0;
    return { periods: out, lunches: shiftLunches(lunches, delta) };
  }

  // Period `i` now runs `start` to `end`: every later period keeps its length and the passing time
  // before it, so the rest of the day slides by as much as this period's end moved. Lunch slides with
  // the period it's in.
  function retime(periods, lunches, i, start, end) {
    const out = periods.map((p) => ({ ...p }));
    if (!out[i] || !ok(start) || !ok(end)) return { periods: out, lunches: { ...(lunches || {}) } };
    const had = ok(periods[i].start) && ok(periods[i].end);
    const dEnd = had ? toMin(end) - toMin(periods[i].end) : 0, dStart = had ? toMin(start) - toMin(periods[i].start) : 0;
    out[i].start = start; out[i].end = end;
    for (let k = i + 1; k < out.length; k++) {
      if (!ok(out[k].start) || !ok(out[k].end)) continue;
      out[k].start = toTime(toMin(out[k].start) + dEnd); out[k].end = toTime(toMin(out[k].end) + dEnd);
    }
    const a = lunchIndex(periods);
    const delta = a < 0 ? 0 : a === i ? dStart : a > i ? dEnd : 0;
    return { periods: out, lunches: shiftLunches(lunches, delta) };
  }

  // School ends at `end` instead: the day still starts when it did and the passing times stay; every
  // period gets longer or shorter by the same share. When they can't all fit (each needs at least
  // 10 minutes), nothing changes and `error` says why.
  function fitEnd(periods, lunches, end) {
    const same = { periods: periods.map((p) => ({ ...p })), lunches: { ...(lunches || {}) } };
    if (!periods.length || !timed(periods) || !ok(end)) return { ...same, error: 'Fill in every period\'s times first.' };
    const first = toMin(periods[0].start), span = toMin(end) - first;
    const gaps = periods.slice(1).map((p, i) => Math.max(0, toMin(p.start) - toMin(periods[i].end)));
    const passing = gaps.reduce((a, b) => a + b, 0);
    const total = periods.reduce((a, p) => a + len(p), 0);
    const room = span - passing;
    const need = periods.length * MIN_PERIOD + passing;
    if (room < periods.length * MIN_PERIOD) {
      return { ...same, error: `${periods.length} periods and their passing time need at least ${need} minutes, but ${fmt(periods[0].start)} to ${fmt(end)} is ${Math.max(0, span)}. Pick a later end, or remove or shorten a period.` };
    }
    const scale = room / total;
    const lens = periods.map((p) => Math.max(MIN_PERIOD, Math.round(len(p) * scale)));
    // rounding (and the 10-minute floor) can leave a few minutes over or under: the longest periods absorb them
    let drift = room - lens.reduce((a, b) => a + b, 0);
    for (let guard = 0; drift !== 0 && guard < 2000; guard++) {
      const step = drift > 0 ? 1 : -1;
      const pick = lens.map((l, i) => [l, i]).filter(([l]) => step > 0 || l > MIN_PERIOD).sort((a, b) => b[0] - a[0])[guard % periods.length];
      if (!pick) continue;
      lens[pick[1]] += step; drift -= step;
    }
    let t = first;
    const out = periods.map((p, i) => { const start = t; t = start + lens[i] + (gaps[i] || 0); return { ...p, start: toTime(start), end: toTime(start + lens[i]) }; });
    // lunch keeps its place inside its period, scaled like the period
    const a = lunchIndex(periods);
    let outLunches = { ...(lunches || {}) };
    if (a >= 0) {
      const h0 = toMin(periods[a].start), h1 = toMin(out[a].start), k = lens[a] / len(periods[a]);
      outLunches = Object.fromEntries(Object.entries(lunches || {}).map(([l, x]) => [l, x && ok(x.start) && ok(x.end)
        ? { start: toTime(h1 + Math.round((toMin(x.start) - h0) * k)), end: toTime(Math.min(toMin(out[a].end), h1 + Math.round((toMin(x.end) - h0) * k))) } : x]));
    }
    return { periods: out, lunches: outLunches };
  }

  // Move every lunch by `delta` minutes, staying inside the period lunch happens in.
  function nudgeLunch(periods, lunches, delta) {
    const a = lunchIndex(periods);
    const list = Object.values(lunches || {}).filter((t) => t && ok(t.start) && ok(t.end));
    if (a < 0 || !list.length || !timed([periods[a]])) return { lunches: { ...(lunches || {}) } };
    const lo = Math.min(...list.map((t) => toMin(t.start))), hi = Math.max(...list.map((t) => toMin(t.end)));
    const d = Math.max(toMin(periods[a].start) - lo, Math.min(toMin(periods[a].end) - hi, delta)); // as far as there's room
    return { lunches: shiftLunches(lunches, d), stuck: d === 0 && delta !== 0 };
  }

  const api = { MIN_PERIOD, lunchIndex, move, retime, fitEnd, nudgeLunch, carryLunch, toMin, toTime };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MHSScheduleEdit = api;
})(typeof window !== 'undefined' ? window : globalThis);
