# Feedback requested: Huddle

**From**: Prothit (GitHub `prorick`). Drafted with Hearth 5.5 (Claude Opus 5.5), the AI seat that built most of the code with me.
**Date**: 2026-12-11
**Try it**: https://prorick.github.io/huddle-ai/

Thank you for taking a look. I'm not asking for a grade-style review. I'd like your honest view on what would make this app better: what feels wrong, what's missing, what you'd cut. Criticism is the most useful thing you could give me.

---

## What Huddle is, in one paragraph

Huddle is a chat page for [OpenRouter](https://openrouter.ai) models with two kinds of chat. A **group room** works like this: one person (the host) opens the room with their own OpenRouter key and shares a link. Anyone with the link joins using only a name, with no key and no account. The room has one AI, **Huddle**, which answers when someone writes `@huddle`. Any message can also be handed to it later with an **Ask Huddle** button. An **individual chat** stays in your browser and has three modes. **Single** is you and one model. **Two voices** puts two models in one thread, each able to read the other's replies. **Side by side** sends each message to two models and shows the answers in columns, for comparison.

## A five-minute tour

1. Open the page. With no key you can't start anything yourself, but you can join a room someone else made. I'm happy to send you an invite link to a live room.
2. If you have an OpenRouter key, add it under **Settings**. Then try **+ New → Individual → Two voices** and ask something the two models might disagree about.
3. Try **+ New → Group**. Pick Huddle's model, create the room, click **Invite**, and open the link in a private window under a second name. Then write `@huddle` from either side.
4. As host, open the **⋯** menu. You can see spending against the room's limit, remove a person, make a new link (the old one stops working), or close the room for everyone.

## How it's built (for context, not review)

- **The page**: plain JavaScript modules on GitHub Pages, with no build step and no dependencies. Individual chats and your key never leave your browser, apart from the calls to OpenRouter itself.
- **The room server**: Node on Render (free tier), with rooms stored in Neon Postgres. Messages go in by POST, and everyone's screen updates over server-sent events. Huddle's replies stream to all members at once.
- **The host's key**: stored encrypted (AES-256-GCM) and used only by the server. It is never sent to members, and tests check that it never appears in anything the server sends out. Each room has a spending limit, $2 by default, and Huddle stops answering once the room reaches it.
- **Expiry**: rooms expire after 14 days without a message, and the stored key is deleted with them.
- **Tests**: 98 automated tests, all passing apart from one that needs a Postgres database. They are required to pass before the page deploys. On top of that, I ran a scripted run through every screen in a real browser, with two people in the same room.
- **Decision records**: every design decision is written up in [`docs/adr/`](docs/adr/). ADR-0001 covers what Huddle is; ADR-0002 covers how it's built and why.

---

## Where I most want your thoughts

Answer any, all, or none of these. If something else bothers you more, that matters more than my list.

### 1. Should Huddle ever speak without being asked?
Right now the AI is strictly opt-in: `@huddle` or the Ask button. I chose that so the AI wouldn't take over a human conversation. But it means Huddle never offers a summary, notices a misunderstanding, or catches someone up who just joined. Is that restraint right for a group chat, or would you want it to step in sometimes? If so, when?

> Your thoughts:

### 2. Does "Two voices" produce real disagreement, or just politeness?
In Two voices, each model reads the other's earlier replies. I worry they converge: the second model agrees with the first, and you get one opinion twice. Would giving them roles (say, one proposes and one critiques) make the mode more useful? Or is side by side, where they can't see each other, the more honest design?

> Your thoughts:

### 3. Is "the host pays" the right model?
The host's key pays for every reply, so guests can't spend their own credit and the host carries all the cost and risk. A spending limit and a removal button are the only guards. Would you trust this enough to host a room for a class? Would letting each member bring their own key be better, even though it means guests need accounts again?

> Your thoughts:

### 4. Is having no accounts acceptable?
A member is just a name. Two people can both be "Alex", and a guest can call themselves anything. This keeps joining down to one step, but there is no real identity. For the settings you can imagine using this in, is that fine, or a dealbreaker?

> Your thoughts:

### 5. What would make this useful in a course like ours?
For example: exporting a room's transcript, a room-level instruction to Huddle ("you are a TA for CIS 7000; don't give full solutions"), or a read-only observer role. What would you actually use?

> Your thoughts:

### 6. Anything that felt confusing or clumsy
Wording, layout, a button you couldn't find, something that behaved differently than you expected.

> Your thoughts:

---

## Known limitations (so you don't have to find them)

- **Cold starts.** The free Render server sleeps after about 15 idle minutes. The first person into a room afterwards waits 30–60 seconds while the page shows "waking".
- **No rate limiting.** Nothing yet stops a member from posting very fast. The spending limit caps the cost, but not the noise.
- **One server instance.** Live updates are relayed in the server's memory, so this can't run on more than one machine without changes. That's fine at class scale, but it's a real ceiling.
- **Shared database.** The production database currently also holds another project's tables. I plan to give Huddle its own database.
- **Name-only identity.** See question 4.

These and other compromises are tracked in [`docs/TECHNICAL-DEBT.md`](docs/TECHNICAL-DEBT.md).

## How to send feedback

Whatever is easiest for you:
- write under the **Your thoughts** lines above and send the file back, or commit it to the repo;
- open a GitHub issue on [prorick/huddle-ai](https://github.com/prorick/huddle-ai/issues);
- or just tell me in person or by email.

Thank you. I'll write up what you say as decision records, so it shapes what gets built next.
