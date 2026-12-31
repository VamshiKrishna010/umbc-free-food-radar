import os
import re
import time
from pathlib import Path
from abc import ABC, abstractmethod
from typing import List, Dict, Optional
from urllib.parse import urlsplit
import requests
from bs4 import BeautifulSoup
from utils.food_detector import FoodDetector

# Spaces that text_of adds between pieces but the page didn't mean.
_SPACE_BEFORE = re.compile(r"\s+([,.;:!?%)\]}]|['\u2019]s\b)")
_SPACE_AFTER = re.compile(r"([(\[{$])\s+")
_ORDINAL = re.compile(r"(\d)\s+(st|nd|rd|th)\b")


class BaseScraper(ABC):
    """Abstract base class for all campus event scrapers."""

    @staticmethod
    def text_of(el) -> str:
        """An element's text with a space between its pieces.

        get_text(strip=True) joins the text of each tag with nothing between, so a
        card's "Gala", "DEC", "31" and "9:00 PM" came out as "GalaDEC319:00 PM".
        Here every piece is kept apart by one space, runs of spaces become one, and
        the spaces this would wrongly add before a comma, after "(" or "$", or
        inside "4th" and "UMBC's", are taken out again.
        """
        if el is None:
            return ""
        text = " ".join(el.get_text(" ", strip=True).split())
        text = _SPACE_BEFORE.sub(r"\1", text)
        text = _SPACE_AFTER.sub(r"\1", text)
        return _ORDINAL.sub(r"\1\2", text)
    
    def __init__(self, base_url: str):
        self.base_url = base_url
        self.detector = FoodDetector()
        self.headers = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
        }

    # (connect, read) seconds. Without a timeout one stuck site can hang the
    # whole scraper run until GitHub Actions kills it hours later.
    REQUEST_TIMEOUT = (10, 30)

    @staticmethod
    def is_not_found(error: Exception) -> bool:
        """True for a 404 from get_soup. A list's page 2+ answering 404 just means it ended."""
        response = getattr(error, "response", None)
        return isinstance(error, requests.HTTPError) and getattr(response, "status_code", None) == 404

    # The Localist scrapers fetch one detail page per event, back to back, from
    # the same UMBC site. Keep at least this many seconds between two requests to
    # one host, so a run doesn't hit a department's web server dozens of times a
    # second.
    MIN_SECONDS_PER_HOST = 0.5
    _last_request_at: Dict[str, float] = {}

    @classmethod
    def _wait_for_host(cls, url: str) -> None:
        host = urlsplit(url).netloc.lower()
        last = cls._last_request_at.get(host)
        if last is not None:
            gap = cls.MIN_SECONDS_PER_HOST - (time.monotonic() - last)
            if gap > 0:
                time.sleep(gap)
        cls._last_request_at[host] = time.monotonic()

    def get_soup(self, url: str) -> BeautifulSoup:
        """Fetches a page and returns a BeautifulSoup object."""
        self._wait_for_host(url)
        response = requests.get(url, headers=self.headers, timeout=self.REQUEST_TIMEOUT)
        response.raise_for_status()
        return BeautifulSoup(response.text, 'html.parser')

    def get_soup_js(self, url: str, wait_selector: str = "body", timeout: int = 15000) -> BeautifulSoup:
        """Fetches a JS-rendered page using Playwright and returns BeautifulSoup."""
        try:
            from playwright.sync_api import TimeoutError as PlaywrightTimeoutError, sync_playwright
        except ModuleNotFoundError:
            # Keep scrapers functional in environments without Playwright.
            return self.get_soup(url)

        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(headless=True)
                page = browser.new_page(user_agent=self.headers["User-Agent"])
                try:
                    page.goto(url, wait_until="domcontentloaded", timeout=timeout)
                    try:
                        page.wait_for_selector(wait_selector, timeout=timeout)
                    except PlaywrightTimeoutError:
                        # Some pages never expose stable selectors; keep best-effort HTML.
                        try:
                            page.wait_for_load_state("networkidle", timeout=timeout)
                        except PlaywrightTimeoutError:
                            pass
                    html = page.content()
                finally:
                    browser.close()
            return BeautifulSoup(html, "html.parser")
        except Exception:
            return self.get_soup(url)

    def get_soup_authenticated(
        self,
        url: str,
        wait_selector: str = "body",
        timeout: int = 30000,
        username: Optional[str] = None,
        password: Optional[str] = None,
    ) -> BeautifulSoup:
        """Fetches a page after logging in with myUMBC/Shibboleth credentials from env."""
        user = username or os.getenv("MYUMBC_USER", "").strip()
        pw = password or os.getenv("MYUMBC_PASS", "").strip()
        if not user or not pw:
            return self.get_soup_js(url, wait_selector, timeout)

        try:
            from playwright.sync_api import TimeoutError as PlaywrightTimeoutError, sync_playwright
        except ModuleNotFoundError:
            return self.get_soup(url)

        headed = os.getenv("MYUMBC_HEADED", "").lower() in ("1", "true", "yes")
        session_file = os.getenv("MYUMBC_SESSION_FILE", ".auth/myumbc_storage_state.json").strip()
        session_path = Path(session_file or ".auth/myumbc_storage_state.json")
        session_path.parent.mkdir(parents=True, exist_ok=True)
        auth_timeout = max(timeout, 120000)
        user_selector = 'input[name="j_username"], input#username, input[type="text"][name*="user"]'
        pass_selector = 'input[name="j_password"], input#password, input[type="password"]'
        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(headless=not headed)
                context_kwargs = {"user_agent": self.headers["User-Agent"]}
                if session_path.exists():
                    context_kwargs["storage_state"] = str(session_path)
                context = browser.new_context(**context_kwargs)
                page = context.new_page()
                try:
                    page.goto(url, wait_until="domcontentloaded", timeout=timeout)
                    try:
                        page.wait_for_load_state("networkidle", timeout=timeout)
                    except PlaywrightTimeoutError:
                        pass

                    # Shibboleth login form
                    user_input = page.query_selector(user_selector)
                    pw_input = page.query_selector(pass_selector)
                    if user_input and pw_input:
                        user_input.fill(user)
                        pw_input.fill(pw)
                        page.keyboard.press("Enter")
                        # Duo/MFA handoff can take longer than normal page loads.
                        try:
                            page.wait_for_load_state("networkidle", timeout=auth_timeout)
                        except PlaywrightTimeoutError:
                            pass

                    page.goto(url, wait_until="domcontentloaded", timeout=timeout)
                    try:
                        page.wait_for_selector(wait_selector, timeout=min(timeout, 10000))
                    except PlaywrightTimeoutError:
                        pass
                    # Persist cookies/session so next run reuses authenticated state.
                    context.storage_state(path=str(session_path))
                    html = page.content()
                finally:
                    context.close()
                    browser.close()
            return BeautifulSoup(html, "html.parser")
        except Exception as e:
            print(f"  [AUTH] Login failed, falling back to unauthenticated: {e}")
            return self.get_soup_js(url, wait_selector, timeout)

    @staticmethod
    def with_location(location: str, description: str) -> str:
        """Put the place in front of the description as "Location: <place> — ".

        The website reads that line as the event's location (the table has no
        location column), and shows the rest as the description.
        """
        location = " ".join((location or "").split())
        description = (description or "").strip()
        if not location:
            return description
        if description:
            return f"Location: {location} — {description}"
        return f"Location: {location}"

    @staticmethod
    def jsonld_place(location) -> str:
        """A readable place from a schema.org Event's "location" field.

        Handles a plain string, a Place ({"name", "address"}), a VirtualLocation
        ("Online") and a list of those (the first one with a name wins). Adds the
        town when the name doesn't already say it, so an away game reads
        "Agganis Arena, Boston, MA". Returns "" when there is no place.
        """
        if isinstance(location, list):
            for item in location:
                place = BaseScraper.jsonld_place(item)
                if place:
                    return place
            return ""
        if isinstance(location, str):
            return " ".join(location.split())[:120]
        if not isinstance(location, dict):
            return ""
        kind = location.get("@type", "")
        kinds = kind if isinstance(kind, list) else [kind]
        if "VirtualLocation" in kinds:
            return "Online"
        name = " ".join(str(location.get("name") or "").split())
        address = location.get("address")
        town = ""
        if isinstance(address, dict):
            parts = [str(address.get(k) or "").strip() for k in ("addressLocality", "addressRegion")]
            town = ", ".join(p for p in parts if p)
        elif isinstance(address, str):
            town = " ".join(address.split())
        if not name:
            return town[:120]
        if town and town.split(",")[0].lower() not in name.lower():
            return f"{name}, {town}"[:120]
        return name[:120]

    @staticmethod
    def jsonld_events(soup) -> List[Dict]:
        """Every schema.org Event (or SportsEvent etc.) object in the page's JSON-LD."""
        import json
        found = []
        for script in soup.find_all("script", attrs={"type": "application/ld+json"}):
            raw = (script.string or script.get_text() or "").strip()
            if not raw:
                continue
            try:
                data = json.loads(raw)
            except ValueError:
                continue
            stack = [data]
            while stack:
                item = stack.pop()
                if isinstance(item, list):
                    stack.extend(reversed(item))
                    continue
                if not isinstance(item, dict):
                    continue
                for key in ("@graph", "itemListElement", "item", "events", "subEvents"):
                    if isinstance(item.get(key), (list, dict)):
                        stack.append(item[key])
                kind = item.get("@type", "")
                kinds = kind if isinstance(kind, list) else [kind]
                if any(isinstance(k, str) and k.endswith("Event") for k in kinds):
                    found.append(item)
        return found

    def scrape_localist_detail(self, link: str, fallback_title: str = "", source: str = "") -> Dict:
        """Fetch a UMBC Localist event detail page and extract date/time/location/description.

        All UMBC Localist sites (SEB, Campus Life, Student Affairs, Math/Stat, Biology, etc.)
        share the same detail-page markup: <p class="event-details-header"> label followed by <p> value.
        """
        result = {"title": fallback_title, "date": "TBA", "description": "", "link": link, "source": source}
        try:
            soup = self.get_soup(link)
        except Exception:
            return result

        heading = soup.find("h1", class_="event-title") or soup.find("h1")
        if heading:
            result["title"] = BaseScraper.text_of(heading) or fallback_title

        date_text = ""
        location = ""
        description = ""

        for hdr in soup.find_all("p", class_="event-details-header"):
            label = BaseScraper.text_of(hdr).lower()
            value_p = hdr.find_next_sibling("p")
            if not value_p:
                continue
            value = value_p.get_text(separator=" ", strip=True)
            if "date" in label or "time" in label:
                date_text = value
            elif "location" in label:
                location = value
            elif "description" in label:
                description = value[:500]

        if not description:
            info = soup.find("div", class_="event-info")
            if info:
                description = info.get_text(separator=" ", strip=True)[:500]

        description = self.with_location(location, description)

        result["date"] = date_text or "TBA"
        result["description"] = description
        return result

    @abstractmethod
    def scrape(self) -> List[Dict]:
        """Scrapes events from the source and returns a list of event objects."""
        return []

    def filter_food_events(self, events: List[Dict]) -> List[Dict]:
        """Filters a list of events down to those likely to have free food."""
        food_events = []
        for event in events:
            # Check title and description
            all_text = f"{event.get('title', '')} {event.get('description', '')}"
            if self.detector.contains_food(all_text):
                event['food_keyword'] = self.detector.get_matched_item(all_text)
                food_events.append(event)
        return food_events


