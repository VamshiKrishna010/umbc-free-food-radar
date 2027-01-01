import hashlib
import os
import re
import sys
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Set, cast

# Ensure UTF-8 output on all environments (prevents Windows cp1252 charmap crashes)
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

from dotenv import load_dotenv

from scrapers.athletics_scraper import AthleticsScraper
from scrapers.baltimoremag_scraper import BaltimoreMagScraper
from scrapers.biology_scraper import BiologyScraper
from scrapers.campuslife_scraper import CampusLifeScraper
from scrapers.careers_scraper import CareersScraper
from scrapers.department_seminar_scraper import DepartmentSeminarScraper
from scrapers.dining_scraper import DiningScraper
from scrapers.eventbrite_scraper import EventbriteScraper
from scrapers.gradschool_scraper import GradSchoolScraper
from scrapers.library_scraper import LibraryScraper
from scrapers.mathstat_scraper import MathStatScraper
from scrapers.meetup_scraper import MeetupScraper
from scrapers.myumbc_group_scraper import MyUMBCGroupScraper
from scrapers.myumbc_scraper import MyUMBCScraper
from scrapers.official_dates_scraper import OfficialDatesScraper
from scrapers.patch_scraper import PatchCalendarScraper
from scrapers.physics_scraper import PhysicsScraper
from scrapers.registrar_scraper import RegistrarScraper
from scrapers.sbs_scraper import SBSScraper
from scrapers.seb_scraper import SEBScraper
from scrapers.studentaffairs_scraper import StudentAffairsScraper
from scrapers.tickets_scraper import TicketsScraper
from scrapers.umbc_events_scraper import UMBCEventsScraper
from utils.notifier import DiscordNotifier

load_dotenv()
load_dotenv(os.path.join(os.path.dirname(__file__), "..", ".env"))

DISCORD_WEBHOOK_URL = os.getenv("DISCORD_WEBHOOK_URL", "")
discord_notifier = DiscordNotifier(DISCORD_WEBHOOK_URL)

# URLs for event scrapers
FOOD_EVENT_URLS = [
    "https://my.umbc.edu/events/free-food",
    "https://my.umbc.edu/events",
]

# Supabase Setup
SUPABASE_URL = os.getenv("SUPABASE_URL", "").strip()
SUPABASE_KEY = os.getenv("SUPABASE_KEY", "").strip()

supabase: Optional[Any] = None
if SUPABASE_URL and SUPABASE_KEY:
    try:
        from supabase import Client, create_client
        supabase_client: Client = create_client(SUPABASE_URL, SUPABASE_KEY)
        supabase = supabase_client
        print("Successfully connected to Supabase")
    except Exception as e:
        print(f"Failed to connect to Supabase: {e}")
        supabase = None
else:
    print("Supabase credentials not configured.")

# Category constants for filtering in DB and frontend
CATEGORY_IMPORTANT_DATE = "important_date"
CATEGORY_FOOD_EVENT = "food_event"
CATEGORY_CAMPUS_EVENT = "campus_event"

_EVENT_NUMERIC_ID_RE = re.compile(r"(?:/events?/event/|/events/|localist:|umbc:)(\d+)", re.I)

MONTHS_MAP = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
}


def _nearest_year(month: int, day: int, today: Optional[datetime] = None) -> int:
    """Year that puts a year-less month/day closest to today.

    Same rule as the frontend's parseEventDate: in December, "Jan 20" means next
    January, and in January, "Dec 18" means last December. Without this, a January
    event scraped in December got a different date key (and so a different ID) than
    the same event scraped in January.
    """
    today = today or datetime.now()
    base = datetime(today.year, today.month, today.day)
    best = None
    for yr in (today.year - 1, today.year, today.year + 1):
        try:
            gap = abs((datetime(yr, month, day) - base).days)
        except ValueError:  # Feb 29 outside a leap year
            continue
        if best is None or gap < best[0]:
            best = (gap, yr)
    return best[1] if best else today.year


def extract_calendar_date(s: str, today: Optional[datetime] = None, legacy_year: bool = False) -> str:
    """Normalize date strings into a canonical YYYY-MM-DD day key.
    Ensures 'October 15, 2026, 11:30 am' and 'Oct 15 11:30 AM' produce identical date keys.

    legacy_year=True reproduces the old rule (current year for year-less dates,
    current year for M/D/Y dates too) so already-seen events can be recognized.
    """
    if not s:
        return "no-date"
    today = today or datetime.now()
    s_low = s.lower().strip()
    # 1. ISO format: 2026-10-15
    m_iso = re.search(r"(\d{4})-(\d{1,2})-(\d{1,2})", s)
    if m_iso:
        return f"{int(m_iso.group(1)):04d}-{int(m_iso.group(2)):02d}-{int(m_iso.group(3)):02d}"
    # 2. Month name + day: 'October 15, 2026' or 'Oct 15 11:30 AM'
    m_name = re.search(r"(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:,?\s*(\d{4}))?", s_low)
    if m_name:
        mo = MONTHS_MAP[m_name.group(1)[:3]]
        day = int(m_name.group(2))
        if m_name.group(3):
            yr = int(m_name.group(3))
        elif legacy_year:
            yr = today.year
        else:
            yr = _nearest_year(mo, day, today)
        return f"{yr:04d}-{mo:02d}-{day:02d}"
    # 3. Slash format: 10/15/2026 or 10/15/26
    m_slash = re.search(r"(\d{1,2})/(\d{1,2})/(\d{2,4})", s)
    if m_slash:
        yr = int(m_slash.group(3))
        if len(m_slash.group(3)) == 2:
            yr += 2000
        if legacy_year:
            yr = today.year
        return f"{yr:04d}-{int(m_slash.group(1)):02d}-{int(m_slash.group(2)):02d}"
    if "ongoing" in s_low or "check" in s_low:
        return "ongoing"
    return re.sub(r"[^a-z0-9]+", "", s_low)[:15]


