"""Tests for how scrapers write an event's place and price.

Needs BeautifulSoup and requests (backend/requirements.txt); skipped without them.
test_core.py swaps the scraper modules for stand-ins, so the real files are
loaded here under their own names.
"""

import importlib.util
import os
import sys
import unittest

BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND not in sys.path:
    sys.path.insert(0, BACKEND)

try:
    import bs4  # noqa: F401
    import requests  # noqa: F401
    HAVE_DEPS = True
except ImportError:
    HAVE_DEPS = False


def _load_real(name):
    """Load backend/scrapers/<name>.py as scrapers.<name>, even if a stand-in is there."""
    full = f"scrapers.{name}"
    spec = importlib.util.spec_from_file_location(full, os.path.join(BACKEND, "scrapers", f"{name}.py"))
    module = importlib.util.module_from_spec(spec)
    saved = sys.modules.get(full)
    sys.modules[full] = module
    try:
        spec.loader.exec_module(module)
    finally:
        if saved is not None:
            sys.modules[full] = saved
    return module


@unittest.skipUnless(HAVE_DEPS, "needs beautifulsoup4 and requests")
class LocationLineTest(unittest.TestCase):
    def setUp(self):
        self.Base = _load_real("base_scraper").BaseScraper

    def test_with_location(self):
        w = self.Base.with_location
        self.assertEqual(w("The Commons 331", "Free pizza"), "Location: The Commons 331 — Free pizza")
        self.assertEqual(w("  Fine Arts\n Recital Hall ", ""), "Location: Fine Arts Recital Hall")
        self.assertEqual(w("", "Free pizza"), "Free pizza")
        self.assertEqual(w(None, None), "")


@unittest.skipUnless(HAVE_DEPS, "needs beautifulsoup4 and requests")
class EventbriteCardTest(unittest.TestCase):
    def setUp(self):
        from bs4 import BeautifulSoup
        self.soup = BeautifulSoup
        self.eb = _load_real("eventbrite_scraper")

    def card(self, *lines):
        html = "<section><a href='/e/x'><h3>Feast of the Seven Fishes Pairing Dinner</h3></a>"
        html += "".join(f"<p>{t}</p>" for t in lines) + "</section>"
        return self.soup(html, "html.parser").section

    def test_reads_date_venue_and_price(self):
        title = "Feast of the Seven Fishes Pairing Dinner"
        got = self.eb.EventbriteScraper.read_card(
            self.card("Almost full", "Thu, Dec 17 • 7:00 PM", "Stem &amp; Vine", "From $85.00", "1.2k followers"),
            title,
        )
        self.assertEqual(got, ("Thu, Dec 17 • 7:00 PM", "Stem & Vine", "From $85.00"))

    def test_missing_parts(self):
        read = self.eb.EventbriteScraper.read_card
        self.assertEqual(read(None, "x"), ("TBA", "", ""))
        self.assertEqual(read(self.card("Tomorrow at 6:00 PM", "Free"), "x"), ("Tomorrow at 6:00 PM", "", "Free"))
        self.assertEqual(read(self.card("Sat, Jan 10 • 1:00 PM", "Online event"), "x")[1], "")

    def test_paid_events_are_not_free_food(self):
        from utils.food_detector import FoodDetector
        describe = self.eb.EventbriteScraper.describe
        paid = describe("Feast of the Seven Fishes Pairing Dinner", "From $85.00")
        self.assertEqual(paid, "Feast of the Seven Fishes Pairing Dinner. Tickets from $85.00")
        self.assertFalse(FoodDetector().contains_food(paid))
        free = describe("Pizza and games night", "Free")
        self.assertTrue(FoodDetector().contains_food(free))
        self.assertEqual(describe("Talk", ""), "Talk")


