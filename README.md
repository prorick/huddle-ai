# Huddle

A group chat with an AI in it, on [OpenRouter](https://openrouter.ai).

**Page:** https://prorick.github.io/huddle-ai/

- **Group room.** You open a room with your OpenRouter key and share the link. Friends join with just a name: no key, no account. Anyone can write **@huddle** to bring in the AI, or press **Ask Huddle** under any message after the fact. You choose the model, set a spending limit, can remove people, can make a new link (the old one stops working), and can close the room. A room that goes 14 days without a message expires, and your key goes with it.
- **Individual chat.** Just you, in one of three modes:
  - **Single**: you and one model.
  - **Two voices**: two models answer in one thread, and each sees what the other said.
  - **Side by side**: two models answer each message in columns, to compare.

The sidebar gives each kind of chat its own colour and icon.

## How it is built

| Part | Where | What |
|---|---|---|
| The page | `src/`, GitHub Pages | Plain ES modules, no build step, no dependencies. Individual chats and your key stay in this browser (`localStorage`, key `huddle-ai:v1`). |
| The room server | `server/`, Render | Node ≥ 22 using `node:http`. Its only dependency is `pg`. Live updates go out over server-sent events and messages come in as POSTs. Huddle's replies stream to everyone. |
| Rooms | Neon Postgres | Rooms, members and messages. The host's key is sealed with AES-256-GCM. Member tokens are stored only as hashes. |

The decisions behind all this are written down in [`docs/adr/`](docs/adr/). [ADR-0001](docs/adr/0001-mission-and-architecture-a-shared-ai-room-anyone-can-join-by-link.md) covers what Huddle is. [ADR-0002](docs/adr/0002-build-plan-server-rooms-api-and-the-three-individual-modes.md) covers how it is built.

## Run it locally

```bash
npm install          # only the server needs this (pg)
npm run server       # room server on http://localhost:8787 (in-memory, no database needed)
npm run serve        # the page on http://localhost:8080
```

When the page is served from `localhost`, it talks to the local room server. You only need an OpenRouter key to start a chat or a room. Opening a second browser profile on the room's link lets you see the guest's side.

## Tests

```bash
just gate            # what CI runs before every Pages deploy
npm test             # the tests alone
TEST_DATABASE_URL=postgres://… npm test   # also runs the store's contract tests against Postgres
```

## Deploying the room server

`render.yaml` is a Render Blueprint. Create a Neon database, then in Render choose **New → Blueprint** and point it at this repo. Set `DATABASE_URL` to Neon's pooled connection string. Render generates `KEY_ENCRYPTION_SECRET` itself, and it must never change after that, because it is what unseals the stored keys. If Render gives the service an address other than `https://huddle-ai.onrender.com`, change `PRODUCTION_SERVER` in `src/js/config.js` and the `connect-src` in `src/index.html` together. A test checks that the two match.

---

Built from [my-AI-harness](https://github.com/prorick/my-AI-harness). Developed with the [ADRs4AI](https://adrs.systems/) human–AI collaboration template.
