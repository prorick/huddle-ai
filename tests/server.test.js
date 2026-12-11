// The room server (ADR-0001, ADR-0002), exercised over real HTTP on a random
// port: an in-memory store, a controllable clock, and a fake OpenRouter that
// records what it was sent. Each test is something people in a room will do.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { createKeyBox } from '../server/crypto.js';
import { createMemoryStore } from '../server/store-memory.js';
import { huddleMessages, mentionsHuddle } from '../server/rooms.js';
import { sseData } from '../src/js/openrouter.js';

const HOST_KEY = 'sk-or-v1-the-hosts-secret-key-0123456789';
const ORIGIN = 'https://prorick.github.io';
const DAY = 24 * 60 * 60 * 1000;

/* ---------- a fake OpenRouter ---------- */

// Each call to chat/completions takes the next script: a list of text pieces
// (streamed as deltas), a `{ cost }` for the usage chunk, a `{ status }` to
// fail with, or a `{ wait: promise }` to pause the stream there.
function fakeOpenRouter() {
  const calls = [];
  const scripts = [];
  const enc = new TextEncoder();
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, auth: init.headers.Authorization, body });
    const script = scripts.shift() ?? ['Hello from Huddle.'];
    const failure = script.find((step) => step?.status);
    if (failure) return new Response(JSON.stringify({ error: { message: 'nope', code: failure.status } }), { status: failure.status });
    return new Response(
      new ReadableStream({
        async start(controller) {
          init.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
          const send = (obj) => controller.enqueue(enc.encode(`data: ${JSON.stringify(obj)}\n\n`));
          for (const step of script) {
            if (typeof step === 'string') send({ model: body.model, choices: [{ delta: { content: step } }] });
            else if (step.wait) await step.wait;
            else if ('cost' in step) send({ choices: [{ delta: {} }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: step.cost } });
          }
          if (init.signal?.aborted) return;
          controller.enqueue(enc.encode('data: [DONE]\n\n'));
          controller.close();
        },
      }),
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    );
  };
  return { fetchImpl, calls, script: (...steps) => scripts.push(steps) };
}

/* ---------- a running server ---------- */