@unittest.skipUnless(HAVE_DEPS, "needs beautifulsoup4 and requests")
class UMBCEventsICalTest(unittest.TestCase):
    """umbc.edu's REST API gives nothing, so its iCal export is read (backlog 20)."""

    # Shaped like https://umbc.edu/events/list/?ical=1 on Dec 20 2026.
    ICS = (
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"
        "BEGIN:VTIMEZONE\r\nTZID:America/New_York\r\nBEGIN:STANDARD\r\nDTSTART:20261101T060000\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n"
        "BEGIN:VEVENT\r\n"
        "DTSTART;TZID=America/New_York:20270106T140000\r\n"
        "DTEND;TZID=America/New_York:20270106T153000\r\n"
        "UID:176649-1799244000-1799249400@umbc.edu\r\n"
        "SUMMARY:Black and Gold Information Session and Campus Tour\r\n"
        "DESCRIPTION:Join us\\, then tour.\\nPizza provided\\; all welcome.\r\n"
        "URL:https://umbc.edu/event/black-and-gold-2027-01-06_14-00/\r\n"
        "LOCATION:Main Campus\\, 1000 Hilltop Circle\\, Baltimore\\, MD\\, 21250\\, United States\r\n"
        "END:VEVENT\r\n"
        "BEGIN:VEVENT\r\n"
        "DTSTART;VALUE=DATE:20270126\r\nDTEND;VALUE=DATE:20270127\r\n"
        "SUMMARY:Stan VanDerBeek: Machine Art\r\n"
        "URL:https://umbc.edu/event/machine-art/\r\n"
        "LOCATION:Albin O. Kuhn Library Gallery\r\n"
        "END:VEVENT\r\n"
        "BEGIN:VEVENT\r\n"
        "DTSTART;TZID=America/New_York:20270116T080000\r\n"
        "DTEND;TZID=America/New_York:20270116T170000\r\n"
        "SUMMARY:Call for Volunteers:2027 CNMS Science Olympiad\r\n"
        "DESCRIPTION:A long line that is fol\r\n ded onto two lines\r\n"
        "URL:https://umbc.edu/event/olympiad/\r\n"
        "LOCATION:University Center : ~Read Below~\r\n"
        "END:VEVENT\r\n"
        "BEGIN:VEVENT\r\n"
        "DTSTART:20270307T200000Z\r\n"
        "SUMMARY:The Rite of Spring\r\n"
        "URL:https://umbc.edu/event/rite/\r\n"
        "LOCATION:Earl and Darielle Linehan Concert Hall\\, Catonsville\\, MD\\, 21250\\, United States\r\n"
        "END:VEVENT\r\n"
        "BEGIN:VEVENT\r\n"
        "DTSTART;TZID=America/New_York:20270108T100000\r\n"
        "SUMMARY:No link here\r\n"
        "URL:javascript:alert(1)\r\n"
        "END:VEVENT\r\n"
        "END:VCALENDAR\r\n"
    )

    @classmethod
    def setUpClass(cls):
        cls.mod = _load_real("umbc_events_scraper")
        cls.U = cls.mod.UMBCEventsScraper

    def test_reads_times_places_and_text(self):
        events = self.U.parse_ical(self.ICS)
        self.assertEqual([e["link"].rsplit("/", 2)[-2] for e in events],
                         ["black-and-gold-2027-01-06_14-00", "machine-art", "olympiad", "rite"])
        tour, art, olympiad, rite = events
        self.assertEqual(tour["date"], "Jan 6, 2027 2:00 PM - 3:30 PM")
        self.assertEqual(tour["description"], "Location: UMBC Main Campus — Join us, then tour. Pizza provided; all welcome.")
        self.assertEqual(tour["source"], "UMBC Events")
        self.assertEqual(art["date"], "Jan 26, 2027")  # all day
        self.assertEqual(art["description"], "Location: Albin O. Kuhn Library Gallery")
        self.assertEqual(olympiad["date"], "Jan 16, 2027 8:00 AM - 5:00 PM")
        self.assertEqual(olympiad["description"], "Location: University Center — A long line that is folded onto two lines")
        # A UTC time is moved to Eastern time (3 PM EST).
        self.assertEqual(rite["date"], "Mar 7, 2027 3:00 PM")
        self.assertEqual(rite["description"], "Location: Earl and Darielle Linehan Concert Hall")

    def test_places(self):
        clean = self.U.clean_place
        self.assertEqual(clean("Hippodrome Theatre, 12 N Eutaw St, Baltimore, MD, 21201, United States"),
                         "Hippodrome Theatre, Baltimore, MD")
        self.assertEqual(clean("Library and Gallery, Albin O. Kuhn : 105"), "Library and Gallery, Albin O. Kuhn : 105")
        self.assertEqual(clean("Center for Art, Design, and Visual Culture (CADVC)"),
                         "Center for Art, Design, and Visual Culture (CADVC)")
        self.assertEqual(clean("1000 Hilltop Circle, Baltimore, MD, 21250"), "UMBC Main Campus")
        self.assertEqual(clean(""), "")

    def test_scrape_end_to_end_when_the_api_refuses(self):
        # Only requests.get is faked, so a missing step (like the API reader) fails here.
        import contextlib
        import io
        scraper = self.U()
        module = self.mod
        asked = []
        ics = self.ICS

        class Resp:
            def __init__(self, status, text=""):
                self.status_code, self.text = status, text

            def json(self):
                return {}

        def fake_get(url, **kwargs):
            asked.append(url)
            return Resp(200, ics) if "ical=1" in url else Resp(403)

        saved = module.requests.get
        module.requests.get = fake_get
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                events = scraper.scrape()
        finally:
            module.requests.get = saved
        self.assertEqual(asked, [self.U.API_URL, self.U.ICAL_URL])
        self.assertEqual(len(events), 4)

    def test_order_api_then_ical_then_html(self):
        import contextlib
        import io
        scraper = self.U()
        calls = []
        scraper._scrape_api = lambda: calls.append("api") or []
        scraper._scrape_ical = lambda: calls.append("ical") or [{"title": "From iCal"}]
        scraper._scrape_fallback_html = lambda: calls.append("html") or [{"title": "From HTML"}]
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(scraper.scrape(), [{"title": "From iCal"}])
        self.assertEqual(calls, ["api", "ical"])
        scraper._scrape_ical = lambda: calls.append("ical") or []
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(scraper.scrape(), [{"title": "From HTML"}])
        self.assertEqual(calls, ["api", "ical", "api", "ical", "html"])


@unittest.skipUnless(HAVE_DEPS, "needs beautifulsoup4 and requests")
class SBSTest(unittest.TestCase):
    """SBS's billing page now states the monthly due day in words, with no tables (backlog 22)."""

    # The page's own sentences (sbs.umbc.edu/billing/e-billing-schedule/).
    PAGE = ("<main><h1>E-Billing Schedule</h1><p>E-Bills are electronically sent on the first business day"
            " of each month and are due on the 20th of each month.</p><p>Late fees are assessed on the 25th"
            " of each month.</p><p>UMBC does not issue paper bills.</p></main>")

    @classmethod
    def setUpClass(cls):
        mod = _load_real("sbs_scraper")
        cls.S = mod.SBSScraper
        cls.ordinal = staticmethod(mod.ordinal)

    def scrape(self, page, today):
        from bs4 import BeautifulSoup
        from datetime import date
        sbs = self.S()
        sbs.get_soup = lambda url: BeautifulSoup(page, "html.parser")
        return sbs.scrape(today=date(*today))

    def test_monthly_due_dates_from_the_text(self):
        events = self.scrape(self.PAGE, (2026, 12, 20))
        self.assertEqual([(e["title"], e["date"]) for e in events], [
            ("E-Bill Due (December)", "Dec 20, 2026"),
            ("E-Bill Due (January)", "Jan 20, 2027"),
            ("E-Bill Due (February)", "Feb 20, 2027"),
        ])
        self.assertIn("due on the 20th", events[0]["description"])
        self.assertIn("Late fees are charged on the 25th (Dec 25)", events[0]["description"])
        self.assertEqual(events[0]["source"], "Student Business Services")

    def test_passed_due_day_starts_next_month(self):
        events = self.scrape(self.PAGE, (2026, 12, 21))
        self.assertEqual([e["date"] for e in events], ["Jan 20, 2027", "Feb 20, 2027", "Mar 20, 2027"])

    def test_tables_still_read_first(self):
        page = ("<h5>Spring</h5><table><tr><th>Sent</th><th>Term</th><th>Due</th><th>Late</th></tr>"
                "<tr><td>Jan 1</td><td>Spring</td><td>Jan 20, 2027</td><td>Jan 25, 2027</td></tr></table>" + self.PAGE)
        events = self.scrape(page, (2026, 12, 20))
        self.assertEqual([(e["title"], e["date"]) for e in events], [("E-Bill Due (Spring)", "Jan 20, 2027")])

    def test_nothing_when_the_sentence_is_gone(self):
        self.assertEqual(self.scrape("<p>Billing information</p>", (2026, 12, 20)), [])

    def test_ordinals(self):
        self.assertEqual([self.ordinal(n) for n in (1, 2, 3, 11, 12, 20, 21, 22, 25)],
                         ["1st", "2nd", "3rd", "11th", "12th", "20th", "21st", "22nd", "25th"])


