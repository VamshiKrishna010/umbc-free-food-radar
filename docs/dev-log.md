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

### Candidates (seen, not fixed yet)
- `backend/main.py` `extract_calendar_date` has the same no-year issue for dedupe keys, so the same January event could get a different id depending on when it was scraped.
- `api/events.js` fetches `select=*` with no paging; Supabase caps a response at 1000 rows by default, so events past that would silently drop.
- `api/events.js` builds the `or=(link.eq.…,id.eq.…)` filter with `encodeURIComponent`, which leaves `(` and `)` as is, so a link containing parentheses can break the detail lookup.
- The event page's `.ics` link (`generateIcsUrl` in `frontend/event.js`) only understands M/D/YYYY dates; for "Feb 24 6 PM" style dates it falls back to the moment you click, so the calendar entry has the wrong day.
- No lint or test setup in the repo. A tiny `node --test` file for the date parser would catch regressions like the two above.
- The "Pick a date" chip in the toolbar flips `showDatePopover`, but nothing renders a popover, so the button does nothing. Picking a day only works from the mini calendar.
