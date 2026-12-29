"""Scraper for UMBC Registrar academic calendars - important dates and deadlines."""
from scrapers.base_scraper import BaseScraper
from typing import List, Dict
import re
from bs4 import Comment, NavigableString
from urllib.parse import urljoin, urlparse


class RegistrarScraper(BaseScraper):
    """Scraper for UMBC Registrar academic calendars (registrar.umbc.edu)."""
    
    # The Registrar links each term's calendar from one index page, and the links change
    # every term (Fall 2026 moved to a PDF and its old page now 404s; Winter 2027 was new).
    # So read the links from the index, and only fall back to this list if it can't be read.
    INDEX_URL = "https://registrar.umbc.edu/academic-calendar"
    CALENDAR_URLS = [
        "https://registrar.umbc.edu/winter-academic-calendar/",
        "https://registrar.umbc.edu/spring-undergraduate-academic-calendar/",
        "https://registrar.umbc.edu/summer-academic-calendar/",
    ]

    def __init__(self):
        super().__init__(self.INDEX_URL)

    @staticmethod
    def calendar_links(soup) -> List[str]:
        """Term calendar pages linked from the index, in page order.

        Keeps registrar.umbc.edu pages named "...-academic-calendar" (undergraduate or
        all students). Leaves out graduate-only calendars, whose deadlines differ and would
        show next to the undergraduate ones with the same names, the multi-year "future"
        page, and PDFs, which this scraper can't read.
        """
        links: List[str] = []
        for a in soup.find_all("a", href=True):
            href = urljoin("https://registrar.umbc.edu/", a["href"].strip())
            parts = urlparse(href)
            if parts.scheme != "https" or parts.netloc != "registrar.umbc.edu":
                continue
            slug = parts.path.strip("/").lower()
            if "/" in slug or not slug.endswith("-academic-calendar"):
                continue
            if slug.startswith("future") or ("graduate" in slug and "undergraduate" not in slug):
                continue
            url = f"https://registrar.umbc.edu/{slug}/"
            if url not in links:
                links.append(url)
        return links

    @staticmethod
    def cell_lines(cell) -> List[str]:
        """A table cell's lines, split at <br>, with runs of spaces made one."""
        text = "".join(
            "\u2029" if getattr(node, "name", None) == "br"
            else (node if isinstance(node, NavigableString) and not isinstance(node, Comment) else "")
            for node in cell.descendants
        )
        return [line for line in (re.sub(r"\s+", " ", part).strip() for part in text.split("\u2029")) if line]

    def scrape(self) -> List[Dict]:
        """Scrape important dates from all registrar calendar pages."""
        all_dates = []
        seen = set()

        urls: List[str] = []
        try:
            urls = self.calendar_links(self.get_soup(self.INDEX_URL))
        except Exception as e:
            print(f"  [Registrar] couldn't read the calendar index ({e}); using the saved list")
        if not urls:
            urls = list(self.CALENDAR_URLS)

        for url in urls:
            try:
                soup = self.get_soup(url)
                events = self._parse_calendar_page(soup, url)
                for event in events:
                    key = f"{event['date']}|{event['title']}"
                    if key not in seen:
                        seen.add(key)
                        all_dates.append(event)
            except Exception as e:
                print(f"Error scraping registrar ({url}): {e}")

        return all_dates

    def _parse_calendar_page(self, soup, base_url: str) -> List[Dict]:
        """Parse a registrar calendar page - extracts table rows with Date, Event, Details."""
        events = []
        
        tables = soup.find_all('table')
        for table in tables:
            rows = table.find_all('tr')
            header = None
            date_col = 0
            event_col = 1
            details_col = 2
            
            for row in rows:
                cells = row.find_all(['th', 'td'])
                if not cells:
                    continue
                # A cell can hold several lines split by <br> ("First Day Of Classes<br>
                # Late Registration Begins"): each line is its own event, with the
                # details line beside it. Text pieces keep their spaces ("Registration
                # is", not "Registrationis" around a link).
                lines = [self.cell_lines(c) for c in cells]
                texts = [" ".join(parts) for parts in lines]
                
                if header is None and len(texts) >= 2:
                    lower_texts = [t.lower() for t in texts]
                    if 'event' in lower_texts:
                        event_col = lower_texts.index('event') if 'event' in lower_texts else 1
                        if 'details' in lower_texts:
                            details_col = lower_texts.index('details')
                        else:
                            details_col = min(event_col + 1, len(texts) - 1)
                        date_col = 0 if event_col > 0 else (1 if len(texts) > 3 else 0)
                        header = texts
                        continue
                
                if len(texts) >= 2:
                    date_str = texts[date_col] if date_col < len(texts) else texts[0]
                    event_col_actual = event_col if event_col < len(texts) else len(texts) - 2
                    details_col_actual = details_col if details_col < len(texts) else len(texts) - 1
                    title = texts[event_col_actual]
                    has_details = details_col_actual != event_col_actual and details_col_actual < len(texts)
                    details = texts[details_col_actual] if has_details else ''
                    if not re.match(r'^\d{1,2}/\d{1,2}/\d{2,4}$', date_str.strip()):
                        date_str = texts[0] if len(texts) > 2 else date_str
                    if date_str and title and not title.lower().startswith('date') and not title.lower().startswith('event'):
                        titles = lines[event_col_actual] or [title]
                        detail_lines = lines[details_col_actual] if has_details else []
                        for i, one_title in enumerate(titles):
                            # Details go line by line when there's one per event.
                            one_details = detail_lines[i] if len(detail_lines) == len(titles) else details
                            events.append({
                                'title': one_title,
                                'date': date_str,
                                'description': one_details,
                                'link': base_url,
                                'source': 'UMBC Registrar',
                            })
        
        if not events:
            list_items = soup.find_all(['li', 'p'])
            for li in list_items:
                text = li.get_text(strip=True)
                date_match = re.search(r'(\d{1,2}/\d{1,2}/\d{2,4})(?:\s*[–-]\s*(\d{1,2}/\d{1,2}/\d{2,4}))?\s*:\s*(.+)', text, re.I)
                if date_match:
                    start = date_match.group(1)
                    end = date_match.group(2)
                    rest = date_match.group(3)
                    date_str = f"{start} – {end}" if end else start
                    title_end = rest.find('.') if '.' in rest else len(rest)
                    title = rest[:title_end].strip()
                    events.append({
                        'title': title,
                        'date': date_str,
                        'description': rest,
                        'link': base_url,
                        'source': 'UMBC Registrar',
                    })
        
        return events
