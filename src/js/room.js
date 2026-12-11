// The page's side of group rooms (ADR-0001, ADR-0002): room links, calls to
// the room server, the live feed with its reconnects, and how each event
// changes what the page shows. No DOM here, so it can be tested without a
// browser; app.js draws the result.

import { sseData } from './openrouter.js';

/* ---------- links ---------- */

// The invite rides in the URL fragment: browsers never send the fragment to
// a server or put it in a Referer header, so the link's secret reaches only
// the room server, and only when someone joins.
export function roomLink(pageUrl, roomId, invite) {
  return `${pageUrl.split('#')[0]}#join=${encodeURIComponent(roomId)}.${encodeURIComponent(invite)}`;
}

export function parseJoinHash(hash) {
  const match = /^#?join=([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(String(hash ?? '').trim());
  return match ? { roomId: match[1], invite: match[2] } : null;
}

/* ---------- calls ---------- */

export class RoomApiError extends Error {
  constructor(message, { status = null, code = null } = {}) {
    super(message);
    this.name = 'RoomApiError';
    this.status = status;
    this.code = code;
  }
}

export async function roomRequest(serverUrl, method, path, { token, body, fetchImpl = globalThis.fetch, signal } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetchImpl(serverUrl + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal, cache: 'no-store' });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new RoomApiError('Could not reach the room server. Check your connection, then try again.');
  }
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    // An empty or non-JSON body: the status has to do.
  }
  if (!res.ok) {
    throw new RoomApiError(payload?.error?.message || `The room server answered ${res.status}.`, { status: res.status, code: payload?.error?.code ?? null });
  }
  return payload;
}

const enc = encodeURIComponent;
export function roomApi(serverUrl, { fetchImpl = globalThis.fetch } = {}) {
  const call = (method, path, options = {}) => roomRequest(serverUrl, method, path, { fetchImpl, ...options });
  return {
    create: (body, opts) => call('POST', '/rooms', { body, ...opts }),
    join: (roomId, body, opts) => call('POST', `/rooms/${enc(roomId)}/join`, { body, ...opts }),
    post: (roomId, token, text) => call('POST', `/rooms/${enc(roomId)}/messages`, { token, body: { text } }),
    ask: (roomId, token, messageId) => call('POST', `/rooms/${enc(roomId)}/messages/${enc(messageId)}/ask`, { token }),
    update: (roomId, token, patch) => call('PATCH', `/rooms/${enc(roomId)}`, { token, body: patch }),
    newLink: (roomId, token) => call('POST', `/rooms/${enc(roomId)}/invite`, { token }),
    remove: (roomId, token, memberId) => call('DELETE', `/rooms/${enc(roomId)}/members/${enc(memberId)}`, { token }),
    close: (roomId, token) => call('DELETE', `/rooms/${enc(roomId)}`, { token }),
  };
}

/* ---------- the live feed ---------- */

// Waits before reconnect number `attempt`: 1 s, 2 s, 4 s … up to 30 s.
export function reconnectDelay(attempt, random = Math.random) {
  return Math.round(Math.min(30_000, 1000 * 2 ** Math.max(0, attempt - 1)) * (0.8 + random() * 0.4));
}

// Keeps a member's feed open until stopped, the room is closed, or they are
// removed. Reports its state through `onStatus`:
//   'connecting'   first attempt
//   'waking'       still no answer after a few seconds: Render's free tier
//                  takes up to about a minute to wake a sleeping server
//   'live'         the snapshot has arrived
//   'reconnecting' the connection dropped; trying again
//   'ended'        closed or removed (the matching event is also delivered)
export function connectRoom({ serverUrl, roomId, token, onEvent, onStatus = () => {}, fetchImpl = globalThis.fetch, timers = globalThis, random = Math.random, wakeAfterMs = 4000 }) {
  let stopped = false;
  let controller = null;
  let sleeping = null;

  const pause = (ms) =>
    new Promise((resolve) => {
      const id = timers.setTimeout(resolve, ms);
      sleeping = () => {
        timers.clearTimeout(id);
        resolve();
      };
    });

  async function run() {
    for (let attempt = 0; !stopped; attempt++) {
      if (attempt > 0) {
        onStatus('reconnecting');
        await pause(reconnectDelay(attempt, random));
        if (stopped) return;
      } else {
        onStatus('connecting');
      }
      controller = new AbortController();
      const wake = timers.setTimeout(() => onStatus('waking'), wakeAfterMs);
      try {
        const res = await fetchImpl(`${serverUrl}/rooms/${encodeURIComponent(roomId)}/events`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
          cache: 'no-store',
        });
        timers.clearTimeout(wake);
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          // Not a hiccup: this browser is out of the room, or the room is gone.
          stopped = true;
          onEvent({ type: res.status === 404 ? 'closed' : 'removed' });
          onStatus('ended');
          return;
        }
        if (!res.ok) continue;
        for await (const data of sseData(res.body)) {
          let event;
          try {
            event = JSON.parse(data);
          } catch {
            continue;
          }
          if (event.type === 'snapshot') {
            attempt = 0;
            onStatus('live');
          }
          onEvent(event);
          if (event.type === 'closed' || event.type === 'removed') {
            stopped = true;
            onStatus('ended');
            return;
          }
        }
      } catch {
        timers.clearTimeout(wake);
        // A dropped connection or an abort; the loop decides which.
      }
    }
  }

  run();
  return {
    stop() {
      stopped = true;
      controller?.abort();
      sleeping?.();
    },
  };
}

