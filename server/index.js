// The room server's entry point on Render (render.yaml: `node server/index.js`).
//
// Environment (Render dashboard; see README):
//   DATABASE_URL            Neon's postgresql:// string. Unset: rooms live in
//                           memory and vanish on restart (local development).
//   KEY_ENCRYPTION_SECRET   long random string; seals hosts' OpenRouter keys.
//                           Required with DATABASE_URL. Changing it makes every
//                           stored key unreadable (hosts re-enter theirs).
//   ALLOWED_ORIGIN          comma-separated origins allowed to call the server
//                           (production: https://prorick.github.io).
//   ROOM_IDLE_DAYS          days without a message before a room is deleted (14).
//   PORT                    set by Render.

import { randomBytes } from 'node:crypto';
import { createApp } from './app.js';
import { createKeyBox } from './crypto.js';
import { createMemoryStore } from './store-memory.js';
import { createPgStore } from './store-pg.js';

const env = process.env;
const log = (...args) => console.log(new Date().toISOString(), ...args);

const store = env.DATABASE_URL ? await createPgStore(env.DATABASE_URL) : createMemoryStore();
await store.init();

let secret = env.KEY_ENCRYPTION_SECRET;
if (!secret) {
  if (store.kind !== 'memory') throw new Error('KEY_ENCRYPTION_SECRET is not set. Set it on Render (see README) before connecting a database.');
  // In-memory rooms die with the process, and their keys with them.
  secret = randomBytes(32).toString('base64url');
  log('no KEY_ENCRYPTION_SECRET: using a throwaway one (in-memory store)');
}

const allowedOrigins = (env.ALLOWED_ORIGIN ?? 'http://localhost:8080,http://127.0.0.1:8080')
  .split(',')
  .map((origin) => origin.trim().replace(/\/$/, ''))
  .filter(Boolean);
const idleDays = Number(env.ROOM_IDLE_DAYS) > 0 ? Number(env.ROOM_IDLE_DAYS) : 14;

const { server, rooms } = createApp({ store, keyBox: createKeyBox(secret), idleDays, allowedOrigins, log });

const sweep = () => rooms.sweep().catch((err) => log('sweep failed', err.message));
sweep();
setInterval(sweep, 60 * 60 * 1000).unref();

const port = Number(env.PORT) || 8787;
server.listen(port, () => log(`huddle room server on :${port} (${store.kind} store; origins: ${allowedOrigins.join(', ')}; rooms expire after ${idleDays} idle days)`));

// Render sends SIGTERM before a restart or deploy.
process.on('SIGTERM', async () => {
  await rooms.shutdown();
  server.close();
  await store.close();
  process.exit(0);
});
