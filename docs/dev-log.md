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

### Fixed: old event links and old bookmarks didn't find their event (backlog bug 1, corrected)
- **What I got wrong in the backlog:** bug 1 said bookmarks made on the event page don't show in Saved. Looking closer, there is no event page any more: since 0e7dd4a (Oct 12) `frontend/event.html` only redirects to `/?open=<id>`, and nothing loads `frontend/event.js` or `event.css`. So the earlier event page fixes (e694fb5's event page part, 6997c9a) changed code nobody runs. The real problems were in the main app.
- **Bug:** old shared links (`event.html?id=<link>`, from when that page keyed events by link) redirect to `/?open=https://...`, but the app only accepted ids there, so the page opened with no event. Bookmarks saved on the old page were keyed by link, so they never showed in Saved. Also, when two copies of an event are merged on load, a bookmark or link using the second copy's id matched nothing.
- **File:** `frontend/script.js` (`isLegacyLinkId`, `migrateSavedKeys`, `resolveOpenEventId`, `alt_keys` in `deduplicateEvents`), `frontend/index.html` (cache version v=7).
- **Change:** `?open=` also accepts an http(s) link; after events load it is swapped for the shown event's id (my3/my host and trailing slash ignored), or dropped if nothing matches. Bookmarks keyed by an event's link or a merged copy's id are moved to the event's id once.
- **How I checked:** `node --check`. Loaded `index.html` and `script.js` in jsdom with fake events (a myUMBC event, its my3 duplicate under another id, and a deadline): link-keyed and merged-id bookmarks move to the shown id and appear in Saved, a clean bookmark list is left alone; `?open=` with the link, the my3 link with a slash, the merged id and the real id all open the drawer on the right event and rewrite the URL to the real id; an unknown link and a `javascript:` value open nothing. The same checks fail on the old code.

### Fixed: "Next 7 days" with no deadlines hid the filter bar (backlog bug 4)
- **Bug:** `renderDeadlinesView` returned only the empty message, so the toolbar and its All chip disappeared.
- **File:** `frontend/script.js`.
- **Change:** the title, toolbar and calendar rail stay; the empty message sits in the list with a Reset filters button.
- **How I checked:** jsdom: on Deadlines, Next 7 days with only a deadline 20 days out shows the empty message, the title, the All chip and the rail; Reset filters brings the deadline back. Fails on the old code.

### Fixed: the scraper could hang, and some Discord alerts were never sent (backlog bugs 6 and 12)
- **Bug:** `get_soup` had no timeout, and the workflow had no concurrency limit, so one stuck site could run for hours with new runs starting on top. The Discord post had no timeout either, and an event with an empty date, keyword or source, or no link, sent an empty field or url, which Discord rejects, so that alert was lost.
- **Files:** `backend/scrapers/base_scraper.py`, `backend/utils/notifier.py`, `.github/workflows/scraper.yml`.
- **Change:** page requests time out after 10 s to connect and 30 s per read; the Discord post after 10 s / 20 s. One scrape at a time (`concurrency: scraper`, queued, not cancelled), and a run stops after 30 minutes (the last 22 runs took 3 to 5 minutes). Empty Discord fields get N/A, food or Unknown, fields are cut to 1024 characters and the title to 256, and the url is sent only for http(s) links. Fixed the cron comment: `*/39` means :00 and :39 each hour.
- **How I checked:** `python3 -m py_compile`; a Python harness with `requests` stubbed: `get_soup` passes the timeout, and the Discord payload has no empty field or url for an event with blank fields, cuts a 400-character title and a 2000-character date, and leaves out a `javascript:` url. Workflow YAML parses. I couldn't send to the real webhook or run the workflow from here.
- **Noticed:** GitHub only started the scheduled scrape 2 to 3 times a day this past week, not every 39 minutes (GitHub delays and skips busy schedules). Worth knowing if food posts show up late.

## 2026-12-12

### Fixed: scraped links could run code when clicked (backlog bug 10)
- **Bug:** the drawer's "View original event page" link used the scraped link as is. A `javascript:` or `data:` link on a source page would run code on the site when clicked. The same link also went into the `.ics` and Google Calendar text.
- **File:** `frontend/script.js` (new `safeHttpUrl`, the drawer, `exportIcsFile`, `getGoogleCalendarUrl`), `frontend/index.html` (cache version v=8).
- **Change:** only `http:` and `https:` links are used. Anything else hides the "View original" link and is left out of calendar text. The stored link is unchanged, so duplicate merging and old bookmarks work as before.
- **How I checked:** jsdom with four events (a normal link, `javascript:...`, ` JaVaScRiPt:...` with a leading space, and `data:text/html,...`): the drawer opens for each, the page has no `javascript:` or `data:` href, the normal link still shows, and the `.ics` has the link only for the normal one. 9 of these checks fail on the old code.

### Fixed: "Download all deadlines (.ics)" made a broken file (backlog bug 5) and today's deadline left the nav count at 10 AM (bug 11)
- **Bug:** each event lacked the required `DTSTAMP`; line breaks in a description ended the line (calendar parsers reject the file, as ical.js did in my test); commas and semicolons weren't escaped; long lines weren't folded; past deadlines were included and undated ones were put at the moment you clicked. Deadlines with only a day got a made-up 9 to 10 AM slot, so the nav badge stopped counting a deadline due today at 10 AM. A bare `2026-12-10` date was read as UTC midnight, the evening before in the US.
- **Files:** `frontend/script.js` (`parseEventDate` now returns `timed`; new `icsText`, `icsFold`, `icsEventLines`, `buildIcs`, `downloadIcs`; `exportIcsFile`, `exportAllDeadlinesIcs`, `isCurrent` in `renderApp`).
- **Change:** one builder for both downloads: `DTSTAMP` on every event, text escaped per the calendar format, lines folded at 75 bytes, CRLF endings. Deadlines with no time are all-day events. The all-deadlines file has only dated deadlines from today on, and says so if there are none. Titles keep apostrophes, `&` and commas instead of having them stripped. Events with a day but no time count in the nav until the day ends. `YYYY-MM-DD` dates are that local day.
- **How I checked:** jsdom with the clock pinned to Dec 12 2026 3 PM, then each file parsed with ical.js: 4 of 6 deadlines exported (past and TBA left out), all have `DTSTAMP`, "12/15/2026" and "2026-12-18" are all-day, "Dec 20, 2026 11:59 PM" stays 11:59 PM New York time, a title like `Dean's List; Fall, 2026 \ grades` and a description with a line break and emoji round-trip exactly, no line is over 75 bytes, and a single food event still exports 6 to 8 PM. The Deadlines badge shows 5 at 3 PM (was 4). Also ran in India and Los Angeles time zones (only the New-York-specific time checks differ, as expected). The old code fails the line checks and its file doesn't parse at all.

### Fixed: weekly events showed on every day (backlog bug 7)
- **Bug:** "Every Thursday 2:15 PM - 2:45 PM" has no date, so Today, Tomorrow and a picked day skipped the date check and listed it every day.
- **File:** `frontend/script.js` (`parseEventDate` keeps `weekdays`, `getFilteredEvents`).
- **Change:** Today, Tomorrow and a picked day show a weekly event only on its weekday (several days work, like "Every Monday and Sunday"). This week and Upcoming still show it; "Ongoing" items still show every day.
- **How I checked:** jsdom on a Saturday with Thursday, Saturday, Monday-and-Sunday, Ongoing and dated events: Today, Tomorrow, Thursday Dec 17, This week and Upcoming each list the right ones, in New York and India time. Three of the five fail on the old code.

### Added: one-minute CDN cache for the event list (backlog feature 1)
- **Why:** `api/events.js` sent `no-store`, so every visit asked Supabase (3 or more requests once the table passes 1000 rows each time).
- **Files:** `api/events.js`, `frontend/script.js` (`loadData`), `frontend/sw.js`.
- **Change:** successful answers send `Cache-Control: public, max-age=0, s-maxage=60, stale-while-revalidate=300`, so Vercel's CDN reuses an answer for a minute and can serve it up to 5 minutes stale while it refreshes. Errors, OPTIONS and POST stay `no-store`. The page and the service worker stopped forcing `no-store` on the request. New scraped events can now take up to about a minute (rarely up to 6) longer to appear.
- **How I checked:** `node --check`; ran the handler in Node with `fetch` stubbed: list and id answers get the cache header with no leftover `Pragma`/`Expires`/`Surrogate-Control`, CORS stays, upstream errors (503), network failures (502), POST and OPTIONS stay `no-store`. I couldn't reach the live site from here, so whether Vercel reports `x-vercel-cache: HIT` is unchecked. The rate limit in `middleware.js` still counts every request, cached or not.

## 2026-12-13

### Fixed: time ranges like "6 - 8 PM" started at 8 PM, and late-night events never showed as serving (backlog bug 8)
- **Bug:** `parseEventDate` only read times with AM/PM attached, so in "6 - 8 PM" the 6 was skipped and the event started at 8 PM. A range past midnight ("9 PM - 1 AM") ended before it started, so the "Free food right now" band never showed it as serving. "11 - 1 PM" started at 1 PM. M/D/YYYY dates only read "2:15 PM" style times, so "12/12/2026 6 PM" started at 9 AM.
- **Files:** `frontend/script.js` (new `withoutMatch`, `to24h`, `readTimes`; both date branches of `parseEventDate` use them), `frontend/index.html` (cache version v=9).
- **Change:** times are read with the date cut out of the string (so "Dec 12 - 8 PM" never reads the 12 as an hour). In a range, a start with no AM/PM takes the end's, or the other one when that would put it after the end ("11 - 1 PM" is 11 AM to 1 PM). An end before the start is the next day. "to", "until" and long dashes work as range marks. Two unrelated times ("doors 7 PM, show 6 PM") no longer make an end before the start.
- **How I checked:** `node --check`. Loaded `parseEventDate` from the old and new file into a Node harness, in New York and India time: 21 sample dates all give the right start and end (old code got 10 wrong). jsdom with the clock at 11:30 PM Dec 12 in New York: a "Dec 12 9 PM - 1 AM" pizza event shows "1 serving right now" with 1 hr 30 min left (old: "Nothing is currently serving"), and "Dec 13 6 - 8 PM" shows as 6:00 PM (old: 8:00 PM). Not looked at in a real browser.

