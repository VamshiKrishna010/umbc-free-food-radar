// Tests for the calendar, link and Saved helpers in frontend/script.js. The
// date, food and place work runs on the server now (tests/events-core.test.mjs);
// these tests feed script.js what the API sends.
// Run with `npm test` (or `node --test tests/`). No packages needed.
//
// script.js is a browser file wrapped in one function, so it is loaded here in a
// small fake browser (node:vm) with the clock pinned, and it hands its helpers
// out through window.__FOOD_RADAR_TEST__.

process.env.TZ = 'America/New_York';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { processEvents } from '../api/_lib/events-core.js';

const SOURCE = readFileSync(new URL('../frontend/script.js', import.meta.url), 'utf8');

function loadApp(nowIso) {
  const hook = {};
  const noop = () => {};
  const store = new Map();
  const context = {
    console,
    URL,
    URLSearchParams,
    setInterval: noop,
    clearInterval: noop,
    setTimeout: noop,
    clearTimeout: noop,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    document: {
      documentElement: { dataset: {} },
      querySelector: () => null,
      getElementById: () => null,
      addEventListener: noop,
    },
    navigator: {},
  };
  context.window = {
    __FOOD_RADAR_TEST__: hook,
    location: { search: '', origin: 'https://example.test', pathname: '/' },
    history: { replaceState: noop },
    matchMedia: () => ({ matches: false }),
    addEventListener: noop,
  };
  vm.createContext(context);
  // Pin "now": new Date() and Date.now() inside script.js return this moment.
  vm.runInContext(`
    const RealDate = Date;
    const FIXED = new RealDate(${JSON.stringify(nowIso)}).getTime();
    globalThis.Date = class extends RealDate {
      constructor(...args) { if (args.length) super(...args); else super(FIXED); }
      static now() { return FIXED; }
    };
  `, context);
  vm.runInContext(SOURCE, context, { filename: 'frontend/script.js' });
  assert.ok(hook.exports, 'script.js did not hand out its helpers');
  return hook.exports;
}

// Local wall-clock text, like "2026-12-13 18:00", so failures are easy to read.
const at = (d) => (d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : null);

const DEC_17 = '2026-12-17T12:00:00-05:00';

// Supabase rows as the page gets them: through the API's processing and JSON,
// then read back by script.js.
const fromApi = (app, rows) => app.eventsFromWire(JSON.parse(JSON.stringify(processEvents(rows, new Date(DEC_17)))));

test('localIsoDate uses the local calendar day', () => {
  const { localIsoDate } = loadApp(DEC_17);
  // 11 PM in New York is already the next day in UTC.
  assert.equal(localIsoDate(new Date('2026-12-10T23:00:00-05:00')), '2026-12-10');
  assert.equal(localIsoDate(new Date(2027, 0, 5)), '2027-01-05');
});

