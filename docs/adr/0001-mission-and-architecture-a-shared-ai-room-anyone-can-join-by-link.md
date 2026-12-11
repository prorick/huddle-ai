<!-- adr template version: "adr 3.12.0" -->
<!--
adr teaching map: the example is not the teaching — these are the up-links from this file to what teaches its form; load them rather than winging it. (Sibling: the template-version marker dates the mold this file was minted from.)
  skill: adr-authoring
  mcp: adrs4ai
  plugin: adr@adrs4ai
-->

# Mission and architecture — a shared AI room anyone can join by link

- **Date**: 2026-12-11
- **Iteration**: 1
- **Status**: Draft
- **Deciders**: prorick (human); drafted by Keel 5.2 (founding seat of my-AI-harness) and handed to this repo's founding seat, who owns it from here

**TL;DR**: Huddle is a group-chat room — one host opens it with their own OpenRouter key, anyone with the link joins without a key, and two AI models take part at once; localStorage alone cannot carry a room between people, so a small server (Render) and database (Neon) are the proposed backbone, pending the five questions below.

---

## Originating Context

**Source**: Human dump (below) — prorick to Keel 5.2 in the my-AI-harness session, 2026-12-11, asking for a new repo built from my-AI-harness, a recruited founding agent, and ADRs to set it up.

> Now I want to create a new harness. Help me recruit new agent and utilize ADRs and set me up. It should be built using my-AI-harness as a template but I want a new repo. This harness would be a group chat like harness and will also give the user the ability to conversate with 2 different ai models at the same time. It will also use open-router as my prof gave another API credit. Basically one person starts the room, and anyone can join with that link. See if we can leverage local storage, but if not we can try using neon and render. The person starting the room would use their open router key, so the people joining do not need to use theirs. It should also be very user intuitive and have a very sleek and modern aesthetic.

Decided before this ADR (prorick, same conversation): repo name **huddle-ai**; started from the ADRs4AI template plus **my-AI-harness's code** (not a copy of that repo); founding seat on **claude-opus-5-5**.

**Agency Grant**: "Help me … set me up" — set up the repo and the decisions; the founding seat builds once the questions below are answered.

---

## Explicitation

**What I understand**:

1. **A room, not a chat page** — one person (the host) starts a room and gets a link; anyone who opens the link is in the room, sees the conversation, and can post. People and AI share one thread.
2. **Two AI models at once** — the room has two models in it (e.g. a Claude and a GPT) that both take part. How they take part is QST-TWO-MODELS.
3. **The host pays** — the host's OpenRouter key (on the professor's new credit) pays for every AI reply; people who join never need a key. *This is the load-bearing constraint*: it means the key must be usable on behalf of people who do not have it, without being handed to them (QST-KEY-CUSTODY).
4. **localStorage if possible — it is not possible for the room itself.** localStorage lives in one browser on one device. Nothing in it reaches anyone else, so it cannot carry a room between people; something on the network must relay the messages (QST-ROOM-BACKBONE). It is still the right home for each person's own things: their display name, the rooms they have joined, drafts, and (for the host) their key.
5. **Sleek, modern, intuitive** — joining must be "open link, type a name, talk". No accounts, no setup for guests.

**Assumptions** (defaults; each is cheap to change):

- The page itself stays static on GitHub Pages at https://prorick.github.io/huddle-ai/, built from my-AI-harness's code: OpenRouter streaming with automatic retry, the searchable model picker, the safe markdown renderer (model output reaches the DOM only as text nodes), the PWA, and the Node test gate. That code is in `src/` and `tests/` now, renamed so it cannot collide with my-AI-harness on the shared `prorick.github.io` origin (its own localStorage key `huddle-ai:v1` and cache prefix `huddle-ai-shell-`).
- No accounts. A guest is a display name kept in their browser; a room is identified by a long random id in its link, so links cannot be guessed.
- Each room has two models chosen by the host when they create it (the my-AI-harness picker, twice).

