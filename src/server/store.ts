import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import type { AppState, Booking, Hold, Receipt } from '../shared/types.js';

export const SHOW = 'in-the-static';
export class DomainError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

interface HoldRow {
  id: string;
  owner: string;
  show_id: string;
  expires_at: number;
  status: Hold['status'];
  total: number;
}
interface BookingRow {
  id: string;
  hold_id: string;
  total: number;
  created_at: number;
}
interface SeatRow {
  id: string;
  row_name: string;
  number: number;
  price: number;
  hold_id: string | null;
  status: string | null;
  owner: string | null;
}

export class Store {
  readonly db: DatabaseSync;
  constructor(
    public path: string,
    private clock = Date.now,
    public ttl = 120000,
    initialize = true,
  ) {
    this.db = new DatabaseSync(path, { timeout: 5000 });
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    if (initialize) {
      this.db.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS shows (id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS holds (
          id TEXT PRIMARY KEY, show_id TEXT NOT NULL REFERENCES shows(id), owner TEXT NOT NULL,
          expires_at INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('held','expired','released','confirmed')),
          total INTEGER NOT NULL CHECK(total >= 0)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS one_active_hold ON holds(owner, show_id) WHERE status = 'held';
        CREATE INDEX IF NOT EXISTS expiring_holds ON holds(status, expires_at);
        CREATE TABLE IF NOT EXISTS seats (
          show_id TEXT NOT NULL REFERENCES shows(id), id TEXT NOT NULL, row_name TEXT NOT NULL,
          number INTEGER NOT NULL, price INTEGER NOT NULL CHECK(price >= 0), hold_id TEXT REFERENCES holds(id),
          PRIMARY KEY(show_id, id)
        );
        CREATE TABLE IF NOT EXISTS hold_seats (
          hold_id TEXT NOT NULL REFERENCES holds(id), seat_id TEXT NOT NULL,
          price INTEGER NOT NULL, PRIMARY KEY(hold_id, seat_id)
        );
        CREATE TABLE IF NOT EXISTS bookings (
          id TEXT PRIMARY KEY, hold_id TEXT NOT NULL UNIQUE REFERENCES holds(id),
          total INTEGER NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS requests (
          owner TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL, response TEXT NOT NULL,
          PRIMARY KEY(owner, key)
        );
        CREATE TABLE IF NOT EXISTS activity (
          id INTEGER PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL, at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS activity_owner ON activity(owner, id);
      `);
      this.seed();
    }
  }

  close() {
    this.db.close();
  }

  private atomic<T>(fn: (now: number) => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const now = this.clock();
      this.expire(now);
      const result = fn(now);
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private log(owner: string, kind: string, detail: string, at: number) {
    this.db
      .prepare('INSERT INTO activity(owner,kind,detail,at) VALUES(?,?,?,?)')
      .run(owner, kind, detail, at);
  }

  private expire(now: number) {
    const expired = this.db
      .prepare("SELECT * FROM holds WHERE status='held' AND expires_at<=?")
      .all(now) as unknown as HoldRow[];
    for (const hold of expired) {
      this.db.prepare('UPDATE seats SET hold_id=NULL WHERE hold_id=?').run(hold.id);
      this.db.prepare("UPDATE holds SET status='expired' WHERE id=?").run(hold.id);
      this.log(hold.owner, 'EXPIRED', 'Hold elapsed. Seats returned to inventory.', now);
    }
  }

  private seed() {
    this.atomic((now) => {
      if (this.db.prepare('SELECT id FROM shows WHERE id=?').get(SHOW)) return;
      this.db.prepare('INSERT INTO shows VALUES(?)').run(SHOW);
      const sold = new Set(['A3', 'A4', 'B6', 'B7', 'C2', 'D5', 'D6', 'F8']);
      const seededId = 'fixture-booking';
      this.db
        .prepare('INSERT INTO holds VALUES(?,?,?,?,?,?)')
        .run(seededId, SHOW, 'fixture', now, 'confirmed', 0);
      for (const row of 'ABCDEF') {
        for (let number = 1; number <= 8; number++) {
          const id = `${row}${number}`;
          const price = 'AB'.includes(row) ? 5800 : 'CD'.includes(row) ? 4400 : 3200;
          this.db
            .prepare('INSERT INTO seats VALUES(?,?,?,?,?,?)')
            .run(SHOW, id, row, number, price, sold.has(id) ? seededId : null);
        }
      }
    });
  }

  private holdView(row: HoldRow): Hold {
    const seats = this.db
      .prepare('SELECT seat_id FROM hold_seats WHERE hold_id=? ORDER BY seat_id')
      .all(row.id);
    return {
      id: row.id,
      seats: seats.map((s) => String(s.seat_id)),
      total: row.total,
      status: row.status,
      expiresAt: row.expires_at,
    };
  }

  private bookingView(row: BookingRow): Booking {
    const seats = this.db
      .prepare('SELECT seat_id FROM hold_seats WHERE hold_id=? ORDER BY seat_id')
      .all(row.hold_id);
    return {
      id: row.id,
      holdId: row.hold_id,
      total: row.total,
      createdAt: row.created_at,
      seats: seats.map((s) => String(s.seat_id)),
    };
  }

  private owned(owner: string, id: string): HoldRow {
    const hold = this.db
      .prepare('SELECT * FROM holds WHERE id=? AND owner=?')
      .get(id, owner) as unknown as HoldRow | undefined;
    if (!hold)
      throw new DomainError(404, 'NOT_FOUND', 'This hold is not available in your session.');
    return hold;
  }

  private command(
    owner: string,
    key: string,
    payload: unknown,
    action: (now: number) => Receipt,
  ): Receipt {
    return this.atomic((now) => {
      const fingerprint = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
      const previous = this.db
        .prepare('SELECT fingerprint,response FROM requests WHERE owner=? AND key=?')
        .get(owner, key);
      if (previous) {
        if (previous.fingerprint !== fingerprint)
          throw new DomainError(
            409,
            'KEY_REUSED',
            'That retry key belongs to a different request.',
          );
        return { ...JSON.parse(String(previous.response)), replayed: true } as Receipt;
      }
      const receipt = action(now);
      this.db
        .prepare('INSERT INTO requests VALUES(?,?,?,?)')
        .run(owner, key, fingerprint, JSON.stringify(receipt));
      return receipt;
    });
  }

  hold(owner: string, key: string, seatIds: string[], show = SHOW): Receipt {
    const ids = [...new Set(seatIds)].sort();
    if (!ids.length || ids.length > 4 || ids.length !== seatIds.length)
      throw new DomainError(400, 'BAD_SEATS', 'Choose one to four distinct seats.');
    return this.command(owner, key, ['hold', show, ids], (now) => {
      if (
        this.db
          .prepare("SELECT id FROM holds WHERE owner=? AND show_id=? AND status='held'")
          .get(owner, show)
      ) {
        throw new DomainError(409, 'ACTIVE_HOLD', 'Release or finish your current hold first.');
      }
      const seats = ids.map((id) =>
        this.db.prepare('SELECT * FROM seats WHERE show_id=? AND id=?').get(show, id),
      ) as unknown as (SeatRow | undefined)[];
      if (seats.some((s) => !s))
        throw new DomainError(400, 'BAD_SEATS', 'One of those seats does not exist.');
      if (seats.some((s) => s!.hold_id))
        throw new DomainError(
          409,
          'SEAT_TAKEN',
          'Someone reached one of those seats first. Choose another spot.',
        );
      const total = seats.reduce((sum, s) => sum + s!.price, 0);
      const id = randomUUID();
      this.db
        .prepare('INSERT INTO holds VALUES(?,?,?,?,?,?)')
        .run(id, show, owner, now + this.ttl, 'held', total);
      for (const seat of seats as SeatRow[]) {
        const changed = this.db
          .prepare('UPDATE seats SET hold_id=? WHERE show_id=? AND id=? AND hold_id IS NULL')
          .run(id, show, seat.id);
        if (changed.changes !== 1)
          throw new DomainError(409, 'SEAT_TAKEN', 'That seat was just claimed.');
        this.db.prepare('INSERT INTO hold_seats VALUES(?,?,?)').run(id, seat.id, seat.price);
      }
      this.log(
        owner,
        'HELD',
        `${ids.join(', ')} reserved together for ${this.ttl / 1000} seconds.`,
        now,
      );
      return { hold: this.holdView(this.owned(owner, id)), replayed: false };
    });
  }

  confirm(owner: string, key: string, id: string): Receipt {
    return this.command(owner, key, ['confirm', id], (now) => {
      const hold = this.owned(owner, id);
      const prior = this.db.prepare('SELECT * FROM bookings WHERE hold_id=?').get(id) as unknown as
        BookingRow | undefined;
      if (prior) return { booking: this.bookingView(prior), replayed: true };
      if (hold.status !== 'held' || hold.expires_at <= now)
        throw new DomainError(410, 'HOLD_ENDED', 'This hold has ended. Pick your seats again.');
      const booking: BookingRow = {
        id: randomUUID(),
        hold_id: id,
        total: hold.total,
        created_at: now,
      };
      this.db
        .prepare('INSERT INTO bookings VALUES(?,?,?,?)')
        .run(booking.id, id, booking.total, now);
      this.db.prepare("UPDATE holds SET status='confirmed' WHERE id=?").run(id);
      this.log(
        owner,
        'CONFIRMED',
        'Reservation committed. Retrying returns this same receipt.',
        now,
      );
      return { booking: this.bookingView(booking), replayed: false };
    });
  }

  release(owner: string, key: string, id: string): Receipt {
    return this.command(owner, key, ['release', id], (now) => {
      const hold = this.owned(owner, id);
      if (hold.status === 'confirmed')
        throw new DomainError(
          409,
          'BOOKED',
          'A confirmed reservation cannot be released as a hold.',
        );
      if (hold.status === 'held') {
        this.db.prepare('UPDATE seats SET hold_id=NULL WHERE hold_id=?').run(id);
        this.db.prepare("UPDATE holds SET status='released' WHERE id=?").run(id);
        this.log(owner, 'RELEASED', 'Hold released. Every seat is available again.', now);
      }
      return { hold: this.holdView(this.owned(owner, id)), replayed: false };
    });
  }

  state(owner: string): AppState {
    return this.atomic((now) => {
      const rows = this.db
        .prepare(
          'SELECT s.*,h.status,h.owner FROM seats s LEFT JOIN holds h ON h.id=s.hold_id WHERE s.show_id=? ORDER BY s.row_name,s.number',
        )
        .all(SHOW) as unknown as SeatRow[];
      const ownHold = this.db
        .prepare("SELECT * FROM holds WHERE owner=? AND show_id=? AND status='held'")
        .get(owner, SHOW) as unknown as HoldRow | undefined;
      const bookings = this.db
        .prepare(
          'SELECT b.* FROM bookings b JOIN holds h ON h.id=b.hold_id WHERE h.owner=? AND h.show_id=? ORDER BY b.created_at DESC',
        )
        .all(owner, SHOW) as unknown as BookingRow[];
      return {
        serverNow: now,
        show: {
          id: SHOW,
          title: 'In the Static',
          venue: 'The Signal Room',
          startsAt: '2026-11-15T01:00:00Z',
          timezone: 'America/New_York',
          currency: 'USD',
        },
        seats: rows.map((s) => ({
          id: s.id,
          row: s.row_name,
          number: s.number,
          price: s.price,
          status: !s.hold_id
            ? 'available'
            : s.status === 'confirmed'
              ? 'booked'
              : s.owner === owner
                ? 'yours'
                : 'held',
        })),
        hold: ownHold ? this.holdView(ownHold) : null,
        bookings: bookings.map((b) => this.bookingView(b)),
        activity: this.db
          .prepare('SELECT id,kind,detail,at FROM activity WHERE owner=? ORDER BY id DESC LIMIT 12')
          .all(owner) as unknown as AppState['activity'],
      };
    });
  }
}
