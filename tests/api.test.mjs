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

test('a Supabase error becomes a 502 that is not cached and does not echo its status', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response('nope', { status: 401 });
  try {
    for (const query of [{}, { id: 'a' }]) {
      const res = await call(query);
      assert.equal(res.statusCode, 502);
      assert.deepEqual(res.body, { error: 'Upstream error' });
      assert.match(res.headers['cache-control'], /no-store/);
    }
  } finally {
    globalThis.fetch = real;
  }
});

test('a stuck Supabase request is given up, not waited on forever', async () => {
  const real = globalThis.fetch;
  let signal;
  globalThis.fetch = async (url, opts) => { signal = opts.signal; throw new DOMException('timed out', 'TimeoutError'); };
  try {
    const res = await call();
    assert.ok(signal instanceof AbortSignal);
    assert.equal(res.statusCode, 502);
  } finally {
    globalThis.fetch = real;
  }
});

test('a very long ?id= is refused before Supabase is asked', async () => {
  calls.length = 0;
  const res = await call({ id: 'x'.repeat(3000) });
  assert.equal(res.statusCode, 400);
  assert.equal(calls.length, 0);
});

test('?id= given twice uses the first', async () => {
  calls.length = 0;
  const res = await call({ id: ['a', 'b'] });
  assert.equal(res.statusCode, 200);
  assert.match(decodeURIComponent(calls[0]), /link\.eq\."a",id\.eq\."a"/);
});
