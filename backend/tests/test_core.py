"""Tests for the scraper's date keys, event IDs, old-event cleanup and food detector.

Run from the repo root with `python -m unittest discover -s backend/tests -t backend`
(or `npm test`). Only the standard library is needed: the scrapers, dotenv and the
Discord notifier are swapped for empty stand-ins, so nothing touches the network,
Supabase or a local .env file.
"""

import os
import sys
import types
import unittest
from datetime import datetime, timedelta, timezone

BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND not in sys.path:
    sys.path.insert(0, BACKEND)

_SCRAPER_CLASSES = {
    "athletics_scraper": "AthleticsScraper", "baltimoremag_scraper": "BaltimoreMagScraper",
    "biology_scraper": "BiologyScraper", "campuslife_scraper": "CampusLifeScraper",
    "careers_scraper": "CareersScraper", "department_seminar_scraper": "DepartmentSeminarScraper",
    "dining_scraper": "DiningScraper", "eventbrite_scraper": "EventbriteScraper",
    "gradschool_scraper": "GradSchoolScraper", "library_scraper": "LibraryScraper",
    "mathstat_scraper": "MathStatScraper", "meetup_scraper": "MeetupScraper",
    "myumbc_group_scraper": "MyUMBCGroupScraper", "myumbc_scraper": "MyUMBCScraper",
    "official_dates_scraper": "OfficialDatesScraper", "patch_scraper": "PatchCalendarScraper",
    "physics_scraper": "PhysicsScraper", "registrar_scraper": "RegistrarScraper",
    "sbs_scraper": "SBSScraper", "seb_scraper": "SEBScraper",
    "studentaffairs_scraper": "StudentAffairsScraper", "tickets_scraper": "TicketsScraper",
    "umbc_events_scraper": "UMBCEventsScraper",
}


def _load_main():
    """Import backend/main.py with its outside pieces replaced by stand-ins."""
    for key in ("SUPABASE_URL", "SUPABASE_KEY", "DISCORD_WEBHOOK_URL"):
        os.environ.pop(key, None)
    dotenv = types.ModuleType("dotenv")
    dotenv.load_dotenv = lambda *a, **k: False
    sys.modules["dotenv"] = dotenv
    for mod, cls in _SCRAPER_CLASSES.items():
        fake = types.ModuleType(f"scrapers.{mod}")
        setattr(fake, cls, type(cls, (), {"scrape": lambda self: []}))
        sys.modules[f"scrapers.{mod}"] = fake
    notifier = types.ModuleType("utils.notifier")
    notifier.DiscordNotifier = type("DiscordNotifier", (), {
        "__init__": lambda self, url: None,
        "notify": lambda self, event: None,
    })
    sys.modules["utils.notifier"] = notifier
    import main  # noqa: E402
    return main


main = _load_main()
from utils.food_detector import FoodDetector  # noqa: E402

DEC_17 = datetime(2026, 12, 17, 12, 0)
JAN_5 = datetime(2027, 1, 5, 12, 0)


class NearestYearTest(unittest.TestCase):
    def test_january_seen_in_december_is_next_year(self):
        self.assertEqual(main._nearest_year(1, 20, DEC_17), 2027)

    def test_december_seen_in_january_is_last_year(self):
        self.assertEqual(main._nearest_year(12, 18, JAN_5), 2026)

    def test_same_month_stays(self):
        self.assertEqual(main._nearest_year(12, 1, DEC_17), 2026)

    def test_feb_29_picks_a_leap_year(self):
        self.assertEqual(main._nearest_year(2, 29, datetime(2027, 3, 1)), 2028)


class CalendarDateKeyTest(unittest.TestCase):
    def check(self, raw, expected, today=DEC_17):
        self.assertEqual(main.extract_calendar_date(raw, today=today), expected, raw)

    def test_formats_agree(self):
        for raw in ("October 15, 2026, 11:30 am", "Oct 15 11:30 AM", "10/15/2026", "10/15/26", "2026-10-15"):
            self.check(raw, "2026-10-15")

    def test_year_less_dates_use_the_nearest_year(self):
        self.check("Jan 20 6 PM", "2027-01-20")
        self.check("Jan 20 6 PM", "2027-01-20", today=JAN_5)
        self.check("Dec 18", "2026-12-18", today=JAN_5)

    def test_slash_dates_keep_their_year(self):
        self.check("1/20/2027", "2027-01-20")
        self.check("12/1/2025", "2025-12-01")

    def test_dates_without_a_day(self):
        self.check("", "no-date")
        self.check("Ongoing", "ongoing")
        self.check("Check website for times", "ongoing")
        self.check("Every Tuesday 5 PM", "everytuesday5pm")

    def test_legacy_rule_used_the_current_year(self):
        self.assertEqual(main.extract_calendar_date("Jan 20", today=DEC_17, legacy_year=True), "2026-01-20")
        self.assertEqual(main.extract_calendar_date("1/20/2027", today=DEC_17, legacy_year=True), "2026-01-20")