@unittest.skipUnless(HAVE_DEPS, "needs beautifulsoup4 and requests")
class GradSchoolCalendarTest(unittest.TestCase):
    """The Graduate School's events pages are gone; its home page embeds a Google Calendar (backlog 19)."""

    CAL = "c_c01d56282d435f8ddb46ee6a16ccff8cb4a19145d16a55ac17416bb67a93b5ac@group.calendar.google.com"

    @classmethod
    def setUpClass(cls):
        cls.G = _load_real("gradschool_scraper").GradSchoolScraper

    def embed(self, *ids, tag="a"):
        import base64
        srcs = "&".join("src=" + base64.urlsafe_b64encode(i.encode()).decode().rstrip("=") for i in ids)
        url = f"https://calendar.google.com/calendar/embed?height=600&amp;ctz=America%2FNew_York&amp;{srcs}&amp;color=%23f4511e"
        attr = "src" if tag == "iframe" else "href"
        return f"<{tag} {attr}='{url}'>calendar</{tag}>"

    def soup(self, html):
        from bs4 import BeautifulSoup
        return BeautifulSoup(html, "html.parser")

    def test_ids_from_base64_and_plain_src(self):
        other = "umbc.gsa@gmail.com"
        page = self.embed(self.CAL, other) + "<iframe src='https://calendar.google.com/calendar/embed?src=plain%40umbc.edu'></iframe>"
        page += "<a href='https://evil.example/calendar/embed?src=x'>no</a>" + self.embed("not an id")
        self.assertEqual(self.G.calendar_ids(self.soup(page)), [self.CAL, other, "plain@umbc.edu"])

    def test_upcoming_events_from_the_public_feed(self):
        from datetime import date

        class Resp:
            status_code = 200
            text = (
                "BEGIN:VCALENDAR\r\nX-WR-TIMEZONE:America/New_York\r\n"
                "BEGIN:VEVENT\r\nDTSTART:20270115T170000Z\r\nDTEND:20270115T183000Z\r\n"
                "SUMMARY:Grad Writing Lunch\r\nLOCATION:The Commons\\, 329\r\n"
                "DESCRIPTION:<b>Lunch</b> provided.<br>Sign up first.\r\nUID:a1@google.com\r\nEND:VEVENT\r\n"
                "BEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20270120\r\nSUMMARY:Spring add/drop ends\r\nUID:a2@google.com\r\nEND:VEVENT\r\n"
                "BEGIN:VEVENT\r\nDTSTART:20240115T170000Z\r\nSUMMARY:Old event\r\nUID:a3@google.com\r\nEND:VEVENT\r\n"
                "BEGIN:VEVENT\r\nDTSTART:20270201T170000Z\r\nSUMMARY:Called off\r\nSTATUS:CANCELLED\r\nUID:a4@google.com\r\nEND:VEVENT\r\n"
                "BEGIN:VEVENT\r\nDTSTART:20271001T170000Z\r\nSUMMARY:Too far ahead\r\nUID:a5@google.com\r\nEND:VEVENT\r\n"
                "END:VCALENDAR\r\n"
            )

        g = self.G()
        asked = []
        g.session_get = lambda url: asked.append(url) or Resp()
        events = g.google_calendar_events(self.soup(self.embed(self.CAL)), "Graduate School",
                                          "https://gradschool.umbc.edu/", today=date(2026, 12, 20))
        self.assertEqual(asked, ["https://calendar.google.com/calendar/ical/" + self.CAL.replace("@", "%40") + "/public/basic.ics"])
        self.assertEqual([(e["title"], e["date"]) for e in events], [
            ("Grad Writing Lunch", "Jan 15, 2027 12:00 PM - 1:30 PM"),
            ("Spring add/drop ends", "Jan 20, 2027"),
        ])
        self.assertEqual(events[0]["description"], "Location: The Commons, 329 — Lunch provided. Sign up first.")
        self.assertEqual(events[0]["link"], "https://gradschool.umbc.edu/")
        self.assertEqual(events[1]["description"], "")

    def test_scrape_keeps_events_that_share_the_page_link(self):
        import contextlib
        import io
        g = self.G()
        g.get_soup = lambda url: self.soup("<p>home</p>")
        g.google_calendar_events = lambda soup, name, url: [
            {"title": t, "date": "Jan 15, 2027", "description": "", "link": url, "source": name}
            for t in ("One", "Two")] if "gradschool" in url else []
        with contextlib.redirect_stdout(io.StringIO()):
            events = g.scrape()
        self.assertEqual([e["title"] for e in events], ["One", "Two"])

    def test_private_calendar_is_logged_not_fatal(self):
        import contextlib
        import io

        class Resp:
            status_code = 404
            text = "Not Found"

        g = self.G()
        g.session_get = lambda url: Resp()
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            events = g.google_calendar_events(self.soup(self.embed(self.CAL)), "Graduate School", "https://gradschool.umbc.edu/")
        self.assertEqual(events, [])
        self.assertIn("HTTP 404", out.getvalue())


