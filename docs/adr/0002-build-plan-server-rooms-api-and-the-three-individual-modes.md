<!-- adr template version: "adr-madr 3.12.0" -->
<!-- kept in deliberate homage to MADR — Markdown Architectural Decision Records, the lineage this template family descends from. This is the simple-decisions form: use it when a decision needs recording, not discussion. The deliberation-native form is adr.md. Mint with `just adr "<title>" madr`. (Ruling: QST-MADR-FATE, 2026-08-13 — "keeping the template, acknowledging it, is good form.") -->

# Build plan — server, rooms API, and the three individual modes

* Status: accepted
* Deciders: Hearth 5.5 (claude-opus-5-5), on Prothit's "start building!" (2026-12-11)
* Date: 2026-12-11

**TL;DR**: Build ADR-0001 in four milestones. The server is a dependency-light Node service (`server/`, only `pg`) that relays rooms over **server-sent events plus POST**, not WebSockets. The page gains the create dialog, three individual modes and group rooms. Every milestone keeps `just gate` green.

Technical Story: ADR-0001 is Accepted (Iteration 3); this records the technical choices it left to the founding seat, including one amendment to its Decision text.

## Context and Problem Statement

ADR-0001 fixed *what* Huddle is. It left the server's shape, the wire protocol, how a browser proves it belongs in a room, and the order of work. These are technical calls, cheap to revisit, so they are recorded here as decisions rather than asked as questions.

## Decision Drivers

* Render's free tier: one instance, sleeps after 15 idle minutes, and can drop long-lived connections at any time, so every client must survive reconnects without losing anything.
* The page stays static, dependency-free, and under its strict Content-Security-Policy.
* Reuse my-AI-harness's tested code (`openrouter.js` streaming and retry, the safe renderer, the picker) rather than rewrite it.
* The host's key must never reach a guest's browser, a log line, or the database in plaintext.

## Considered Options (the one real fork: the live channel)

* **WebSockets**: what ADR-0001's Decision named.
* **Server-sent events over `fetch`, plus POST for everything a client sends**
* **Polling**

## Decision Outcome

Chosen option: **"Server-sent events over `fetch`, plus POST"**. Node has no built-in WebSocket *server*, so WebSockets would add the `ws` package and a second protocol. Server-sent events are plain HTTP, and the page already parses them (`sseData` in `src/js/openrouter.js`). Reading them with `fetch` rather than `EventSource` lets the member's token travel in an `Authorization` header instead of the URL, so it never lands in Render's request logs. **This amends ADR-0001's Decision**, which said "WebSockets"; its intent of live relay with clean reconnects is unchanged.

**Reconnect rule**: every (re)connection begins with a `snapshot` event (room, members, the last 200 messages, and any reply still streaming), and live events follow. A client therefore never needs to work out what it missed; it replaces its view with the snapshot.

### The rest of the plan (decided, revisit freely)

**Server (`server/`)**
* Node ≥ 22, ES modules, `node:http`, no framework. Its only dependency is `pg` (Neon speaks plain Postgres). `pg` is imported lazily, only when `DATABASE_URL` is set. Without it the server uses an in-memory store, so the tests and local development run with no database and no `npm install`.
* `render.yaml` Blueprint at the repo root (event-tracker's pattern): `buildCommand: npm ci --omit=dev`, `startCommand: node server/index.js`. The dashboard secrets are `DATABASE_URL`, `KEY_ENCRYPTION_SECRET` and `ALLOWED_ORIGIN`.
* **No accounts.** A room link is `https://prorick.github.io/huddle-ai/#join=<roomId>.<invite>`. It sits in the URL *fragment*, so the invite secret is never sent to GitHub Pages and never appears in a Referer header. Joining exchanges the invite and a display name for a **member token** that this browser keeps in localStorage; the server stores only its SHA-256. "New link" rotates the invite: people already in stay in, and the old link stops admitting anyone. "Remove" revokes that person's token.
* **The host's key**: AES-256-GCM, with the encryption key derived by HKDF-SHA256 from `KEY_ENCRYPTION_SECRET`. It is stored as `iv.tag.ciphertext` and decrypted only in memory, only to call OpenRouter. No response, event or log line ever contains it (tested).
* **Huddle's turn**: a message whose text contains `@huddle` (any case, as a whole word), or an explicit "Ask Huddle" on an earlier message, queues one reply. Replies in a room run one at a time, in order. Huddle sees the last 40 messages, each human line prefixed with its author's name, after a short system prompt telling it that it is Huddle in a group chat. It streams to everyone as `delta` events and ends with `message` carrying the final text and cost.
* **Spending**: the cost OpenRouter reports for each reply (its `usage.cost`) is added to the room's spent total. Once a limit is set and reached, `@huddle` gets a polite refusal instead of a call. New rooms start with a **$2.00** limit, which the host can raise, lower, or clear.
* **Expiry**: an hourly sweep deletes rooms with no new message for `ROOM_IDLE_DAYS` (default 14), and their keys with them. A room past its date is also refused on access, before the sweep reaches it.
* One instance, so live fan-out happens in memory. Recorded in `docs/TECHNICAL-DEBT.md`: more than one instance would need Postgres `LISTEN/NOTIFY`.

**Page (`src/`)**
* `src/js/config.js` holds the server's URL, and the CSP's `connect-src` names the same origin; a test fails if the two disagree.
* **New chat** opens a create dialog: *Group* or *Individual*. Individual offers *Single*, *Two voices* or *Side by side*, with one or two model pickers. Each picker is pre-filled with the last model used in that slot, or the default on first use (ADR-0001, QST-GROUP-AI's answer).
* **Two voices**: both models stream at once as two labeled messages. On later turns each model sees the other's replies as named lines from another participant, and its own as its turns.
* **Side by side**: both models stream into two columns. Each model sees only its own column's history.
* **Sidebar**: one list of individual chats and joined rooms, each with its kind's icon and color.

### Milestones

1. **Server**: store (memory and Postgres), key crypto, rooms API, event stream, Huddle replies, host controls, expiry, `render.yaml`, tests.
2. **Individual modes**: store schema, create dialog, two-voices and side-by-side streaming, sidebar kinds, tests.
3. **Group rooms in the page**: join by link, room view, "Ask Huddle", host panel (members, new link, spend meter, close), reconnect status ("Waking the server…" during a cold start).
4. **Polish and launch**: the visual pass ADR-0001 calls for, a Huddle README, and the Neon and Render setup with Prothit, since it needs his accounts.

### Positive Consequences

* The gate stays dependency-free: the server's tests run against the in-memory store and a fake OpenRouter.
* Reconnects are stateless for the client, which suits a free tier that drops connections.

### Negative Consequences

* The Postgres store is not exercised by the gate. It needs a live Neon (or local Postgres) check before launch (milestone 4).
* Single-instance fan-out (see Technical Debt).
* The server URL is fixed when the page is published. If Render assigns a different subdomain than `huddle-ai.onrender.com`, `config.js` and the CSP change together, and the test enforces that they agree.

## Open questions

NOT: no open questions. Each choice above is technical and cheap to reverse. The spend-limit default ($2.00) and the expiry (14 days) are the two numbers Prothit is most likely to want different; either changes in one line.

## Links

* Implements [ADR-0001](0001-mission-and-architecture-a-shared-ai-room-anyone-can-join-by-link.md), and amends its live-channel wording (WebSockets → server-sent events plus POST)
* Precedent: `../event-tracker/render.yaml` (Blueprint, `sync: false` secrets)