class EventIdTest(unittest.TestCase):
    def test_same_event_from_two_sites_gets_one_id(self):
        a = main.get_event_id({"title": "Pizza Night!", "date": "Oct 15 6 PM", "link": "https://my.umbc.edu/events/1"})
        b = main.get_event_id({"title": "pizza   night", "date": "October 15, 2026 6:00 pm", "link": "https://x.test/2"})
        self.assertEqual(a, b)
        self.assertRegex(a, r"^ev_[0-9a-f]{16}$")

    def test_different_days_get_different_ids(self):
        a = main.get_event_id({"title": "Pizza Night", "date": "Oct 15"})
        b = main.get_event_id({"title": "Pizza Night", "date": "Oct 16"})
        self.assertNotEqual(a, b)

    def test_untitled_event_falls_back_to_numeric_id_or_link(self):
        self.assertEqual(main.get_event_id({"link": "https://my.umbc.edu/events/12345"}), "umbc:12345")
        self.assertEqual(main.get_event_id({"link": "https://x.test/a"}), "https://x.test/a")


class FakeTable:
    """Just enough of supabase-py's query builder for the load and delete helpers."""

    def __init__(self, rows, log):
        self.rows, self.log, self.ops = rows, log, []

    def __getattr__(self, name):
        def step(*args):
            self.ops.append((name, args))
            return self
        return step

    def execute(self):
        self.log.append(self.ops)
        ops = dict(self.ops)
        if "range" in ops:
            start, end = ops["range"]
            ordered = sorted(self.rows, key=lambda r: r["id"]) if "order" in ops else self.rows
            return types.SimpleNamespace(data=ordered[start:end + 1])
        if "in_" in ops and len(ops["in_"][1]) > 2:
            raise RuntimeError("batch refused")
        return types.SimpleNamespace(data=[])


class SupabaseHelpersTest(unittest.TestCase):
    def setUp(self):
        self.log = []
        rows = [{"id": f"ev_{i:04d}"} for i in range(2500, 0, -1)]
        main.supabase = types.SimpleNamespace(table=lambda name: FakeTable(rows, self.log))

    def tearDown(self):
        main.supabase = None

    def test_every_row_is_read_once_in_id_order(self):
        ids = [r["id"] for r in main.load_existing_events()]
        self.assertEqual(len(ids), 2500)
        self.assertEqual(ids, sorted(set(ids)))
        self.assertEqual(len(self.log), 3)
        self.assertEqual(main.load_seen_ids(), set(ids))

    def test_a_refused_batch_is_deleted_row_by_row(self):
        import contextlib
        import io
        with contextlib.redirect_stdout(io.StringIO()):
            main._delete_ids(["a", "b", "c"], "TEST")
        deletes = [dict(ops) for ops in self.log]
        self.assertEqual([d.get("in_") for d in deletes][0], ("id", ["a", "b", "c"]))
        self.assertEqual([d["eq"][1] for d in deletes[1:]], ["a", "b", "c"])


