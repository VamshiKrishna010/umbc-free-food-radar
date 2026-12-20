"""Scraper for UMBC main featured events (umbc.edu/events).

Uses the official WordPress The Events Calendar REST API (https://umbc.edu/wp-json/tribe/events/v1/events).
When that gives nothing it reads the calendar's iCal export of the list view
(https://umbc.edu/events/list/?ical=1), which names each event's place and its
start and end time, and only then the HTML list view (https://umbc.edu/events/list/).
"""
import html
import re
from datetime import datetime
from typing import Dict, List
import requests
from bs4 import BeautifulSoup
from scrapers import ical
from scrapers.base_scraper import BaseScraper


class UMBCEventsScraper(BaseScraper):
    """Scraper for UMBC featured events (umbc.edu/events, events.umbc.edu)."""

    API_URL = "https://umbc.edu/wp-json/tribe/events/v1/events?per_page=50"
    ICAL_URL = "https://umbc.edu/events/list/?ical=1"
    FALLBACK_LIST_URL = "https://umbc.edu/events/list/"

    def __init__(self):
        super().__init__("https://umbc.edu/events/")

    def scrape(self) -> List[Dict]:
        """Scrape campus events from UMBC Events API with HTML fallback."""
        events = self._scrape_api()
        if not events:
            events = self._scrape_ical()
            if events:
                print("  [UMBC Events] REST API returned 0 events; read the iCal export instead")
        if not events:
            print("  [UMBC Events] REST API and iCal export returned 0 events; attempting HTML list view fallback...")
            events = self._scrape_fallback_html()
        return events

    # ---- iCal export ----------------------------------------------------

    def _scrape_ical(self) -> List[Dict]:
        try:
            resp = requests.get(self.ICAL_URL, headers=self.headers, timeout=12)
        except Exception as e:
            print(f"  [UMBC Events] iCal export request failed: {e}")
            return []
        if resp.status_code != 200 or "BEGIN:VCALENDAR" not in resp.text:
            return []
        return self.parse_ical(resp.text)

    # The shared iCal helpers, kept here under their old names for the tests.
    clean_place = staticmethod(ical.clean_place)
    ical_date_text = staticmethod(ical.date_text)

    @staticmethod
    def parse_ical(text: str) -> List[Dict]:
        return ical.parse_ical(text, source="UMBC Events")

    def _scrape_fallback_html(self) -> List[Dict]:
        events = []
        seen_links = set()
        try:
            soup = self.get_soup(self.FALLBACK_LIST_URL)
            for a in soup.find_all("a", href=True):
                href = a["href"]
                if "/event/" not in href:
                    continue
                link = href if href.startswith("http") else "https://umbc.edu" + href
                if link in seen_links:
                    continue
                seen_links.add(link)

                container = a.find_parent(["article", "div"], class_=lambda x: x and ("event" in str(x).lower() or "tribe" in str(x).lower()))
                if not container:
                    continue

                title_elem = container.select_one("h2, h3, .tribe-events-calendar-list__event-title")
                title = title_elem.get_text(strip=True) if title_elem else a.get_text(strip=True)
                title = html.unescape(title).replace("\ufffd", "—").strip()
                if not title or len(title) < 4:
                    continue

                date_elem = container.select_one("time, .tribe-events-calendar-list__event-datetime, .tribe-event-date-start")
                date_str = date_elem.get_text(strip=True) if date_elem else "TBA"

                desc_elem = container.select_one("p, .tribe-events-calendar-list__event-description")
                desc = desc_elem.get_text(strip=True) if desc_elem else ""

                events.append({
                    "title": title[:200],
                    "date": date_str or "TBA",
                    "description": desc[:500] if desc else "",
                    "link": link,
                    "source": "UMBC Events",
                })
        except Exception as e:
            print(f"  [UMBC Events] Fallback HTML scrape failed: {e}")

        return events
