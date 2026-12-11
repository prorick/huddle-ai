// Persistence for the chat page. Everything — settings, the API key, and all
// conversations — lives in ONE localStorage entry, so a save is atomic and the
// whole state can be inspected or deleted in one place (ADR-0001).
//
// The key is prefixed with the project name because GitHub Pages serves every
// project site of an account from the same origin, and localStorage is shared
// per origin.

export const STORAGE_KEY = 'huddle-ai:v1';
export const DEFAULT_MODEL = 'openrouter/auto';
const UNTITLED = 'New chat';

// The kinds of individual chat (ADR-0001's Decision). Group rooms live on the
// server; this browser keeps only how to reach them (`rooms`, below).
export const CHAT_KINDS = ['single', 'duo', 'side'];
const PAIR_KINDS = new Set(['duo', 'side']);

export function emptyState() {
  return {
    version: 1,
    settings: {
      apiKey: '',
      // The last model chosen for a one-model chat: what the next one starts on.
      model: DEFAULT_MODEL,
      systemPrompt: '',
      thinking: true,
      // The last pair chosen for a two-model chat, and the last model chosen
      // for a room's Huddle (ADR-0001, QST-GROUP-AI: pre-filled with the last
      // used, or the default).
      pairModels: [DEFAULT_MODEL, DEFAULT_MODEL],
      roomModel: DEFAULT_MODEL,
      // The name this person goes by in rooms.
      name: '',
    },
    conversations: [],
    // Rooms this browser has joined or created: { id, invite, token,
    // memberId, role, name, joinedAt, updatedAt, ended }. The token is this
    // browser's proof of membership; it never leaves except to the room server.
    rooms: [],
    // A conversation's id, or `room:<id>` for a room.
    activeId: null,
  };
}

export const roomKey = (id) => `room:${id}`;

const str = (v, fallback = '') => (typeof v === 'string' ? v : fallback);
const num = (v, fallback) => (Number.isFinite(v) ? v : fallback);
const modelId = (v) => str(v).trim() || DEFAULT_MODEL;

// Coerce whatever was stored into the current shape. Anything unrecognisable is
// dropped rather than trusted: the page must still open if the entry was
// written by an older version or edited by hand.
function normalize(raw) {
  const state = emptyState();
  const s = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
  state.settings.apiKey = str(s.apiKey);
  state.settings.model = str(s.model).trim() || DEFAULT_MODEL;
  state.settings.systemPrompt = str(s.systemPrompt);
  state.settings.thinking = s.thinking !== false; // on unless switched off; entries saved before ADR-0002 have no value
  const pair = Array.isArray(s.pairModels) ? s.pairModels : [];
  state.settings.pairModels = [modelId(pair[0]), modelId(pair[1])];
  state.settings.roomModel = modelId(s.roomModel);
  state.settings.name = str(s.name).trim().slice(0, 40);

  const now = Date.now();
  for (const c of Array.isArray(raw.conversations) ? raw.conversations : []) {
    if (!c || typeof c !== 'object' || typeof c.id !== 'string' || !Array.isArray(c.messages)) continue;
    const messages = [];
    for (const m of c.messages) {
      if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') continue;
      const msg = { role: m.role, content: m.content };
      if (typeof m.model === 'string') msg.model = m.model;
      if (typeof m.error === 'string') msg.error = m.error;
      // The model's thinking for this reply, how long it took, and whether
      // thinking was asked for but none was shared (ADR-0002).
      if (typeof m.reasoning === 'string' && m.reasoning) msg.reasoning = m.reasoning;
      if (Number.isFinite(m.thinkingMs)) msg.thinkingMs = m.thinkingMs;
      if (m.noThinking === true) msg.noThinking = true;
      // Which of a two-model chat's models wrote this reply.
      if (m.role === 'assistant' && (m.slot === 0 || m.slot === 1)) msg.slot = m.slot;
      messages.push(msg);
    }
    // Chats saved before there were kinds are one-model chats.
    const kind = CHAT_KINDS.includes(c.kind) ? c.kind : 'single';
    const conv = {
      id: c.id,
      kind,
      title: str(c.title).trim() || UNTITLED,
      createdAt: num(c.createdAt, now),
      updatedAt: num(c.updatedAt, now),
      messages,
    };
    if (PAIR_KINDS.has(kind)) {
      const models = Array.isArray(c.models) ? c.models : [];
      conv.models = [modelId(models[0]), modelId(models[1])];
    } else {
      // The model this chat talks to (ADR-0005, QST-MODEL-SCOPE = B). Chats
      // saved before then have none and use the page's last choice.
      const model = str(c.model).trim();
      if (model) conv.model = model;
    }
    state.conversations.push(conv);
  }

  for (const r of Array.isArray(raw.rooms) ? raw.rooms : []) {
    if (!r || typeof r !== 'object' || typeof r.id !== 'string' || typeof r.token !== 'string' || !r.id || !r.token) continue;
    if (state.rooms.some((x) => x.id === r.id)) continue;
    state.rooms.push({
      id: r.id,
      invite: str(r.invite),
      token: r.token,
      memberId: str(r.memberId),
      role: r.role === 'host' ? 'host' : 'guest',
      name: str(r.name).trim() || 'Room',
      joinedAt: num(r.joinedAt, now),
      updatedAt: num(r.updatedAt, now),
      ended: r.ended === 'closed' || r.ended === 'removed' ? r.ended : null,
    });
  }

  const active = str(raw.activeId, null);
  const known = state.conversations.some((c) => c.id === active) || state.rooms.some((r) => roomKey(r.id) === active);
  state.activeId = known ? active : null;
  return state;
}