### Fixed: the food detector flagged non-food events (backlog bug 13)
- **Bug:** keywords matched inside words and "provided" counted by itself, so "transportation provided", "laptops provided", "meal plan change deadline", "meal swipe drive", "Tacoma" and "Sodality" were all marked as free food (and could go to Discord). "buy" inside "buyer" hid a real pizza event.
- **File:** `backend/utils/food_detector.py`.
- **Change:** keywords and the "not free" words match whole words only (plurals kept: pizzas, cookies, lunches...). "provided" or "served" counts only right after food, drinks, beverages, treats or desserts ("Food will be provided"; other food words like lunch or snacks already count by themselves). "meal plan", "meal swipes", "meal points" and "meal exchange" don't count as meals. The keyword saved for "Food will be provided" is "Food".
- **How I checked:** `python3 -m py_compile`; ran the old and new detector on 28 phrases: the new one gets all 28 right, the old one got 9 wrong (the 8 false alarms above plus the "buyer" miss). I couldn't reach myUMBC from here to try it on live listings, so a real food post worded in a way I didn't think of could now be missed; worth a look at the next few Discord alerts.

### Fixed: old events were never deleted (backlog bug 2)
- **Bug:** the scraper only removed duplicates, so every past event stayed in the table, every visit downloaded all of them, and past 20,000 rows the API's page cap would drop random rows (new ones included).
- **File:** `backend/main.py` (new `PRUNE_AFTER_DAYS`, `_parse_timestamp`, `_old_event_ids`, `_prune_old_events`; `save_events`; `notify_food_event`).
- **Change:** after saving and removing duplicates, the scraper deletes rows dated more than 30 days ago that no source listed in this run (rows a source still lists were just re-saved, so they stay). Weekly, Ongoing, TBA and undated rows are never deleted. A year-less date follows the site's nearest-year rule, so in December "Jun 20" counts as last June, which the site already shows as past. Because deleted IDs leave the "already announced" list, a food event dated before yesterday is no longer sent to Discord if a source lists it again (yesterday rather than today because the GitHub runner's clock is UTC).
- **How I checked:** `python3 -m py_compile`. Loaded `main.py` with the scrapers stubbed and a fake Supabase client: on Dec 13, rows from Oct 1, Oct 20, Sep 5, Nov 1 and Nov 12 (31 days) are deleted; Nov 13 (30 days), Dec 1, Jan 20, weekly, Ongoing, TBA and blank rows stay; an old event a source still lists stays; timestamps with `Z`, `+00:00` and 3 or 7 fraction digits are read. A full `main()` run with a fake myUMBC page announces next week's and the weekly pizza but not last month's. I couldn't run it against the live database. The first real run will delete every row older than Nov 13 at once; the log line `[PRUNE] Removing N event(s)` shows how many.

### Removed: unused event page files (backlog bug 14)
- `frontend/event.js` and `frontend/event.css` were deleted; nothing loaded them since `event.html` became a redirect on Oct 12. `event.html` stays so old links still work. README updated. Backlog feature 2 (related events on the event page) no longer applies.

## 2026-12-17

### Added: tests for the date code, calendar files and food finder (backlog feature 3)
- **Why:** most bugs fixed this month were in date reading, calendar files and the food finder, and nothing checked them automatically.
- **Files:** `tests/frontend.test.mjs`, `tests/middleware.test.mjs`, `backend/tests/test_core.py`, `package.json` (`npm test`), `.github/workflows/tests.yml`, `frontend/script.js` (a test-only hook).
- **What they check:** website: `parseEventDate` (month-name, slash and ISO dates, nearest year in December and January, "6 - 8 PM", "11 - 1 PM", "9 PM - 1 AM", weekly and ongoing), `localIsoDate`, `safeHttpUrl`, the `.ics` builder (escaping, 75-byte folding, CRLF, UTC times, all-day deadlines), `extractLocation`, `extractFoodItems`, and the rate limit. Scraper: `_nearest_year`, `extract_calendar_date` (including the old year rule), event IDs, duplicate merging, placeholder filtering, Supabase timestamps, the 30-day cleanup, and the food detector. 35 tests in all (15 website and API, 20 scraper).
- **How they run:** `npm test`, with nothing to install (Node's built-in test runner and Python's `unittest`). `script.js` is loaded in a small fake browser with the clock pinned to Dec 17 2026 (or Jan 5 2027) in New York time; it hands its helpers out only when the test sets `window.__FOOD_RADAR_TEST__`, which browsers never do. The scraper tests swap the scrapers, dotenv and Discord for stand-ins, so they never touch the network, Supabase or a local `.env`. The new Tests workflow runs both on every push and pull request (about 15 seconds of Actions time).

### Fixed: "Team meeting" was tagged Tea and showed under Free food only
- **Bug (found by the new tests):** `extractFoodItems` matched food words inside other words. "Team" and "Steam" gave a Tea tag, "production" and "produce a film" gave Produce, "Sodality" gave Soda. On the Events page those tags showed on the row, and the "Free food only" switch kept those events.
- **Files:** `frontend/script.js` (`FOOD_KEYWORDS_MAP`, `extractFoodItems`), `frontend/index.html` (cache version v=10).
- **Change:** each tag has a whole-word pattern with its plural (pizza/pizzas, cookie/cookies, doughnut/donut, grocery/groceries, barbecue/BBQ). Produce counts only as "fresh produce" or a produce giveaway, distribution, market, stand, pantry or box. Tag names are unchanged.
- **How I checked:** the unit test above, and jsdom with three events on the Events page: "Team meeting: Steam lab production" had a Tea tag and stayed under Free food only before; now it has no tag and is hidden by the switch, while "Bubble tea and cookies social" keeps Cookies and Tea.

### Fixed: the rate limit could block students on campus Wi-Fi (backlog bug 9)
- **Bug:** `middleware.js` allowed 60 API requests a minute per IP address. Campus Wi-Fi puts many students behind a few shared addresses, so at lunchtime the site could answer "Too many requests" and show cached or no data.
- **File:** `middleware.js`.
- **Change:** the plain event list (`GET /api/events`, no query string), which every page load asks for and the CDN answers from its one-minute copy, now allows 600 a minute per address. Everything else (a `?id=` lookup, or any query string, which skips the CDN copy and goes to Supabase) keeps 60 a minute, counted separately. The 429 answer says `no-store` so the CDN never keeps it.
- **How I checked:** `tests/middleware.test.mjs`: 600 list requests pass and the 601st gets 429 with Retry-After; another address is counted apart; `?id=` and `?nocache=1` stop at 60 without using up the list's count; POST counts as "other". The first two tests fail on the old file. Counts are still kept per server copy (feature 7), so the real limit is uneven. Not tried on the live site.

## 2026-12-17 (evening run)

### Added: a Near filter for buildings and areas (backlog feature 4)
- **Why:** people want food close to where they are, and the list only let you filter by source.
- **Files:** `frontend/script.js` (`areaOf`, `AREA_RULES`, `renderAreaPopover`, the filter in `getFilteredEvents`, `toggleAreaPopover`, `toggleAreaSelection`, `clearAreas`), `frontend/styles.css`, `frontend/index.html` (styles v=7, script v=12).
- **Change:** the Free food and Events toolbars get a Near chip next to Sources. It lists the areas that page's events are in, busiest first, with counts: The Commons (Skylight Room and Fireside Lounge count as the Commons), University Center, RAC, Library, Event Center, ITE, Engineering, Performing Arts, Fine Arts, Public Policy, ILSB, Math & Psychology, Sciences (Biology, Chemistry, Physics, Meyerhoff), Sondheim, Sherman, Lecture halls, Residence halls and Online, then "Somewhere else" and "Not listed". Ticking areas shows only those events. It closes on an outside click, Escape, or when Pick a date or Sources opens, and Reset filters clears it. "UC" and "RAC" only match as capital-letter words, so "Educators" and "Rachel" don't count. A hybrid "Commons 331 or Zoom" counts as the Commons.
- **Small fix in the same place:** a picked source (or area) used to vanish from its list on a page with no events from it, so you couldn't untick it without Clear all. It now stays with a 0.
- **How I checked:** a unit test for `areaOf` with 32 locations, and jsdom with five events: the popover listed The Commons 2, ITE 1, University Center 1; ticking The Commons left only its two events and the chip showed 1; opening Sources closed it; outside click and Escape closed it; on the Events page the picked area stayed with 0; Clear all and Reset filters brought every event back. Not tried in a real browser or on the live site, so the popover's look is unchecked.

### Fixed: locations swallowed the words after a room (backlog bug 15)
- **Bug:** when a source gives no location, `extractLocation` read it from the description and took every word after a colon, up to 45 characters: "University Center: Ballroom for pizza" became the whole phrase.
- **File:** `frontend/script.js` (`extractLocation`, `LOCATION_REGEX`, `LOCATION_STOP_WORDS`).
- **Change:** the room after a colon stops at words like for, to, from, and, at, day names, "today", a time like "7 PM", and after four words. A 3-digit room number after a building is kept ("ITE 104" instead of "ITE"), unless it is a time ("ITE 230pm"). "the Commons" found mid-sentence is shown as "The Commons".
- **How I checked:** new unit tests (Ballroom, "Commons: 331 from 7 PM", "UC: 312 7 PM to 9 PM", Skylight Room, a long name cut at four words, a year after "Engineering"). The old code fails them.

### Fixed: a query string made the event list skip the CDN copy (backlog bug 16)
- **Bug:** `/api/events?anything` was cached as its own URL, so each new query string made the API page through Supabase again (up to 20 requests).
- **Files:** `middleware.js`, `tests/middleware.test.mjs`.
- **Change:** a GET to `/api/events` with any query string other than a plain `?id=` gets a 308 redirect to `/api/events` (or to just `?id=` when an id was there too). The redirect isn't counted by the rate limit, since it costs no database call. The website never adds a query string, so it is unaffected.
- **How I checked:** new middleware tests: `?nocache=1`, `?utm_source=...`, a trailing slash, an empty `?id=` and `?id=ev_1&nocache=1` redirect to the right place; 700 redirects don't block that address's `?id=` lookups; plain `?id=`, other API paths and POSTs are left alone. Not tried on the live site, so how Vercel's CDN treats the redirect is unchecked.

