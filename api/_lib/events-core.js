// The heavy event work, done once on the server instead of in every browser:
// reading the date text into real start and end times, finding food words,
// working out the place and building, and merging duplicate events.
//
// api/events.js runs this on the rows it reads from Supabase, and Vercel's CDN
// keeps the answer for a minute, so it runs about once a minute, not once per
// visitor. The browser only filters, counts and draws what it gets.
//
// Dates on the source pages are UMBC's local time, so they are read in
// America/New_York whatever time zone the server runs in, and sent as exact
// moments (ISO text in UTC). Each browser then shows them in its own zone.
//
// The folder starts with "_" so Vercel does not turn this file into an endpoint.

export const TIME_ZONE = 'America/New_York';
export const DEFAULT_EVENT_LINK = 'https://my.umbc.edu';
const HOUR = 3600000;
const DAY = 86400000;

// --- Time zone helpers ---

const ZONE_PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric',
  hour: 'numeric', minute: 'numeric', second: 'numeric',
});

// The wall clock in UMBC's zone at moment t: { y, mo (0-11), d, h, mi, s }.
export function zoneParts(t) {
  const p = {};
  for (const { type, value } of ZONE_PARTS.formatToParts(new Date(t))) p[type] = +value;
  return { y: p.year, mo: p.month - 1, d: p.day, h: p.hour % 24, mi: p.minute, s: p.second };
}

// How far UMBC's clock is ahead of UTC at moment t, in ms (negative in the US).
function zoneOffset(t) {
  const p = zoneParts(t);
  return Date.UTC(p.y, p.mo, p.d, p.h, p.mi, p.s) - Math.floor(t / 1000) * 1000;
}

// The moment that UMBC's clock reads y-mo-d h:mi. Out-of-range values roll over
// like they do in new Date(y, mo, d, h, mi), so day + 1 is the next day.
export function zonedDate(y, mo, d, h = 0, mi = 0) {
  const wall = Date.UTC(y, mo, d, h, mi);
  let t = wall - zoneOffset(wall);
  // A second pass settles dates near a daylight saving change.
  t = wall - zoneOffset(t);
  return new Date(t);
}

// True when y-mo-d (mo 0-11) is a real day. zonedDate rolls "Jan 32" over to
// Feb 1, so a bad day in the source has to be caught before it gets there.
export function isRealDay(y, mo, d) {
  if (!Number.isInteger(y) || !Number.isInteger(mo) || !Number.isInteger(d)) return false;
  if (mo < 0 || mo > 11 || d < 1) return false;
  return d <= new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
}

// --- Food words, places and buildings ---

// Food tags shown on a row and used by "Free food only". Whole words only, so
// "team", "steam", "production" or "Sodality" don't turn into Tea, Produce or Soda.
const FOOD_KEYWORDS_MAP = [
  ['Pizza', /\bpizzas?\b/], ['Cookies', /\bcookies?\b/], ['Coffee', /\bcoffee\b/],
  ['Tea', /\bteas?\b/], ['Bagels', /\bbagels?\b/], ['Tacos', /\btacos?\b/],
  ['Pancakes', /\bpancakes?\b/], ['Popcorn', /\bpopcorn\b/], ['Candy', /\b(?:candy|candies)\b/],
  ['Donuts', /\b(?:donuts?|doughnuts?)\b/], ['Soda', /\bsodas?\b/], ['Snacks', /\bsnacks?\b/],
  ['Groceries', /\b(?:groceries|grocery)\b/],
  // "produce" is also a verb ("students will produce a film"), so only the food kind counts.
  ['Produce', /\b(?:fresh\s+produce|produce\s+(?:giveaway|distribution|market|stand|pantry|box(?:es)?))\b/],
  ['Lunch', /\blunch(?:es)?\b/], ['Breakfast', /\bbreakfasts?\b/], ['Samosa', /\bsamosas?\b/],
  ['Burrito', /\bburritos?\b/], ['Ice cream', /\bice\s+cream\b/], ['Bbq', /\b(?:bbq|barbecue)\b/],
  ['Refreshments', /\brefreshments?\b/],
];

export function extractFoodItems(text, keyword) {
  const found = [];
  const combined = `${keyword || ''} ${text || ''}`.toLowerCase();
  for (const [label, pattern] of FOOD_KEYWORDS_MAP) {
    if (pattern.test(combined)) found.push(label);
  }
  if (found.length === 0 && keyword) {
    found.push(keyword.charAt(0).toUpperCase() + keyword.slice(1));
  }
  return found;
}

// Campus places that event text names when the source gives no location. A
// place may carry a room after a colon ("Commons: Skylight Room") or a
// 3-digit room number ("ITE 104").
const LOCATION_PLACES = [
  'The Commons', 'Commons', 'University Center', 'UC', 'Retriever Activities Center', 'RAC',
  'AOK Library', 'ITE', 'Fine Arts', 'Engineering', 'Public Policy', 'ILSB', 'Meyerhoff',
  'Sondheim', 'Sherman', 'Lecture Hall \\d+', 'Skylight Room', 'Fireside Lounge', 'Flat Tuesday',
];
const LOCATION_REGEX = new RegExp(
  `\\b(?:${LOCATION_PLACES.join('|')})(?:\\s*:\\s*[A-Za-z0-9 ]+|\\s+\\d{3}[A-Za-z]?\\b(?!\\s*[ap]\\.?m\\b))?\\b`,
  'i'
);
// Words that end a room name taken from free text, so "Commons: Ballroom for
// pizza" stops at "for", and "UC: 312 7 PM" stops before the time.
const LOCATION_STOP_WORDS = new Set([
  'for', 'to', 'at', 'on', 'with', 'from', 'and', 'or', 'in', 'by', 'during', 'until', 'till',
  'after', 'before', 'about', 'starting', 'is', 'are', 'will', 'join', 'free', 'come', 'stop',
  'am', 'pm', 'noon', 'today', 'tomorrow', 'tonight', 'this', 'next', 'every',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  // myUMBC cards end with counters: "The Commons : Skylight 6 paws · 24 signups"
  'paw', 'paws', 'signup', 'signups', 'comment', 'comments',
]);