function isQuotaError(err) {
  return Boolean(err) && (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED' || err.code === 22);
}

// `storage` is anything with the Web Storage shape (getItem/setItem/removeItem).
export function createStore(storage) {
  return {
    // -> { state, problem: null | 'unavailable' | 'unreadable', backupKey? }
    load() {
      let text;
      try {
        text = storage.getItem(STORAGE_KEY);
      } catch {
        return { state: emptyState(), problem: 'unavailable' };
      }
      if (text == null) return { state: emptyState(), problem: null };
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
        return { state: normalize(parsed), problem: null };
      } catch {
        // Never overwrite what we could not read: set the raw text aside so
        // the next save does not destroy someone's conversations.
        const backupKey = `${STORAGE_KEY}:unreadable-${Date.now()}`;
        try {
          storage.setItem(backupKey, text);
        } catch {
          return { state: emptyState(), problem: 'unreadable', backupKey: null };
        }
        return { state: emptyState(), problem: 'unreadable', backupKey };
      }
    },

    // -> { ok: true } | { ok: false, reason: 'full' | 'unavailable' }
    save(state) {
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify(state));
        return { ok: true };
      } catch (err) {
        return { ok: false, reason: isQuotaError(err) ? 'full' : 'unavailable' };
      }
    },
  };
}

// A new individual chat. `model` is for a one-model chat; `models` (two ids)
// for a two-voices or side-by-side one.
export function createConversation({ id = globalThis.crypto.randomUUID(), now = Date.now(), kind = 'single', model, models } = {}) {
  const conv = { id, kind: CHAT_KINDS.includes(kind) ? kind : 'single', title: UNTITLED, createdAt: now, updatedAt: now, messages: [] };
  if (PAIR_KINDS.has(conv.kind)) conv.models = [modelId(models?.[0]), modelId(models?.[1])];
  else if (model) conv.model = modelId(model);
  return conv;
}

// A sidebar title from the first thing the person typed: one line, cut at a
// word boundary.
export function titleFrom(text, max = 48) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  if (!flat) return UNTITLED;
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

