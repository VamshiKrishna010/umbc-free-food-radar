"""Reading iCalendar (.ics) files: umbc.edu's event export and public Google Calendars.

Every function returns plain event dicts in the scrapers' shape
({"title", "date", "description", "link", "source"}), with the place written as
the "Location: <place> — " line the website reads.
"""
import html
import re
import calendar
from datetime import date, datetime, timedelta, timezone
from typing import Dict, List, Optional, Set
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


def _day(dt: datetime) -> str:
    return f"{dt.strftime('%b')} {dt.day}, {dt.year}"


def date_text(start: datetime, end: Optional[datetime], all_day: bool) -> str:
    """"Jan 6, 2027 2:00 PM - 3:30 PM", or "Jan 26, 2027" for an all-day event.

    An event over several days keeps its last day, so the site lists it on each
    of them: "Jan 5, 2027 - Jan 9, 2027" (all day; iCal's end date is the day
    after the last), or "Jan 5, 2027 10:00 AM - Jan 9, 2027 4:00 PM". An event
    that runs past midnight names the next day too ("... 9:00 PM - Dec 13, 2026
    1:00 AM"). Before, only the first day was kept, and the event dropped off
    the site after an hour.
    """
    day = _day(start)
    if all_day:
        if end and (end.date() - start.date()).days > 1:
            return f"{day} - {_day(end - timedelta(days=1))}"
        return day
    text = f"{day} {_clock(start)}"
    if end and end > start:
        if end.date() == start.date():
            text += f" - {_clock(end)}"
        else:
            text += f" - {_day(end)} {_clock(end)}"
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
            name = m.group(1).upper()
            if name == "EXDATE":
                props.setdefault("EXDATE*", []).append((params, m.group(3)))
            props.setdefault(name, (params, m.group(3)))
        found.append(props)
    return found


WEEKDAYS = {"MO": 0, "TU": 1, "WE": 2, "TH": 3, "FR": 4, "SA": 5, "SU": 6}
# Rule parts the expander understands. A rule with any other part (BYSETPOS,
# BYWEEKNO, BYHOUR...) is kept by its first date only, as before.
KNOWN_RULE_PARTS = {"FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY", "BYMONTHDAY", "BYMONTH", "WKST"}
MAX_REPEATS = 100
REPEAT_DAYS = 120  # how far ahead a rule is listed when no range is given


def read_rule(value: str) -> Dict[str, str]:
    """An RRULE value as {PART: value}: "FREQ=WEEKLY;BYDAY=TU,TH" -> {"FREQ": "WEEKLY", "BYDAY": "TU,TH"}."""
    rule = {}
    for part in (value or "").strip().split(";"):
        key, _, val = part.partition("=")
        if key.strip():
            rule[key.strip().upper()] = val.strip().upper()
    return rule


def _by_day(text: str):
    """BYDAY as [(ordinal or None, weekday 0-6)]: "2TU,-1FR,MO" -> [(2, 1), (-1, 4), (None, 0)]."""
    found = []
    for item in filter(None, (text or "").split(",")):
        m = re.fullmatch(r"([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)", item.strip())
        if not m:
            return None
        found.append((int(m.group(1)) if m.group(1) else None, WEEKDAYS[m.group(2)]))
    return found


def _days_in_month(year: int, month: int, by_day, by_month_day, default_day: int) -> List[int]:
    """The days of one month that a MONTHLY (or YEARLY) rule picks, in order."""
    last = calendar.monthrange(year, month)[1]
    days = set()
    for n in by_month_day:
        day = n if n > 0 else last + 1 + n
        if 1 <= day <= last:
            days.add(day)
    for ordinal, weekday in by_day:
        matching = [d for d in range(1, last + 1) if date(year, month, d).weekday() == weekday]
        if ordinal is None:
            days.update(matching)
        elif 0 < ordinal <= len(matching):
            days.add(matching[ordinal - 1])
        elif 0 < -ordinal <= len(matching):
            days.add(matching[ordinal])
    if not by_day and not by_month_day and default_day <= last:
        days.add(default_day)  # "the 31st" skips months without one, as RFC 5545 says
    return sorted(days)