**Confirm**: prorick — the five questions below; point 4 is the one that changes the plan you described.

---

## Questions

### QST-ROOM-BACKBONE: What carries the room between people?
- Status: answered
- Why asking: localStorage cannot — it never leaves one browser. Every way of sharing a room needs something on the network that all participants reach; the choice decides what you deploy, what it costs, and whether a room survives the host closing their laptop. Render and Neon were your named fallback. Facts as of 2026-12-11: Render's free web services sleep after 15 minutes without traffic and take about a minute to wake; open WebSocket messages now count as traffic; Render can restart a free service at any time, and a forum thread reports WebSockets on the free tier dropping after ~5 minutes (status unclear) — so clients must reconnect cleanly whatever is chosen. Neon's free plan gives 100 compute-hours a month and 1 GB per project, and sleeps after 5 idle minutes.
- Need: pick a letter (or override — any shape answers)

Options:
- **A — host's browser is the server (peer-to-peer)**: guests connect straight to the host's browser over WebRTC; the host's tab relays messages, calls OpenRouter, and keeps the room in its localStorage. No server of ours — but WebRTC still needs a third-party "introduction" service to connect people, it fails on some campus and corporate networks without a relay server, and the room disappears when the host's tab closes.
- **B — a small server on Render, rooms in Neon**: a Node service on Render relays messages live (WebSockets, falling back to polling) and stores rooms and messages in Neon Postgres. Rooms persist; guests can come and go; the host need not stay online. The page stays on GitHub Pages and talks to the Render service. Costs: two free accounts to set up, cold starts of about a minute after 15 idle minutes, and a server to secure.
- **C — a server on Render, no database**: as B, but rooms live in the server's memory. Simpler, one account fewer — but every sleep or restart (at least every 15 idle minutes on the free tier) wipes every room.

**Recommendation**: (by Keel 5.2, claude-opus-5-5, 2026-12-11)
**B — Render server, rooms in Neon.** *Rationale*: "anyone can join with that link" implies the room outlives any one person's tab, which rules out A in practice; C's memory is wiped on every free-tier sleep, which would happen between most uses. B is exactly the fallback you named, and both free tiers cover a class-project load. *Confidence*: 0.8 — because the localStorage limit is certain and the free-tier facts are from the vendors' current docs, but I have not deployed to either service. *If wrong*: if the one-minute cold start turns out to be unacceptable in use and no paid tier is possible, that flips toward A for short live sessions; if rooms only ever need to last one sitting, C is the lighter build.

**ANS:** (by ⟦HUMAN-NAME⟧)
B, check my existing projects in cis7000 folder to see the integration.

---

### QST-KEY-CUSTODY: Where does the host's OpenRouter key live while guests use it?
- Status: answered
- Why asking: guests must get AI replies without having the key. The obvious shortcut — giving each guest's browser the key, as my-AI-harness does for its one user — would let anyone with the link read the key out of their browser and spend the whole credit elsewhere. So someone has to make the calls on the guests' behalf. Separately, OpenRouter lets you give any key its own credit limit, and recommends one on every key — whichever option, the host should create a dedicated key for Huddle with a limit, so the worst case is bounded.
- Need: pick a letter (or override — any shape answers)

Options:
- **A — the server holds it**: the host pastes the key when creating the room; the server stores it encrypted, makes every OpenRouter call, and streams replies to everyone. Guests never see it. The room's AI works whenever the room is open, host online or not. The key leaves the host's device and sits on our server (encrypted) until the room is closed, which deletes it.
- **B — the host's browser holds it**: the key never leaves the host's device. When the AI should reply, the host's open tab makes the call and relays the answer through the room. Safest for the key — but the AI is silent whenever the host's tab is closed or asleep (a phone screen locking is enough).
- **C — share it with guests**: every browser gets the key and calls OpenRouter directly, like my-AI-harness. Simplest — and anyone in the room can copy the key. Listed to rule out, not to choose.

