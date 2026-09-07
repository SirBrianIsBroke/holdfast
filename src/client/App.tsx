import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppState, Booking, RaceResult, Receipt } from '../shared/types';

const money = (amount: number) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(amount / 100);
const time = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const countdown = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
type Command = { route: string; body: object; key: string };

function Mark() {
  return (
    <svg viewBox="0 0 30 30" fill="none" aria-hidden="true">
      <path d="M6 3v24M24 3v24M6 11h18M6 19h18" stroke="currentColor" strokeWidth="5" />
      <path d="M2 15h26" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}

function Poster() {
  return (
    <div className="poster" aria-hidden="true">
      <div className="poster-orbit orbit-one" />
      <div className="poster-orbit orbit-two" />
      <div className="poster-orbit orbit-three" />
      <div className="poster-ticket">
        <span>SIGNAL ROOM / ADMIT ONE</span>
        <strong>
          IN THE
          <br />
          <i>STATIC</i>
        </strong>
        <div className="ticket-waves">≋ ≋ ≋</div>
        <span>11.14.26 &nbsp; QUEENS, NY</span>
        <div className="barcode" />
      </div>
      <span className="poster-caption">AN EVENING BETWEEN THE FREQUENCIES.</span>
    </div>
  );
}

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [connected, setConnected] = useState(false);
  const [now, setNow] = useState(Date.now());
  const offset = useRef(0);
  const pending = useRef<Command | null>(null);
  const [retry, setRetry] = useState(false);
  const [lastConfirm, setLastConfirm] = useState<Command | null>(null);
  const [receipt, setReceipt] = useState<Booking | null>(null);
  const [race, setRace] = useState<RaceResult | null>(null);
  const [racing, setRacing] = useState(false);
  const requestVersion = useRef(0);
  const commandBusy = useRef(false);

  const refresh = useCallback(async () => {
    const version = ++requestVersion.current;
    try {
      const response = await fetch('/api/state');
      if (!response.ok) throw new Error('The box office is temporarily unavailable.');
      const next = (await response.json()) as AppState;
      if (version !== requestVersion.current) return;
      offset.current = next.serverNow - Date.now();
      setNow(Date.now());
      setState(next);
      setConnected(true);
      setSelected((current) =>
        current.filter((id) => next.seats.some((s) => s.id === id && s.status === 'available')),
      );
    } catch {
      if (version === requestVersion.current) setConnected(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const poll = window.setInterval(() => {
      if (!commandBusy.current) void refresh();
    }, 3000);
    const clock = window.setInterval(() => setNow(Date.now()), 250);
    const focus = () => {
      if (!commandBusy.current) void refresh();
    };
    window.addEventListener('focus', focus);
    return () => {
      clearInterval(poll);
      clearInterval(clock);
      window.removeEventListener('focus', focus);
    };
  }, [refresh]);

  const hold = state?.hold;
  const seconds = hold
    ? Math.min(120, Math.max(0, Math.ceil((hold.expiresAt - now - offset.current) / 1000)))
    : 0;
  const selectedSeats = state?.seats.filter((s) => selected.includes(s.id)) ?? [];
  const total = hold?.total ?? selectedSeats.reduce((sum, s) => sum + s.price, 0);
  const displayedSeats = hold?.seats ?? selected;
  const activeBooking = receipt ?? state?.bookings[0];
  const available = state?.seats.filter((s) => s.status === 'available').length ?? 0;

  const execute = async (command: Command) => {
    if (commandBusy.current) return;
    commandBusy.current = true;
    requestVersion.current += 1;
    pending.current = command;
    setBusy(true);
    setError('');
    setNotice('');
    setRetry(false);
    try {
      const response = await fetch(`/api/${command.route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': command.key },
        body: JSON.stringify(command.body),
      });
      const data = (await response.json()) as Receipt & { error?: string };
      if (!response.ok) {
        if (response.status < 500) pending.current = null;
        throw new Error(data.error ?? 'The request could not be completed.');
      }
      pending.current = null;
      if (data.booking) {
        setReceipt(data.booking);
        setLastConfirm(command);
      }
      if (command.route === 'holds') setSelected([]);
      setNotice(
        data.replayed
          ? 'Same request. Same receipt. No duplicate reservation.'
          : command.route === 'confirm'
            ? 'You’re in. Reservation confirmed.'
            : command.route === 'release'
              ? 'Seats released. The floor is yours again.'
              : 'Good choice. Your seats are held for two minutes.',
      );
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : 'Connection interrupted. Retry safely below.',
      );
      setRetry(pending.current !== null);
    } finally {
      await refresh();
      commandBusy.current = false;
      setBusy(false);
    }
  };
  const send = (route: string, body: object) =>
    void execute({ route, body, key: crypto.randomUUID() });

  const toggleSeat = (id: string) => {
    if (hold || busy || retry) return;
    setError('');
    if (!selected.includes(id) && selected.length >= 4) {
      setError('Four seats per hold. Bring the crew, just in smaller groups.');
      return;
    }
    setSelected((current) =>
      current.includes(id) ? current.filter((s) => s !== id) : [...current, id],
    );
  };

  const runRace = async () => {
    setRacing(true);
    setError('');
    try {
      const response = await fetch('/api/race', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const result = (await response.json()) as RaceResult & { error?: string };
      if (!response.ok) throw new Error(result.error ?? 'The contention test could not run.');
      setRace(result);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Test interrupted.');
    } finally {
      setRacing(false);
    }
  };

  return (
    <div className="shell">
      <a className="skip" href="#seats">
        Skip to seat selection
      </a>
      <header className="header">
        <a href="#" className="brand" aria-label="Holdfast home">
          <Mark />
          <strong>
            holdfast<span>✳</span>
          </strong>
        </a>
        <nav aria-label="Main">
          <a href="#seats">The box office</a>
          <a href="#under-the-hood">
            Under the hood <span>↗</span>
          </a>
        </nav>
        <span className="demo-badge">
          <i /> INTERACTIVE DEMO
        </span>
      </header>
      <main>
        <div className="intro">
          <p className="eyebrow">SIRBRIANS FORGE &nbsp; / &nbsp; NO. 010</p>
          <p>Good nights start with a seat.</p>
        </div>
        <section className="show" aria-labelledby="show-title">
          <div className="show-copy">
            <span className="show-tag">ONE ROOM. FORTY-EIGHT SEATS.</span>
            <h1 id="show-title">
              In the
              <br />
              <em>Static.</em>
            </h1>
            <p className="show-description">
              Odd time signatures. Familiar feelings.
              <br />
              An intimate evening of math rock & ambient sound.
            </p>
            <div className="show-details">
              <div>
                <span>WHEN</span>
                <strong>Sat, Nov 14</strong>
                <small>8:00 PM · New York time</small>
              </div>
              <div>
                <span>WHERE</span>
                <strong>The Signal Room</strong>
                <small>Queens, NYC · fictional venue</small>
              </div>
            </div>
          </div>
          <Poster />
        </section>
        <div className="marquee">
          <span>A SEAT WORTH KEEPING.</span>
          <i>✳</i>
          <span>NO DOUBLE BOOKINGS.</span>
          <i>✳</i>
          <span>TAKE YOUR TIME. WE’LL HOLD IT.</span>
          <i>✳</i>
        </div>

        {!state ? (
          <div className="loading" role="status">
            <h2>Opening the box office…</h2>
            <p>Connecting to the reservation service.</p>
            <button className="outline" onClick={() => void refresh()}>
              Try again ↻
            </button>
          </div>
        ) : (
          <section id="seats" className="booking-layout">
            <div className="seat-panel">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">01 / FIND YOUR SPOT</p>
                  <h2>
                    The best seat?
                    <br />
                    The one that’s yours.
                  </h2>
                </div>
                <span className="availability">
                  <b>{available}</b> of 48 available
                </span>
              </div>
              <div className="seat-map">
                <div className="stage">
                  <span>THE STAGE</span>
                  <svg viewBox="0 0 420 25" aria-hidden="true">
                    <path d="M5 22Q210 -15 415 22" />
                  </svg>
                </div>
                <div className="map-note">Close enough to hear the pick hit the string.</div>
                <div className="seat-rows" role="group" aria-label="Choose up to four seats">
                  {[...'ABCDEF'].map((row) => (
                    <div className="seat-row" key={row}>
                      <span className="row-label" aria-hidden="true">
                        {row}
                      </span>
                      {state.seats
                        .filter((s) => s.row === row)
                        .map((seat) => {
                          const picked = selected.includes(seat.id);
                          const status = picked ? 'selected' : seat.status;
                          return (
                            <button
                              key={seat.id}
                              className={`seat ${status} ${seat.number === 5 ? 'aisle' : ''}`}
                              aria-pressed={picked || seat.status === 'yours'}
                              aria-label={`${seat.id}, ${money(seat.price)}, ${status}`}
                              disabled={seat.status !== 'available' || !!hold || busy || retry}
                              title={`${seat.id} · ${money(seat.price)} · ${status}`}
                              onClick={() => toggleSeat(seat.id)}
                            >
                              <span>
                                {seat.status === 'booked'
                                  ? '×'
                                  : seat.status === 'held'
                                    ? '·'
                                    : picked || seat.status === 'yours'
                                      ? '✓'
                                      : seat.number}
                              </span>
                            </button>
                          );
                        })}
                      <span className="row-price">
                        {money(row < 'C' ? 5800 : row < 'E' ? 4400 : 3200)}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="seat-legend">
                  <span>
                    <i /> Available
                  </span>
                  <span>
                    <i className="legend-selected" /> Your pick
                  </span>
                  <span>
                    <i className="legend-held" /> Held
                  </span>
                  <span>
                    <i className="legend-booked">×</i> Booked
                  </span>
                </div>
              </div>
              <div className="map-footer">
                <span className={connected ? 'online' : 'offline'}>
                  <i />
                  {connected ? 'Inventory connected' : 'Reconnecting to inventory'}
                </span>
                <span>Updates every 3 seconds</span>
              </div>
              <div className="how-it-works">
                <div>
                  <b>01</b>
                  <strong>Choose up to four.</strong>
                  <p>Front row energy or a little breathing room.</p>
                </div>
                <div>
                  <b>02</b>
                  <strong>Make it a hold.</strong>
                  <p>Two minutes to decide. One group, all together.</p>
                </div>
                <div>
                  <b>03</b>
                  <strong>You’re on the list.</strong>
                  <p>Confirm once. A retry gets the same reservation.</p>
                </div>
              </div>
            </div>

            <aside className="checkout" aria-label="Your reservation">
              <div className="checkout-top">
                <p className="eyebrow">02 / MAKE IT YOURS</p>
                <span>↘</span>
              </div>
              <h2>{hold ? 'A little time.\nA good night.' : 'Your night,\non hold.'}</h2>
              <p className="checkout-sub">In the Static · The Signal Room</p>
              <div className="hold-clock">
                <span>{hold ? 'TIME LEFT ON YOUR HOLD' : 'YOUR HOLD WINDOW'}</span>
                <strong className={hold && seconds < 30 ? 'urgent' : ''}>
                  {hold ? countdown(seconds) : '2:00'}
                </strong>
                <div className="clock-track">
                  <i style={{ width: `${hold ? (seconds / 120) * 100 : 100}%` }} />
                </div>
                <small>
                  {hold
                    ? seconds > 0
                      ? 'The server keeps the clock. These seats are yours for now.'
                      : 'Time’s up. Inventory is refreshing.'
                    : 'The timer starts when you hold your seats.'}
                </small>
              </div>
              <div className="selection">
                <span>YOUR SEATS</span>
                <div>
                  {displayedSeats.length ? (
                    displayedSeats.map((id) => <b key={id}>{id}</b>)
                  ) : (
                    <p>Pick something good on the left.</p>
                  )}
                </div>
              </div>
              <div className="total">
                <span>
                  {displayedSeats.length} {displayedSeats.length === 1 ? 'seat' : 'seats'} · USD
                </span>
                <strong>
                  {money(total)}
                  <small>.00</small>
                </strong>
              </div>
              <p className="fee-note">No fees. No payment details. This is a demo.</p>
              {hold ? (
                <>
                  <button
                    className="primary"
                    disabled={busy || seconds === 0 || retry}
                    onClick={() => send('confirm', { holdId: hold.id })}
                  >
                    {busy ? 'Working…' : 'Confirm demo reservation'} <span>↗</span>
                  </button>
                  <button
                    className="text-button"
                    disabled={busy || retry}
                    onClick={() => send('release', { holdId: hold.id })}
                  >
                    Release these seats
                  </button>
                </>
              ) : (
                <button
                  className="primary"
                  disabled={!selected.length || busy || retry || !connected}
                  onClick={() => send('holds', { seats: selected })}
                >
                  {busy ? 'Holding…' : 'Hold these seats'} <span>↗</span>
                </button>
              )}
              <p className="selection-hint">
                Prices and availability are checked again when you reserve.
              </p>
              {activeBooking && (
                <div className="booking-receipt">
                  <span className="eyebrow">YOU’RE ON THE LIST ✓</span>
                  <strong>
                    {activeBooking.seats.join(' / ')} <small>{money(activeBooking.total)}</small>
                  </strong>
                  <p>Reservation {activeBooking.id.slice(0, 8).toUpperCase()}</p>
                  {lastConfirm && (
                    <button
                      className="text-button"
                      disabled={busy || retry}
                      onClick={() => void execute(lastConfirm)}
                    >
                      Replay confirmation ↻
                    </button>
                  )}
                </div>
              )}
            </aside>
          </section>
        )}

        <div className="messages" aria-live="polite" aria-atomic="true">
          {notice && <p className="notice">✓ {notice}</p>}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {retry && (
            <button
              className="outline"
              disabled={busy}
              onClick={() => pending.current && void execute(pending.current)}
            >
              Retry the same request ↻
            </button>
          )}
        </div>
        <section className="engineering" id="under-the-hood">
          <div className="engineering-title">
            <p className="eyebrow">03 / THE PART YOU DON’T SEE</p>
            <h2>
              Eight people.
              <br />
              <em>One last seat.</em>
            </h2>
            <p>
              Someone clicks. Someone else clicks. A tab freezes. A request retries. The reservation
              still has to make sense.
            </p>
            <p className="race-description">
              Run eight independent database connections against one isolated test seat. The result
              comes from actual commits and conflicts. Your selection stays yours.
            </p>
            <button
              className="race-button"
              disabled={racing || !state}
              onClick={() => void runRace()}
            >
              {racing ? 'Clients competing…' : 'Run the contention test'} <span>↗</span>
            </button>
            <small>Local SQLite transactions · isolated test inventory</small>
          </div>
          <div className="race-panel">
            <div className="race-head">
              <span>CONTENTION RECEIPT</span>
              <b className={race ? (race.passed ? 'pass' : 'fail') : ''}>
                {racing
                  ? 'RUNNING'
                  : race
                    ? race.passed
                      ? 'VERIFIED'
                      : 'INVESTIGATE'
                    : 'AWAITING RUN'}
              </b>
            </div>
            <div className={`race-clients ${racing ? 'running' : ''}`}>
              {Array.from({ length: 8 }, (_, i) => (
                <div key={i} className={race?.outcomes[i]?.outcome === 'HELD' ? 'winner' : ''}>
                  <span>CLIENT {String(i + 1).padStart(2, '0')}</span>
                  <strong>{racing ? '···' : (race?.outcomes[i]?.outcome ?? 'READY')}</strong>
                </div>
              ))}
            </div>
            <div className="race-stats">
              <div>
                <strong>{race?.winners ?? '—'}</strong>
                <span>COMMITTED</span>
              </div>
              <div>
                <strong>{race?.conflicts ?? '—'}</strong>
                <span>CONFLICTS</span>
              </div>
              <div>
                <strong>{race?.occupiedSeats ?? '—'}</strong>
                <span>SEATS CLAIMED</span>
              </div>
            </div>
            <p>
              {race
                ? race.passed
                  ? 'One owner. Seven conflicts. The database held the line.'
                  : 'The invariant failed. Inspect the test before trusting the result.'
                : 'No prewritten results. Hit run and let the database decide.'}
            </p>
          </div>
        </section>
        <section className="activity">
          <div>
            <p className="eyebrow">04 / THE PAPER TRAIL</p>
            <h2>
              Every move,
              <br /> accounted for.
            </h2>
            <p>
              Your session’s reservation events.
              <br />
              Stored with the same transaction.
            </p>
          </div>
          <ol>
            {state?.activity.length ? (
              state.activity.map((event) => (
                <li key={event.id}>
                  <time>{time(event.at)}</time>
                  <span>{event.kind}</span>
                  <p>{event.detail}</p>
                </li>
              ))
            ) : (
              <li className="empty-activity">
                Your first hold starts the story. Choose a seat above.
              </li>
            )}
          </ol>
        </section>
      </main>
      <footer>
        <a href="#" className="brand">
          <Mark />
          <strong>holdfast</strong>
        </a>
        <p>
          Built by{' '}
          <a href="https://www.brianbuitrago.com/" target="_blank" rel="noreferrer">
            Brian Buitrago ↗
          </a>
          <br />A public reference app. Fictional show. Real reservation logic.
        </p>
        <a href="https://github.com/SirBrianIsBroke/holdfast" target="_blank" rel="noreferrer">
          SIRBRIANS FORGE ↗
        </a>
      </footer>
    </div>
  );
}
