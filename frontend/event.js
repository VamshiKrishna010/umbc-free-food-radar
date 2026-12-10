/* event.js — UMBC Food Radar Event Detail Page */
(function () {
    const API_BASE = '/api';
    const FAVORITES_KEY = 'umbc_food_radar_favorites';

    // --- Helpers ---
    function getFavorites() {
        try { return new Set(JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]')); }
        catch { return new Set(); }
    }
    function toggleFavorite(id) {
        const fav = getFavorites();
        if (fav.has(id)) fav.delete(id); else fav.add(id);
        localStorage.setItem(FAVORITES_KEY, JSON.stringify([...fav]));
    }
    function isFavorite(id) { return getFavorites().has(id); }

    // Turn "2:15 PM" style matches into 24-hour hours and minutes.
    function to24h(hStr, mStr, ap) {
        let h = parseInt(hStr, 10);
        const m = parseInt(mStr || '0', 10);
        ap = ap.toLowerCase();
        if (ap === 'pm' && h < 12) h += 12;
        if (ap === 'am' && h === 12) h = 0;
        return [h, m];
    }

    // Start and end times for the calendar file, matching how the main page
    // reads dates (script.js parseEventDate). Returns null if the date can't be read.
    function parseEventTimes(d) {
        const s = String(d || '').trim();
        if (!s) return null;
        const HOUR = 3600000;
        if (s.length > 9 && s.includes('-')) {
            const iso = new Date(s);
            if (!isNaN(iso.getTime())) return { start: iso, end: new Date(iso.getTime() + HOUR) };
        }
        const times = [...s.matchAll(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)/gi)];
        const slash = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
        let y, mo, day;
        if (slash) {
            const yrRaw = parseInt(slash[3], 10);
            y = yrRaw < 100 ? (yrRaw > 50 ? 1900 + yrRaw : 2000 + yrRaw) : yrRaw;
            mo = parseInt(slash[1], 10) - 1;
            day = parseInt(slash[2], 10) || 1;
        } else {
            const months = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
            const mm = s.match(/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:,?\s*(\d{4}))?/i);
            if (!mm) return null;
            mo = months[mm[1].toLowerCase().slice(0, 3)];
            day = parseInt(mm[2], 10);
            const now = new Date();
            y = mm[3] ? parseInt(mm[3], 10) : now.getFullYear();
            if (!mm[3]) {
                // No year given: pick the year that puts the date closest to today.
                const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
                const diff = new Date(y, mo, day) - today;
                if (diff < -183 * 86400000) y += 1;
                else if (diff > 183 * 86400000) y -= 1;
            }
        }
        // The slash format alone uses only a time with minutes ("2:15 PM"), like the main page.
        const startTime = slash ? s.match(/(\d{1,2}):(\d{2})\s*(am|pm)/i) : times[0];
        const [h, m] = startTime ? to24h(startTime[1], startTime[2], startTime[3]) : (slash ? [9, 0] : [0, 0]);
        const start = new Date(y, mo, day, h, m, 0, 0);
        let end = new Date(start.getTime() + HOUR);
        if (!slash && times.length > 1) {
            const [eh, em] = to24h(times[1][1], times[1][2], times[1][3]);
            const e = new Date(y, mo, day, eh, em, 0, 0);
            if (e > start) end = e;
        }
        return { start, end };
    }

    function generateIcsUrl(event) {
        const title = (event.title || 'Event').replace(/[^\w\s\-.,]/g, '');
        const desc = (event.description || '').replace(/\n/g, '\\n').slice(0, 500);
        const link = event.link || '';
        const parsed = parseEventTimes(event.date);
        // If the date can't be read, fall back to an hour starting now (old behaviour).
        const start = parsed ? parsed.start : new Date();
        const end = parsed ? parsed.end : new Date(start.getTime() + 3600000);
        // Trailing Z marks the time as UTC; without it calendar apps read it as local time.
        const fmt = d => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '').slice(0, 15) + 'Z';
        const ics = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//UMBC Food Radar//EN\r\nBEGIN:VEVENT\r\nDTSTART:${fmt(start)}\r\nDTEND:${fmt(end)}\r\nSUMMARY:${title}\r\nDESCRIPTION:${desc}\r\nURL:${link}\r\nEND:VEVENT\r\nEND:VCALENDAR`;
        return 'data:text/calendar;charset=utf-8,' + encodeURIComponent(ics);
    }

    // Try to extract a location from description text
    function extractLocation(description) {
        if (!description) return null;
        // Common patterns: "at [Location]", "in [Room/Building]", "Location: ..."
        const patterns = [
            /\bat\s+([A-Z][A-Za-z0-9\s,&\-\.]{3,60}(?:Hall|Center|Building|Room|Library|Stadium|Commons|Gym|Auditorium|Theater|Theatre|Lounge|Lab|Labs|Arena|Field|Park|Union|House|College|Cafe|Caf[eé]|RAC|AOK|UC|ITE|ILSB|Sondheim|Math|Physics|Chesapeake|Baltimore|UMBC)[A-Za-z0-9\s,\.]*)/i,
            /(?:^|\.\s)([A-Z][A-Za-z0-9\s,&\-\.]{2,50}(?:Hall|Room|Center|Building|Library|Commons|Gym|Arena|Stadium|Field|Union|RAC|AOK|UC|ITE|ILSB|Sondheim)[\w\s,\.]*)/m,
            /Location[:\-]\s*(.+)/i,
            /Where[:\-]\s*(.+)/i,
            /held at\s+(.+?)(?:\.|,|$)/i,
        ];
        for (const pattern of patterns) {
            const m = description.match(pattern);
            if (m && m[1]) return m[1].trim().slice(0, 100);
        }
        return null;
    }

    function showError() {
        document.getElementById('detail-loading').style.display = 'none';
        document.getElementById('detail-error').style.display = 'block';
    }

    function renderEvent(event) {
        document.title = `${event.title || 'Event'} – UMBC Food Radar`;

        const category = event.category || 'campus_event';
        const eventId = event.link || event.id || '';

        // Badge
        const badgeEl = document.getElementById('detail-badge');
        if (category === 'food_event' && event.food_keyword) {
            badgeEl.className = 'detail-badge keyword-badge';
            badgeEl.textContent = event.food_keyword.toUpperCase();
        } else if (category === 'important_date') {
            badgeEl.className = 'detail-badge date-badge';
            badgeEl.textContent = 'Important Date';
        } else {
            badgeEl.style.display = 'none';
        }

        // Source
        const sourceEl = document.getElementById('detail-source');
        sourceEl.textContent = event.source || 'UMBC';

        // Title
        document.getElementById('detail-title').textContent = event.title || 'Untitled Event';

        // --- Metadata Parsing ---
        let cleanDescription = event.description || '';
        let extractedLocation = extractLocation(cleanDescription);
        let extractedDate = event.date || 'Date TBA';

        // Often scraped descriptions dump everything: "Off Campus — Location Off Campus Date March 16... Description ..."
        // Let's systematically rip out the headers and extract.
        const descText = cleanDescription;
        
        let foundLocation = null;
        let foundDate = null;
        let foundDesc = null;

        // Extract "Location ..."
        const locRegex = /Location\s+(.*?)\s+(?=Date|Description|$)/i;
        const locMatch = descText.match(locRegex);
        if (locMatch) foundLocation = locMatch[1].trim();

        // Extract "Date ..." or "Date & Time ..."
        const dateRegex = /Date\s+(?:&\s*Time\s+)?(.*?)(?:\s+Description|\s*$)/i;
        const dateMatch = descText.match(dateRegex);
        if (dateMatch) foundDate = dateMatch[1].trim();

        // Extract "Description ..."
        const descRegex = /Description\s+(.*)/i;
        const descMatch = descText.match(descRegex);
        if (descMatch) {
            foundDesc = descMatch[1].trim();
        } else if (!locMatch && !dateMatch) {
            // If it doesn't have the explicit labels, use the raw string.
            foundDesc = cleanDescription;
        } else {
             // Fallback if it had Location/Date but missing 'Description' label for some reason
            foundDesc = cleanDescription.replace(/Location\s+.*?(?=Date|Description|$)/i, '')
                                        .replace(/Date\s+.*?(?=Description|$)/i, '')
                                        .replace(/Off Campus — /i, '')
                                        .trim();
        }

        const finalLocation = foundLocation || extractedLocation || null;
        
        // If the regex captured a huge chunk, it's probably wrong.
        if (foundDate && foundDate.length > 80) foundDate = null;
        
        // Prioritize the actual extracted event.date over regex guessing, unless it's TBA
        const hasRealDate = extractedDate && !extractedDate.includes('TBA');
        const finalDate = hasRealDate ? extractedDate : (foundDate || extractedDate);
        
        const finalDesc = foundDesc || 'No additional details available.';

        // --- DOM Population ---

        // Date
        const dateEl = document.getElementById('detail-date');
        dateEl.textContent = finalDate;

        // Location
        if (finalLocation) {
            document.getElementById('detail-location').textContent = finalLocation;
            document.getElementById('detail-location-row').style.display = 'flex';
        } else {
             document.getElementById('detail-location-row').style.display = 'none';
        }

        // Description
        const descEl = document.getElementById('detail-description');
        descEl.textContent = finalDesc;

        // External link
        const extLink = document.getElementById('detail-external-link');
        if (event.link) {
            extLink.href = event.link;
        } else {
            extLink.style.display = 'none';
        }

        // Favorite button
        const favBtn = document.getElementById('detail-fav-btn');
        if (isFavorite(eventId)) favBtn.classList.add('active');
        favBtn.addEventListener('click', () => {
            toggleFavorite(eventId);
            favBtn.classList.toggle('active');
        });

        // Calendar button
        const calBtn = document.getElementById('detail-cal-btn');
        calBtn.addEventListener('click', () => {
            const a = document.createElement('a');
            a.href = generateIcsUrl(event);
            a.download = (event.title || 'event').replace(/[^\w\s\-]/g, '').slice(0, 30) + '.ics';
            a.click();
        });

        // Share button
        const shareBtn = document.getElementById('detail-share-btn');
        shareBtn.addEventListener('click', () => {
            const url = window.location.href;
            const text = `${event.title || 'Event'} – ${finalDate}`;
            if (navigator.share) {
                navigator.share({ title: event.title, text, url }).catch(() => { });
            } else {
                navigator.clipboard.writeText(url).then(() => {
                    shareBtn.textContent = 'Copied!';
                    setTimeout(() => shareBtn.textContent = 'Share', 1500);
                });
            }
        });

        // Show content
        document.getElementById('detail-loading').style.display = 'none';
        document.getElementById('detail-content').style.display = 'block';

        fetchAndRenderRelatedEvents(event);
    }

    function parseDateForSort(str) {
        if (!str) return Infinity;
        const s = String(str).toLowerCase();
        const months = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
        const m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
        if (m) {
            const yrRaw = parseInt(m[3], 10);
            const yr = yrRaw < 100 ? (yrRaw > 50 ? 1900 + yrRaw : 2000 + yrRaw) : yrRaw;
            return new Date(yr, parseInt(m[1], 10) - 1, parseInt(m[2], 10)).getTime();
        }
        const m2 = s.match(/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})/i);
        if (m2) {
            const mo = months[m2[1].toLowerCase().slice(0, 3)] || 0;
            const day = parseInt(m2[2], 10) || 1;
            const yrMatch = s.match(/\d{4}/);
            let yr = yrMatch ? parseInt(yrMatch[0], 10) : new Date().getFullYear();
            if (!yrMatch) {
                // No year given: pick the year that puts the date closest to today,
                // so in December "Jan 20" means next January, not last January.
                const diff = new Date(yr, mo, day).getTime() - Date.now();
                if (diff < -183 * 86400000) yr += 1;
                else if (diff > 183 * 86400000) yr -= 1;
            }
            return new Date(yr, mo, day).getTime();
        }
        if (/ongoing|tba|check|every/i.test(s)) return 0;
        return Date.now();
    }

    async function fetchAndRenderRelatedEvents(currentEvent) {
        try {
            const sidebar = document.getElementById('related-sidebar');
            const listEl = document.getElementById('related-events-list');
            if (sidebar) sidebar.style.display = 'flex';

            const response = await fetch(`${API_BASE}/events`, { cache: 'no-store' });
            if (!response.ok) throw new Error('Failed to fetch events');
            const allEvents = await response.json();

            const currentId = currentEvent.link || currentEvent.id || '';
            const currentCat = currentEvent.category || 'campus_event';
            const currentSource = currentEvent.source || '';
            const now = Date.now() - 86400000;

            let related = allEvents.filter(e => {
                const eid = e.link || e.id || '';
                if (eid === currentId) return false;
                
                const t = parseDateForSort(e.date);
                if (t > 0 && t < Infinity && t < now) return false; // hide past

                if ((e.category || 'campus_event') !== currentCat) return false;
                if (currentCat === 'campus_event' && currentSource && (e.source || '') !== currentSource) {
                    return false; // For campus events, filter by source explicitly if possible
                }
                return true;
            });

            // Sort by upcoming
            related.sort((a, b) => {
                const ta = parseDateForSort(a.date);
                const tb = parseDateForSort(b.date);
                if (ta === 0 && tb === 0) return 0;
                if (ta === 0) return 1;
                if (tb === 0) return -1;
                return ta - tb;
            });

            related = related.slice(0, 5);

            if (related.length === 0) {
                listEl.innerHTML = `<div class="related-empty">No related events found</div>`;
                return;
            }

            listEl.innerHTML = '';
            related.forEach(ev => {
                const c = document.createElement('a');
                c.className = 'related-event-card';
                const safeUrl = `event.html?id=${encodeURIComponent(ev.link || ev.id || '')}`;
                c.href = safeUrl;

                const dateEl = document.createElement('div');
                dateEl.className = 'related-event-date';
                dateEl.textContent = ev.date || 'TBA';

                const titleEl = document.createElement('h3');
                titleEl.className = 'related-event-title';
                titleEl.textContent = ev.title || 'Untitled';

                c.appendChild(dateEl);
                c.appendChild(titleEl);

                if (ev.source && currentCat !== 'campus_event') {
                    const meta = document.createElement('div');
                    meta.className = 'related-event-meta';
                    meta.textContent = ev.source;
                    c.appendChild(meta);
                }

                c.addEventListener('click', () => {
                    sessionStorage.setItem('umbc_event_detail', JSON.stringify(ev));
                });

                listEl.appendChild(c);
            });
        } catch (err) {
            console.error('Could not load related events:', err);
            const listEl = document.getElementById('related-events-list');
            if (listEl) listEl.innerHTML = `<div class="related-empty">Could not load related events.</div>`;
        }
    }

    // --- Main: parse ID from URL and fetch ---
    async function init() {
        const params = new URLSearchParams(window.location.search);
        const rawId = params.get('id');

        if (!rawId) { showError(); return; }

        const eventId = decodeURIComponent(rawId);

        // First try sessionStorage cache (set by main page before navigating)
        const cached = sessionStorage.getItem('umbc_event_detail');
        if (cached) {
            try {
                const ev = JSON.parse(cached);
                if ((ev.link || ev.id || '') === eventId) {
                    renderEvent(ev);
                    return;
                }
            } catch (_) { }
        }

        // Fetch from Supabase by matching link or id column
        try {
            const url = `${API_BASE}/events?id=${encodeURIComponent(eventId)}`;
            const response = await fetch(url, {
                cache: 'no-store',
            });
            if (!response.ok) throw new Error('Fetch failed');
            const data = await response.json();
            if (!data || data.length === 0) throw new Error('Not found');
            renderEvent(data[0]);
        } catch (err) {
            console.error('Could not load event:', err);
            showError();
        }
    }

    document.addEventListener('DOMContentLoaded', init);
})();
