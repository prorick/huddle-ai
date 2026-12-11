// Assembles the room server from its parts, so the tests can build one with
// an in-memory store and a fake OpenRouter, and index.js can build the real one.

import http from 'node:http';
import { createRooms } from './rooms.js';
import { createHandler } from './http.js';

export function createApp({ store, keyBox, fetchImpl, now, idleDays, allowedOrigins, log }) {
  const rooms = createRooms({ store, keyBox, fetchImpl, now, idleDays, log });
  const server = http.createServer(createHandler({ rooms, allowedOrigins, log }));
  // Streams stay open for as long as someone is in the room.
  server.requestTimeout = 0;
  server.headersTimeout = 30_000;
  return { server, rooms };
}