### Fixed: events showed "UMBC Campus" when the place wasn't known (reported from the live site)
- **Bug:** "Feast of the Seven Fishes Pairing Dinner" (Eventbrite) showed "UMBC Campus" in the "Free food right now" card and the list. The table has no location column, so the site reads the place from the description, and only finds campus building names there. The Eventbrite scraper saved just the title as the description, so every Eventbrite event (and every Meetup event, and anything else with no building name) fell back to "UMBC Campus", which looks like a real place. Eventbrite's search covers Baltimore, so many of these aren't on campus at all, and this one looks like a paid restaurant dinner listed as free food.
- **Files:** `backend/scrapers/base_scraper.py` (`with_location`, used by `scrape_localist_detail`), `backend/scrapers/umbc_events_scraper.py`, `backend/scrapers/eventbrite_scraper.py` (`read_card`, `describe`), `backend/utils/food_detector.py`, `frontend/script.js` (`LOCATION_UNKNOWN`, `LOCATION_PREFIX`, `stripLocationPrefix`, `extractLocation`, `normalizeEvent`, the drawer, `.ics` and Google Calendar), `frontend/index.html` (v=13), `.github/workflows/tests.yml`, `tests/frontend.test.mjs`, `backend/tests/test_scrapers.py`.
- **Change:** scrapers that know the place start the description with "Location: <place> — ": the Localist calendars (they used "<place> — " before), umbc.edu/events, and the venue line on each Eventbrite card. The site reads that line as the place and cuts it from the description. When nothing names a place, the list and cards say "Location not listed", the drawer says the source doesn't say and to check the original page, and calendar files leave the place out. Off-campus places open in maps without ", UMBC" added. Eventbrite cards also give a price: a paid one is saved as "Tickets from $85.00", and the food detector now skips "tickets from $...", so paid dinners leave Free food. Free ones say "Free".
- **How I checked:** new tests: reading the "Location:" line, cutting it from the description, the unknown case, calendar files with and without a place; scraper tests for the "Location:" line, an Eventbrite card with a badge, date, venue, price and follower count, cards missing parts, and the paid dinner no longer counting as food while a free pizza night does. jsdom with an old-style Eventbrite row, a new one and a Commons event: the hero and list show "Location not listed", "Stem & Vine" and "The Commons 331", the drawer has no maps link for the unknown one, and only the Commons one gets ", UMBC" in its maps search. The Tests workflow now installs BeautifulSoup and requests so the scraper tests run there.
- **Not checked:** Eventbrite's site is blocked from the cloud machine, so the card parsing is built on how Eventbrite cards usually look (date, venue, price as separate lines), not on today's page. The fix shows up after the next scraper run re-saves the rows. Meetup cards still give no place, so those show "Location not listed". I couldn't count how many live events had "UMBC Campus", because the live site and Supabase can't be reached from here; it was every Eventbrite and Meetup event plus any other with no campus building in its text.

## 2026-12-19

### Fixed: popovers and the drawer slid in again on every tap, and scroll spots reset (backlog feature 6)
- **Bug:** the app redraws by replacing the page's HTML. Ticking a source or area, or tapping a month arrow in Pick a date, replayed the open popover's slide-in; saving from the drawer replayed the drawer's. Each redraw also lost scroll spots. On a phone the toolbar scrolls sideways, so after scrolling to Near or Sources and tapping it, the toolbar jumped back to its first chip and the chip you tapped slid out of view. The Sources list and the drawer also jumped back to the top after each tick or save.
- **Files:** `frontend/script.js` (`KEEP_SCROLL`, `openPopoverName`, `captureScroll`, `settleRender`, `renderApp`), `frontend/styles.css` (`.settled`), `frontend/index.html` (styles v=8, script v=14).
- **Change:** each redraw remembers which view, popover and event were on screen. If the same popover or drawer is still open afterwards, it gets a `settled` class that turns its animation off, and its scroll spot is put back. The toolbar's and the "Free food right now" cards' sideways scroll are kept while you stay on the same page. Opening a different popover, opening the drawer, or changing page still animates and starts at the top as before.
- **How I checked:** jsdom with 12 events and scroll spots tracked: with the change, opening Sources kept the toolbar at 240 px and the cards at 120 px; ticking a source left the popover and its backdrop settled, its list at 300 px and the tick in place; switching to Near animated and started at the top; a month arrow kept the date popover settled; changing page reset the toolbar; saving from the drawer kept it settled at 200 px. The old code reset every one of those to 0 and replayed every slide-in. Not tried in a real browser or on a phone.

### Fixed: the Registrar's Fall calendar was gone and Winter 2027 dates were never scraped
- **Bug:** every scraper run on Dec 18 and 19 logged a 404 for `registrar.umbc.edu/fall-undergraduate-academic-calendar/`. The Registrar now posts Fall 2026 as a PDF and links Winter 2027 (its own page) from registrar.umbc.edu/academic-calendar. The scraper had three fixed links, so Winter session dates (registration, classes starting Jan 4, and so on) never reached Deadlines.
- **Files:** `backend/scrapers/registrar_scraper.py` (`INDEX_URL`, `calendar_links`, `scrape`), `backend/tests/test_scrapers.py`.
- **Change:** the scraper reads the calendar links from the index page each run and scrapes every registrar.umbc.edu page named "...-academic-calendar": Winter, Spring undergraduate and Summer today, and new terms by themselves. It leaves out graduate-only calendars (same event names, different dates, would sit next to the undergraduate ones), the multi-year future page, PDFs and links to other sites. If the index can't be read it uses Winter, Spring and Summer.
- **How I checked:** tests with a copy of the index's links (PDFs, graduate pages, future, archive, a duplicate, a look-alike site): only Winter, Spring undergraduate and Summer are kept; a fake Winter table gives its dates; the old Fall page isn't asked for; a failed index falls back to the list. I read the live index and the Winter page (same Date / Event / Details table as Spring) through a web fetch, since the scraper's own requests to umbc.edu are blocked from the cloud machine. Shows after the next scraper run.

### Changed: the scraper log shows a count per source, and missing last pages are no longer errors
- **Why:** backlog 18 (check Eventbrite places) needs to see what Eventbrite returned, but the log only showed a total, so a scraper that quietly returns nothing goes unseen. Also, Campus Life, Student Affairs and Math/Stat logged "Error ... 404" every run just because their list ended.
- **Files:** `backend/main.py` (`source_summary`, used for the Registrar and each campus source), `backend/scrapers/base_scraper.py` (`is_not_found`), the Campus Life, Student Affairs, Math/Stat, Biology and SEB scrapers, `backend/tests/test_core.py`, `backend/tests/test_scrapers.py`.
- **Change:** each campus source logs a line like "[Eventbrite (UMBC)] 14 events, 12 with a place, 3 paid", or "0 events (site changed or empty?)". A 404 on page 2 or later ends the list without a log line; a 404 on page 1, or any other error, is still logged.
- **How I checked:** tests for the summary line (places, paid, one event, empty source) and for a list whose page 2 answers 404 (stops, keeps page 1, prints nothing).

## 2026-12-20

### Checked: Eventbrite places (backlog 18)
- **What the log showed:** the Dec 19 evening scraper run found 20 Eventbrite events, 17 with a place and 19 paid, so the card reading works. The next two runs (Dec 19 22:50 and Dec 20 01:40 UTC) found 0. Nothing is lost when that happens (stored events stay until 30 days after their date), but the list stops getting new Eventbrite events.
- **Fix:** when the page has no events, the scraper waits 20 seconds and tries once more, and logs the page's title each time, so the next 0 shows whether Eventbrite sent a check page or an empty search.

### Added: places for Athletics games (283 events, none had a place)
- **Bug:** the athletics calendar's JSON-LD names each game's venue, but the scraper kept only the name, date and description, so every game said "Location not listed".
- **Fix:** a shared `jsonld_place` in `base_scraper.py` reads a schema.org `location` (a Place with its town, a plain string, or "Online"), and Athletics saves it as the "Location: ..." line. Away games show the other school's arena and town.
- **Site side:** a place that ends in another state ("Agganis Arena, Boston, MA") now counts as "Somewhere else" in the Near filter, so an away game at UC Davis isn't filed under University Center. script v=15.

### Added: places for Meetup events (backlog 17)
- **Fix:** the search cards have no venue, so the scraper opens each event page (20 at most, plain requests with the usual timeout) and reads the place from its JSON-LD. Only meetup.com links are opened.
- **Not seen yet:** meetup.com is blocked here, so this is built on the usual schema.org markup, not today's page. The next scraper log's "[Meetup (UMBC)] ... with a place" line will say if it works.

### Changed: every source now has a line in the scraper log
- myUMBC (both pages), Dining, SEB, SBS and Official Dates had no count line, and the 13 myUMBC groups now share one line that names the groups that gave nothing. A source that quietly breaks is now visible.

### Checked with a scraper run right after the push (Dec 20 02:52 UTC)
- Athletics: 283 events, 283 with a place. Meetup: 12 events, 12 with a place.
- Eventbrite: both tries got a page titled "Let's confirm you are human", so Eventbrite is showing the scraper a bot check. That's the site's choice, so I'm not trying to get past it; Eventbrite events come in only on runs where it doesn't ask.
- The new log lines show more sources at 0: SEB, SBS (billing) and myUMBC's free food page. Added as backlog 22.

### Looked at, nothing to fix
- Biology's events page really is empty for now ("There is nothing to show at this time"), so its 0 is right.
- Tickets (universitytickets.com) is 0 every run, but the site can't be read from here, so I couldn't tell why. Added as backlog 21.

## 2026-12-20 (afternoon run)

### Fixed: myUMBC's Free Food page gave 0 events (backlog 22)
- **Bug:** every run logged "[myUMBC /events/free-food] 0 events", though the page lists 10 upcoming free food events (Feb to Apr). A new log line showed why: the page had 13 event links, but on this page the title link sits in `div.title` and there's no heading, so the scraper read the "0" paw counter as the title and threw all 10 away as having no title.
- **Files:** `backend/scrapers/myumbc_scraper.py`, `backend/main.py` (`myumbc_food_events`), `backend/tests/test_scrapers.py`, `backend/tests/test_core.py`.
- **Change:** when the event link is inside a `title` box, its own text is the title. The place is read from the box's `location` element and saved as the "Location: ..." line (myUMBC /events had 0 places before, now 5 of 5). Everything on the Free Food page now counts as free food, since myUMBC filed it there, even when its text names no food ("Black History Month Event"); the keyword says "Free food" then. When a page gives 0 events, the log now says how many event links it had and why they were skipped.
- **How I checked:** tests with a listing built from the log's tag names and the page's text, the old heading layout, and the 0-events log line; ran the scraper twice on GitHub: "[myUMBC /events/free-food] 10 events, 10 with a place".

