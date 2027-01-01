import re
import time
from typing import List, Dict
from bs4 import BeautifulSoup
from .base_scraper import BaseScraper

# A card's date line: "Thu, Dec 17 • 7:00 PM", "Tomorrow at 6:00 PM", or, for
# an event in the coming week, the weekday alone ("Saturday • 9:00 PM", "Wed
# at 7 PM"). The weekday-alone kind wasn't read before Jan 1 2027, so such
# events were saved with no date and no venue (bugs 39 and 40).
DATE_RE = re.compile(
    r'\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,|\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\b'
    r'|\b(Today|Tonight|Tomorrow)\b'
    r'|^(Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri|Sat|Sun)(?:day|nesday|sday|rsday|urday)?\.?\s*(?:\u2022|\u00b7|at\b|\d)'
)
PRICE_RE = re.compile(r'^(Free|From\s+[$\u00a3\u20ac]\s*[\d.,]+|[$\u00a3\u20ac]\s*[\d.,]+)', re.I)
# Badges and counters on a card that are neither the date nor the venue.
NOT_VENUE_RE = re.compile(
    r'^(Sales end soon|Almost full|Going fast|Sold out|Just added|Promoted|Selling quickly|'
    r'Save this event|Share this event|Check ticket price|Online event|\d[\d,.]*k?\s+followers?)',
    re.I,
)

# Link text that is a button, not an event's name. Runs before Dec 27 2026
# saved the "Tickets" button of a card as a second event called "Tickets".
BUTTON_TEXT = re.compile(
    r'^\s*(?:(?:get|buy|find)\s+tickets?|tickets?|register|rsvp|sign\s*up|learn\s+more'
    r'|(?:view\s+)?details|save|share)\s*$', re.I)


class EventbriteScraper(BaseScraper):
    @staticmethod
    def read_card(card, title: str):
        """Date, venue and price from one search-result card.

        A card lists, as <p> lines: the date, then the venue (for example
        "Stem & Vine" or "UMBC"), then the price ("Free" or "From $85.00"),
        with badges like "Almost full" mixed in. Returns ("TBA", "", "") parts
        it can't find.
        """
        date_text, venue, price = "TBA", "", ""
        if card is None:
            return date_text, venue, price
        lines = [p.get_text(" ", strip=True) for p in card.find_all("p")]
        lines = [" ".join(t.split()) for t in lines if t and t.strip()]
        seen_date = False
        for text in lines:
            if text == title or NOT_VENUE_RE.match(text):
                continue
            if PRICE_RE.match(text):
                price = price or text
                continue
            if not seen_date and DATE_RE.search(text) and re.search(r'\d', text):
                date_text, seen_date = text, True
                continue
            if seen_date and not venue and len(text) <= 120:
                venue = text
        if venue.lower() == "online event":
            venue = "Online"
        return date_text, venue, price

    @staticmethod
    def describe(title: str, price: str) -> str:
        """The title, plus the price when the card shows one.

        "Tickets from $85.00" keeps paid dinners out of Free food (the food
        detector skips "tickets from $").
        """
        if not price:
            return title
        if price.lower().startswith("free"):
            return f"{title}. Free"
        amount = re.sub(r'^From\s+', '', price, flags=re.I)
        return f"{title}. Tickets from {amount}"

    def __init__(self):
        super().__init__("https://www.eventbrite.com/d/md--baltimore/umbc/")

    RETRY_WAIT_SECONDS = 20

    def scrape(self) -> List[Dict]:
        # Some runs get a page with no events (2 of the 3 runs after Dec 19
        # evening logged 0), so try once more before giving up, and say what
        # page came back so the log shows why.
        for attempt in (1, 2):
            try:
                soup = self.get_soup_js(self.base_url, wait_selector=".search-main-content", timeout=20000)
            except Exception as e:
                print(f"  Eventbrite fail (try {attempt}): {e}")
                soup = None
            events = self.parse(soup) if soup is not None else []
            if events:
                return events
            if soup is not None:
                title = soup.title.get_text(" ", strip=True)[:80] if soup.title else "no title"
                print(f"  Eventbrite: no events on try {attempt} (page title: {title!r})")
            if attempt == 1:
                time.sleep(self.RETRY_WAIT_SECONDS)
        return []

    @staticmethod
    def clean_link(href: str) -> str:
        """An event link without its tracking query, with Eventbrite's host."""
        link = str(href or "").split("?")[0].split("#")[0]
        if link and not link.startswith("http"):
            link = "https://www.eventbrite.com" + link
        return link

    @classmethod
    def jsonld_by_link(cls, soup) -> Dict[str, Dict]:
        """The page's JSON-LD events, by link: {link: {"date": ..., "place": ...}}.

        The search page lists its events in JSON-LD too, with an exact start
        and the venue, so a card whose date or venue can't be read still gets them.
        """
        found = {}
        for item in cls.jsonld_events(soup):
            link = cls.clean_link(item.get("url"))
            if "/e/" not in link or link in found:
                continue
            start = " ".join(str(item.get("startDate") or "").split())
            found[link] = {
                "date": start[:50],
                "place": cls.jsonld_place(item.get("location")),
            }
        return found

    def parse(self, soup) -> List[Dict]:
        events = []
        seen_links = set()
        from_jsonld = self.jsonld_by_link(soup)
        for a in soup.find_all("a", href=True):
            href = a["href"]
            if "/e/" not in href:
                continue

            # A card links to its event more than once (the title, the picture,
            # a "Tickets" button), with different tracking queries, so compare
            # links without the query.
            clean_link = self.clean_link(href)
            if clean_link in seen_links:
                continue

            title = BaseScraper.text_of(a)
            if len(title) < 5 or BUTTON_TEXT.match(title):
                # The picture or a button: the card's heading is the title.
                parent = a.find_parent("div")
                h3 = a.find(["h2", "h3"]) or (parent and parent.find(["h2", "h3"]))
                title = BaseScraper.text_of(h3) if h3 else ""

            if len(title) < 5 or BUTTON_TEXT.match(title):
                # Not marked as seen, so the card's title link can still be read.
                continue

            seen_links.add(clean_link)
            
            card = a.find_parent("section") or a.find_parent("div", class_=re.compile(r"event-card", re.I))
            date_text, venue, price = self.read_card(card, title)
            extra = from_jsonld.get(clean_link, {})
            if date_text == "TBA" and extra.get("date"):
                date_text = extra["date"]
            if not venue and extra.get("place"):
                venue = extra["place"]

            events.append({
                "title": title[:100],
                "link": clean_link,
                "date": date_text[:50],
                "description": self.with_location(venue, self.describe(title, price)),
                "source": "Eventbrite",
            })
            
        return events