class DedupeTest(unittest.TestCase):
    def test_stale_copies_in_the_table_are_picked_and_the_best_kept(self):
        rows = [
            {"id": "umbc:77", "link": "https://my.umbc.edu/events/77", "title": "Pizza Night",
             "date": "Oct 15", "description": "short", "category": "campus_event"},
            {"id": "ev_x", "link": "https://my.umbc.edu/events/77", "title": "Pizza Night!",
             "date": "Oct 15 6 PM", "description": "a longer one", "category": "food_event"},
            {"id": "ev_y", "link": "https://seb.umbc.edu/events/event/9", "title": "Other",
             "date": "Oct 15", "description": ""},
        ]
        self.assertEqual(main._stale_duplicate_ids(rows), ["umbc:77"])
        self.assertEqual(main._stale_duplicate_ids(rows[2:]), [])

    def test_copies_saved_with_words_run_together_are_one_event(self):
        rows = [
            {"id": "ev_old", "title": "Charm City Countdown GalaDEC31", "date": "2026-12-31",
             "description": "Ring in the year", "updated_at": "2026-12-30T10:00:00Z"},
            {"id": "ev_new", "title": "Charm City Countdown Gala DEC 31", "date": "2026-12-31",
             "description": "Ring in the year", "updated_at": "2026-12-31T23:00:00Z"},
            {"id": "ev_other", "title": "Charm City Countdown Gala DEC 31", "date": "2027-01-07",
             "description": "Ring in the year", "updated_at": "2026-12-31T23:00:00Z"},
        ]
        self.assertEqual(main._stale_duplicate_ids(rows), ["ev_old"])
        self.assertEqual(main.squashed_title_key("", "2026-12-31"), "")

    def test_merges_copies_and_keeps_the_best_details(self):
        events = [
            {"title": "Pizza Night", "date": "Oct 15", "link": "https://my3.my.umbc.edu/events/7",
             "description": "short", "category": "campus_event"},
            {"title": "Pizza Night", "date": "Oct 15 6 PM", "link": "https://my.umbc.edu/events/7",
             "description": "a much longer description", "category": "food_event", "food_keyword": "pizza"},
        ]
        merged = main._dedupe_events(events)
        self.assertEqual(len(merged), 1)
        ev = merged[0]
        self.assertEqual(ev["category"], "food_event")
        self.assertEqual(ev["food_keyword"], "pizza")
        self.assertEqual(ev["description"], "a much longer description")
        self.assertEqual(ev["link"], "https://my.umbc.edu/events/7")
        self.assertEqual(ev["date"], "Oct 15 6 PM")


class ValidEventTest(unittest.TestCase):
    def test_placeholders_are_rejected(self):
        self.assertFalse(main._is_valid_event({"id": "x", "title": "View more"}))
        self.assertFalse(main._is_valid_event({"id": "x", "title": "Fri, Dec 12"}))
        self.assertFalse(main._is_valid_event({"title": "Real event title"}))
        self.assertTrue(main._is_valid_event({"id": "x", "title": "Pizza with the Provost"}))
        # A card's button saved as a title (Eventbrite's "Tickets" link)
        self.assertFalse(main._is_valid_event({"id": "x", "title": "Tickets"}))
        self.assertFalse(main._is_valid_event({"id": "x", "title": "GET TICKETS"}))
        self.assertTrue(main._is_valid_event({"id": "x", "title": "Tickets for the Retriever Ball"}))


class RelativeDateTest(unittest.TestCase):
    """myUMBC and Eventbrite cards say "Today 2 PM" or "Thu"; they are saved as real dates."""

    TUE_DEC_22 = datetime(2026, 12, 22)

    def test_days_counted_from_today(self):
        cases = [
            ("Today 2 PM", "Dec 22, 2026 2 PM"),
            ("Tonight 9 PM", "Dec 22, 2026 9 PM"),
            ("Tomorrow \u2022 6:00 PM", "Dec 23, 2026 6:00 PM"),
            ("Thu", "Dec 24, 2026"),
            ("Tue 1 PM", "Dec 22, 2026 1 PM"),
            ("Mon", "Dec 28, 2026"),
            ("Thurs 4 PM", "Dec 24, 2026 4 PM"),
            ("Thu, Dec 24 6 PM", "Thu, Dec 24 6 PM"),
            ("Monday, 12/28/2026", "Monday, 12/28/2026"),
            ("Every Tuesday", "Every Tuesday"),
            ("Saturdays", "Saturdays"),
            ("Trending", "Trending"),
            ("Ongoing", "Ongoing"),
            ("", ""),
        ]
        for text, want in cases:
            self.assertEqual(main.resolve_relative_date(text, self.TUE_DEC_22), want, text)
        self.assertEqual(main.extract_calendar_date(main.resolve_relative_date("Thu 2 PM", self.TUE_DEC_22)), "2026-12-24")

    def test_same_event_read_on_two_days_keeps_one_id(self):
        saved = main._umbc_today
        try:
            main._umbc_today = lambda: datetime(2026, 12, 21)
            monday = {"title": "Modern Nutcracker Ballet", "date": "Tomorrow \u2022 6:00 PM"}
            a = main.get_event_id(monday)
            main._umbc_today = lambda: datetime(2026, 12, 22)
            b = main.get_event_id({"title": "Modern Nutcracker Ballet", "date": "Today \u2022 6:00 PM"})
        finally:
            main._umbc_today = saved
        self.assertEqual(a, b)
        self.assertEqual(monday["date"], "Dec 22, 2026 6:00 PM")

    def test_time_only_titles_are_rejected(self):
        for title in ("3 PM", "2:30 PM - 4 PM", "Tomorrow", "Thu", "Trending", "Weekend"):
            self.assertFalse(main._is_valid_event({"id": "x", "title": title}), title)
        for title in ("Taco Tuesday", "Newcomers Lunch", "3 PM Yoga"):
            self.assertTrue(main._is_valid_event({"id": "x", "title": title}), title)


