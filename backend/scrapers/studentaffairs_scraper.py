"""Scraper for studentaffairs.umbc.edu/news-events/events/ - Division of Student Affairs."""
from scrapers.base_scraper import LocalistListScraper


class StudentAffairsScraper(LocalistListScraper):
    """Scraper for UMBC Division of Student Affairs events (mixers, orientations, cultural events)."""

    BASE_URL = "https://studentaffairs.umbc.edu"
    EVENTS_URL = "https://studentaffairs.umbc.edu/news-events/events/"
    LINK_PATTERN = r"/news-events/events/event/\d+"
    SOURCE = "Student Affairs"
    LOG_NAME = "Student Affairs"
    MAX_PAGES = 8
    CONTAINER_TAGS = ("article", "div", "li")
    TITLE_TAGS = ("h2", "h3", "h4")
