"""Reading the public Google Calendars that a page embeds (Graduate School, Library)."""
import base64
import re
from datetime import date, datetime, timedelta
from typing import Dict, List, Optional
from urllib.parse import parse_qs, quote, urlparse

from scrapers import ical

# An embed (".../calendar/embed?src=ID") or a subscribe link (".../calendar/u/0?cid=ID", ".../render?cid=ID").
GOOGLE_EMBED = re.compile(r"^https://calendar\.google\.com/calendar/[^?#]*\?")
# Any link to the Google Calendar host, for the log's embed count.
GOOGLE_CALENDAR_LINK = re.compile(r"^(?:https?:)?//calendar\.google\.com(?:[/?#]|$)", re.IGNORECASE)
# Shared calendars end in group., imported feeds in import. and room calendars
# in resource.calendar.google.com (the Library embeds all three kinds).
CALENDAR_ID = re.compile(r"^[A-Za-z0-9._%+-]+@(?:(?:group|import|resource)\.calendar\.google\.com|gmail\.com|umbc\.edu)$")


class GoogleCalendarMixin:
    """For a scraper (a BaseScraper) whose page embeds a Google Calendar."""

    DAYS_AHEAD = 120

    @staticmethod
    def calendar_ids(soup, unread: Optional[List[str]] = None) -> List[str]:
        """The calendar IDs in a page's Google Calendar embed (iframe or link).

        Each src= (or cid= on a subscribe link) is a calendar ID, or since 2023
        that ID in URL-safe base64.
        A src= that is neither is added to `unread`, for the log.
        """
        ids = []
        for tag in soup.find_all(["iframe", "a", "div"]):
            url = (tag.get("src") or tag.get("href") or tag.get("data-src") or "").strip()
            if not GOOGLE_EMBED.match(url):
                continue
            query = parse_qs(urlparse(url).query)
            srcs = query.get("src", []) + query.get("cid", [])
            if not srcs and unread is not None:
                unread.append(url.split("calendar.google.com", 1)[1])
            for src in srcs:
                cal = src.strip()
                if not CALENDAR_ID.match(cal):
                    try:
                        cal = base64.urlsafe_b64decode(cal + "=" * (-len(cal) % 4)).decode("utf-8")
                    except Exception:
                        cal = ""
                if CALENDAR_ID.match(cal):
                    if cal not in ids:
                        ids.append(cal)
                elif unread is not None and src.strip() not in unread:
                    unread.append(src.strip())
        return ids

    def google_calendar_events(self, soup, source_name: str, page_url: str,
                               today: Optional[date] = None) -> List[Dict]:
        """Upcoming events from each public Google Calendar the page embeds."""
        today = today or datetime.now(ical.LOCAL_TZ).date()
        events = []
        unread: List[str] = []
        ids = self.calendar_ids(soup, unread)
        embeds = sum(1 for t in soup.find_all(["iframe", "a", "div"])
                     if GOOGLE_CALENDAR_LINK.match((t.get("src") or t.get("href") or t.get("data-src") or "").strip()))
        total = repeating = 0
        newest = None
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
            repeating += resp.text.count("\nRRULE:")
            for stamp in re.findall(r"\nDTSTART[^:\n]*:(\d{8})", resp.text):
                newest = max(newest or stamp, stamp)
            events += ical.parse_ical(resp.text, source=source_name, default_link=page_url,
                                      since=today - timedelta(days=1),
                                      until=today + timedelta(days=self.DAYS_AHEAD))
        if embeds or ids:
            line = (f"  {source_name}: {len(ids)} Google calendars from {embeds} embeds, {total} events in them,"
                    f" {len(events)} in the next {self.DAYS_AHEAD} days")
            if total:
                line += f" ({repeating} repeating, latest first date {newest[:4]}-{newest[4:6]}-{newest[6:]})"
            if unread:
                # So the next fix doesn't need the page (it can't be read from the cloud box).
                line += f"; unread embed src: {', '.join(u[:80] for u in unread[:3])}"
            print(line)
        return events

    def session_get(self, url: str):
        import requests
        return requests.get(url, headers=self.headers, timeout=15)