// Shown when neither the source nor the description says where an event is.
// (It used to say "UMBC Campus", which looked like a real place, even for
// Eventbrite and Meetup events off campus.)
export const LOCATION_UNKNOWN = 'Location not listed';

// The scraper starts a description with "Location: <place> — " when the
// source names a place (Localist venues, Eventbrite venues).
const LOCATION_PREFIX = /^\s*Location:\s*([^\n]+?)\s*(?:\s[\u2014\u2013]\s+|\n|$)/;

// The description without that "Location: <place> — " line, for showing.
export function stripLocationPrefix(text) {
  const m = (text || '').match(LOCATION_PREFIX);
  return m ? text.slice(m[0].length).trim() : (text || '');
}

export function extractLocation(text, rawLocation) {
  if (rawLocation && rawLocation.trim()) return rawLocation.trim();
  if (!text) return LOCATION_UNKNOWN;
  const named = text.match(LOCATION_PREFIX);
  if (named && named[1].trim()) return named[1].trim().slice(0, 80);
  const locMatch = text.match(LOCATION_REGEX);
  if (!locMatch) return LOCATION_UNKNOWN;
  const found = locMatch[0].replace(/\s+/g, ' ').trim().replace(/^the\b/i, 'The');
  const colon = found.indexOf(':');
  if (colon === -1) return found.slice(0, 45);
  const place = found.slice(0, colon).trim();
  const words = found.slice(colon + 1).trim().split(' ');
  const room = [];
  for (let i = 0; i < words.length && room.length < 4; i++) {
    const w = words[i];
    const next = (words[i + 1] || '').toLowerCase();
    if (LOCATION_STOP_WORDS.has(w.toLowerCase())) break;
    // A number followed by AM/PM is a time, not a room.
    if (/^\d{1,2}$/.test(w) && (next === 'am' || next === 'pm')) break;
    // "6 paws", "24 signups": a myUMBC counter, not a room.
    if (/^\d+$/.test(w) && /^(?:paws?|signups?|comments?)$/.test(next)) break;
    room.push(w);
  }
  return (room.length ? `${place}: ${room.join(' ')}` : place).slice(0, 45);
}

// The building or area an event is in, for the "Near" filter. Reads the
// location text (the source's own field, or what extractLocation found).
// Order matters: the Event Center (Chesapeake Employers arena) comes before
// the Chesapeake residence hall, and Online comes last.
const AREA_RULES = [
  ['The Commons', /\b(the )?commons\b|\bskylight room\b|\bfireside lounge\b|\bflat tuesday\b/i],
  ['University Center', /\b([Uu]niversity [Cc]enter|UC)\b/],
  ['RAC', /\b([Rr]etriever [Aa]ctivities [Cc]enter|RAC)\b/],
  ['Library', /\b(aok|albin o\.? kuhn)\b|\blibrary\b/i],
  ['Event Center', /\b(event center|events center|chesapeake employers)/i],
  ['ITE', /\bITE\b|\binformation technology (and|&) engineering\b/i],
  ['Engineering', /\bengineering\b|\bENGR\b/i],
  ['Performing Arts', /\bperforming arts\b|\bPAHB\b|\bproscenium\b|\blinehan concert hall\b|\bblack box theat(re|er)\b/i],
  ['Fine Arts', /\bfine arts\b|\bCADVC\b|\bcenter for art,? design,? and visual culture\b/i],
  ['Public Policy', /\bpublic policy\b/i],
  ['ILSB', /\bILSB\b|\binterdisciplinary life sciences\b/i],
  ['Math & Psychology', /\bmath(ematics)?\s*(&|and)?\s*psych(ology)?\b/i],
  ['Sciences', /\b(biological sciences|biology|chemistry|physics|meyerhoff)\b/i],
  ['Sondheim', /\bsondheim\b/i],
  ['Sherman', /\bsherman\b/i],
  ['Lecture halls', /\blecture hall\b/i],
  ['Residence halls', /\b(potomac|patapsco|chesapeake|susquehanna|erickson|harbor hall|walker avenue|west hill|hillside apartments|terrace apartments|true grits?|residence hall|residential life)\b/i],
  // Last, so a hybrid "Commons 331 or Zoom" counts as the Commons.
  ['Online', /\b(online|virtual(ly)?|zoom|webex|teams meeting|livestream)\b/i],
];
export const AREA_OTHER = 'Somewhere else';
export const AREA_NONE = 'Not listed';

export function areaOf(location) {
  const loc = (location || '').trim();
  // "UMBC Main Campus" (umbc.edu's calendar) names no building either.
  if (!loc || loc === LOCATION_UNKNOWN || /^((umbc )?(main )?campus|umbc|tba|tbd)$/i.test(loc)) return AREA_NONE;
  // A place ending in another state ("Agganis Arena, Boston, MA") is an away game
  // or a trip, not a campus building, even if a word matches (UC Davis, Chesapeake).
  if (/,\s*(?!MD\b)[A-Z]{2}\s*$/.test(loc)) return AREA_OTHER;
  for (const [label, pattern] of AREA_RULES) {
    if (pattern.test(loc)) return label;
  }
  return AREA_OTHER;
}