**Recommendation**: (by Keel 5.2, claude-opus-5-5, 2026-12-11)
**A — the server holds it, encrypted, deleted when the room closes; the host uses a dedicated key with a credit limit.** *Rationale*: it is the only option where guests can talk to the AI with the host away, and the dedicated capped key bounds the damage if the server were ever breached. B is the right call if key custody matters more than availability. *Confidence*: 0.7 — because the trade is a values call (availability vs. where the key sits), not a technical one. *If wrong*: if you or your professor would rather the key never leave your own device, that flips to B, and the design must then show guests clearly when the host is offline.

**ANS:** (by ⟦HUMAN-NAME⟧)
A

---

### QST-TWO-MODELS: How do the two models take part in the room?
- Status: answered
- Why asking: "conversate with 2 different AI models at the same time" fits more than one design, and each looks and costs different. Every option costs two replies per AI turn.
- Need: pick a letter (or override — any shape answers)

Options:
- **A — side by side**: both models answer the same message at once, shown as two columns in one row, for comparing answers. Clear on a laptop, cramped on a phone; the models never see each other's answers.
- **B — two voices in the thread**: both answer at once as two separate, labeled messages in the shared thread (each model with its own name and color, like two more people in the chat). From the next turn on, each sees what the other said, so they can build on or disagree with each other — and people can reply to either.
- **C — taking turns**: model 1 answers, then model 2 answers having read model 1 — a built-in second opinion or debate. Slower (the second waits for the first).

**Recommendation**: (by Keel 5.2, claude-opus-5-5, 2026-12-11)
**B — two voices in the thread.** *Rationale*: it is the shape of a group chat (the models are participants, not a comparison tool), it answers "at the same time" literally (both stream at once), and it reads the same on a phone as on a laptop. *Confidence*: 0.6 — because what you meant by "at the same time" is yours to say. *If wrong*: if the point is comparing two models' answers to the same question, that is A (or a "compare" button on top of B).

**ANS:** (by ⟦HUMAN-NAME⟧)
Give option of A OR B.

---

### QST-AI-TRIGGER: When does the AI reply in a room full of people?
- Status: answered
- Why asking: in a one-person chat the AI answers every message. In a group, people also talk to each other; if every human message triggers two AI replies, the thread floods and the host's credit drains on "lol" and "brb".
- Need: pick a letter (or override — any shape answers)

Options:
- **A — every message**: each human message gets replies from the AIs, as in a normal AI chat.
- **B — when called**: the AIs reply only when someone mentions them (`@claude`, `@gpt`, `@both`) or presses an "Ask AI" button; otherwise people just talk.
- **C — host's switch**: a room setting the host toggles between A and B.

**Recommendation**: (by Keel 5.2, claude-opus-5-5, 2026-12-11)
**B — when called, by mention or button.** *Rationale*: it keeps people's conversation readable, makes every AI reply (and its cost) intentional, and the mention syntax doubles as the way to ask one model instead of both. *Confidence*: 0.7 — because group chats with bots usually work this way, but your rooms may be mostly one person plus AIs, where A feels better. *If wrong*: if most rooms turn out to be one or two people mainly talking to the AIs, flip to C with A as its default.

**ANS:** (by ⟦HUMAN-NAME⟧)
B, @huddle will trigger it. if a user accidently sends a message without @huddle, give them option next to message to ask ai.

---

### QST-ROOM-GUARDS: What can the host control, given anyone with the link can spend the host's credit?
- Status: answered
- Why asking: a link gets forwarded. Whoever holds it can post, and every AI reply spends the host's credit. The capped key (QST-KEY-CUSTODY) bounds the worst case across all rooms; this question is about control inside one room.
- Need: pick a letter (or override — any shape answers)

Options:
- **A — link only**: whoever has the link is in. The host can close the room, which ends it for everyone and deletes the key from it.
- **B — host controls**: as A, plus the host can remove someone, make a new link (old one stops working), and set a spending limit for the room with a visible meter.
- **C — host approves joiners**: as B, plus a newcomer waits in a lobby until the host lets them in.

