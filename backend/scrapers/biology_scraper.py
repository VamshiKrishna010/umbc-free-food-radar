"""Scraper for biology.umbc.edu/seminars-events/ - Biology Department Seminars."""
from scrapers.base_scraper import LocalistListScraper


class BiologyScraper(LocalistListScraper):
    """Scraper for UMBC Biology Department seminars and events."""

    BASE_URL = "https://biology.umbc.edu"
    EVENTS_URL = "https://biology.umbc.edu/seminars-events/"
    LINK_PATTERN = r"/seminars-events/event/\d+"
    SOURCE = "Biology Department"
    LOG_NAME = "Biology seminars"
    MAX_PAGES = 5
    CONTAINER_TAGS = ("article", "div", "li")
    TITLE_MAX = 200
