// Group rooms (ADR-0001, ADR-0002): who is in a room, what they say, and when
// Huddle answers. No HTTP here — server/http.js maps requests onto these
// functions, and the tests drive them both ways.
//
// Live fan-out is in memory (one Render instance); see docs/TECHNICAL-DEBT.md.

import { timingSafeEqual } from 'node:crypto';
import { streamChatWithRetry, describeError, OpenRouterError } from '../src/js/openrouter.js';
import { newId, newSecret, hashToken } from './crypto.js';

export const HUDDLE = 'Huddle';
export const DEFAULT_MODEL = 'openrouter/auto';
export const DEFAULT_SPEND_LIMIT_USD = 2;
export const LIMITS = {
  name: 40, // a person's display name
  roomName: 80,
  text: 4000, // one message
  model: 200,
  apiKey: 300,
  spendLimitUsd: 1000,
  snapshot: 200, // messages sent to a client when it (re)connects
  context: 40, // messages Huddle reads before answering
};
const DAY_MS = 24 * 60 * 60 * 1000;

export class RoomError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'RoomError';
    this.status = status;
    this.code = code;
  }
}

const notFound = () => new RoomError(404, 'room-not-found', 'This room does not exist any more. It may have been closed, or it expired after two weeks without messages.');
const hostOnly = () => new RoomError(403, 'host-only', 'Only the host can do that.');
const bad = (message) => new RoomError(400, 'bad-request', message);

// `@huddle` anywhere, in any case, as a word of its own: not "@huddles", not
// an email address, not "x@huddle".
export function mentionsHuddle(text) {
  return /(^|[^\w@.])@huddle(?![\w])/i.test(String(text));
}

// One line, trimmed, cut by characters (so an emoji at the limit stays whole).
export function cleanLine(value, max) {
  return [...String(value ?? '').replace(/\s+/g, ' ').trim()].slice(0, max).join('').trimEnd();
}

function systemPrompt(roomName) {
  return [
    `You are ${HUDDLE}, an AI taking part in a group chat called "${roomName}".`,
    'Several people share this conversation. Each of their messages starts with the person\'s name and a colon.',
    'People call on you by writing @huddle. Answer the most recent message that called you, using the earlier conversation as context, and address people by name when that helps.',
    `Write only your reply: do not begin it with "${HUDDLE}:" or with anyone's name and a colon. Be conversational and concise unless someone asks for depth.`,
  ].join(' ');
}

// What Huddle reads before answering the message `triggerId`: the room's
// conversation up to and including that message, as an OpenRouter message
// list. People's lines become user turns prefixed with their names
// (consecutive ones merged, since some providers reject two user turns in a
// row); Huddle's earlier replies become its own assistant turns. Notices,
// failed replies, and anything said after the trigger are left out.
export function huddleMessages(history, triggerId, roomName) {
  const end = history.findIndex((m) => m.id === triggerId);
  const upTo = end === -1 ? history : history.slice(0, end + 1);
  const usable = upTo
    .filter((m) => (m.kind === 'human' || (m.kind === 'huddle' && m.status === 'done')) && m.text.trim())
    .slice(-LIMITS.context);
  const out = [{ role: 'system', content: systemPrompt(roomName) }];
  for (const m of usable) {
    if (m.kind === 'huddle') {
      // A conversation must open with a person speaking.
      if (out.length > 1) out.push({ role: 'assistant', content: m.text });
      continue;
    }
    const line = `${m.authorName}: ${m.text}`;
    const last = out[out.length - 1];
    if (last.role === 'user') last.content += `\n\n${line}`;
    else out.push({ role: 'user', content: line });
  }
  return out;
}

// One sentence for a failed reply, worded for a room, where the key belongs to
// the host and not to whoever is reading.
export function huddleErrorText(err) {
  if (err instanceof OpenRouterError) {
    if (err.status === 401) return 'OpenRouter did not accept the host’s key. The host can update it in room settings.';
    if (err.status === 402) return 'The host’s OpenRouter key is out of credits.';
    if (err.status === 404) return 'OpenRouter does not know this room’s model. The host can pick another in room settings.';
  }
  if (err instanceof TypeError) return 'Huddle could not reach OpenRouter. Try again in a moment.';
  return describeError(err);
}