class TimestampTest(unittest.TestCase):
    def test_supabase_formats(self):
        expected = datetime(2026, 12, 13, 14, 0, 0, 123000, tzinfo=timezone.utc)
        self.assertEqual(main._parse_timestamp("2026-12-13T14:00:00.123Z"), expected)
        self.assertEqual(main._parse_timestamp("2026-12-13T14:00:00.1230000+00:00"), expected)
        self.assertEqual(main._parse_timestamp("2026-12-13T14:00:00"), datetime(2026, 12, 13, 14, tzinfo=timezone.utc))
        self.assertIsNone(main._parse_timestamp(""))
        self.assertIsNone(main._parse_timestamp("not a time"))


class OldEventCleanupTest(unittest.TestCase):
    def test_only_old_rows_no_source_listed_are_deleted(self):
        run_started = datetime(2026, 12, 13, 15, 0, tzinfo=timezone.utc)
        before_run = "2026-12-12T10:00:00Z"
        rows = [
            {"id": "oct1", "date": "Oct 1 6 PM", "updated_at": before_run},
            {"id": "nov12", "date": "11/12/2026", "updated_at": before_run},  # 31 days before Dec 13
            {"id": "nov13", "date": "11/13/2026", "updated_at": before_run},  # 30 days: kept
            {"id": "dec1", "date": "Dec 1", "updated_at": before_run},
            {"id": "jan20", "date": "Jan 20 6 PM", "updated_at": before_run},
            {"id": "weekly", "date": "Every Tuesday 5 PM", "updated_at": before_run},
            {"id": "ongoing", "date": "Ongoing", "updated_at": before_run},
            {"id": "blank", "date": "", "updated_at": before_run},
            {"id": "relisted", "date": "Oct 1", "updated_at": "2026-12-13T15:01:00Z"},
            {"id": "", "date": "Oct 1"},
        ]
        old = main._old_event_ids(rows, run_started, today=datetime(2026, 12, 13, 10, 0))
        self.assertEqual(sorted(old), ["nov12", "oct1"])

    def test_undated_rows_go_once_no_source_lists_them_for_a_week(self):
        run_started = datetime(2026, 12, 23, 10, 0, tzinfo=timezone.utc)
        rows = [
            {"id": "tba-old", "date": "TBA", "updated_at": "2026-12-10T10:00:00Z"},
            {"id": "today-old", "date": "Today 2 PM", "updated_at": "2026-11-18T10:00:00Z"},
            {"id": "weekly-6d", "date": "Every Tuesday 5 PM", "updated_at": "2026-12-17T10:00:00Z"},
            {"id": "ongoing-now", "date": "Ongoing", "updated_at": "2026-12-23T10:00:00Z"},
            {"id": "no-stamp", "date": "TBA"},
        ]
        old = main._old_event_ids(rows, run_started, today=datetime(2026, 12, 23, 5, 0))
        self.assertEqual(sorted(old), ["tba-old", "today-old"])

    def test_rows_with_their_title_as_date_are_removed(self):
        run_started = datetime(2026, 12, 27, 23, 0, tzinfo=timezone.utc)
        title = "Exploring Generative AI in Your Course Design"
        rows = [
            {"id": "broken", "title": title, "date": title, "source": "myUMBC", "updated_at": "2026-12-27T18:00:00Z"},
            {"id": "still-listed", "title": "Ongoing", "date": "Ongoing", "updated_at": "2026-12-27T23:05:00Z"},
            {"id": "fixed", "title": title, "date": "Jan 6 1 PM", "source": "myUMBC", "updated_at": "2026-12-27T23:05:00Z"},
        ]
        self.assertEqual(main._old_event_ids(rows, run_started, today=datetime(2026, 12, 27, 18, 0)), ["broken"])

    def test_joined_registrar_titles_are_removed(self):
        run_started = datetime(2026, 12, 28, 23, 0, tzinfo=timezone.utc)
        old = "2026-12-28T21:00:00Z"
        rows = [
            {"id": "joined", "title": "Last Day Of ClassesDeadline For Complete Term Withdrawals",
             "source": "UMBC Registrar", "date": "05/07/2027", "updated_at": old},
            {"id": "split", "title": "Last Day Of Classes", "source": "UMBC Registrar", "date": "05/07/2027",
             "updated_at": "2026-12-28T23:05:00Z"},
            {"id": "phd", "title": "PhD Defense Deadline", "source": "UMBC Registrar", "date": "04/02/2027",
             "updated_at": old},
            {"id": "other", "title": "Game NightMovies", "source": "UMBC Events", "date": "Feb 2, 2027", "updated_at": old},
        ]
        self.assertEqual(main._old_event_ids(rows, run_started, today=datetime(2026, 12, 28, 18, 0)), ["joined"])

    def test_patch_titles_holding_the_card_time_are_removed(self):
        run_started = datetime(2026, 12, 31, 23, 0, tzinfo=timezone.utc)
        old = "2026-12-31T19:00:00Z"
        rows = [
            {"id": "joined", "title": "Charm City Countdown NYE GalaDEC319:00 PMHilton Baltimore",
             "source": "Patch", "date": "2026-12-31", "updated_at": old},
            {"id": "cut", "title": "Charm City Countdown NYE Gala", "source": "Patch",
             "date": "2026-12-31 9:00 PM", "updated_at": "2026-12-31T23:05:00Z"},
            {"id": "plain", "title": "Holiday Market", "source": "Patch", "date": "2027-01-02", "updated_at": old},
            {"id": "elsewhere", "title": "Talk 4:00 PM Room 101", "source": "UMBC Events",
             "date": "Jan 30, 2027", "updated_at": old},
        ]
        self.assertEqual(main._old_event_ids(rows, run_started, today=datetime(2026, 12, 31, 18, 0)), ["joined"])

    def test_undated_copy_goes_once_the_same_link_has_a_day(self):
        run_started = datetime(2027, 1, 1, 16, 0, tzinfo=timezone.utc)
        old = "2026-12-31T19:00:00Z"
        new = "2027-01-01T16:05:00Z"
        link = "https://www.eventbrite.com/e/the-bygone-ball-tickets-123"
        rows = [
            {"id": "undated", "title": "The Bygone Ball", "source": "Eventbrite", "date": "TBA",
             "link": link + "?aff=x", "updated_at": old},
            {"id": "dated", "title": "The Bygone Ball", "source": "Eventbrite", "date": "Jan 3, 2027 9:00 PM",
             "link": link, "updated_at": new},
            # Still listed this run: kept.
            {"id": "listed", "title": "Weekly Trivia", "source": "Eventbrite", "date": "TBA",
             "link": "https://www.eventbrite.com/e/trivia-9", "updated_at": new},
            {"id": "trivia-day", "title": "Weekly Trivia Jan 5", "source": "Eventbrite", "date": "Jan 5, 2027",
             "link": "https://www.eventbrite.com/e/trivia-9", "updated_at": new},
            # Another source, or a site's home page, doesn't count.
            {"id": "other-source", "title": "The Bygone Ball", "source": "Meetup", "date": "TBA",
             "link": link, "updated_at": old},
            {"id": "home-a", "title": "Open House", "source": "Career Center", "date": "TBA",
             "link": "https://careers.umbc.edu", "updated_at": old},
            {"id": "home-b", "title": "Fair", "source": "Career Center", "date": "Jan 20, 2027",
             "link": "https://careers.umbc.edu/", "updated_at": new},
        ]
        self.assertEqual(main._old_event_ids(rows, run_started, today=datetime(2027, 1, 1, 11, 0)), ["undated"])
        self.assertEqual(main._link_key("HTTP://www.Eventbrite.com/e/x-1/?a=b#c"), "eventbrite.com/e/x-1")
        self.assertEqual(main._link_key("https://careers.umbc.edu/"), "")

    def test_library_class_sessions_are_removed(self):
        run_started = datetime(2026, 12, 21, 23, 0, tzinfo=timezone.utc)
        rows = [
            {"id": "publ", "title": "PUBL 610 (Henderson/JS)", "source": "AOK Library", "date": "Feb 17, 2027 4:30 PM",
             "updated_at": "2026-12-21T22:00:00Z"},
            {"id": "talk", "title": "SAPH Eckert Lecture 2027", "source": "AOK Library", "date": "Apr 1, 2027 4:00 PM",
             "updated_at": "2026-12-21T22:00:00Z"},
            {"id": "cmsc", "title": "CMSC 447 Demo Day", "source": "UMBC Events", "date": "Feb 17, 2027",
             "updated_at": "2026-12-21T22:00:00Z"},
        ]
        self.assertEqual(main._old_event_ids(rows, run_started, today=datetime(2026, 12, 21, 18, 0)), ["publ"])


