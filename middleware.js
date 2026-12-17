const RATE_LIMIT_WINDOW_MS = 60_000;

// Requests per minute per IP address.
// The plain event list (/api/events with no query) is what every page load asks
// for, and Vercel's CDN answers it from a one-minute copy, so it hardly costs a
// database call. Campus Wi-Fi puts many students behind a few shared addresses,
// so this limit is high enough for a whole lunchtime crowd on one address.
// Anything else (a ?id= lookup, or a query string that skips the CDN copy) goes
// to Supabase every time, so it keeps the old, tighter limit.
const LIMITS = {
  list: 600,
  other: 60,
};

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

export default function middleware(request) {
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
