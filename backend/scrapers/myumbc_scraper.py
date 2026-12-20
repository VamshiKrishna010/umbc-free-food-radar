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
        return True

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

                text_parts = container.get_text(separator='|', strip=True).split('|')

                title = ""
                date = ""
                description = ""

                # The listings on /events/<category> (free-food) put the title link in
                # div.title and have no heading, so the link's own text is the title there.
                title_box = a.find_parent(class_=lambda x: x and 'title' in x.lower())
                heading = container.find(['h3', 'h4', 'strong'])
                if title_box and container in title_box.parents and self._is_valid_title(a.get_text(strip=True)):
                    title = a.get_text(strip=True)
                elif heading:
                    title = heading.get_text(strip=True)
                elif len(text_parts) > 2:
                    title = text_parts[2]

                if not self._is_valid_title(title):
                    no_title += 1
                    continue

                if len(text_parts) > 0:
                    date = text_parts[0]
                    if len(text_parts) > 1 and ("AM" in text_parts[1] or "PM" in text_parts[1]):
                        date += " " + text_parts[1]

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
            title = soup.title.get_text(strip=True) if soup.title else "no title"
            print(f"  [myUMBC] {self.base_url}: page {title!r}, {links} event links,"
                  f" {no_box} outside an event box, {no_title} without a title; first link in: {first_box or 'none'}")
        elif events and not any(e['description'].startswith('Location:') for e in events):
            # No place found: show the first event box's parts, to find where myUMBC puts it.
            print(f"  [myUMBC] {self.base_url}: no place in the event boxes; first box: {first_parts!r}; tags: {first_kids}")
        return events
