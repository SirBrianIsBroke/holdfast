# Holdfast

**A seat worth keeping.**

Two people want the same seat. One of them has three tabs open. Somebody hits confirm twice because the first request looked like it disappeared. The box office still needs one answer.

Holdfast is a full stack reservation app built around that problem. Pick seats for a fictional math rock show, hold them for two minutes, and confirm a reservation. Underneath the ticket artwork is a real SQLite database handling competing requests, expiration, and safe retries.

Part of **SIRBRIANS FORGE**, my collection of public reference projects. Started September 2026. No client code, ticket-provider credentials, or NDA material.

![Holdfast box office](docs/holdfast-desktop.jpg)

## Run it

Use Node.js **22.18 or newer** and npm. The app uses Node's built-in `node:sqlite`; some Node releases print an experimental API warning.

```sh
npm ci
npm run dev
```

Open **http://127.0.0.1:5179**. Vite proxies the API to port **3010**. No API keys, Docker, or external database needed.

```sh
npm run verify
```

That runs lint, 15 automated tests, an actual eight-client contention test, type checking, the production build, and a compiled-app smoke check. The contention run writes `artifacts/contention.json`. It is a correctness check, not a throughput benchmark.

For the compiled app:

```sh
npm run build
npm start
```

Open **http://127.0.0.1:3010**. Stop the dev server first since it uses the same API port.

## Take it for a spin

1. Pick up to four seats. Prices vary by row; the server calculates the total.
2. Hold the group. Either every requested seat is yours, or none of them are.
3. Confirm, release, or let the two-minute window run out.
4. After confirming, use **Replay confirmation**. Same receipt. No extra booking.
5. Run the contention test below the box office. Eight independent database connections compete for one isolated seat. One wins, seven receive conflicts, and your actual selection is untouched.

Open a private window for a separate customer session. Regular tabs share the same anonymous session, which is intentional. Inventory polls every three seconds; it is not a WebSocket feed.

## What I wanted to get right

![Seat selection and reservation summary](docs/holdfast-reservations.jpg)

- **No half-reserved groups.** A hold, its seat claims, price snapshot, activity event, and retry receipt commit together.
- **One clock that matters.** The server decides expiration. The browser countdown is a display, not permission to book.
- **Retries without duplicate work.** An idempotency key is scoped to the session and bound to the operation and payload. Reusing it with a different intent returns a conflict.
- **Confirmation stays confirmed.** A booking is unique to its hold. Even a second confirmation with a new request key returns the existing booking.
- **Session boundaries.** An opaque HttpOnly cookie owns the hold. Another session cannot confirm or release it, or read its private receipt.
- **Evidence you can rerun.** The contention panel launches worker threads with separate SQLite connections. The UI reports actual outcomes, not a prerecorded success animation.

## How it fits together

React + TypeScript → Fastify API → SQLite transactions

The store starts mutations with `BEGIN IMMEDIATE`, expires overdue holds using server time, then applies the operation. SQLite serializes writers; the second claimant sees the committed seat ownership before it can claim anything. WAL mode permits readers alongside a writer, but it does not turn SQLite into a distributed database.

`seats` owns current allocation. `holds` tracks status and deadline. `hold_seats` preserves the booked selection and prices. `bookings` makes confirmation durable. `requests` stores successful idempotent responses. `activity` records the session's reservation events in the same transaction.

See [SQLite's isolation documentation](https://www.sqlite.org/isolation.html) and [Node's SQLite API](https://nodejs.org/api/sqlite.html) for the underlying behavior.

## API

Start with `GET /api/state` to receive a session cookie. Mutations use JSON and an `Idempotency-Key` header of 8–100 letters, digits, or hyphens, except the isolated contention test.

| Route               | Purpose                                                          |
| ------------------- | ---------------------------------------------------------------- |
| `GET /api/health`   | Service health                                                   |
| `GET /api/state`    | Public inventory and this session's hold, bookings, and activity |
| `POST /api/holds`   | Hold a group: `{"seats":["C3","C4"]}`                            |
| `POST /api/confirm` | Confirm: `{"holdId":"<uuid>"}`                                   |
| `POST /api/release` | Release: `{"holdId":"<uuid>"}`                                   |
| `POST /api/race`    | Compete for isolated test inventory: `{}`                        |

Successful retry responses include `replayed: true`. Seat conflicts and conflicting key reuse return `409`; expired confirmations return `410`; unavailable or foreign holds return `404`. Validation rejects unknown payload fields, including client-supplied prices.

## Tests and boundaries

Tests cover atomic rollback, server pricing, identical retries, conflicting keys, ownership, confirmation before and exactly at expiry, reassigned seats, release, restart persistence, duplicate selections, and real multi-connection contention. API tests cover cookies, payload validation, cross-origin rejection, session isolation, and duplicate confirmation.

This is a **single-host reference app**, not a live ticket service. The show and venue are fictional. No money moves. Eight seats are seeded as already booked to make the map feel like a box office; that is fixture data, not customer activity.

The important limitations:

- No payment authorization, payment webhook reconciliation, user accounts, refunds, or ticket-provider integration.
- SQLite calls are synchronous. The contention workers run separately, but ordinary API queries still run on the server thread. No distributed locks or multi-region claims.
- Expiration is swept when the store is read or written, not by a background scheduler.
- Anonymous session cookies last seven days. Losing the cookie means losing access to that session's receipts.
- Successful retry receipts persist in SQLite. The browser's pending retry key is held in memory, so a reload loses an unresolved request's retry button; refreshing still retrieves any committed hold or booking.
- No retention job or booking cancellation UI. For a fresh sandbox, start with a new `DB_PATH` instead of modifying an existing database.

Configuration uses environment variables: `DB_PATH` defaults to `data/holdfast.db`; `PORT` defaults to `3010`; `PUBLIC_ORIGIN` sets the allowed mutation origin and enables Secure cookies when it starts with `https://`. Defaults allow the documented local development addresses. The server binds to `127.0.0.1`.

Before exposing this publicly, add TLS through a reverse proxy, configure the exact origin, restrict the demonstration race route, and address abuse, retention, backups, observability, and payment reconciliation as appropriate. See [SECURITY.md](SECURITY.md).

## Small-screen view

<img src="docs/holdfast-mobile.jpg" width="390" alt="Holdfast seat map on a narrow mobile viewport">

Keyboard-operable seats, visible focus states, text labels for inventory states, live status messages, and reduced-motion styling are included. Responsive layouts were checked in the browser at desktop and phone widths; this is not a claim of physical-device or formal accessibility certification.

Built by [Brian Buitrago](https://www.brianbuitrago.com/).
