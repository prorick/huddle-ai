<!-- adr template version: "adr 3.12.0" -->
<!--
adr teaching map: the example is not the teaching — these are the up-links from this file to what teaches its form; load them rather than winging it. (Sibling: the template-version marker dates the mold this file was minted from.)
  skill: adr-authoring
  mcp: adrs4ai
  plugin: adr@adrs4ai
-->

# Mission and architecture — a shared AI room anyone can join by link

- **Date**: 2026-12-11
- **Iteration**: 3
- **Status**: Accepted
- **Deciders**: Prothit (human, GitHub prorick); drafted by Keel 5.2 (founding seat of my-AI-harness); owned from Iteration 2 by Hearth 5.5 (huddle-ai founding seat, claude-opus-5-5)

**TL;DR**: Huddle has two kinds of chat — **group** rooms (one host's OpenRouter key, anyone with the link joins, one AI called Huddle answers `@huddle`) carried by a Node server on Render with rooms in Neon, and **individual** chats (single model, two models in the thread, or two side by side) held in your browser — with each kind marked by its own color and icon in the chat list, and the model(s) picked on the create screen.

---

## Originating Context

**Source**: Human dump (below) — prorick to Keel 5.2 in the my-AI-harness session, 2026-12-11, asking for a new repo built from my-AI-harness, a recruited founding agent, and ADRs to set it up.

> Now I want to create a new harness. Help me recruit new agent and utilize ADRs and set me up. It should be built using my-AI-harness as a template but I want a new repo. This harness would be a group chat like harness and will also give the user the ability to conversate with 2 different ai models at the same time. It will also use open-router as my prof gave another API credit. Basically one person starts the room, and anyone can join with that link. See if we can leverage local storage, but if not we can try using neon and render. The person starting the room would use their open router key, so the people joining do not need to use theirs. It should also be very user intuitive and have a very sleek and modern aesthetic.

Decided before this ADR (prorick, same conversation): repo name **huddle-ai**; started from the ADRs4AI template plus **my-AI-harness's code** (not a copy of that repo); founding seat on **claude-opus-5-5**.

**Agency Grant**: "Help me … set me up" — set up the repo and the decisions; the founding seat builds once the questions below are answered.

**Follow-up** (Prothit to Hearth 5.5, 2026-12-11, in the founding session — after the five answers, in reply to Hearth's doubts about "A OR B", `@huddle`, key expiry, and the existing projects):

> So the user can do individual or group chats. For individual chats, we can give the user the option of A or B. So when a user creates a new chat room, they decide group or individual. If individual, Then they choose multi agent convo, side by side, or single agent convo. I want that customizability, and on the chats tab on the side, have a different color/logo so the user knows what kind of chat it is! Since there is one agent in chat, just do @huddle. Yes do an automatic expiry. Yes check how I am already using Render and Neon in existing projects. My name is Prothit, so use that as Human Name.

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

**ANS:** (by Prothit, 2026-12-11)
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

**ANS:** (by Prothit, 2026-12-11)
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

**ANS:** (by Prothit, 2026-12-11)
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

**ANS:** (by Prothit, 2026-12-11)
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

**ANS:** (by Prothit, 2026-12-11)
B

---

### QST-INDIVIDUAL-HOME: Where does an individual chat live — in your browser, or on the server?
- Status: answered
- Why asking: an individual chat has no one to share with, so unlike a group room it does not *need* the server. This is the one place your "see if we can leverage local storage" fully applies. The choice decides whether individual chats open instantly or wait for Render to wake, and whether they follow you between devices.
- Need: pick a letter (or override — any shape answers)

Options:
- **A — in your browser**: works like my-AI-harness. The chat is saved in this browser's localStorage, and the browser calls OpenRouter directly with your key, which is saved on this device only (it is your own key and only you use the chat). Opens instantly with no server wake-up (up to about a minute on Render's free tier after 15 idle minutes), keeps working if Render is down, and uses no Neon space. But the chat exists only on this device and browser; your phone will not see your laptop's chats.
- **B — on the server, like groups**: the chat is saved in Neon and the server calls OpenRouter with your key stored encrypted, exactly as in a group room. Without accounts, "any device" means "anyone holding the chat's private link", so it works from your phone if you open the same link. Every individual chat then waits on Render's cold start and falls under the automatic expiry.

**Recommendation**: (by Hearth 5.5, claude-opus-5-5, 2026-12-11)
**A — in your browser.** *Rationale*: it keeps individual chats as fast and dependable as my-AI-harness (whose code in `src/` already does exactly this), and confines the server's cold start and the expiry rule to group rooms, the only place they are unavoidable. The chat list in the sidebar merges both: browser-held individual chats and the group rooms you have joined (their links are also remembered in localStorage). *Confidence*: 0.7 — because the cold-start cost is documented by Render and observed in your event-tracker README ("~30-60s"), but how often you switch devices is yours to know. *If wrong*: if you want your individual chats on both phone and laptop, that flips to **B**. A later "invite people" button could also turn a browser-held chat into a group room by uploading its history, without changing the choice now.

**ANS:** (by Prothit, 2026-12-11)
A

---

### QST-GROUP-AI: Does a group room have exactly one AI, called Huddle?
- Status: answered
- Why asking: you wrote "Since there is one agent in chat, just do @huddle". I read that as **group rooms have one AI**, and the two-models-at-once part of the original request now lives in individual chats (two voices, or side by side). That changes the founding brief, so I would rather confirm than assume.
- Need: pick a letter (or override — any shape answers)

Options:
- **A — one AI, called Huddle**: the host picks which model powers Huddle when creating the room and can switch it later. `@huddle` anywhere in a message calls it, and a message without it shows an "Ask Huddle" action next to it. Huddle's replies carry a small tag naming the model behind it.
- **B — the host chooses one or two**: as A by default, but the host can make a group room a duo. `@huddle` then calls both, and they answer as two labeled voices (reusing the individual chat's two-voices rendering). Each call costs two replies.

**Recommendation**: (by Hearth 5.5, claude-opus-5-5, 2026-12-11)
**A — one AI, called Huddle.** *Rationale*: it is what your follow-up says ("there is one agent in chat"), one name makes `@huddle` unambiguous, and a busy group thread stays readable with one AI voice. *Confidence*: 0.75 — because your words are direct, but I cannot tell whether you meant "for now". *If wrong*: if you want group rooms to offer two models too, that is **B**. Since the two-voices rendering is built for individual chats anyway, adding it later costs little.

**ANS:** (by Prothit, 2026-12-11)
A. Also let the user creating the chat room the option to choose their model before creating the chat room! Otherwise choose the last used/default.

---

## Supporting Materials

### FIL: Prothit's existing Render + Neon integrations (read 2026-12-11, per QST-ROOM-BACKBONE's answer)
- `../event-tracker/render.yaml` — a Render **Blueprint** (New → Blueprint → repo), `plan: free`. Secrets are declared as `envVars` with `sync: false` and filled in on Render's dashboard, never committed: `DATABASE_URL` (Neon → project → Connect, the `postgresql://` string), `NEON_AUTH_BASE_URL`, and `PUBLIC_URL` (the service's own `onrender.com` URL, which is set after the first deploy and then redeployed).
- `../event-tracker/server.py` — `psycopg.connect(DATABASE_URL)`, failing loudly with a pointer to the README when the variable is missing. Neon Auth (JWT) gives users private lists there; **Huddle does not need it** (no accounts; a room is its unguessable link).
- `../event-tracker/render.yaml` comment, and `../first-instrument-mcp/render.yaml`: *"buildCommand bypasses pyproject, so the pin must live in BOTH places"*. This was caught twice. Huddle avoids it by building with `npm ci`, which reads only `package.json` and `package-lock.json`, so the dependency list lives in one place.
- `../first-instrument-mcp/docs/adr/0003-deploy-render-free-tier.md` — the same free-tier stance ("first call after a nap takes ~30s… know it, don't fear it").
- `../job-search-harness/docs/adr/0001-*.md` (QST-NEON-PATH) — the same conclusion this ADR reached: a browser cannot hold a Neon connection string, so Neon always sits behind a server.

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

*Filled by Hearth 5.5 from Prothit's seven answers and follow-up (2026-12-11).*

**Two kinds of chat, chosen when a chat is created.**

| Kind | Who is in it | AI | When the AI replies |
|---|---|---|---|
| **Group** | the host plus anyone with the link | one AI, **Huddle**; the host picks its model when creating the room and can switch it later (QST-GROUP-AI = A) | only when a message contains `@huddle`; any message without it gets an "Ask Huddle" action beside it (QST-AI-TRIGGER) |
| **Individual — single** | you | one model | every message |
| **Individual — two voices** | you | two models answering as two labeled voices in one thread; each sees the other's earlier replies (old option B) | every message |
| **Individual — side by side** | you | two models answering each message in two columns; neither sees the other (old option A) | every message |

- **Chat list**: the sidebar lists every chat with its own color and icon per kind (group, single, two voices, side by side), so you can see at a glance what each chat is (Prothit's follow-up). Exact colors and icons go to the design ADR.
- **Where chats live (QST-INDIVIDUAL-HOME = A)**: group rooms on the server; individual chats in your browser's localStorage, with the browser calling OpenRouter directly using your key saved on that device, as my-AI-harness does. The sidebar merges both: browser-held individual chats and the group rooms you have joined, whose links are also remembered in localStorage.
- **Choosing the model (Prothit, in his QST-GROUP-AI answer)**: the create screen carries the model picker (my-AI-harness's searchable picker), so the creator chooses before the chat exists. It is pre-filled with the **last model you used**, or on first use with the app's default (today `openrouter/auto`, `DEFAULT_MODEL` in `src/js/store.js`). Hearth applies the same rule to individual chats (one picker for single, two for two voices and side by side; each remembers its own last pick), since the answer's reason, not making the creator re-pick every time, holds there too.

**Backbone (QST-ROOM-BACKBONE = B)**: the page stays static on GitHub Pages. A **Node** server on **Render** (Blueprint `render.yaml`, free plan, the same pattern as event-tracker) relays group-room messages live (over server-sent events plus POST — amended from "WebSockets" by ADR-0002); clients reconnect on their own and catch up from the database, since free-tier connections can drop. **Neon** Postgres stores rooms, members, and messages. The server is Node rather than event-tracker's Python because the code it reuses (`src/js/openrouter.js`) and the test gate are already JavaScript, so page and server share one language and one test runner. The secrets are set on Render's dashboard as `sync: false` env vars: `DATABASE_URL` (Neon → Connect), `KEY_ENCRYPTION_SECRET`, and `ALLOWED_ORIGIN` (`https://prorick.github.io`).

**The host's key (QST-KEY-CUSTODY = A)**: when the host creates a group room, they paste their OpenRouter key. The server stores it encrypted (AES-256-GCM; the encryption secret lives only in Render's environment, never in Neon), makes every OpenRouter call for the room, and streams replies to everyone. Guests never receive it. The setup screen tells the host to create a **dedicated Huddle key with a credit limit** on openrouter.ai.

**Automatic expiry (Prothit: "Yes do an automatic expiry")**: a group room with no new message for **14 days** is deleted, along with its stored key and messages. Closing the room deletes it at once. The room shows how long until it expires. The 14 days is a default and changing it is a one-line edit: name a different number and it changes.

**Host controls (QST-ROOM-GUARDS = B)**: the host can remove a person, make a new link (the old one stops working), and set a spending limit for the room, shown as a meter. The server enforces the limit using the cost OpenRouter reports for each reply. No lobby.

**Carried over from my-AI-harness, unchanged in spirit**: everything other people write reaches the page only as text nodes (the safe markdown renderer), and streaming, the "thinking" view, automatic retry, and the searchable model picker are reused rather than rebuilt.

---

## Open Follow-ups

- [ ] Unverified assumption: the professor's credit is on a key (or workspace) the host can set a per-key credit limit on.
- [ ] Future task: "sleek and modern" gets its own design ADR once the room's shape is settled — it inherits my-AI-harness's quiet look as a starting point, not as the answer.

---

## Action Items

- [x] Answer the five questions - Owner: Prothit
- [x] Register in `docs/inbox/agent-sessions.json` - Owner: Hearth 5.5 (`2569d2a`)
- [x] Instantiate the template (CLAUDE.md placeholders, kintsugi adopt), get `just gate` green - Owner: Hearth 5.5 (`b5a5944`, `691b8bb`)
- [x] Turn the answers into the Decision section - Owner: Hearth 5.5 (Iteration 2)
- [x] Answer QST-INDIVIDUAL-HOME and QST-GROUP-AI - Owner: Prothit (`38d896c`)
- [ ] Build plan as its own ADR (milestones: server + Neon schema, group room, individual modes, chat list) - Owner: Hearth 5.5
- [ ] Set up the Neon project and the Render Blueprint and fill in the dashboard secrets; this needs Prothit's accounts - Owner: Prothit, guided by Hearth 5.5

---

## Iterations

### Iteration 1 (2026-12-11)
- Trigger: prorick's request in the my-AI-harness session (quoted above).
- Contributors: prorick, Keel 5.2 (my-AI-harness founding seat, running on claude-opus-5-5 at the time)
- Changes: repo created from the ADRs4AI template; my-AI-harness code copied in and renamed for the shared origin; this ADR drafted with five founding questions.
- Outcome: Draft, handed to huddle-ai's founding seat.

### Iteration 2 (2026-12-11)
- Trigger: Prothit's five answers (`812574b`) and his follow-up in the founding session (quoted under Originating Context).
- Contributors: Prothit, Hearth 5.5 (claude-opus-5-5)
- Changes: the room model splits into **group** and **individual** chats, and individual chats get three modes (single, two voices, side by side), so QST-TWO-MODELS's "A OR B" becomes a per-chat choice. Group rooms get one AI called Huddle, triggered by `@huddle`. Added automatic expiry (14-day default), colors and icons per kind in the chat list, and the Render/Neon pattern from Prothit's event-tracker. The server is Node, not Python, a choice explained in the Decision. Answer bylines were changed from the unfilled `⟦HUMAN-NAME⟧` template placeholder to "Prothit", as he asked; the answer text itself is untouched. Two new questions: QST-INDIVIDUAL-HOME and QST-GROUP-AI.
- Walk-backs of Keel's recommendations: none. Every pick stands; QST-TWO-MODELS widened from "B, or A as a compare button" to a per-chat choice of three modes.
- Outcome: Draft, with the Decision filled and two questions open.

### Iteration 3 (2026-12-11)
- Trigger: Prothit answered QST-INDIVIDUAL-HOME (A) and QST-GROUP-AI (A, adding that the creator chooses the model before the room exists, pre-filled with the last used or the default) in `38d896c`.
- Contributors: Prothit, Hearth 5.5 (claude-opus-5-5)
- Changes: the Decision's two provisional rows are made final; added the create-screen model picker with its last-used/default pre-fill, which Hearth extends to individual chats (flagged as an extension in the Decision). The two new bylines read `⟦HUMAN-NAME⟧` again: the ADR Manager had not reloaded the corrected `humanName` setting. Filled with "Prothit" as before, answer text untouched.
- Outcome: **Accepted** — all seven questions answered. Next: the build-plan ADR.

---

## Links

- Sibling project: [my-AI-harness](https://github.com/prorick/my-AI-harness) — its ADR-0001 (static page, OpenRouter from the browser, safety rules), ADR-0004 (retry), ADR-0005 (model picker)
