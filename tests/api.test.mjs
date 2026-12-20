// Tests for the event list endpoint, api/events.js, with Supabase faked.
// Run with `npm test`.

process.env.TZ = 'UTC';
process.env.SUPABASE_URL = 'https://db.example';
process.env.SUPABASE_ANON_KEY = 'anon-key';

import { test } from 'node:test';
import assert from 'node:assert/strict';

// Fake Supabase: answers the paged list and the ?id= lookup from these rows.
const ROWS = [
  { id: 'a', title: 'Free pizza', date: 'Dec 18, 2026 6 PM - 8 PM', description: 'Location: The Commons \u2014 Pizza', link: 'https://my.umbc.edu/events/1', category: 'food_event', food_keyword: 'pizza', updated_at: '2026-12-17T10:00:00Z' },
  { id: 'b', title: 'Free Pizza', date: 'Dec 18, 2026 6 PM', description: 'Pizza', link: 'https://my3.my.umbc.edu/events/1', category: 'campus_event' },
  { id: 'c', title: 'Grades due', date: '12/20/2026', category: 'important_date' },
];
const calls = [];
globalThis.fetch = async (url) => {
  calls.push(String(url));
  const u = new URL(url);
  let rows = ROWS;
  if (u.searchParams.get('or')) rows = ROWS.slice(0, 1);
  else {
    const offset = +u.searchParams.get('offset') || 0;
    rows = ROWS.slice(offset, offset + 1000);
  }
  return new Response(JSON.stringify(rows), { status: 200, headers: { 'content-range': `0-${rows.length - 1}/${ROWS.length}` } });
};

const { default: handler } = await import('../api/events.js');

function call(query = {}) {
  const res = {
    headers: {},
    statusCode: 0,
    body: undefined,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(b) { this.body = JSON.parse(JSON.stringify(b)); return this; },
    end() { return this; },
  };
  return handler({ method: 'GET', query }, res).then(() => res);
}

test('the list comes back processed: dates, food, places, one copy of each event', async () => {
  calls.length = 0;
  const res = await call();
  assert.equal(res.statusCode, 200);
  assert.equal(calls.length, 1, 'one Supabase request for a small table');
  assert.equal(res.body.length, 2, 'the two Free pizza rows are merged');
  const pizza = res.body.find((e) => e.id === 'a');
  assert.equal(pizza.start, '2026-12-18T23:00:00Z'); // 6 PM in Baltimore
  assert.equal(pizza.end, '2026-12-19T01:00:00Z');
  assert.equal(pizza.location, 'The Commons');
  assert.equal(pizza.area, 'The Commons');
  assert.deepEqual(pizza.food_items, ['Pizza']);
  assert.equal(pizza.description, 'Pizza');
  assert.ok(pizza.alt_keys.includes('b'));
  const deadline = res.body.find((e) => e.id === 'c');
  assert.equal(deadline.start, '2026-12-20T14:00:00Z'); // a day with no time: 9 AM
  assert.equal('timed' in deadline, false);
});

test('browsers and the CDN may each keep the list for a minute', async () => {
  const res = await call();
  assert.equal(res.headers['cache-control'], 'public, max-age=60, s-maxage=60, stale-while-revalidate=300');
});

test('?id= returns that one event, processed too', async () => {
  const res = await call({ id: 'a' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0].start, '2026-12-18T23:00:00Z');
});

test('a Supabase error is passed on and not cached', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response('nope', { status: 503 });
  try {
    const res = await call();
    assert.equal(res.statusCode, 503);
    assert.match(res.headers['cache-control'], /no-store/);
  } finally {
    globalThis.fetch = real;
  }
});