class FoodDetectorTest(unittest.TestCase):
    detector = FoodDetector()

    def test_real_food_posts(self):
        for text in (
            "Free pizza in the Commons", "Food will be provided", "Join us for lunch!",
            "Cookies and cocoa study break", "Pizzas for the first 50 people", "Refreshments served",
            "Free Food Friday", "Drinks will be served after the talk",
        ):
            self.assertTrue(self.detector.contains_food(text), text)

    def test_not_food(self):
        for text in (
            "Transportation provided", "Laptops provided for all students", "Meal plan change deadline",
            "Meal swipe drive", "Tacoma alumni call", "Sodality meeting", "Pizza available for purchase",
            "Bring your own lunch", "", None,
        ):
            self.assertFalse(self.detector.contains_food(text), text)

    def test_buyer_does_not_hide_a_real_food_post(self):
        self.assertTrue(self.detector.contains_food("Meet the buyers: free pizza"))

    def test_matched_item_is_a_short_label(self):
        self.assertEqual(self.detector.get_matched_item("Food will be provided"), "Food")
        self.assertEqual(self.detector.get_matched_item("Free pizza tonight"), "pizza")
        self.assertEqual(self.detector.get_matched_item("Nothing to eat"), "")


class SourceSummaryTest(unittest.TestCase):
    def test_counts(self):
        events = [
            {"description": "Location: Stem & Vine — Tickets from $85.00"},
            {"description": "Location: The Commons — Free"},
            {"description": "Pizza night"},
            {"description": None},
        ]
        self.assertEqual(main.source_summary("Eventbrite (UMBC)", events),
                         "[Eventbrite (UMBC)] 4 events, 2 with a place, 1 paid")
        self.assertEqual(main.source_summary("Meetup (UMBC)", [{"description": "x"}]),
                         "[Meetup (UMBC)] 1 event, 0 with a place")
        self.assertEqual(main.source_summary("Registrar", [{}, {}], places=False), "[Registrar] 2 events")

    def test_empty_source_is_flagged(self):
        self.assertIn("0 events", main.source_summary("UMBC Events", []))

    def test_groups_line(self):
        self.assertEqual(main.groups_summary(9, 13, []), "[myUMBC groups] 9 events from 13 groups")
        self.assertEqual(main.groups_summary(9, 13, [], 4), "[myUMBC groups] 9 events from 13 groups, 4 with a place")
        self.assertEqual(main.groups_summary(0, 13, [], 0), "[myUMBC groups] 0 events from 13 groups")
        self.assertEqual(main.groups_summary(1, 13, ["SGA", "BSU"]), "[myUMBC groups] 1 event from 13 groups; none from SGA, BSU")
        many = [f"G{i}" for i in range(7)]
        self.assertTrue(main.groups_summary(0, 13, many).endswith("G0, G1, G2, G3, G4 and 2 more"))


class MyUMBCFoodTest(unittest.TestCase):
    """Everything on myUMBC's Free Food page is food, even when its text names none."""

    class Scraper:
        detector = FoodDetector()

        def filter_food_events(self, events):
            return [e for e in events if self.detector.contains_food(f"{e['title']} {e['description']}")]

    def events(self):
        return [{"title": "Black History Month Event", "description": "The Commons : 329"},
                {"title": "Pizza and Games", "description": "Free pizza"}]

    def test_free_food_page_keeps_all(self):
        out = main.myumbc_food_events(self.Scraper(), "https://my.umbc.edu/events/free-food", self.events())
        self.assertEqual([e["title"] for e in out], ["Black History Month Event", "Pizza and Games"])
        self.assertEqual(out[0]["food_keyword"], "Free food")
        self.assertEqual(out[1]["food_keyword"].lower(), "pizza")

    def test_other_pages_still_filtered(self):
        out = main.myumbc_food_events(self.Scraper(), "https://my.umbc.edu/events", self.events())
        self.assertEqual([e["title"] for e in out], ["Pizza and Games"])


if __name__ == "__main__":
    unittest.main()
