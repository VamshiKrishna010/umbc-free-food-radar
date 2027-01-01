// Tests for the server's event work in api/_lib/events-core.js: reading date
// text, finding food words and places, and merging duplicates. Run with `npm test`.
//
// The server runs in UTC, so these run in UTC too, and check that dates still
// come out on UMBC's (New York) clock.

// CORE_TEST_TZ=Asia/Kolkata npm test checks another server zone.
process.env.TZ = process.env.CORE_TEST_TZ || 'UTC';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseEventDate, extractLocation, stripLocationPrefix, areaOf, extractFoodItems,
  normalizeEvent, deduplicateEvents, processEvents, zoneParts, zonedDate,
  resolveRelativeDate, dayFromLink, repairTitle, isCanceled,
} from '../api/_lib/events-core.js';

// UMBC wall-clock text, like "2026-12-13 18:00", so failures are easy to read.
const pad = (n) => String(n).padStart(2, '0');
const at = (d) => {
  if (!d) return null;
  const p = zoneParts(d.getTime());
  return `${p.y}-${pad(p.mo + 1)}-${pad(p.d)} ${pad(p.h)}:${pad(p.mi)}`;
};

const DEC_17 = new Date('2026-12-17T12:00:00-05:00');
const JAN_5 = new Date('2027-01-05T12:00:00-05:00');

test('parseEventDate: month-name dates, with and without a year', () => {
    const cases = [
    ['Jan 20 6 PM', '2027-01-20 18:00', '2027-01-20 19:00', true], // next January, not last
    ['Nov 20', '2026-11-20 00:00', '2026-11-20 01:00', false],
    ['Oct 12, 2026 12:00 PM - 1:30 PM', '2026-10-12 12:00', '2026-10-12 13:30', true],
    ['Sept 5 3pm', '2026-09-05 15:00', '2026-09-05 16:00', true],
    ['Dec 13 6 - 8 PM', '2026-12-13 18:00', '2026-12-13 20:00', true],
    ['Dec 18 11 - 1 PM', '2026-12-18 11:00', '2026-12-18 13:00', true],
    ['Dec 12 9 PM - 1 AM', '2026-12-12 21:00', '2026-12-13 01:00', true],
    ['Dec 12 - 8 PM', '2026-12-12 20:00', '2026-12-12 21:00', true], // the 12 is the day, not an hour
    ['Dec 19 7 PM to 9 PM', '2026-12-19 19:00', '2026-12-19 21:00', true],
    ['Dec 19 doors 7 PM, show 6 PM', '2026-12-19 19:00', '2026-12-19 20:00', true],
  ];
  for (const [raw, start, end, timed] of cases) {
    const p = parseEventDate(raw, DEC_17);
    assert.equal(at(p.start), start, `${raw} start`);
    assert.equal(at(p.end), end, `${raw} end`);
    assert.equal(p.timed, timed, `${raw} timed`);
    assert.equal(p.kind, 'one_time', `${raw} kind`);
  }
});

test('parseEventDate: a year-less December date read in January is last December', () => {
    assert.equal(at(parseEventDate('Dec 18').start), '2026-12-18 00:00');
  assert.equal(at(parseEventDate('Feb 2 5 PM').start), '2027-02-02 17:00');
});

test('parseEventDate: "4:00 PM-5:30 PM" is not read as a -5:30 zone or the year 2001', () => {
  // Date() reads "PM-5:30" as an offset and a date with no year as 2001
  // ("Build to Heal" on Dec 8 showed as Dec 9, 2001 at 9:30 PM).
  const cases = [
    ['Tuesday, December 8 4:00 PM-5:30 PM', '2026-12-08 16:00', '2026-12-08 17:30'],
    ['Tuesday, December 8, 2026 4:00 PM-5:30 PM', '2026-12-08 16:00', '2026-12-08 17:30'],
    ['Dec 8 4:30-5:30 PM', '2026-12-08 16:30', '2026-12-08 17:30'],
    ['Jan 12 11:00 AM-12:30 PM', '2027-01-12 11:00', '2027-01-12 12:30'],
    ['Sat, 12 Dec 2026 18:00:00 -0500', '2026-12-12 18:00', '2026-12-12 19:00'],
    ['12-01-2026 6:00 PM', '2026-12-01 18:00', '2026-12-01 19:00'],
  ];
  for (const [raw, start, end] of cases) {
    const p = parseEventDate(raw, DEC_17);
    assert.equal(at(p.start), start, `${raw} start`);
    assert.equal(at(p.end), end, `${raw} end`);
  }
});