// The string with one regex match cut out (used to drop the date before reading times).
function withoutMatch(s, m) {
  return `${s.slice(0, m.index)} ${s.slice(m.index + m[0].length)}`;
}

function to24h(h, m, ap) {
  let hrs = h;
  if (ap === 'pm' && hrs < 12) hrs += 12;
  if (ap === 'am' && hrs === 12) hrs = 0;
  return [hrs, m];
}

// Clock times in a date string, or null when there is no time with AM/PM.
// A range's first time may leave out AM/PM: "6 - 8 PM" is 6 to 8 PM and
// "11 - 1 PM" is 11 AM to 1 PM. An end before the start ("9 PM - 1 AM") is on
// the next day. Returns { start: [h, m], end: [h, m] | null, endNextDay }.
export function readTimes(text) {
  // "Noon" and "midnight" are clock times too: "Noon - 1 PM", "9 PM - midnight".
  const s = String(text || '')
    .replace(/\b(?:12(?::00)?\s*)?noon\b/gi, '12 PM')
    .replace(/\b(?:12(?::00)?\s*)?midnight\b/gi, '12 AM');
  const range = s.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|\u2013|\u2014|to|until)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  if (range) {
    const endAp = range[6].toLowerCase();
    const end = to24h(parseInt(range[4], 10), parseInt(range[5] || '0', 10), endAp);
    const sh = parseInt(range[1], 10);
    const sm = parseInt(range[2] || '0', 10);
    let start;
    if (range[3]) {
      start = to24h(sh, sm, range[3].toLowerCase());
    } else {
      start = to24h(sh, sm, endAp);
      // "11 - 1 PM": 11 PM would come after 1 PM, so the start is 11 AM.
      if (sh <= 12 && start[0] * 60 + start[1] > end[0] * 60 + end[1]) {
        start = to24h(sh, sm, endAp === 'pm' ? 'am' : 'pm');
      }
    }
    const endNextDay = end[0] * 60 + end[1] <= start[0] * 60 + start[1];
    return { start, end, endNextDay };
  }
  const all = [...s.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/gi)];
  if (!all.length) return null;
  const toTime = (m) => to24h(parseInt(m[1], 10), parseInt(m[2] || '0', 10), m[3].toLowerCase());
  const start = toTime(all[0]);
  let end = all.length > 1 ? toTime(all[1]) : null;
  // Two unrelated times ("doors 7 PM, show 6 PM") are not a range.
  if (end && end[0] * 60 + end[1] <= start[0] * 60 + start[1]) end = null;
  return { start, end, endNextDay: false };
}

// Text like "2026-12-12 18:00" or "Dec 12, 2026 6 PM" gives no zone, so it is
// UMBC's wall clock. Text ending in Z, +01:00 or a zone name is an exact moment.
// The offset must follow a clock time, so the year in "12-01-2026" is not read
// as a "-2026" offset (that made the date UTC midnight, the evening before at UMBC).
const HAS_ZONE = /(?:\d:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:Z|[+-]\d{2}:?\d{2})|\bGMT|\bUTC|\b[ECMP][SD]T)\s*$/i;

const NATIVE_DATE = /^\s*(?:\d{4}-\d{1,2}-\d{1,2}(?!\d)|\d{1,2}-\d{1,2}-\d{4}(?!\d)|(?:[a-z]{3},?\s+)?\d{1,2}\s+[a-z]{3}[a-z]*\.?\s+\d{4}\s+\d{1,2}:\d{2})/i;

const MONTH_INDEX = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

// The end of a range of days, right after the first date: "Jan 5 - 9, 2027",
// "Dec 30, 2026 - Jan 2, 2027", "Mon, Jan 5 to Fri, Jan 9", "1/12/2027 - 1/15/2027".
// A clock time may stand before the dash ("Jan 5, 10 AM - Jan 9, 4 PM"); it is
// kept in group 1. A bare number that is a time ("Dec 12 - 8 PM") is no end day.
const RANGE_SEP = '(?:-|\\u2013|\\u2014|\\bto\\b|\\bthrough\\b|\\bthru\\b|\\buntil\\b)';
const RANGE_LEAD = '^((?:[\\s,@]|\\bat\\b)*(?:(?:\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)|noon|midnight)[\\s,]*)?)'
  + `${RANGE_SEP}\\s*(?:(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*\\.?,?\\s*)?`;
const MONTH_END = new RegExp(`${RANGE_LEAD}(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?\\s+(\\d{1,2})\\b(?!\\s*(?::|am\\b|pm\\b))(?:,?\\s*(\\d{4}))?`, 'i');
const DAY_END = new RegExp(`^\\s*${RANGE_SEP}\\s*(\\d{1,2})\\b(?!\\s*(?::|am\\b|pm\\b|a\\.m|p\\.m|\\/))(?:,?\\s*(\\d{4}))?`, 'i');
const SLASH_END = new RegExp(`${RANGE_LEAD}(\\d{1,2})\\/(\\d{1,2})(?:\\/(\\d{2,4}))?`, 'i');
// Longer than this, a "range" is more likely two unrelated dates.
const MAX_RANGE_DAYS = 366;