test('safeHttpUrl only lets http(s) links through', () => {
  const { safeHttpUrl } = loadApp(DEC_17);
  assert.equal(safeHttpUrl('https://my.umbc.edu/events/1'), 'https://my.umbc.edu/events/1');
  assert.equal(safeHttpUrl(' http://example.com/a '), 'http://example.com/a');
  for (const bad of ['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'data:text/html,<b>x</b>', 'ftp://x', 'not a url', '', null]) {
    assert.equal(safeHttpUrl(bad), '', String(bad));
  }
});

test('event ids from the URL: safe ids and old link ids', () => {
  const { isSafeId, isLegacyLinkId } = loadApp(DEC_17);
  assert.ok(isSafeId('ev_0123abcd'));
  assert.ok(isSafeId('umbc:12345'));
  assert.ok(!isSafeId('<script>'));
  assert.ok(isLegacyLinkId('https://my.umbc.edu/events/1'));
  assert.ok(!isLegacyLinkId('javascript:alert(1)'));
});

test('icsText escapes the characters calendar apps care about', () => {
  const { icsText } = loadApp(DEC_17);
  assert.equal(icsText('a,b;c\\d\ne'), 'a\\,b\\;c\\\\d\\ne');
  assert.equal(icsText(null), '');
});

test('icsFold keeps every line within 75 bytes without splitting a character', () => {
  const { icsFold } = loadApp(DEC_17);
  const folded = icsFold('DESCRIPTION:' + '🍕 pizza and é '.repeat(20));
  for (const line of folded.split('\r\n')) {
    assert.ok(Buffer.byteLength(line, 'utf8') <= 75, `line is ${Buffer.byteLength(line, 'utf8')} bytes`);
  }
  assert.equal(folded.replace(/\r\n /g, ''), 'DESCRIPTION:' + '🍕 pizza and é '.repeat(20));
});

test('buildIcs makes a valid calendar file', () => {
  const app = loadApp(DEC_17);
  const { buildIcs } = app;
  const [food, deadline] = fromApi(app, [{
    id: 'ev_food', category: 'food_event', title: "Pizza, Wings & Dean's List; party",
    date: 'Dec 18 6 - 8 PM', description: 'Line one\nLine two', link: 'javascript:alert(1)',
  }, { id: 'ev_dl', category: 'important_date', title: 'Grades due', date: '12/20/2026' }]);
  const ics = buildIcs([food, deadline], new Date('2026-12-17T17:00:00Z'));

  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'));
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!/[^\r]\n/.test(ics), 'every line ends in CRLF');
  assert.ok(ics.includes('PRODID:'));
  assert.equal(ics.match(/DTSTAMP:20261217T170000Z/g).length, 2);
  // 6 PM New York is 11 PM UTC, marked with Z.
  assert.ok(ics.includes('DTSTART:20261218T230000Z'));
  assert.ok(ics.includes('DTEND:20261219T010000Z'));
  assert.ok(ics.includes("SUMMARY:Pizza\\, Wings & Dean's List\\; party"));
  assert.ok(ics.includes('DESCRIPTION:Line one\\nLine two'));
  assert.ok(!ics.includes('javascript:'), 'unsafe links are left out');
  // A deadline with no time is an all-day event.
  assert.ok(ics.includes('DTSTART;VALUE=DATE:20261220'));
  assert.ok(ics.includes('DTEND;VALUE=DATE:20261221'));
});

test('calendar files leave out a location the source never gave', () => {
  const app = loadApp(DEC_17);
  const { buildIcs } = app;
  const [unknown, known] = fromApi(app, [
    { id: 'b', title: 'Dinner', description: 'Dinner', date: 'December 18, 2026 7 PM - 8 PM' },
    { id: 'c', title: 'Supper', description: 'Location: The Commons 331', date: 'December 18, 2026 7 PM - 8 PM' },
  ]);
  assert.ok(!buildIcs([unknown]).includes('LOCATION:'));
  assert.ok(buildIcs([known]).includes('LOCATION:The Commons 331'));
});

test('the Saved badge counts only saved events the Saved tab shows', () => {
  const app = loadApp(DEC_17);
  const { savedBadgeCount, isUpcoming } = app;
  const events = fromApi(app, [
    { id: 'past', title: 'Wellbeing lunch', description: 'Lunch', date: 'December 16, 2026 12 PM - 1 PM' },
    { id: 'today', title: 'Breakfast', description: 'Breakfast', date: 'December 17, 2026 9 AM - 10 AM' },
    { id: 'next', title: 'Pizza night', description: 'Pizza', date: 'December 18, 2026 6 PM - 8 PM' },
    { id: 'weekly', title: 'Tea time', description: 'Tea', date: 'Every Thursday' },
    { id: 'other', title: 'Talk', description: 'Talk', date: 'December 19, 2026 1 PM' },
  ]);
  const [yesterday, earlierToday, , weekly] = events;

  assert.equal(isUpcoming(yesterday), false);
  assert.equal(isUpcoming(earlierToday), true); // still listed until the day is over
  assert.equal(isUpcoming(weekly), true);

  // 'gone' is a saved id whose event is no longer in the list.
  const saved = new Set(['past', 'today', 'next', 'weekly', 'gone']);
  assert.equal(savedBadgeCount(events, saved), 3);
  assert.equal(savedBadgeCount(events, new Set()), 0);
});

test('events from the API, or from the offline copy, get real dates back', () => {
  const app = loadApp(DEC_17);
  const [timed, weekly] = fromApi(app, [
    { id: 'a', title: 'Pizza', date: 'Dec 18, 2026 6 PM - 8 PM' },
    { id: 'w', title: 'Tea', date: 'Every Thursday' },
  ]);
  assert.equal(at(timed.start), '2026-12-18 18:00');
  assert.equal(at(timed.end), '2026-12-18 20:00');
  assert.equal(weekly.start, null);
  // Bad rows are skipped, and an unreadable date is left empty.
  const odd = app.eventsFromWire([null, 'x', { title: 'no id' }, { id: 'z', start: 'not a date' }]);
  assert.equal(odd.length, 1);
  assert.equal(odd[0].start, null);
  assert.equal(app.eventsFromWire(undefined).length, 0);
});

