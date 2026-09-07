import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/server/store.js';
import { runRace } from '../src/server/race.js';

let store: Store;
let directory: string;
let now: number;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'holdfast-test-'));
  now = 1000000;
  store = new Store(join(directory, 'test.db'), () => now);
});
afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

describe('reservation guarantees', () => {
  it('reserves a group and calculates its price from inventory', () => {
    const result = store.hold('alice', 'request-1', ['A1', 'C1']);
    expect(result.hold).toMatchObject({
      seats: ['A1', 'C1'],
      total: 10200,
      expiresAt: now + 120000,
    });
    expect(
      store
        .state('alice')
        .seats.filter((s) => s.status === 'yours')
        .map((s) => s.id),
    ).toEqual(['A1', 'C1']);
    expect(store.state('bob').seats.find((s) => s.id === 'A1')?.status).toBe('held');
  });
  it('rejects a partly unavailable group without claiming the other seat', () => {
    store.hold('alice', 'a', ['A1']);
    expect(() => store.hold('bob', 'b', ['A1', 'A2'])).toThrow('Someone reached');
    expect(store.state('bob').seats.find((s) => s.id === 'A2')?.status).toBe('available');
    expect(store.state('bob').activity).toEqual([]);
  });
  it('replays the original hold without extending its deadline', () => {
    const original = store.hold('alice', 'same-key', ['A1', 'A2']);
    now += 70000;
    const replay = store.hold('alice', 'same-key', ['A2', 'A1']);
    expect(replay.hold).toEqual(original.hold);
    expect(replay.replayed).toBe(true);
    expect(store.state('alice').activity).toHaveLength(1);
  });
  it('rejects a retry key reused for different seats', () => {
    store.hold('alice', 'key', ['A1']);
    expect(() => store.hold('alice', 'key', ['A2'])).toThrow('different request');
  });
  it('scopes retry keys and hold ownership to the session', () => {
    const a = store.hold('alice', 'shared', ['A1']).hold!;
    const b = store.hold('bob', 'shared', ['A2']).hold!;
    expect(a.id).not.toBe(b.id);
    expect(() => store.confirm('bob', 'guess', a.id)).toThrow('not available in your session');
    expect(() => store.release('bob', 'guess', a.id)).toThrow('not available in your session');
    expect(store.state('bob').hold?.seats).toEqual(['A2']);
  });
  it('permits confirmation before the deadline and returns one booking across retries', () => {
    const hold = store.hold('alice', 'h', ['E1']).hold!;
    now = hold.expiresAt - 1;
    const first = store.confirm('alice', 'c', hold.id);
    expect(store.confirm('alice', 'c', hold.id)).toEqual({ ...first, replayed: true });
    expect(store.confirm('alice', 'different-key', hold.id).booking?.id).toBe(first.booking?.id);
    expect(store.state('alice').bookings).toHaveLength(1);
    expect(store.state('alice').seats.find((s) => s.id === 'E1')?.status).toBe('booked');
  });
  it('expires exactly at the deadline and prevents confirmation of a reassigned seat', () => {
    const old = store.hold('alice', 'old', ['A1']).hold!;
    now = old.expiresAt;
    expect(() => store.confirm('alice', 'late', old.id)).toThrow('hold has ended');
    store.hold('bob', 'new', ['A1']);
    expect(() => store.confirm('alice', 'late', old.id)).toThrow('hold has ended');
    expect(store.state('bob').hold?.seats).toEqual(['A1']);
    expect(store.state('alice').bookings).toHaveLength(0);
  });
  it('releases the full group and does not release a confirmed booking', () => {
    const hold = store.hold('alice', 'h', ['A1', 'A2']).hold!;
    store.release('alice', 'r', hold.id);
    expect(
      store
        .state('alice')
        .seats.filter((s) => ['A1', 'A2'].includes(s.id))
        .every((s) => s.status === 'available'),
    ).toBe(true);
    const next = store.hold('alice', 'next', ['A1']).hold!;
    store.confirm('alice', 'c', next.id);
    expect(() => store.release('alice', 'no', next.id)).toThrow('confirmed reservation');
  });
  it('retains receipts across connections and server restarts', () => {
    const h = store.hold('alice', 'hold', ['A1']).hold!;
    const booking = store.confirm('alice', 'confirm', h.id).booking;
    store.close();
    store = new Store(join(directory, 'test.db'), () => now);
    expect(store.confirm('alice', 'confirm', h.id).booking).toEqual(booking);
    expect(store.state('alice').bookings).toHaveLength(1);
  });
  it('allows only one active hold per session and rejects duplicate seats', () => {
    expect(() => store.hold('alice', 'invalid', ['A1', 'A1'])).toThrow('distinct seats');
    store.hold('alice', 'one', ['A1']);
    expect(() => store.hold('alice', 'two', ['A2'])).toThrow('current hold');
  });
  it('enforces one winning transaction across eight independent database connections', async () => {
    const initial = store.state('observer').seats;
    const result = await runRace(store);
    expect(result).toMatchObject({
      winners: 1,
      conflicts: 7,
      errors: 0,
      occupiedSeats: 1,
      passed: true,
    });
    expect(store.state('observer').seats).toEqual(initial);
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM shows').get()?.n).toBe(1);
  });
});
