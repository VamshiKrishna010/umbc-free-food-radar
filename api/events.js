import { processEvents } from './_lib/events-core.mjs';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
  Pragma: "no-cache",
  Expires: "0",
  "Surrogate-Control": "no-store",
};

// Successful answers may be kept by Vercel's CDN for a minute, and served stale
// for up to 5 more minutes while it fetches a fresh copy in the background. The
// scraper only refreshes the table every half hour or so, so this saves a
// Supabase round trip (several, past 1000 rows) and the processing below on
// almost every visit. The browser may also keep its copy for a minute, so
// opening the site again right away makes no request at all.
const CDN_CACHE_HEADERS = {
  "Cache-Control": "public, max-age=60, s-maxage=60, stale-while-revalidate=300",
};

const PAGE_SIZE = 1000;
const MAX_PAGES = 20;

function applyHeaders(res, headers) {
  for (const [key, value] of Object.entries(headers)) {
    res.setHeader(key, value);
  }
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    applyHeaders(res, CORS_HEADERS);
    applyHeaders(res, NO_STORE_HEADERS);
    return res.status(200).end();
  }

  if (req.method !== "GET") {
    applyHeaders(res, NO_STORE_HEADERS);
    return res.status(405).json({ error: "Method not allowed" });
  }

  if (!SUPABASE_URL || !SUPABASE_KEY) {
    applyHeaders(res, NO_STORE_HEADERS);
    return res.status(500).json({ error: "Server misconfigured" });
  }

  try {
    const { id } = req.query;
    const headers = {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
    };

    let data;
    if (id) {
      // Double-quote the value so links holding "(", ")" or "," don't break
      // the or=(...) filter; inside quotes, " and \ are escaped with \.
      const quoted = `"${String(id).replace(/["\\]/g, "\\$&")}"`;
      const filter = `(link.eq.${quoted},id.eq.${quoted})`;
      const url = `${SUPABASE_URL}/rest/v1/events?or=${encodeURIComponent(filter)}&limit=1`;
      const response = await fetch(url, { headers });
      if (!response.ok) {
        applyHeaders(res, NO_STORE_HEADERS);
        return res
          .status(response.status)
          .json({ error: "Upstream error", status: response.status });
      }
      data = await response.json();
    } else {
      // Supabase returns at most 1000 rows per request by default, so page
      // through the table instead of silently dropping everything past that.
      data = [];
      for (let page = 0; page < MAX_PAGES; page++) {
        const offset = data.length;
        const url = `${SUPABASE_URL}/rest/v1/events?select=*&order=id.asc&limit=${PAGE_SIZE}&offset=${offset}`;
        const response = await fetch(url, {
          headers: { ...headers, Prefer: "count=exact" },
        });
        if (!response.ok) {
          applyHeaders(res, NO_STORE_HEADERS);
          return res
            .status(response.status)
            .json({ error: "Upstream error", status: response.status });
        }
        const rows = await response.json();
        // Content-Range looks like "0-999/2345"; the part after "/" is the row count.
        const total = parseInt(
          (response.headers.get("content-range") || "").split("/")[1],
          10
        );
        if (!Array.isArray(rows) || rows.length === 0) break;
        data.push(...rows);
        if (Number.isFinite(total)) {
          if (data.length >= total) break;
        } else if (rows.length < PAGE_SIZE) {
          break; // no count from the server: a short page means the end
        }
      }
    }

    // Dates, food, places and duplicates are worked out here once, so every
    // browser gets events ready to filter and draw.
    const events = processEvents(data);

    applyHeaders(res, CORS_HEADERS);
    applyHeaders(res, CDN_CACHE_HEADERS);

    return res.status(200).json(events);
  } catch (err) {
    applyHeaders(res, NO_STORE_HEADERS);
    return res.status(502).json({ error: "Failed to fetch events" });
  }
}