// start and end for an event that runs from day a to day b ({ y, mo, d }).
// before is the text before the dash (it may hold the start time), after the
// text after the last day (an end time, or daily times like "6 - 8 PM").
// With no time the event covers every hour of each day, so it shows on each of
// them and ends at midnight after day b. null when b is not after a.
function multiDay(a, b, before, after, defaultHour) {
  const span = (Date.UTC(b.y, b.mo, b.d) - Date.UTC(a.y, a.mo, a.d)) / DAY;
  if (!(span >= 1 && span <= MAX_RANGE_DAYS) || !isRealDay(b.y, b.mo, b.d)) return null;
  const tBefore = readTimes(before);
  const tAfter = readTimes(after);
  const first = tBefore || tAfter;
  const start = first
    ? zonedDate(a.y, a.mo, a.d, first.start[0], first.start[1])
    : zonedDate(a.y, a.mo, a.d, defaultHour, 0);
  let endClock = null;
  if (tBefore && tAfter) endClock = tAfter.end || tAfter.start;
  else if (first) endClock = first.end;
  const end = endClock
    ? zonedDate(b.y, b.mo, b.d, endClock[0], endClock[1])
    : zonedDate(b.y, b.mo, b.d + 1);
  if (!(end > start)) return null;
  // An overnight event ("9 PM - 1 AM" the next day) is not a run of days.
  return { start, end, timed: Boolean(first), multi_day: end - start > DAY };
}

// Reads a source's date text. start and end are exact moments (Date) or null.
// kind is one_time, recurring ("Every Tuesday", with weekdays 0-6) or ongoing.
// timed is false when the source gave a day but no time (the start is a guess).
// now decides the year of a date that has none.
export function parseEventDate(rawDateStr, now = new Date()) {
  if (!rawDateStr) return { start: null, end: null, kind: 'ongoing', recurrence_text: 'Check website for times' };
  const s = String(rawDateStr).trim();

  if (/ongoing|tba|check rac/i.test(s)) {
    return { start: null, end: null, kind: 'ongoing', recurrence_text: s };
  }
  if (/every (monday|tuesday|wednesday|thursday|friday|saturday|sunday)/i.test(s)) {
    // Keep the weekdays ("Every Monday and Wednesday" -> [1, 3]) so day filters can match them.
    const dayIdx = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
    const weekdays = [...new Set([...s.matchAll(/\b(sun|mon|tues|wednes|thurs|fri|satur)day\b/gi)]
      .map((m) => dayIdx[m[1].toLowerCase().slice(0, 3)]))];
    return { start: null, end: null, kind: 'recurring', recurrence_text: s, weekdays };
  }

  const kind = 'one_time';
  // A day that doesn't exist ("Feb 30", "13/45/2026") is no date at all.
  const noDate = { start: null, end: null, kind: 'ongoing', recurrence_text: s };
  const oneHourLater = (start) => new Date(start.getTime() + HOUR);

  // 1. ISO dates. A bare "2026-12-10" is a day with no time: 9 AM at UMBC.
  const isoDay = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoDay) {
    if (!isRealDay(+isoDay[1], +isoDay[2] - 1, +isoDay[3])) return noDate;
    const start = zonedDate(+isoDay[1], +isoDay[2] - 1, +isoDay[3], 9, 0);
    return { start, end: oneHourLater(start), kind, recurrence_text: null, timed: false };
  }
  // Only machine dates go to Date(): "2026-12-12 18:00", "12-01-2026" or
  // "Sat, 12 Dec 2026 18:00:00 -0500". Date() also takes "Dec 8 4:30-5:30 PM",
  // but it reads "-5:30" as a zone and a date with no year as 2001, so such
  // text is left to the month-name reader below.
  const ymd = s.match(/^\s*(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/);
  const mdy = s.match(/^\s*(\d{1,2})-(\d{1,2})-(\d{4})(?!\d)/);
  if ((ymd && !isRealDay(+ymd[1], +ymd[2] - 1, +ymd[3])) || (mdy && !isRealDay(+mdy[3], +mdy[1] - 1, +mdy[2]))) {
    return noDate;
  }
  const isoTry = NATIVE_DATE.test(s) ? new Date(s) : new Date(NaN);
  if (!isNaN(isoTry.getTime()) && s.length > 9 && s.includes('-')) {
    let start = isoTry;
    if (!HAS_ZONE.test(s)) {
      // Date read the text in the server's own zone; read the same clock as UMBC's.
      start = zonedDate(isoTry.getFullYear(), isoTry.getMonth(), isoTry.getDate(),
        isoTry.getHours(), isoTry.getMinutes());
    }
    return { start, end: oneHourLater(start), kind, recurrence_text: null, timed: /\d:\d/.test(s) };
  }

  // 2. Format: MM/DD/YYYY or MM/DD/YY, maybe a range "1/12/2027 - 1/15/2027"
  const slashMatch = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (slashMatch) {
    const yrRaw = parseInt(slashMatch[3], 10);
    const yr = yrRaw < 100 ? (yrRaw > 50 ? 1900 + yrRaw : 2000 + yrRaw) : yrRaw;
    const mo = parseInt(slashMatch[1], 10) - 1;
    const day = parseInt(slashMatch[2], 10);
    if (!isRealDay(yr, mo, day)) return noDate;

    const rest = s.slice(slashMatch.index + slashMatch[0].length);
    const endSlash = rest.match(SLASH_END);
    if (endSlash) {
      const mo2 = parseInt(endSlash[2], 10) - 1;
      const d2 = parseInt(endSlash[3], 10);
      let y2 = endSlash[4] ? parseInt(endSlash[4], 10) : (mo2 < mo ? yr + 1 : yr);
      if (y2 < 100) y2 += y2 > 50 ? 1900 : 2000;
      const range = multiDay({ y: yr, mo, d: day }, { y: y2, mo: mo2, d: d2 },
        s.slice(0, slashMatch.index) + endSlash[1], rest.slice(endSlash[0].length), 9);
      if (range) return { ...range, kind, recurrence_text: null };
    }

    // Times like "2:15 PM", "6 PM" or "6 - 8 PM", read with the date taken out.
    // With no time, the start is 9 AM.
    const times = readTimes(withoutMatch(s, slashMatch));
    const start = times ? zonedDate(yr, mo, day, times.start[0], times.start[1]) : zonedDate(yr, mo, day, 9, 0);
    const end = times && times.end
      ? zonedDate(yr, mo, day + (times.endNextDay ? 1 : 0), times.end[0], times.end[1])
      : oneHourLater(start);
    return { start, end, kind, recurrence_text: null, timed: Boolean(times) };
  }

  // 3. Format: Month Name Day, e.g. "Oct 12, 2026 12:00 PM - 1:30 PM", maybe a
  // range "Jan 5 - 9, 2027" or "Dec 30, 2026 - Jan 2, 2027".
  const monthMatch = s.match(/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:,?\s*(\d{4}))?/i);
  if (monthMatch) {
    const mo = MONTH_INDEX[monthMatch[1].toLowerCase().slice(0, 3)];
    const day = parseInt(monthMatch[2], 10);
    const today = zoneParts(now.getTime());
    const rest = s.slice(monthMatch.index + monthMatch[0].length);
    const endMonth = rest.match(MONTH_END);
    const endDay = endMonth ? null : rest.match(DAY_END);
    let mo2 = null;
    let d2 = null;
    let y2 = null;
    if (endMonth) {
      mo2 = MONTH_INDEX[endMonth[2].toLowerCase().slice(0, 3)];
      d2 = parseInt(endMonth[3], 10);
      y2 = endMonth[4] ? parseInt(endMonth[4], 10) : null;
    } else if (endDay) {
      mo2 = mo;
      d2 = parseInt(endDay[1], 10);
      y2 = endDay[2] ? parseInt(endDay[2], 10) : null;
    }
    // The end comes on or after the start, so an end in an earlier month is next year.
    const wraps = mo2 !== null && (mo2 < mo || (mo2 === mo && d2 < day));

    let yr = monthMatch[3] ? parseInt(monthMatch[3], 10) : null;
    if (yr === null && y2 !== null) yr = wraps ? y2 - 1 : y2;
    if (yr === null) {
      // No year given (e.g. "Jan 20 6 PM"): pick the year that puts the date
      // closest to today, so in December a January event lands next year
      // instead of being treated as ~11 months in the past and hidden.
      yr = today.y;
      const diff = Date.UTC(yr, mo, day) - Date.UTC(today.y, today.mo, today.d);
      if (diff < -183 * DAY) yr += 1;
      else if (diff > 183 * DAY) yr -= 1;
    }
    if (!isRealDay(yr, mo, day)) return noDate;

    if (mo2 !== null) {
      if (y2 === null) y2 = wraps ? yr + 1 : yr;
      const endMatch = endMonth || endDay;
      const range = multiDay({ y: yr, mo, d: day }, { y: y2, mo: mo2, d: d2 },
        s.slice(0, monthMatch.index) + (endMonth ? endMonth[1] : ''), rest.slice(endMatch[0].length), 0);
      if (range) return { ...range, kind, recurrence_text: null };
    }

    // Read times with the date taken out, so the day ("Dec 12 - 8 PM") is never
    // mistaken for an hour. With no time, the start is midnight.
    const times = readTimes(withoutMatch(s, monthMatch));
    const start = times ? zonedDate(yr, mo, day, times.start[0], times.start[1]) : zonedDate(yr, mo, day);
    const end = times && times.end
      ? zonedDate(yr, mo, day + (times.endNextDay ? 1 : 0), times.end[0], times.end[1])
      : oneHourLater(start);
    return { start, end, kind, recurrence_text: null, timed: Boolean(times) };
  }

  return { start: null, end: null, kind: 'ongoing', recurrence_text: s };
}

