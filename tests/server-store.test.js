// The room store's contract (ADR-0002), run against every store the server
// can use: always the in-memory one, and Postgres too when TEST_DATABASE_URL
// names a database (a Neon branch, or a local Postgres) — that is how the SQL
// in server/store-pg.js gets checked before it meets production. The gate
// runs without a database, so there the Postgres half is skipped, loudly.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore } from '../server/store-memory.js';

const stores = [['memory', async () => createMemoryStore()]];
if (process.env.TEST_DATABASE_URL) {
  stores.push(['postgres', async () => {
    const { createPgStore } = await import('../server/store-pg.js');
    return createPgStore(process.env.TEST_DATABASE_URL);
  }]);
}

let n = 0;
const uid = (prefix) => `${prefix}-${process.pid}-${Date.now()}-${++n}`;
const T0 = 1_765_000_000_000;

function room(extra = {}) {
  return { id: uid('room'), name: 'Room', invite: uid('inv'), keySealed: 'v1.a.b.c', model: 'openrouter/auto', spendLimitUsd: 2, createdAt: T0, lastActivityAt: T0, ...extra };
}

for (const [kind, make] of stores) {
  test(`[${kind}] a room round-trips, and spending adds up`, async (t) => {
    const store = await make();
    await store.init();
    t.after(() => store.close());
    const r = room({ spendLimitUsd: null });
    await store.createRoom(r);
    const got = await store.getRoom(r.id);
    assert.equal(got.name, 'Room');
    assert.equal(got.spendLimitUsd, null, 'no limit stays no limit');
    assert.equal(got.spentUsd, 0);
    assert.equal(got.lastActivityAt, T0);
    await store.addSpend(r.id, 0.25);
    await store.addSpend(r.id, 0.5);
    await store.updateRoom(r.id, { model: 'x/y', lastActivityAt: T0 + 5 });
    const after = await store.getRoom(r.id);
    assert.equal(after.spentUsd, 0.75);
    assert.equal(after.model, 'x/y');
    assert.equal(after.lastActivityAt, T0 + 5);
    assert.equal(await store.getRoom('no-such-room'), null);
    await store.deleteRoom(r.id);
  });

  test(`[${kind}] a removed member’s token no longer finds them, and they leave the member list`, async (t) => {
    const store = await make();
    await store.init();
    t.after(() => store.close());
    const r = room();
    await store.createRoom(r);
    const hostHash = uid('hash');
    const guestHash = uid('hash');
    await store.addMember({ id: uid('m'), roomId: r.id, name: 'Host', role: 'host', tokenHash: hostHash, joinedAt: T0 });
    const guestId = uid('m');
    await store.addMember({ id: guestId, roomId: r.id, name: 'Guest', role: 'guest', tokenHash: guestHash, joinedAt: T0 + 1 });
    assert.equal((await store.memberByTokenHash(r.id, guestHash)).name, 'Guest');
    assert.equal(await store.memberByTokenHash('another-room', guestHash), null, 'a token is only good in its own room');
    assert.deepEqual((await store.listMembers(r.id)).map((m) => m.name), ['Host', 'Guest']);

    await store.removeMember(r.id, guestId);
    assert.equal(await store.memberByTokenHash(r.id, guestHash), null);
    assert.deepEqual((await store.listMembers(r.id)).map((m) => m.name), ['Host']);
    assert.equal((await store.getMember(r.id, guestId)).removed, true);
    await store.deleteRoom(r.id);
  });

  test(`[${kind}] messages come back in order, newest window last, and updates stick`, async (t) => {
    const store = await make();
    await store.init();
    t.after(() => store.close());
    const r = room();
    await store.createRoom(r);
    const ids = [];
    for (let i = 0; i < 5; i++) {
      const id = uid('msg');
      ids.push(id);
      const saved = await store.addMessage({ id, roomId: r.id, authorId: null, authorName: 'A', kind: 'human', text: `m${i}`, status: 'done', createdAt: T0 + i });
      assert.equal(typeof saved.seq, 'number');
      assert.equal(saved.asked, false);
    }
    const lastThree = await store.recentMessages(r.id, 3);
    assert.deepEqual(lastThree.map((m) => m.text), ['m2', 'm3', 'm4']);

    await store.updateMessage(r.id, ids[4], { text: 'edited', status: 'error', error: 'boom', costUsd: 0.01, asked: true });
    const got = await store.getMessage(r.id, ids[4]);
    assert.equal(got.text, 'edited');
    assert.equal(got.error, 'boom');
    assert.equal(got.costUsd, 0.01);
    assert.equal(got.asked, true);
    assert.equal(await store.getMessage('another-room', ids[4]), null);
    await store.deleteRoom(r.id);
  });

  test(`[${kind}] deleting idle rooms takes their members and messages with them`, async (t) => {
    const store = await make();
    await store.init();
    t.after(() => store.close());
    const old = room({ lastActivityAt: T0 - 1000 });
    const fresh = room({ lastActivityAt: T0 + 1000 });
    await store.createRoom(old);
    await store.createRoom(fresh);
    const hash = uid('hash');
    await store.addMember({ id: uid('m'), roomId: old.id, name: 'Gone', role: 'host', tokenHash: hash, joinedAt: T0 });
    await store.addMessage({ id: uid('msg'), roomId: old.id, authorId: null, authorName: 'A', kind: 'human', text: 'bye', status: 'done', createdAt: T0 });

    const gone = await store.deleteRoomsIdleSince(T0);
    assert.ok(gone.includes(old.id));
    assert.ok(!gone.includes(fresh.id));
    assert.equal(await store.getRoom(old.id), null);
    assert.equal(await store.memberByTokenHash(old.id, hash), null);
    assert.deepEqual(await store.recentMessages(old.id, 10), []);
    assert.ok(await store.getRoom(fresh.id));
    await store.deleteRoom(fresh.id);
  });
}

if (!process.env.TEST_DATABASE_URL) {
  test('[postgres] contract — skipped: set TEST_DATABASE_URL to run it against a real database', { skip: 'no TEST_DATABASE_URL' }, () => {});
}
