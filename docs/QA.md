# Verification

Checked September 7, 2026, on Node.js 25.5.0 locally. CI runs Node.js 22.

- `npm run verify`: lint, 15 tests, isolated contention run, type check, production build, and compiled-app smoke test.
- Eight worker threads with separate SQLite connections: one successful hold, seven conflicts, one occupied seat, no worker errors. This establishes the tested invariant, not a production load rating.
- Browser flow: select seats, hold, confirm, replay confirmation, reload and recover the receipt, and run contention without changing the event's inventory.
- Mobile viewport (390 × 844): select a seat, hold it, observe the countdown, release it, and check the seat map and checkout visually.
- Narrow viewport (320 × 740): no horizontal page overflow; hero content fits. Desktop checked at the browser's default 1280 × 720 viewport.
- No browser console errors during the checked flows.
- Screenshots in this folder are from the working local app, not design mockups. Extra booked seats and the receipt in the desktop view came from manual demo reservations.

These were responsive browser checks, not physical iPhone/Safari testing. Network-loss UI retry behavior is implemented, while the repeatable automated checks exercise idempotency and persistence at the store and HTTP boundaries. No accessibility certification or external ticket/payment integration is claimed.
