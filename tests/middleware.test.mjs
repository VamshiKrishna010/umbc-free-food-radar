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
  assert.equal(blocked.headers.get('access-control-allow-origin'), '*');
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  // Another address has its own count.
  assert.equal(mw(req('/api/events', '10.0.0.2')), undefined);
});

test('lookups keep the tighter limit', async () => {
  const mw = await loadMiddleware();
  assert.equal(hit(mw, '/api/events?id=ev_1', '10.0.0.3', 60), undefined);
  assert.equal(mw(req('/api/events?id=ev_2', '10.0.0.3')).status, 429);
  // The list is counted apart, so it still works for that address.
  assert.equal(mw(req('/api/events', '10.0.0.3')), undefined);
});

test('other query strings are sent to the plain list, so they use the CDN copy', async () => {
  const mw = await loadMiddleware();
  for (const [path, to] of [
    ['/api/events?nocache=1', 'https://food.example/api/events'],
    ['/api/events?utm_source=insta&x=1', 'https://food.example/api/events'],
    ['/api/events/?a', 'https://food.example/api/events'],
    ['/api/events?id=', 'https://food.example/api/events'],
    ['/api/events?id=ev_1&nocache=1', 'https://food.example/api/events?id=ev_1'],
  ]) {
    const res = mw(req(path, '10.0.0.5'));
    assert.equal(res.status, 308, path);
    assert.equal(res.headers.get('location'), to, path);
  }
  // Redirects don't use up anyone's count, even far past the limit.
  assert.equal(hit(mw, '/api/events?nocache=1', '10.0.0.6', 700).status, 308);
  assert.equal(hit(mw, '/api/events?id=ev_1', '10.0.0.6', 60), undefined);
  // A plain ?id= lookup and other paths are left alone.
  assert.equal(mw(req('/api/events?id=ev_9', '10.0.0.7')), undefined);
  assert.equal(mw(req('/api/other?x=1', '10.0.0.7')), undefined);
  // A POST with a query string isn't redirected (it is answered 405 by the API).
  assert.equal(mw(req('/api/events?x=1', '10.0.0.7', 'POST')), undefined);
});

test('a POST to the list counts as "other"', async () => {
  const mw = await loadMiddleware();
  for (let i = 0; i < 60; i++) assert.equal(mw(req('/api/events', '10.0.0.4', 'POST')), undefined);
  assert.equal(mw(req('/api/events', '10.0.0.4', 'POST')).status, 429);
});
