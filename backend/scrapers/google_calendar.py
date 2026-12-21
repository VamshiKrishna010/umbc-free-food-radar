"""Reading the public Google Calendars that a page embeds (Graduate School, Library)."""
import base64
import re
from datetime import date, datetime, timedelta
from typing import Dict, List, Optional
from urllib.parse import parse_qs, quote, urlparse

from scrapers import ical

GOOGLE_EMBED = re.compile(r"^https://calendar\.google\.com/calendar/(?:u/\d+/)?embed\?")
CALENDAR_ID = re.compile(r"^[A-Za-z0-9._%+-]+@(?:group\.calendar\.google\.com|gmail\.com|umbc\.edu)$")


class GoogleCalendarMixin:
    """For a scraper (a BaseScraper) whose page embeds a Google Calendar."""

    DAYS_AHEAD = 120

    @staticmethod
    def calendar_ids(soup) -> List[str]:
        """The calendar IDs in a page's Google Calendar embed (iframe or link).

        Each src= is a calendar ID, or since 2023 that ID in URL-safe base64.
        """
        ids = []
        for tag in soup.find_all(["iframe", "a"]):
            url = (tag.get("src") or tag.get("href") or "").strip()
            if not GOOGLE_EMBED.match(url):
                continue
            for src in parse_qs(urlparse(url).query).get("src", []):
                cal = src.strip()
                if not CALENDAR_ID.match(cal):
                    try:
                        cal = base64.urlsafe_b64decode(cal + "=" * (-len(cal) % 4)).decode("utf-8")
                    except Exception:
                        continue
                if CALENDAR_ID.match(cal) and cal not in ids:
                    ids.append(cal)
        return ids

    def google_calendar_events(self, soup, source_name: str, page_url: str,
                               today: Optional[date] = None) -> List[Dict]:
        """Upcoming events from each public Google Calendar the page embeds."""
        today = today or datetime.now(ical.LOCAL_TZ).date()
        events = []
        ids = self.calendar_ids(soup)
        embeds = sum(1 for t in soup.find_all(["iframe", "a"]) if "calendar.google.com" in (t.get("src") or t.get("href") or ""))
        total = 0
        for cal in ids:
            url = f"https://calendar.google.com/calendar/ical/{quote(cal)}/public/basic.ics"
            try:
                resp = self.session_get(url)
            except Exception as e:
                print(f"  {source_name} calendar: {e}")
                continue
            if resp.status_code != 200 or "BEGIN:VCALENDAR" not in resp.text:
                print(f"  {source_name} calendar: HTTP {resp.status_code} (not public?)")
                continue
            total += resp.text.count("BEGIN:VEVENT")
            events += ical.parse_ical(resp.text, source=source_name, default_link=page_url,
                                      since=today - timedelta(days=1),
                                      until=today + timedelta(days=self.DAYS_AHEAD))
        if embeds or ids:
            print(f"  {source_name}: {len(ids)} Google calendars from {embeds} embeds, {total} events in them,"
                  f" {len(events)} in the next {self.DAYS_AHEAD} days")
        return events

    def session_get(self, url: str):
        import requests
        return requests.get(url, headers=self.headers, timeout=15)
