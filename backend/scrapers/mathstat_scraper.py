"""Scraper for mathstat.umbc.edu/events/ - Math & Statistics Department Events."""
from scrapers.base_scraper import LocalistListScraper


class MathStatScraper(LocalistListScraper):
    """Scraper for UMBC Math & Statistics Department colloquia and seminars."""

    BASE_URL = "https://mathstat.umbc.edu"
    EVENTS_URL = "https://mathstat.umbc.edu/events/"
    LINK_PATTERN = r"mathstat\.umbc\.edu/events/event/\d+|/events/event/\d+"
    SOURCE = "Math & Statistics Department"
    LOG_NAME = "Math/Stat events"
    MAX_PAGES = 5
    CONTAINER_TAGS = ("article", "div", "li")
    TITLE_MAX = 200
