// Where the room server lives (ADR-0002). The page's Content-Security-Policy
// (index.html, connect-src) must name the same origins; tests/pwa.test.js
// fails if the two disagree.
//
// Served from localhost (`npm run serve` + `npm run server`), the page talks
// to a room server on this machine instead, so trying a change never touches
// the real rooms.

export const PRODUCTION_SERVER = 'https://huddle-ai.onrender.com';
export const LOCAL_SERVER = 'http://localhost:8787';

export function serverUrlFor(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' ? LOCAL_SERVER : PRODUCTION_SERVER;
}