test('parseEventDate: slash and ISO dates', () => {
    const cases = [
    ['12/10/2026', '2026-12-10 09:00', '2026-12-10 10:00', false],
    ['12/10/26', '2026-12-10 09:00', '2026-12-10 10:00', false],
    ['1/5/99', '1999-01-05 09:00', '1999-01-05 10:00', false],
    ['12/12/2026 6 PM', '2026-12-12 18:00', '2026-12-12 19:00', true],
    ['12/12/2026 2:15 PM - 3:45 PM', '2026-12-12 14:15', '2026-12-12 15:45', true],
    ['2026-12-18', '2026-12-18 09:00', '2026-12-18 10:00', false], // a UMBC day, not UTC midnight
    ['2026-12-18 18:00', '2026-12-18 18:00', '2026-12-18 19:00', true], // no zone: UMBC's clock
    ['2026-12-18T23:00:00Z', '2026-12-18 18:00', '2026-12-18 19:00', true], // an exact moment
    ['2026-12-18T18:00:00-05:00', '2026-12-18 18:00', '2026-12-18 19:00', true],
  ];
  for (const [raw, start, end, timed] of cases) {
    const p = parseEventDate(raw, DEC_17);
    assert.equal(at(p.start), start, `${raw} start`);
    assert.equal(at(p.end), end, `${raw} end`);
    assert.equal(p.timed, timed, `${raw} timed`);
  }
});

test('parseEventDate: "noon" and "midnight" are times', () => {
  const cases = [
    ['Jan 12 noon', '2027-01-12 12:00', '2027-01-12 13:00'],
    ['Jan 12, 2027 Noon - 1 PM', '2027-01-12 12:00', '2027-01-12 13:00'], // was 1 to 2 PM
    ['Jan 12, 2027 12 noon - 2 PM', '2027-01-12 12:00', '2027-01-12 14:00'],
    ['Jan 12 10 AM - noon', '2027-01-12 10:00', '2027-01-12 12:00'],
    ['Jan 12 9 PM - midnight', '2027-01-12 21:00', '2027-01-13 00:00'],
    ['1/12/2027 11 AM - Noon', '2027-01-12 11:00', '2027-01-12 12:00'],
    ['Jan 12 afternoon', '2027-01-12 00:00', '2027-01-12 01:00'], // "afternoon" is no time
  ];
  for (const [raw, start, end] of cases) {
    const p = parseEventDate(raw, DEC_17);
    assert.equal(at(p.start), start, `${raw} start`);
    assert.equal(at(p.end), end, `${raw} end`);
  }
});

test('parseEventDate: a dash date\'s year is not a time zone', () => {
  // "-2026" looked like a UTC offset, so this was midnight UTC: 7 PM Nov 30 at UMBC.
  const p = parseEventDate('12-01-2026', DEC_17);
  assert.equal(at(p.start), '2026-12-01 00:00');
  assert.equal(p.timed, false);
  assert.equal(at(parseEventDate('2026-12-18T18:00:00.000-05:00', DEC_17).start), '2026-12-18 18:00');
});

test('parseEventDate: a run of days lasts until its last day ends', () => {
  const cases = [
    // [text, start, end, timed]
    ['Jan 5 - 9, 2027', '2027-01-05 00:00', '2027-01-10 00:00', false],
    ['Jan 5 - Jan 9, 2027', '2027-01-05 00:00', '2027-01-10 00:00', false],
    ['Jan 5 - 9', '2027-01-05 00:00', '2027-01-10 00:00', false], // no year: the nearest one
    ['Mon, Jan 5 to Fri, Jan 9', '2027-01-05 00:00', '2027-01-10 00:00', false],
    ['Dec 30, 2026 \u2013 Jan 2, 2027', '2026-12-30 00:00', '2027-01-03 00:00', false],
    ['Dec 30 - Jan 2', '2026-12-30 00:00', '2027-01-03 00:00', false], // into next year
    ['Jan 31 - Feb 2, 2027', '2027-01-31 00:00', '2027-02-03 00:00', false],
    ['Jan 5, 10 AM - Jan 9, 4 PM', '2027-01-05 10:00', '2027-01-09 16:00', true],
    ['Jan 5 - 9, 6 - 8 PM', '2027-01-05 18:00', '2027-01-09 20:00', true],
    ['1/12/2027 \u2013 1/15/2027', '2027-01-12 09:00', '2027-01-16 00:00', false], // the Registrar's ranges
    ['12/30/2026 - 1/2/2027', '2026-12-30 09:00', '2027-01-03 00:00', false],
  ];
  for (const [raw, start, end, timed] of cases) {
    const p = parseEventDate(raw, DEC_17);
    assert.equal(at(p.start), start, `${raw} start`);
    assert.equal(at(p.end), end, `${raw} end`);
    assert.equal(p.timed, timed, `${raw} timed`);
    assert.equal(p.multi_day, true, `${raw} multi_day`);
    assert.equal(p.kind, 'one_time', `${raw} kind`);
  }
  // Not runs of days: a time after the dash, the same day twice, an overnight
  // event, and a "range" longer than a year.
  for (const [raw, start, end] of [
    ['Dec 12 - 8 PM', '2026-12-12 20:00', '2026-12-12 21:00'],
    ['Jan 5 - 9 PM', '2027-01-05 21:00', '2027-01-05 22:00'],
    ['Jan 12 - 12', '2027-01-12 00:00', '2027-01-12 01:00'],
    ['Dec 12, 2026 9:00 PM - Dec 13, 2026 1:00 AM', '2026-12-12 21:00', '2026-12-13 01:00'],
    ['Aug 25, 2026 - May 20, 2028', '2026-08-25 00:00', '2026-08-25 01:00'],
  ]) {
    const p = parseEventDate(raw, DEC_17);
    assert.equal(at(p.start), start, `${raw} start`);
    assert.equal(at(p.end), end, `${raw} end`);
    assert.ok(!p.multi_day, `${raw} is not multi_day`);
  }
});