@unittest.skipUnless(HAVE_DEPS, "needs beautifulsoup4 and requests")
class MyUMBCListingTest(unittest.TestCase):
    """myUMBC's /events/free-food page: the title link sits in div.title, with no heading (backlog 22).

    Built from the Dec 20 scraper log ("div.title.first > div.content.last >
    div.event-item.content-item.first > div.events-listing") and the page's text.
    """

    PAGE = """<title>Free Food · Events · myUMBC</title><div class="events-listing content-listing custom-view">
    <div class="event-item content-item first"><div class="date"><span>Feb 8</span><span>5 PM</span></div>
    <div class="content last"><a class="paw" href="/login?u=x">0</a><div class="group"><a href="/groups/careers">Career Center</a></div>
    <div class="title first"><a href="https://my3.my.umbc.edu/groups/careers/events/161170">Graduate Student Networking Pop-Up</a></div>
    <div class="subtitle">with Alumni</div><div class="location">The Commons : 329</div><p>Meet alumni.</p></div></div>
    <div class="event-item content-item"><div class="date"><span>Mar 10</span><span>12 PM</span></div>
    <div class="content last"><div class="title first"><a href="https://my3.my.umbc.edu/groups/library/events/160257">Retrievers Research and Write</a></div></div></div>
    </div>"""

    def scrape(self, page):
        import contextlib
        import io
        from bs4 import BeautifulSoup
        m = _load_real("myumbc_scraper").MyUMBCScraper("https://my.umbc.edu/events/free-food")
        m.get_soup_authenticated = lambda url, wait_selector=None: BeautifulSoup(page, "html.parser")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            events = m.scrape()
        return events, out.getvalue()

    def test_titles_and_places(self):
        events, log = self.scrape(self.PAGE)
        self.assertEqual([e["title"] for e in events], ["Graduate Student Networking Pop-Up", "Retrievers Research and Write"])
        self.assertTrue(events[0]["description"].startswith("Location: The Commons : 329 — "))
        self.assertEqual(events[0]["date"], "Feb 8 5 PM")
        self.assertFalse(events[1]["description"].startswith("Location:"))
        self.assertEqual(log, "")

    def test_old_layout_with_a_heading(self):
        page = ("<div class='event-item'><h3>Pizza Social Night</h3><span>Feb 8</span>"
                "<a href='/groups/sga/events/100'>View More</a></div>")
        events, log = self.scrape(page)
        self.assertEqual([e["title"] for e in events], ["Pizza Social Night"])
        self.assertIn("no place in the event boxes", log)

    def test_says_why_when_nothing_found(self):
        events, log = self.scrape("<title>Login</title><ul><li><a href='/groups/x/events/5'>Thing</a></li></ul>")
        self.assertEqual(events, [])
        self.assertIn("1 event links, 1 outside an event box", log)


if __name__ == "__main__":
    unittest.main()


INDEX_HTML = """
<nav><a href="https://registrar.umbc.edu/">Welcome</a>
<a href="https://registrar.umbc.edu/calendars/final-exams/">Final Exams</a></nav>
<main>
<a href="https://registrar.umbc.edu/wp-content/uploads/sites/31/2026/06/Fall-26-UGRD-Academic-Calendar.pdf">Fall 2026 Undergraduate</a>
<a href="https://registrar.umbc.edu/wp-content/uploads/sites/31/2026/06/Fall-26-GRAD-Academic-Calendar.pdf">Fall 2026 Graduate</a>
<a href="https://registrar.umbc.edu/winter-academic-calendar/">Winter 2027</a>
<a href="https://registrar.umbc.edu/spring-undergraduate-academic-calendar/">Spring 2027 Undergraduate</a>
<a href="https://registrar.umbc.edu/spring-graduate-academic-calendar/">Spring 2027 Graduate</a>
<a href="/summer-academic-calendar">Summer 2027</a>
<a href="https://registrar.umbc.edu/future-academic-calendars/">Future</a>
<a href="https://registrar.umbc.edu/?p=1393">Archived</a>
<a href="https://registrar.umbc.edu/winter-academic-calendar/#dates">Winter again</a>
<a href="https://evil.example/winter-academic-calendar/">Look-alike</a>
<a href="https://registrar.umbc.edu/academic-calendar">This page</a>
</main>
"""

WINTER_HTML = """
<table>
<tr><th>Date</th><th>Event</th><th>Details</th></tr>
<tr><td>12/16/2026</td><td>Visiting Student Application Deadline</td><td>Last day for visiting students to apply</td></tr>
<tr><td>01/04/2027</td><td>Classes Begin</td><td>First day of winter session classes</td></tr>
</table>
"""


@unittest.skipUnless(HAVE_DEPS, "needs beautifulsoup4 and requests")
class RegistrarCalendarTest(unittest.TestCase):
    def setUp(self):
        from bs4 import BeautifulSoup
        self.soup = BeautifulSoup
        self.Registrar = _load_real("registrar_scraper").RegistrarScraper

    def test_links_from_index(self):
        links = self.Registrar.calendar_links(self.soup(INDEX_HTML, "html.parser"))
        self.assertEqual(links, [
            "https://registrar.umbc.edu/winter-academic-calendar/",
            "https://registrar.umbc.edu/spring-undergraduate-academic-calendar/",
            "https://registrar.umbc.edu/summer-academic-calendar/",
        ])

    def test_reads_found_pages(self):
        pages = {
            self.Registrar.INDEX_URL: INDEX_HTML,
            "https://registrar.umbc.edu/winter-academic-calendar/": WINTER_HTML,
        }
        asked = []

        def fake_get_soup(url):
            asked.append(url)
            if url not in pages:
                raise RuntimeError("404 Client Error")
            return self.soup(pages[url], "html.parser")

        r = self.Registrar()
        r.get_soup = fake_get_soup
        dates = r.scrape()
        self.assertEqual([d["title"] for d in dates], ["Visiting Student Application Deadline", "Classes Begin"])
        self.assertEqual(dates[1]["date"], "01/04/2027")
        self.assertEqual(dates[1]["link"], "https://registrar.umbc.edu/winter-academic-calendar/")
        self.assertNotIn("https://registrar.umbc.edu/fall-undergraduate-academic-calendar/", asked)

    def test_falls_back_when_index_fails(self):
        asked = []

        def fake_get_soup(url):
            asked.append(url)
            raise RuntimeError("timed out")

        r = self.Registrar()
        r.get_soup = fake_get_soup
        self.assertEqual(r.scrape(), [])
        self.assertEqual(asked[1:], self.Registrar.CALENDAR_URLS)


