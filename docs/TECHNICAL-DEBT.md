# Technical debt

Known compromises, where they live, and how to pay them back (CLAUDE.md, "Technical Debt Tracking").

## Room fan-out lives in one process's memory

- **Location**: `server/rooms.js` — `subscribers`, `live`, `queues`, `running`.
- **Issue**: who is listening, replies still streaming, and the per-room reply queue live in memory. Correct for one Render instance (the free tier has exactly one), wrong for two: a member connected to instance A would not see a message posted through instance B.
- **Impact**: none today. It blocks horizontal scaling.
- **Workaround**: run one instance.
- **Fix**: broadcast through Postgres `LISTEN/NOTIFY` (Neon supports it on a direct, non-pooled connection), and keep a reply's partial text in the database or a shared cache.
- **Priority**: low, until a second instance is wanted.

## No rate limit on posting

- **Location**: `server/http.js`, `server/rooms.js` (`post`).
- **Issue**: a member can post as fast as their browser allows. Huddle's replies are capped by the room's spending limit (and its queue runs them one at a time), but plain messages are not throttled.
- **Impact**: a hostile member could flood a room or Neon's storage. The host can remove them, which revokes their token.
- **Fix**: a small per-member token bucket in `post` (for example 5 messages per 10 seconds), answering 429.
- **Priority**: medium, before links are shared outside friends and classmates.

## The Postgres store is not exercised by the gate

- **Location**: `server/store-pg.js`; contract in `tests/server-store.test.js`.
- **Issue**: the gate runs without a database, so the SQL is checked only when `TEST_DATABASE_URL` is set.
- **Workaround**: run `TEST_DATABASE_URL=postgres://… node --test tests/server-store.test.js` against a Neon branch or a local Postgres before each change to `store-pg.js` (and before launch).
- **Fix**: a CI job with a Postgres service container that sets `TEST_DATABASE_URL`.
- **Priority**: medium.