### Fixed: UMBC Events had no places (backlog 20)
- **Bug:** umbc.edu's events API refuses the scraper every run, so it fell back to the HTML list: 15 events, none with a place.
- **Files:** `backend/scrapers/ical.py` (new, shared iCal reader), `backend/scrapers/umbc_events_scraper.py`, `frontend/script.js` (`areaOf`, `AREA_RULES`), `frontend/index.html` (script v=16), tests.
- **Change:** after the API, the scraper reads the calendar's own iCal export (`umbc.edu/events/list/?ical=1`), then the HTML list as before. The export gives each event's place, start and end time ("Jan 6, 2027 2:00 PM - 3:30 PM"), all-day dates, and the full description. Places are shortened: UMBC's street, town, zip and "United States" are cut ("Main Campus, 1000 Hilltop Circle, ..." becomes "UMBC Main Campus"), "~Read Below~" is cut. On the site, "UMBC Main Campus" counts as no building in Near, Linehan Concert Hall and Black Box Theatre count as Performing Arts, and CADVC as Fine Arts.
- **Slip, fixed the same hour:** moving the iCal code into its own file also cut the API reader, so one scraper run (20:32 UTC) logged "UMBC Events scraper failed". Put back in 7d3457b, with a new test that runs the whole scrape with only the web requests faked, so that kind of slip now fails the tests.
- **How I checked:** tests with a feed shaped like the Dec 20 export (escapes, a folded line, all-day, UTC time, a bad link); ran the scraper on GitHub: "[UMBC Events] 22 events, 22 with a place".

