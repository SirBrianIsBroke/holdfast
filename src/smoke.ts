import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './server/store.js';
import { createApp } from './server/app.js';

const directory = mkdtempSync(join(tmpdir(), 'holdfast-production-'));
const store = new Store(join(directory, 'smoke.db'));
const app = await createApp(store);
try {
  const page = await app.inject({ method: 'GET', url: '/' });
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /Holdfast/);
  const state = await app.inject({ method: 'GET', url: '/api/state' });
  const cookie = String(state.headers['set-cookie']).split(';')[0];
  const race = await app.inject({
    method: 'POST',
    url: '/api/race',
    headers: { cookie, 'content-type': 'application/json' },
    payload: {},
  });
  assert.equal(race.statusCode, 200);
  assert.equal(race.json().passed, true);
  console.log('Compiled app: page served; contention test passed.');
} finally {
  await app.close();
  store.close();
  rmSync(directory, { recursive: true, force: true });
}