_RELATIVE_DAY_RE = re.compile(r"^\s*(today|tonight|tomorrow)\b", re.I)
_WEEKDAY_ONLY_RE = re.compile(
    r"^\s*(sun|mon|tue|wed|thu|fri|sat)(?:day|s|rs|n|sday|nesday|rsday|urday)?\.?\b"
    r"(?![,\s]*(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d)"
    r"(?![,\s]*\d{1,2}/\d)",
    re.I,
)
_WEEKDAYS = {"mon": 0, "tue": 1, "wed": 2, "thu": 3, "fri": 4, "sat": 5, "sun": 6}
_MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


def _umbc_today() -> datetime:
    """Today's date on UMBC's clock (the runner's clock is UTC)."""
    try:
        from zoneinfo import ZoneInfo
        now = datetime.now(ZoneInfo("America/New_York"))
    except Exception:
        now = datetime.now(timezone.utc) - timedelta(hours=5)
    return datetime(now.year, now.month, now.day)


def resolve_relative_date(text: str, today: Optional[datetime] = None) -> str:
    """Turn "Today 2 PM", "Tomorrow • 6:00 PM" or "Thu 2 PM" into "Dec 24, 2026 2 PM".

    myUMBC and Eventbrite cards say when an event is counted from the day the
    page is read. Saved as is, "Today 2 PM" never gets a real date: it showed on
    every day, was never pruned, and the same event read on two days got two IDs.
    A weekday on its own is the next one on or after today. Text with a real
    date ("Thu, Dec 24") or anything else comes back unchanged. Same rule as
    resolveRelativeDate in api/_lib/events-core.js.
    """
    s = str(text or "")
    rel = _RELATIVE_DAY_RE.match(s)
    wk = None if rel else _WEEKDAY_ONLY_RE.match(s)
    if not rel and not wk:
        return s
    today = today or _umbc_today()
    base = datetime(today.year, today.month, today.day)
    if rel:
        add = 1 if rel.group(1).lower() == "tomorrow" else 0
        match = rel
    else:
        add = (_WEEKDAYS[wk.group(1).lower()] - base.weekday()) % 7
        match = wk
    day = base + timedelta(days=add)
    rest = re.sub(r"^[\s,\u2022\u00b7|-]+", "", s[match.end():])
    date = f"{_MONTH_ABBR[day.month - 1]} {day.day}, {day.year}"
    return f"{date} {rest}" if rest else date


def extract_numeric_event_id(link: str) -> str:
    """Extract UMBC's underlying numeric event ID if present in the link or ID string."""
    m = _EVENT_NUMERIC_ID_RE.search(link or "")
    return m.group(1) if m else ""


def compute_event_fingerprint_hash(title: str, date: str, legacy_year: bool = False) -> str:
    """Assign a deterministic 16-hex SHA-256 hash to an event title + calendar date.
    Eliminates cross-website deduplication hassle by giving identical events from different
    websites the exact same hash fingerprint.
    """
    clean_title = re.sub(r"[^a-z0-9]+", " ", (title or "").lower()).strip()
    clean_date = extract_calendar_date(date, legacy_year=legacy_year)
    fingerprint = f"{clean_title}||{clean_date}"
    return hashlib.sha256(fingerprint.encode("utf-8")).hexdigest()[:16]