**Recommendation**: (by Keel 5.2, claude-opus-5-5, 2026-12-11)
**B — host controls, no lobby.** *Rationale*: keeps joining to "open link, type a name" (your "very user intuitive") while giving the host a way out if a link leaks; the room meter makes cost visible. C protects more but stalls every guest on the host's attention. *Confidence*: 0.7 — because it depends on how widely you expect links to travel. *If wrong*: if links will be posted publicly (a class forum, a group chat of strangers), the lobby earns its friction — that is C.

**ANS:** (by ⟦HUMAN-NAME⟧)
B

---

## Supporting Materials

### FIL: code inherited from my-AI-harness
- `src/js/openrouter.js` — streaming, reasoning ("thinking"), automatic retry of rate limits (my-AI-harness ADR-0004); on the server it can be reused nearly as-is, since Node 22 has `fetch`.
- `src/js/models.js` — the searchable model picker's logic, for choosing the room's two models.
- `src/js/markdown.js`, `src/js/render.js` — the safe renderer. With guests, every message is written by someone else, so "text nodes only, never innerHTML" matters more here, not less.
- `src/js/store.js` — localStorage store; keeps its role for per-person state.
- `tests/*.test.js` — 58 tests, all passing on the copy; the gate runs them.
- Origin: my-AI-harness at commit `d7867f3` (2026-12-11).

### DOC: facts checked 2026-12-11
- Render free tier: [Deploy for Free](https://render.com/docs/free), [Do Render apps sleep?](https://render.com/articles/do-render-apps-sleep-or-have-cold-starts), [WebSocket messages now count as activity](https://render-www.onrender.com/changelog/free-web-services-now-remain-active-while-receiving-websocket-messages), [forum: free-tier WebSockets closing after 5 minutes](https://community.render.com/t/node-js-websocket-connections-closing-after-5-minutes/4500).
- Neon free plan: [Free plan](https://neon.com/docs/introduction/free-plan) (older pages show smaller numbers; this one is current).
- OpenRouter key limits: [API keys](https://openrouter.ai/docs/guides/overview/auth/api-keys), [Limits](https://openrouter.ai/docs/api/reference/limits), [Capping shared agent keys](https://openrouter.ai/docs/guides/best-practices/capping-shared-agent-keys.md). Creating keys from code needs a management key, which personal accounts cannot use — so the dedicated key is made by hand on openrouter.ai.

---

## Decision

*Pending the answers above. The founding seat fills this in when they land.*

---

## Open Follow-ups

- [ ] Unverified assumption: the professor's credit is on a key (or workspace) the host can set a per-key credit limit on.
- [ ] Future task: "sleek and modern" gets its own design ADR once the room's shape is settled — it inherits my-AI-harness's quiet look as a starting point, not as the answer.

---

## Action Items

- [ ] Answer the five questions - Owner: prorick
- [ ] Register in `docs/inbox/agent-sessions.json`, instantiate the template (CLAUDE.md placeholders, kintsugi adopt), get `just gate` green - Owner: founding seat
- [ ] Turn the answers into the Decision section and a build plan - Owner: founding seat

---

## Iterations

### Iteration 1 (2026-12-11)
- Trigger: prorick's request in the my-AI-harness session (quoted above).
- Contributors: prorick, Keel 5.2 (my-AI-harness founding seat, running on claude-opus-5-5 at the time)
- Changes: repo created from the ADRs4AI template; my-AI-harness code copied in and renamed for the shared origin; this ADR drafted with five founding questions.
- Outcome: Draft, handed to huddle-ai's founding seat.

---

## Links

- Sibling project: [my-AI-harness](https://github.com/prorick/my-AI-harness) — its ADR-0001 (static page, OpenRouter from the browser, safety rules), ADR-0004 (retry), ADR-0005 (model picker)