test('a run of days is sent with multi_day, single days without it', () => {
  const [run, one] = processEvents([
    { id: 'a', title: 'Art show', date: 'Jan 5 - 9, 2027' },
    { id: 'b', title: 'Talk', date: 'Jan 5, 2027 6 PM' },
  ], DEC_17);
  assert.equal(run.multi_day, true);
  assert.equal(run.end, '2027-01-10T05:00:00Z');
  assert.equal('multi_day' in one, false);
});

test('parseEventDate: weekly, ongoing and empty dates', () => {
    const weekly = parseEventDate('Every Monday and Sunday 5 PM', DEC_17);
  assert.equal(weekly.kind, 'recurring');
  assert.equal(weekly.start, null);
  assert.deepEqual([...weekly.weekdays].sort(), [0, 1]);
  assert.deepEqual([...parseEventDate('Every Thursday 2:15 PM - 2:45 PM').weekdays], [4]);
  for (const raw of ['Ongoing', 'TBA', 'Check RAC website', '', null, 'sometime soon']) {
    const p = parseEventDate(raw, DEC_17);
    assert.equal(p.kind, 'ongoing', String(raw));
    assert.equal(p.start, null, String(raw));
  }
});

test('extractLocation finds campus buildings', () => {
    assert.equal(extractLocation('anything', '  Commons 331 '), 'Commons 331');
  assert.equal(extractLocation('Join us in the Skylight Room for pizza'), 'Skylight Room');
  assert.equal(extractLocation('Talk in ITE 104'), 'ITE 104');
  assert.equal(extractLocation('Meet at the RAC'), 'RAC');
  assert.equal(extractLocation('No place here'), 'Location not listed');
  assert.equal(extractLocation(''), 'Location not listed');
});

test('extractLocation stops at the words after a room', () => {
    assert.equal(extractLocation('University Center: Ballroom for pizza'), 'University Center: Ballroom');
  assert.equal(extractLocation('Commons: 331 from 7 PM'), 'Commons: 331');
  assert.equal(extractLocation('UC: 312 7 PM to 9 PM'), 'UC: 312');
  assert.equal(extractLocation('In the Commons: Skylight Room and Fireside Lounge'), 'The Commons: Skylight Room');
  assert.equal(extractLocation('Commons: Main Street Cafe Area Downstairs Lounge'), 'Commons: Main Street Cafe Area');
  assert.equal(extractLocation('Stop by the RAC, then grab food'), 'RAC');
  // A time after a building is not a room number.
  assert.equal(extractLocation('ITE 230pm session'), 'ITE');
  assert.equal(extractLocation('Engineering 2026 kickoff'), 'Engineering');
});