test('a full browser storage does not hide the fresh list, and the offline copy knows its age', () => {
  const app = loadApp(DEC_17);
  const events = fromApi(app, [
    { id: 'a', title: 'Pizza', date: 'Dec 18, 2026 6 PM - 8 PM', description: 'x'.repeat(500) },
  ]);
  const store = new Map();
  const roomy = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  const savedAt = new Date('2026-12-17T15:00:00Z');
  assert.equal(app.saveOfflineCopy(events, savedAt, roomy), true);
  const copy = app.readOfflineCopy(roomy);
  assert.equal(copy.events.length, 1);
  assert.equal(at(copy.events[0].start), '2026-12-18 18:00');
  assert.equal(copy.savedAt.toISOString(), savedAt.toISOString());

  // Storage that only takes small values: the copy drops descriptions.
  const small = { ...roomy, setItem: (k, v) => { if (String(v).length > 600) throw new Error('QuotaExceededError'); store.set(k, String(v)); } };
  assert.equal(app.saveOfflineCopy(events, savedAt, small), true);
  assert.equal(app.readOfflineCopy(roomy).events[0].description, '');

  // Storage that takes nothing: no throw, and the older copy stays.
  const full = { ...roomy, setItem: () => { throw new Error('QuotaExceededError'); } };
  assert.equal(app.saveOfflineCopy(events, new Date(), full), false);
  assert.equal(app.readOfflineCopy(roomy).events.length, 1);

  // Copies from older versions were a bare array with no time.
  const old = { getItem: () => JSON.stringify([{ id: 'b', title: 'Tea' }]) };
  assert.equal(app.readOfflineCopy(old).events.map((e) => e.id).join(), 'b');
  assert.equal(app.readOfflineCopy(old).savedAt, null);
  assert.equal(app.readOfflineCopy({ getItem: () => '{oops' }).events.length, 0);

  const now = new Date('2026-12-17T18:00:00Z');
  assert.equal(app.offlineLabel(null, now), 'Offline (saved copy)');
  assert.equal(app.offlineLabel(new Date('2026-12-17T17:20:00Z'), now), 'Offline, list from 40 min ago');
  assert.equal(app.offlineLabel(savedAt, now), 'Offline, list from 3 h ago');
  assert.equal(app.offlineLabel(new Date('2026-12-14T18:00:00Z'), now), 'Offline, list from 3 days ago');
});

test('a day with no time is an all-day calendar entry, not midnight to 1 AM', () => {
  const app = loadApp(DEC_17);
  const [day, run, timedRun] = fromApi(app, [
    { id: 'd', title: 'Open house', date: 'Jan 26, 2027' },
    { id: 'r', title: 'Art show', date: 'Jan 5 - 9, 2027' },
    { id: 't', title: 'Workshop', date: 'Jan 5, 10 AM - Jan 9, 4 PM' },
  ]);
  const stamp = new Date('2026-12-17T17:00:00Z');
  const dayIcs = app.buildIcs([day], stamp);
  assert.ok(dayIcs.includes('DTSTART;VALUE=DATE:20270126'));
  assert.ok(dayIcs.includes('DTEND;VALUE=DATE:20270127'));
  assert.ok(!dayIcs.includes('DTSTART:'), 'no clock time');
  // A run of days covers every one of its days (the end day is not included).
  const runIcs = app.buildIcs([run], stamp);
  assert.ok(runIcs.includes('DTSTART;VALUE=DATE:20270105'));
  assert.ok(runIcs.includes('DTEND;VALUE=DATE:20270110'));
  const timedIcs = app.buildIcs([timedRun], stamp);
  assert.ok(timedIcs.includes('DTSTART:20270105T150000Z'));
  assert.ok(timedIcs.includes('DTEND:20270109T210000Z'));
  // Google Calendar takes the same all-day form.
  assert.ok(app.getGoogleCalendarUrl(day).includes('&dates=20270126/20270127&'));
  assert.ok(app.getGoogleCalendarUrl(run).includes('&dates=20270105/20270110&'));
  assert.ok(app.getGoogleCalendarUrl(timedRun).includes('&dates=20270105T150000Z/20270109T210000Z&'));
});

