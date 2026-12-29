import { afterEach, beforeEach, expect, it } from 'vitest';
import { Store } from '../src/server/store.js';
import { createApp } from '../src/server/app.js';

let store: Store;
let app: Awaited<ReturnType<typeof createApp>>;
let cookie: string;
beforeEach(async () => {
  store = new Store(':memory:');
  app = await createApp(store);
  const response = await app.inject({ method: 'GET', url: '/api/state' });
  cookie = String(response.headers['set-cookie']).split(';')[0];
});
afterEach(async () => {
  await app.close();
  store.close();
});

const headers = () => ({
  cookie,
  'idempotency-key': 'request-123',
  origin: 'http://127.0.0.1:5179',
});

it('issues an HttpOnly session and does not expose other sessions in the state', async () => {
  const initial = await app.inject({ method: 'GET', url: '/api/state' });
  expect(initial.headers['set-cookie']).toContain('HttpOnly; SameSite=Strict');
  await app.inject({
    method: 'POST',
    url: '/api/holds',
    headers: headers(),
    payload: { seats: ['A1'] },
  });
  const other = await app.inject({ method: 'GET', url: '/api/state' });
  expect(other.json().hold).toBe(null);
  expect(other.json().activity).toEqual([]);
  expect(JSON.stringify(other.json())).not.toContain(cookie.split('=')[1]);
});
it('rejects client supplied prices, unknown seats, and missing retry keys', async () => {
  for (const payload of [{ seats: ['A1'], total: 1 }, { seats: ['Z99'] }]) {
    expect(
      (await app.inject({ method: 'POST', url: '/api/holds', headers: headers(), payload }))
        .statusCode,
    ).toBe(400);
  }
  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/api/holds',
        headers: { cookie },
        payload: { seats: ['A1'] },
      })
    ).statusCode,
  ).toBe(400);
});
it('rejects cross site and unauthenticated mutations', async () => {
  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/api/holds',
        headers: { ...headers(), origin: 'https://attacker.example' },
        payload: { seats: ['A1'] },
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/api/holds',
        payload: { seats: ['A1'] },
        headers: { 'idempotency-key': 'abcdefgh' },
      })
    ).statusCode,
  ).toBe(401);
});
it('returns a durable receipt when a confirmation is retried over HTTP', async () => {
  const held = await app.inject({
    method: 'POST',
    url: '/api/holds',
    headers: headers(),
    payload: { seats: ['A1'] },
  });
  const confirm = {
    method: 'POST' as const,
    url: '/api/confirm',
    headers: { ...headers(), 'idempotency-key': 'confirm-123' },
    payload: { holdId: held.json().hold.id },
  };
  const first = await app.inject(confirm);
  const second = await app.inject(confirm);
  expect(first.statusCode).toBe(200);
  expect(second.json()).toEqual({ ...first.json(), replayed: true });
});

it('blocks cross-origin reads before issuing a session', async () => {
  const result = await app.inject({
    url: '/api/state',
    headers: { 'sec-fetch-site': 'same-site' },
  });
  expect(result.statusCode).toBe(403);
  expect(result.headers['set-cookie']).toBeUndefined();
});

it('rejects two session cookies on a write', async () => {
  const response = await app.inject({
    method: 'POST',
    url: '/api/holds',
    headers: { ...headers(), cookie: `${cookie}; ${cookie}` },
    payload: { seats: ['A1'] },
  });
  expect(response.statusCode).toBe(401);
});
it('requires an empty object to start a race', async () => {
  const response = await app.inject({
    method: 'POST',
    url: '/api/race',
    headers: headers(),
    payload: { other: true },
  });
  expect(response.statusCode).toBe(400);
});