test('areaOf groups locations by building for the Near filter', () => {
    const cases = [
    ['The Commons 331', 'The Commons'], ['Skylight Room', 'The Commons'],
    ['University Center 312', 'University Center'], ['UC Ballroom', 'University Center'],
    ['Retriever Activities Center', 'RAC'], ['RAC Main Gym', 'RAC'],
    ['AOK Library Gallery', 'Library'], ['Albin O. Kuhn Library, 7th floor', 'Library'],
    ['ITE 104', 'ITE'], ['Information Technology and Engineering 233', 'ITE'],
    ['Engineering 023', 'Engineering'],
    ['Chesapeake Employers Insurance Arena', 'Event Center'], ['Chesapeake Hall lobby', 'Residence halls'],
    ['Performing Arts and Humanities Building 216', 'Performing Arts'],
    ['Fine Arts Recital Hall', 'Fine Arts'], ['Public Policy 105', 'Public Policy'],
    ['ILSB 233', 'ILSB'], ['Math & Psychology 101', 'Math & Psychology'],
    ['Meyerhoff Chemistry 030', 'Sciences'], ['Sondheim 207', 'Sondheim'], ['Sherman Hall', 'Sherman'],
    ['Lecture Hall 5', 'Lecture halls'], ['Patapsco Hall', 'Residence halls'],
    ['Zoom', 'Online'], ['Online (Webex)', 'Online'], ['Commons 331 or Zoom', 'The Commons'],
    ['Baltimore Inner Harbor', 'Somewhere else'], ['Cafe on campus', 'Somewhere else'],
    ['UMBC Campus', 'Not listed'], ['Location not listed', 'Not listed'], ['', 'Not listed'], ['TBA', 'Not listed'],
    ['Stem & Vine', 'Somewhere else'],
  ];
  for (const [loc, area] of cases) assert.equal(areaOf(loc), area, loc);
  // "uc" and "rac" inside ordinary words are not the buildings.
  assert.equal(areaOf('Educators lounge, Rachel Carson room'), 'Somewhere else');
  // Away games from the athletics feed name the other school's town and state.
  assert.equal(areaOf('UC Davis Activities and Recreation Center, Davis, CA'), 'Somewhere else');
  assert.equal(areaOf('Chesapeake Employers Insurance Arena, Catonsville, MD'), 'Event Center');
  assert.equal(areaOf('Agganis Arena, Boston, MA'), 'Somewhere else');
  // Places from umbc.edu's calendar feed.
  assert.equal(areaOf('UMBC Main Campus'), 'Not listed');
  assert.equal(areaOf('Main Campus'), 'Not listed');
  assert.equal(areaOf('Earl and Darielle Linehan Concert Hall'), 'Performing Arts');
  assert.equal(areaOf('Black Box Theatre'), 'Performing Arts');
  assert.equal(areaOf('Center for Art, Design, and Visual Culture (CADVC)'), 'Fine Arts');
  assert.equal(areaOf('Library and Gallery, Albin O. Kuhn : 105'), 'Library');
  assert.equal(areaOf('Hippodrome Theatre, Baltimore, MD'), 'Somewhere else');
});

test('a "Location:" line from the scraper is the place, and is cut from the description', () => {
    assert.equal(extractLocation('Location: Stem & Vine \u2014 Feast of the Seven Fishes. Tickets from $85.00'), 'Stem & Vine');
  assert.equal(extractLocation('Location: Fine Arts Recital Hall'), 'Fine Arts Recital Hall');
  assert.equal(extractLocation('Location: Commons - 331 \u2014 Free pizza'), 'Commons - 331');
  // Without the line, the old building search still works.
  assert.equal(extractLocation('Free pizza in the Skylight Room'), 'Skylight Room');
  assert.equal(stripLocationPrefix('Location: Stem & Vine \u2014 Feast. Tickets from $85.00'), 'Feast. Tickets from $85.00');
  assert.equal(stripLocationPrefix('Location: Fine Arts Recital Hall'), '');
  assert.equal(stripLocationPrefix('No line here'), 'No line here');

  const paid = normalizeEvent({ id: 'a', title: 'Feast', description: 'Location: Stem & Vine \u2014 Feast. Tickets from $85.00', source: 'Eventbrite' });
  assert.equal(paid.location, 'Stem & Vine');
  assert.equal(paid.location_known, true);
  assert.equal(paid.area, 'Somewhere else');
  assert.equal(paid.description, 'Feast. Tickets from $85.00');

  const unknown = normalizeEvent({ id: 'b', title: 'Feast of the Seven Fishes Pairing Dinner', description: 'Feast of the Seven Fishes Pairing Dinner', source: 'Eventbrite' });
  assert.equal(unknown.location, 'Location not listed');
  assert.equal(unknown.location_known, false);
  assert.equal(unknown.area, 'Not listed');
});

test('extractFoodItems names real food words only', () => {
    assert.deepEqual([...extractFoodItems('Free pizza and cookies after the talk', '')].sort(), ['Cookies', 'Pizza']);
  assert.deepEqual([...extractFoodItems('Bubble tea social', '')], ['Tea']);
  assert.deepEqual([...extractFoodItems('Fresh produce giveaway', '')], ['Produce']);
  assert.deepEqual([...extractFoodItems('Donuts with the dean', '')], ['Donuts']);
  // Food words hidden inside other words are not food.
  for (const text of [
    'Team meeting in the Steam lab', 'Theatre production auditions', 'Students will produce a short film',
    'Sodality fall gathering', 'Tacoma alumni call', 'Instead of class, a teaching workshop',
  ]) {
    assert.deepEqual([...extractFoodItems(text, '')], [], text);
  }
  // With nothing found, the scraper's keyword is used.
  assert.deepEqual([...extractFoodItems('Come hang out', 'Free food')], ['Free food']);
});