def repeat_starts(start: datetime, rule_text: str, until: date,
                  skip: Optional[Set[datetime]] = None, utc: bool = False) -> Optional[List[datetime]]:
    """Every start of a repeating event from its first one up to the day `until`.

    Handles DAILY, WEEKLY (with BYDAY), MONTHLY ("the 15th", "the 2nd Tuesday",
    "the last Friday") and YEARLY rules, with INTERVAL, COUNT, UNTIL and BYMONTH.
    Times stay on UMBC's wall clock, so a 6 PM club meeting is 6 PM before and
    after a daylight saving change. With utc=True, `start` is a UTC time and
    the repeats keep the UTC clock instead (a DTSTART ending in Z repeats in
    UTC). Starts in `skip` (EXDATEs, and single dates that were moved or called
    off) are left out. None when the rule has parts this can't read, so the
    caller keeps the first date alone.
    """
    rule = read_rule(rule_text)
    freq = rule.get("FREQ")
    if freq not in ("DAILY", "WEEKLY", "MONTHLY", "YEARLY") or set(rule) - KNOWN_RULE_PARTS:
        return None
    by_day = _by_day(rule.get("BYDAY", ""))
    try:
        interval = max(1, int(rule.get("INTERVAL") or 1))
        count = int(rule["COUNT"]) if rule.get("COUNT") else None
        by_month_day = [int(x) for x in filter(None, rule.get("BYMONTHDAY", "").split(","))]
        by_month = {int(x) for x in filter(None, rule.get("BYMONTH", "").split(","))}
    except ValueError:
        return None
    if by_day is None or any(not 1 <= abs(n) <= 31 for n in by_month_day) or any(not 1 <= m <= 12 for m in by_month):
        return None
    if freq in ("DAILY", "WEEKLY") and by_month_day:
        return None
    if freq == "YEARLY" and by_day and not by_month:
        return None  # "the 20th Monday of the year": not used by the calendars read here
    if freq != "MONTHLY" and freq != "YEARLY" and any(o is not None for o, _ in by_day):
        return None
    last = until
    stop_at = None
    if rule.get("UNTIL"):
        value = rule["UNTIL"]
        if utc and value.endswith("Z"):
            try:
                end = datetime.strptime(value, "%Y%m%dT%H%M%SZ")
            except ValueError:
                end = None
        else:
            end = read_time(value, {})
        if not end:
            return None
        last = min(last, end.date())
        if not is_date_only(value, {}):
            stop_at = end
    clock = start.time()
    skip = skip or set()

    def candidates():
        """Every date the rule names, in order (start included), without COUNT or UNTIL."""
        if freq == "DAILY":
            day = start.date()
            while True:
                yield day
                day += timedelta(days=interval)
        elif freq == "WEEKLY":
            weekdays = sorted({wd for _, wd in by_day}) or [start.weekday()]
            week = start.date() - timedelta(days=start.weekday())  # weeks start on Monday
            while True:
                for wd in weekdays:
                    yield week + timedelta(days=wd)
                week += timedelta(weeks=interval)
        elif freq == "MONTHLY":
            year, month = start.year, start.month
            while date(year, month, 1) <= last:  # a rule may name no day for months ("Feb 31")
                for d in _days_in_month(year, month, by_day, by_month_day, start.day):
                    yield date(year, month, d)
                month += interval
                year, month = year + (month - 1) // 12, (month - 1) % 12 + 1
        else:  # YEARLY
            year = start.year
            while year <= last.year:
                for month in sorted(by_month) or [start.month]:
                    for d in _days_in_month(year, month, by_day, by_month_day, start.day):
                        yield date(year, month, d)
                year += interval

    starts = []
    seen = 0
    for day in candidates():
        if day > last or len(starts) >= MAX_REPEATS:
            break
        if day < start.date():
            continue
        if by_month and freq != "YEARLY" and day.month not in by_month:
            continue
        moment = datetime.combine(day, clock)
        if stop_at and moment > stop_at:
            break
        seen += 1
        if count and seen > count:
            break
        if moment not in skip:
            starts.append(moment)
    # The first date always counts, even when it isn't one the rule names.
    if start.date() <= last and start not in skip and start not in starts:
        starts.insert(0, start)
    return starts


