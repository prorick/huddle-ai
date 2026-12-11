// The Postgres room store, for Neon in production (ADR-0001, QST-ROOM-BACKBONE
// = B). Same contract as store-memory.js; tests/server-store.test.js runs the
// contract against this store when TEST_DATABASE_URL points at a database.
//
// Timestamps are epoch milliseconds in BIGINT columns, so records look the
// same as the in-memory store's and no time-zone handling is needed.

const SCHEMA = `
create table if not exists rooms (
  id text primary key,
  name text not null,
  invite text not null,
  key_sealed text not null,
  model text not null,
  spend_limit_usd double precision,
  spent_usd double precision not null default 0,
  created_at bigint not null,
  last_activity_at bigint not null
);
create table if not exists members (
  id text primary key,
  room_id text not null references rooms(id) on delete cascade,
  name text not null,
  role text not null,
  token_hash text not null unique,
  joined_at bigint not null,
  removed boolean not null default false
);
create index if not exists members_room on members(room_id);
create table if not exists messages (
  seq bigserial primary key,
  id text not null unique,
  room_id text not null references rooms(id) on delete cascade,
  author_id text,
  author_name text not null,
  kind text not null,
  text text not null,
  model text,
  cost_usd double precision,
  status text not null,
  error text,
  asked boolean not null default false,
  reply_to text,
  created_at bigint not null
);
create index if not exists messages_room_seq on messages(room_id, seq);
create index if not exists rooms_activity on rooms(last_activity_at);
`;

// JS field <-> column, for each table. Only these fields are ever written.
const ROOM_COLS = { id: 'id', name: 'name', invite: 'invite', keySealed: 'key_sealed', model: 'model', spendLimitUsd: 'spend_limit_usd', spentUsd: 'spent_usd', createdAt: 'created_at', lastActivityAt: 'last_activity_at' };
const MEMBER_COLS = { id: 'id', roomId: 'room_id', name: 'name', role: 'role', tokenHash: 'token_hash', joinedAt: 'joined_at', removed: 'removed' };
const MESSAGE_COLS = { seq: 'seq', id: 'id', roomId: 'room_id', authorId: 'author_id', authorName: 'author_name', kind: 'kind', text: 'text', model: 'model', costUsd: 'cost_usd', status: 'status', error: 'error', asked: 'asked', replyTo: 'reply_to', createdAt: 'created_at' };
const NUMERIC = new Set(['seq', 'createdAt', 'lastActivityAt', 'joinedAt']);

function fromRow(cols, row) {
  if (!row) return null;
  const out = {};
  for (const [field, col] of Object.entries(cols)) {
    const value = row[col];
    // BIGINT arrives as a string from pg; these fit comfortably in a double.
    out[field] = value !== null && NUMERIC.has(field) ? Number(value) : value;
  }
  return out;
}

function insert(table, cols, record) {
  const fields = Object.keys(cols).filter((f) => record[f] !== undefined);
  const sql = `insert into ${table} (${fields.map((f) => cols[f]).join(', ')}) values (${fields.map((_, i) => `$${i + 1}`).join(', ')})`;
  return { sql, values: fields.map((f) => record[f]) };
}

function update(table, cols, patch, where) {
  const fields = Object.keys(patch).filter((f) => f in cols && patch[f] !== undefined);
  const sets = fields.map((f, i) => `${cols[f]} = $${i + 1}`).join(', ');
  const values = fields.map((f) => patch[f]);
  const conds = Object.entries(where).map(([f], i) => `${cols[f]} = $${fields.length + i + 1}`).join(' and ');
  return { sql: fields.length ? `update ${table} set ${sets} where ${conds}` : null, values: [...values, ...Object.values(where)] };
}

export async function createPgStore(connectionString) {
  // Imported here, not at the top: without DATABASE_URL the server never
  // loads pg, so the tests and local runs need no `npm install`.
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({
    connectionString,
    max: 5,
    // Neon closes idle connections when its compute sleeps; a pool that
    // notices the dead socket just opens a new one.
    idleTimeoutMillis: 30_000,
  });
  // A connection dropped while idle must not crash the server.
  pool.on('error', (err) => console.error('postgres pool error:', err.message));
  const q = (sql, values) => pool.query(sql, values);

  return {
    kind: 'postgres',

    async init() {
      await q(SCHEMA);
    },
    async close() {
      await pool.end();
    },

    async createRoom(room) {
      const { sql, values } = insert('rooms', ROOM_COLS, { spentUsd: 0, ...room });
      await q(sql, values);
    },
    async getRoom(id) {
      const { rows } = await q('select * from rooms where id = $1', [id]);
      return fromRow(ROOM_COLS, rows[0]);
    },
    async updateRoom(id, patch) {
      const { sql, values } = update('rooms', ROOM_COLS, patch, { id });
      if (sql) await q(sql, values);
    },
    async addSpend(id, amount) {
      await q('update rooms set spent_usd = spent_usd + $1 where id = $2', [amount, id]);
    },
    async deleteRoom(id) {
      await q('delete from rooms where id = $1', [id]);
    },
    async deleteRoomsIdleSince(cutoff) {
      const { rows } = await q('delete from rooms where last_activity_at < $1 returning id', [cutoff]);
      return rows.map((r) => r.id);
    },

    async addMember(member) {
      const { sql, values } = insert('members', MEMBER_COLS, { removed: false, ...member });
      await q(sql, values);
    },
    async memberByTokenHash(roomId, tokenHash) {
      const { rows } = await q('select * from members where room_id = $1 and token_hash = $2 and not removed', [roomId, tokenHash]);
      return fromRow(MEMBER_COLS, rows[0]);
    },
    async getMember(roomId, id) {
      const { rows } = await q('select * from members where room_id = $1 and id = $2', [roomId, id]);
      return fromRow(MEMBER_COLS, rows[0]);
    },
    async listMembers(roomId) {
      const { rows } = await q('select * from members where room_id = $1 and not removed order by joined_at', [roomId]);
      return rows.map((r) => fromRow(MEMBER_COLS, r));
    },
    async removeMember(roomId, id) {
      await q('update members set removed = true where room_id = $1 and id = $2', [roomId, id]);
    },

    async addMessage(message) {
      const { seq: _ignored, ...rest } = message;
      const { sql, values } = insert('messages', MESSAGE_COLS, { asked: false, ...rest });
      const { rows } = await q(`${sql} returning *`, values);
      return fromRow(MESSAGE_COLS, rows[0]);
    },
    async updateMessage(roomId, id, patch) {
      const { seq: _s, id: _i, roomId: _r, ...rest } = patch;
      const { sql, values } = update('messages', MESSAGE_COLS, rest, { roomId, id });
      if (sql) await q(sql, values);
    },
    async getMessage(roomId, id) {
      const { rows } = await q('select * from messages where room_id = $1 and id = $2', [roomId, id]);
      return fromRow(MESSAGE_COLS, rows[0]);
    },
    async recentMessages(roomId, limit) {
      const { rows } = await q('select * from (select * from messages where room_id = $1 order by seq desc limit $2) t order by seq', [roomId, limit]);
      return rows.map((r) => fromRow(MESSAGE_COLS, r));
    },
  };
}
