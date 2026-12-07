# Waitlist signup idempotency

Both public procedures, `waitlist.join` and `waitlist.signup`, call the same database helper and return `{ success: true, created: boolean }`. A row is reported as created only after its insert transaction commits. A matching existing email returns `{ success: true, created: false }`, preserving compatibility for clients that only inspect `success` while allowing the marketing frontend to fire a conversion only when `created` is true. A missing database or query/transaction failure rejects the request instead of returning false success.

## Concurrency and storage

The helper pins one connection from the existing MySQL2 pool and uses that connection for `GET_LOCK`, the duplicate lookup, the insert/commit, and `RELEASE_LOCK`. The named lock is derived from a SHA-256 digest of the trimmed, lower-cased email; it is bounded to MySQL's 64-character lock-name limit and does not expose the address in MySQL lock metadata. Lock acquisition waits up to 10 seconds. Connection cleanup is explicit: a lock-release failure destroys the connection rather than returning a possibly locked session to the pool. Query failures roll back an open transaction and release the lock before propagating.

This is an application-level, per-email serialization strategy and adds no schema migration, index, startup DDL, or data cleanup. It works across application processes sharing the same MySQL server/database, because MySQL named locks are server-scoped. Existing rows are read only; pre-existing duplicate rows remain untouched and any matching email is treated as already registered.

## Limits and follow-up

- The guarantee applies to callers using this helper and the same MySQL server. A separate writer that bypasses `GET_LOCK` can still race because the production table has no unique email constraint.
- Email matching is trimmed and case-insensitive (`LOWER(TRIM(email))`); stored email spelling is preserved for new entries. The lookup may scan the waitlist table because no email index is added. This is expected to remain small, but should be revisited if the list grows substantially.
- MySQL `GET_LOCK` must be available, and the database server must support named locks. Lock timeout or database unavailability is a request failure; the caller should allow retry rather than count it as conversion.
- No production database was accessed or changed while implementing this patch. Production deployment and frontend conversion handling remain separate review/deployment steps.
