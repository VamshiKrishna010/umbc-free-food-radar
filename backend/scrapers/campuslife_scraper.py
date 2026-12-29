"""Scraper for campuslife.umbc.edu/events - RAC classes, student engagement."""
from scrapers.base_scraper import LocalistListScraper


class CampusLifeScraper(LocalistListScraper):
    """Scraper for campuslife.umbc.edu events (fitness, recreation, etc.)."""

    BASE_URL = "https://campuslife.umbc.edu"
    EVENTS_URL = "https://campuslife.umbc.edu/events/"
    LINK_PATTERN = r"/events/event/\d+"
    SOURCE = "Campus Life"
    LOG_NAME = "campuslife"
    MAX_PAGES = 10
