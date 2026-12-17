// Tests for the API rate limit in middleware.js. Run with `npm test`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// middleware.js is an ES module in a folder without "type": "module", so load
// its text as one. Each load gets fresh counters.
const SOURCE = readFileSync(new URL('../middleware.js', import.meta.url), 'utf8');
let loads = 0;
const loadMiddleware = async () =>
  (await import(`data:text/javascript,${encodeURIComponent(`${SOURCE}\n// load ${loads++}`)}`)).default;

const req = (path, ip = '10.0.0.1', method = 'GET') =>
  new Request(`https://food.example${path}`, { method, headers: { 'x-forwarded-for': `${ip}, 70.0.0.1` } });

const hit = (mw, path, ip, times) => {
  let last;
  for (let i = 0; i < times; i++) last = mw(req(path, ip));
  return last;
};

test('the plain event list allows a campus-sized crowd on one address', async () => {
  const mw = await loadMiddleware();
  assert.equal(hit(mw, '/api/events', '10.0.0.1', 600), undefined);
  const blocked = mw(req('/api/events'));
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get('cache-control'), 'no-store');
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  // Another address has its own count.
  assert.equal(mw(req('/api/events', '10.0.0.2')), undefined);
});

test('lookups and query strings keep the tighter limit', async () => {
  const mw = await loadMiddleware();
  assert.equal(hit(mw, '/api/events?id=ev_1', '10.0.0.3', 60), undefined);
  assert.equal(mw(req('/api/events?nocache=1', '10.0.0.3')).status, 429);
  // The list is counted apart, so it still works for that address.
  assert.equal(mw(req('/api/events', '10.0.0.3')), undefined);
});

test('a POST to the list counts as "other"', async () => {
  const mw = await loadMiddleware();
  for (let i = 0; i < 60; i++) assert.equal(mw(req('/api/events', '10.0.0.4', 'POST')), undefined);
  assert.equal(mw(req('/api/events', '10.0.0.4', 'POST')).status, 429);
});