def _skipped(props: Dict) -> Set[datetime]:
    """The EXDATE starts of an event: dates left out of its repeats."""
    skipped = set()
    for params, value in props.get("EXDATE*", []):
        for one in value.split(","):
            moment = read_time(one, params)
            if moment:
                skipped.add(moment)
    return skipped


def parse_ical(text: str, source: str, default_link: str = "",
               since: Optional[date] = None, until: Optional[date] = None) -> List[Dict]:
    """Events from an iCalendar file.

    An event with no http(s) URL gets default_link (or is skipped without one).
    since/until keep only events still on at `since` (ending on or after it)
    and starting by `until` (Google's export holds every past event). Cancelled events are left out. A repeating event (RRULE)
    is listed once for each of its dates in the range (up to REPEAT_DAYS ahead
    of `since`, or of its first date, when no `until` is given), leaving out its
    EXDATEs and the dates that a separate event moved or called off
    (RECURRENCE-ID). A rule that can't be read keeps its first date only.
    """
    events = []
    seen = set()
    blocks = _events(text)
    # Single dates of a repeating event that were moved or called off: Google
    # lists those as their own event with the same UID and a RECURRENCE-ID.
    replaced: Dict[str, Set[datetime]] = {}
    for props in blocks:
        rid_params, rid_value = props.get("RECURRENCE-ID", ({}, ""))
        moment = read_time(rid_value, rid_params) if rid_value else None
        if moment:
            replaced.setdefault(props.get("UID", ({}, ""))[1].strip(), set()).add(moment)
    for props in blocks:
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
        first = read_time(start_value, start_params)
        if not first:
            continue
        end_params, end_value = get("DTEND")
        first_end = read_time(end_value, end_params) if end_value else None
        all_day = is_date_only(start_value, start_params)
        starts = [first]
        rule = get("RRULE")[1]
        if rule and not get("RECURRENCE-ID")[1]:
            horizon = until or ((since or first.date()) + timedelta(days=REPEAT_DAYS))
            skip = _skipped(props) | replaced.get(get("UID")[1].strip(), set())
            if start_value.strip().endswith("Z"):
                # Repeats in UTC, then each date is read on UMBC's clock.
                first_utc = datetime.strptime(start_value.strip(), "%Y%m%dT%H%M%SZ")
                in_utc = repeat_starts(first_utc, rule, horizon + timedelta(days=1), utc=True)
                starts = None if in_utc is None else [
                    s for s in (u.replace(tzinfo=timezone.utc).astimezone(LOCAL_TZ).replace(tzinfo=None)
                                for u in in_utc) if s not in skip and s.date() <= horizon]
            else:
                starts = repeat_starts(first, rule, horizon, skip)
            if starts is None:
                starts = [first]
        for start in starts:
            end = start + (first_end - first) if first_end else None
            # An event over several days that began before `since` but hasn't
            # ended (an exhibit) is still on, so its end decides.
            if (since and (end or start).date() < since) or (until and start.date() > until):
                continue
            # A repeating event's dates share its link, so the start tells them apart.
            key = (link, start) if link == default_link or len(starts) > 1 else link
            if key in seen:
                continue
            seen.add(key)
            events.append(_event(props, title, link, source, start, end, all_day))
    return events


def _event(props: Dict, title: str, link: str, source: str,
           start: datetime, end: Optional[datetime], all_day: bool) -> Dict:
    """One event dict, with the place and description read from the VEVENT."""
    def get(name):
        return props.get(name, ({}, ""))

    place = clean_place(unescape(get("LOCATION")[1]))
    desc = " ".join(unescape(get("DESCRIPTION")[1]).split())
    desc = re.sub(r"<[^>]+>", " ", html.unescape(desc))  # Google keeps the HTML of rich text
    desc = " ".join(desc.replace("\ufffd", "—").split())
    desc = desc[:420]
    full = f"Location: {place} — {desc}" if place and desc else (f"Location: {place}" if place else desc)
    return {
        "title": title[:200],
        "date": date_text(start, end, all_day),
        "description": full[:500],
        "link": link,
        "source": source,
    }
