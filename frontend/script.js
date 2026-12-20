/**
 * UMBC Food Radar - Redesigned Production Application Logic
 * Integrates live Supabase data, date engine, responsive drawer, side rail, and PWA caching.
 */

(function () {
  'use strict';

  // --- Constants & Config ---
  const API_URL = '/api/events';
  const STORAGE_KEY_SAVED = 'umbc_food_radar_favorites';
  const DEFAULT_EVENT_LINK = 'https://my.umbc.edu';
  const STORAGE_KEY_THEME = 'umbc_food_radar_theme';
  const STORAGE_KEY_CACHE = 'umbc_food_radar_cache_v2';
  const MIN = 60000;
  const HOUR = 3600000;
  const DAY = 86400000;

  // --- Sanitization & Helper Functions ---
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const VALID_VIEWS = new Set(['food', 'events', 'deadlines', 'saved']);
  const VALID_WHEN_TOKENS = new Set(['upcoming', 'today', 'tomorrow', 'week']);
  const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

  function isMy3Host(urlStr) {
    if (!urlStr || typeof urlStr !== 'string') return false;
    try {
      const parsed = new URL(urlStr, window.location.origin);
      return parsed.hostname.toLowerCase() === 'my3.my.umbc.edu';
    } catch {
      return false;
    }
  }

  // Scraped links end up in href attributes. Only http(s) is allowed, so a
  // javascript: or data: link copied from a source page can't run code when clicked.
  function safeHttpUrl(urlStr) {
    if (!urlStr || typeof urlStr !== 'string') return '';
    try {
      const parsed = new URL(urlStr.trim());
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : '';
    } catch {
      return '';
    }
  }

  function isSafeId(id) {
    return Boolean(id && typeof id === 'string' && /^[a-zA-Z0-9_\-:]{1,64}$/.test(id));
  }

  function isLegacyLinkId(id) {
    return Boolean(id && typeof id === 'string' && id.length <= 2048 && /^https?:\/\/[^\s"'<>]+$/i.test(id));
  }

  // --- URL & Session State ---
  const urlParams = new URLSearchParams(window.location.search);
  const rawView = urlParams.get('view');
  let activeView = VALID_VIEWS.has(rawView) ? rawView : 'food';

  const rawTheme = urlParams.get('theme');
  const storedTheme = localStorage.getItem(STORAGE_KEY_THEME);
  let activeTheme = (storedTheme === 'dark' || storedTheme === 'light')
    ? storedTheme
    : (rawTheme === 'dark' ? 'dark' : 'light');

  // Links from the old event page (event.html?id=...) pass the event's link
  // rather than its id. Keep those for now; resolveOpenEventId swaps them for
  // the real id once events load, or drops them if nothing matches.
  const rawOpen = urlParams.get('open');
  let openEventId = (isSafeId(rawOpen) || isLegacyLinkId(rawOpen)) ? rawOpen : null;

  const rawWhen = urlParams.get('when');
  let activeDateFilter = (rawWhen && (VALID_WHEN_TOKENS.has(rawWhen) || DATE_REGEX.test(rawWhen)))
    ? rawWhen
    : 'upcoming';

  let selectedSources = new Set();
  let showSourcesPopover = false;
  let selectedAreas = new Set();
  let showAreaPopover = false;
  let showDatePopover = false;
  let freeFoodOnlyFilter = false;
  let searchQuery = '';
  let calendarMonthOffset = 0; // 0 = current month
  let lastFetchTime = null;

  // Raw and processed events
  let allEvents = [];
  let savedEventIds = new Set();

  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY_SAVED) || '[]');
    savedEventIds = new Set(Array.isArray(stored) ? stored : []);
  } catch (e) {
    savedEventIds = new Set();
  }

  // Set initial theme
  document.documentElement.dataset.theme = activeTheme;
  const initialMetaTheme = document.querySelector('meta[name="theme-color"]');
  if (initialMetaTheme) initialMetaTheme.content = activeTheme === 'dark' ? '#0E1117' : '#FDB515';

  // --- Utility Functions ---
  const icon = (id, cls = '') => `<svg class="icon ${cls}" aria-hidden="true"><use href="#i-${id}"/></svg>`;
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dayDiff = (d, base = new Date()) => Math.round((startOfDay(d) - startOfDay(base)) / DAY);
  // YYYY-MM-DD of the local calendar day (toISOString would give the UTC day).
  const localIsoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  const hm = (d) => {
    let h = d.getHours();
    const m = d.getMinutes();
    const ap = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return { t: m ? `${h}:${String(m).padStart(2, '0')}` : `${h}:00`, ap };
  };

  const timeStr = (d) => {
    const x = hm(d);
    return `${x.t} ${x.ap}`;
  };

  const weekday = (d) => d.toLocaleDateString('en-US', { weekday: 'long' });
  const longDate = (d) => d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const shortDate = (d) => d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  const dayName = (d, base = new Date()) => {
    const n = dayDiff(d, base);
    return n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n === -1 ? 'Yesterday' : weekday(d);
  };

  const dur = (mins) => {
    if (mins < 60) return `${mins} min`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${h} hr${m ? ` ${m} min` : ''}`;
  };

  function updateUrlParams() {
    const q = new URLSearchParams();
    if (activeView !== 'food') q.set('view', activeView);
    if (activeTheme !== 'light') q.set('theme', activeTheme);
    if (openEventId) q.set('open', openEventId);
    if (activeDateFilter !== 'upcoming') q.set('when', activeDateFilter);
    const newSearch = q.toString() ? `?${q.toString()}` : window.location.pathname;
    window.history.replaceState({}, '', newSearch);
  }

  function toggleSaveEvent(id, ev) {
    if (ev) ev.stopPropagation();
    if (navigator.vibrate) { try { navigator.vibrate(10); } catch (_) {} }
    if (savedEventIds.has(id)) {
      savedEventIds.delete(id);
      showToast('Removed from saved items');
    } else {
      savedEventIds.add(id);
      showToast('Saved to your bookmarks');
    }
    localStorage.setItem(STORAGE_KEY_SAVED, JSON.stringify([...savedEventIds]));
    renderApp();
  }

  function toggleTheme() {
    activeTheme = activeTheme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = activeTheme;
    localStorage.setItem(STORAGE_KEY_THEME, activeTheme);
    const themeBtn = document.getElementById('themeBtn');
    if (themeBtn) themeBtn.innerHTML = icon(activeTheme === 'dark' ? 'sun' : 'moon');
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.content = activeTheme === 'dark' ? '#0E1117' : '#FDB515';
    updateUrlParams();
  }

  function showToast(msg) {
    const existing = document.querySelector('.toast');
    if (existing) existing.remove();
    const t = document.createElement('div');
    t.className = 'toast';
    t.innerHTML = `${icon('check', 'icon-sm')}<span>${esc(msg)}</span>`;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2800);
  }

  // --- Date & Content Normalization Engine ---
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

  function extractFoodItems(text, keyword) {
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
  ]);

  // Shown when neither the source nor the description says where an event is.
  // (It used to say "UMBC Campus", which looked like a real place, even for
  // Eventbrite and Meetup events off campus.)
  const LOCATION_UNKNOWN = 'Location not listed';

  // The scraper starts a description with "Location: <place> — " when the
  // source names a place (Localist venues, Eventbrite venues).
  const LOCATION_PREFIX = /^\s*Location:\s*([^\n]+?)\s*(?:\s[\u2014\u2013]\s+|\n|$)/;

  // The description without that "Location: <place> — " line, for showing.
  function stripLocationPrefix(text) {
    const m = (text || '').match(LOCATION_PREFIX);
    return m ? text.slice(m[0].length).trim() : (text || '');
  }

  function extractLocation(text, rawLocation) {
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
  const AREA_OTHER = 'Somewhere else';
  const AREA_NONE = 'Not listed';

  function areaOf(location) {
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
  function readTimes(s) {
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

  function parseEventDate(rawDateStr) {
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

    // Standard date parsing
    const now = new Date();
    let start = null;
    let end = null;
    let kind = 'one_time';

    // 1. Try ISO or native parse. A bare "2026-12-10" is read by Date as UTC
    // midnight (the evening before in the US), so build it as a local day.
    const isoDay = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (isoDay) {
      start = new Date(+isoDay[1], +isoDay[2] - 1, +isoDay[3], 9, 0, 0, 0);
      end = new Date(start.getTime() + HOUR);
      return { start, end, kind, recurrence_text: null, timed: false };
    }
    const isoTry = new Date(s);
    if (!isNaN(isoTry.getTime()) && s.length > 9 && s.includes('-')) {
      start = isoTry;
      end = new Date(start.getTime() + HOUR);
      return { start, end, kind, recurrence_text: null, timed: /\d:\d/.test(s) };
    }

    // 2. Format: MM/DD/YYYY or MM/DD/YY
    const slashMatch = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
    if (slashMatch) {
      const yrRaw = parseInt(slashMatch[3], 10);
      const yr = yrRaw < 100 ? (yrRaw > 50 ? 1900 + yrRaw : 2000 + yrRaw) : yrRaw;
      const mo = parseInt(slashMatch[1], 10) - 1;
      const day = parseInt(slashMatch[2], 10);
      start = new Date(yr, mo, day);

      // Times like "2:15 PM", "6 PM" or "6 - 8 PM", read with the date taken out.
      const times = readTimes(withoutMatch(s, slashMatch));
      if (times) {
        start.setHours(times.start[0], times.start[1], 0, 0);
        if (times.end) end = new Date(yr, mo, day + (times.endNextDay ? 1 : 0), times.end[0], times.end[1], 0, 0);
      } else {
        start.setHours(9, 0, 0, 0);
      }
      if (!end) end = new Date(start.getTime() + HOUR);
      return { start, end, kind, recurrence_text: null, timed: Boolean(times) };
    }

    // 3. Format: Month Name Day, e.g. "Oct 12, 2026 12:00 PM - 1:30 PM"
    const monthNames = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
    const monthMatch = s.match(/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:,?\s*(\d{4}))?/i);
    if (monthMatch) {
      const mo = monthNames[monthMatch[1].toLowerCase().slice(0, 3)];
      const day = parseInt(monthMatch[2], 10);
      let yr = monthMatch[3] ? parseInt(monthMatch[3], 10) : now.getFullYear();
      // No year given (e.g. "Jan 20 6 PM"): pick the year that puts the date
      // closest to today, so in December a January event lands next year
      // instead of being treated as ~11 months in the past and hidden.
      if (!monthMatch[3]) {
        const diff = new Date(yr, mo, day) - startOfDay(now);
        if (diff < -183 * DAY) yr += 1;
        else if (diff > 183 * DAY) yr -= 1;
      }
      start = new Date(yr, mo, day);

      // Read times with the date taken out, so the day ("Dec 12 - 8 PM") is never
      // mistaken for an hour.
      const times = readTimes(withoutMatch(s, monthMatch));
      if (times) {
        start.setHours(times.start[0], times.start[1], 0, 0);
        if (times.end) end = new Date(yr, mo, day + (times.endNextDay ? 1 : 0), times.end[0], times.end[1], 0, 0);
      }
      if (!end) end = new Date(start.getTime() + HOUR);
      return { start, end, kind, recurrence_text: null, timed: Boolean(times) };
    }

    return { start: null, end: null, kind: 'ongoing', recurrence_text: s };
  }

  function normalizeEvent(item) {
    const rawDate = item.date || item.start_at || '';
    const dateParsed = parseEventDate(rawDate);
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
      event_type: item.event_type || (item.category === 'important_date' ? 'Deadline' : 'Campus Event'),
      updated_at: item.updated_at || null,
    };
  }

  function deduplicateEvents(events) {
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
        dateKey = `${ev.start.getFullYear()}-${ev.start.getMonth() + 1}-${ev.start.getDate()} ${ev.start.getHours()}:${ev.start.getMinutes()}`;
      } else {
        dateKey = (ev.recurrence_text || ev.date || '')
          .toLowerCase()
          .replace(/[^a-z0-9]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
      }

      // Group key: if standard ID match, use canonical ID + date, else use cleanTitle + date
      let groupKey = `${cleanTitle}||${dateKey}`;
      const myumbcMatch = normUrl.match(/my\.umbc\.edu\/(?:groups\/[^/]+\/)?events\/(\d+)/i);
      const localistMatch = normUrl.match(/\/events?\/event\/(\d+)/i) || (ev.id && String(ev.id).match(/^localist:(\d+)/i));
      if (myumbcMatch) {
        groupKey = `myumbc:${myumbcMatch[1]}||${dateKey}`;
      } else if (localistMatch) {
        groupKey = `localist:${localistMatch[1]}`;
      }

      if (!groups.has(groupKey)) {
        groups.set(groupKey, ev);
      } else {
        const existing = groups.get(groupKey);
        // Remember the merged copy's id and link, so a bookmark made on the
        // old event page, or a shared link, under either one still finds this event.
        const alt = new Set(existing.alt_keys || []);
        [ev.id, ev.link, ...(ev.alt_keys || [])].forEach((k) => { if (k && k !== existing.id) alt.add(k); });
        existing.alt_keys = [...alt];
        // Merge food items
        const foodSet = new Set(existing.food_items || []);
        (ev.food_items || []).forEach((f) => foodSet.add(f));
        existing.food_items = [...foodSet];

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
    }

    return [...groups.values()];
  }

  // Bookmarks are keyed by event id. Older versions of the event page saved the
  // event's link instead (and a merged duplicate has its own id), so move those
  // over to the id the app uses. Runs after each load; does nothing once clean.
  function migrateSavedKeys(events) {
    let changed = false;
    for (const e of events) {
      if (!e || !e.id) continue;
      const keys = [...(e.alt_keys || [])];
      if (e.link && e.link !== DEFAULT_EVENT_LINK) keys.push(e.link);
      for (const k of keys) {
        if (k !== e.id && savedEventIds.has(k)) {
          savedEventIds.delete(k);
          savedEventIds.add(e.id);
          changed = true;
        }
      }
    }
    if (changed) {
      try { localStorage.setItem(STORAGE_KEY_SAVED, JSON.stringify([...savedEventIds])); } catch (_) {}
    }
    return changed;
  }

  // --- Data Fetching ---
  async function loadData() {
    const appEl = document.getElementById('app');
    const freshnessEl = document.getElementById('freshness');
    freshnessEl.textContent = 'Checking campus...';

    // Show skeleton view immediately
    appEl.innerHTML = renderSkeleton();

    try {
      // Default cache mode: the API answer says max-age=0, so the browser always
      // asks again, and Vercel's CDN can answer from its one-minute copy.
      const res = await fetch(API_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const rawEvents = (Array.isArray(data) ? data : []).map(normalizeEvent);
      allEvents = deduplicateEvents(rawEvents);
      lastFetchTime = new Date();
      localStorage.setItem(STORAGE_KEY_CACHE, JSON.stringify(allEvents));
      updateFreshnessLabel();
    } catch (err) {
      console.warn('API fetch failed, reading from cache:', err);
      try {
        const cached = JSON.parse(localStorage.getItem(STORAGE_KEY_CACHE) || '[]');
        if (cached && cached.length) {
          const cachedParsed = cached.map((e) => ({
            ...e,
            start: e.start ? new Date(e.start) : null,
            end: e.end ? new Date(e.end) : null,
          }));
          allEvents = deduplicateEvents(cachedParsed);
          freshnessEl.textContent = 'Offline (cached data)';
        } else {
          freshnessEl.textContent = 'Could not load data';
        }
      } catch (e) {
        freshnessEl.textContent = 'Offline';
      }
    }

    migrateSavedKeys(allEvents);
    resolveOpenEventId(allEvents);
    renderApp();
  }

  // The ?open= value can be an old-style link or the id of a duplicate that was
  // merged into another event. Point it at the event the app shows.
  function resolveOpenEventId(events) {
    if (!openEventId || events.some((e) => e.id === openEventId)) return;
    const norm = (u) => String(u || '').trim()
      .replace(/^https?:\/\//i, 'https://')
      .replace(/my3\.my\.umbc\.edu/i, 'my.umbc.edu')
      .replace(/\/+$/, '')
      .toLowerCase();
    const want = norm(openEventId);
    const match = events.find((e) => (e.link && e.link !== DEFAULT_EVENT_LINK && norm(e.link) === want)
      || (e.alt_keys || []).some((k) => k === openEventId || norm(k) === want));
    openEventId = match && isSafeId(match.id) ? match.id : null;
  }

  function updateFreshnessLabel() {
    const el = document.getElementById('freshness');
    if (!el || !lastFetchTime) return;
    const diffMins = Math.round((new Date() - lastFetchTime) / MIN);
    if (diffMins <= 1) el.textContent = 'Updated just now';
    else el.textContent = `Updated ${diffMins} min ago`;
  }
  setInterval(updateFreshnessLabel, 60000);

  // --- Filtering & Selection ---
  // The "Upcoming" rule: an event that finished before today is left out.
  // Events with no date (weekly, ongoing) always count.
  function isUpcoming(e, now = new Date()) {
    if (!e.start) return true;
    return !(dayDiff(e.start, now) < 0 && (e.end ? e.end < now : true));
  }

  // The Saved badge counts what the Saved tab shows by default: saved events
  // that are still in the list and not over. Saved ids of past events, or of
  // events the scraper has since removed, stay stored but are not counted.
  function savedBadgeCount(events, savedIds, now = new Date()) {
    return events.filter((e) => savedIds.has(e.id) && isUpcoming(e, now)).length;
  }

  function getFilteredEvents() {
    const now = new Date();
    const query = searchQuery.trim().toLowerCase();

    return allEvents.filter((e) => {
      // 1. View / Category Match
      if (activeView === 'food') {
        if (e.category !== 'food_event') return false;
      } else if (activeView === 'events') {
        if (e.category !== 'campus_event') return false;
        if (freeFoodOnlyFilter && (!e.food_items || e.food_items.length === 0)) return false;
      } else if (activeView === 'deadlines') {
        if (e.category !== 'important_date') return false;
      } else if (activeView === 'saved') {
        if (!savedEventIds.has(e.id)) return false;
      }

      // 2. Source filter
      if (selectedSources.size > 0 && !selectedSources.has(e.source)) {
        return false;
      }

      // 2b. Near filter (building or area)
      if (selectedAreas.size > 0 && !selectedAreas.has(e.area)) {
        return false;
      }

      // 3. Search query
      if (query) {
        const matchTitle = e.title.toLowerCase().includes(query);
        const matchDesc = e.description.toLowerCase().includes(query);
        const matchLoc = e.location.toLowerCase().includes(query);
        const matchSrc = e.source.toLowerCase().includes(query);
        const matchFood = (e.food_items || []).some((f) => f.toLowerCase().includes(query));
        if (!matchTitle && !matchDesc && !matchLoc && !matchSrc && !matchFood) return false;
      }

      // 4. Date filter (When)
      if (activeDateFilter === 'upcoming') {
        if (!isUpcoming(e, now)) return false;
      } else if (e.start) {
        const nDays = dayDiff(e.start, now);
        if (activeDateFilter === 'today' && nDays !== 0) return false;
        if (activeDateFilter === 'tomorrow' && nDays !== 1) return false;
        if (activeDateFilter === 'week' && (nDays < 0 || nDays > 7)) return false;
        if (DATE_REGEX.test(activeDateFilter) && localIsoDate(e.start) !== activeDateFilter) {
          return false;
        }
      } else if (e.weekdays && e.weekdays.length) {
        // Weekly events ("Every Thursday") have no date: show them only on their weekday.
        // "This week" and "Upcoming" keep them, since they happen every week.
        let day = null;
        if (activeDateFilter === 'today') day = now.getDay();
        else if (activeDateFilter === 'tomorrow') day = (now.getDay() + 1) % 7;
        else if (DATE_REGEX.test(activeDateFilter)) {
          const [y, m, d] = activeDateFilter.split('-').map(Number);
          day = new Date(y, m - 1, d).getDay();
        }
        if (day !== null && !e.weekdays.includes(day)) return false;
      }

      return true;
    });
  }

  // --- Calendar Export (.ics & Google) ---
  // Trailing Z marks the time as UTC; without it calendar apps read it as local time.
  const icsUtc = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '').slice(0, 15) + 'Z';
  const icsDay = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;

  // Text values must escape \ ; , and line breaks, or calendar apps cut the field short or reject the file.
  function icsText(str) {
    return String(str ?? '')
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\r\n|\r|\n/g, '\\n');
  }

  // Lines longer than 75 bytes must be folded: CRLF plus a space, never inside a character.
  function icsFold(line) {
    const out = [];
    let cur = '';
    let bytes = 0;
    for (const ch of line) {
      const cp = ch.codePointAt(0);
      const b = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
      if (bytes + b > (out.length ? 74 : 75)) {
        out.push(cur);
        cur = '';
        bytes = 0;
      }
      cur += ch;
      bytes += b;
    }
    out.push(cur);
    return out.join('\r\n ');
  }

  // A deadline the source gave without a time ("12/15/2026") is an all-day event,
  // not a made-up 9 to 10 AM slot.
  const isAllDay = (ev) => Boolean(ev.start) && !ev.timed && ev.category === 'important_date';

  function icsEventLines(ev, stamp) {
    const start = ev.start || stamp;
    const end = ev.end || new Date(start.getTime() + HOUR);
    const link = safeHttpUrl(ev.link);
    const desc = (ev.description || '').slice(0, 600) + (link ? `\n\nOriginal link: ${link}` : '');
    const lines = ['BEGIN:VEVENT', `UID:${ev.id}@foodradar.umbc`, `DTSTAMP:${icsUtc(stamp)}`];
    if (isAllDay(ev)) {
      const next = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
      lines.push(`DTSTART;VALUE=DATE:${icsDay(start)}`, `DTEND;VALUE=DATE:${icsDay(next)}`);
    } else {
      lines.push(`DTSTART:${icsUtc(start)}`, `DTEND:${icsUtc(end > start ? end : new Date(start.getTime() + HOUR))}`);
    }
    lines.push(`SUMMARY:${icsText(ev.title || 'Event')}`);
    if (ev.location && ev.location_known !== false) lines.push(`LOCATION:${icsText(ev.location)}`);
    if (desc) lines.push(`DESCRIPTION:${icsText(desc)}`);
    lines.push('END:VEVENT');
    return lines;
  }

  function buildIcs(events, stamp = new Date()) {
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//UMBC Food Radar//EN', 'CALSCALE:GREGORIAN'];
    events.forEach((ev) => lines.push(...icsEventLines(ev, stamp)));
    lines.push('END:VCALENDAR');
    return lines.map(icsFold).join('\r\n') + '\r\n';
  }

  function downloadIcs(content, filename) {
    const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
  }

  function exportIcsFile(ev) {
    const name = (ev.title || 'event').replace(/[^\w\s\-]/g, '').trim().slice(0, 30).toLowerCase().replace(/\s+/g, '_') || 'event';
    downloadIcs(buildIcs([ev]), `${name}.ics`);
    showToast('Downloaded calendar file (.ics)');
  }

  function getGoogleCalendarUrl(ev) {
    const title = encodeURIComponent(ev.title || 'Event');
    const link = safeHttpUrl(ev.link);
    const desc = encodeURIComponent(`${ev.description || ''}${link ? `\n\nLink: ${link}` : ''}`);
    const loc = encodeURIComponent(ev.location_known ? ev.location : '');
    const start = ev.start || new Date();
    const end = ev.end || new Date(start.getTime() + HOUR);
    const fmt = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '').slice(0, 15) + 'Z';
    return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&dates=${fmt(start)}/${fmt(end)}&details=${desc}&location=${loc}`;
  }

  // --- Rendering Functions ---

  function renderSkeleton() {
    return `
      <section class="now-band">
        <div class="wrap">
          <div class="now-head">
            <h1>Free food right now</h1>
            <p>Scanning campus listings...</p>
          </div>
          <div class="now-cards">
            ${[1, 2, 3].map(() => `<div class="now-card skeleton" style="height:160px;opacity:.8;"></div>`).join('')}
          </div>
        </div>
      </section>
      <div class="wrap page">
        <main>
          <div style="margin-top:24px;">
            ${[1, 2, 3].map(() => `
              <div class="skeleton" style="height:26px;width:180px;margin-bottom:12px;"></div>
              <div class="skeleton" style="height:70px;margin-bottom:12px;"></div>
              <div class="skeleton" style="height:70px;margin-bottom:24px;"></div>
            `).join('')}
          </div>
        </main>
      </div>
    `;
  }

  function renderNowBand(eventsList) {
    const now = new Date();
    const foodOneTime = eventsList.filter((e) => e.category === 'food_event' && e.kind === 'one_time' && e.start);

    const live = foodOneTime.filter((e) => e.start <= now && e.end && now < e.end);
    const soon = foodOneTime.filter((e) => e.start > now && (e.start - now) <= 90 * MIN).sort((a, b) => a.start - b.start);
    const upcoming = foodOneTime.filter((e) => e.start > now && !soon.includes(e)).sort((a, b) => a.start - b.start);

    const cards = [...live, ...soon, ...upcoming].slice(0, 3);
    const isQuiet = live.length === 0 && soon.length === 0;

    let subText = 'Nothing is currently serving. Check upcoming listings below.';
    if (live.length > 0 && soon.length > 0) {
      subText = `${live.length} serving now, ${soon.length} starting within the hour.`;
    } else if (live.length > 0) {
      subText = `${live.length} serving right now. Arrive early while food lasts.`;
    } else if (soon.length > 0) {
      subText = `${soon.length} starting soon.`;
    }

    return `
      <section class="now-band ${isQuiet && cards.length === 0 ? 'quiet' : ''}" aria-labelledby="nowTitle">
        <div class="wrap">
          <div class="now-head">
            <h1 id="nowTitle">Free food right now</h1>
            <p>${subText}</p>
            <span class="clock">${icon('clock', 'icon-sm')} As of ${timeStr(now)}</span>
          </div>
          <div class="now-cards">
            ${cards.map((e) => {
              const isEventLive = e.start <= now && e.end && now < e.end;
              if (isEventLive) {
                const minsLeft = Math.max(0, Math.round((e.end - now) / MIN));
                const totalDur = Math.max(1, (e.end - e.start));
                const pctElapsed = Math.min(100, Math.max(0, ((now - e.start) / totalDur) * 100));
                return `
                  <div class="now-card" role="button" tabindex="0" data-id="${esc(e.id)}" onclick="window.app.openEvent(this.dataset.id)">
                    <span class="status"><span class="dot pulse"></span>Serving now</span>
                    <span class="remaining">${dur(minsLeft).replace(/ (min|hr)/, '<small>$1</small>')}<small>left</small></span>
                    <h3>${esc(e.title)}</h3>
                    <span class="where">${icon('pin', 'icon-sm')}${esc(e.location)}</span>
                    <div class="progress" aria-label="${Math.round(pctElapsed)}% elapsed"><span style="width:${pctElapsed}%"></span></div>
                  </div>
                `;
              }
              const minsToStart = Math.max(0, Math.round((e.start - now) / MIN));
              const isSoon = minsToStart <= 90;
              return `
                <div class="now-card ${isSoon ? '' : 'later'}" role="button" tabindex="0" data-id="${esc(e.id)}" onclick="window.app.openEvent(this.dataset.id)">
                  <span class="status soon">${isSoon ? 'Starts soon' : `Next up, ${dayName(e.start)}`}</span>
                  <span class="remaining">${isSoon ? `in ${minsToStart}<small>min</small>` : `${hm(e.start).t}<small>${hm(e.start).ap}</small>`}</span>
                  <h3>${esc(e.title)}</h3>
                  <span class="where">${icon('pin', 'icon-sm')}${esc(e.location)}</span>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      </section>
    `;
  }

  function renderToolbar(count) {
    const chip = (id, label, active) => `
      <button class="chip" data-when="${esc(id)}" aria-pressed="${active ? 'true' : 'false'}" onclick="window.app.setDateFilter(this.dataset.when)">${label}</button>
    `;

    // Available sources for popover
    const sourceCounts = new Map();
    const areaCounts = new Map();
    allEvents.forEach((e) => {
      if (activeView === 'food' && e.category !== 'food_event') return;
      if (activeView === 'events' && e.category !== 'campus_event') return;
      if (activeView === 'deadlines' && e.category !== 'important_date') return;
      sourceCounts.set(e.source, (sourceCounts.get(e.source) || 0) + 1);
      areaCounts.set(e.area, (areaCounts.get(e.area) || 0) + 1);
    });

    let left = '';
    if (activeView === 'food' || activeView === 'events') {
      left = `
        <div class="seg" role="group" aria-label="When">
          ${chip('upcoming', 'Upcoming', activeDateFilter === 'upcoming')}
          ${chip('today', 'Today', activeDateFilter === 'today')}
          ${chip('tomorrow', 'Tomorrow', activeDateFilter === 'tomorrow')}
          ${chip('week', 'This week', activeDateFilter === 'week')}
          <div class="dropdown" data-popover="date">
            <button class="chip menu ${DATE_REGEX.test(activeDateFilter) ? 'has-value' : ''}" aria-haspopup="dialog" aria-expanded="${showDatePopover ? 'true' : 'false'}" onclick="window.app.toggleDatePopover(event)">
              ${icon('calendar', 'icon-sm')}${DATE_REGEX.test(activeDateFilter) ? esc(activeDateFilter) : 'Pick a date'}
            </button>
            ${showDatePopover ? renderDatePopover() : ''}
          </div>
        </div>
        <span class="divider-v"></span>
        <div class="dropdown" data-popover="sources">
          <button class="chip menu ${selectedSources.size ? 'has-value' : ''}" aria-haspopup="dialog" aria-expanded="${showSourcesPopover ? 'true' : 'false'}" onclick="window.app.toggleSourcesPopover(event)">
            ${icon('sliders', 'icon-sm')}Sources${selectedSources.size ? `<span class="n">${selectedSources.size}</span>` : ''}${icon('chev-down', 'icon-sm')}
          </button>
          ${showSourcesPopover ? renderSourcesPopover(sourceCounts) : ''}
        </div>
        <div class="dropdown" data-popover="area">
          <button class="chip menu ${selectedAreas.size ? 'has-value' : ''}" aria-haspopup="dialog" aria-expanded="${showAreaPopover ? 'true' : 'false'}" onclick="window.app.toggleAreaPopover(event)">
            ${icon('pin', 'icon-sm')}Near${selectedAreas.size ? `<span class="n">${selectedAreas.size}</span>` : ''}${icon('chev-down', 'icon-sm')}
          </button>
          ${showAreaPopover ? renderAreaPopover(areaCounts) : ''}
        </div>
      `;

      if (activeView === 'events') {
        left += `
          <button class="toggle" role="switch" aria-checked="${freeFoodOnlyFilter}" onclick="window.app.toggleFreeFoodFilter()">
            <span class="switch"></span>Free food only
          </button>
        `;
      }
    } else if (activeView === 'deadlines') {
      left = `
        <div class="seg" role="group" aria-label="Kind">
          ${chip('upcoming', `All <span class="n">${count}</span>`, activeDateFilter === 'upcoming')}
          ${chip('week', 'Next 7 days', activeDateFilter === 'week')}
        </div>
      `;
    } else {
      left = `
        <div class="seg">
          <span style="font-weight:600;font-size:var(--fs-13);color:var(--ink-2);">${count} saved items</span>
        </div>
      `;
    }

    const countLabel = activeView === 'food' ? `${count} free food listings` : activeView === 'events' ? `${count} campus events` : activeView === 'deadlines' ? `${count} deadlines` : `${count} saved`;

    // While a popover is open the toolbar is lifted above the bottom nav, so the
    // phone-size sheet (fixed to the bottom of the screen) is not covered by it.
    const popOpen = showSourcesPopover || showDatePopover || showAreaPopover;
    return `
      <div class="toolbar ${popOpen ? 'pop-open' : ''}">
        <div class="wrap">
          ${left}
          <span class="result-count">${countLabel}</span>
        </div>
      </div>
    `;
  }

  // "Pick a date": the same month grid as the side rail, in a popover. The rail is
  // hidden below 960px, so on phones this is the only way to pick a day.
  function renderDatePopover() {
    const hasDate = DATE_REGEX.test(activeDateFilter);
    return `
      <div class="popover-scrim mobile-only" onclick="window.app.toggleDatePopover(event)"></div>
      <div class="popover date-popover" role="dialog" aria-label="Pick a date" onclick="event.stopPropagation()">
        ${renderMiniCalendar()}
        <div class="popover-foot">
          <button class="text-btn" ${hasDate ? '' : 'disabled'} onclick="window.app.setDateFilter('upcoming')">Clear date</button>
          <button class="text-btn strong" onclick="window.app.toggleDatePopover()">Close</button>
        </div>
      </div>
    `;
  }

  function renderSourcesPopover(sourceCounts) {
    return `
      <div class="popover-scrim mobile-only" onclick="window.app.toggleSourcesPopover(event)"></div>
      <div class="popover" role="dialog" aria-label="Filter by source" onclick="event.stopPropagation()">
        <h4>Filter by campus source</h4>
        ${[...sourceCounts.entries(), ...[...selectedSources].filter((x) => !sourceCounts.has(x)).map((x) => [x, 0])].map(([srcName, srcCount]) => {
          const isSelected = selectedSources.has(srcName);
          return `
            <div class="check-row ${isSelected ? 'on' : ''}" data-source="${esc(srcName)}" onclick="window.app.toggleSourceSelection(this.dataset.source)">
              <span class="box">${isSelected ? icon('check', 'icon-sm') : ''}</span>
              ${esc(srcName)}
              <span class="n">${srcCount}</span>
            </div>
          `;
        }).join('')}
        <div class="popover-foot">
          <button class="text-btn" onclick="window.app.clearSources()">Clear all</button>
          <button class="text-btn strong" onclick="window.app.toggleSourcesPopover()">Apply</button>
        </div>
      </div>
    `;
  }

  // "Near": pick one or more buildings or areas. Busiest first; "Somewhere else"
  // and "Not listed" go last. An area that is picked stays in the list even when
  // this page has none, so it can still be unticked.
  function renderAreaPopover(areaCounts) {
    const counts = new Map(areaCounts);
    selectedAreas.forEach((a) => { if (!counts.has(a)) counts.set(a, 0); });
    const tail = (a) => (a === AREA_NONE ? 2 : a === AREA_OTHER ? 1 : 0);
    const areas = [...counts.entries()].sort((x, y) => tail(x[0]) - tail(y[0]) || y[1] - x[1] || x[0].localeCompare(y[0]));
    return `
      <div class="popover-scrim mobile-only" onclick="window.app.toggleAreaPopover(event)"></div>
      <div class="popover area-popover" role="dialog" aria-label="Filter by building or area" onclick="event.stopPropagation()">
        <h4>Near a building or area</h4>
        ${areas.map(([area, n]) => {
          const isSelected = selectedAreas.has(area);
          return `
            <div class="check-row ${isSelected ? 'on' : ''}" role="checkbox" aria-checked="${isSelected}" tabindex="0" data-area="${esc(area)}" onclick="window.app.toggleAreaSelection(this.dataset.area)" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();window.app.toggleAreaSelection(this.dataset.area)}">
              <span class="box">${isSelected ? icon('check', 'icon-sm') : ''}</span>
              ${esc(area)}
              <span class="n">${n}</span>
            </div>
          `;
        }).join('')}
        <div class="popover-foot">
          <button class="text-btn" onclick="window.app.clearAreas()">Clear all</button>
          <button class="text-btn strong" onclick="window.app.toggleAreaPopover()">Apply</button>
        </div>
      </div>
    `;
  }

  function renderRow(e) {
    const isSaved = savedEventIds.has(e.id);
    let timeText = 'TBA';
    let endText = '';

    if (e.start) {
      const t = hm(e.start);
      timeText = `${t.t} <span style="font-size:.7em;font-weight:650">${t.ap}</span>`;
      if (e.end) {
        const et = hm(e.end);
        endText = `<small>to ${et.ap === t.ap ? et.t : timeStr(e.end)}</small>`;
      }
    } else if (e.recurrence_text) {
      timeText = `<span style="font-size:var(--fs-12);font-weight:600;">${esc(e.recurrence_text)}</span>`;
    }

    // Status Tags
    const now = new Date();
    const tags = [];
    if (e.start && e.end && e.start <= now && now < e.end) {
      tags.push(`<span class="tag live"><span class="dot"></span>Happening now</span>`);
    } else if (e.start && e.start > now && (e.start - now) <= 90 * MIN) {
      const m = Math.round((e.start - now) / MIN);
      tags.push(`<span class="tag soon">Starts in ${m} min</span>`);
    }

    (e.food_items || []).forEach((f) => {
      tags.push(`<span class="tag food">${esc(f)}</span>`);
    });

    if (e.category === 'campus_event' && e.event_type) {
      tags.push(`<span class="tag">${esc(e.event_type)}</span>`);
    }

    return `
      <article class="row ${openEventId === e.id ? 'selected' : ''}" tabindex="0" role="button" data-id="${esc(e.id)}" onclick="window.app.openEvent(this.dataset.id)">
        <div class="time">${timeText}${endText}</div>
        <div>
          <h3>${esc(e.title)}</h3>
          <div class="meta">
            <span>${icon('pin', 'icon-sm')}${esc(e.location)}</span>
            <span class="src">${esc(e.source)}</span>
          </div>
          ${tags.length ? `<div class="tags">${tags.join('')}</div>` : ''}
        </div>
        <button class="save ${isSaved ? 'on' : ''}" aria-label="${isSaved ? 'Remove from saved' : 'Save'}" data-id="${esc(e.id)}" onclick="window.app.toggleSave(this.dataset.id, event)">
          ${icon('bookmark')}
        </button>
      </article>
    `;
  }

  function renderTimeline(eventsList) {
    if (eventsList.length === 0) {
      return `
        <div class="empty">
          <span class="ico">${icon('search')}</span>
          <h3>No events found</h3>
          <p>No listings matched your current filters. Try resetting the search or picking another date.</p>
          <button class="btn primary" onclick="window.app.resetFilters()">Reset filters</button>
        </div>
      `;
    }

    const now = new Date();
    const groups = new Map();

    eventsList.forEach((e) => {
      const groupKey = e.start ? startOfDay(e.start).getTime() : 0;
      if (!groups.has(groupKey)) groups.set(groupKey, []);
      groups.get(groupKey).push(e);
    });

    const sortedEntries = [...groups.entries()].sort(([tA], [tB]) => {
      // Put dated events in chronological order, ongoing resources at the bottom
      if (tA === 0) return 1;
      if (tB === 0) return -1;
      return tA - tB;
    });

    return sortedEntries.map(([keyTime, items]) => {
      items.sort((a, b) => {
        const timeA = a.start ? a.start.getTime() : 0;
        const timeB = b.start ? b.start.getTime() : 0;
        return timeA - timeB;
      });

      if (keyTime === 0) {
        return `
          <section class="day">
            <div class="day-head">
              <h2>Ongoing Campus Resources</h2>
              <span class="n">${items.length} listings</span>
            </div>
            ${items.map(renderRow).join('')}
          </section>
        `;
      }

      const d = new Date(keyTime);
      return `
        <section class="day" aria-label="${longDate(d)}">
          <div class="day-head">
            <h2>${dayName(d, now)}</h2>
            <span class="date">${shortDate(d)}</span>
            <span class="n">${items.length} ${items.length === 1 ? 'event' : 'events'}</span>
          </div>
          ${items.map(renderRow).join('')}
        </section>
      `;
    }).join('');
  }

  function renderDeadlinesView(deadlinesList) {
    const now = new Date();
    const urgent = deadlinesList.filter((d) => d.start && dayDiff(d.start, now) <= 7);
    const later = deadlinesList.filter((d) => !d.start || dayDiff(d.start, now) > 7);

    const renderRowDl = (d) => {
      const n = d.start ? dayDiff(d.start, now) : 0;
      const cls = n <= 3 ? 'urgent' : n <= 7 ? 'soon' : 'later';
      const big = n === 0 ? 'Today' : n < 0 ? 'Past' : n;
      const small = n === 0 ? '' : n === 1 ? 'day' : 'days';
      const isSaved = savedEventIds.has(d.id);

      return `
        <article class="dl-row" data-id="${esc(d.id)}" onclick="window.app.openEvent(this.dataset.id)">
          <div class="countdown ${cls}">${big}${small ? `<small>${small}</small>` : ''}</div>
          <div>
            <h3>${esc(d.title)}</h3>
            <div class="meta">
              <span>${d.start ? longDate(d.start) : 'TBA'}</span>
              <span>${esc(d.source)}</span>
            </div>
          </div>
          <button class="save ${isSaved ? 'on' : ''}" aria-label="Save" data-id="${esc(d.id)}" onclick="window.app.toggleSave(this.dataset.id, event)">
            ${icon('bookmark')}
          </button>
        </article>
      `;
    };

    return `
      <div class="wrap page-intro">
        <h1>Academic & Billing Deadlines</h1>
        <p>Registrar deadlines, semester dates, and billing schedules counted down from today.</p>
      </div>
      ${renderToolbar(deadlinesList.length)}
      <div class="wrap page">
        <main>
          ${deadlinesList.length === 0 ? `
            <div class="empty">
              <span class="ico">${icon('calendar')}</span>
              <h3>No deadlines found</h3>
              <p>No academic deadlines matched your filters. Try All or another date.</p>
              <button class="btn primary" onclick="window.app.resetFilters()">Reset filters</button>
            </div>` : ''}
          ${urgent.length ? `<section class="dl-group"><h2>Next 7 days</h2>${urgent.map(renderRowDl).join('')}</section>` : ''}
          ${later.length ? `<section class="dl-group"><h2>Upcoming this semester</h2>${later.map(renderRowDl).join('')}</section>` : ''}
        </main>
        <aside class="rail">
          ${renderMiniCalendar()}
          <section class="rail-section">
            <div class="panel alert-card">
              <h2>${icon('calendar', 'icon-sm')} Add to Google or Outlook</h2>
              <p>Keep these deadlines on your calendar so you never miss registration or payment dates.</p>
              <button class="btn primary block" onclick="window.app.exportAllDeadlinesIcs()">Download all deadlines (.ics)</button>
            </div>
          </section>
        </aside>
      </div>
    `;
  }

  function renderSavedView(savedList) {
    if (savedList.length === 0) {
      return `
        <div class="wrap page-intro"><h1>Saved Items</h1></div>
        <div class="wrap page single">
          <main>
            <div class="empty">
              <span class="ico">${icon('bookmark')}</span>
              <h3>Nothing saved yet</h3>
              <p>Tap the bookmark icon on any food listing, event, or deadline to save it for easy access.</p>
              <button class="btn primary" onclick="window.app.setView('food')">Browse free food</button>
            </div>
          </main>
        </div>
      `;
    }

    return `
      <div class="wrap page-intro">
        <h1>Saved Items</h1>
        <p>Your bookmarked food events, campus gatherings, and deadlines stored locally on this device.</p>
      </div>
      ${renderToolbar(savedList.length)}
      <div class="wrap page">
        <main>
          ${renderTimeline(savedList.filter((e) => e.category !== 'important_date'))}
          ${savedList.some((e) => e.category === 'important_date') ? `
            <section class="dl-group">
              <h2>Saved Deadlines</h2>
              ${savedList.filter((e) => e.category === 'important_date').map((d) => `
                <article class="dl-row" data-id="${esc(d.id)}" onclick="window.app.openEvent(this.dataset.id)">
                  <div class="countdown urgent">${d.start ? dayDiff(d.start) : 0}<small>days</small></div>
                  <div><h3>${esc(d.title)}</h3><div class="meta">${d.start ? longDate(d.start) : 'TBA'}</div></div>
                  <button class="save on" data-id="${esc(d.id)}" onclick="window.app.toggleSave(this.dataset.id, event)">${icon('bookmark')}</button>
                </article>
              `).join('')}
            </section>
          ` : ''}
        </main>
        <aside class="rail">
          ${renderMiniCalendar()}
        </aside>
      </div>
    `;
  }

  function renderMiniCalendar() {
    const base = new Date();
    const curr = new Date(base.getFullYear(), base.getMonth() + calendarMonthOffset, 1);
    const yr = curr.getFullYear();
    const mo = curr.getMonth();
    const firstDay = new Date(yr, mo, 1).getDay();
    const totalDays = new Date(yr, mo + 1, 0).getDate();
    const prevDays = new Date(yr, mo, 0).getDate();

    const foodDays = new Set(allEvents.filter((e) => e.category === 'food_event' && e.start).map((e) => e.start.toDateString()));
    const dlDays = new Set(allEvents.filter((e) => e.category === 'important_date' && e.start).map((e) => e.start.toDateString()));

    let cells = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((w) => `<div class="wd">${w}</div>`).join('');

    for (let i = firstDay - 1; i >= 0; i--) {
      cells += `<div class="d muted">${prevDays - i}</div>`;
    }

    for (let d = 1; d <= totalDays; d++) {
      const dt = new Date(yr, mo, d);
      const dtStr = dt.toDateString();
      const isoStr = localIsoDate(dt);
      const isToday = dtStr === base.toDateString();
      const isFilterActive = activeDateFilter === isoStr;
      const hasFood = foodDays.has(dtStr);
      const hasDl = dlDays.has(dtStr);

      const dots = (hasFood ? '<i></i>' : '') + (hasDl ? '<i class="deadline"></i>' : '');
      cells += `
        <div class="d ${isToday ? 'today' : ''} ${isFilterActive ? 'active-filter' : ''}" onclick="window.app.setDateFilter('${isoStr}')">
          ${d}${dots}
        </div>
      `;
    }

    const tail = (7 - ((firstDay + totalDays) % 7)) % 7;
    for (let d = 1; d <= tail; d++) {
      cells += `<div class="d muted">${d}</div>`;
    }

    return `
      <div class="panel mini-cal">
        <div class="mini-cal-head">
          ${curr.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
          <div>
            <button aria-label="Previous month" onclick="window.app.navCalendar(-1)">${icon('chev-left', 'icon-sm')}</button>
            <button aria-label="Next month" onclick="window.app.navCalendar(1)">${icon('chev-right', 'icon-sm')}</button>
          </div>
        </div>
        <div class="cal-grid">${cells}</div>
        <div class="cal-legend">
          <span><i></i>Free food</span>
          <span><i class="deadline"></i>Deadline</span>
        </div>
      </div>
    `;
  }

  function renderSideRail() {
    const deadlinesUpcoming = allEvents
      .filter((e) => e.category === 'important_date' && e.start && dayDiff(e.start) >= 0)
      .sort((a, b) => a.start - b.start)
      .slice(0, 3);

    const resources = allEvents.filter((e) => e.category === 'food_event' && e.kind !== 'one_time');

    return `
      <aside class="rail" aria-label="Calendar and deadlines">
        ${renderMiniCalendar()}
        ${deadlinesUpcoming.length ? `
          <section class="rail-section">
            <h2>Deadlines coming up <a onclick="window.app.setView('deadlines')">See all</a></h2>
            <div class="panel list-tight">
              ${deadlinesUpcoming.map((d) => `
                <div class="mini-row" role="button" tabindex="0" data-id="${esc(d.id)}" onclick="window.app.openEvent(this.dataset.id)">
                  <div class="countdown ${dayDiff(d.start) <= 3 ? 'urgent' : 'soon'}">
                    ${dayDiff(d.start) === 0 ? 'Today' : dayDiff(d.start)}<small>${dayDiff(d.start) === 0 ? '' : 'days'}</small>
                  </div>
                  <div>
                    <strong>${esc(d.title)}</strong>
                    <span>${shortDate(d.start)}, ${esc(d.source)}</span>
                  </div>
                </div>
              `).join('')}
            </div>
          </section>
        ` : ''}

        ${resources.length ? `
          <section class="rail-section">
            <h2>Always on campus</h2>
            <div class="panel list-tight">
              ${resources.map((r) => `
                <div class="resource" role="button" tabindex="0" data-id="${esc(r.id)}" onclick="window.app.openEvent(this.dataset.id)">
                  <span class="ico">${icon(r.kind === 'ongoing' ? 'bag' : 'leaf')}</span>
                  <div>
                    <strong>${esc(r.title)}</strong>
                    <span>${esc(r.recurrence_text)}</span>
                    <span>${esc(r.location)}</span>
                  </div>
                </div>
              `).join('')}
            </div>
          </section>
        ` : ''}

        <section class="rail-section">
          <div class="panel alert-card">
            <h2>${icon('bell', 'icon-sm')} Discord Food Alerts</h2>
            <p>New free-food listings are posted to the UMBC Food Radar Discord channel within minutes of appearing.</p>
            <a class="btn block" href="https://discord.gg/" target="_blank" rel="noopener">Join Discord notifications</a>
          </div>
        </section>
      </aside>
    `;
  }

  function renderDrawer(ev) {
    if (!ev) return '';
    const now = new Date();
    const isDeadline = ev.category === 'important_date';
    const isFood = ev.category === 'food_event';
    const isLive = ev.start && ev.end && ev.start <= now && now < ev.end;
    const isSaved = savedEventIds.has(ev.id);
    const originalLink = safeHttpUrl(ev.link);

    let whenText = 'Date announced on original listing';
    if (isDeadline) {
      whenText = ev.start ? longDate(ev.start) : 'TBA';
    } else if (ev.start) {
      const dn = dayName(ev.start);
      const isRel = dn === 'Today' || dn === 'Tomorrow' || dn === 'Yesterday';
      whenText = `${isRel ? `${dn}, ` : ''}${longDate(ev.start)}<br>${timeStr(ev.start)}${ev.end ? ` to ${timeStr(ev.end)}` : ''}`;
    } else if (ev.recurrence_text) {
      whenText = esc(ev.recurrence_text);
    }

    const sameDayFood = !ev.start ? [] : allEvents.filter((x) =>
      x.id !== ev.id && x.category === 'food_event' && x.start && x.start.toDateString() === ev.start.toDateString()
    ).slice(0, 3);

    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    // Campus buildings get ", UMBC" so the map finds the right one; a place
    // off campus (an Eventbrite venue) is searched as it is.
    const onCampus = ev.area && ev.area !== AREA_OTHER && ev.area !== AREA_NONE && ev.area !== 'Online';
    const mapsQuery = encodeURIComponent(onCampus ? `${ev.location}, UMBC` : ev.location);
    const mapsLink = isIOS
      ? `https://maps.apple.com/?q=${mapsQuery}`
      : `https://www.google.com/maps/search/?api=1&query=${mapsQuery}`;
    const mapsLabel = isIOS ? 'Open in Apple Maps &rarr;' : 'Open in Google Maps &rarr;';

    return `
      <div class="scrim" onclick="window.app.closeDrawer()"></div>
      <aside class="drawer" role="dialog" aria-modal="true" aria-labelledby="dTitle">
        <div class="drawer-handle mobile-only" aria-hidden="true"></div>
        <div class="drawer-top">
          <div class="crumbs">
            ${isDeadline ? '<span class="tag urgent">Deadline</span>' : isFood ? '<span class="tag food">Free food</span>' : `<span class="tag">${esc(ev.event_type || 'Event')}</span>`}
            <span class="tag">${esc(ev.source)}</span>
          </div>
          <button class="icon-btn" onclick="window.app.closeDrawer()" aria-label="Close">
            ${icon('x')}
          </button>
        </div>

        <div class="drawer-body">
          <h2 class="title" id="dTitle">${esc(ev.title)}</h2>

          ${isLive ? `
            <div class="live-strip">
              <span class="dot pulse"></span>Serving now, ${dur(Math.max(0, Math.round((ev.end - now) / MIN)))} remaining
              <div class="progress"><span style="width:${Math.min(100, Math.max(0, ((now - ev.start) / (ev.end - ev.start)) * 100))}%"></span></div>
            </div>
          ` : ''}

          ${isDeadline && ev.start ? `
            <div class="live-strip" style="background:var(--urgent-wash);color:var(--urgent)">
              ${icon('alarm', 'icon-sm')}Due in ${dayDiff(ev.start)} days (${shortDate(ev.start)})
            </div>
          ` : ''}

          <dl class="facts">
            <div class="fact">
              ${icon('clock')}
              <div><dt>When</dt><dd>${whenText}</dd></div>
            </div>
            ${ev.location && !ev.location_known ? `
              <div class="fact">
                ${icon('pin')}
                <div><dt>Where</dt><dd>The source doesn't say. Check the original event page.</dd></div>
              </div>
            ` : ev.location ? `
              <div class="fact">
                ${icon('pin')}
                <div>
                  <dt>Where</dt>
                  <dd>
                    ${esc(ev.location)}
                    ${/online|zoom|virtual|webex|teams|discord/i.test(ev.location) ? `
                      <span class="tag" style="margin-left:6px;font-size:11px;">Virtual / Online</span>
                    ` : `
                      <br>
                      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:4px;">
                        <a href="${mapsLink}" target="_blank" rel="noopener">
                          ${mapsLabel}
                        </a>
                        <span style="color:var(--ink-4);">&bull;</span>
                        <a href="https://fm.umbc.edu/maps/" target="_blank" rel="noopener" style="color:var(--ink-3);text-decoration:underline;font-size:12px;">
                          UMBC Campus Directory
                        </a>
                      </div>
                    `}
                  </dd>
                </div>
              </div>
            ` : ''}
            ${(ev.food_items || []).length ? `
              <div class="fact">
                ${icon('food')}
                <div>
                  <dt>Food items detected</dt>
                  <dd>
                    <div class="tags" style="margin-top:4px">
                      ${ev.food_items.map((f) => `<span class="tag food">${esc(f)}</span>`).join('')}
                    </div>
                    <span class="note">Detected from announcement text. Food supplies are limited, arrive promptly.</span>
                  </dd>
                </div>
              </div>
            ` : ''}
          </dl>

          ${ev.description ? `<p class="about">${esc(ev.description)}</p>` : ''}

          ${originalLink ? `<p style="margin-top:20px;">
            <a href="${esc(originalLink)}" target="_blank" rel="noopener" style="font-size:var(--fs-13);font-weight:600;color:var(--ink-2);display:inline-flex;gap:6px;align-items:center;">
              ${icon('external', 'icon-sm')} View original event page on ${esc(ev.source)}
            </a>
          </p>` : ''}

          ${sameDayFood.length ? `
            <div class="also">
              <h4>More free food ${dayName(ev.start).toLowerCase()}</h4>
              ${sameDayFood.map((x) => `
                <a data-id="${esc(x.id)}" onclick="window.app.openEvent(this.dataset.id)">
                  <b>${x.start ? timeStr(x.start) : 'TBA'}</b>
                  <span>${esc(x.title)}<br><span style="color:var(--ink-3)">${esc(x.location)}</span></span>
                </a>
              `).join('')}
            </div>
          ` : ''}
        </div>

        <div class="drawer-actions">
          <button class="btn primary" data-id="${esc(ev.id)}" onclick="window.app.exportIcs(this.dataset.id)">
            ${icon('calendar', 'icon-sm')} Add to calendar
          </button>
          <button class="btn ${isSaved ? 'gold' : ''}" data-id="${esc(ev.id)}" onclick="window.app.toggleSave(this.dataset.id, event)">
            ${icon('bookmark', 'icon-sm')} <span>${isSaved ? 'Saved' : 'Save'}</span>
          </button>
          <button class="btn" data-id="${esc(ev.id)}" onclick="window.app.shareEvent(this.dataset.id)">
            ${icon('share', 'icon-sm')} <span>Share</span>
          </button>
        </div>
      </aside>
    `;
  }

  // --- Main View Renderer ---
  // The app re-renders by replacing #app's HTML, which used to replay the slide-in of an
  // open popover or drawer on every tick or arrow tap, and threw away scroll spots: the
  // phone toolbar jumped back to its first chip, so a tapped Near or Sources chip slid
  // out of view. Remember what was open and where things were scrolled, and put it back
  // when the same thing is still on screen after the render.
  const KEEP_SCROLL = [
    { sel: '.toolbar .wrap', key: 'view' },
    { sel: '.now-cards', key: 'view' },
    { sel: '.popover', key: 'popover' },
    { sel: '.drawer-body', key: 'drawer' },
  ];
  let lastRendered = { view: null, popover: null, drawer: null };

  function openPopoverName() {
    if (showDatePopover) return 'date';
    if (showSourcesPopover) return 'sources';
    if (showAreaPopover) return 'area';
    return null;
  }

  function captureScroll(root) {
    const spots = {};
    KEEP_SCROLL.forEach(({ sel }) => {
      const el = root.querySelector(sel);
      if (el) spots[sel] = { left: el.scrollLeft, top: el.scrollTop };
    });
    return spots;
  }

  function settleRender(root, prev, next, spots) {
    const same = (key) => next[key] != null && next[key] === prev[key];
    if (same('popover')) {
      root.querySelectorAll('.popover, .popover-scrim').forEach((el) => el.classList.add('settled'));
    }
    if (same('drawer')) {
      root.querySelectorAll('.drawer, .scrim').forEach((el) => el.classList.add('settled'));
    }
    KEEP_SCROLL.forEach(({ sel, key }) => {
      const spot = spots[sel];
      const el = root.querySelector(sel);
      if (!spot || !el || !same(key)) return;
      el.scrollLeft = spot.left;
      el.scrollTop = spot.top;
    });
  }

  function renderApp() {
    const appEl = document.getElementById('app');
    const filtered = getFilteredEvents();
    const openedEvent = openEventId ? allEvents.find((e) => e.id === openEventId) : null;

    const now = new Date();
    // An event with a day but no time (most deadlines) counts until the day is over, not until its 10 AM placeholder end.
    const isCurrent = (e) => !e.start || e.kind === 'ongoing' || e.kind === 'recurring' || (!e.timed ? dayDiff(e.start, now) >= 0 : (e.end ? e.end >= now : dayDiff(e.start, now) >= 0));

    // Primary & bottom nav update
    const NAV = [
      { id: 'food', label: 'Free food', icon: 'food', n: allEvents.filter((e) => e.category === 'food_event' && isCurrent(e)).length },
      { id: 'events', label: 'Events', icon: 'ticket', n: allEvents.filter((e) => e.category === 'campus_event' && isCurrent(e)).length },
      { id: 'deadlines', label: 'Deadlines', icon: 'alarm', n: allEvents.filter((e) => e.category === 'important_date' && isCurrent(e)).length },
      { id: 'saved', label: 'Saved', icon: 'bookmark', n: savedBadgeCount(allEvents, savedEventIds, now) },
    ];

    document.getElementById('primaryNav').innerHTML = NAV.map((n) => `
      <button data-view="${n.id}" ${n.id === activeView ? 'aria-current="page"' : ''} onclick="window.app.setView('${n.id}')">
        ${icon(n.icon, 'icon-sm')}${n.label}
        <span class="count">${n.n}</span>
      </button>
    `).join('');

    document.getElementById('bottomNav').innerHTML = NAV.map((n) => `
      <button data-view="${n.id}" ${n.id === activeView ? 'aria-current="page"' : ''} onclick="window.app.setView('${n.id}')">
        <span class="pill">
          ${icon(n.icon)}
          ${n.n > 0 ? `<span class="badge">${n.n > 99 ? '99+' : n.n}</span>` : ''}
        </span>
        ${n.label}
      </button>
    `).join('');

    let contentHtml = '';

    if (activeView === 'deadlines') {
      contentHtml = renderDeadlinesView(filtered);
    } else if (activeView === 'saved') {
      contentHtml = renderSavedView(filtered);
    } else if (activeView === 'events') {
      contentHtml = `
        <div class="wrap page-intro">
          <h1>Campus Events</h1>
          <p>Talks, games, workshops, and student meetings across UMBC gathered into one place.</p>
        </div>
        ${renderToolbar(filtered.length)}
        <div class="wrap page">
          <main id="main">
            ${renderTimeline(filtered)}
          </main>
          ${renderSideRail()}
        </div>
      `;
    } else {
      // Default: Food View
      contentHtml = `
        ${renderNowBand(allEvents)}
        ${renderToolbar(filtered.length)}
        <div class="wrap page">
          <main id="main">
            ${renderTimeline(filtered)}
          </main>
          ${renderSideRail()}
        </div>
      `;
    }

    const spots = captureScroll(appEl);
    const rendered = { view: activeView, popover: openPopoverName(), drawer: openedEvent ? openedEvent.id : null };
    appEl.innerHTML = contentHtml + renderDrawer(openedEvent);
    settleRender(appEl, lastRendered, rendered, spots);
    lastRendered = rendered;
    if (openedEvent) {
      document.body.style.overflow = 'hidden';
      attachDrawerGestures();
    } else {
      document.body.style.overflow = '';
    }

    updateUrlParams();
  }

  function attachDrawerGestures() {
    const drawer = document.querySelector('.drawer');
    if (!drawer || window.innerWidth > 960) return;

    let startY = 0;
    let currentY = 0;
    let isDragging = false;

    const dragTargets = [
      drawer.querySelector('.drawer-handle'),
      drawer.querySelector('.drawer-top')
    ].filter(Boolean);

    dragTargets.forEach((el) => {
      el.addEventListener('touchstart', (e) => {
        startY = e.touches[0].clientY;
        currentY = startY;
        isDragging = true;
        drawer.style.transition = 'none';
      }, { passive: true });
    });

    window.addEventListener('touchmove', (e) => {
      if (!isDragging) return;
      currentY = e.touches[0].clientY;
      const deltaY = currentY - startY;
      if (deltaY > 0) {
        drawer.style.transform = `translateY(${deltaY}px)`;
      }
    }, { passive: true });

    window.addEventListener('touchend', () => {
      if (!isDragging) return;
      isDragging = false;
      const deltaY = currentY - startY;
      drawer.style.transition = 'transform 0.22s cubic-bezier(0.16, 1, 0.3, 1)';
      if (deltaY > 80) {
        drawer.style.transform = 'translateY(100%)';
        setTimeout(() => window.app.closeDrawer(), 180);
      } else {
        drawer.style.transform = 'translateY(0)';
      }
    }, { passive: true });
  }

  // --- Public App Interface for Event Handlers ---
  window.app = {
    setView(v) {
      if (!VALID_VIEWS.has(v)) return;
      if (navigator.vibrate) { try { navigator.vibrate(8); } catch (_) {} }
      activeView = v;
      activeDateFilter = 'upcoming';
      renderApp();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },

    setDateFilter(w) {
      if (!VALID_WHEN_TOKENS.has(w) && !DATE_REGEX.test(w)) return;
      if (activeDateFilter === w && w !== 'upcoming') {
        activeDateFilter = 'upcoming';
      } else {
        activeDateFilter = w;
      }
      showDatePopover = false;
      renderApp();
    },

    toggleSourcesPopover(ev) {
      if (ev) ev.stopPropagation();
      showSourcesPopover = !showSourcesPopover;
      if (showSourcesPopover) { showDatePopover = false; showAreaPopover = false; }
      renderApp();
    },

    toggleAreaPopover(ev) {
      if (ev) ev.stopPropagation();
      showAreaPopover = !showAreaPopover;
      if (showAreaPopover) { showDatePopover = false; showSourcesPopover = false; }
      renderApp();
    },

    toggleAreaSelection(area) {
      if (typeof area !== 'string') return;
      if (selectedAreas.has(area)) selectedAreas.delete(area);
      else selectedAreas.add(area);
      renderApp();
    },

    clearAreas() {
      selectedAreas.clear();
      showAreaPopover = false;
      renderApp();
    },

    toggleDatePopover(ev) {
      if (ev) ev.stopPropagation();
      showDatePopover = !showDatePopover;
      if (showDatePopover) {
        showSourcesPopover = false;
        showAreaPopover = false;
        // Open on the picked day's month, or this month.
        if (DATE_REGEX.test(activeDateFilter)) {
          const [y, m] = activeDateFilter.split('-').map(Number);
          const base = new Date();
          calendarMonthOffset = (y - base.getFullYear()) * 12 + (m - 1 - base.getMonth());
        } else {
          calendarMonthOffset = 0;
        }
      }
      renderApp();
    },

    toggleSourceSelection(srcName) {
      if (selectedSources.has(srcName)) selectedSources.delete(srcName);
      else selectedSources.add(srcName);
      renderApp();
    },

    clearSources() {
      selectedSources.clear();
      showSourcesPopover = false;
      renderApp();
    },

    toggleFreeFoodFilter() {
      freeFoodOnlyFilter = !freeFoodOnlyFilter;
      renderApp();
    },

    resetFilters() {
      searchQuery = '';
      activeDateFilter = 'upcoming';
      selectedSources.clear();
      selectedAreas.clear();
      freeFoodOnlyFilter = false;
      const sInput = document.getElementById('searchInput');
      if (sInput) sInput.value = '';
      const mInput = document.getElementById('mobileSearchInput');
      if (mInput) mInput.value = '';
      const clrBtn = document.getElementById('clearMobileSearchBtn');
      if (clrBtn) clrBtn.style.display = 'none';
      renderApp();
    },

    navCalendar(delta) {
      calendarMonthOffset += delta;
      renderApp();
    },

    openEvent(id) {
      if (id && !isSafeId(id)) return;
      openEventId = id || null;
      renderApp();
    },

    closeDrawer() {
      openEventId = null;
      renderApp();
    },

    toggleSave(id, ev) {
      toggleSaveEvent(id, ev);
    },

    exportIcs(id) {
      const ev = allEvents.find((e) => e.id === id);
      if (ev) exportIcsFile(ev);
    },

    exportAllDeadlinesIcs() {
      // Only deadlines with a date that haven't passed; undated ones would land on today.
      const today = startOfDay(new Date());
      const deadlines = allEvents.filter((e) => e.category === 'important_date' && e.start && startOfDay(e.start) >= today);
      if (!deadlines.length) {
        showToast('No upcoming deadlines to download');
        return;
      }
      downloadIcs(buildIcs(deadlines), 'umbc_academic_deadlines.ics');
      showToast(`Downloaded ${deadlines.length} upcoming deadline${deadlines.length === 1 ? '' : 's'}`);
    },

    async shareEvent(id) {
      const ev = allEvents.find((e) => e.id === id);
      if (!ev) return;
      const shareUrl = `${window.location.origin}${window.location.pathname}?view=${activeView}&open=${encodeURIComponent(id)}`;
      if (navigator.share) {
        try {
          await navigator.share({
            title: ev.title,
            text: `Free food & campus event at UMBC: ${ev.title}`,
            url: shareUrl,
          });
          return;
        } catch (e) {
          // Fall back to clipboard if user dismissed or unsupported
        }
      }
      try {
        await navigator.clipboard.writeText(shareUrl);
        showToast('Link copied to clipboard!');
      } catch (e) {
        prompt('Copy link:', shareUrl);
      }
    },
  };

  // The Node tests (tests/frontend.test.mjs) set this flag before loading the file
  // so they can call the date and calendar helpers. Browsers never set it.
  if (window.__FOOD_RADAR_TEST__) {
    window.__FOOD_RADAR_TEST__.exports = {
      parseEventDate, readTimes, localIsoDate, safeHttpUrl, isSafeId, isLegacyLinkId,
      icsText, icsFold, buildIcs, extractFoodItems, extractLocation, areaOf, normalizeEvent, stripLocationPrefix,
      isUpcoming, savedBadgeCount,
    };
  }

  // --- Document Event Listeners ---
  document.addEventListener('DOMContentLoaded', () => {
    // Theme button
    const themeBtn = document.getElementById('themeBtn');
    if (themeBtn) {
      themeBtn.innerHTML = icon(activeTheme === 'dark' ? 'sun' : 'moon');
      themeBtn.addEventListener('click', toggleTheme);
    }

    // Brand click returns to food home
    const brandHome = document.getElementById('brandHome');
    if (brandHome) {
      brandHome.addEventListener('click', (e) => {
        e.preventDefault();
        window.app.setView('food');
      });
    }

    // Search inputs
    const searchInput = document.getElementById('searchInput');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        searchQuery = e.target.value;
        renderApp();
      });
    }

    const mobileSearchBtn = document.getElementById('mobileSearchBtn');
    const mobileSearchBar = document.getElementById('mobileSearchBar');
    const closeMobileSearchBtn = document.getElementById('closeMobileSearchBtn');
    const clearMobileSearchBtn = document.getElementById('clearMobileSearchBtn');
    const mobileSearchInput = document.getElementById('mobileSearchInput');

    if (mobileSearchBtn && mobileSearchBar) {
      mobileSearchBtn.addEventListener('click', () => {
        const isHidden = mobileSearchBar.hasAttribute('hidden');
        if (isHidden) {
          mobileSearchBar.removeAttribute('hidden');
          if (mobileSearchInput) {
            mobileSearchInput.value = searchQuery;
            mobileSearchInput.focus();
            if (clearMobileSearchBtn) clearMobileSearchBtn.style.display = searchQuery ? 'grid' : 'none';
          }
        } else {
          mobileSearchBar.setAttribute('hidden', '');
        }
      });
    }

    if (closeMobileSearchBtn && mobileSearchBar) {
      closeMobileSearchBtn.addEventListener('click', () => {
        mobileSearchBar.setAttribute('hidden', '');
        searchQuery = '';
        if (mobileSearchInput) mobileSearchInput.value = '';
        if (searchInput) searchInput.value = '';
        if (clearMobileSearchBtn) clearMobileSearchBtn.style.display = 'none';
        renderApp();
      });
    }

    if (clearMobileSearchBtn) {
      clearMobileSearchBtn.addEventListener('click', () => {
        searchQuery = '';
        if (mobileSearchInput) {
          mobileSearchInput.value = '';
          mobileSearchInput.focus();
        }
        if (searchInput) searchInput.value = '';
        clearMobileSearchBtn.style.display = 'none';
        renderApp();
      });
    }

    if (mobileSearchInput) {
      mobileSearchInput.addEventListener('input', (e) => {
        searchQuery = e.target.value;
        if (clearMobileSearchBtn) clearMobileSearchBtn.style.display = searchQuery ? 'grid' : 'none';
        if (searchInput) searchInput.value = searchQuery;
        renderApp();
      });
    }

    // Global keyboard shortcuts: '/' focuses search, 'Escape' closes drawer
    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') {
        e.preventDefault();
        const input = document.getElementById('searchInput');
        if (input && window.innerWidth >= 960) input.focus();
        else if (mobileSearchBtn) mobileSearchBtn.click();
      } else if (e.key === 'Escape') {
        if (openEventId) {
          window.app.closeDrawer();
        }
        if (showSourcesPopover || showDatePopover || showAreaPopover) {
          showSourcesPopover = false;
          showDatePopover = false;
          showAreaPopover = false;
          renderApp();
        }
      }
    });

    // Close popovers when clicking outside
    document.addEventListener('click', (e) => {
      const inside = (name) => e.target.closest && e.target.closest(`.dropdown[data-popover="${name}"]`);
      let changed = false;
      if (showSourcesPopover && !inside('sources')) { showSourcesPopover = false; changed = true; }
      if (showDatePopover && !inside('date')) { showDatePopover = false; changed = true; }
      if (showAreaPopover && !inside('area')) { showAreaPopover = false; changed = true; }
      if (changed) renderApp();
    });

    // Initial data fetch
    loadData();
  });
})();