@unittest.skipUnless(HAVE_DEPS, "needs beautifulsoup4 and requests")
class NotFoundTest(unittest.TestCase):
    def setUp(self):
        self.Base = _load_real("base_scraper").BaseScraper

    def error(self, status):
        resp = requests.Response()
        resp.status_code = status
        return requests.HTTPError(f"{status} Client Error", response=resp)

    def test_only_404_counts(self):
        self.assertTrue(self.Base.is_not_found(self.error(404)))
        self.assertFalse(self.Base.is_not_found(self.error(500)))
        self.assertFalse(self.Base.is_not_found(requests.Timeout("slow")))
        self.assertFalse(self.Base.is_not_found(ValueError("x")))

    def test_list_ends_quietly_at_a_missing_page(self):
        import contextlib
        import io
        cl = _load_real("campuslife_scraper").CampusLifeScraper()
        calls = []

        def fake_get_soup(url):
            calls.append(url)
            if len(calls) == 1:
                return "page one"
            raise self.error(404)

        cl.get_soup = fake_get_soup
        cl._parse_page = lambda soup: [{"link": "https://campuslife.umbc.edu/events/event/1/", "title": "A"}]
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            events = cl.scrape()
        self.assertEqual(len(events), 1)
        self.assertEqual(len(calls), 2)
        self.assertEqual(out.getvalue(), "")


MEETUP_PAGE = """
<html><head>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Baltimore Coders"}</script>
<script type="application/ld+json">[{"@context":"https://schema.org","@type":"Event","name":"Hack night",
 "startDate":"2026-12-22T18:30:00-05:00",
 "location":{"@type":"Place","name":"Spark Baltimore",
  "address":{"@type":"PostalAddress","streetAddress":"8 Market Pl","addressLocality":"Baltimore","addressRegion":"MD"}}}]</script>
</head><body></body></html>
"""


@unittest.skipUnless(HAVE_DEPS, "needs beautifulsoup4 and requests")
class JsonLdPlaceTest(unittest.TestCase):
    def setUp(self):
        from bs4 import BeautifulSoup
        self.soup = BeautifulSoup
        self.Base = _load_real("base_scraper").BaseScraper

    def test_place_shapes(self):
        place = self.Base.jsonld_place
        self.assertEqual(place({"@type": "Place", "name": "Chesapeake Employers Insurance Arena",
                                "address": {"addressLocality": "Catonsville", "addressRegion": "MD"}}),
                         "Chesapeake Employers Insurance Arena, Catonsville, MD")
        self.assertEqual(place({"@type": "Place", "name": "UMBC Stadium, Catonsville",
                                "address": {"addressLocality": "Catonsville", "addressRegion": "MD"}}),
                         "UMBC Stadium, Catonsville")
        self.assertEqual(place({"@type": "VirtualLocation", "url": "https://zoom.us/j/1"}), "Online")
        self.assertEqual(place([{"@type": "Place"}, "  Agganis   Arena "]), "Agganis Arena")
        self.assertEqual(place({"@type": "Place", "address": "Boston, MA"}), "Boston, MA")
        self.assertEqual(place(None), "")
        self.assertEqual(place({}), "")

    def test_finds_events_in_any_script(self):
        events = self.Base.jsonld_events(self.soup(MEETUP_PAGE + "<script type='application/ld+json'>{bad</script>",
                                                   "html.parser"))
        self.assertEqual([e["name"] for e in events], ["Hack night"])
        graph = '{"@graph":[{"@type":"SportsEvent","name":"Game"},{"@type":"WebPage"}]}'
        found = self.Base.jsonld_events(self.soup(f"<script type='application/ld+json'>{graph}</script>", "html.parser"))
        self.assertEqual([e["name"] for e in found], ["Game"])

    def test_meetup_reads_the_event_page(self):
        meetup = _load_real("meetup_scraper").MeetupScraper
        self.assertEqual(meetup.place_from_soup(self.soup(MEETUP_PAGE, "html.parser")), "Spark Baltimore")
        self.assertEqual(meetup.place_from_soup(self.soup("<p>no data</p>", "html.parser")), "")
        m = meetup()
        asked = []
        m.get_soup = lambda url: asked.append(url) or self.soup(MEETUP_PAGE, "html.parser")
        self.assertEqual(m.place_from_page("https://evil.example/events/1"), "")
        self.assertEqual(m.place_from_page("https://www.meetup.com/baltimore-coders/events/123/"),
                         "Spark Baltimore")
        self.assertEqual(asked, ["https://www.meetup.com/baltimore-coders/events/123/"])

    def test_meetup_scrape_adds_places(self):
        meetup = _load_real("meetup_scraper").MeetupScraper
        search = """<div><h3>Hack night at Spark</h3>
          <a href="https://www.meetup.com/baltimore-coders/events/123/?eventOrigin=find">x</a>
          <time>Tue, Dec 22 · 6:30 PM EST</time></div>"""
        m = meetup()
        m.get_soup_js = lambda url, **kw: self.soup(search, "html.parser")
        m.get_soup = lambda url: self.soup(MEETUP_PAGE, "html.parser")
        events = m.scrape()
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["description"], "Location: Spark Baltimore — Hack night at Spark")
        self.assertEqual(events[0]["link"], "https://www.meetup.com/baltimore-coders/events/123/")

    def test_athletics_keeps_the_venue(self):
        ath = _load_real("athletics_scraper").AthleticsScraper()
        ld = ('{"@type":"SportsEvent","name":"Men\'s Basketball vs Towson","startDate":"2026-12-28T19:00:00",'
              '"location":{"@type":"Place","name":"Chesapeake Employers Insurance Arena",'
              '"address":{"addressLocality":"Catonsville","addressRegion":"MD"}}}')
        events = ath._parse_json_ld_events(self.soup(f"<script type='application/ld+json'>{ld}</script>", "html.parser"),
                                           ath.COMPOSITE_URL)
        self.assertEqual(events[0]["description"], "Location: Chesapeake Employers Insurance Arena, Catonsville, MD")