### Fixed: SBS e-bill dates gave 0 (backlog 22)
- **Bug:** the SBS billing page no longer has date tables. It now says e-bills "are due on the 20th of each month" and late fees come on the 25th.
- **File:** `backend/scrapers/sbs_scraper.py`.
- **Change:** tables are still read first; without them, the scraper reads that sentence and adds the next 3 due dates (this month's until the 20th passes), with the late fee day in the description.
- **How I checked:** tests with the page's sentences, a date past the 20th, the old table, and a page without the sentence; scraper run: "[SBS (billing)] 3 events".

### Changed: the Graduate School source reads its Google Calendar (backlog 19)
- **Bug:** /news-events/ and /events/ are gone (404 every run). The home page embeds a Google Calendar, "Graduate Student Events & Important Dates".
- **File:** `backend/scrapers/gradschool_scraper.py`.
- **Change:** the dead pages are no longer asked for. The scraper reads the calendar IDs from the embed and the public iCal feed of each, and keeps events from yesterday to 120 days ahead.
- **What the run showed:** "4 Google calendars from 1 embeds, 143 events in them, 0 in the next 120 days". So the feeds work, but nothing single-dated is posted for winter or spring yet, or the upcoming ones are repeating events (the reader keeps a repeating event only by its first date). Added as backlog 24.

### Found: Discord alerts fail with 404 (backlog 23)
- The first run that found new food events (the Free Food page fix) tried 4 Discord alerts, and each got "404 Not Found" from the webhook. A 404 from a Discord webhook means it no longer exists. Alerts won't go out until a new webhook is made in the Discord server and saved as the `DISCORD_WEBHOOK_URL` secret in the repo's Actions settings. Those 4 events are on the site; their alerts won't be sent again.

### Looked at, nothing to fix
- SEB's events page says "There is nothing to show at this time", so its 0 is right for now.

## 2026-12-20 (evening)

### Fixed: the Saved badge counted items the Saved tab doesn't show
- **Bug:** the Saved badge in the nav showed how many ids were stored on the device (`savedEventIds.size`). The Saved tab only lists saved events that are still in the event list and not over. So a saved event that ended yesterday, or one the scraper has since removed, still counted: the badge said 4 while the tab said "3 saved items".
- **Files:** `frontend/script.js` (new `isUpcoming` and `savedBadgeCount`, nav counts, the Upcoming filter), `frontend/index.html` (script v=17), `tests/frontend.test.mjs`.
- **Change:** the badge now counts saved events that are in the list and pass the same Upcoming rule the tab uses (an event that finished before today drops off; one earlier today still shows until midnight). The Upcoming filter and the badge share one function, so they can't drift apart again.
- **Storage:** past saved ids are not deleted from the device. They no longer count anywhere, and keeping them means a past event still shows when you pick its day in the Saved tab's date filter. Deleting ids that are missing from the list would also wipe bookmarks if the API ever answered with a partial list.
- **How I checked:** new test (saved: one past, one earlier today, one tomorrow, one weekly, one no longer listed; badge counts 3). Loaded the real page in jsdom with 4 saved events, one of them yesterday: old code showed badge 4 and "3 saved items", new code shows 3 and 3. `npm test`: 21 web tests and 58 scraper tests pass.

### Plan: moving more of the code to the server (done Dec 20 night, see below)
Today the API (`api/events.js`) only reads the Supabase table and hands every row to the browser. The scraper (`backend/`) already does the heavy work on GitHub: fetching sources, food keywords, categories, merging duplicates, deleting old events. The browser then does the rest:
- **Runs in the browser now:** reading the date text into real dates (`parseEventDate`, `readTimes`), food words (`extractFoodItems`), place and building (`extractLocation`, `stripLocationPrefix`, `areaOf`), merging duplicates a second time (`deduplicateEvents`), all filters (view, source, Near, search, When), the nav counts, `.ics` and Google Calendar links, and drawing the page.
- **Could move to the API:** date parsing, food words, place and building, and the duplicate merge, done once per row on the server (or better, in the scraper, saved as columns: start, end, food_items, area). The browser would get clean events and load less code. The nav counts and the search could also come from the API (`/api/events?view=food&when=today&q=pizza`), at the cost of one request per filter change instead of instant filtering.
- **Must stay in the browser:** saved items (kept on the device; moving them needs accounts or a device id), light/dark theme, what's open on screen, drawing the page, and the time zone the user is in (dates are shown in local time). Offline use from the cached list also needs the browser.
- **Suggested first step:** move date parsing and food/place tagging into the scraper as saved columns, keep filtering in the browser. That moves most of the logic and the bugs we've fixed this month to one place, without making the site slower.

## 2026-12-20 (night)

### Changed: the heavy event work runs on the server now
- **Asked for:** "i want all the code in the server side", then "Its like taping and counting phone/browser does and then the call sends make api calls fwer and efficient". So taps, filters, search and counts stay in the browser, and the processing moves to the server.
- **Where:** in the API, not the scraper. `api/_lib/events-core.js` (new) holds what `script.js` used to do for every event: reading the date text (`parseEventDate`, `readTimes`), food words (`extractFoodItems`), place and building (`extractLocation`, `stripLocationPrefix`, `areaOf`) and the duplicate merge (`deduplicateEvents`). `api/events.js` runs it on the Supabase rows and sends ready events: start and end as exact times (ISO, UTC), food_items, location, area, kind, weekdays, alt_keys. The CDN keeps that answer for a minute, so this runs about once a minute, not in every phone. Doing it in the API needed no new Supabase columns and no re-scrape, and it works on the rows already saved. Saving these as scraper columns is still possible later; it would need an `ALTER TABLE` run in Supabase first.
- **Time zone:** dates are now read on UMBC's New York clock whatever zone the server is in (it runs in UTC). Before, each browser read "Dec 18 6 PM" in its own zone, so someone outside the US saw events at the wrong time. Each browser still shows times in its own zone.
- **Browser:** `script.js` lost about 370 lines. It only turns start and end back into dates (`eventsFromWire`), for the live list and for the offline copy, which keeps the same shape. Filters, search, the When chips, nav counts, Saved, theme, `.ics` and Google Calendar links stay in the browser. Script v=18.
- **Smaller answer:** empty fields are left out (no description, weekdays, alt_keys or food_items when empty; timed and location_known when false), the scraper's food_keyword and updated_at are not sent (the page never used them), and times have no milliseconds. With the extra fields the list is still a little bigger than the raw rows (on 63 made-up rows: 1.9 KB gzipped vs 1.7 KB), but the phone skips the date, food and place work and the duplicate pass.
- **API calls:** the page already made one request on load (`/api/events`) and none on taps, tab changes or the event drawer. Now the browser may also keep that answer for a minute (`max-age=60`), so opening the site again right away makes no request; within the next 5 minutes it shows the kept list at once and checks for a new one in the background. The CDN rules are unchanged (`s-maxage=60, stale-while-revalidate=300`).
- **`?id=`:** returns that one event processed the same way (the page doesn't use it).
- **How I checked:** new `tests/events-core.test.mjs` (the old date, place, area and food tests, now run with the server in UTC and passing in UTC, India, LA and New York zones; daylight saving; a date read near midnight; the merge; the JSON shape) and `tests/api.test.mjs` (the handler with Supabase faked: processed list, merged duplicates, cache header, `?id=`, errors not cached). `tests/frontend.test.mjs` now feeds `script.js` what the API sends. `npm test`: 30 web tests and 58 scraper tests pass. Loaded the real page in jsdom twice per case, old script with raw rows and new script with the API's answer, over 63 rows of every date format: all 4 tabs, each with Today, Tomorrow, This week and two picked days, and with an event drawer open, came out exactly the same, at three different "now" times. One request per page load in both. Not tried on the live site or a phone.

## 2026-12-21

### Added: repeating calendar events are listed on each date (backlog 24)
- **Bug:** the iCal reader (`backend/scrapers/ical.py`) kept a repeating event (RRULE) only by its first date, so a weekly club meeting that started in September never showed in January.
- **Change:** `repeat_starts` lists each date of DAILY, WEEKLY (with days), MONTHLY ("the 15th", "the 2nd Tuesday", "the last Friday") and YEARLY rules, with INTERVAL, COUNT, UNTIL and BYMONTH, up to 100 dates in the range read. EXDATEs are left out, and so are dates that a separate event moved or called off (RECURRENCE-ID). Times stay on UMBC's clock across daylight saving; a rule written in UTC keeps the UTC clock, as the iCal standard says. A rule with parts it can't read (BYSETPOS, hourly) keeps its first date, as before.
- **What the run showed:** the Grad School's 4 calendars hold 142 events, none repeating, and the latest starts Dec 18 2026. So its 0 is right for now: nothing is posted for spring yet. The fix will matter once repeating events show up there or in the Library's calendars.

### Added: the Library's "Events in the Library" calendar
- **Files:** `backend/scrapers/google_calendar.py` (new; the Google Calendar reader moved here from the Grad School scraper), `library_scraper.py`.
- **Change:** library.umbc.edu/events embeds a Google Calendar beside its two event cards. The Library scraper now reads it like the Grad School one. Its calendars are an imported feed and a room calendar (`@import.` and `@resource.calendar.google.com`), which the ID check didn't accept, so those count now. Subscribe links (`?cid=`) are read too.
- **Log:** each calendar line now says how many events repeat and the latest first date, and names any embed it couldn't read, so the next fix doesn't need the page.
- **Class sessions left out:** the room calendar also lists classes the Library hosts, titled with a course code and the instructor ("PUBL 610 (Henderson/JS)"). Those aren't public events, so titles that start with a course code are skipped, and the ones the first run saved are deleted by the prune step.
- **What the run showed:** Library went from 5 events (0 with a place) to 67 (41 with a place), and to 58 (34 with a place) once the 9 class sessions were taken out and deleted. The calendars hold 7,123 events, 82 of them repeating.

### Fixed: myUMBC group events had no place
- **File:** `backend/scrapers/myumbc_group_scraper.py`.
- **Change:** group pages use the same event boxes as myUMBC's /events, so the place box ("The Commons : 004") is read the same way and saved as the "Location: ... — " line. The log line for groups now counts places.
- **What the run showed:** 20 of 20 group events have a place (none did before).

### Cleaned up: duplicated scraper tests
- `backend/tests/test_scrapers.py` held a second copy of five test classes and a stray `unittest.main()` in the middle, from an earlier paste. Python kept only the second copy, so no test was lost; the file is 300 lines shorter.

### Looked at, nothing to fix
- Biology's page says "There is nothing to show at this time", so its 0 is right for now. SEB is still empty too.

### How I checked
- New tests for repeats (weekly with skipped and moved dates, monthly, yearly, the 31st, a rule that never matches, daylight saving, UTC rules, rules it can't read), the Library calendar and its class sessions, group places, the prune step and the log lines. `npm test`: 30 web tests and 70 scraper tests pass. Scraper runs on GitHub after each push. Read the live event list once: Library rows had real events (workshops, Sneak Peeks, lectures) and two class sessions, which led to the course-code skip.

## 2026-12-23

### Fixed: events with "Today 2 PM", "Thu" or no date at all showed on every day (backlog 26)
- **Found by:** reading the live `/api/events` once. At least 73 events had no real date (kind "ongoing"), so they showed under every day and were never pruned: 43 Patch (all "TBA", some from October), 15 myUMBC ("Today 2 PM", "Tomorrow 11:30 AM", "Thu", or a badge like "Trending" with the time "3 PM" as the title), 13 Eventbrite ("Today • 6:00 PM", "Tomorrow • 6:00 PM"). The same Eventbrite ballet was listed twice, once saved as "Tomorrow" and once as "Today".
- **API** (`api/_lib/events-core.js`): `resolveRelativeDate` reads "Today", "Tonight", "Tomorrow" and a weekday on its own against the row's `updated_at` (when the scraper read the page), on UMBC's clock; a weekday is the next one on or after that day. Text with a real date ("Thu, Dec 24"), weekly text ("Every Tuesday", "Saturdays") and badges are left as they were. `dayFromLink` takes the day from Patch links (`/calendar/event/20261115/...`) when the date is TBA. This fixes the rows already saved, with no re-scrape.
- **Scraper** (`backend/main.py`, `myumbc_scraper.py`, `patch_scraper.py`): `resolve_relative_date` saves those dates as real dates before the ID is made, so an event keeps one ID whichever day it's read on. Patch events take the day from the link. myUMBC cards skip badges ("Trending", "New", "Featured", "Weekend") when picking the date, and a time is never the title (the link text is tried instead). Titles that are only a time or a day ("3 PM", "Tomorrow", "Thu") are rejected.
- **Prune:** rows with no real day that no source has listed for 7 days are deleted (before, undated rows were kept forever). Weekly and "Ongoing" rows a source still lists are re-saved every run, so they stay.
- **One-time effects:** events saved as "Today ..." or Patch "TBA" get a new ID the next time they're read, so their old copies stay up to 7 days (the API merges the two, since both now have the same date). If Discord alerts work again, those events could be announced once more.
- **Not checked:** the myUMBC and Patch pages themselves (both are blocked from the cloud box), so the badge handling is built from the saved rows, not the page. Check after the next scrape that the "ongoing" count in the live list drops and Patch events show on their days.

### Fixed: the dining hall entry had no place (part of backlog 25)
- `dining_scraper.py`: the always-there "UMBC Dining Hall – True Grits" entry now says "Location: True Grits", so it shows under Near: Residence halls.

### Couldn't do this run
- Places for Career Center, Baltimore Magazine and Patch (backlog 25), and Tickets (21): their pages can't be read from the cloud box, so there's no markup to build from. A way to see them is a scraper log line per source with the first card's tags, like the myUMBC one.

### How I checked
- New tests: relative dates in the API (UTC server, a 9:30 PM Baltimore save that is already the next day in UTC), the Today/Tomorrow merge, Patch link days; in Python the same dates, one ID across two days, time-only titles, the undated prune, a myUMBC card with a badge and a time heading, Patch link days through the scraper, and the dining place. `npm test`: 33 web tests and 77 scraper tests pass; the server tests also pass with the clock in India, Los Angeles and New York.

## 2026-12-24

### Fixed: the Career Center saved its own page heading as an event (backlog 27)
- `careers_scraper.py`: the "career-fair" link pattern matched the page's own heading link and menu links, so a row titled "Career Fairs & Events", dated TBA and linking back to the page, was saved every run. Links back to either listing page (any scheme, `www.`, trailing slash, query or `#` ignored) are skipped now. If that heading was the only match, the page falls through to the second strategy as it should.
- **Not checked:** the live page (blocked from the cloud box). Built from the saved row's title and link. The old row is pruned by the 7-day rule for undated rows once the scraper stops listing it.

### Changed: workflows on Node 24 actions (backlog 28)
- Both workflows: `actions/checkout` v4.2.2 to v7.0.1 and `actions/setup-python` v5.4.0 to v7.1.0, still pinned by commit (tags checked against the action repos). Neither workflow uses an input those versions removed (`pip-install`), and Python 3.14 is still offered.

### Fixed: a full browser storage swapped the fresh list for an old one (new bug 30)
- **Bug:** `loadData` in `script.js` saved the list to localStorage inside the same `try` as the fetch. When storage was full (the list is large, and some browsers cap storage at about 5 MB), the save threw, so a good answer went down the "offline" path: the page showed the older saved list and said "Offline (cached data)".
- **Fix:** `saveOfflineCopy` keeps the list with the time it was fetched; if storage is full it tries again without descriptions, and if that fails it keeps the older copy and moves on. `readOfflineCopy` also reads the old bare-array copies. Offline, the label now says how old the list is ("Offline, list from 3 h ago").

### Fixed: the site didn't open offline (new bug 31)
- **Bug:** `sw.js` fell back to the cached "/" for an offline visit, but nothing ever stored "/", so offline visits got the browser's error page even though script.js had a saved list ready.
- **Fix:** the main page is cached on each good visit (not `event.html`, which only redirects), and fonts and icons are cached when first loaded. Cache name v6, `script.js?v=19`.

### How I checked
- New tests: Career Center heading and self-links (fail before the fix), and the offline copy with full, nearly full and empty storage, old copies and the age label (fail before). `npm test`: 34 web tests and 79 scraper tests pass.
- jsdom (in /tmp, not the repo) with index.html + script.js: with storage full, before the fix the page showed the old saved event and "Offline (cached data)"; after, the fresh event and "Updated just now". Offline with a 3-hour-old copy it shows the events and "Offline, list from 3 h ago".
- A small Node harness ran `sw.js` with a fake cache: after one online visit, an offline visit gets the main page, and event.html doesn't replace it.
- **Not tried:** a real phone or browser going offline, and the live site (its host is blocked from the cloud box).

## 2026-12-25

### Fixed: events over several days dropped off after their first day (new bug 32)
- **Bug:** the API read only the first day of a range ("Jan 5 - 9, 2027", "Dec 30 - Jan 2", "1/12/2027 - 1/15/2027") and ended the event an hour later. So an exhibit or the Registrar's break was gone from the site from its second day, and never showed under Today, Tomorrow or a picked date after day one. The iCal reader (`backend/scrapers/ical.py`, used by UMBC Events, the Library and the Grad School) also wrote only the first day, and dropped events that began before yesterday even when they were still on.
- **API** (`api/_lib/events-core.js`): `parseEventDate` reads the last day (same month, another month, into next year, with weekdays, with a start time before the dash, or daily times after it) and ends the event at midnight after it, or at its end time. Ranges over a year, the same day twice, and a time after the dash ("Dec 12 - 8 PM") are not ranges. Events lasting over 24 hours are sent with `multi_day: true`; an overnight event ("9 PM - 1 AM") is not one.
- **Page** (`frontend/script.js`): Today, Tomorrow, This week and a picked date match any day of the run; the event is grouped under the day being looked at; every day gets its dot in the mini calendar; rows say "until Mon, Dec 28"; the drawer gives both days; a break that has begun reads "Now" in Deadlines and "Going on now, until ..." in its drawer. .ics and Google Calendar get the whole run.
- **Scraper:** `date_text` writes "Jan 5, 2027 - Jan 9, 2027" (all day) and "Jan 5, 2027 10:00 AM - Jan 9, 2027 4:00 PM"; overnight events keep their end ("... 9:00 PM - Dec 13, 2026 1:00 AM"). `parse_ical` keeps an event while it hasn't ended. Event IDs use the first day, so they don't change.

### Fixed: day-only events showed made-up times (new bug 33)
- **Bug:** when a source gave a day but no time, the row and drawer said "12:00 AM to 1:00 AM" (or 9 to 10 AM for slash dates), the event was "Happening now" or "Serving now" from midnight to 1 AM, and calendars got a 12 to 1 AM slot (only deadlines were all-day).
- **Fix:** rows and the drawer say "All day", there's no live or "starts in" tag without a real time, and .ics and Google Calendar get all-day entries.

### Fixed: "Noon" and "midnight" weren't read (new bug 34)
- "Noon - 1 PM" started at 1 PM and "Jan 12 noon" had no time. `readTimes` reads noon as 12 PM and midnight as 12 AM ("9 PM - midnight" ends at midnight the next day).

### Fixed: dates like "12-01-2026" were read 5 hours early (new bug 35)
- The "-2026" at the end looked like a time zone offset, so the date was midnight UTC, 7 PM the evening before at UMBC. An offset now has to follow a clock time.

### Small: deadline wording
- The drawer said "Due in -3 days" for a passed deadline and "Due in 1 days". It says "Due today", "Due tomorrow (...)", "Due in N days (...)" or "Was due ...". The Deadlines list no longer shows "Past days".

### How I checked
- New tests: noon and midnight, the dash date, 11 ranges and 5 non-ranges, `multi_day` on the wire, all-day and multi-day .ics and Google links, live tags, `coversDay`, deadline wording (JS); multi-day, overnight and still-on iCal events (Python). The new API date tests fail on the old code. `npm test`: 41 web tests and 80 scraper tests pass; the server tests also pass with the clock in India and Los Angeles.
- jsdom (in /tmp, not the repo) with index.html + script.js on Dec 25 at 12:30 PM: before, a Dec 23 to 28 art show was missing from Upcoming, Today and Dec 27, a day-only cookie table read "12:00 AM to 1:00", a Dec 22 to 30 break was missing from Deadlines, and "Noon - 1 PM" read 1 to 2 PM. After, the art show is under Today and Dec 27 (not Dec 29), the cookie table says "All day" (not serving), the break shows "Now", and the talk is 12 to 1 PM.
- **Not tried:** the live site or a real phone (the site is blocked from the cloud box), and which sources actually send ranges today. The Registrar's list pages write "1/12/2027 – 1/15/2027"; UMBC Events and the Library's calendars will once the scraper runs.

## 2026-12-27

### Fixed: Eventbrite's "Tickets" button was saved as a second event (new bug 36)
- **Found by:** reading the live `/api/events`. 6 Eventbrite rows were titled "Tickets" with no place, each next to the real event (same link, same time), for example "It's all About the Children: Kwanzaa Celebration".
- **Bug:** a card links to its event from the title and from a "Tickets" button, with different tracking queries. `parse` compared the raw links, so the button was read as its own event.
- **Scraper** (`eventbrite_scraper.py`): links are compared without the query; button text ("Tickets", "Get tickets", "Register", "Details"...) never becomes a title (the card's heading is used, and a button with no heading is skipped without blocking the title link). `main.py` rejects those words as titles.
- **API** (`api/_lib/events-core.js`): `repairTitle` gives a saved "Tickets" row the name from its link, and Eventbrite rows with the same event number merge, keeping the real title.

### Fixed: myUMBC events saved as "4 PM" (new bug 37)
- **Found by:** the live list had 12 myUMBC rows titled "4 PM", "10 AM", "2:30 PM"... from before the Dec 23 fix, most for January events (Gradescope talk, Visa Training, PeopleSoft class). myUMBC's list doesn't show them any more, so no scrape replaces them, and they'd stay until 30 days after their date. Their time was lost too (start at midnight).
- **Fix:** `repairTitle` reads the title, time and place back from the saved card text ("Jan 13 · 2:30 PM Tips, Tricks, and Final Policy Q&A Administration : 101 Paw · 15 signups"). Checked live after the push: "Tips, Tricks, and Final Policy Q&A", Jan 13 at 2:30 PM, Administration : 101.

### Fixed: myUMBC /events lost its day, time and place since about Dec 22 (new bug 38)
- **Found by:** the scraper log. `[myUMBC /events]` said "6 with a place" on Dec 21 and "0 with a place" from Dec 25, with "tags: a": the box found around each link held only the link.
- **Fix** (`myumbc_scraper.py`): when that box holds only the link, `_card_box` uses the widest box around it that holds no other event. Rows already saved with their title as the date are deleted by the prune once no run re-saves them (`main.py`).
- **Checked:** a scraper run by hand after the push said `[myUMBC /events] 6 events, 6 with a place` and pruned 7 rows.

### Small: "6 paws" in places
- `extractLocation` read myUMBC's counters as part of a room ("The Commons: Skylight 6 paws"). A number before paws, signups or comments now ends the room.

### How I checked
- New tests: 6 real saved card texts, "Tickets" rows in both orders and alone, the counters (JS); the Tickets button before and after the title link, button titles, a link alone in its box, the title-as-date prune (Python). `npm test`: 44 web and 83 scraper tests pass. CI tests, CodeQL and the Vercel deploy passed.
- Read the live list after the push and the hand-run scrape: no "Tickets" or time-only titles in the part I could read; the Kwanzaa event shows once, with its place.
- **Not checked:** the whole live list (the reader stops at about 120,000 characters, so a third to a half is unseen), myUMBC's and Eventbrite's pages themselves (blocked from the cloud box; the card fix is built from the log), and a real phone.
- **Couldn't confirm:** whether the Dec 25 multi-day fix shows on real rows. No `multi_day` event was in the part of the list I could read.

## 2026-12-28

### Fixed: "4:00 PM-5:30 PM" dates went to 2001 or came out hours late (new bug 42)
- **Found by:** reading the live `/api/events`. "Build to Heal: Transforming Spaces to Prevent Violence and Promote Health" (UMBC Events, Tuesday Dec 8) had its start on Dec 9, **2001**, at 9:30 PM.
- **Bug:** `parseEventDate` handed any text with a dash to JavaScript's `Date()`. `Date()` reads "PM-5:30" as a time zone of -5:30 and a date with no year as 2001. So a time range written with no spaces ("4:00 PM-5:30 PM", "4:30-5:30 PM") moved the event hours later, and without a year it landed in 2001 (never shown).
- **Fix** (`api/_lib/events-core.js`): only machine dates ("2026-12-12 18:00", "12-01-2026", "Sat, 12 Dec 2026 18:00:00 -0500") go to `Date()`. Everything else goes to the month-name reader, which reads the range right.

### Fixed: UMBC Tickets games titled "GET TICKETS" (new bug 43)
- **Found by:** the live list. Two basketball games (Coppin State on Dec 29, UMass Lowell on Jan 23) were titled "GET TICKETS", at midnight, with no place. They're from before the scraper stopped saving button text, and the Tickets source finds 0 now, so no run replaces them.
- **Fix:** `repairTitle` reads the name, place and time from the saved card text ("Men's Basketball vs. Coppin State", Chesapeake Employers Insurance Arena, 6:00 PM). Only cards from Retriever Athletics are read, since the name and organizer run together in that text.

### Fixed: Registrar days with two events were one joined title (new bug 44)
- **Found by:** the live list: "Last Day Of ClassesDeadline For Complete Term Withdrawals", "First Day Of ClassesLate Registration Begins", and a four-in-one for Jan 4. Descriptions had joined words too ("Registrationis").
- **Bug:** the Registrar's table puts two events in one cell split by `<br>`, and `get_text(strip=True)` ran them together, also dropping the space around links.
- **Fix** (`registrar_scraper.py`): each line of the cell is its own event, with its own details line when there's one per event. The joined rows are removed by the prune once no run re-saves them (`main.py`).

### Looked at: Biology finds 0 (bug 41)
- The page's markup (seen in a saved copy from Oct 22) still uses the event links the scraper looks for; that copy listed only October and November seminars. So 0 is most likely an empty list over the break. Check again when spring seminars are posted.

### How I checked
- `npm test`: 46 web tests and 85 scraper tests pass (2 web and 2 scraper tests new, each failing on the old code). Date tests pass with the server in UTC, India and LA zones.
- **Not checked:** the live site after the push (the fixed rows show once the deploy is live; the Registrar split and prune need the next scrape), and a real phone.

## 2026-12-29 (review of every dev-run push)

Read every commit since Dec 8 and the current API, page, middleware, scraper and workflows; re-ran the date reader on a batch of tricky dates; rendered all four tabs in jsdom with a hostile row (HTML in the title, a `javascript:` link): nothing ran and no `javascript:` link was drawn.

### Fixed: the scraper could skip or repeat rows when it read the table
- **Bug:** `load_seen_ids` and `load_existing_events` paged through Supabase 1000 rows at a time with no order, and Postgres may hand back rows in a different order for each page. With more than 1000 rows, some rows could be read twice and others missed: a missed id could send a second Discord alert, and a missed row escaped the duplicate clean-up and the prune.
- **Change:** one `_load_rows` helper, ordered by id, for both. The duplicate clean-up and the prune now share one read of the table instead of two (one less full read per run).

### Fixed: dates that don't exist rolled into the next month
- **Bug:** "Jan 32", "Feb 30, 2027", "13/45/2026" and "2026-02-30" became Feb 1, Mar 2, Feb 14 2027 and Mar 2: a made-up day was shown as real.
- **Change:** `isRealDay` in `api/_lib/events-core.js`; such text is now "no date" (shown with its text, like "TBA"). A range with a made-up end day keeps its start.

### Fixed: Saved deadlines counted down on their own
- **Bug:** the Saved tab drew deadlines with its own copy of the row, which showed "-7 days" for a past one, "0 days" for today, "1 days", and no "Now" for a break that has started.
- **Change:** one `renderDeadlineRow` and `countdownParts` used by the Deadlines tab, Saved and the side rail.

### Security
- **Discord webhook URL kept out of the public Actions log:** `requests` puts the full URL in its error text, and the webhook URL is the secret. The notifier now prints only the error type or HTTP status. GitHub usually hides a secret's exact text in logs, but this no longer depends on that. Alerts also set `allowed_mentions` to none, so scraped text can never ping `@everyone`.
- **API:** Supabase's own status (401, 404, 503) is no longer passed to the browser (it's a plain 502 now); each Supabase request gives up after 8 seconds; an `?id=` longer than 2048 characters is refused before Supabase is asked; `?id=a&id=b` uses the first.
- **Scraper packages pinned:** `backend/constraints.txt` holds the exact versions today's run installed, and the workflow installs with it, so a new (or hijacked) release can't reach the job that holds the Supabase service key. Raise a version there to update.
- **Checked and fine:** every scraped field on the page goes through `esc()`, links through `safeHttpUrl`; the `?id=` value is quoted for Supabase's filter; no secret is in the code; workflows have read-only permissions and pinned actions; `npm audit` finds nothing.

### Rate limits
- **The 600/min limit is per server copy:** the counts live in each middleware copy's memory, so Vercel's several copies (and fresh ones after a quiet spell) each count on their own. It stops one address hammering one copy, not a hard cap. A real cap needs a Vercel Firewall rate-limit rule or a shared store (feature 7). The 429 answer now carries the same CORS header as the API.
- **Scraper is gentler on UMBC sites:** detail pages were fetched back to back; `get_soup` now keeps 0.5 s between requests to the same site, and a Localist list no longer fetches the detail page of an event an earlier page already listed.

### Removed duplicate code
- SEB, Campus Life, Student Affairs, Biology and Math/Stat were five copies of one paged Localist reader; they now share `LocalistListScraper` in `base_scraper.py` and each names only its URL, link pattern and source.
- `main.py`: one row loader, one batch delete (with the row-by-row fallback), one grouping rule for the run's dedupe and the table clean-up; removed `normalize_event_id`, which nothing used.
- `script.js`: the top and bottom nav share one button; deadline rows and countdowns share one function.
- In the scrapers, `main.py` and `script.js`: about 430 lines out, 260 in (with the new request spacing), 174 fewer in all.

### Still for you
- **Supabase:** a publishable (anon) key and the project URL were in `frontend/script.js` in Feb 2026, so they are in the public history. Check in Supabase that Row Level Security is on for `events` and anon can only read (as in `backend/database/supabase_migration.sql`). Rotating that key is optional; if you do, update `SUPABASE_ANON_KEY` in Vercel.
- **Inline click handlers:** the page uses `onclick="..."`, so the CSP must allow `'unsafe-inline'` scripts and gives no backup if an escape is ever missed. Moving to one delegated click listener would let the CSP drop it. Medium.

## 2027-01-01

### Fixed: Eventbrite events in the coming week had no date and no place (bugs 39 and 40)
- **Bug:** a card for an event a few days away shows the weekday alone ("Saturday • 9:00 PM", "Wed at 7 PM"). The card reader only knew "Sat, Jan 10 ..." (weekday with a comma or a month), "Today" and "Tomorrow", so those lines were skipped: the date stayed TBA, and since the venue is the line after the date, the venue was lost too. That fits the undated "Ravens Rooftop NYE Party" and "The Bygone Ball" rows and the runs with 6 of 20 places in late December.
- **Change:** `DATE_RE` in `eventbrite_scraper.py` also reads a line that starts with a weekday followed by "•", "at" or a time, and "Tonight". A venue that merely starts like a weekday ("Sunset Lounge 21", "Friends at the Park") is not taken as a date. The weekday is turned into the next real day by the existing relative-date code.
- **Backup:** the search page's JSON-LD (the event list Eventbrite gives search engines) is read too, and fills a card's date (exact start) and venue when the card doesn't show them. If the page has none, nothing changes.
- **Old copies:** the event now gets a new id (title plus day), so the old undated row would show as "ongoing" for a week. The API folds an undated Eventbrite copy into the dated copy of the same event number, and the scraper's prune removes an undated row that this run didn't save when the same source saved the same link with a real day this run (`_link_key` in `main.py`; a site's bare home page never counts as a match).

### Looked at
- **Dec 31 fixes after the scrapes:** the first scrape after the push (Dec 31 23:41) removed 1 joined-title copy and pruned 3, then 11 more at 00:11; later runs found nothing left to clean. Patch still gives 20 events, 0 with a place.
- **Eventbrite today:** 20 events at 00:11 and 07:35 (17 and 16 with a place); the 16:00 run got the "Let's confirm you are human" page twice and found 0.
- **Career Center (2 events, 0 with a place) and Library (39 of 63 with a place):** need the real pages, which are blocked from the cloud box.

### How I checked
- `npm test`: 54 web and 98 scraper tests pass (1 web and 3 scraper tests new): weekday-only cards give the date and venue, look-alike venues don't, JSON-LD fills a card with no date line but doesn't overwrite one that has it, the undated and dated copies are one event in the API in either order, and the prune removes only the undated copy of a link saved with a day this run by the same source.
- **Not checked:** the real Eventbrite page (blocked here), whether its JSON-LD lists every card, and the live list.

## 2026-12-31

### Fixed: scrapers ran words together (bug 45)
- **Bug:** 59 places in the scrapers read text with `get_text(strip=True)`, which joins each tag's text with nothing between. A Patch card came out as "Charm City Countdown NYE ... GalaDEC319:00 PMHilton...", and any title, date or description split over tags (bold words, links, date badges) lost its spaces.
- **Change:** one `BaseScraper.text_of` used everywhere: one space between pieces, runs of spaces made one, and no space added before a comma or ")", after "(" or "$", or inside "4th" and "UMBC's".
- **Old copies:** a title that gains spaces gets a new id. The run's dedupe and the table clean-up now also group events by the title with no spaces at all plus the day (`squashed_title_key` in `main.py`), so the old joined row is removed at the next scrape and the spaced one kept. The API groups the same way, so the two never both show before that.
- **Note:** once the Discord webhook works again, a food event whose title changed this way may be announced once more under its new id.

### Fixed: Patch titles held the date and venue
- Patch cards have no heading, so the whole card was the title. `PatchCalendarScraper.split_card` cuts the title before the capital-letter date badge ("DEC 31") and keeps the time after it, so the date becomes "2026-12-31 9:00 PM" (day from the link) instead of the day alone. Old rows with a clock time in the title are pruned once no run re-saves them. Built from the joined title in the log; Patch's page is blocked from the cloud box.

### Fixed: canceled events still showed (bug 46)
- **Change:** `isCanceled` in `api/_lib/events-core.js`; the API leaves out an event whose title says canceled ("CANCELED: ...", "(Cancelled)", "... - Canceled") or whose description starts with "Canceled" or says the event, recital, talk etc. "has been" or "is" canceled. "If the event is canceled, ..." doesn't count, and deadlines (Registrar, Official Dates) are never left out, since "Classes Canceled" is the news there.

### Looked at
- **Eventbrite places (bug 39):** today's scrape says 15 of 20 with a place (6 of 20 on Dec 25 and 27), so the card layout seems fine again. Dateless Eventbrite rows (40) unchecked.
- **Grad School 0 events:** same as earlier runs; its Google Calendars have nothing upcoming yet (bug 24).

### How I checked
- `npm test`: 53 web and 95 scraper tests pass (2 web and 4 scraper tests new): pieces of a card keep their spaces, punctuation and "4th" stay tight, a Patch card gives "Charm City Countdown NYE Gala" at 9:00 PM, the joined and spaced copies are one event, the Patch prune, and 11 canceled / not canceled cases.
- **Not checked:** the real pages (blocked from the cloud box) and the live list; the new titles and the clean-up show after the next scrape.

## Backlog (ranked, Dec 11 2026 review)

Found by reading the whole repo on Dec 11. Nothing here is fixed yet. Bugs first, then features, each roughly in the order I'd do them. Size: tiny (minutes), small (one run), medium (a run or two), large (several runs).

### Bugs
1. **Done Dec 11 (corrected, see above).** ~~Bookmarks made on the event page don't show in Saved.~~ `frontend/event.js` saves `event.link || event.id`, but the main app (`script.js`, Saved view) looks up `e.id`. Most events have a link, so a bookmark made on the event page never appears in Saved, and one made in the app shows as not saved on the event page. Fix: use `event.id` on the event page and move old link-keyed bookmarks over once. Small.
2. **Done Dec 13.** ~~Old events are never deleted, and the API will start dropping rows.~~ The scraper only removes duplicates (`_cleanup_stale_duplicates` in `backend/main.py`), so the table keeps every past event forever. Every visit downloads all of it (`api/events.js`), which gets slower each week, and past 20,000 rows the 20-page cap cuts the list. Rows are ordered by ID (a hash), so the ones cut are random, new events included. Fix: have the API skip events older than about 30 days, or have the scraper prune them. Medium.
3. **The "Join Discord notifications" button goes nowhere.** `renderSideRail` in `script.js` links to `https://discord.gg/` with no invite code. Needs the real invite link from you; otherwise hide the card. Tiny.
4. **Done Dec 11.** ~~Picking "Next 7 days" with no deadlines hides the filter bar.~~ `renderDeadlinesView` returns only the empty message when the list is empty, without the toolbar, so there's no "All" button to go back; you have to tap Deadlines again. Fix: keep the page title and toolbar on the empty state. Tiny.
5. **Done Dec 12.** ~~"Download all deadlines (.ics)" can produce a broken file.~~ In `exportAllDeadlinesIcs`: each event lacks the required `DTSTAMP`, descriptions with line breaks or commas aren't escaped (a raw line break ends the line and some calendar apps reject the file), past deadlines are included, and deadlines with no date are put at the moment you click. Deadlines would also read better as all-day events than as 9 AM. Small.
6. **Done Dec 11.** ~~The scraper can hang and pile up runs.~~ `get_soup` in `backend/scrapers/base_scraper.py` calls `requests.get` with no timeout, and `.github/workflows/scraper.yml` has no `concurrency` group. One stuck site can keep a run going for hours while new runs start every half hour, using Actions minutes and possibly posting the same Discord alert twice. Fix: add a timeout and `concurrency: {group: scraper, cancel-in-progress: false}`. Tiny. (Also, `*/39` in cron runs at :00 and :39, not every 39 minutes.)
7. **Done Dec 12.** ~~Weekly events ("Every Tuesday") show under every day.~~ In `getFilteredEvents`, events with no start date skip the Today, Tomorrow, This week and picked-date checks, so a Tuesday-only event shows on Wednesday. Fix: match the weekday for "every X" events; keep "Ongoing" ones on every day. Small.
8. **Done Dec 13.** ~~Time ranges like "6 - 8 PM" start at 8 PM.~~ `parseEventDate` (and `parseEventTimes` in `event.js`) only read times with AM/PM attached, so the first time without one is skipped. Events past midnight ("9 PM - 1 AM") get an end before their start, so they never show as happening now. Small.
9. **Done Dec 17.** ~~The rate limit may block students on campus Wi-Fi.~~ `middleware.js` allows 60 API calls a minute per IP address. Campus Wi-Fi puts many students behind a few shared addresses, so at lunchtime the whole campus could share 60 calls a minute and get errors. (The count is also kept per server copy, so it's uneven.) Fix: raise the limit a lot for the cached list request, or rely on feature 1 below. Small.
10. **Done Dec 12.** ~~Scraped links go into links unchecked.~~ The drawer (`script.js`, "View original event page") and the event page (`event.js`, `extLink.href`) use the scraped link as is. A `javascript:` link on a source page would run code when clicked. Fix: only allow `http(s)` links. Tiny.
11. **Done Dec 12.** ~~Deadlines drop out of the nav count at 10 AM on their due day.~~ Slash dates default to 9 to 10 AM, and the nav counts in `renderApp` use the end time, so a deadline due today stops counting at 10 AM while the Deadlines page still lists it. Small (goes with the all-day change in 5).
12. **Done Dec 11.** ~~Discord alerts can be lost.~~ `backend/utils/notifier.py` posts with no timeout, and an event with an empty date or food keyword sends an empty field, which Discord rejects, so that alert never goes out. Tiny.
13. **Done Dec 13.** ~~The food detector has false positives.~~ `backend/utils/food_detector.py` matches "provided", "meal" and "buy" anywhere ("transportation provided", "meal plan", "buyer"), so non-food events get flagged and announced. Fix: word boundaries and requiring a food word near "provided". Medium.

14. **Done Dec 13.** ~~`frontend/event.js` and `event.css` are dead code.~~ `event.html` only redirects, so nothing loads them, and feature 2 below (related events on the event page) no longer applies. Fix: delete both files. Tiny.

15. **Done Dec 17 (evening).** ~~Locations can swallow the words after them.~~ `extractLocation` reads "University Center: Ballroom for pizza" as the location "University Center: Ballroom for pizza" (the part after the colon takes every word up to 45 characters). Only happens when the source gives no location. Fix: stop at a comma, period or words like "for" and "to". Small.
16. **Done Dec 17 (evening).** ~~A query string makes the event list skip the CDN copy.~~ `/api/events?anything` is cached as a different URL, so each new query string makes the API page through Supabase again. The rate limit now keeps those at 60 a minute per address; the API could also ignore or reject unknown query strings. Small.
17. **Done Dec 20 (12 of 12 had a place).** ~~Meetup events have no place.~~ The Meetup scraper keeps only the title and date, so those show "Location not listed". Its cards or event pages may name a venue. Small.
18. **Done Dec 20.** ~~Check the Eventbrite card parsing against the real page.~~ (17 of 20 had a place, 19 paid. Some runs get Eventbrite's "confirm you are human" page and find 0.) Built without seeing today's markup (the site is blocked here). After the next scraper run, look at a few Eventbrite rows: is the place a venue, and do paid events say "Tickets from"? Tiny.

19. **Done Dec 20 (afternoon), see 24.** ~~The Graduate School's events pages are gone.~~ Every run logs 404 for gradschool.umbc.edu/news-events/ and /events/, then reads the home page. Find the new events page, or try the home page first. Tiny.
20. **Done Dec 20 (afternoon): the iCal export is read instead, 22 of 22 with a place.** ~~umbc.edu's events API returns 0 events~~ every run, so UMBC Events always falls back to the HTML list. Check whether the API moved or needs other options; the fallback gives less detail. Small.

21. **Tickets always finds 0 events.** umbctickets.universitytickets.com gives nothing every run. The site may need a different page or may block the scraper; it can't be read from the cloud box. Small.

22. **Done Dec 20 (afternoon): myUMBC Free Food 10, SBS 3; SEB is really empty for now.** ~~SEB, SBS and myUMBC's free food page give 0 events.~~ Seen in the first run with a line for every source (Dec 20). Could be the winter break, or the pages changed. Look at each page. Small.

23. **Discord alerts get 404.** The webhook in the `DISCORD_WEBHOOK_URL` secret no longer exists. Needs a new webhook from you; nothing to change in the code. Tiny.

24. **Done Dec 21.** ~~The Grad School's Google Calendars show nothing upcoming.~~ Repeats are listed now; the calendars simply have nothing after Dec 18 2026 yet. Check again once spring events are posted. Small.

25. **Places for Career Center, Library cards and some Library calendar events, Baltimore Magazine and Patch.** (Dining's hall entry done Dec 23.) All still "0 with a place". The Library cards link to myUMBC group events, which have places on their own pages. Small each.

**Next up (Dec 21):** 23 needs a new Discord webhook from you. Then 25 (places for the sources that have none), 21 (Tickets), and check the Near chip on a real phone. 3 still waits on the Discord invite link. Run `npm test` before every push.

26. **Done Dec 23.** ~~Events with "Today 2 PM", "Thu" or "TBA" dates show on every day and are never removed.~~ 73 in the live list (Patch, myUMBC, Eventbrite).

27. **Done Dec 24.** ~~Career Center saves its page heading as an event.~~ A row titled "Career Fairs & Events", dated TBA, links to the Career Center page itself. Skip events whose link is the page being read. Needs the page to check. Tiny.

28. **Done Dec 24.** ~~GitHub Actions warns that Node 20 is going away.~~ `actions/checkout` and `actions/setup-python` are pinned to Node 20 versions in both workflows. Bump them to their newest major versions (pinned by commit). Tiny.

29. **Patch lists all of Baltimore, not UMBC.** Its 20 events a run are city events (concerts, NFL "countdown" posts). Consider dropping the source or keeping only events that mention UMBC or Catonsville. Your call.

30. **Done Dec 24.** ~~A full browser storage makes the site show its old saved list.~~ The save to localStorage threw inside the fetch's `try`, so a good answer was treated as a failure.

31. **Done Dec 24.** ~~The site doesn't open offline.~~ The service worker's offline fallback was the cached "/", which was never stored.

32. **Done Dec 25.** ~~Events over several days drop off after their first day.~~
33. **Done Dec 25.** ~~Day-only events show "12:00 AM to 1:00 AM" and "Happening now" at midnight.~~
34. **Done Dec 25.** ~~"Noon" and "midnight" aren't read as times.~~
35. **Done Dec 25.** ~~"12-01-2026" is read as UTC midnight.~~

36. **Done Dec 27.** ~~Eventbrite's "Tickets" button is saved as a second event.~~
37. **Done Dec 27.** ~~myUMBC events saved as "4 PM" keep that title.~~
38. **Done Dec 27.** ~~myUMBC /events loses day, time and place (box holds only the link).~~

39. **Done Jan 1 (weekday-only cards, see above).** ~~Eventbrite places dropped from 16 of 20 (Dec 21) to 6 of 20.~~ Seen in the Dec 25 and 27 logs. The card layout may have changed again. Needs the page (blocked here); a log line with the first card's parts, like myUMBC's, would show why. Small.

40. **Done Jan 1.** ~~Some Eventbrite events have no date~~ ("Ravens Rooftop NYE Party", "The Bygone Ball" show as ongoing). Probably the same card change as 39. Small.

41. **Probably empty for the break (Dec 28).** Biology finds 0 events every run since at least Dec 21 (biology.umbc.edu/seminars-events/). Could be the break, or the page moved. Small.

42. **Done Dec 28.** ~~"4:00 PM-5:30 PM" dates read as 2001 or hours late.~~
43. **Done Dec 28.** ~~UMBC Tickets games titled "GET TICKETS".~~
44. **Done Dec 28.** ~~Registrar days with two events saved as one joined title.~~

45. **Done Dec 31.** ~~Other scrapers run words together.~~ Several use `get_text(strip=True)`, which drops the spaces between pieces of text. Patch's "Charm City Countdown NYE 2026/2027 ... GalaDEC319:00 PMHilton..." title is one. Small each.

46. **Done Dec 31.** ~~Canceled events still show.~~ "Emiri Ohki Senior Flute Recital" (Dec 13) says "Canceled" in its description. Could tag or hide events whose title or description says canceled. Small.

**Next up (Jan 1):** check after the next Eventbrite scrape that the places stay near 20 of 20 and no undated Eventbrite rows show; then 25 (Career Center and Library places) and 21 (Tickets), which need the pages. Still waiting on you: 29 (Patch), 23 (new Discord webhook), 3 (Discord invite link).

**Next up (Dec 31):** check the new titles and the clean-up after the next scrape, then 40 (dateless Eventbrite rows), 25 and 21. Still waiting on you: 29 (Patch), 23 (new Discord webhook), 3 (Discord invite link).

**Next up (Dec 28):** 45 (Patch's joined titles aside, which wait on 29), 46, then 39 and 40 (add a log line first), 25 and 21. Still waiting on you: 29 (Patch), 23 (new Discord webhook), 3 (Discord invite link).

**Next up (Dec 27):** 39 and 40 (add a log line first), 41, then 25 and 21. Still waiting on you: 29 (Patch), 23 (new Discord webhook), 3 (Discord invite link).

**Next up (Dec 25):** after the next scrape, check that UMBC Events and Library rows over several days now carry their last day. Still open: 29 (Patch, your call), 23 (Discord webhook, yours), 3 (Discord invite link), 25 and 21 (need the blocked pages), feature 5 (browser alerts).

### Features
1. **Done Dec 12.** ~~Cache the event list at Vercel's edge.~~ `api/events.js` sends `no-store`, so every visit hits Supabase (several requests once the table passes 1,000 rows). The scraper runs about every half hour, so `s-maxage=60, stale-while-revalidate=300` would make loads faster and cut database calls a lot. Also eases bug 9. Small.
2. **No longer applies (event page removed Dec 13).** ~~Light API option for related events.~~ The event page downloads the whole list to show 5 related events; a `?related=` option (same category, upcoming, limit 5) would be lighter. Small.
3. **Done Dec 17.** ~~Tests for the date code.~~ A small `node --test` file for `parseEventDate`, `localIsoDate` and the `.ics` builders, and a `pytest` file for `extract_calendar_date`, would catch the kinds of bugs fixed this week. Small.
4. **Done Dec 17 (evening).** ~~Filter by building or area.~~ Locations are already pulled out (`extractLocation`); a "Near" chip (Commons, UC, RAC, Library, ITE...) would help people find food close to them. Medium.
5. **Alerts in the browser without Discord.** Let people opt in to a notification when new free food is posted, using the service worker that already exists. Needs a small server piece to send pushes. Large.
6. **Done Dec 19.** ~~Smoother popovers.~~ Popovers and the event drawer replay their slide-in animation on every re-render (each source ticked, each month arrow), because the whole app re-renders with `innerHTML`. Medium.
7. **Shared rate limit.** Keep the rate-limit counts in a shared store (for example Vercel KV) so they're the same on every server copy. Medium, and maybe not needed after feature 1.