test('zonedDate follows daylight saving time in New York', () => {
  assert.equal(zonedDate(2026, 11, 18, 18, 0).toISOString(), '2026-12-18T23:00:00.000Z'); // EST, UTC-5
  assert.equal(zonedDate(2027, 6, 4, 18, 0).toISOString(), '2027-07-04T22:00:00.000Z'); // EDT, UTC-4
  assert.equal(zonedDate(2027, 2, 14, 12, 0).toISOString(), '2027-03-14T16:00:00.000Z'); // the day clocks go forward
  assert.equal(zonedDate(2026, 11, 31 + 1, 1, 0).toISOString(), '2027-01-01T06:00:00.000Z'); // day rolls into next year
  assert.equal(at(parseEventDate('Jul 4, 2027 9 PM', DEC_17).start), '2027-07-04 21:00');
});

test('a date read just before midnight in New York is still that day there', () => {
  // 11:30 PM Dec 31 in New York is already Jan 1 in UTC (the server's clock).
  const lateNight = new Date('2026-12-31T23:30:00-05:00');
  assert.equal(at(parseEventDate('Jun 20', lateNight).start), '2027-06-20 00:00');
  assert.equal(at(parseEventDate('Jul 5', lateNight).start), '2026-07-05 00:00');
});

test('duplicates from two sources merge into one event', () => {
  const rows = [
    { id: 'a', title: 'Pizza Night!', date: 'Dec 18, 2026 6 PM - 8 PM', link: 'https://my3.my.umbc.edu/groups/x/events/123', description: 'Pizza', category: 'campus_event' },
    { id: 'b', title: 'Pizza night', date: 'Dec 18, 2026 6 PM', link: 'https://my.umbc.edu/events/123/', description: 'Location: The Commons \u2014 Free pizza and soda for everyone', category: 'food_event' },
    { id: 'c', title: 'Pizza night', date: 'Dec 19, 2026 6 PM', link: 'https://example.com/other', description: 'Pizza' },
  ];
  const merged = deduplicateEvents(rows.map((r) => normalizeEvent(r, DEC_17)));
  assert.equal(merged.length, 2);
  const one = merged.find((e) => e.id === 'a');
  assert.equal(one.category, 'food_event');
  assert.equal(one.location, 'The Commons');
  assert.equal(one.area, 'The Commons');
  assert.equal(one.link, 'https://my.umbc.edu/events/123/'); // the my3 link is swapped for the plain one
  assert.deepEqual([...one.food_items].sort(), ['Pizza', 'Soda']);
  assert.ok(one.alt_keys.includes('b'));
});

test('processEvents sends ready events as small JSON', () => {
  const out = processEvents([
    { id: 'f', title: 'Free bagels', date: 'Dec 18, 2026 9 AM - 10 AM', description: 'Bagels in the Commons', category: 'food_event', food_keyword: 'bagel', updated_at: '2026-12-17T10:00:00Z' },
    { id: 'w', title: 'Tea time', date: 'Every Thursday', description: '' },
    null,
    'not a row',
  ], DEC_17);
  assert.equal(out.length, 2);
  const [food, weekly] = out;
  assert.equal(food.start, '2026-12-18T14:00:00Z');
  assert.equal(food.end, '2026-12-18T15:00:00Z');
  assert.equal(food.timed, true);
  assert.equal(food.kind, 'one_time');
  assert.deepEqual(food.food_items, ['Bagels']);
  assert.equal(food.location, 'The Commons');
  assert.equal(food.area, 'The Commons');
  assert.equal('food_keyword' in food, false);
  assert.equal('updated_at' in food, false);
  assert.equal('alt_keys' in food, false);
  assert.equal(weekly.kind, 'recurring');
  assert.deepEqual(weekly.weekdays, [4]);
  assert.equal('start' in weekly, false);
  assert.equal('description' in weekly, false);
  assert.equal('location_known' in weekly, false);
  assert.equal('timed' in weekly, false);
  // It survives a trip through JSON unchanged.
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out);
  assert.deepEqual(processEvents(undefined), []);
});

