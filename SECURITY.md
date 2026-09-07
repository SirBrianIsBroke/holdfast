# Security notes

Holdfast is a local reservation reference app with fictional inventory. Do not put real customer or payment data in it as-is.

## Included controls

- Parameterized SQL and strict JSON schemas. The server owns pricing and hold deadlines.
- Cryptographically random 256-bit anonymous session cookies, HttpOnly and SameSite=Strict; Secure when the configured origin uses HTTPS.
- Session-scoped holds, receipts, activity, and idempotency keys.
- Origin and Fetch Metadata checks for mutations; JSON required; no permissive CORS.
- A 4 KB request body limit, general request rate limits, and tighter limits plus single-flight execution for the contention endpoint.
- No-store API responses, nosniff, same-origin referrer policy, and frame denial.
- Atomic database operations and a unique booking per hold.

## Before a public deployment

Use an HTTPS reverse proxy with `PUBLIC_ORIGIN` set to the exact browser origin. Review proxy trust and rate-limit identity; the server intentionally does not trust arbitrary forwarded headers. The default local address and rate limiter are not an internet-scale abuse policy.

Restrict or disable the contention endpoint. It launches workers on purpose and should not be an unbounded public workload. Anonymous sessions are not authenticated customer identities, and per-IP throttling does not prevent coordinated seat hoarding. Add authentication or capability recovery as the product requires, a retention policy, backups, monitoring, and a payment reconciliation design before introducing payments.

Treat the database and backups as private. Do not commit them, session cookies, or production configuration. Keep dependencies current and review the Node version's `node:sqlite` support.

If you find a vulnerability, use the contact link on [Brian's portfolio](https://www.brianbuitrago.com/) rather than posting sensitive exploit details in a public issue.
