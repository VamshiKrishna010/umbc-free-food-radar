import re
from scrapers.base_scraper import BaseScraper
from typing import List, Dict
from urllib.parse import urljoin

# Pseudo-event URL segments that are navigation/category pages, not real events
_SKIP_SEGMENTS = {'featured', 'weekend', 'today', 'upcoming', 'past', 'free-food'}

_JUNK_TITLES = {
    'no title', 'untitled', 'view more', 'featured events',
    'weekend', 'today', 'upcoming events', '',
}


# A card's time or day on its own, picked up as a title by mistake.
_WHEN_ONLY = re.compile(
    r'^(?:\d{1,2}(?::\d{2})?\s*(?:am|pm)(?:\s*[-\u2013]\s*\d{1,2}(?::\d{2})?\s*(?:am|pm))?'
    r'|today|tonight|tomorrow|trending|new|featured|weekend'
    r'|(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*\.?)$',
    re.I,
)
# Labels myUMBC puts on a card before the date.
_BADGES = {'trending', 'new', 'featured', 'featured events', 'weekend', 'free food', 'online'}
# A part that says when: a day word, a weekday, a month and day, or a slash date.
_DATE_PART = re.compile(
    r'^\s*(today|tonight|tomorrow|(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b)'
    r'|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b'
    r'|\b\d{1,2}/\d{1,2}(/\d{2,4})?\b',
    re.I,
)


# The event number in a myUMBC link: /events/161174 or /groups/careers/events/161174.
_EVENT_NUM = re.compile(r'/events/(\d+)')


