// The page's side of group rooms (src/js/room.js): links, the live feed's
// reconnects, and applying events — against a fake server, since the real one
// has its own tests (tests/server.test.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roomLink, parseJoinHash, connectRoom, applyRoomEvent, emptyRoomView, canAsk, spendMeter, roomApi, reconnectDelay } from '../src/js/room.js';

/* ---------- links ---------- */

test('a room link carries the invite in the fragment, and reads back exactly', () => {
  const link = roomLink('https://prorick.github.io/huddle-ai/', 'WxZUiWXEWtIf', 'oMlH9PVD1xrm_qIHoEMY-akVEgbSeJqi');
  assert.equal(link, 'https://prorick.github.io/huddle-ai/#join=WxZUiWXEWtIf.oMlH9PVD1xrm_qIHoEMY-akVEgbSeJqi');
  assert.deepEqual(parseJoinHash(new URL(link).hash), { roomId: 'WxZUiWXEWtIf', invite: 'oMlH9PVD1xrm_qIHoEMY-akVEgbSeJqi' });
  // Made while a room's own link was in the address bar: the old fragment goes.
  assert.equal(roomLink('https://x.io/h/#join=a.b', 'c', 'd'), 'https://x.io/h/#join=c.d');
  for (const junk of ['', '#', '#join=', '#join=abc', '#other=a.b', '#join=a.b.c', '#join=a b.c']) assert.equal(parseJoinHash(junk), null, junk);
});

/* ---------- the feed ---------- */

// A fake room server: each connection takes the next scripted response.
function fakeServer() {
  const enc = new TextEncoder();
  const queue = [];
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, auth: init.headers.Authorization });
    const next = queue.shift();
    if (!next) return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
    if (next.throws) throw next.throws;
    if (next.status && next.status !== 200) return new Response('{}', { status: next.status });
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const event of next.events) controller.enqueue(enc.encode(`data: ${JSON.stringify(event)}\n\n`));
          if (!next.stayOpen) controller.close();
        },
      }),
      { status: 200 },
    );
  };
  return { fetchImpl, seen, respond: (r) => queue.push(r) };
}

// Reconnect waits fire at once, so the tests do not sit through them. (The
// "waking" timer is cleared as soon as a response arrives, so it never fires.)
const instantTimers = () => ({
  setTimeout: (fn) => setTimeout(fn, 0),
  clearTimeout: (id) => clearTimeout(id),
});

const until = async (check, ms = 1000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
};

const snapshot = (text = 'hi') => ({ type: 'snapshot', room: { id: 'r' }, you: { id: 'me', role: 'guest' }, members: [], messages: [{ id: 'm1', seq: 1, kind: 'human', text, status: 'done' }] });

test('a dropped connection is reopened by itself, and each reconnect starts from a fresh snapshot', async () => {
  const server = fakeServer();
  server.respond({ events: [snapshot('first')] }); // then the server drops it
  server.respond({ throws: new TypeError('network down') });
  server.respond({ events: [snapshot('second')], stayOpen: true });
  const statuses = [];
  const events = [];
  const feed = connectRoom({ serverUrl: 'https://rooms.test', roomId: 'r', token: 'tok', onEvent: (e) => events.push(e), onStatus: (s) => statuses.push(s), fetchImpl: server.fetchImpl, timers: instantTimers() });
  await until(() => events.filter((e) => e.type === 'snapshot').length === 2);
  feed.stop();
  assert.deepEqual(events.map((e) => e.messages[0].text), ['first', 'second']);
  assert.equal(statuses[0], 'connecting');
  assert.ok(statuses.includes('reconnecting'));
  assert.equal(statuses.at(-1), 'live');
  assert.ok(server.seen.every((r) => r.auth === 'Bearer tok' && r.url === 'https://rooms.test/rooms/r/events'), 'the token travels in a header, never the URL');
});

test('a closed room or a removed member ends the feed for good, with no retrying', async () => {
  for (const [status, type] of [[404, 'closed'], [401, 'removed']]) {
    const server = fakeServer();
    server.respond({ status });
    const events = [];
    const statuses = [];
    connectRoom({ serverUrl: 's', roomId: 'r', token: 't', onEvent: (e) => events.push(e), onStatus: (s) => statuses.push(s), fetchImpl: server.fetchImpl, timers: instantTimers() });
    await until(() => statuses.includes('ended'));
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(events, [{ type }]);
    assert.equal(server.seen.length, 1, `${status}: no reconnect`);
  }
});

test('a server still waking up is reported, so the page can say why it is waiting', async () => {
  const server = fakeServer(); // never answers
  const statuses = [];
  const feed = connectRoom({ serverUrl: 's', roomId: 'r', token: 't', onEvent: () => {}, onStatus: (s) => statuses.push(s), fetchImpl: server.fetchImpl, wakeAfterMs: 10 });
  await until(() => statuses.includes('waking'));
  feed.stop();
  assert.deepEqual(statuses, ['connecting', 'waking']);
});

