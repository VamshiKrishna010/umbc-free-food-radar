"""Reading iCalendar (.ics) files: umbc.edu's event export and public Google Calendars.

Every function returns plain event dicts in the scrapers' shape
({"title", "date", "description", "link", "source"}), with the place written as
the "Location: <place> — " line the website reads.
"""
import html
import re
from datetime import date, datetime, timezone
from typing import Dict, List, Optional
from zoneinfo import ZoneInfo

LOCAL_TZ = ZoneInfo("America/New_York")
# UMBC's own street address, towns and zip, so on-campus places can drop them.
CAMPUS_ADDRESS = re.compile(r"^(1000 hilltop (circle|cir\.?)|21250|baltimore|catonsville|md|maryland)$", re.I)
COUNTRY = re.compile(r"^(united states( of america)?|usa|us)$", re.I)


def unescape(value: str) -> str:
    """Undo iCalendar text escapes (\\n, \\, \\; \\\\)."""
    return re.sub(r"\\([nN,;\\])", lambda m: "\n" if m.group(1) in "nN" else m.group(1), value or "")


def is_date_only(value: str, params: Dict[str, str]) -> bool:
    return params.get("VALUE", "").upper() == "DATE" or bool(re.fullmatch(r"\d{8}", (value or "").strip()))


def read_time(value: str, params: Dict[str, str]) -> Optional[datetime]:
    """A DTSTART/DTEND value as a naive datetime in Eastern time (midnight for a date).

    None when the value can't be read.
    """
    value = (value or "").strip()
    try:
        if is_date_only(value, params):
            return datetime.strptime(value[:8], "%Y%m%d")
        if value.endswith("Z"):
            utc = datetime.strptime(value, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
            return utc.astimezone(LOCAL_TZ).replace(tzinfo=None)
        local = datetime.strptime(value[:15], "%Y%m%dT%H%M%S")
        tzid = params.get("TZID")
        if tzid and tzid != "America/New_York":
            try:
                return local.replace(tzinfo=ZoneInfo(tzid)).astimezone(LOCAL_TZ).replace(tzinfo=None)
            except Exception:
                pass
        return local
    except ValueError:
        return None


def _clock(dt: datetime) -> str:
    return dt.strftime("%I:%M %p").lstrip("0")


def date_text(start: datetime, end: Optional[datetime], all_day: bool) -> str:
    """"Jan 6, 2027 2:00 PM - 3:30 PM", or "Jan 26, 2027" for an all-day event."""
    day = f"{start.strftime('%b')} {start.day}, {start.year}"
    if all_day:
        return day
    text = f"{day} {_clock(start)}"
    if end and end.date() == start.date() and end > start:
        text += f" - {_clock(end)}"
    return text


def clean_place(location: str) -> str:
    """A short place from a LOCATION line.

    On-campus places drop UMBC's street, town, zip and country:
    "Main Campus, 1000 Hilltop Circle, Baltimore, MD, 21250, United States"
    becomes "UMBC Main Campus", "Earl and Darielle Linehan Concert Hall,
    Catonsville, MD, 21250" becomes "Earl and Darielle Linehan Concert Hall".
    Elsewhere the town and state stay ("Hippodrome Theatre, Baltimore, MD").
    Notes like "~Read Below~" are cut.
    """
    loc = " ".join((location or "").split())
    loc = re.sub(r"~[^~]*~", "", loc)
    loc = re.sub(r"\s*:\s*$", "", loc).strip(" ,:")
    if not loc:
        return ""
    parts = [p.strip() for p in loc.split(",") if p.strip()]
    parts = [p for p in parts if not COUNTRY.match(p)]
    on_campus = any(re.fullmatch(r"21250|1000 hilltop (circle|cir\.?)", p, re.I) for p in parts)
    if on_campus:
        kept = [p for p in parts if not CAMPUS_ADDRESS.match(p)]
        name = ", ".join(kept) or "UMBC Main Campus"
        return "UMBC Main Campus" if name.lower() == "main campus" else name[:120]
    # Off campus: drop the zip and a street line after the name, keep town and state.
    kept = [p for i, p in enumerate(parts) if not re.fullmatch(r"\d{5}(-\d{4})?", p)
            and not (i > 0 and re.match(r"\d+\s+\w", p))]
    return ", ".join(kept)[:120]


def _events(text: str) -> List[Dict[str, tuple]]:
    """Each VEVENT as {NAME: (params, value)}, keeping the first of each name."""
    unfolded = re.sub(r"\r?\n[ \t]", "", text or "").replace("\r\n", "\n").replace("\r", "\n")
    found = []
    for block in re.findall(r"BEGIN:VEVENT\n(.*?)\nEND:VEVENT", unfolded, re.S):
        props: Dict[str, tuple] = {}
        for line in block.split("\n"):
            m = re.match(r"([A-Za-z-]+)((?:;[^:]*)?):(.*)", line)
            if not m:
                continue
            params = {}
            for param in filter(None, m.group(2).split(";")):
                key, _, val = param.partition("=")
                params[key.upper()] = val.strip('"')
            props.setdefault(m.group(1).upper(), (params, m.group(3)))
        found.append(props)
    return found


def parse_ical(text: str, source: str, default_link: str = "",
               since: Optional[date] = None, until: Optional[date] = None) -> List[Dict]:
    """Events from an iCalendar file.

    An event with no http(s) URL gets default_link (or is skipped without one).
    since/until keep only events starting in that range (Google's export holds
    every past event). Cancelled events are left out. A repeating event (RRULE)
    is kept only by its first date, since its later dates aren't listed.
    """
    events = []
    seen = set()
    for props in _events(text):
        def get(name):
            return props.get(name, ({}, ""))

        if get("STATUS")[1].strip().upper() == "CANCELLED":
            continue
        title = " ".join(unescape(get("SUMMARY")[1]).split())
        title = html.unescape(title).replace("\ufffd", "—").strip()
        link = get("URL")[1].strip()
        if not link.startswith(("http://", "https://")):
            link = default_link
        if not title or len(title) < 3 or not link:
            continue
        start_params, start_value = get("DTSTART")
        start = read_time(start_value, start_params)
        if not start:
            continue
        if (since and start.date() < since) or (until and start.date() > until):
            continue
        key = (link, start) if link == default_link else link
        if key in seen:
            continue
        seen.add(key)
        end_params, end_value = get("DTEND")
        end = read_time(end_value, end_params) if end_value else None
        place = clean_place(unescape(get("LOCATION")[1]))
        desc = " ".join(unescape(get("DESCRIPTION")[1]).split())
        desc = re.sub(r"<[^>]+>", " ", html.unescape(desc))  # Google keeps the HTML of rich text
        desc = " ".join(desc.replace("\ufffd", "—").split())
        desc = desc[:420]
        full = f"Location: {place} — {desc}" if place and desc else (f"Location: {place}" if place else desc)
        events.append({
            "title": title[:200],
            "date": date_text(start, end, is_date_only(start_value, start_params)),
            "description": full[:500],
            "link": link,
            "source": source,
        })
    return events