test('resolveRelativeDate reads "Today", "Tomorrow" and weekdays against the day the row was saved', () => {
  // 9:30 PM in Baltimore on Tue Dec 22 is already Dec 23 in UTC: the day is still the 22nd.
  const saved = '2026-12-23T02:30:00Z';
  const cases = [
    ['Today 2 PM', 'Dec 22, 2026 2 PM'],
    ['Tonight 9 PM', 'Dec 22, 2026 9 PM'],
    ['Tomorrow \u2022 6:00 PM', 'Dec 23, 2026 6:00 PM'],
    ['Thu', 'Dec 24, 2026'],
    ['Tue 1 PM', 'Dec 22, 2026 1 PM'],
    ['Mon', 'Dec 28, 2026'],
    ['Thursday 5:30 PM', 'Dec 24, 2026 5:30 PM'],
    ['Thurs 4 PM', 'Dec 24, 2026 4 PM'],
    // Left alone: a real date, a weekly event, a badge, nothing to read.
    ['Thu, Dec 24 6 PM', 'Thu, Dec 24 6 PM'],
    ['Monday, 12/28/2026', 'Monday, 12/28/2026'],
    ['Every Tuesday', 'Every Tuesday'],
    ['Saturdays', 'Saturdays'],
    ['Trending', 'Trending'],
    ['TBA', 'TBA'],
  ];
  for (const [text, want] of cases) assert.equal(resolveRelativeDate(text, saved), want, text);
  // With no save time there is nothing to count from.
  assert.equal(resolveRelativeDate('Today 2 PM', undefined), 'Today 2 PM');
  assert.equal(resolveRelativeDate('Today 2 PM', 'not a time'), 'Today 2 PM');
});

test('"Today" and "Tomorrow" rows get real dates, and the same event saved on two days merges', () => {
  const out = processEvents([
    { id: 'a', link: 'https://www.eventbrite.com/e/nutcracker-1', title: 'Modern Nutcracker Ballet', date: 'Tomorrow \u2022 6:00 PM', updated_at: '2026-12-21T15:00:00Z', source: 'Eventbrite' },
    { id: 'b', link: 'https://www.eventbrite.com/e/nutcracker-1', title: 'Modern Nutcracker Ballet', date: 'Today \u2022 6:00 PM', updated_at: '2026-12-22T15:00:00Z', source: 'Eventbrite' },
    { id: 'c', title: 'Accommodations in the Workplace', date: 'Today 2 PM', updated_at: '2026-11-18T15:00:00Z' },
  ], DEC_17);
  assert.equal(out.length, 2);
  assert.equal(out[0].start, '2026-12-22T23:00:00Z');
  assert.equal(out[0].kind, 'one_time');
  assert.deepEqual(out[0].alt_keys, ['b', 'https://www.eventbrite.com/e/nutcracker-1']);
  assert.equal(out[1].start, '2026-11-18T19:00:00Z');
});

test('Patch events take their day from the link when the date is TBA', () => {
  const link = 'https://patch.com/maryland/baltimore/calendar/event/20261115/b7017c22/plant-medicine-podcast';
  assert.equal(dayFromLink(link), '2026-11-15');
  assert.equal(dayFromLink('https://patch.com/maryland/baltimore/calendar'), '');
  assert.equal(dayFromLink('https://evil.example/calendar/event/20261115/x/'), '');
  assert.equal(dayFromLink('https://patch.com/a/calendar/event/20261340/x/'), '');
  const ev = normalizeEvent({ id: 'p', title: 'Podcast', date: 'TBA', link, source: 'Patch' }, DEC_17);
  assert.equal(at(ev.start), '2026-11-15 09:00');
  assert.equal(ev.kind, 'one_time');
  assert.equal(ev.timed, false);
  // A date the card did give wins over the link.
  const dated = normalizeEvent({ id: 'q', title: 'Podcast', date: 'Nov 16, 2026 7 PM', link }, DEC_17);
  assert.equal(at(dated.start), '2026-11-16 19:00');
});