export function appendMessage(conv, message, now = Date.now()) {
  const firstUserMessage = message.role === 'user' && !conv.messages.some((m) => m.role === 'user');
  conv.messages.push(message);
  conv.updatedAt = now;
  if (firstUserMessage) conv.title = titleFrom(message.content);
  return message;
}

// Each chat keeps its own model (ADR-0005, QST-MODEL-SCOPE = B). The page's
// `settings.model` is the last model chosen anywhere: what a new chat starts
// on, and what an older chat with no model of its own uses.
export function modelFor(state, conv) {
  return conv?.model || state.settings.model || DEFAULT_MODEL;
}

// Choosing a model while a chat is open changes that chat — no other — and
// becomes the starting model for new chats. With no chat open (a blank "New
// chat"), it only sets what the next chat starts on.
export function chooseModel(state, conv, id, slot = 0) {
  const model = String(id).trim() || DEFAULT_MODEL;
  if (conv && PAIR_KINDS.has(conv.kind)) {
    conv.models[slot] = model;
    state.settings.pairModels[slot] = model;
    return model;
  }
  state.settings.model = model;
  if (conv) conv.model = model;
  return model;
}

// The models a chat talks to, in column order: one for a one-model chat, two
// for the others.
export function modelsFor(state, conv) {
  if (conv && PAIR_KINDS.has(conv.kind)) return [...conv.models];
  return [modelFor(state, conv)];
}

/* ---------- rooms (ADR-0001: group chats live on the server) ---------- */

export function findRoom(state, id) {
  return state.rooms.find((r) => r.id === id) ?? null;
}

// Remembers a room this browser created or joined. Joining a room it already
// knows (the same link opened twice) refreshes the entry instead of adding one.
export function rememberRoom(state, { room, you, token }, now = Date.now()) {
  const entry = { id: room.id, invite: room.invite ?? '', token, memberId: you.id, role: you.role === 'host' ? 'host' : 'guest', name: room.name, joinedAt: now, updatedAt: now, ended: null };
  state.rooms = state.rooms.filter((r) => r.id !== room.id);
  state.rooms.push(entry);
  return entry;
}

export function forgetRoom(state, id) {
  state.rooms = state.rooms.filter((r) => r.id !== id);
  if (state.activeId === roomKey(id)) state.activeId = sidebarItems(state)[0]?.key ?? null;
}

// Everything in the sidebar, most recently used first: individual chats and
// rooms, each with the key that `activeId` uses for it.
export function sidebarItems(state) {
  const items = [
    ...state.conversations.map((c) => ({ key: c.id, kind: c.kind, title: c.title, updatedAt: c.updatedAt, conv: c })),
    ...state.rooms.map((r) => ({ key: roomKey(r.id), kind: 'group', title: r.name, updatedAt: r.updatedAt, room: r })),
  ];
  return items.sort((a, b) => b.updatedAt - a.updatedAt);
}

export const TITLE_MAX = 100;

// Renames a conversation to what the person typed, on one line. A blank name
// changes nothing (returns false), so clearing the box cannot leave a chat
// without a title. Renaming is not using the chat: it keeps its place in the
// sidebar, which is ordered by last use.
export function renameConversation(conv, title) {
  // Cut by characters, not UTF-16 units, so an emoji at the limit is not split.
  const flat = [...String(title).replace(/\s+/g, ' ').trim()].slice(0, TITLE_MAX).join('').trimEnd();
  if (!flat) return false;
  conv.title = flat;
  return true;
}

export function recentFirst(conversations) {
  return [...conversations].sort((a, b) => b.updatedAt - a.updatedAt);
}

// Removes a conversation. If it was the one on screen, the most recently used
// remaining conversation takes its place (or none, which shows a blank chat).
export function removeConversation(state, id) {
  state.conversations = state.conversations.filter((c) => c.id !== id);
  if (state.activeId === id) state.activeId = sidebarItems(state)[0]?.key ?? null;
}
