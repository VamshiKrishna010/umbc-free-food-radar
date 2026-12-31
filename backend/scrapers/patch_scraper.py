import re
from typing import List, Dict
from bs4 import BeautifulSoup
from .base_scraper import BaseScraper

# A card with no heading reads "<title> DEC 31 9:00 PM <venue>": the month is in
# capitals, as Patch prints its date badge.
_CARD_BADGE = re.compile(
    r"^(?P<title>.*?\S)\s+(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\s+\d{1,2}\b"
    r"(?:\s+(?P<time>\d{1,2}(?::\d{2})?\s*[AP]M)\b)?"
)


class PatchCalendarScraper(BaseScraper):
    @staticmethod
    def split_card(text: str):
        """A heading-less card's text as (title, time): "Gala DEC 31 9:00 PM Hilton"
        gives ("Gala", "9:00 PM"). Text with no date badge comes back whole."""
        m = _CARD_BADGE.match(text or "")
        if not m or len(m.group("title")) < 5:
            return text, ""
        return m.group("title"), m.group("time") or ""

    def __init__(self):
        super().__init__("https://patch.com/maryland/baltimore/calendar")

    @staticmethod
    def day_from_link(link: str) -> str:
        """The event's day from its link: /calendar/event/20261115/<id>/<slug> -> "2026-11-15".

        The calendar cards' dates weren't found (every Patch event was "TBA"), so
        they showed on every day and were never removed. The link always has the day.
        """
        m = re.search(r"/calendar/event/(\d{4})(\d{2})(\d{2})/", link or "")
        if not m:
            return ""
        year, month, day = (int(g) for g in m.groups())
        if not (1 <= month <= 12 and 1 <= day <= 31):
            return ""
        return f"{year:04d}-{month:02d}-{day:02d}"

    def scrape(self) -> List[Dict]:
        events = []
        try:
            soup = self.get_soup(self.base_url)
        except Exception as e:
            print(f"Patch fail: {e}")
            return events

        seen_links = set()
        # Events usually inside an article or specific div
        for a in soup.find_all("a", href=True):
            href = a["href"]
            if "/calendar/event/" not in href:
                continue
                
            # Filter for UMBC if reasonable, but the user asked for Patch for UMBC related events.
            # Local Baltimore events might pass, maybe too noisy. Will grab all for now.
            
            title_tag = a.find(["h2", "h3", "h4"])
            card_time = ""
            if title_tag:
                title = BaseScraper.text_of(title_tag)
            else:
                # The whole card is in the link: keep the title, not its date and venue.
                title, card_time = self.split_card(BaseScraper.text_of(a))
            
            if len(title) < 5 or href in seen_links:
                continue
                
            seen_links.add(href)
            
            date_text = "TBA"
            card = a.find_parent("article") or a.find_parent("div", class_=re.compile(r"event", re.I))
            if card:
                time_t = card.find("time")
                if time_t:
                    date_text = BaseScraper.text_of(time_t)
                else:
                    for p in card.find_all(["p", "span", "div"]):
                        t = BaseScraper.text_of(p)
                        if " at " in t or re.search(r'(Mon|Tue|Wed|Thu|Fri|Sat|Sun),', t):
                            date_text = t
                            break

            desc = title
            if card:
                p_tags = card.find_all("p")
                if p_tags:
                    desc = max([BaseScraper.text_of(p) for p in p_tags], key=len, default=title)

            clean_link = href if href.startswith("http") else f"https://patch.com{href}"
            if date_text == "TBA":
                link_day = self.day_from_link(clean_link)
                if link_day:
                    date_text = f"{link_day} {card_time}".strip()

            events.append({
                "title": title[:100],
                "link": clean_link,
                "date": date_text[:50],
                "description": desc[:500],
                "source": "Patch",
            })
            
        return events