class LocalistListScraper(BaseScraper):
    """A UMBC Localist (WordPress) site's paged event list, with each event's
    detail page read by scrape_localist_detail.

    SEB, Campus Life, Student Affairs, Biology and Math/Stat all list events the
    same way: /events/, /events/page/2/, ... with links to /events/event/<id>.
    A subclass only names its list, its link pattern and its source.
    """

    BASE_URL = ""
    EVENTS_URL = ""
    LINK_PATTERN = r"/events/event/\d+"
    SOURCE = ""
    LOG_NAME = ""
    MAX_PAGES = 8
    CONTAINER_TAGS = ("article", "div")
    TITLE_TAGS = ("h2", "h3")
    TITLE_MAX = 100

    def __init__(self):
        super().__init__(self.EVENTS_URL)
        self._seen: set = set()

    def scrape(self) -> List[Dict]:
        """Every listed event, page by page, until a page lists none or is missing."""
        all_events = []
        self._seen = set()
        for page in range(1, self.MAX_PAGES + 1):
            url = self.EVENTS_URL if page == 1 else f"{self.EVENTS_URL}page/{page}/"
            try:
                events = self._parse_page(self.get_soup(url))
            except Exception as e:
                if page > 1 and self.is_not_found(e):
                    break  # past the last page
                print(f"Error scraping {self.LOG_NAME} page {page}: {e}")
                break
            if not events:
                break
            for ev in events:
                self._seen.add(ev["link"])
            all_events.extend(events)
        return all_events

    def _collect_links(self, soup) -> List[tuple]:
        """(link, title) for each event on a list page, once each."""
        results = []
        seen_links = set()
        for a in soup.find_all("a", href=re.compile(self.LINK_PATTERN)):
            href = a.get("href", "")
            link = href if href.startswith("http") else self.BASE_URL + href
            if link in seen_links:
                continue
            seen_links.add(link)
            container = a.find_parent(list(self.CONTAINER_TAGS))
            title_el = container.find(list(self.TITLE_TAGS)) if container else None
            title = BaseScraper.text_of(title_el) if title_el else BaseScraper.text_of(a)[:self.TITLE_MAX]
            if title and len(title) >= 2:
                results.append((link, title))
        return results

    def _parse_page(self, soup) -> List[Dict]:
        """The page's events with their details. An event an earlier page already
        listed is skipped before its detail page is fetched."""
        return [
            self.scrape_localist_detail(link, title, source=self.SOURCE)
            for link, title in self._collect_links(soup)
            if link not in self._seen
        ]
