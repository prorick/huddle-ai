// The in-memory room store: what the server uses when DATABASE_URL is not set
// — the tests, and local development. Same contract as store-pg.js; the
// contract tests in tests/server-store.test.js run against both.
//
// Records are copied in and out, so a caller mutating what it got back cannot
// change the store behind its back (the Postgres store behaves that way by
// nature, and code that works on one must work on the other).

const copy = (record) => (record ? structuredClone(record) : null);

export function createMemoryStore() {
  const rooms = new Map();
  const members = new Map();
  const messages = new Map(); // roomId -> [message]
  let seq = 0;

  return {
    kind: 'memory',

    async init() {},
    async close() {},

    async createRoom(room) {
      rooms.set(room.id, copy({ spentUsd: 0, ...room }));
      messages.set(room.id, []);
    },
    async getRoom(id) {
      return copy(rooms.get(id));
    },
    async updateRoom(id, patch) {
      const room = rooms.get(id);
      if (room) Object.assign(room, copy(patch));
    },
    async addSpend(id, amount) {
      const room = rooms.get(id);
      if (room) room.spentUsd += amount;
    },
    async deleteRoom(id) {
      rooms.delete(id);
      messages.delete(id);
      for (const [memberId, member] of members) if (member.roomId === id) members.delete(memberId);
    },
    // -> ids of the rooms deleted
    async deleteRoomsIdleSince(cutoff) {
      const gone = [...rooms.values()].filter((room) => room.lastActivityAt < cutoff).map((room) => room.id);
      for (const id of gone) await this.deleteRoom(id);
      return gone;
    },

    async addMember(member) {
      members.set(member.id, copy({ removed: false, ...member }));
    },
    async memberByTokenHash(roomId, tokenHash) {
      for (const member of members.values()) {
        if (member.roomId === roomId && member.tokenHash === tokenHash && !member.removed) return copy(member);
      }
      return null;
    },
    async getMember(roomId, id) {
      const member = members.get(id);
      return member && member.roomId === roomId ? copy(member) : null;
    },
    async listMembers(roomId) {
      return [...members.values()].filter((m) => m.roomId === roomId && !m.removed).sort((a, b) => a.joinedAt - b.joinedAt).map(copy);
    },
    async removeMember(roomId, id) {
      const member = members.get(id);
      if (member && member.roomId === roomId) member.removed = true;
    },

    async addMessage(message) {
      const list = messages.get(message.roomId);
      if (!list) throw new Error('no such room');
      const stored = copy({ asked: false, ...message, seq: ++seq });
      list.push(stored);
      return copy(stored);
    },
    async updateMessage(roomId, id, patch) {
      const found = messages.get(roomId)?.find((m) => m.id === id);
      if (found) Object.assign(found, copy(patch));
    },
    async getMessage(roomId, id) {
      return copy(messages.get(roomId)?.find((m) => m.id === id));
    },
    // The newest `limit` messages, oldest first.
    async recentMessages(roomId, limit) {
      return (messages.get(roomId) ?? []).slice(-limit).map(copy);
    },
  };
}