test('"Happening now" needs a real time, and a run of days counts on each day', () => {
  const app = loadApp('2027-01-07T00:30:00-05:00');
  const [dayOnly, run, timed] = app.eventsFromWire(JSON.parse(JSON.stringify(processEvents([
    { id: 'd', title: 'Open house', date: 'Jan 7, 2027' },
    { id: 'r', title: 'Art show', date: 'Jan 5 - 9, 2027' },
    { id: 't', title: 'Late snack', date: 'Jan 6, 2027 11 PM - 1 AM' },
  ], new Date('2027-01-07T00:30:00-05:00')))));
  const now = new Date('2027-01-07T00:30:00-05:00');
  // Before, the day-only event was "happening now" from midnight to 1 AM.
  assert.equal(app.isLiveNow(dayOnly, now), false);
  assert.equal(app.isLiveNow(run, now), false);
  assert.equal(app.isLiveNow(timed, now), true);
  // The art show runs Jan 5 to 9: it is on Jan 7 and Jan 9, not Jan 4 or 10.
  for (const [day, on] of [[4, false], [5, true], [7, true], [9, true], [10, false]]) {
    assert.equal(app.coversDay(run, new Date(2027, 0, day, 12)), on, `Jan ${day}`);
  }
  assert.equal(app.isUpcoming(run, new Date(2027, 0, 9, 23)), true);
  assert.equal(app.isUpcoming(run, new Date(2027, 0, 10, 1)), false);
});

test('a deadline says when it is due in words, and a break that has begun is going on', () => {
  const app = loadApp(DEC_17);
  const [brk, today, tomorrow, later, past] = fromApi(app, [
    { id: 'b', category: 'important_date', title: 'Winter break', date: '12/15/2026 \u2013 12/30/2026' },
    { id: 't', category: 'important_date', title: 'Grades due', date: '12/17/2026' },
    { id: 'm', category: 'important_date', title: 'Bill due', date: '12/18/2026' },
    { id: 'l', category: 'important_date', title: 'Drop date', date: '12/21/2026' },
    { id: 'p', category: 'important_date', title: 'Old', date: '12/15/2026' },
  ]);
  const now = new Date(DEC_17);
  assert.equal(app.deadlineCountdown(brk, now), 'Going on now, until Wed, Dec 30');
  assert.equal(app.deadlineCountdown(today, now), 'Due today');
  assert.equal(app.deadlineCountdown(tomorrow, now), 'Due tomorrow (Fri, Dec 18)');
  assert.equal(app.deadlineCountdown(later, now), 'Due in 4 days (Mon, Dec 21)');
  assert.equal(app.deadlineCountdown(past, now), 'Was due Tue, Dec 15');
});

test('deadline countdowns count the same way on every list', () => {
  const app = loadApp(DEC_17);
  const [today, tomorrow, later, past, brk, tba] = fromApi(app, [
    { id: 'a', title: 'Grades due', date: 'Dec 17, 2026', category: 'important_date' },
    { id: 'b', title: 'Pay bill', date: 'Dec 18, 2026', category: 'important_date' },
    { id: 'c', title: 'Classes start', date: 'Jan 27, 2027', category: 'important_date' },
    { id: 'd', title: 'Drop deadline', date: 'Dec 10, 2026', category: 'important_date' },
    { id: 'e', title: 'Winter break', date: 'Dec 15 - Jan 5, 2027', category: 'important_date' },
    { id: 'f', title: 'Housing form', date: 'TBA', category: 'important_date' },
  ]).sort((x, y) => x.id.localeCompare(y.id));
  const show = (d) => app.countdownParts(d).html;
  assert.equal(show(today), 'Today');
  assert.equal(show(tomorrow), '1<small>day</small>');
  assert.equal(show(later), '41<small>days</small>');
  assert.equal(show(past), 'Past');
  assert.equal(show(brk), 'Now');
  assert.equal(show(tba), 'TBA');
  // Saved deadlines used their own copy, which said "-7 days" and "0 days".
  const row = app.renderDeadlineRow(past);
  assert.match(row, />Past</);
  assert.doesNotMatch(row, /-\d/);
});