const sameSecret = (a, b) => {
  const x = Buffer.from(hashToken(a));
  const y = Buffer.from(hashToken(b));
  return timingSafeEqual(x, y);
};

function parseSpendLimit(value) {
  if (value === null) return null; // no limit
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > LIMITS.spendLimitUsd) throw bad(`The spending limit must be between $0 and $${LIMITS.spendLimitUsd}, or none.`);
  return Math.round(n * 100) / 100;
}

function parseModel(value) {
  const model = String(value ?? '').trim();
  if (!model || model.length > LIMITS.model || /\s/.test(model)) throw bad('Choose a model.');
  return model;
}

function parseKey(value) {
  const key = String(value ?? '').trim();
  if (!key) throw bad('An OpenRouter API key is needed to create a room.');
  if (key.length > LIMITS.apiKey || /\s/.test(key)) throw bad('That does not look like an OpenRouter API key.');
  return key;
}

function parseName(value, what = 'your name') {
  const name = cleanLine(value, LIMITS.name);
  if (!name) throw bad(`Enter ${what}.`);
  return name;
}

export function createRooms({ store, keyBox, fetchImpl = globalThis.fetch, now = Date.now, idleDays = 14, log = () => {} }) {
  const subscribers = new Map(); // roomId -> Set<{ memberId, send, close }>
  const live = new Map(); // id of a reply still streaming -> { text }
  const queues = new Map(); // roomId -> promise of the reply being written
  const running = new Map(); // roomId -> Set<AbortController>

  const idleMs = idleDays * DAY_MS;
  const expiresAt = (room) => room.lastActivityAt + idleMs;

  /* ---------- what clients see ---------- */

  // The key never leaves this file in any form: only these fields are sent.
  const publicRoom = (room) => ({
    id: room.id,
    name: room.name,
    model: room.model,
    invite: room.invite,
    spendLimitUsd: room.spendLimitUsd ?? null,
    spentUsd: room.spentUsd ?? 0,
    createdAt: room.createdAt,
    lastActivityAt: room.lastActivityAt,
    expiresAt: expiresAt(room),
  });
  const publicMember = (m) => ({ id: m.id, name: m.name, role: m.role, joinedAt: m.joinedAt });
  const publicMessage = (m) => ({
    id: m.id,
    seq: m.seq,
    kind: m.kind,
    authorId: m.authorId ?? null,
    authorName: m.authorName,
    text: live.get(m.id)?.text ?? m.text,
    status: m.status,
    model: m.model ?? null,
    costUsd: m.costUsd ?? null,
    error: m.error ?? null,
    asked: Boolean(m.asked),
    replyTo: m.replyTo ?? null,
    createdAt: m.createdAt,
  });

  function broadcast(roomId, event, { only } = {}) {
    for (const sub of subscribers.get(roomId) ?? []) {
      if (only && sub.memberId !== only) continue;
      sub.send(event);
    }
  }

  async function broadcastMembers(roomId) {
    broadcast(roomId, { type: 'members', members: (await store.listMembers(roomId)).map(publicMember) });
  }

  async function broadcastRoom(roomId) {
    const room = await store.getRoom(roomId);
    if (room) broadcast(roomId, { type: 'room', room: publicRoom(room) });
  }

  async function notice(roomId, text) {
    const message = await store.addMessage({ id: newId(), roomId, authorId: null, authorName: HUDDLE, kind: 'notice', text, status: 'done', createdAt: now() });
    broadcast(roomId, { type: 'message', message: publicMessage(message) });
  }

  /* ---------- access ---------- */

  async function loadRoom(roomId) {
    const room = typeof roomId === 'string' ? await store.getRoom(roomId) : null;
    if (!room) throw notFound();
    if (now() >= expiresAt(room)) {
      // Past its date: gone now, rather than at the next sweep.
      await destroy(room.id);
      throw notFound();
    }
    return room;
  }

  async function authenticate(roomId, token) {
    const room = await loadRoom(roomId);
    const member = token ? await store.memberByTokenHash(room.id, hashToken(token)) : null;
    if (!member) throw new RoomError(401, 'not-a-member', 'You are not in this room. Ask for a new link to join again.');
    return { room, member };
  }

  async function asHost(roomId, token) {
    const access = await authenticate(roomId, token);
    if (access.member.role !== 'host') throw hostOnly();
    return access;
  }

  async function addMember(room, name, role) {
    const token = newSecret();
    const member = { id: newId(), roomId: room.id, name, role, tokenHash: hashToken(token), joinedAt: now() };
    await store.addMember(member);
    return { member, token };
  }

  /* ---------- rooms ---------- */

  // -> { room, you, token }. The token is this browser's proof of membership;
  // it is returned once and never stored in plain form.
  async function create({ name, hostName, apiKey, model, spendLimitUsd } = {}) {
    const host = parseName(hostName);
    const key = parseKey(apiKey);
    const at = now();
    const room = {
      id: newId(),
      name: cleanLine(name, LIMITS.roomName) || `${host}’s room`,
      invite: newSecret(),
      keySealed: keyBox.seal(key),
      model: parseModel(model ?? DEFAULT_MODEL),
      spendLimitUsd: spendLimitUsd === undefined ? DEFAULT_SPEND_LIMIT_USD : parseSpendLimit(spendLimitUsd),
      spentUsd: 0,
      createdAt: at,
      lastActivityAt: at,
    };
    await store.createRoom(room);
    const { member, token } = await addMember(room, host, 'host');
    log('room created', room.id);
    return { room: publicRoom(room), you: publicMember(member), token };
  }

  async function join(roomId, { invite, name } = {}) {
    const room = await loadRoom(roomId);
    if (typeof invite !== 'string' || !invite || !sameSecret(invite, room.invite)) {
      throw new RoomError(403, 'invite-invalid', 'This link no longer works. The host may have made a new one; ask them for it.');
    }
    const { member, token } = await addMember(room, parseName(name), 'guest');
    await notice(room.id, `${member.name} joined`);
    await broadcastMembers(room.id);
    return { room: publicRoom(room), you: publicMember(member), token };
  }

  async function snapshot(room, member) {
    const [members, messages] = await Promise.all([store.listMembers(room.id), store.recentMessages(room.id, LIMITS.snapshot)]);
    return {
      type: 'snapshot',
      room: publicRoom(room),
      you: publicMember(member),
      members: members.map(publicMember),
      messages: messages.map(publicMessage),
    };
  }

  // Opens a member's live feed. `send` receives the snapshot first, then every
  // event. Events that happen while the snapshot is being read are held and
  // delivered after it; each is safe to apply twice (see applyRoomEvent in
  // src/js/room.js), so nothing is lost and nothing doubles.
  async function subscribe(roomId, token, { send, close }) {
    const { room, member } = await authenticate(roomId, token);
    let held = [];
    const sub = {
      memberId: member.id,
      send: (event) => (held ? held.push(event) : send(event)),
      close,
    };
    if (!subscribers.has(room.id)) subscribers.set(room.id, new Set());
    subscribers.get(room.id).add(sub);
    try {
      send(await snapshot(room, member));
    } catch (err) {
      subscribers.get(room.id)?.delete(sub);
      throw err;
    }
    for (const event of held) send(event);
    held = null;
    return () => {
      const set = subscribers.get(room.id);
      set?.delete(sub);
      if (set && !set.size) subscribers.delete(room.id);
    };
  }

  async function post(roomId, token, { text } = {}) {
    const { room, member } = await authenticate(roomId, token);
    const body = String(text ?? '').trim();
    if (!body) throw bad('Write a message first.');
    if ([...body].length > LIMITS.text) throw bad(`Messages are limited to ${LIMITS.text} characters.`);
    const calls = mentionsHuddle(body);
    const message = await store.addMessage({
      id: newId(), roomId: room.id, authorId: member.id, authorName: member.name, kind: 'human', text: body, status: 'done', asked: calls, createdAt: now(),
    });
    await store.updateRoom(room.id, { lastActivityAt: message.createdAt });
    broadcast(room.id, { type: 'message', message: publicMessage(message) });
    if (calls) enqueueReply(room.id, message.id);
    return publicMessage(message);
  }

  // "Ask Huddle" beside a message sent without @huddle (ADR-0001,
  // QST-AI-TRIGGER): its author can ask after the fact, and so can the host.
  async function ask(roomId, token, messageId) {
    const { room, member } = await authenticate(roomId, token);
    const message = await store.getMessage(room.id, String(messageId));
    if (!message || message.kind !== 'human') throw new RoomError(404, 'message-not-found', 'That message is not in this room.');
    if (message.authorId !== member.id && member.role !== 'host') throw new RoomError(403, 'not-yours', 'Only the person who wrote that message, or the host, can ask Huddle about it.');
    if (message.asked) throw new RoomError(409, 'already-asked', 'Huddle has already been asked about that message.');
    await store.updateMessage(room.id, message.id, { asked: true });
    broadcast(room.id, { type: 'message', message: publicMessage({ ...message, asked: true }) });
    enqueueReply(room.id, message.id);
    return { ok: true };
  }

  /* ---------- Huddle's turn ---------- */

  // Replies in one room are written one at a time, in the order asked.
  function enqueueReply(roomId, triggerId) {
    const next = (queues.get(roomId) ?? Promise.resolve())
      .then(() => writeReply(roomId, triggerId))
      .catch((err) => log('reply failed', roomId, err?.message));
    queues.set(roomId, next);
    next.finally(() => {
      if (queues.get(roomId) === next) queues.delete(roomId);
    });
  }

  async function writeReply(roomId, triggerId) {
    const room = await store.getRoom(roomId);
    if (!room) return; // closed while waiting its turn
    const base = { id: newId(), roomId, authorId: null, authorName: HUDDLE, kind: 'huddle', model: room.model, replyTo: triggerId, createdAt: now() };

    if (room.spendLimitUsd != null && room.spentUsd >= room.spendLimitUsd) {
      const message = await store.addMessage({ ...base, text: '', status: 'error', error: `This room has used its $${room.spendLimitUsd.toFixed(2)} spending limit. The host can raise it in room settings.` });
      broadcast(roomId, { type: 'message', message: publicMessage(message) });
      return;
    }

    const history = await store.recentMessages(roomId, LIMITS.context + 20);
    const messages = huddleMessages(history, triggerId, room.name);
    const message = await store.addMessage({ ...base, text: '', status: 'streaming' });
    const partial = { text: '' };
    live.set(message.id, partial);
    broadcast(roomId, { type: 'message', message: publicMessage(message) });

    const controller = new AbortController();
    if (!running.has(roomId)) running.set(roomId, new Set());
    running.get(roomId).add(controller);
    let servedModel = room.model;
    let cost = null;
    let outcome;
    try {
      let apiKey;
      try {
        apiKey = keyBox.open(room.keySealed);
      } catch {
        // Sealed under a KEY_ENCRYPTION_SECRET the server no longer has.
        throw new Error('The room’s key could not be read on the server. The host can enter it again in room settings.');
      }
      for await (const event of streamChatWithRetry({ apiKey, model: room.model, messages, usage: true, signal: controller.signal, fetchImpl })) {
        if (event.type === 'text') {
          const at = partial.text.length;
          partial.text += event.text;
          broadcast(roomId, { type: 'delta', id: message.id, at, text: event.text });
        } else if (event.type === 'model') {
          servedModel = event.id;
        } else if (event.type === 'usage') {
          cost = event.cost;
        }
      }
      outcome = { text: partial.text, status: 'done', model: servedModel, costUsd: cost };
    } catch (err) {
      if (err?.name === 'AbortError') return; // the room was closed under it
      outcome = { text: partial.text, status: 'error', model: servedModel, costUsd: cost, error: huddleErrorText(err) };
    } finally {
      live.delete(message.id);
      running.get(roomId)?.delete(controller);
    }

    if (!(await store.getRoom(roomId))) return;
    await store.updateMessage(roomId, message.id, outcome);
    if (cost) await store.addSpend(roomId, cost);
    await store.updateRoom(roomId, { lastActivityAt: now() });
    broadcast(roomId, { type: 'message', message: publicMessage({ ...message, ...outcome }) });
    await broadcastRoom(roomId);
  }

  // Resolves once the room has no reply queued or streaming (for tests, and
  // for a clean shutdown).
  async function settled(roomId) {
    while (queues.has(roomId)) await queues.get(roomId);
  }

  /* ---------- host controls (ADR-0001, QST-ROOM-GUARDS = B) ---------- */

  async function updateSettings(roomId, token, patch = {}) {
    const { room } = await asHost(roomId, token);
    const changes = {};
    if (patch.name !== undefined) changes.name = cleanLine(patch.name, LIMITS.roomName) || room.name;
    if (patch.model !== undefined) changes.model = parseModel(patch.model);
    if (patch.spendLimitUsd !== undefined) changes.spendLimitUsd = parseSpendLimit(patch.spendLimitUsd);
    if (patch.apiKey !== undefined) changes.keySealed = keyBox.seal(parseKey(patch.apiKey));
    await store.updateRoom(room.id, changes);
    const updated = await store.getRoom(room.id);
    broadcast(room.id, { type: 'room', room: publicRoom(updated) });
    return publicRoom(updated);
  }

  // A new link; the old one stops admitting anyone. People already in stay.
  async function rotateInvite(roomId, token) {
    const { room } = await asHost(roomId, token);
    await store.updateRoom(room.id, { invite: newSecret() });
    await broadcastRoom(room.id);
    return publicRoom(await store.getRoom(room.id));
  }

  // The host removes a guest, or a guest leaves. The host cannot leave their
  // own room: they close it.
  async function removeMember(roomId, token, memberId) {
    const { room, member } = await authenticate(roomId, token);
    const leaving = memberId === member.id;
    if (!leaving && member.role !== 'host') throw hostOnly();
    const target = leaving ? member : await store.getMember(room.id, String(memberId));
    if (!target || target.removed) throw new RoomError(404, 'member-not-found', 'That person is not in this room.');
    if (target.role === 'host') throw new RoomError(400, 'host-stays', 'The host cannot leave; close the room instead.');
    await store.removeMember(room.id, target.id);
    broadcast(room.id, { type: 'removed' }, { only: target.id });
    for (const sub of [...(subscribers.get(room.id) ?? [])]) if (sub.memberId === target.id) sub.close();
    await notice(room.id, leaving ? `${target.name} left` : `${target.name} was removed by the host`);
    await broadcastMembers(room.id);
    return { ok: true };
  }

  async function destroy(roomId) {
    for (const controller of running.get(roomId) ?? []) controller.abort();
    running.delete(roomId);
    broadcast(roomId, { type: 'closed' });
    for (const sub of [...(subscribers.get(roomId) ?? [])]) sub.close();
    subscribers.delete(roomId);
    await store.deleteRoom(roomId); // the sealed key goes with it
  }

  async function close(roomId, token) {
    const { room } = await asHost(roomId, token);
    await destroy(room.id);
    log('room closed', room.id);
    return { ok: true };
  }

  // Deletes rooms with no message for `idleDays` (ADR-0001: automatic expiry).
  async function sweep() {
    const gone = await store.deleteRoomsIdleSince(now() - idleMs);
    for (const id of gone) {
      broadcast(id, { type: 'closed' });
      for (const sub of [...(subscribers.get(id) ?? [])]) sub.close();
      subscribers.delete(id);
    }
    if (gone.length) log('rooms expired', gone.length);
    return gone;
  }

  async function shutdown() {
    for (const set of subscribers.values()) for (const sub of [...set]) sub.close();
    subscribers.clear();
  }

  return { create, join, subscribe, post, ask, updateSettings, rotateInvite, removeMember, close, sweep, settled, shutdown };
}