/* ---------- applying events ---------- */

export function emptyRoomView() {
  return { room: null, you: null, members: [], messages: [], ended: null };
}

const KEEP = 500; // messages held in the page; the server sends the last 200 on connect

function upsert(messages, incoming) {
  const index = messages.findIndex((m) => m.id === incoming.id);
  if (index === -1) {
    // Usually the newest; placed by the server's order either way.
    let at = messages.length;
    while (at > 0 && messages[at - 1].seq > incoming.seq) at--;
    messages.splice(at, 0, { ...incoming });
    return;
  }
  const current = messages[index];
  // An older picture of a reply still being written must not wind back text
  // that deltas have already added (events held during a reconnect can arrive
  // after newer ones).
  if (incoming.status === 'streaming' && current.status === 'streaming' && current.text.length > incoming.text.length) {
    messages[index] = { ...incoming, text: current.text };
  } else if (incoming.status === 'streaming' && current.status !== 'streaming') {
    // A finished reply never goes back to streaming.
  } else {
    messages[index] = { ...incoming };
  }
}

// Folds one server event into the view and returns it. Every event is safe to
// apply twice, because the server may deliver one both inside a snapshot and
// after it (server/rooms.js, subscribe).
export function applyRoomEvent(view, event) {
  switch (event.type) {
    case 'snapshot':
      view.room = event.room;
      view.you = event.you;
      view.members = event.members;
      view.messages = event.messages.map((m) => ({ ...m }));
      view.ended = null;
      break;
    case 'message':
      upsert(view.messages, event.message);
      if (view.messages.length > KEEP) view.messages.splice(0, view.messages.length - KEEP);
      break;
    case 'delta': {
      const message = view.messages.find((m) => m.id === event.id);
      if (!message || message.status !== 'streaming') break;
      // `at` is where the piece starts. Already have it: skip. Overlapping
      // what we have: replace from there. A gap means a piece was missed;
      // the final message (or the next snapshot) repairs it.
      if (event.at === message.text.length) message.text += event.text;
      else if (event.at < message.text.length && event.at + event.text.length > message.text.length) message.text = message.text.slice(0, event.at) + event.text;
      break;
    }
    case 'members':
      view.members = event.members;
      break;
    case 'room':
      view.room = event.room;
      break;
    case 'removed':
      view.ended = 'removed';
      break;
    case 'closed':
      view.ended = 'closed';
      break;
    default:
      break;
  }
  return view;
}

// Who may press "Ask Huddle" on a message: it is a person's message that has
// not called Huddle yet, and you wrote it or you are the host.
export function canAsk(view, message) {
  return Boolean(view.you) && !view.ended && message.kind === 'human' && !message.asked && (message.authorId === view.you.id || view.you.role === 'host');
}

// The room's spending as a meter: 0–1, and words for it.
export function spendMeter(room) {
  const spent = room?.spentUsd ?? 0;
  const limit = room?.spendLimitUsd;
  const money = (n) => (n > 0 && n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`);
  if (limit == null) return { fraction: null, text: `${money(spent)} spent · no limit` };
  return { fraction: limit > 0 ? Math.min(1, spent / limit) : 1, text: `${money(spent)} of $${limit.toFixed(2)}` };
}
