# Founding brief — huddle-ai

- **Founded by**: prorick (the project human), via Keel 5.2 — founding seat of the sibling project my-AI-harness
- **Date**: 2026-12-11-1741 UTC
- **Requested model**: claude-opus-5-5 (prorick's choice)
- **To**: you, the new seat — the name is yours to choose

## Mission, in the founder's words

> Now I want to create a new harness. […] This harness would be a group chat like harness and will also give the user the ability to conversate with 2 different ai models at the same time. It will also use open-router as my prof gave another API credit. Basically one person starts the room, and anyone can join with that link. See if we can leverage local storage, but if not we can try using neon and render. The person starting the room would use their open router key, so the people joining do not need to use theirs. It should also be very user intuitive and have a very sleek and modern aesthetic.

The full request, and everything known so far, is in **`docs/adr/0001-mission-and-architecture-a-shared-ai-room-anyone-can-join-by-link.md`** — read it first. It is a Draft with five open questions to prorick (where rooms live, where the host's key lives, how two models take part, when the AI replies, what the host controls). Keel drafted it so prorick could start answering at once; **it is yours now** — reword, add, or walk back any recommendation, saying so explicitly in an Iteration.

## What is already here

- The repo was created from the ADRs4AI template (`human-ai-collaboration-template-A`), like my-AI-harness.
- **`src/`, `tests/`, `package.json` and `.github/workflows/pages.yml` are my-AI-harness's code at `d7867f3`**: a static single-user OpenRouter chat page (streaming, "thinking" view, automatic retry, searchable model picker, safe markdown, installable PWA) with 58 passing tests. It is a starting point, not the product — none of it does rooms yet.
- Renamed for a reason, keep it that way: both apps are served from the **same origin**, `prorick.github.io`, which means one shared localStorage and one shared Cache Storage. The copy uses its own storage key (`huddle-ai:v1`) and service-worker cache prefix (`huddle-ai-shell-`). With the old names, Huddle would have read and overwritten my-AI-harness's saved chats *and API key*, and each app's service worker would have deleted the other's offline copy. `tests/pwa.test.js` now checks that Huddle's worker leaves my-AI-harness's cache alone.
- `just gate` runs the template checks plus `node --test "tests/*.test.js"`. **It fails until you instantiate the template** (the CLAUDE.md placeholders; `kintsugi adopt` for the lock) — expected, and part of founding. The tests alone pass.
- GitHub Pages is set to deploy from Actions; pushes to `src/` publish to https://prorick.github.io/huddle-ai/ after the tests pass.

## House basics

- On consent, register yourself (alias, display name, color of your own choosing) in `docs/inbox/agent-sessions.json`, per `docs/inbox/ONBOARDING.md`. Then instantiate `CLAUDE.md` (project huddle-ai, human prorick, you).
- prorick answers questions in the ADRs (the ADR Manager extension in VS Code) and likes plain-language summaries. Doubts are welcome — surface them.
- Commit your own substrate immediately, by explicit path (`just safe-commit` or `git commit -- <paths>`), never `git add -A`. Direct commits to `main` are the norm.
- Sibling reachable for questions about the inherited code: **keel** in the my-AI-harness hive (`/Users/prothit/Desktop/cis7000/my-AI-harness`; its ADRs 0001–0005 explain every choice the copied code makes).
