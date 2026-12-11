// The four kinds of chat (ADR-0001's Decision): what each is called, and —
// for the two-model kinds — what each model reads before it answers. No DOM
// here, so it can be tested without a browser.

import { buildMessages } from './openrouter.js';

export const KINDS = {
  single: { label: 'Single', blurb: 'You and one model.', models: 1 },
  duo: { label: 'Two voices', blurb: 'Two models answer in one thread, and can build on each other.', models: 2 },
  side: { label: 'Side by side', blurb: 'Two models answer each message in columns, to compare.', models: 2 },
  group: { label: 'Group room', blurb: 'Share a link. Friends join without a key, and @huddle asks the AI.', models: 1 },
};

export const isPair = (kind) => kind === 'duo' || kind === 'side';

// What model `slot` (0 or 1) of a two-model chat is sent for its next reply,
// given the conversation so far (ending with the person's new message).
//
//   side — each model sees only its own column: the person's messages and its
//          own replies, as if the other did not exist.
//   duo  — each model also sees the other's earlier replies, as lines from
//          another participant (in user turns, since only its own words may
//          be assistant turns), and is told who that is.
//
// Failed and empty replies are left out, as in a single chat.
export function buildPairMessages(messages, { kind, slot, systemPrompt = '', labels = ['Model A', 'Model B'] }) {
  const other = 1 - slot;
  if (kind === 'side') {
    return buildMessages(messages.filter((m) => m.role === 'user' || m.slot === slot), systemPrompt);
  }
  const note = `You are one of two AI models in a conversation with a person. The other model is ${labels[other]}. Its replies appear in the person's turns, prefixed with "${labels[other]} said:". You may build on what it said, or disagree with it, and you should not repeat it. Answer the person's latest message.`;
  const system = [systemPrompt.trim(), note].filter(Boolean).join('\n\n');
  const out = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (typeof m.content !== 'string' || !m.content.trim()) continue;
    let turn;
    if (m.role === 'user') turn = { role: 'user', content: m.content };
    else if (m.role === 'assistant' && m.slot === slot) turn = { role: 'assistant', content: m.content };
    else if (m.role === 'assistant' && m.slot === other) turn = { role: 'user', content: `${labels[other]} said:\n${m.content}` };
    else continue;
    const last = out[out.length - 1];
    if (turn.role === 'user' && last.role === 'user') last.content += `\n\n${turn.content}`;
    else out.push(turn);
  }
  // A conversation opens with the person, never with a reply.
  while (out.length > 1 && out[1].role === 'assistant') out.splice(1, 1);
  return out;
}

// A side-by-side thread as rows: each of the person's messages, followed by
// the replies to it in column order. Replies with no message before them (an
// imported or damaged chat) get a row of their own.
export function sideRows(messages) {
  const rows = [];
  for (const m of messages) {
    if (m.role === 'user') rows.push({ user: m, replies: [null, null] });
    else {
      if (!rows.length || rows[rows.length - 1].replies[m.slot ?? 0]) rows.push({ user: null, replies: [null, null] });
      rows[rows.length - 1].replies[m.slot ?? 0] = m;
    }
  }
  return rows;
}
