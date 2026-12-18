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


if __name__ == "__main__":
    unittest.main()