class MyUMBCScraper(BaseScraper):
    """Scraper for the myUMBC Events calendar (https://my.umbc.edu/events)."""

    @staticmethod
    def _is_real_event_url(href: str) -> bool:
        """Return True only for links pointing to a specific numeric event ID."""
        parts = href.rstrip('/').split('/')
        last = parts[-1] if parts else ''
        if last.lower() in _SKIP_SEGMENTS:
            return False
        return bool(re.search(r'\d', last))

    @staticmethod
    def _is_valid_title(title: str) -> bool:
        stripped = title.strip().lower()
        if stripped in _JUNK_TITLES:
            return False
        if len(stripped) < 4:
            return False
        if re.match(r'^(mon|tue|wed|thu|fri|sat|sun),?\s', stripped):
            return False
        # The card's time or day ("3 PM", "Tomorrow", "Thu") is not a title.
        if _WHEN_ONLY.match(stripped):
            return False
        return True

    @staticmethod
    def _pick_date(parts: List[str]) -> str:
        """The date from a card's text parts, skipping badges like "Trending" or "New".

        Cards start with the day ("Today", "Thu", "Dec 3"), sometimes after a badge,
        and the time can be the next part. With no part that looks like a date, the
        first part that isn't a badge is kept, as before; "" if there is none.
        """
        def with_time(i: int) -> str:
            date = parts[i]
            if i + 1 < len(parts) and re.search(r'\b(am|pm)\b', parts[i + 1], re.I) and len(parts[i + 1]) <= 20:
                date += " " + parts[i + 1]
            return date

        first = None
        for i, part in enumerate(parts[:4]):
            if part.strip().lower() in _BADGES:
                continue
            if first is None:
                first = i
            if _DATE_PART.search(part):
                return with_time(i)
        return with_time(first) if first is not None else ""

    @staticmethod
    def _card_box(a, container):
        """The event's whole card, when the box found around its link holds only the link.

        Since about Dec 22 2026 the first box with "event" or "item" in its class
        around a link on /events holds just that link (the scraper's log says
        "tags: a"), so the day, time and place were missed: events were saved with
        their title as the date and no place. Then the card is the widest box
        around the link that holds no other event.
        """
        own = a.get_text(" ", strip=True)
        if container.get_text(" ", strip=True) != own:
            return container
        mine = _EVENT_NUM.search(a["href"])
        best = container
        box = container
        for _ in range(6):
            up = box.parent
            if up is None or up.name in ("body", "html", "[document]"):
                break
            ids = {m.group(1) for m in (_EVENT_NUM.search(x["href"]) for x in up.find_all("a", href=True)) if m}
            if mine and ids - {mine.group(1)}:
                break
            box = up
            if box.get_text(" ", strip=True) != own:
                best = box
        return best

    @staticmethod
    def _boxes(a) -> str:
        """The tag names and classes around a link, for the log: "li.event > ul.list"."""
        names = []
        for parent in a.parents:
            if parent.name in (None, "[document]", "html", "body"):
                break
            classes = ".".join(parent.get("class") or [])
            names.append(parent.name + (f".{classes}" if classes else ""))
            if len(names) == 4:
                break
        return " > ".join(names)[:200]

    def scrape(self) -> List[Dict]:
        events = []
        links = no_box = no_title = 0
        first_box = first_parts = first_kids = ""
        soup = None
        try:
            soup = self.get_soup_authenticated(self.base_url, wait_selector="a[href*='/events/']")

            for a in soup.find_all('a', href=True):
                href = a['href']
                if '/events/' not in href:
                    continue
                if not self._is_real_event_url(href):
                    continue
                links += 1
                if not first_box:
                    first_box = self._boxes(a)

                abs_link = urljoin("https://my.umbc.edu", href)

                if any(e['link'] == abs_link for e in events):
                    continue

                container = a.find_parent('div', class_=lambda x: x and ('event' in x.lower() or 'item' in x.lower()))
                if not container:
                    no_box += 1
                    continue

                container = self._card_box(a, container)
                text_parts = container.get_text(separator='|', strip=True).split('|')

                title = ""
                date = ""
                description = ""

                # The listings on /events/<category> (free-food) put the title link in
                # div.title and have no heading, so the link's own text is the title there.
                title_box = a.find_parent(class_=lambda x: x and 'title' in x.lower())
                heading = container.find(['h3', 'h4', 'strong'])
                if title_box and container in title_box.parents and self._is_valid_title(BaseScraper.text_of(a)):
                    title = BaseScraper.text_of(a)
                elif heading and self._is_valid_title(BaseScraper.text_of(heading)):
                    title = BaseScraper.text_of(heading)
                elif self._is_valid_title(BaseScraper.text_of(a)):
                    title = BaseScraper.text_of(a)
                elif heading:
                    title = BaseScraper.text_of(heading)
                elif len(text_parts) > 2:
                    title = text_parts[2]

                if not self._is_valid_title(title):
                    no_title += 1
                    continue

                date = self._pick_date(text_parts)

                raw_desc = " ".join(text_parts)
                description = re.sub(r'\s*(View More|Read More|See More)\s*', ' ', raw_desc, flags=re.IGNORECASE).strip()
                place_el = container.find(class_=lambda x: x and 'location' in x.lower())
                place = place_el.get_text(" ", strip=True).strip(" ·") if place_el else ""
                if place and len(place) <= 120:
                    description = self.with_location(place, description)
                if not first_parts:
                    first_parts = " | ".join(text_parts[:8])[:200]
                    first_kids = " ".join(
                        f"{c.name}.{'.'.join(c.get('class') or [])}" for c in container.find_all(True)[:12])[:300]

                event = {
                    'title': title,
                    'date': date,
                    'description': description,
                    'link': abs_link,
                    'source': 'myUMBC'
                }

                events.append(event)

        except Exception as e:
            print(f"Error scraping myUMBC ({self.base_url}): {e}")

        if not events and soup is not None:
            # Say why, so the next fix doesn't need the page (myUMBC can't be read from the cloud box).
            title = BaseScraper.text_of(soup.title) if soup.title else "no title"
            print(f"  [myUMBC] {self.base_url}: page {title!r}, {links} event links,"
                  f" {no_box} outside an event box, {no_title} without a title; first link in: {first_box or 'none'}")
        elif events and not any(e['description'].startswith('Location:') for e in events):
            # No place found: show the first event box's parts, to find where myUMBC puts it.
            print(f"  [myUMBC] {self.base_url}: no place in the event boxes; first box: {first_parts!r}; tags: {first_kids}")
        return events