test('myUMBC rows saved with the card time as title get their title, time and place back', () => {
    const cases = [
        ['4 PM', 'Mar 10', 'Mar 10 · 4 PM Maryland Technology Internship Program Hiring Event Online Paw · 1 signup',
            'Maryland Technology Internship Program Hiring Event', 'Mar 10 4 PM', 'Online'],
        ['2:30 PM', 'Jan 13', 'Jan 13 · 2:30 PM Tips, Tricks, and Final Policy Q&A Administration : 101 Paw · 15 signups',
            'Tips, Tricks, and Final Policy Q&A', 'Jan 13 2:30 PM', 'Administration : 101'],
        ['10 AM', 'Jan 21', 'Jan 21 · 10 AM How I Use Gradescope: Lessons from Five UMBC Instructors Online 3 paws · 5 signups',
            'How I Use Gradescope: Lessons from Five UMBC Instructors', 'Jan 21 10 AM', 'Online'],
        ['11:30 AM', 'Dec 2', 'Dec 2 · 11:30 AM Lunch @ The Light The Commons : Skylight 6 paws · 24 signups',
            'Lunch @ The Light', 'Dec 2 11:30 AM', 'The Commons : Skylight'],
        ['1 PM', 'Dec 3', 'Dec 3 · 1 PM The Art of the Book Library and Gallery, Albin O. Kuhn : Library Gallery 5 paws · 1 signup',
            'The Art of the Book', 'Dec 3 1 PM', 'Library and Gallery, Albin O. Kuhn : Library Gallery'],
        ['8 AM', 'New', 'New Tomorrow 8 AM Flash Sale! 30% off Logo Items and Yum Shoppe Bookstore Paw',
            'Flash Sale! 30% off Logo Items and Yum Shoppe Bookstore', 'Tomorrow 8 AM', ''],
    ];
    for (const [title, date, description, wantTitle, wantDate, wantPlace] of cases) {
        const got = repairTitle({ title, date, description, source: 'myUMBC' });
        assert.equal(got.title, wantTitle);
        assert.equal(got.date, wantDate);
        assert.equal(got.location || '', wantPlace);
    }
    // A real title, or a time title with no card text to read, is left alone.
    const fine = { title: 'Pizza with the Provost', date: 'Jan 5', description: 'Jan 5 · 4 PM x y z' };
    assert.equal(repairTitle(fine), fine);
    assert.equal(repairTitle({ title: '4 PM', date: 'Jan 5', description: '' }).title, '4 PM');

    const ev = processEvents([{ id: 'x', title: '2:30 PM', date: 'Jan 13', source: 'myUMBC',
        description: 'Jan 13 · 2:30 PM Tips, Tricks, and Final Policy Q&A Administration : 101 Paw · 15 signups' }], DEC_17)[0];
    assert.equal(ev.title, 'Tips, Tricks, and Final Policy Q&A');
    assert.equal(at(new Date(ev.start)), '2027-01-13 14:30');
    assert.equal(ev.timed, true);
    assert.equal(ev.location, 'Administration : 101');
    assert.equal('title_repaired' in ev, false);
});

test('Eventbrite "Tickets" rows take the event name from the link and merge into the real copy', () => {
    const link = 'https://www.eventbrite.com/e/its-all-about-the-children-kwanzaa-celebration-tickets-2002171795738';
    assert.equal(repairTitle({ title: 'Tickets', link }).title, 'Its All About The Children Kwanzaa Celebration');
    assert.equal(repairTitle({ title: 'GET TICKETS', link: 'https://example.com/e/x-tickets-1234567' }).title, 'GET TICKETS');

    const date = 'Sat, Dec 26 • 6:00 PM';
    const rows = [
        { id: 'a', title: 'Tickets', date, link, description: 'Tickets', source: 'Eventbrite' },
        { id: 'b', title: "It's all About the Children: Kwanzaa Celebration", date, link: link + '?aff=ebdssbdestsearch',
          description: "Location: 2100 Ashland Ave — It's all About the Children: Kwanzaa Celebration. Tickets from $10.00", source: 'Eventbrite' },
    ];
    for (const order of [rows, [...rows].reverse()]) {
        const out = processEvents(order, DEC_17);
        assert.equal(out.length, 1);
        assert.equal(out[0].title, "It's all About the Children: Kwanzaa Celebration");
        assert.equal(out[0].location, '2100 Ashland Ave');
    }
    // A "Tickets" row with no real copy still shows the event's name.
    const lone = processEvents([rows[0]], DEC_17);
    assert.equal(lone[0].title, 'Its All About The Children Kwanzaa Celebration');
});

test('an undated Eventbrite copy folds into the dated copy of the same event', () => {
    const link = 'https://www.eventbrite.com/e/the-bygone-ball-tickets-1234567890';
    const rows = [
        { id: 'old', title: 'The Bygone Ball', date: 'TBA', link: link + '?aff=x', description: 'The Bygone Ball. Tickets from $60.00',
          source: 'Eventbrite', updated_at: '2026-12-30T15:00:00Z' },
        { id: 'new', title: 'The Bygone Ball', date: 'Saturday • 9:00 PM', link,
          description: 'Location: The Belvedere — The Bygone Ball. Tickets from $60.00', source: 'Eventbrite', updated_at: '2026-12-31T15:00:00Z' },
    ];
    for (const order of [rows, [...rows].reverse()]) {
        const out = processEvents(order, DEC_17);
        assert.equal(out.length, 1);
        assert.equal(out[0].id, 'new');
        assert.equal(out[0].location, 'The Belvedere');
        assert.ok(out[0].alt_keys.includes('old'));
    }
    // With no dated copy, the undated one still shows.
    assert.equal(processEvents([rows[0]], DEC_17).length, 1);
    // Two different Eventbrite events stay apart.
    const other = { ...rows[0], id: 'x', link: 'https://www.eventbrite.com/e/other-party-tickets-9999999999' };
    assert.equal(processEvents([other, rows[1]], DEC_17).length, 2);
});

