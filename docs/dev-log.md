# Dev log

Running notes of bugs found and features added by the daily dev runs.

## 2026-12-08

### Fixed: events with no year were placed in the wrong year
- **Bug:** Most scraped dates have no year (for example myUMBC's "Feb 24 6 PM"). The frontend always gave them the current year. In December that turns a January or February event into one from earlier this year, so the "Upcoming" view hid it as past. Spring semester events posted now were disappearing.
- **Second bug, same place:** the related-events sidebar on the event page read a 4-digit year in "12/10/2026" as year 3926, so past dates in that format were never hidden there.
- **Files:** `frontend/script.js` (`parseEventDate`), `frontend/event.js` (`parseDateForSort`).
- **Change:** when no year is given, pick the year that puts the date closest to today (more than about 6 months in the past means next year, more than about 6 months ahead means last year). 4-digit years in M/D/YYYY dates are now used as is.
- **How I checked:** `node --check` on both files. Ran both functions in Node with the clock pinned to Dec 8 2026, Jan 5 2026 and Mar 10 2026: "Jan 20 6 PM" now gives Jan 20 2027 (was 2026), "Nov 20" stays 2026, "Dec 18" seen on Jan 5 gives the past December, "12/10/2026" gives 2026 (was 3926), dates with an explicit year are unchanged. The repo has no lint or test setup to run.

### Candidates (seen, not fixed yet)
- `.ics` downloads are off by the time zone: `exportIcsFile` and `exportAllDeadlinesIcs` in `frontend/script.js` write UTC times without the trailing `Z`, so calendar apps read them as local time (a 6 PM event shows at 11 PM in EST). The Google Calendar link already adds `Z`.
- Picking a day in the mini calendar compares `e.start.toISOString().slice(0, 10)` (a UTC date), so evening events (after 7 PM EST) show up under the next day.
- `backend/main.py` `extract_calendar_date` has the same no-year issue for dedupe keys, so the same January event could get a different id depending on when it was scraped.
- `api/events.js` fetches `select=*` with no paging; Supabase caps a response at 1000 rows by default, so events past that would silently drop.
- `api/events.js` builds the `or=(link.eq.…,id.eq.…)` filter with `encodeURIComponent`, which leaves `(` and `)` as is, so a link containing parentheses can break the detail lookup.
- No lint or test setup in the repo. A tiny `node --test` file for the date parser would catch regressions like the two above.