test('reconnects back off up to half a minute', () => {
  const mid = () => 0.5;
  assert.deepEqual([1, 2, 3, 4, 5, 6, 9].map((n) => reconnectDelay(n, mid)), [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
});

/* ---------- applying events ---------- */

const msg = (id, seq, extra = {}) => ({ id, seq, kind: 'human', authorId: 'a', authorName: 'A', text: '', status: 'done', asked: false, ...extra });

test('a reply builds up from its pieces, and a piece delivered twice is placed once', () => {
  const view = emptyRoomView();
  applyRoomEvent(view, { type: 'snapshot', room: {}, you: {}, members: [], messages: [msg('h', 5, { kind: 'huddle', status: 'streaming' })] });
  applyRoomEvent(view, { type: 'delta', id: 'h', at: 0, text: 'Hel' });
  applyRoomEvent(view, { type: 'delta', id: 'h', at: 3, text: 'lo' });
  applyRoomEvent(view, { type: 'delta', id: 'h', at: 3, text: 'lo' }); // again, after a reconnect
  assert.equal(view.messages[0].text, 'Hello');
  // A stale picture of the reply, held during the reconnect, arrives late.
  applyRoomEvent(view, { type: 'message', message: msg('h', 5, { kind: 'huddle', status: 'streaming', text: 'Hel' }) });
  assert.equal(view.messages[0].text, 'Hello', 'text already shown is not wound back');
  applyRoomEvent(view, { type: 'message', message: msg('h', 5, { kind: 'huddle', status: 'done', text: 'Hello there.' }) });
  assert.equal(view.messages[0].text, 'Hello there.');
  // Once finished, a late streaming picture does not reopen it.
  applyRoomEvent(view, { type: 'message', message: msg('h', 5, { kind: 'huddle', status: 'streaming', text: 'Hel' }) });
  assert.equal(view.messages[0].status, 'done');
  assert.equal(view.messages[0].text, 'Hello there.');
});

test('messages stay in the server’s order, and one delivered twice appears once', () => {
  const view = emptyRoomView();
  applyRoomEvent(view, { type: 'snapshot', room: {}, you: {}, members: [], messages: [msg('a', 1), msg('c', 3)] });
  applyRoomEvent(view, { type: 'message', message: msg('b', 2) });
  applyRoomEvent(view, { type: 'message', message: msg('c', 3) });
  applyRoomEvent(view, { type: 'message', message: msg('d', 4) });
  assert.deepEqual(view.messages.map((m) => m.id), ['a', 'b', 'c', 'd']);
});

test('“Ask Huddle” is offered on your own unasked messages — and on anyone’s to the host', () => {
  const view = emptyRoomView();
  view.you = { id: 'me', role: 'guest' };
  assert.ok(canAsk(view, msg('1', 1, { authorId: 'me' })));
  assert.ok(!canAsk(view, msg('2', 2, { authorId: 'me', asked: true })), 'already asked (or it said @huddle)');
  assert.ok(!canAsk(view, msg('3', 3, { authorId: 'someone' })));
  assert.ok(!canAsk(view, msg('4', 4, { authorId: 'me', kind: 'huddle' })));
  view.you = { id: 'host', role: 'host' };
  assert.ok(canAsk(view, msg('3', 3, { authorId: 'someone' })));
  view.ended = 'closed';
  assert.ok(!canAsk(view, msg('3', 3, { authorId: 'someone' })), 'not in a room that has ended');
});

test('the spending meter reads the way the host thinks about it', () => {
  assert.deepEqual(spendMeter({ spentUsd: 0.5, spendLimitUsd: 2 }), { fraction: 0.25, text: '$0.50 of $2.00' });
  assert.deepEqual(spendMeter({ spentUsd: 0.004, spendLimitUsd: 2 }).text, '<$0.01 of $2.00');
  assert.equal(spendMeter({ spentUsd: 3, spendLimitUsd: 2 }).fraction, 1);
  assert.deepEqual(spendMeter({ spentUsd: 1.234, spendLimitUsd: null }), { fraction: null, text: '$1.23 spent · no limit' });
});

test('a refusal from the room server arrives as its own sentence, and a network failure as a plain one', async () => {
  const refuse = async () => new Response(JSON.stringify({ error: { code: 'invite-invalid', message: 'This link no longer works.' } }), { status: 403 });
  const api = roomApi('https://rooms.test', { fetchImpl: refuse });
  await assert.rejects(api.join('r', { invite: 'x', name: 'Ana' }), (err) => err.status === 403 && err.code === 'invite-invalid' && err.message === 'This link no longer works.');
  const offline = roomApi('https://rooms.test', { fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
  await assert.rejects(offline.post('r', 't', 'hi'), /Could not reach the room server/);
});