@unittest.skipUnless(HAVE_DEPS, "needs beautifulsoup4 and requests")
class EventbriteRetryTest(unittest.TestCase):
    def setUp(self):
        from bs4 import BeautifulSoup
        self.soup = BeautifulSoup
        self.Eb = _load_real("eventbrite_scraper").EventbriteScraper

    def run_with(self, pages):
        import contextlib
        import io
        eb = self.Eb()
        eb.RETRY_WAIT_SECONDS = 0
        calls = []

        def fake(url, **kw):
            calls.append(url)
            page = pages[min(len(calls), len(pages)) - 1]
            if isinstance(page, Exception):
                raise page
            return self.soup(page, "html.parser")

        eb.get_soup_js = fake
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            events = eb.scrape()
        return events, calls, out.getvalue()

    CARD = "<section><a href='/e/pizza-night-1'>Pizza night at UMBC</a><p>Sat, Jan 10 • 1:00 PM</p><p>UMBC</p><p>Free</p></section>"

    def test_second_try_after_empty_page(self):
        events, calls, log = self.run_with(["<title>Just a moment...</title><p>checking</p>", self.CARD])
        self.assertEqual(len(calls), 2)
        self.assertEqual(events[0]["link"], "https://www.eventbrite.com/e/pizza-night-1")
        self.assertIn("'Just a moment...'", log)

    def test_one_try_when_events_found(self):
        events, calls, _ = self.run_with([self.CARD])
        self.assertEqual((len(events), len(calls)), (1, 1))

    def test_gives_up_after_two(self):
        events, calls, log = self.run_with([RuntimeError("boom"), "<p>nothing</p>"])
        self.assertEqual((events, len(calls)), ([], 2))
        self.assertIn("try 1", log)
        self.assertIn("no title", log)


@unittest.skipUnless(HAVE_DEPS, "needs beautifulsoup4 and requests")
class UMBCEventsICalTest(unittest.TestCase):
    """umbc.edu's REST API gives nothing, so its iCal export is read (backlog 20)."""

    # Shaped like https://umbc.edu/events/list/?ical=1 on Dec 20 2026.
    ICS = (
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"
        "BEGIN:VTIMEZONE\r\nTZID:America/New_York\r\nBEGIN:STANDARD\r\nDTSTART:20261101T060000\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n"
        "BEGIN:VEVENT\r\n"
        "DTSTART;TZID=America/New_York:20270106T140000\r\n"
        "DTEND;TZID=America/New_York:20270106T153000\r\n"
        "UID:176649-1799244000-1799249400@umbc.edu\r\n"
        "SUMMARY:Black and Gold Information Session and Campus Tour\r\n"
        "DESCRIPTION:Join us\\, then tour.\\nPizza provided\\; all welcome.\r\n"
        "URL:https://umbc.edu/event/black-and-gold-2027-01-06_14-00/\r\n"
        "LOCATION:Main Campus\\, 1000 Hilltop Circle\\, Baltimore\\, MD\\, 21250\\, United States\r\n"
        "END:VEVENT\r\n"
        "BEGIN:VEVENT\r\n"
        "DTSTART;VALUE=DATE:20270126\r\nDTEND;VALUE=DATE:20270127\r\n"
        "SUMMARY:Stan VanDerBeek: Machine Art\r\n"
        "URL:https://umbc.edu/event/machine-art/\r\n"
        "LOCATION:Albin O. Kuhn Library Gallery\r\n"
        "END:VEVENT\r\n"
        "BEGIN:VEVENT\r\n"
        "DTSTART;TZID=America/New_York:20270116T080000\r\n"
        "DTEND;TZID=America/New_York:20270116T170000\r\n"
        "SUMMARY:Call for Volunteers:2027 CNMS Science Olympiad\r\n"
        "DESCRIPTION:A long line that is fol\r\n ded onto two lines\r\n"
        "URL:https://umbc.edu/event/olympiad/\r\n"
        "LOCATION:University Center : ~Read Below~\r\n"
        "END:VEVENT\r\n"
        "BEGIN:VEVENT\r\n"
        "DTSTART:20270307T200000Z\r\n"
        "SUMMARY:The Rite of Spring\r\n"
        "URL:https://umbc.edu/event/rite/\r\n"
        "LOCATION:Earl and Darielle Linehan Concert Hall\\, Catonsville\\, MD\\, 21250\\, United States\r\n"
        "END:VEVENT\r\n"
        "BEGIN:VEVENT\r\n"
        "DTSTART;TZID=America/New_York:20270108T100000\r\n"
        "SUMMARY:No link here\r\n"
        "URL:javascript:alert(1)\r\n"
        "END:VEVENT\r\n"
        "END:VCALENDAR\r\n"
    )

    @classmethod
    def setUpClass(cls):
        cls.mod = _load_real("umbc_events_scraper")
        cls.U = cls.mod.UMBCEventsScraper

    def test_reads_times_places_and_text(self):
        events = self.U.parse_ical(self.ICS)
        self.assertEqual([e["link"].rsplit("/", 2)[-2] for e in events],
                         ["black-and-gold-2027-01-06_14-00", "machine-art", "olympiad", "rite"])
        tour, art, olympiad, rite = events
        self.assertEqual(tour["date"], "Jan 6, 2027 2:00 PM - 3:30 PM")
        self.assertEqual(tour["description"], "Location: UMBC Main Campus — Join us, then tour. Pizza provided; all welcome.")
        self.assertEqual(tour["source"], "UMBC Events")
        self.assertEqual(art["date"], "Jan 26, 2027")  # all day
        self.assertEqual(art["description"], "Location: Albin O. Kuhn Library Gallery")
        self.assertEqual(olympiad["date"], "Jan 16, 2027 8:00 AM - 5:00 PM")
        self.assertEqual(olympiad["description"], "Location: University Center — A long line that is folded onto two lines")
        # A UTC time is moved to Eastern time (3 PM EST).
        self.assertEqual(rite["date"], "Mar 7, 2027 3:00 PM")
        self.assertEqual(rite["description"], "Location: Earl and Darielle Linehan Concert Hall")

    def test_places(self):
        clean = self.U.clean_place
        self.assertEqual(clean("Hippodrome Theatre, 12 N Eutaw St, Baltimore, MD, 21201, United States"),
                         "Hippodrome Theatre, Baltimore, MD")
        self.assertEqual(clean("Library and Gallery, Albin O. Kuhn : 105"), "Library and Gallery, Albin O. Kuhn : 105")
        self.assertEqual(clean("Center for Art, Design, and Visual Culture (CADVC)"),
                         "Center for Art, Design, and Visual Culture (CADVC)")
        self.assertEqual(clean("1000 Hilltop Circle, Baltimore, MD, 21250"), "UMBC Main Campus")
        self.assertEqual(clean(""), "")

    def test_scrape_end_to_end_when_the_api_refuses(self):
        # Only requests.get is faked, so a missing step (like the API reader) fails here.
        import contextlib
        import io
        scraper = self.U()
        module = self.mod
        asked = []
        ics = self.ICS

        class Resp:
            def __init__(self, status, text=""):
                self.status_code, self.text = status, text

            def json(self):
                return {}

        def fake_get(url, **kwargs):
            asked.append(url)
            return Resp(200, ics) if "ical=1" in url else Resp(403)

        saved = module.requests.get
        module.requests.get = fake_get
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                events = scraper.scrape()
        finally:
            module.requests.get = saved
        self.assertEqual(asked, [self.U.API_URL, self.U.ICAL_URL])
        self.assertEqual(len(events), 4)

    def test_order_api_then_ical_then_html(self):
        import contextlib
        import io
        scraper = self.U()
        calls = []
        scraper._scrape_api = lambda: calls.append("api") or []
        scraper._scrape_ical = lambda: calls.append("ical") or [{"title": "From iCal"}]
        scraper._scrape_fallback_html = lambda: calls.append("html") or [{"title": "From HTML"}]
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(scraper.scrape(), [{"title": "From iCal"}])
        self.assertEqual(calls, ["api", "ical"])
        scraper._scrape_ical = lambda: calls.append("ical") or []
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(scraper.scrape(), [{"title": "From HTML"}])
        self.assertEqual(calls, ["api", "ical", "api", "ical", "html"])


