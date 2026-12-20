"""Scraper for gradschool.umbc.edu and gsa.umbc.edu - Graduate School and GSA events."""
import base64
import re
from datetime import date, datetime, timedelta
from typing import Dict, List, Optional
from urllib.parse import parse_qs, quote, urlparse

from scrapers import ical
from scrapers.base_scraper import BaseScraper

GOOGLE_EMBED = re.compile(r"^https://calendar\.google\.com/calendar/(?:u/\d+/)?embed\?")
CALENDAR_ID = re.compile(r"^[A-Za-z0-9._%+-]+@(?:group\.calendar\.google\.com|gmail\.com|umbc\.edu)$")


class GradSchoolScraper(BaseScraper):
    """
    Scraper for UMBC Graduate School and Graduate Student Association (GSA) events.
    Tries multiple URL patterns since dedicated /events pages may not exist.
    """

    SOURCES = [
        {
            # /news-events/ and /events/ are gone (404 since Dec 2026); the home
            # page embeds a Google Calendar, "Graduate Student Events & Important Dates".
            "urls": [
                "https://gradschool.umbc.edu/",
            ],
            "base": "https://gradschool.umbc.edu",
            "name": "Graduate School",
            "link_pattern": r"gradschool\.umbc\.edu/(?:events?|news)",
        },
        {
            "urls": [
                "https://gsa.umbc.edu/events/",
                "https://gsa.umbc.edu/",
            ],
            "base": "https://gsa.umbc.edu",
            "name": "Graduate Student Association",
            "link_pattern": r"gsa\.umbc\.edu/events?",
        },
    ]

    def __init__(self):
        super().__init__("https://gradschool.umbc.edu")

    def scrape(self) -> List[Dict]:
        all_events = []
        seen = set()

        for source in self.SOURCES:
            fetched = False
            for url in source["urls"]:
                try:
                    soup = self.get_soup(url)
                    events = self._parse_page(soup, source, url) + self.google_calendar_events(soup, source["name"], url)
                    for ev in events:
                        # Calendar events share the page's link, so the title and date count too.
                        key = (ev["link"], ev["title"], ev["date"])
                        if key not in seen:
                            seen.add(key)
                            all_events.append(ev)
                    fetched = True
                    break  # stop trying URLs once one succeeds
                except Exception as e:
                    print(f"  {source['name']} ({url}): {e}")

            if not fetched:
                print(f"  Could not fetch any URL for {source['name']}")

        return all_events

    # ---- Embedded Google Calendars ---------------------------------------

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

    def _parse_page(self, soup, source: dict, page_url: str) -> List[Dict]:
        events = []
        seen_titles = set()
        seen_links = set()
        localist_re = re.compile(r"/events?/event/\d+")

        # Strategy 1: source-specific event links
        for a in soup.find_all("a", href=re.compile(source["link_pattern"])):
            href = a.get("href", "")
            link = href if href.startswith("http") else source["base"] + href
            if link in seen_links:
                continue
            title = a.get_text(strip=True)[:200]
            if not title or len(title) < 4 or title in seen_titles:
                continue
            if title.lower() in ("read more", "learn more", "more", "here", "events"):
                continue
            seen_titles.add(title)
            seen_links.add(link)

            container = a.find_parent(["article", "div", "li", "section"])
            title_el = container.find(["h2", "h3"]) if container else None
            title = title_el.get_text(strip=True) if title_el else title

            if localist_re.search(link):
                ev = self.scrape_localist_detail(link, title, source=source["name"])
                events.append(ev)
            else:
                desc_el = container.find("p") if container else None
                desc = desc_el.get_text(strip=True)[:400] if desc_el else ""
                date_text = self._extract_date(container) if container else ""
                events.append({
                    "title": title,
                    "date": date_text or "TBA",
                    "description": desc,
                    "link": link,
                    "source": source["name"],
                })

        # Strategy 2: Localist-style /events/event/ID links (fallback when Strategy 1 finds nothing)
        if not events:
            for a in soup.find_all("a", href=re.compile(r"/events?/event/\d+")):
                href = a.get("href", "")
                link = href if href.startswith("http") else source["base"] + href
                if link in seen_links:
                    continue
                seen_links.add(link)

                container = a.find_parent(["article", "div", "li"])
                title_el = container.find(["h2", "h3"]) if container else None
                title = title_el.get_text(strip=True) if title_el else a.get_text(strip=True)[:200]
                if not title or len(title) < 2:
                    continue

                ev = self.scrape_localist_detail(link, title, source=source["name"])
                events.append(ev)

        return events

    def _extract_date(self, container) -> str:
        if not container:
            return ""
        for node in container.find_all(string=True):
            t = str(node).strip()
            if re.search(r"(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\w*\s+\d{1,2}", t, re.I):
                return t[:100]
            if re.search(r"\d{1,2}/\d{1,2}/\d{2,4}", t):
                return t[:100]
        return ""