test('myUMBC counters ("6 paws", "24 signups") are not part of a room', () => {
    assert.equal(extractLocation('Lunch @ The Light The Commons : Skylight 6 paws · 24 signups'), 'The Commons: Skylight');
    assert.equal(extractLocation('Study break at Commons: Ballroom 2 signups'), 'Commons: Ballroom');
});

test('repairTitle: UMBC Tickets rows saved as "GET TICKETS" get their name, place and time', () => {
  const link = 'https://umbctickets.universitytickets.com/w/event.aspx?id=3782';
  const description = "Men's Basketball vs. Coppin StateRetriever AthleticsChesapeake Employers Insurance Arena"
    + 'Tuesday, December 29, 2026Tue, Dec 29, 266:00 PM   (ET)GET TICKETS';
  const ev = processEvents([{ id: 'ev_t', title: 'GET TICKETS', date: 'Tuesday, December 29, 2026',
    source: 'UMBC Tickets', link, description }], DEC_17)[0];
  assert.equal(ev.title, "Men's Basketball vs. Coppin State");
  assert.equal(ev.location, 'Chesapeake Employers Insurance Arena');
  assert.equal(at(new Date(ev.start)), '2026-12-29 18:00'); // was midnight
  assert.equal(ev.timed, true);

  // A card from an organizer not listed, or with no date, stays as it was.
  const other = { title: 'GET TICKETS', link, description: 'Spring ConcertMusic DeptThe Linehan' };
  assert.equal(repairTitle(other), other);
});

test('a day that does not exist is no date, not the next month', () => {
  const now = new Date('2026-12-29T12:00:00Z');
  for (const text of ['Jan 32', 'Feb 30, 2027 6 PM', '13/45/2026', '2/30/2027', '2026-02-30', '2026-02-30 18:00', '02-30-2026', 'Jan 5 - Jan 40, 2027']) {
    const r = parseEventDate(text, now);
    if (text.startsWith('Jan 5')) {
      // The start is real; only the made-up end is dropped.
      assert.equal(r.start.toISOString(), '2027-01-05T05:00:00.000Z', text);
      assert.equal(r.multi_day, undefined, text);
      continue;
    }
    assert.equal(r.start, null, text);
    assert.equal(r.kind, 'ongoing', text);
  }
  // Real days on either side still read.
  assert.equal(parseEventDate('Feb 28, 2027', now).start.toISOString(), '2027-02-28T05:00:00.000Z');
  assert.equal(parseEventDate('2/29/2028', now).start.toISOString(), '2028-02-29T14:00:00.000Z');
  assert.equal(parseEventDate('12-31-2026', now).start.toISOString(), '2026-12-31T05:00:00.000Z');
});

test('canceled events are left out, deadlines that say canceled are kept', () => {
  const said = (title, description = '', category = 'campus_event') => isCanceled({ title, description, category });
  assert.equal(said('CANCELED: Senior Flute Recital'), true);
  assert.equal(said('Open Mic (Cancelled)'), true);
  assert.equal(said('Book Talk - CANCELED'), true);
  assert.equal(said('Emiri Ohki Senior Flute Recital', 'Location: Linehan Concert Hall \u2014 Canceled'), true);
  assert.equal(said('Recital', "Emiri Ohki's senior flute recital has been canceled. Sorry!"), true);
  assert.equal(said('Hike', 'Join us. This event has been cancelled due to weather.'), true);
  assert.equal(said('Hike', 'If the event is canceled, we will email you.'), false);
  assert.equal(said('Game', 'Rain plan: should the game be canceled we move inside.'), false);
  assert.equal(said('Hike', 'In case the event is canceled, check back here.'), false);
  assert.equal(said('How to handle canceled flights'), false);
  assert.equal(said('Classes Canceled', '', 'important_date'), false);

  const out = processEvents([
    { id: 'a', title: 'CANCELED: Pizza Night', date: '2027-01-20 6 PM' },
    { id: 'b', title: 'Pizza Night', date: '2027-01-21 6 PM' },
  ], DEC_17);
  assert.deepEqual(out.map((e) => e.id), ['b']);
});

test('a copy saved with its words run together merges with the spaced one', () => {
  const out = processEvents([
    { id: 'old', title: 'Charm City Countdown GalaDEC31', date: '2026-12-31', source: 'Patch' },
    { id: 'new', title: 'Charm City Countdown Gala DEC 31', date: '2026-12-31', source: 'Patch' },
  ], DEC_17);
  assert.equal(out.length, 1);
});