@unittest.skipUnless(HAVE_DEPS, "needs beautifulsoup4 and requests")
class SBSTest(unittest.TestCase):
    """SBS's billing page now states the monthly due day in words, with no tables (backlog 22)."""

    # The page's own sentences (sbs.umbc.edu/billing/e-billing-schedule/).
    PAGE = ("<main><h1>E-Billing Schedule</h1><p>E-Bills are electronically sent on the first business day"
            " of each month and are due on the 20th of each month.</p><p>Late fees are assessed on the 25th"
            " of each month.</p><p>UMBC does not issue paper bills.</p></main>")

    @classmethod
    def setUpClass(cls):
        mod = _load_real("sbs_scraper")
        cls.S = mod.SBSScraper
        cls.ordinal = staticmethod(mod.ordinal)

    def scrape(self, page, today):
        from bs4 import BeautifulSoup
        from datetime import date
        sbs = self.S()
        sbs.get_soup = lambda url: BeautifulSoup(page, "html.parser")
        return sbs.scrape(today=date(*today))

    def test_monthly_due_dates_from_the_text(self):
        events = self.scrape(self.PAGE, (2026, 12, 20))
        self.assertEqual([(e["title"], e["date"]) for e in events], [
            ("E-Bill Due (December)", "Dec 20, 2026"),
            ("E-Bill Due (January)", "Jan 20, 2027"),
            ("E-Bill Due (February)", "Feb 20, 2027"),
        ])
        self.assertIn("due on the 20th", events[0]["description"])
        self.assertIn("Late fees are charged on the 25th (Dec 25)", events[0]["description"])
        self.assertEqual(events[0]["source"], "Student Business Services")

    def test_passed_due_day_starts_next_month(self):
        events = self.scrape(self.PAGE, (2026, 12, 21))
        self.assertEqual([e["date"] for e in events], ["Jan 20, 2027", "Feb 20, 2027", "Mar 20, 2027"])

    def test_tables_still_read_first(self):
        page = ("<h5>Spring</h5><table><tr><th>Sent</th><th>Term</th><th>Due</th><th>Late</th></tr>"
                "<tr><td>Jan 1</td><td>Spring</td><td>Jan 20, 2027</td><td>Jan 25, 2027</td></tr></table>" + self.PAGE)
        events = self.scrape(page, (2026, 12, 20))
        self.assertEqual([(e["title"], e["date"]) for e in events], [("E-Bill Due (Spring)", "Jan 20, 2027")])

    def test_nothing_when_the_sentence_is_gone(self):
        self.assertEqual(self.scrape("<p>Billing information</p>", (2026, 12, 20)), [])

    def test_ordinals(self):
        self.assertEqual([self.ordinal(n) for n in (1, 2, 3, 11, 12, 20, 21, 22, 25)],
                         ["1st", "2nd", "3rd", "11th", "12th", "20th", "21st", "22nd", "25th"])