def myumbc_food_events(scraper: Any, url: str, events: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Food events from a myUMBC page. Everything on the Free Food page counts,
    since myUMBC filed it there, even when its text names no food."""
    if not url.rstrip("/").endswith("/free-food"):
        return scraper.filter_food_events(events)
    for ev in events:
        text = f"{ev.get('title', '')} {ev.get('description', '')}"
        ev["food_keyword"] = scraper.detector.get_matched_item(text) or "Free food"
    return events


def source_summary(name: str, events: List[Dict[str, Any]], places: bool = True) -> str:
    """One log line per source, so a scraper that breaks (0 events) or stops finding
    places shows up in the GitHub Actions log instead of failing quietly."""
    n = len(events)
    if n == 0:
        return f"[{name}] 0 events (site changed or empty?)"
    placed = sum(1 for e in events if (e.get("description") or "").startswith("Location:"))
    paid = sum(1 for e in events if "tickets from $" in (e.get("description") or "").lower())
    line = f"[{name}] {n} event{'s' if n != 1 else ''}"
    if places:
        line += f", {placed} with a place"
    if paid:
        line += f", {paid} paid"
    return line


def groups_summary(total: int, groups: int, empty: List[str], placed: Optional[int] = None) -> str:
    """One log line for all the myUMBC groups, naming the ones that gave nothing."""
    line = f"[myUMBC groups] {total} event{'s' if total != 1 else ''} from {groups} groups"
    if placed is not None and total:
        line += f", {placed} with a place"
    if empty:
        shown = ", ".join(empty[:5]) + (f" and {len(empty) - 5} more" if len(empty) > 5 else "")
        line += f"; none from {shown}"
    return line


def get_event_id(ev: dict) -> str:
    """Return the deterministic title+date fingerprint hash ID for an event.
    Guarantees cross-website deduplication across all feeds.
    """
    title = (ev.get("title") or "").strip()
    # "Today 2 PM" becomes a real date first, so the event keeps one ID whichever
    # day it is read on (this also fixes the saved date).
    if ev.get("date"):
        ev["date"] = resolve_relative_date(ev["date"])
    date = (ev.get("date") or "").strip()
    if title:
        return f"ev_{compute_event_fingerprint_hash(title, date)}"
    link = (ev.get("link") or "").strip()
    nid = extract_numeric_event_id(link)
    if nid:
        return f"umbc:{nid}"
    return link


def _load_rows(columns: str) -> List[Dict[str, Any]]:
    """Every row of the events table, 1000 at a time (Supabase's most per request).

    Ordered by id so the pages don't overlap or skip rows: without an order,
    Postgres may return the rows in a different order for each page.
    """
    if supabase is None:
        return []
    all_rows: List[Dict[str, Any]] = []
    page_size = 1000
    start = 0
    try:
        while True:
            response = (supabase.table("events").select(columns).order("id")
                        .range(start, start + page_size - 1).execute())
            rows = cast(List[Dict[str, Any]], response.data or [])
            all_rows.extend(rows)
            if len(rows) < page_size:
                break
            start += page_size
    except Exception as e:
        print(f"Error loading events: {e}")
    return all_rows


def load_seen_ids() -> Set[str]:
    return {str(r["id"]) for r in _load_rows("id") if r.get("id")}


def load_existing_events() -> List[Dict[str, Any]]:
    return _load_rows("*")


def _delete_ids(ids: List[str], tag: str) -> None:
    """Delete rows by id, 100 per request, one by one if a batch is refused."""
    if supabase is None:
        return
    batch_size = 100
    for i in range(0, len(ids), batch_size):
        batch = ids[i : i + batch_size]
        try:
            supabase.table("events").delete().in_("id", batch).execute()
        except Exception as e:
            print(f"  [{tag}] Batch delete failed, falling back to single delete: {e}")
            for rid in batch:
                try:
                    supabase.table("events").delete().eq("id", rid).execute()
                except Exception as row_e:
                    print(f"  [{tag}] Failed to delete {rid}: {row_e}")


_PLACEHOLDER_TITLES = {
    'no title', 'untitled', 'untitled event', 'event', '',
    'view more', 'featured events', 'weekend', 'today',
    # Buttons on a card (Eventbrite's "Tickets" link), not an event's name.
    'tickets', 'ticket', 'get tickets', 'buy tickets', 'register', 'rsvp', 'sign up',
    'learn more', 'details', 'view details',
}

_PLACEHOLDER_DESCS = {
    'view more', 'featured events view more', 'weekend view more',
}


def _is_valid_event(event: dict) -> bool:
    """Reject placeholder / junk events before they reach Supabase."""
    if not event:
        return False
    eid = (event.get("id") or event.get("link") or "").strip()
    if not eid:
        return False
    title = (event.get("title") or "").strip()
    if title.lower() in _PLACEHOLDER_TITLES:
        return False
    if len(title) < 4:
        return False
    desc = (event.get("description") or "").strip().lower()
    if desc in _PLACEHOLDER_DESCS:
        return False
    if re.match(r'^(Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s', title) and len(title) < 15:
        return False
    if is_when_only(title):
        return False
    return True


# A card's time or day picked up as its title ("3 PM", "Tomorrow", "Thu").
_WHEN_ONLY_RE = re.compile(
    r"^(?:\d{1,2}(?::\d{2})?\s*(?:am|pm)(?:\s*[-\u2013]\s*\d{1,2}(?::\d{2})?\s*(?:am|pm))?"
    r"|today|tonight|tomorrow|trending|new|featured|weekend"
    r"|(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*\.?)$",
    re.I,
)


def is_when_only(title: str) -> bool:
    return bool(_WHEN_ONLY_RE.match((title or "").strip()))


def squashed_title_key(title: str, date: str) -> str:
    """The title's letters and digits with no spaces at all, and the day.

    Until Dec 31 2026 most scrapers ran words together ("GalaDEC31"); they now
    keep the spaces, which gives the same event a new title and a new id. This
    key is the same for both copies, so the clean-up keeps one of them.
    """
    squashed = re.sub(r"[^a-z0-9]+", "", (title or "").lower())
    return f"sq:{squashed}||{extract_calendar_date(date)}" if squashed else ""


def _cluster_key(key_aliases: Dict[str, str], title: str, date: str, nid: str) -> tuple:
    """The key of the group an event belongs to, and whether that group is new.

    Two events are one when they share UMBC's numeric event id or their
    title+date fingerprint. key_aliases remembers both for each group.
    """
    h = compute_event_fingerprint_hash(title, date)
    sq = squashed_title_key(title, date)
    canon_key = None
    if nid and f"num:{nid}" in key_aliases:
        canon_key = key_aliases[f"num:{nid}"]
    elif f"hash:{h}" in key_aliases:
        canon_key = key_aliases[f"hash:{h}"]
    elif sq and sq in key_aliases:
        canon_key = key_aliases[sq]
    if canon_key:
        return canon_key, False
    canon_key = f"ev_{h}"
    if nid:
        key_aliases[f"num:{nid}"] = canon_key
    key_aliases[f"hash:{h}"] = canon_key
    if sq:
        key_aliases[sq] = canon_key
    return canon_key, True


def _dedupe_events(events_list: list) -> list:
    """Automatic cross-website deduplication using title+date fingerprint hashes
    and UMBC numeric event IDs. Merges metadata (food keywords, descriptions, links).
    """
    groups: Dict[str, Dict[str, Any]] = {}
    key_aliases: Dict[str, str] = {}

    for ev in events_list:
        raw_link = ev.get("link") or ev.get("id", "")
        clean_link = re.sub(r"^https?://my3\.my\.umbc\.edu", "https://my.umbc.edu", str(raw_link).strip())
        nid = extract_numeric_event_id(clean_link)
        canon_key, is_new = _cluster_key(key_aliases, ev.get("title", ""), ev.get("date", ""), nid)

        if is_new:
            ev_copy = dict(ev)
            ev_copy["id"] = canon_key
            ev_copy["link"] = clean_link
            groups[canon_key] = ev_copy
        else:
            existing = groups[canon_key]
            # Merge food keyword
            if ev.get("food_keyword") and not existing.get("food_keyword"):
                existing["food_keyword"] = ev["food_keyword"]
            # Promote category
            if ev.get("category") == CATEGORY_FOOD_EVENT:
                existing["category"] = CATEGORY_FOOD_EVENT
            # Prefer longer description
            if len(ev.get("description", "")) > len(existing.get("description", "")):
                existing["description"] = ev["description"]
            # Prefer non-my3 link
            if "my3." in str(existing.get("link", "")) and "my3." not in str(clean_link):
                existing["link"] = clean_link
            # Prefer more detailed date if current is short
            if len(str(ev.get("date", ""))) > len(str(existing.get("date", ""))):
                existing["date"] = ev["date"]

    unique = list(groups.values())
    dropped = len(events_list) - len(unique)
    if dropped:
        print(f"  [DEDUPE] Automatically collapsed {dropped} cross-website duplicate event(s) via hash & ID matching")
    return unique


def _stale_duplicate_ids(rows: List[Dict[str, Any]]) -> List[str]:
    """IDs of Supabase rows that repeat another row's event (same UMBC numeric id
    or same title+date), keeping the best copy of each."""
    clusters: Dict[str, List[Dict[str, Any]]] = {}
    key_aliases: Dict[str, str] = {}
    for row in rows:
        rid = str(row.get("id", ""))
        nid = extract_numeric_event_id(rid) or extract_numeric_event_id(str(row.get("link", "")))
        canon_key, _ = _cluster_key(key_aliases, str(row.get("title", "")), str(row.get("date", "")), nid)
        clusters.setdefault(canon_key, []).append(row)

    def score(x: Dict[str, Any]):
        x_id = str(x.get("id", ""))
        return (
            1 if x.get("category") == CATEGORY_FOOD_EVENT else 0,
            1 if x_id.startswith("ev_") else 0,
            0 if "my3." in x_id else 1,
            len(str(x.get("description", ""))),
            str(x.get("updated_at") or x.get("created_at") or "")
        )

    stale_ids: Set[str] = set()
    for cluster in clusters.values():
        if len(cluster) > 1:
            for discard in sorted(cluster, key=score, reverse=True)[1:]:
                stale_ids.add(str(discard.get("id", "")))
    return list(stale_ids)


def _cleanup_stale_duplicates(rows: List[Dict[str, Any]]) -> None:
    """Remove old / duplicate Supabase rows across different feeds using hash fingerprints and numeric IDs."""
    stale_ids = _stale_duplicate_ids(rows)
    if not stale_ids:
        print("  [CLEANUP] No stale duplicates found in Supabase.")
        return
    print(f"  [CLEANUP] Removing {len(stale_ids)} stale duplicate row(s) from Supabase...")
    _delete_ids(stale_ids, "CLEANUP")


# Rows whose day is more than this many days past, and that no source listed in
# this run, are deleted so the table (and every page load) doesn't grow forever.
PRUNE_AFTER_DAYS = 30
# Rows with no real day are removed once no run has listed them for this long.
UNDATED_STALE_DAYS = 7
_DAY_KEY_RE = re.compile(r"\d{4}-\d{2}-\d{2}")


def _parse_timestamp(value: Any) -> Optional[datetime]:
    """Read a Supabase timestamp ("2026-12-13T14:00:00.123+00:00" or "...Z")."""
    if not value:
        return None
    text = str(value).strip().replace("Z", "+00:00")
    # fromisoformat before Python 3.11 only takes 0, 3 or 6 fraction digits
    text = re.sub(r"\.(\d+)", lambda m: "." + (m.group(1) + "000000")[:6], text)
    try:
        ts = datetime.fromisoformat(text)
    except ValueError:
        return None
    return ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)


# Class sessions from the Library's room calendar ("PUBL 610 (Henderson/JS)"),
# which the Library scraper now skips; ones saved before that are removed.
LIBRARY_SOURCES = {"AOK Library", "Library Workshops"}
COURSE_SESSION = re.compile(r"^\s*[A-Z]{2,4}\s?\d{3}[A-Z]?\b")
# Two words run together, "ClassesDeadline": a lower-case letter then a capital.
_JOINED_TITLE = re.compile(r"[a-z]{2}[A-Z][a-z]")
# A clock time inside a title: "Gala DEC 31 9:00 PM Hilton".
_CLOCK_IN_TITLE = re.compile(r"\d:\d{2}\s*[AP]M", re.I)


def _link_key(link: Any) -> str:
    """A link without its query, fragment, trailing slash or http/https, for comparing.

    Only event pages count: a link that is a site's home page (the fallback when a
    source gives none) would tie unrelated events together.
    """
    s = str(link or "").split("#", 1)[0].split("?", 1)[0].strip().lower()
    s = re.sub(r"^https?://(www\.)?", "", s).rstrip("/")
    return s if "/" in s else ""


def _old_event_ids(rows: List[Dict[str, Any]], run_started: datetime, today: Optional[datetime] = None) -> List[str]:
    """IDs of rows dated more than PRUNE_AFTER_DAYS ago that this run didn't refresh.

    Rows without a real day (weekly, "Ongoing", TBA) are kept while a source lists
    them, and removed once no run has re-saved them for UNDATED_STALE_DAYS. Rows a
    source still lists were re-saved this run (updated_at >= run_started), so they
    are kept too.
    Library class sessions that this run didn't refresh go whatever their date.
    """
    today = today or datetime.now()
    cutoff = (datetime(today.year, today.month, today.day) - timedelta(days=PRUNE_AFTER_DAYS)).strftime("%Y-%m-%d")
    undated_cutoff = run_started - timedelta(days=UNDATED_STALE_DAYS)
    # (source, link) pairs this run saved with a real day. A source that now reads an event's
    # date (Eventbrite's "Saturday • 9 PM" cards from Jan 1 2027) saves it under a
    # new ID, so the undated copy of the same link would show as ongoing for a week.
    dated_links = set()
    for row in rows:
        updated = _parse_timestamp(row.get("updated_at"))
        link = _link_key(row.get("link"))
        if (link and updated is not None and updated >= run_started
                and _DAY_KEY_RE.fullmatch(extract_calendar_date(str(row.get("date") or ""), today=today))):
            dated_links.add((row.get("source"), link))
    old_ids = []
    for row in rows:
        rid = str(row.get("id") or "")
        if not rid:
            continue
        updated = _parse_timestamp(row.get("updated_at"))
        refreshed = updated is not None and updated >= run_started
        if (row.get("source") in LIBRARY_SOURCES and COURSE_SESSION.match(str(row.get("title") or ""))
                and not refreshed):
            old_ids.append(rid)
            continue
        # myUMBC rows saved Dec 22-27 2026 with their title as the date: the scraper
        # now saves the real day under a new ID, so the broken copy goes.
        title = str(row.get("title") or "").strip()
        if title and str(row.get("date") or "").strip() == title and not refreshed:
            old_ids.append(rid)
            continue
        # Registrar rows saved before Dec 28 2026 ran two events of one day together
        # ("Last Day Of ClassesDeadline For Complete Term Withdrawals"); each is now
        # saved on its own, so the joined copy goes once no run re-saves it.
        if row.get("source") == "UMBC Registrar" and _JOINED_TITLE.search(title) and not refreshed:
            old_ids.append(rid)
            continue
        # Patch rows saved before Dec 31 2026 had the card's date and venue in the
        # title ("...GalaDEC319:00 PMHilton..."); the title is now cut before them,
        # so the old copy goes once no run re-saves it.
        if row.get("source") == "Patch" and _CLOCK_IN_TITLE.search(title) and not refreshed:
            old_ids.append(rid)
            continue
        day = extract_calendar_date(str(row.get("date") or ""), today=today)
        if not _DAY_KEY_RE.fullmatch(day):
            link = _link_key(row.get("link"))
            if link and not refreshed and (row.get("source"), link) in dated_links:
                old_ids.append(rid)
                continue
            # No real day (weekly, "Ongoing", TBA, an old "Today 2 PM"): kept while
            # a source still lists it, removed once none has for a week.
            if updated is not None and updated < undated_cutoff:
                old_ids.append(rid)
            continue
        if day >= cutoff:
            continue
        if refreshed:
            continue
        old_ids.append(rid)
    return old_ids


def _prune_old_events(rows: List[Dict[str, Any]], run_started: datetime) -> None:
    """Delete events that ended more than PRUNE_AFTER_DAYS ago."""
    old_ids = _old_event_ids(rows, run_started)
    if not old_ids:
        print("  [PRUNE] No old events to remove.")
        return
    print(f"  [PRUNE] Removing {len(old_ids)} event(s) dated more than {PRUNE_AFTER_DAYS} days ago,"
          f" undated ones no source has listed for {UNDATED_STALE_DAYS} days, or Library class sessions...")
    _delete_ids(old_ids, "PRUNE")


def save_events(events_list: list):
    if supabase is None:
        return
    events_list = _dedupe_events(events_list)
    run_started = datetime.now(timezone.utc).replace(microsecond=0)
    now_iso = run_started.strftime("%Y-%m-%dT%H:%M:%SZ")
    skipped = 0
    valid_rows = []
    seen_row_ids = set()
    for event in events_list:
        if not _is_valid_event(event):
            skipped += 1
            continue
        row_id = event.get("id") or f"ev_{compute_event_fingerprint_hash(event.get('title', ''), event.get('date', ''))}"
        if not row_id or row_id in seen_row_ids:
            continue
        seen_row_ids.add(row_id)
        row = {
            "id": row_id,
            "title": event.get("title", ""),
            "date": resolve_relative_date(event.get("date", "")),
            "description": event.get("description", ""),
            "link": event.get("link", ""),
            "food_keyword": event.get("food_keyword", ""),
            "source": event.get("source", ""),
            "category": event.get("category", CATEGORY_CAMPUS_EVENT),
            "updated_at": now_iso,
        }
        valid_rows.append(row)

    # Batch upsert in chunks of 100 for dramatic speedup and reliability
    chunk_size = 100
    for i in range(0, len(valid_rows), chunk_size):
        chunk = valid_rows[i:i + chunk_size]
        try:
            supabase.table("events").upsert(chunk).execute()
        except Exception as e:
            print(f"Error saving events batch {i // chunk_size + 1}: {e}")
            # Fallback to single-row upsert so one malformed row does not drop the entire chunk
            for row in chunk:
                try:
                    supabase.table("events").upsert(row).execute()
                except Exception as row_e:
                    print(f"Failed to upsert event {row.get('id')}: {row_e}")

    if skipped:
        print(f"  Skipped {skipped} invalid/placeholder events")
    # One read of the table serves both clean-ups. A row the first one deletes
    # may be picked again by the second; deleting it twice does nothing.
    rows = load_existing_events()
    if rows:
        _cleanup_stale_duplicates(rows)
        _prune_old_events(rows, run_started)


def main():
    print(f"[{datetime.now()}] Starting UMBC Scraper...")

    seen_ids = load_seen_ids()
    all_events = []

    def notify_food_event(ev: dict):
        eid = ev.get("id")
        # Rows saved before the nearest-year date fix carry an ID built with the old
        # year rule; treat those as seen so the fix doesn't re-announce them on Discord.
        title = (ev.get("title") or "").strip()
        legacy_id = f"ev_{compute_event_fingerprint_hash(title, ev.get('date') or '', legacy_year=True)}" if title else ""
        if legacy_id and legacy_id in seen_ids:
            return
        # Old events are pruned from the table, so their IDs leave seen_ids; never
        # announce an event dated before yesterday if a source lists it again.
        # (Yesterday, not today: the runner's clock is UTC, already tomorrow on a
        # Baltimore evening.)
        day = extract_calendar_date(ev.get("date") or "")
        if _DAY_KEY_RE.fullmatch(day) and day < (datetime.now() - timedelta(days=1)).strftime("%Y-%m-%d"):
            return
        if eid and eid not in seen_ids and _is_valid_event(ev):
            seen_ids.add(eid)
            discord_notifier.notify(ev)

    # 1. Important dates (Registrar + SBS billing + Official Dates)
    print("Scraping important dates (Registrar, SBS, Official Dates)...")
    try:
        registrar = RegistrarScraper()
        important_dates = registrar.scrape()
        print(f"  {source_summary('Registrar', important_dates, places=False)}")
        for date_item in important_dates:
            date_item["category"] = CATEGORY_IMPORTANT_DATE
            date_item["id"] = get_event_id(date_item)
            all_events.append(date_item)
    except Exception as e:
        print(f"  [ERROR] Registrar scraper failed: {e}")
    try:
        sbs = SBSScraper()
        sbs_dates = sbs.scrape()
        print(f"  {source_summary('SBS (billing)', sbs_dates, places=False)}")
        for date_item in sbs_dates:
            date_item["category"] = CATEGORY_IMPORTANT_DATE
            date_item["id"] = get_event_id(date_item)
            all_events.append(date_item)
    except Exception as e:
        print(f"  [ERROR] SBS scraper failed: {e}")
    try:
        official_dates = OfficialDatesScraper()
        official_list = official_dates.scrape()
        print(f"  {source_summary('Official Dates', official_list, places=False)}")
        for date_item in official_list:
            date_item["category"] = CATEGORY_IMPORTANT_DATE
            date_item["id"] = get_event_id(date_item)
            all_events.append(date_item)
    except Exception as e:
        print(f"  [ERROR] Official Dates scraper failed: {e}")

    # 2. Food events from myUMBC, Dining, and Retriever Essentials
    print("Scraping food events (myUMBC, Dining)...")
    food_links = set()
    myumbc_cached_events = []

    for url in FOOD_EVENT_URLS:
        try:
            scraper = MyUMBCScraper(url)
            all_from_page = scraper.scrape()
            print(f"  {source_summary('myUMBC ' + url.split('my.umbc.edu', 1)[-1], all_from_page)}")
            if url == "https://my.umbc.edu/events":
                myumbc_cached_events = all_from_page
            food_events = myumbc_food_events(scraper, url, all_from_page)
        except Exception as e:
            print(f"  [ERROR] myUMBC scraper ({url}) failed: {e}")
            continue
        for ev in food_events:
            ev["category"] = CATEGORY_FOOD_EVENT
            ev["id"] = get_event_id(ev)
            if ev["id"] not in food_links:
                food_links.add(ev["id"])
                all_events.append(ev)
                notify_food_event(ev)

    # Dining events (filter for food)
    try:
        dining = DiningScraper()
        dining_events = dining.scrape()
        print(f"  {source_summary('Dining', dining_events)}")
        for ev in dining.filter_food_events(dining_events):
            ev["category"] = CATEGORY_FOOD_EVENT
            ev["id"] = get_event_id(ev)
            if ev["id"] not in food_links:
                food_links.add(ev["id"])
                all_events.append(ev)
                notify_food_event(ev)
    except Exception as e:
        print(f"  [ERROR] Dining scraper failed: {e}")

    # Retriever Essentials (permanent)
    retriever_events = [
        {
            "title": "The Essential Space (Free Grocery Store)",
            "date": "Ongoing (Check RAC 235 Hours)",
            "description": "A free grocery store located in the Retriever Activities Center, room 235.",
            "link": "https://retrieveressentials.umbc.edu",
            "food_keyword": "free groceries",
            "source": "Retriever Essentials",
            "category": CATEGORY_FOOD_EVENT,
        },
        {
            "title": "Fresh Food Pop-Up",
            "date": "Every Thursday 2:15 PM - 2:45 PM",
            "description": "Located on the right side of the AOK Library.",
            "link": "https://retrieveressentials.umbc.edu/#popup",
            "food_keyword": "fresh food",
            "source": "Retriever Essentials",
            "category": CATEGORY_FOOD_EVENT,
        },
    ]
    for ev in retriever_events:
        ev["id"] = get_event_id(ev)
        food_links.add(ev["id"])
        all_events.append(ev)

    # 3. SEB events (Student Events Board) - check for food
    campus_seen = set()
    print("Scraping SEB events...")
    try:
        seb_scraper = SEBScraper()
        seb_events = seb_scraper.scrape()
        print(f"  {source_summary('SEB', seb_events)}")
        seb_food = seb_scraper.filter_food_events(seb_events)
    except Exception as e:
        print(f"  [ERROR] SEB scraper failed: {e}")
        seb_events = []
        seb_food = []
    seb_food_ids = {get_event_id(e) for e in seb_food}
    for ev in seb_events:
        ev["id"] = get_event_id(ev)
        if ev["id"] in seb_food_ids:
            ev["category"] = CATEGORY_FOOD_EVENT
            ev["food_keyword"] = ev.get("food_keyword", "free food")
            if ev["id"] not in food_links:
                food_links.add(ev["id"])
                all_events.append(ev)
                notify_food_event(ev)
        else:
            ev["category"] = CATEGORY_CAMPUS_EVENT
            if ev["id"] not in campus_seen:
                campus_seen.add(ev["id"])
                all_events.append(ev)
    campus_seen.update(
        e.get("id")
        for e in all_events
        if e.get("category") == CATEGORY_CAMPUS_EVENT and e.get("id")
    )

    # 4. Campus events from myUMBC, umbc.edu, campuslife, tickets + all new sources
    print("Scraping campus events (myUMBC, UMBC Events, Campus Life, Tickets, Student Affairs,")
    print("  Careers, Library, Athletics, Physics, Biology, Math/Stat, Dept Seminars, Grad School)...")

    # Reuse myUMBC events already scraped in Section 2 to avoid redundant network fetch
    if not myumbc_cached_events:
        try:
            myumbc_cached_events = MyUMBCScraper("https://my.umbc.edu/events").scrape()
        except Exception as e:
            print(f"  [ERROR] myUMBC campus fallback failed: {e}")

    for ev in myumbc_cached_events:
        ev["id"] = get_event_id(ev)
        if ev["id"] in food_links:
            continue
        ev["category"] = CATEGORY_CAMPUS_EVENT
        if ev["id"] not in campus_seen:
            campus_seen.add(ev["id"])
            all_events.append(ev)

    campus_scrapers = [
        (UMBCEventsScraper,        "UMBC Events"),
        (CampusLifeScraper,        "Campus Life"),
        (TicketsScraper,           "Tickets"),
        (StudentAffairsScraper,    "Student Affairs"),
        (CareersScraper,           "Career Center"),
        (LibraryScraper,           "Library"),
        (AthleticsScraper,         "Athletics"),
        (PhysicsScraper,           "Physics"),
        (BiologyScraper,           "Biology"),
        (MathStatScraper,          "Math & Statistics"),
        (DepartmentSeminarScraper, "Dept Seminars (CS/GES/Research)"),
        (GradSchoolScraper,        "Grad School / GSA"),
        (EventbriteScraper,        "Eventbrite (UMBC)"),
        (MeetupScraper,            "Meetup (UMBC)"),
        (BaltimoreMagScraper,      "Baltimore Magazine (UMBC)"),
        (PatchCalendarScraper,     "Patch Calendar (Baltimore)"),
    ]
    for scraper_class, name in campus_scrapers:
        try:
            scraper_inst = scraper_class()
            scraped = scraper_inst.scrape()
            print(f"  {source_summary(name, scraped)}")
            for ev in scraped:
                eid = get_event_id(ev)
                if not eid:
                    continue
                ev["id"] = eid

                # Check for food keywords across campus events
                all_text = f"{ev.get('title', '')} {ev.get('description', '')}"
                is_food = getattr(scraper_inst, "detector", None) and scraper_inst.detector.contains_food(all_text)
                if is_food:
                    ev["category"] = CATEGORY_FOOD_EVENT
                    ev["food_keyword"] = scraper_inst.detector.get_matched_item(all_text)
                    if eid not in food_links:
                        food_links.add(eid)
                        all_events.append(ev)
                        notify_food_event(ev)
                else:
                    ev["category"] = CATEGORY_CAMPUS_EVENT
                    if eid not in campus_seen:
                        campus_seen.add(eid)
                        all_events.append(ev)
        except Exception as e:
            print(f"  [ERROR] {name} scraper failed: {e}")

    # myUMBC high-activity student org and campus office groups
    MYUMBC_GROUPS = [
        ("https://my3.my.umbc.edu/groups/ocss", "Off-Campus Student Services"),
        ("https://my3.my.umbc.edu/groups/gsa", "Graduate Student Association"),
        ("https://my3.my.umbc.edu/groups/womenscenter", "Women's Center"),
        ("https://my3.my.umbc.edu/groups/sga", "Student Government Association"),
        ("https://my3.my.umbc.edu/groups/seb", "Student Events Board"),
        ("https://my3.my.umbc.edu/groups/retrieveressentials", "Retriever Essentials"),
        ("https://my3.my.umbc.edu/groups/bsu", "Black Student Union"),
        ("https://my3.my.umbc.edu/groups/isa", "Indian Student Association"),
        ("https://my3.my.umbc.edu/groups/nsbe", "National Society of Black Engineers"),
        ("https://my3.my.umbc.edu/groups/hackumbc", "HackUMBC"),
        ("https://my3.my.umbc.edu/groups/swe", "Society of Women Engineers"),
        ("https://my3.my.umbc.edu/groups/shpe", "Society of Hispanic Professional Engineers"),
        ("https://my3.my.umbc.edu/groups/ieee", "IEEE UMBC Student Branch"),
    ]
    group_total = 0
    group_placed = 0
    empty_groups = []
    for group_url, name in MYUMBC_GROUPS:
        try:
            scraper = MyUMBCGroupScraper(group_url, source_name=name)
            group_events = scraper.scrape()
            group_total += len(group_events)
            group_placed += sum(1 for e in group_events if (e.get("description") or "").startswith("Location:"))
            if not group_events:
                empty_groups.append(name)
            food_from_group = scraper.filter_food_events(group_events)
            food_from_group_ids = {get_event_id(e) for e in food_from_group}
            for ev in group_events:
                eid = get_event_id(ev)
                ev["id"] = eid
                if eid in food_from_group_ids:
                    ev["category"] = CATEGORY_FOOD_EVENT
                    if eid not in food_links:
                        food_links.add(eid)
                        all_events.append(ev)
                        notify_food_event(ev)
                else:
                    ev["category"] = CATEGORY_CAMPUS_EVENT
                    if eid not in campus_seen:
                        campus_seen.add(eid)
                        all_events.append(ev)
        except Exception as e:
            print(f"  [ERROR] myUMBC group ({name}) failed: {e}")
            empty_groups.append(name)
    print(f"  {groups_summary(group_total, len(MYUMBC_GROUPS), empty_groups, group_placed)}")

    save_events(all_events)
    counts = {
        CATEGORY_IMPORTANT_DATE: sum(1 for e in all_events if e.get("category") == CATEGORY_IMPORTANT_DATE),
        CATEGORY_FOOD_EVENT: sum(1 for e in all_events if e.get("category") == CATEGORY_FOOD_EVENT),
        CATEGORY_CAMPUS_EVENT: sum(1 for e in all_events if e.get("category") == CATEGORY_CAMPUS_EVENT),
    }
    print(f"Done. Saved {len(all_events)} total: {counts}")


if __name__ == "__main__":
    main()