"""Scraper for seb.umbc.edu - Student Events Board (many events have free food)."""
from scrapers.base_scraper import LocalistListScraper


class SEBScraper(LocalistListScraper):
    """Scraper for Student Events Board at seb.umbc.edu."""

    BASE_URL = "https://seb.umbc.edu"
    EVENTS_URL = "https://seb.umbc.edu/events/"
    LINK_PATTERN = r"/events/event/\d+"
    SOURCE = "Student Events Board"
    LOG_NAME = "SEB"
    MAX_PAGES = 8