// --- Dates the source wrote relative to the day it was read ---

const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAY_INDEX = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const RELATIVE_DAY = /^\s*(today|tonight|tomorrow)\b/i;
const WEEKDAY_ONLY = /^\s*(sun|mon|tue|wed|thu|fri|sat)(?:day|s|rs|n|sday|nesday|rsday|urday)?\.?\b(?![,\s]*(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d)(?![,\s]*\d{1,2}\/\d)/i;

// "Today 2 PM", "Tomorrow • 6:00 PM" or "Thu 2 PM" (myUMBC and Eventbrite cards)
// mean a day counted from when the scraper read the page, which is the row's
// updated_at. Turns them into "Dec 24, 2026 2 PM" so they get a real date; a
// weekday is the next one on or after that day. Anything else comes back as is.
export function resolveRelativeDate(text, readAt) {
  const s = String(text || '');
  const read = readAt ? new Date(readAt) : null;
  if (!read || isNaN(read.getTime())) return s;
  const rel = s.match(RELATIVE_DAY);
  const wk = rel ? null : s.match(WEEKDAY_ONLY);
  if (!rel && !wk) return s;
  const today = zoneParts(read.getTime());
  let add = 0;
  if (rel) {
    add = rel[1].toLowerCase() === 'tomorrow' ? 1 : 0;
  } else {
    const want = WEEKDAY_INDEX[wk[1].toLowerCase()];
    const have = new Date(Date.UTC(today.y, today.mo, today.d)).getUTCDay();
    add = (want - have + 7) % 7;
  }
  const day = new Date(Date.UTC(today.y, today.mo, today.d + add));
  const rest = s.slice((rel || wk)[0].length).replace(/^[\s,\u2022·|-]+/, '');
  const date = `${MONTH_ABBR[day.getUTCMonth()]} ${day.getUTCDate()}, ${day.getUTCFullYear()}`;
  return rest ? `${date} ${rest}` : date;
}

// Patch's links carry the event's day: /calendar/event/20261115/<id>/<slug>.
const PATCH_DAY = /^https?:\/\/(?:www\.)?patch\.com\/.*\/calendar\/event\/(\d{4})(\d{2})(\d{2})\//i;

export function dayFromLink(link) {
  const m = String(link || '').match(PATCH_DAY);
  if (!m) return '';
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  return `${m[1]}-${m[2]}-${m[3]}`;
}

// --- Rows saved with a button or a time as their title ---

// myUMBC cards read before Dec 23 2026 saved the card's time as the title
// ("4 PM") and the whole card as the description:
//   "Jan 13 · 2:30 PM Tips, Tricks, and Final Policy Q&A Administration : 101 Paw · 15 signups"
// These rows are for real events (many in January), and myUMBC's list no longer
// shows them, so no new scrape replaces them. They are read back from the card text.
const WHEN_ONLY_TITLE = /^\s*(?:\d{1,2}(?::\d{2})?\s*(?:am|pm)|noon|midnight)\s*$/i;
const CARD_TEXT = /^\s*(?:(?:new|trending|featured|weekend)\s+)*(.+?)[\s·]+(\d{1,2}(?::\d{2})?\s*(?:am|pm))\s+(.+)$/i;
// The card's counters at the end: "3 paws · 5 signups", or "Paw · 15 signups"
// with none yet. Case matters, so a room number ("Administration : 101 Paw")
// isn't read as a count.
const CARD_COUNTERS = /\s+(?:\d+\s+paws?|Paw)\b.*$/;
// Where a myUMBC place box ("Administration : 101") starts, after the title.
const CARD_PLACES = new RegExp(
  `\\s(?:${[
    'The Commons', 'Commons', 'University Center', 'Retriever Activities Center', 'RAC',
    'Albin O\\. Kuhn', 'AOK', 'Library', 'Administration', 'Information Technology', 'ITE',
    'Engineering', 'Fine Arts', 'Performing Arts', 'Public Policy', 'Sondheim', 'Sherman',
    'Meyerhoff', 'Math(?:ematics)? (?:&|and) Psychology', 'Biological Sciences', 'Physics',
    'Chemistry', 'Interdisciplinary Life Sciences', 'ILSB', 'Event Center', 'True Grits',
    'Patapsco', 'Potomac', 'Chesapeake', 'Susquehanna', 'Erickson', 'Harbor', 'Bookstore',
  ].join('|')})\\b`,
  'i'
);

// Eventbrite cards have a "Tickets" link to the same event as the title link,
// and runs before Dec 27 2026 saved it as a second event titled "Tickets".
const BUTTON_TITLE = /^\s*(?:get |buy )?tickets?\s*$|^\s*(?:register|rsvp|sign up|learn more|details|view details)\s*$/i;
const EVENTBRITE_LINK = /^https?:\/\/(?:www\.)?eventbrite\.[a-z.]+\/e\/([a-z0-9-]+?)-?(?:tickets-)?(\d{6,})\b/i;

// UMBC Tickets rows saved before Dec 27 2026 took the "GET TICKETS" button as
// their title, a day with no time as their date, and the card's text run
// together as the description:
//   "Men's Basketball vs. Coppin StateRetriever AthleticsChesapeake Employers Insurance Arena
//    Tuesday, December 29, 2026Tue, Dec 29, 266:00 PM   (ET)GET TICKETS"
// The name, place and time are read back from it. The name ends where the
// organizer's name starts, so only cards from organizers listed here are read.
const TICKETS_LINK = /^https?:\/\/umbctickets\.universitytickets\.com\//i;
const TICKETS_ORGANIZERS = ['Retriever Athletics', 'UMBC Athletics'];
const TICKETS_CARD = new RegExp(
  `^(.+?)(?:${TICKETS_ORGANIZERS.join('|')})(.*?)`
  + '((?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, (?:January|February|March|April|May|June|July|August|September|October|November|December) \\d{1,2}, \\d{4})'
  + '(?:[A-Z][a-z]{2}, [A-Z][a-z]{2} \\d{1,2}, \\d{2}(\\d{1,2}:\\d{2}\\s*[AP]M))?'
);

function repairTicketsRow(item) {
  const m = String(item.description || '').match(TICKETS_CARD);
  if (!m) return item;
  const name = m[1].trim();
  if (name.length < 4) return item;
  const place = m[2].trim();
  return {
    ...item,
    title: name,
    date: m[4] ? `${m[3]} ${m[4]}` : m[3],
    location: item.location || place,
    title_repaired: true,
  };
}

// The title a row should have had, and the date and place that went with it.
// Returns the row unchanged when its title is fine.
export function repairTitle(item) {
  const title = String(item.title || '');
  if (WHEN_ONLY_TITLE.test(title)) {
    const m = String(item.description || '').replace(CARD_COUNTERS, '').match(CARD_TEXT);
    if (!m) return item;
    let rest = m[3].trim();
    let place = '';
    const online = rest.match(/\s+online$/i);
    if (online) {
      place = 'Online';
      rest = rest.slice(0, online.index);
    } else if (/\s:\s/.test(rest)) {
      const at = rest.search(CARD_PLACES);
      if (at > 0 && at < rest.search(/\s:\s/)) {
        place = rest.slice(at).trim();
        rest = rest.slice(0, at);
      }
    }
    rest = rest.trim();
    if (rest.length < 4) return item;
    // The time went into the title, so the saved date has none ("Jan 13"), or
    // is only a badge ("New"); the card's own day and time are used then.
    let date = String(item.date || '').trim();
    if (!date || /^(?:new|trending|featured|weekend|tba)$/i.test(date)) date = m[1].trim();
    if (!/\d\s*(?:am|pm)\b|\d:\d{2}/i.test(date)) date = `${date} ${m[2]}`;
    return {
      ...item,
      title: rest,
      date,
      location: item.location || place,
      title_repaired: true,
    };
  }
  if (BUTTON_TITLE.test(title)) {
    if (TICKETS_LINK.test(String(item.link || ''))) return repairTicketsRow(item);
    const m = String(item.link || '').match(EVENTBRITE_LINK);
    if (!m) return item;
    const words = m[1].replace(/-tickets$/i, '').split('-').filter(Boolean);
    if (!words.length) return item;
    const fromSlug = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    return { ...item, title: fromSlug, title_repaired: true };
  }
  return item;
}

// One Supabase row as the page uses it, with start and end as Dates.
export function normalizeEvent(row, now = new Date()) {
  const item = repairTitle(row);
  const rawDate = resolveRelativeDate(item.date || item.start_at || '', item.updated_at);
  let dateParsed = parseEventDate(rawDate, now);
  if (!dateParsed.start && dateParsed.kind !== 'recurring') {
    // No date in the text ("TBA" on every Patch event): the link may carry the day.
    const linkDay = dayFromLink(item.link);
    if (linkDay) dateParsed = parseEventDate(linkDay, now);
  }
  const textAll = `${item.title || ''} ${item.description || ''}`;
  const foodItems = extractFoodItems(textAll, item.food_keyword);
  const location = extractLocation(item.description, item.location);

  return {
    id: item.id || item.link || String(Math.random()),
    category: item.category || 'campus_event',
    source: item.source || 'UMBC Campus',
    title: item.title || 'Untitled Event',
    description: stripLocationPrefix(item.description || ''),
    link: item.link || DEFAULT_EVENT_LINK,
    location: location,
    location_known: location !== LOCATION_UNKNOWN,
    area: areaOf(location),
    food_keyword: item.food_keyword || (foodItems.length ? foodItems[0] : ''),
    food_items: foodItems,
    start: dateParsed.start,
    end: dateParsed.end,
    kind: dateParsed.kind,
    recurrence_text: dateParsed.recurrence_text,
    // false when the source gave a day but no time (the 9 AM / midnight start is a guess)
    timed: Boolean(dateParsed.timed),
    weekdays: dateParsed.weekdays || null,
    // true for a run of days ("Jan 5 - 9"): it shows on each day until it ends.
    multi_day: Boolean(dateParsed.multi_day),
    event_type: item.event_type || (item.category === 'important_date' ? 'Deadline' : 'Campus Event'),
    // Internal: the title was rebuilt by repairTitle; a real one wins in a merge.
    title_repaired: Boolean(item.title_repaired),
  };
}

function isMy3Host(urlStr) {
  if (!urlStr || typeof urlStr !== 'string') return false;
  try {
    return new URL(urlStr, DEFAULT_EVENT_LINK).hostname.toLowerCase() === 'my3.my.umbc.edu';
  } catch {
    return false;
  }
}

// Folds ev into existing, a copy of the same event: keeps existing's id and
// date, and takes the better title, place, description and link of the two.
function mergeInto(existing, ev) {
  // Remember the merged copy's id and link, so a bookmark made on the
  // old event page, or a shared link, under either one still finds this event.
  const alt = new Set(existing.alt_keys || []);
  [ev.id, ev.link, ...(ev.alt_keys || [])].forEach((k) => { if (k && k !== existing.id) alt.add(k); });
  existing.alt_keys = [...alt];
  // Merge food items
  const foodSet = new Set(existing.food_items || []);
  (ev.food_items || []).forEach((f) => foodSet.add(f));
  existing.food_items = [...foodSet];

  // A real title beats one rebuilt from a link or a card.
  if (existing.title_repaired && !ev.title_repaired) {
    existing.title = ev.title;
    existing.title_repaired = false;
  }

  // Promote category if one is food_event
  if (ev.category === 'food_event') existing.category = 'food_event';

  // Prefer specific location
  if (!existing.location_known && ev.location_known) {
    existing.location = ev.location;
    existing.location_known = true;
    existing.area = ev.area;
  }

  // Prefer richer description
  if ((ev.description || '').length > (existing.description || '').length) {
    existing.description = ev.description;
  }

  // Prefer clean link without my3.
  if (isMy3Host(existing.link) && !isMy3Host(ev.link)) {
    existing.link = ev.link;
  }
}

// Merges events that two sources (or two scrapes) listed twice, keeping the
// richest copy and the other copy's id and link in alt_keys.
export function deduplicateEvents(events) {
  const groups = new Map();

  for (const ev of events) {
    if (!ev) continue;
    const rawLink = (ev.link || ev.id || '').trim();
    const normUrl = rawLink
      .replace(/^https?:\/\//i, 'https://')
      .replace(/my3\.my\.umbc\.edu/i, 'my.umbc.edu')
      .replace(/\/+$/, '')
      .toLowerCase();

    const cleanTitle = (ev.title || '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    let dateKey = '';
    if (ev.start instanceof Date && !isNaN(ev.start.getTime())) {
      dateKey = String(ev.start.getTime());
    } else {
      dateKey = (ev.recurrence_text || ev.date || '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    }

    // Group key: if standard ID match, use canonical ID + date, else use the title
    // with no spaces at all + date, so "GalaDEC31" (saved before the scraper kept
    // the spaces between words) and "Gala DEC 31" are one event.
    let groupKey = `${cleanTitle.replace(/ /g, '')}||${dateKey}`;
    const myumbcMatch = normUrl.match(/my\.umbc\.edu\/(?:groups\/[^/]+\/)?events\/(\d+)/i);
    const localistMatch = normUrl.match(/\/events?\/event\/(\d+)/i) || (ev.id && String(ev.id).match(/^localist:(\d+)/i));
    const eventbriteMatch = rawLink.match(EVENTBRITE_LINK);
    if (eventbriteMatch) {
      // One Eventbrite event, one listing, whatever title each copy was saved under.
      groupKey = `eventbrite:${eventbriteMatch[2]}||${dateKey}`;
    } else if (myumbcMatch) {
      groupKey = `myumbc:${myumbcMatch[1]}||${dateKey}`;
    } else if (localistMatch) {
      groupKey = `localist:${localistMatch[1]}`;
    }

    if (!groups.has(groupKey)) {
      groups.set(groupKey, ev);
    } else {
      mergeInto(groups.get(groupKey), ev);
    }
  }

  // An Eventbrite event saved once with no date (before the scraper read
  // "Saturday • 9 PM" cards, Jan 1 2027) and again with its day is one event:
  // the undated copy folds into a dated one instead of showing as ongoing.
  const datedEventbrite = new Map();
  for (const [key, ev] of groups) {
    const m = key.match(/^eventbrite:([^|]+)\|\|/);
    if (m && ev.start instanceof Date && !datedEventbrite.has(m[1])) datedEventbrite.set(m[1], ev);
  }
  for (const [key, ev] of [...groups]) {
    const m = key.match(/^eventbrite:([^|]+)\|\|/);
    if (!m || ev.start instanceof Date) continue;
    const dated = datedEventbrite.get(m[1]);
    if (!dated) continue;
    mergeInto(dated, ev);
    groups.delete(key);
  }

  return [...groups.values()];
}


// Fields left out of the answer when empty, to keep it small. The page treats a
// missing field the same as null, "" or [] (it only checks whether they are set).
// food_keyword is the scraper's own tag, already folded into food_items.
const DROP_WHEN_EMPTY = new Set(['recurrence_text', 'weekdays', 'alt_keys', 'food_items', 'description']);

// timed, location_known and multi_day are left out when false, for the same reason.
const DROP_WHEN_FALSE = new Set(['timed', 'location_known', 'multi_day']);

function toWire(ev) {
  const out = {};
  for (const [k, v] of Object.entries(ev)) {
    if (k === 'food_keyword' || k === 'title_repaired') continue;
    // "2026-12-18T23:00:00Z": whole minutes, so the milliseconds are dropped.
    if (v instanceof Date) out[k] = isNaN(v.getTime()) ? null : v.toISOString().replace('.000Z', 'Z');
    else if (DROP_WHEN_FALSE.has(k) && v === false) continue;
    else if (DROP_WHEN_EMPTY.has(k) && (v == null || v === '' || (Array.isArray(v) && v.length === 0))) continue;
    else out[k] = v;
  }
  if (out.start === null) delete out.start;
  if (out.end === null) delete out.end;
  return out;
}

// "CANCELED: Senior Flute Recital", "Open Mic (Cancelled)", "Book Talk - CANCELED".
const CANCELED_TITLE = /^\W*cancell?ed\b|[(\[]\s*cancell?ed\s*[)\]]|[-\u2013\u2014:|]\s*cancell?ed\W*$/i;
// "Canceled. We hope to see you next term", "This event has been cancelled."
const CANCELED_NOUN = '(?:event|recital|concert|performance|talk|session|meeting|workshop|program|show|game|match|seminar|lecture|class|party|fair)s?';
const CANCELED_TEXT = new RegExp(
  '^\\W*cancell?ed\\b'
  // A sentence that starts with the event, so "If the event is canceled, ..." doesn't count.
  + `|(?:^|[.!?]\\s+)(?:(?!(?:if|unless|when|whether|should|in)\\b)[\\w'\u2019]+\\s+){0,5}?${CANCELED_NOUN}\\s+(?:has|have|had)\\s+been\\s+cancell?ed\\b`
  + `|(?:^|[.!?]\\s+)(?:(?!(?:if|unless|when|whether|should|in)\\b)[\\w'\u2019]+\\s+){0,5}?${CANCELED_NOUN}\\s+(?:is|are|was|were)\\s+(?:now\\s+)?cancell?ed\\b`,
  'i',
);

// True when the event's own title or text says it was called off. Dates and
// deadlines ("Classes Canceled", "Thanksgiving: no classes") are left alone: there
// "canceled" is the news, not the event's status.
export function isCanceled(item) {
  if (!item || item.category === 'important_date') return false;
  if (CANCELED_TITLE.test(String(item.title || ''))) return true;
  return CANCELED_TEXT.test(stripLocationPrefix(String(item.description || '')));
}

// Supabase rows in, the events the page shows out: canceled events left out,
// dates read, food and place found, duplicates merged, start and end as ISO text.
export function processEvents(rows, now = new Date()) {
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r === 'object' && !isCanceled(r));
  return deduplicateEvents(list.map((r) => normalizeEvent(r, now))).map(toWire);
}
