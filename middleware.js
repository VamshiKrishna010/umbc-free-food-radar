const RATE_LIMIT_WINDOW_MS = 60_000;

// Requests per minute per IP address.
// The plain event list (/api/events with no query) is what every page load asks
// for, and Vercel's CDN answers it from a one-minute copy, so it hardly costs a
// database call. Campus Wi-Fi puts many students behind a few shared addresses,
// so this limit is high enough for a whole lunchtime crowd on one address.
// Anything else (a ?id= lookup, or another method) goes to Supabase every time,
// so it keeps the old, tighter limit. Other query strings are redirected below.
const LIMITS = {
  list: 600,
  other: 60,
};

// These counts live in memory, so each running copy of the middleware (Vercel
// starts several, in different regions, and new ones after a quiet spell) keeps
// its own. The limit stops one busy address from hammering a single copy; it is
// not a hard cap across all of Vercel.
const ipHits = new Map();

function cleanup() {
  const now = Date.now();
  for (const [key, entry] of ipHits) {
    if (now - entry.windowStart > RATE_LIMIT_WINDOW_MS * 2) {
      ipHits.delete(key);
    }
  }
}

function bucketFor(request) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  return request.method === "GET" && path === "/api/events" && url.search === "" ? "list" : "other";
}

// /api/events takes one option, ?id=. Any other query string ("?nocache=1",
// "?utm_source=...") would make Vercel's CDN keep a separate copy, so each new
// one would page through Supabase again. Send those to the plain list (or to
// just ?id=) instead. The redirect costs no database call, so it isn't counted.
function canonicalEventsUrl(request) {
  if (request.method !== "GET") return null;
  const url = new URL(request.url);
  if (url.pathname.replace(/\/+$/, "") !== "/api/events" || url.search === "") return null;
  const keys = [...url.searchParams.keys()];
  const id = url.searchParams.get("id");
  if (keys.length === 1 && keys[0] === "id" && id) return null;
  const target = new URL("/api/events", url);
  if (id) target.searchParams.set("id", id);
  return target;
}

export default function middleware(request) {
  const canonical = canonicalEventsUrl(request);
  if (canonical) {
    return new Response(null, {
      status: 308,
      headers: { Location: canonical.toString(), "Cache-Control": "public, max-age=3600" },
    });
  }

  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "unknown";

  const bucket = bucketFor(request);
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  let entry = ipHits.get(key);

  if (!entry || now - entry.windowStart > RATE_LIMIT_WINDOW_MS) {
    entry = { windowStart: now, count: 0 };
    ipHits.set(key, entry);
  }

  entry.count++;

  if (ipHits.size > 10_000) cleanup();

  if (entry.count > LIMITS[bucket]) {
    return new Response(JSON.stringify({ error: "Too many requests" }), {
      status: 429,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        // Same as the API's answers, so a page on another site sees the 429.
        "Access-Control-Allow-Origin": "*",
        "Retry-After": String(
          Math.ceil((entry.windowStart + RATE_LIMIT_WINDOW_MS - now) / 1000)
        ),
      },
    });
  }

  return undefined;
}

export const config = {
  matcher: ["/api/:path*"],
};