async function startServer(t, { idleDays = 14 } = {}) {
  const store = createMemoryStore();
  const openrouter = fakeOpenRouter();
  const clock = { now: Date.parse('2026-12-11T12:00:00Z') };
  const { server, rooms } = createApp({
    store,
    keyBox: createKeyBox('test-secret-that-is-long-enough'),
    fetchImpl: openrouter.fetchImpl,
    now: () => clock.now,
    idleDays,
    allowedOrigins: [ORIGIN],
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  // Every byte the server sends anyone, so a test can say the key was never among them.
  const transcript = [];
  const feeds = [];

  async function api(method, path, { token, body, origin } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body) headers['Content-Type'] = 'application/json';
    if (origin) headers.Origin = origin;
    const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    transcript.push(text);
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  }

  // A member's live feed, read the way the page reads it.
  async function feed(roomId, token) {
    const controller = new AbortController();
    const res = await fetch(`${base}/rooms/${roomId}/events`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
    const events = [];
    let wake = () => {};
    const state = { ended: false };
    if (res.ok) {
      (async () => {
        try {
          for await (const data of sseData(res.body)) {
            transcript.push(data);
            events.push(JSON.parse(data));
            wake();
          }
        } catch {
          // aborted by the test
        }
        state.ended = true;
        wake();
      })();
    }
    const handle = {
      status: res.status,
      events,
      state,
      // Resolves with the first event matching `pred` (seen or yet to come).
      async until(pred, ms = 2000) {
        const deadline = Date.now() + ms;
        for (;;) {
          const found = events.find(pred);
          if (found) return found;
          if (state.ended) throw new Error(`feed ended without the event; saw: ${events.map((e) => e.type).join(', ')}`);
          if (Date.now() > deadline) throw new Error(`timed out; saw: ${events.map((e) => e.type).join(', ')}`);
          await new Promise((resolve) => {
            wake = resolve;
            setTimeout(resolve, 25);
          });
        }
      },
      async ended(ms = 2000) {
        const deadline = Date.now() + ms;
        while (!state.ended) {
          if (Date.now() > deadline) throw new Error('feed did not end');
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      },
      close: () => controller.abort(),
    };
    feeds.push(handle);
    return handle;
  }

  async function createRoom(extra = {}) {
    const res = await api('POST', '/rooms', { body: { name: 'Study group', hostName: 'Prothit', apiKey: HOST_KEY, model: 'anthropic/claude-sonnet-5', ...extra } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body;
  }

  async function joinRoom(room, name, invite = room.room.invite) {
    return api('POST', `/rooms/${room.room.id}/join`, { body: { invite, name } });
  }

  t.after(async () => {
    for (const f of feeds) f.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  return { store, openrouter, clock, rooms, base, api, feed, createRoom, joinRoom, transcript };
}

/* ---------- the room, end to end ---------- */

test('a guest who opens the link joins without a key, and everyone sees each other’s messages live', async (t) => {
  const s = await startServer(t);
  const host = await s.createRoom();
  assert.equal(host.you.role, 'host');
  const hostFeed = await s.feed(host.room.id, host.token);
  const snap = await hostFeed.until((e) => e.type === 'snapshot');
  assert.equal(snap.room.name, 'Study group');

  const guest = await s.joinRoom(host, 'Maya');
  assert.equal(guest.status, 200);
  assert.equal(guest.body.you.role, 'guest');
  await hostFeed.until((e) => e.type === 'members' && e.members.some((m) => m.name === 'Maya'));
  await hostFeed.until((e) => e.type === 'message' && e.message.kind === 'notice' && e.message.text === 'Maya joined');

  const guestFeed = await s.feed(host.room.id, guest.body.token);
  await guestFeed.until((e) => e.type === 'snapshot');
  const sent = await s.api('POST', `/rooms/${host.room.id}/messages`, { token: guest.body.token, body: { text: 'hi all' } });
  assert.equal(sent.status, 201);

  const seen = await hostFeed.until((e) => e.type === 'message' && e.message.text === 'hi all');
  assert.equal(seen.message.authorName, 'Maya');
  await guestFeed.until((e) => e.type === 'message' && e.message.text === 'hi all');
  assert.equal(s.openrouter.calls.length, 0, 'a message without @huddle must not spend the host’s credit');
});

test('@huddle gets one reply, streamed to everyone, paid with the host’s key — which no one ever receives', async (t) => {
  const s = await startServer(t);
  const host = await s.createRoom();
  const guest = (await s.joinRoom(host, 'Maya')).body;
  const guestFeed = await s.feed(host.room.id, guest.token);
  await guestFeed.until((e) => e.type === 'snapshot');

  await s.api('POST', `/rooms/${host.room.id}/messages`, { token: host.token, body: { text: 'We are comparing sorting algorithms.' } });
  s.openrouter.script('Merge sort ', 'is stable.', { cost: 0.0042 });
  await s.api('POST', `/rooms/${host.room.id}/messages`, { token: guest.token, body: { text: '@Huddle which one is stable?' } });

  const done = await guestFeed.until((e) => e.type === 'message' && e.message.kind === 'huddle' && e.message.status === 'done');
  assert.equal(done.message.text, 'Merge sort is stable.');
  assert.equal(done.message.costUsd, 0.0042);
  assert.ok(guestFeed.events.some((e) => e.type === 'delta' && e.text === 'Merge sort '), 'the reply streams as it is written');
  const roomEvent = await guestFeed.until((e) => e.type === 'room' && e.room.spentUsd > 0);
  assert.equal(roomEvent.room.spentUsd, 0.0042);

  assert.equal(s.openrouter.calls.length, 1);
  const call = s.openrouter.calls[0];
  assert.equal(call.auth, `Bearer ${HOST_KEY}`);
  assert.equal(call.body.model, 'anthropic/claude-sonnet-5');
  assert.deepEqual(call.body.usage, { include: true });
  const lastTurn = call.body.messages.at(-1);
  assert.equal(lastTurn.role, 'user');
  assert.match(lastTurn.content, /Prothit: We are comparing sorting algorithms\.\n\nMaya: @Huddle which one is stable\?/);

  assert.ok(!s.transcript.some((text) => text.includes(HOST_KEY)), 'the host’s key must never be sent to any client');
  const stored = await s.store.getRoom(host.room.id);
  assert.ok(!JSON.stringify(stored).includes(HOST_KEY), 'the key is stored only sealed');
});

test('a message sent without @huddle can be asked about afterwards by its author, once', async (t) => {
  const s = await startServer(t);
  const host = await s.createRoom();
  const maya = (await s.joinRoom(host, 'Maya')).body;
  const sam = (await s.joinRoom(host, 'Sam')).body;
  const sent = await s.api('POST', `/rooms/${host.room.id}/messages`, { token: maya.token, body: { text: 'what is a monad' } });
  assert.equal(sent.body.asked, false);
  assert.equal(s.openrouter.calls.length, 0);

  const bySam = await s.api('POST', `/rooms/${host.room.id}/messages/${sent.body.id}/ask`, { token: sam.token });
  assert.equal(bySam.status, 403, 'someone else cannot spend the host’s credit on Maya’s message');

  const byMaya = await s.api('POST', `/rooms/${host.room.id}/messages/${sent.body.id}/ask`, { token: maya.token });
  assert.equal(byMaya.status, 202);
  await s.rooms.settled(host.room.id);
  assert.equal(s.openrouter.calls.length, 1);
  assert.match(s.openrouter.calls[0].body.messages.at(-1).content, /Maya: what is a monad$/);

  const again = await s.api('POST', `/rooms/${host.room.id}/messages/${sent.body.id}/ask`, { token: maya.token });
  assert.equal(again.status, 409);
  assert.equal(s.openrouter.calls.length, 1);
});

test('a new link stops the old one from admitting anyone, but people already in stay in', async (t) => {
  const s = await startServer(t);
  const host = await s.createRoom();
  const maya = (await s.joinRoom(host, 'Maya')).body;
  const oldInvite = host.room.invite;

  assert.equal((await s.api('POST', `/rooms/${host.room.id}/invite`, { token: maya.token })).status, 403, 'only the host makes new links');
  const rotated = await s.api('POST', `/rooms/${host.room.id}/invite`, { token: host.token });
  assert.equal(rotated.status, 200);
  assert.notEqual(rotated.body.invite, oldInvite);

  assert.equal((await s.joinRoom(host, 'Leaked', oldInvite)).status, 403);
  assert.equal((await s.joinRoom(host, 'Friend', rotated.body.invite)).status, 200);
  assert.equal((await s.api('POST', `/rooms/${host.room.id}/messages`, { token: maya.token, body: { text: 'still here' } })).status, 201);
});

test('a removed guest is told, their feed closes, and their token stops working', async (t) => {
  const s = await startServer(t);
  const host = await s.createRoom();
  const maya = (await s.joinRoom(host, 'Maya')).body;
  const mayaFeed = await s.feed(host.room.id, maya.token);
  const hostFeed = await s.feed(host.room.id, host.token);
  await mayaFeed.until((e) => e.type === 'snapshot');
  await hostFeed.until((e) => e.type === 'snapshot');

  assert.equal((await s.api('DELETE', `/rooms/${host.room.id}/members/${host.you.id}`, { token: maya.token })).status, 403, 'a guest cannot remove the host');
  const removed = await s.api('DELETE', `/rooms/${host.room.id}/members/${maya.you.id}`, { token: host.token });
  assert.equal(removed.status, 200);

  await mayaFeed.until((e) => e.type === 'removed');
  await mayaFeed.ended();
  await hostFeed.until((e) => e.type === 'message' && e.message.text === 'Maya was removed by the host');
  assert.equal((await s.api('POST', `/rooms/${host.room.id}/messages`, { token: maya.token, body: { text: 'let me back' } })).status, 401);
  assert.equal((await s.feed(host.room.id, maya.token)).status, 401);
});

test('once the room’s spending limit is used, @huddle answers with a notice instead of calling OpenRouter', async (t) => {
  const s = await startServer(t);
  const host = await s.createRoom({ spendLimitUsd: 0.01 });
  s.openrouter.script('First answer.', { cost: 0.012 });
  await s.api('POST', `/rooms/${host.room.id}/messages`, { token: host.token, body: { text: '@huddle one' } });
  await s.rooms.settled(host.room.id);
  assert.equal(s.openrouter.calls.length, 1);

  const hostFeed = await s.feed(host.room.id, host.token);
  const snap = await hostFeed.until((e) => e.type === 'snapshot');
  assert.equal(snap.room.spentUsd, 0.012);
  await s.api('POST', `/rooms/${host.room.id}/messages`, { token: host.token, body: { text: '@huddle two' } });
  const refused = await hostFeed.until((e) => e.type === 'message' && e.message.kind === 'huddle' && e.message.status === 'error');
  assert.match(refused.message.error, /\$0\.01 spending limit/);
  assert.equal(s.openrouter.calls.length, 1, 'no second call once the limit is reached');

  // The host raises the limit, and Huddle answers again.
  const raised = await s.api('PATCH', `/rooms/${host.room.id}`, { token: host.token, body: { spendLimitUsd: 1 } });
  assert.equal(raised.body.spendLimitUsd, 1);
  await s.api('POST', `/rooms/${host.room.id}/messages`, { token: host.token, body: { text: '@huddle three' } });
  await s.rooms.settled(host.room.id);
  assert.equal(s.openrouter.calls.length, 2);
});

test('a reconnect mid-reply gets the reply so far in its snapshot, and the rest live', async (t) => {
  // Render's free tier drops connections; the reader must not lose the reply.
  const s = await startServer(t);
  const host = await s.createRoom();
  let release;
  const paused = new Promise((resolve) => {
    release = resolve;
  });
  s.openrouter.script('The first half, ', { wait: paused }, 'and the second.');
  const first = await s.feed(host.room.id, host.token);
  await first.until((e) => e.type === 'snapshot');
  await s.api('POST', `/rooms/${host.room.id}/messages`, { token: host.token, body: { text: '@huddle tell me' } });
  await first.until((e) => e.type === 'delta' && e.text === 'The first half, ');
  first.close(); // the connection drops

  const second = await s.feed(host.room.id, host.token);
  const snap = await second.until((e) => e.type === 'snapshot');
  const streaming = snap.messages.find((m) => m.kind === 'huddle');
  assert.equal(streaming.status, 'streaming');
  assert.equal(streaming.text, 'The first half, ');

  release();
  const done = await second.until((e) => e.type === 'message' && e.message.kind === 'huddle' && e.message.status === 'done');
  assert.equal(done.message.text, 'The first half, and the second.');
  const delta = second.events.find((e) => e.type === 'delta');
  assert.equal(delta.at, 'The first half, '.length, 'deltas say where they go, so a client can place them exactly once');
});

test('when OpenRouter refuses the host’s key, the room is told in words that fit a room', async (t) => {
  const s = await startServer(t);
  const host = await s.createRoom();
  const hostFeed = await s.feed(host.room.id, host.token);
  s.openrouter.script({ status: 401 });
  await s.api('POST', `/rooms/${host.room.id}/messages`, { token: host.token, body: { text: '@huddle hello' } });
  const failed = await hostFeed.until((e) => e.type === 'message' && e.message.status === 'error');
  assert.match(failed.message.error, /did not accept the host’s key/);

  // The host pastes a new key; the next call uses it.
  await s.api('PATCH', `/rooms/${host.room.id}`, { token: host.token, body: { apiKey: 'sk-or-v1-a-fresh-key' } });
  await s.api('POST', `/rooms/${host.room.id}/messages`, { token: host.token, body: { text: '@huddle again' } });
  await s.rooms.settled(host.room.id);
  assert.equal(s.openrouter.calls.at(-1).auth, 'Bearer sk-or-v1-a-fresh-key');
});

test('closing the room ends it for everyone and deletes the stored key', async (t) => {
  const s = await startServer(t);
  const host = await s.createRoom();
  const maya = (await s.joinRoom(host, 'Maya')).body;
  const mayaFeed = await s.feed(host.room.id, maya.token);
  await mayaFeed.until((e) => e.type === 'snapshot');

  assert.equal((await s.api('DELETE', `/rooms/${host.room.id}`, { token: maya.token })).status, 403);
  assert.equal((await s.api('DELETE', `/rooms/${host.room.id}`, { token: host.token })).status, 200);
  await mayaFeed.until((e) => e.type === 'closed');
  await mayaFeed.ended();
  assert.equal(await s.store.getRoom(host.room.id), null);
  assert.equal((await s.joinRoom(host, 'Late')).status, 404);
});

test('a room with no message for 14 days is deleted — by the sweep, or on the next visit if that comes first', async (t) => {
  const s = await startServer(t);
  const quiet = await s.createRoom({ name: 'Quiet' });
  const busy = await s.createRoom({ name: 'Busy' });

  s.clock.now += 10 * DAY;
  await s.api('POST', `/rooms/${busy.room.id}/messages`, { token: busy.token, body: { text: 'still talking' } });
  s.clock.now += 5 * DAY; // Quiet: 15 days idle. Busy: 5.

  const gone = await s.rooms.sweep();
  assert.deepEqual(gone, [quiet.room.id]);
  assert.equal((await s.api('POST', `/rooms/${quiet.room.id}/messages`, { token: quiet.token, body: { text: 'hello?' } })).status, 404);
  assert.equal((await s.api('POST', `/rooms/${busy.room.id}/messages`, { token: busy.token, body: { text: 'yes' } })).status, 201);

  // Expired between sweeps: refused (and deleted) at the door.
  s.clock.now += 15 * DAY;
  assert.equal((await s.api('POST', `/rooms/${busy.room.id}/messages`, { token: busy.token, body: { text: 'hello?' } })).status, 404);
  assert.equal(await s.store.getRoom(busy.room.id), null);
});

test('only the page’s own origin may call the server from a browser', async (t) => {
  const s = await startServer(t);
  const ours = await s.api('GET', '/health', { origin: ORIGIN });
  assert.equal(ours.headers.get('access-control-allow-origin'), ORIGIN);
  const theirs = await s.api('GET', '/health', { origin: 'https://evil.example' });
  assert.equal(theirs.headers.get('access-control-allow-origin'), null);
});

test('creating a room needs a name and a key, and says so plainly', async (t) => {
  const s = await startServer(t);
  const noKey = await s.api('POST', '/rooms', { body: { hostName: 'Prothit', apiKey: ' ' } });
  assert.equal(noKey.status, 400);
  assert.match(noKey.body.error.message, /API key/);
  const noName = await s.api('POST', '/rooms', { body: { hostName: '', apiKey: HOST_KEY } });
  assert.equal(noName.status, 400);
  const room = await s.createRoom({ name: '', spendLimitUsd: undefined });
  assert.equal(room.room.name, 'Prothit’s room');
  assert.equal(room.room.spendLimitUsd, 2, 'new rooms start with a $2 limit (ADR-0002)');
});

/* ---------- what Huddle reads ---------- */

test('Huddle reads the room up to the message that called it, with each person’s name', () => {
  const m = (id, kind, authorName, text, status = 'done') => ({ id, kind, authorName, text, status });
  const history = [
    m('0', 'huddle', 'Huddle', 'An old reply that opens the window'),
    m('1', 'human', 'Ana', 'Shall we pick a topic?'),
    m('2', 'human', 'Ben', 'Graphs.'),
    m('3', 'notice', 'Huddle', 'Cleo joined'),
    m('4', 'huddle', 'Huddle', '', 'error'),
    m('5', 'huddle', 'Huddle', 'Graphs it is.'),
    m('6', 'human', 'Cleo', '@huddle what is BFS?'),
    m('7', 'human', 'Ana', 'said after the call'),
  ];
  const out = huddleMessages(history, '6', 'Study group');
  assert.equal(out[0].role, 'system');
  assert.match(out[0].content, /group chat called "Study group"/);
  assert.deepEqual(out.slice(1), [
    { role: 'user', content: 'Ana: Shall we pick a topic?\n\nBen: Graphs.' },
    { role: 'assistant', content: 'Graphs it is.' },
    { role: 'user', content: 'Cleo: @huddle what is BFS?' },
  ]);
});

test('@huddle is recognised as a word in any case, and not inside other words or addresses', () => {
  for (const yes of ['@huddle hi', 'hey @Huddle, quick one', 'ok (@HUDDLE)', 'thanks\n@huddle?']) assert.ok(mentionsHuddle(yes), yes);
  for (const no of ['huddle up', '@huddles', 'mail me@huddle.app', 'x@huddle']) assert.ok(!mentionsHuddle(no), no);
});

test('a sealed key opens only with the secret that sealed it, and tampering is caught', () => {
  const box = createKeyBox('the-servers-own-long-secret');
  const sealed = box.seal(HOST_KEY);
  assert.ok(!sealed.includes(HOST_KEY));
  assert.equal(box.open(sealed), HOST_KEY);
  assert.notEqual(box.seal(HOST_KEY), sealed, 'a fresh IV every time');
  assert.throws(() => createKeyBox('a-different-long-secret!').open(sealed));
  const parts = sealed.split('.');
  parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith('A') ? 'BB' : 'AA');
  assert.throws(() => box.open(parts.join('.')));
  assert.throws(() => createKeyBox('short'), /at least 16/);
});
