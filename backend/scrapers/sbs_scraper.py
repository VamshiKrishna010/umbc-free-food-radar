"""Scraper for SBS billing deadlines - important dates for students."""
import re
from datetime import date, datetime
from typing import Dict, List, Optional
from zoneinfo import ZoneInfo

from scrapers.base_scraper import BaseScraper

ORDINAL = r"(\d{1,2})(?:st|nd|rd|th)?"


def ordinal(n: int) -> str:
    """1st, 2nd, 3rd, 4th ... 11th, 12th, 13th ... 21st, 22nd, 23rd."""
    if 10 <= n % 100 <= 20:
        return f"{n}th"
    return f"{n}{ {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th') }"


class SBSScraper(BaseScraper):
    """Scraper for Student Business Services billing schedule (sbs.umbc.edu).

    The page used to list each term's due dates in tables. Since fall 2026 it
    says the rule in words instead ("E-Bills ... are due on the 20th of each
    month", "Late fees are assessed on the 25th of each month"), so when there
    are no tables the scraper writes that due date for this month (if it hasn't
    passed) and the next ones.
    """

    URL = "https://sbs.umbc.edu/billing/e-billing-schedule/"
    MONTHS_AHEAD = 3

    def __init__(self):
        super().__init__(self.URL)

    def scrape(self, today: Optional[date] = None) -> List[Dict]:
        """Scrape e-billing due dates and late fee dates as important dates."""
        try:
            soup = self.get_soup(self.URL)
        except Exception as e:
            print(f"Error scraping SBS: {e}")
            return []
        events = self.from_tables(soup)
        if not events:
            events = self.from_text(soup.get_text(" ", strip=True), today)
        return events

    def from_tables(self, soup) -> List[Dict]:
        """The old layout: a heading per term, then a table of dates."""
        events = []
        seen_keys = set()
        current_term = "Term"
        for tag in soup.find_all(["h4", "h5", "h6", "table"]):
            if tag.name in ("h4", "h5", "h6"):
                text = tag.get_text(strip=True)
                if text in ("Fall", "Winter", "Spring", "Summer"):
                    current_term = text
                continue
            rows = tag.find_all("tr")
            for row in rows[1:]:
                cells = row.find_all(["th", "td"])
                if len(cells) < 3:
                    continue
                texts = [c.get_text(strip=True) for c in cells]
                due_date = texts[2] if len(texts) > 2 else texts[0]
                late_date = texts[3] if len(texts) > 3 else ""
                key = f"{current_term}|{due_date}"
                if key in seen_keys:
                    continue
                seen_keys.add(key)
                desc = f"Payment due. Late fee charged {late_date}." if late_date else "Payment due."
                events.append({
                    "title": f"E-Bill Due ({current_term})",
                    "date": due_date,
                    "description": desc,
                    "link": self.URL,
                    "source": "Student Business Services",
                })
        return events

    def from_text(self, text: str, today: Optional[date] = None) -> List[Dict]:
        """The current layout: one sentence gives the monthly due day."""
        text = " ".join((text or "").split())
        due = re.search(r"due on the " + ORDINAL + r" (?:day )?of (?:each|every) month", text, re.I)
        if not due:
            return []
        due_day = int(due.group(1))
        late = re.search(r"late fees? (?:are|is|will be) (?:assessed|charged|applied) on the " + ORDINAL
                         + r" (?:day )?of (?:each|every) month", text, re.I)
        late_day = int(late.group(1)) if late else None
        if not 1 <= due_day <= 28:
            return []
        today = today or datetime.now(ZoneInfo("America/New_York")).date()
        year, month = today.year, today.month
        if today.day > due_day:
            month += 1
        events = []
        for _ in range(self.MONTHS_AHEAD):
            if month > 12:
                year, month = year + 1, month - 12
            due_date = date(year, month, due_day)
            desc = (f"Your UMBC e-bill is due on the {ordinal(due_day)} of each month if you have a balance."
                    " E-bills go out on the first business day of the month.")
            if late_day and due_day < late_day <= 28:
                desc += f" Late fees are charged on the {ordinal(late_day)} ({due_date.strftime('%b')} {late_day})."
            events.append({
                "title": f"E-Bill Due ({due_date.strftime('%B')})",
                "date": f"{due_date.strftime('%b')} {due_day}, {year}",
                "description": desc,
                "link": self.URL,
                "source": "Student Business Services",
            })
            month += 1
        return events
