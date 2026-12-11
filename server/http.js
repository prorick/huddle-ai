// The room server's HTTP surface (ADR-0002): JSON requests, and one
// server-sent-event stream per member. Every route maps onto server/rooms.js.
//
//   GET    /health
//   POST   /rooms                          create a room (host)
//   POST   /rooms/:id/join                 { invite, name } -> member token
//   GET    /rooms/:id/events               live feed: snapshot, then events
//   POST   /rooms/:id/messages             { text }
//   POST   /rooms/:id/messages/:mid/ask    "Ask Huddle" after the fact
//   PATCH  /rooms/:id                      host: name, model, limit, key
//   POST   /rooms/:id/invite               host: new link
//   DELETE /rooms/:id/members/:memberId    host removes / member leaves
//   DELETE /rooms/:id                      host: close (deletes everything)
//
// Members authenticate with `Authorization: Bearer <token>`, never with a
// query string, so tokens do not appear in request logs.

import { RoomError } from './rooms.js';

const MAX_BODY = 64 * 1024;
const HEARTBEAT_MS = 20_000;

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new RoomError(413, 'too-large', 'That request is too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(value && typeof value === 'object' && !Array.isArray(value) ? value : {});
      } catch {
        reject(new RoomError(400, 'bad-json', 'The request was not valid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

function bearer(req) {
  const match = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '');
  return match ? match[1] : null;
}

export function createHandler({ rooms, allowedOrigins = [], log = () => {} }) {
  const allowed = new Set(allowedOrigins);

  function cors(req, res) {
    const origin = req.headers.origin;
    if (origin && allowed.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
  }

  function sendJson(res, status, body) {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(text);
  }

  async function events(req, res, roomId) {
    let open = true;
    let heartbeat = null;
    const finish = () => {
      if (!open) return;
      open = false;
      clearInterval(heartbeat);
      res.end();
    };
    const send = (event) => {
      if (open) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    // The client may hang up while the snapshot is still being read. (The
    // *response's* close: since Node 16 the request's fires once its body has
    // been read, which for a GET is immediately.)
    let unsubscribe = null;
    let gone = false;
    res.on('close', () => {
      gone = true;
      unsubscribe?.();
      finish();
    });
    // Authenticate (and read the snapshot) before answering 200, so a bad
    // token gets a proper error status instead of an empty stream.
    let headersSent = false;
    unsubscribe = await rooms.subscribe(roomId, bearer(req), {
      send: (event) => {
        if (!headersSent) {
          headersSent = true;
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-store, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          });
        }
        send(event);
      },
      close: finish,
    });
    // Comment lines keep proxies from closing a quiet stream.
    heartbeat = setInterval(() => open && res.write(': ping\n\n'), HEARTBEAT_MS);
    heartbeat.unref?.();
    if (gone) {
      unsubscribe();
      finish();
    }
  }

  return async function handle(req, res) {
    cors(req, res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Max-Age': '600',
      });
      return res.end();
    }

    const url = new URL(req.url, 'http://local');
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const token = bearer(req);
    const route = `${req.method} /${parts.map((p, i) => (i % 2 === 1 ? ':' : p)).join('/')}`;
    const [, roomId, , sub] = parts;

    try {
      switch (route) {
        case 'GET /health':
          return sendJson(res, 200, { ok: true });
        case 'POST /rooms':
          return sendJson(res, 201, await rooms.create(await readJson(req)));
        case 'POST /rooms/:/join':
          return sendJson(res, 200, await rooms.join(roomId, await readJson(req)));
        case 'GET /rooms/:/events':
          return await events(req, res, roomId);
        case 'POST /rooms/:/messages':
          return sendJson(res, 201, await rooms.post(roomId, token, await readJson(req)));
        case 'POST /rooms/:/messages/:/ask':
          return sendJson(res, 202, await rooms.ask(roomId, token, sub));
        case 'PATCH /rooms/:':
          return sendJson(res, 200, await rooms.updateSettings(roomId, token, await readJson(req)));
        case 'POST /rooms/:/invite':
          return sendJson(res, 200, await rooms.rotateInvite(roomId, token));
        case 'DELETE /rooms/:/members/:':
          return sendJson(res, 200, await rooms.removeMember(roomId, token, sub));
        case 'DELETE /rooms/:':
          return sendJson(res, 200, await rooms.close(roomId, token));
        default:
          return sendJson(res, 404, { error: { code: 'no-route', message: 'Nothing here.' } });
      }
    } catch (err) {
      if (res.headersSent) return res.end();
      if (err instanceof RoomError) return sendJson(res, err.status, { error: { code: err.code, message: err.message } });
      log('request failed', route, err?.stack ?? err);
      return sendJson(res, 500, { error: { code: 'server-error', message: 'The server hit a problem. Try again in a moment.' } });
    }
  };
}
