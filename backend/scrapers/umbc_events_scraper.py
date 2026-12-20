"""Scraper for UMBC main featured events (umbc.edu/events).

Uses the official WordPress The Events Calendar REST API (https://umbc.edu/wp-json/tribe/events/v1/events).
When that gives nothing it reads the calendar's iCal export of the list view
(https://umbc.edu/events/list/?ical=1), which names each event's place and its
start and end time, and only then the HTML list view (https://umbc.edu/events/list/).
"""
import html
import re
from datetime import datetime, timezone
from typing import Dict, List, Optional
from zoneinfo import ZoneInfo
import requests
from bs4 import BeautifulSoup
from scrapers.base_scraper import BaseScraper


class UMBCEventsScraper(BaseScraper):
    """Scraper for UMBC featured events (umbc.edu/events, events.umbc.edu)."""

    API_URL = "https://umbc.edu/wp-json/tribe/events/v1/events?per_page=50"
    ICAL_URL = "https://umbc.edu/events/list/?ical=1"
    FALLBACK_LIST_URL = "https://umbc.edu/events/list/"
    LOCAL_TZ = ZoneInfo("America/New_York")
    # UMBC's own street address and zip, so on-campus places can drop them.
    CAMPUS_ADDRESS = re.compile(r"^(1000 hilltop (circle|cir\.?)|21250|baltimore|catonsville|md|maryland)$", re.I)
    COUNTRY = re.compile(r"^(united states( of america)?|usa|us)$", re.I)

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

    @staticmethod
    def _ical_unescape(value: str) -> str:
        """Undo iCalendar text escapes (\\n, \\, \\; \\\\)."""
        return re.sub(r"\\([nN,;\\])", lambda m: "\n" if m.group(1) in "nN" else m.group(1), value)

    @classmethod
    def _ical_time(cls, value: str, params: Dict[str, str]) -> Optional[datetime]:
        """A DTSTART/DTEND value as a local (America/New_York) datetime.

        Returns a date-only value as a datetime at midnight with all_day set by
        the caller from VALUE=DATE. None when the value can't be read.
        """
        value = value.strip()
        try:
            if params.get("VALUE", "").upper() == "DATE" or re.fullmatch(r"\d{8}", value):
                return datetime.strptime(value[:8], "%Y%m%d")
            if value.endswith("Z"):
                utc = datetime.strptime(value, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
                return utc.astimezone(cls.LOCAL_TZ).replace(tzinfo=None)
            local = datetime.strptime(value[:15], "%Y%m%dT%H%M%S")
            tzid = params.get("TZID")
            if tzid and tzid != "America/New_York":
                try:
                    return local.replace(tzinfo=ZoneInfo(tzid)).astimezone(cls.LOCAL_TZ).replace(tzinfo=None)
                except Exception:
                    pass
            return local
        except ValueError:
            return None

    @staticmethod
    def _clock(dt: datetime) -> str:
        return dt.strftime("%I:%M %p").lstrip("0")

    @classmethod
    def ical_date_text(cls, start: datetime, end: Optional[datetime], all_day: bool) -> str:
        """"Jan 6, 2027 2:00 PM - 3:30 PM", or "Jan 26, 2027" for an all-day event."""
        day = f"{start.strftime('%b')} {start.day}, {start.year}"
        if all_day:
            return day
        text = f"{day} {cls._clock(start)}"
        if end and end.date() == start.date() and end > start:
            text += f" - {cls._clock(end)}"
        return text

    @classmethod
    def clean_place(cls, location: str) -> str:
        """A short place from the feed's LOCATION.

        On-campus places drop UMBC's street, town, zip and country:
        "Main Campus, 1000 Hilltop Circle, Baltimore, MD, 21250, United States"
        becomes "UMBC Main Campus", "Earl and Darielle Linehan Concert Hall,
        Catonsville, MD, 21250" becomes "Earl and Darielle Linehan Concert Hall".
        Elsewhere the town and state stay ("Hippodrome Theatre, Baltimore, MD").
        Notes like "~Read Below~" are cut.
        """
        loc = " ".join((location or "").split())
        loc = re.sub(r"~[^~]*~", "", loc)
        loc = re.sub(r"\s*:\s*$", "", loc).strip(" ,:")
        if not loc:
            return ""
        parts = [p.strip() for p in loc.split(",") if p.strip()]
        parts = [p for p in parts if not cls.COUNTRY.match(p)]
        on_campus = any(re.fullmatch(r"21250|1000 hilltop (circle|cir\.?)", p, re.I) for p in parts)
        if on_campus:
            kept = [p for p in parts if not cls.CAMPUS_ADDRESS.match(p)]
            name = ", ".join(kept) or "UMBC Main Campus"
            return "UMBC Main Campus" if name.lower() == "main campus" else name
        # Off campus: drop the zip and a street line after the name, keep town and state.
        kept = [p for i, p in enumerate(parts) if not re.fullmatch(r"\d{5}(-\d{4})?", p)
                and not (i > 0 and re.match(r"\d+\s+\w", p))]
        return ", ".join(kept)[:120]

    @classmethod
    def parse_ical(cls, text: str) -> List[Dict]:
        """Events from an iCalendar file (The Events Calendar's export)."""
        unfolded = re.sub(r"\r?\n[ \t]", "", text).replace("\r\n", "\n")
        events = []
        seen_links = set()
        for block in re.findall(r"BEGIN:VEVENT\n(.*?)\nEND:VEVENT", unfolded, re.S):
            props: Dict[str, tuple] = {}
            for line in block.split("\n"):
                m = re.match(r"([A-Za-z-]+)((?:;[^:]*)?):(.*)", line)
                if not m:
                    continue
                name = m.group(1).upper()
                params = {}
                for param in filter(None, m.group(2).split(";")):
                    key, _, val = param.partition("=")
                    params[key.upper()] = val.strip('"')
                props.setdefault(name, (params, m.group(3)))
            title = " ".join(cls._ical_unescape(props.get("SUMMARY", ({}, ""))[1]).split())
            title = html.unescape(title).replace("\ufffd", "—").strip()
            link = props.get("URL", ({}, ""))[1].strip()
            if not title or len(title) < 3 or not link.startswith(("http://", "https://")):
                continue
            if link in seen_links:
                continue
            start_params, start_value = props.get("DTSTART", ({}, ""))
            start = cls._ical_time(start_value, start_params)
            if not start:
                continue
            all_day = start_params.get("VALUE", "").upper() == "DATE" or bool(re.fullmatch(r"\d{8}", start_value.strip()))
            end_params, end_value = props.get("DTEND", ({}, ""))
            end = cls._ical_time(end_value, end_params) if end_value else None
            place = cls.clean_place(cls._ical_unescape(props.get("LOCATION", ({}, ""))[1]))
            desc = " ".join(cls._ical_unescape(props.get("DESCRIPTION", ({}, ""))[1]).split())
            desc = html.unescape(desc).replace("\ufffd", "—").strip()
            full_desc = BaseScraper.with_location(place, desc[:420])
            seen_links.add(link)
            events.append({
                "title": title[:200],
                "date": cls.ical_date_text(start, end, all_day),
                "description": full_desc[:500],
                "link": link,
                "source": "UMBC Events",
            })
        return events

    def _scrape_api(self) -> List[Dict]:
        events = []
        seen_links = set()
        next_url = self.API_URL
        max_pages = 4  # Scrape up to 200 events

        for _ in range(max_pages):
            if not next_url:
                break
            try:
                resp = requests.get(next_url, headers=self.headers, timeout=12)
                if resp.status_code != 200:
                    break
                data = resp.json()
            except Exception as e:
                print(f"  [UMBC Events] API request failed ({next_url}): {e}")
                break

            items = data.get("events", [])
            if not items:
                break

            for item in items:
                link = (item.get("url") or "").strip()
                if not link or link in seen_links:
                    continue
                seen_links.add(link)

                # Clean Title
                raw_title = item.get("title") or ""
                clean_title = html.unescape(raw_title).replace("\ufffd", "—").strip()
                if not clean_title or len(clean_title) < 3:
                    continue

                # Format Date
                start_str = item.get("start_date") or ""
                date_str = start_str
                if start_str:
                    try:
                        dt = datetime.strptime(start_str, "%Y-%m-%d %H:%M:%S")
                        date_str = dt.strftime("%b %d, %Y %I:%M %p").replace(" 0", " ")
                    except Exception:
                        date_str = start_str

                # Extract Venue / Location
                venue_name = ""
                venue_data = item.get("venue")
                if isinstance(venue_data, dict):
                    venue_name = venue_data.get("venue") or ""

                # Extract Clean Description
                raw_desc = item.get("excerpt") or item.get("description") or ""
                desc_text = BeautifulSoup(raw_desc, "html.parser").get_text(separator=" ", strip=True)
                desc_text = html.unescape(desc_text).replace("\ufffd", "—").strip()

                full_desc = self.with_location(venue_name, desc_text)

                event = {
                    "title": clean_title[:200],
                    "date": date_str or "TBA",
                    "description": full_desc[:500] if full_desc else "",
                    "link": link,
                    "source": "UMBC Events",
                }
                events.append(event)

            next_url = data.get("next_rest_url")

        return events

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