@unittest.skipUnless(HAVE_DEPS, "needs beautifulsoup4 and requests")
class GradSchoolCalendarTest(unittest.TestCase):
    """The Graduate School's events pages are gone; its home page embeds a Google Calendar (backlog 19)."""

    CAL = "c_c01d56282d435f8ddb46ee6a16ccff8cb4a19145d16a55ac17416bb67a93b5ac@group.calendar.google.com"

    @classmethod
    def setUpClass(cls):
        cls.G = _load_real("gradschool_scraper").GradSchoolScraper

    def embed(self, *ids, tag="a"):
        import base64
        srcs = "&".join("src=" + base64.urlsafe_b64encode(i.encode()).decode().rstrip("=") for i in ids)
        url = f"https://calendar.google.com/calendar/embed?height=600&amp;ctz=America%2FNew_York&amp;{srcs}&amp;color=%23f4511e"
        attr = "src" if tag == "iframe" else "href"
        return f"<{tag} {attr}='{url}'>calendar</{tag}>"

    def soup(self, html):
        from bs4 import BeautifulSoup
        return BeautifulSoup(html, "html.parser")

    def test_ids_from_base64_and_plain_src(self):
        other = "umbc.gsa@gmail.com"
        page = self.embed(self.CAL, other) + "<iframe src='https://calendar.google.com/calendar/embed?src=plain%40umbc.edu'></iframe>"
        page += "<a href='https://evil.example/calendar/embed?src=x'>no</a>" + self.embed("not an id")
        self.assertEqual(self.G.calendar_ids(self.soup(page)), [self.CAL, other, "plain@umbc.edu"])

    def test_upcoming_events_from_the_public_feed(self):
        from datetime import date

        class Resp:
            status_code = 200
            text = (
                "BEGIN:VCALENDAR\r\nX-WR-TIMEZONE:America/New_York\r\n"
                "BEGIN:VEVENT\r\nDTSTART:20270115T170000Z\r\nDTEND:20270115T183000Z\r\n"
                "SUMMARY:Grad Writing Lunch\r\nLOCATION:The Commons\\, 329\r\n"
                "DESCRIPTION:<b>Lunch</b> provided.<br>Sign up first.\r\nUID:a1@google.com\r\nEND:VEVENT\r\n"
                "BEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20270120\r\nSUMMARY:Spring add/drop ends\r\nUID:a2@google.com\r\nEND:VEVENT\r\n"
                "BEGIN:VEVENT\r\nDTSTART:20240115T170000Z\r\nSUMMARY:Old event\r\nUID:a3@google.com\r\nEND:VEVENT\r\n"
                "BEGIN:VEVENT\r\nDTSTART:20270201T170000Z\r\nSUMMARY:Called off\r\nSTATUS:CANCELLED\r\nUID:a4@google.com\r\nEND:VEVENT\r\n"
                "BEGIN:VEVENT\r\nDTSTART:20271001T170000Z\r\nSUMMARY:Too far ahead\r\nUID:a5@google.com\r\nEND:VEVENT\r\n"
                "END:VCALENDAR\r\n"
            )

        g = self.G()
        asked = []
        g.session_get = lambda url: asked.append(url) or Resp()
        events = g.google_calendar_events(self.soup(self.embed(self.CAL)), "Graduate School",
                                          "https://gradschool.umbc.edu/", today=date(2026, 12, 20))
        self.assertEqual(asked, ["https://calendar.google.com/calendar/ical/" + self.CAL.replace("@", "%40") + "/public/basic.ics"])
        self.assertEqual([(e["title"], e["date"]) for e in events], [
            ("Grad Writing Lunch", "Jan 15, 2027 12:00 PM - 1:30 PM"),
            ("Spring add/drop ends", "Jan 20, 2027"),
        ])
        self.assertEqual(events[0]["description"], "Location: The Commons, 329 — Lunch provided. Sign up first.")
        self.assertEqual(events[0]["link"], "https://gradschool.umbc.edu/")
        self.assertEqual(events[1]["description"], "")

    def test_scrape_keeps_events_that_share_the_page_link(self):
        import contextlib
        import io
        g = self.G()
        g.get_soup = lambda url: self.soup("<p>home</p>")
        g.google_calendar_events = lambda soup, name, url: [
            {"title": t, "date": "Jan 15, 2027", "description": "", "link": url, "source": name}
            for t in ("One", "Two")] if "gradschool" in url else []
        with contextlib.redirect_stdout(io.StringIO()):
            events = g.scrape()
        self.assertEqual([e["title"] for e in events], ["One", "Two"])

    def test_private_calendar_is_logged_not_fatal(self):
        import contextlib
        import io

        class Resp:
            status_code = 404
            text = "Not Found"

        g = self.G()
        g.session_get = lambda url: Resp()
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            events = g.google_calendar_events(self.soup(self.embed(self.CAL)), "Graduate School", "https://gradschool.umbc.edu/")
        self.assertEqual(events, [])
        self.assertIn("HTTP 404", out.getvalue())


@unittest.skipUnless(HAVE_DEPS, "needs beautifulsoup4 and requests")
class MyUMBCListingTest(unittest.TestCase):
    """myUMBC's /events/free-food page: the title link sits in div.title, with no heading (backlog 22).

    Built from the Dec 20 scraper log ("div.title.first > div.content.last >
    div.event-item.content-item.first > div.events-listing") and the page's text.
    """

    PAGE = """<title>Free Food · Events · myUMBC</title><div class="events-listing content-listing custom-view">
    <div class="event-item content-item first"><div class="date"><span>Feb 8</span><span>5 PM</span></div>
    <div class="content last"><a class="paw" href="/login?u=x">0</a><div class="group"><a href="/groups/careers">Career Center</a></div>
    <div class="title first"><a href="https://my3.my.umbc.edu/groups/careers/events/161170">Graduate Student Networking Pop-Up</a></div>
    <div class="subtitle">with Alumni</div><div class="location">The Commons : 329</div><p>Meet alumni.</p></div></div>
    <div class="event-item content-item"><div class="date"><span>Mar 10</span><span>12 PM</span></div>
    <div class="content last"><div class="title first"><a href="https://my3.my.umbc.edu/groups/library/events/160257">Retrievers Research and Write</a></div></div></div>
    </div>"""

    def scrape(self, page):
        import contextlib
        import io
        from bs4 import BeautifulSoup
        m = _load_real("myumbc_scraper").MyUMBCScraper("https://my.umbc.edu/events/free-food")
        m.get_soup_authenticated = lambda url, wait_selector=None: BeautifulSoup(page, "html.parser")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            events = m.scrape()
        return events, out.getvalue()

    def test_titles_and_places(self):
        events, log = self.scrape(self.PAGE)
        self.assertEqual([e["title"] for e in events], ["Graduate Student Networking Pop-Up", "Retrievers Research and Write"])
        self.assertTrue(events[0]["description"].startswith("Location: The Commons : 329 — "))
        self.assertEqual(events[0]["date"], "Feb 8 5 PM")
        self.assertFalse(events[1]["description"].startswith("Location:"))
        self.assertEqual(log, "")

    def test_old_layout_with_a_heading(self):
        page = ("<div class='event-item'><h3>Pizza Social Night</h3><span>Feb 8</span>"
                "<a href='/groups/sga/events/100'>View More</a></div>")
        events, log = self.scrape(page)
        self.assertEqual([e["title"] for e in events], ["Pizza Social Night"])
        self.assertIn("no place in the event boxes", log)

    def test_says_why_when_nothing_found(self):
        events, log = self.scrape("<title>Login</title><ul><li><a href='/groups/x/events/5'>Thing</a></li></ul>")
        self.assertEqual(events, [])
        self.assertIn("1 event links, 1 outside an event box", log)


if __name__ == "__main__":
    unittest.main()
