# Dev log

Running notes of bugs found and features added by the daily dev runs.

## 2026-12-08

### Fixed: events with no year were placed in the wrong year
- **Bug:** Most scraped dates have no year (for example myUMBC's "Feb 24 6 PM"). The frontend always gave them the current year. In December that turns a January or February event into one from earlier this year, so the "Upcoming" view hid it as past. Spring semester events posted now were disappearing.
- **Second bug, same place:** the related-events sidebar on the event page read a 4-digit year in "12/10/2026" as year 3926, so past dates in that format were never hidden there.
- **Files:** `frontend/script.js` (`parseEventDate`), `frontend/event.js` (`parseDateForSort`).
- **Change:** when no year is given, pick the year that puts the date closest to today (more than about 6 months in the past means next year, more than about 6 months ahead means last year). 4-digit years in M/D/YYYY dates are now used as is.
- **How I checked:** `node --check` on both files. Ran both functions in Node with the clock pinned to Dec 8 2026, Jan 5 2026 and Mar 10 2026: "Jan 20 6 PM" now gives Jan 20 2027 (was 2026), "Nov 20" stays 2026, "Dec 18" seen on Jan 5 gives the past December, "12/10/2026" gives 2026 (was 3926), dates with an explicit year are unchanged. The repo has no lint or test setup to run.

### Fixed: .ics calendar downloads showed events about 5 hours late
- **Bug:** every `.ics` download (single event, "Download all deadlines", and the event page's calendar link) wrote UTC times without the trailing `Z`. Calendar apps then read them as local time, so a 6 PM event showed up at 11 PM in EST. The Google Calendar link already added the `Z`.
- **Also fixed on the event page:** its `.ics` link read the year in "12/10/2026" as 3926 (same 2-digit year bug as the sidebar had), and the file had no `PRODID` line, which the calendar format requires.
- **Files:** `frontend/script.js` (`exportIcsFile`, `exportAllDeadlinesIcs`), `frontend/event.js` (`generateIcsUrl`).
- **Change:** `DTSTART`, `DTEND` and `DTSTAMP` now end in `Z`; 4-digit years are used as is; added `PRODID`.
- **How I checked:** `node --check` on both files. Pulled the three functions out of the source into a Node harness, generated each file and read the times back the way a calendar app does: with the clock in New York, a Dec 10 6 PM event comes back as 6 PM (was 11 PM), an 11:59 PM deadline as 11:59 PM; the same holds with the clock in India. "12/10/2026" and "12/10/26" both give Dec 10 2026, "1/5/99" gives 1999.

### Fixed: picking a day in the mini calendar dropped evening events
- **Bug:** the day filter compared each event's UTC date (`toISOString().slice(0, 10)`) with the picked day. In New York, anything at 7 PM or later counts as the next UTC day, so picking Dec 10 hid a Dec 10 11 PM event and showed it under Dec 11 instead. The calendar cells built their date the same way, so for anyone east of UTC (for example India) every cell was one day off and picking a day showed the previous day's events.
- **Files:** `frontend/script.js` (new `localIsoDate` helper, the date filter in the event list, `renderMiniCalendar`).
- **Change:** both the calendar cells and the event check now use the local calendar day (YYYY-MM-DD from `getFullYear/getMonth/getDate`). The filter also checks the value with `DATE_REGEX` instead of `startsWith('20')`.
- **How I checked:** `node --check` on the file. Loaded `localIsoDate` from the source into a Node harness and ran the old and new logic for Dec 10 events at 8 AM, 6 PM and 11 PM under New York, Los Angeles, UTC and India time zones. Old: New York missed the 11 PM event, Los Angeles missed 6 PM and 11 PM, India missed all three (cell read Dec 9). New: all three show under Dec 10 in every zone. Padding checked on Jan 5 and Dec 31.

## 2026-12-10

### Fixed: the event list stopped at 1000 events
- **Bug:** `api/events.js` asked Supabase for `select=*` in one request. Supabase returns at most 1000 rows per request by default, so once the table grows past that, every event after row 1000 silently disappeared from the site (the scraper in `backend/main.py` already pages through the table for this reason).
- **File:** `api/events.js`.
- **Change:** the list request now pages through the table 1000 rows at a time (`order=id.asc&limit=1000&offset=N`, with `Prefer: count=exact` so it knows when it has everything), up to 20 pages. A table under 1000 rows still takes one request.
- **How I checked:** `node --check`. Ran the handler in Node against a fake Supabase server with 2,346 rows: it returned all 2,346 unique rows in 3 requests; also all rows when the server caps pages at 500 (5 requests), when it sends no row count, and with a 300-row table (1 request).

### Fixed: event links with brackets or commas couldn't be opened directly
- **Bug:** the event page lookup built `or=(link.eq.<value>,id.eq.<value>)` with `encodeURIComponent`, which leaves `(` and `)` as they are. A link containing `(`, `)` or `,` broke the filter, so opening that event's page from a shared link showed "not found".
- **File:** `api/events.js`.
- **Change:** the value is wrapped in double quotes (escaping `"` and `\` inside), which is how Supabase's filter syntax takes values with special characters, and the whole filter is URL-encoded.
- **How I checked:** in the same harness, a link like `.../events/1 (rescheduled), "free" \pizza` now finds its event by link and by id; normal ids and links still match, and an unknown id returns an empty list. (The quoting rule comes from Supabase/PostgREST docs; I couldn't call the live database from here.)

### Fixed: the event page's calendar file used the wrong day for most dates
- **Bug:** the "Add to calendar" button on the event page only understood M/D/YYYY dates. For the common "Feb 24 6 PM" style it used the moment you clicked, so the calendar entry landed on today. M/D/YYYY dates also ignored the time and started at midnight.
- **File:** `frontend/event.js` (new `parseEventTimes` and `to24h`, used by `generateIcsUrl`).
- **Change:** the event page now reads dates the same way the main page does (`parseEventDate` in `script.js`): month-name dates with or without a year (nearest-year rule), start and end times, ISO dates, and M/D/YYYY with a time or 9 AM by default. Dates it can't read still fall back to the old behaviour.
- **How I checked:** `node --check`. Loaded both parsers from the source files into a Node harness with the clock pinned to Dec 10 2026 and Jan 5 2026, in New York and India time zones: all 12 sample dates give the same start and end as the main page. "Feb 24 6 PM" now gives Feb 24 2027 6 to 7 PM (was the click time), and the `.ics` reads `DTSTART:20270224T230000Z` in New York.

## 2026-12-11

### Fixed: the "Pick a date" button did nothing
- **Bug:** the "Pick a date" chip in the Free food and Events toolbars flipped `showDatePopover`, but nothing ever drew a popover, so tapping it did nothing. On phones and tablets (under 960px) the side calendar is hidden, so there was no way at all to see one day's events.
- **Files:** `frontend/script.js` (new `renderDatePopover`, `renderToolbar`, `toggleDatePopover`, the outside-click and Escape handlers), `frontend/styles.css`, `frontend/index.html` (cache version bumped to v=6).
- **Change:** the chip now opens the same month grid as the side calendar, with Clear date and Close. It opens on the picked day's month. Picking a day filters the list and closes it; outside click and Escape close it; opening Sources closes it and the other way round. Below 960px both popovers show as bottom sheets (the toolbar scrolls sideways there and clipped them between 769 and 960px), and while one is open the toolbar is lifted above the bottom nav so the sheet's buttons aren't hidden under it.
- **How I checked:** `node --check`. Loaded `index.html` and `script.js` in jsdom with three fake events and clicked through it: 21 checks pass (opens, month arrows keep it open, picking Jan 20 2027 shows only that day's event and the chip shows the date, reopening lands on January 2027, Clear date resets, outside click, Escape, Close, and Sources still stays open while ticking sources). I couldn't look at it in a real browser from here, so the sheet's look on a phone is untested.

### Fixed: a stray `}` in styles.css gave desktop the phone layout
- **Bug:** an extra `}` after the bottom-nav badge rule closed the `(max-width: 960px)` block early. Everything after it applied at every screen size: on desktop an event opened as a full-width bottom sheet instead of the side drawer, page titles and deadline rows used the phone sizes, and the deadline peek card showed. The block's own closing `}` was then left over, and browsers dropped the next block (the phone bottom-sheet popovers) entirely. Came in with 366deb0 (Oct 12).
- **File:** `frontend/styles.css`.
- **Change:** removed the extra `}`.
- **How I checked:** postcss refused the old file ("Unexpected }" at line 732) and parses the new one; the drawer, drawer buttons, deadline rows, page title and deadline peek rules now sit inside the 960px block, and the sheet rules are in their own 960px block. Not looked at in a real browser.

### Fixed: January and February events got two IDs in the scraper
- **Bug:** `extract_calendar_date` in `backend/main.py` gave year-less dates ("Jan 20 6 PM") the current year, and M/D/YYYY dates always got the current year even when they had one. Event IDs are a hash of title + this date, so a January event scraped in December got a different ID than the same event scraped in January: a duplicate row and a second Discord post at New Year. "Jan 20" and "January 20, 2027" also didn't match each other in December.
- **File:** `backend/main.py` (new `_nearest_year`, `extract_calendar_date`, `compute_event_fingerprint_hash`, `notify_food_event`).
- **Change:** year-less dates use the nearest-year rule the frontend uses (closest of last, this or next year to today, so Feb 29 picks a leap year). M/D/YYYY dates keep their year (2-digit years mean 20xx). To avoid re-posting events already announced under the old IDs, the Discord check also skips an event whose old-style ID is already in the table. The existing cleanup step re-hashes rows each run, so the old row and the new one are grouped and one is removed.
- **How I checked:** `python3 -m py_compile`. Ran the date code from the file with the clock at Dec 11 2026, Jan 5 2027, Jan 5 2026, Mar 10 2026 and Jan 1 2027: "Jan 20 6 PM" gives 2027-01-20 in both December and January, "Dec 18" in January gives last December, "1/20/2027" keeps 2027, ISO, "ongoing" and empty dates unchanged, and the old-style rule matches the old code on 10 sample dates. A December event keeps its ID; a January one gets a new ID and the old one is recognized. I couldn't run the scraper against the live database.
- **One-time side effect:** January and February events already in the table get new IDs on the next scrape, so a bookmark or shared link to one of those from before today stops matching (this would have happened on Jan 1 anyway).

### Candidates (seen, not fixed yet)
- No lint or test setup in the repo. A tiny `node --test` file for the date parser would catch regressions like the two above.
- The event page downloads the whole event list just to show 5 related events. Now that the list is paged it can take a few requests; a small `?related=` API option (same category, upcoming, limit 5) would be lighter.
- `middleware.js` keeps its rate-limit counts in memory, so each server instance counts separately and the 60-per-minute limit is loose in practice.
- Popovers and the event drawer replay their slide-in animation on every re-render (each source ticked, each month arrow), because the whole app re-renders with `innerHTML`.
