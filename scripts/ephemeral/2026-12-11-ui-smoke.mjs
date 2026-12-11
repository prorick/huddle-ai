// UI smoke test for ADR-0002 milestones 2–3 (Hearth 5.5, 2026-12-11).
//
// Context: the gate's tests cover the logic (store, modes, room client, room
// server) but no DOM. This drives the real page in headless Chrome against the
// real room server, with OpenRouter faked on both sides (in the browser by
// request interception; on the server by an injected fetch), as two people:
// a host and a guest in a second browser context.
//
// Run (playwright-core installed outside the repo, so the project gains no
// dependency):
//   PW_DIR=/path/with/node_modules/playwright-core/.. OUT=/some/dir node scripts/ephemeral/2026-12-11-ui-smoke.mjs
// Writes screenshots to $OUT and prints every page error and console error.
//
// Outcome (2026-12-11, three runs): the whole path works end to end — duo turn
// two sees the other model's reply, side-by-side columns, create room, join by
// link (fragment cleared from the address bar), @huddle reaching host and guest,
// "Ask Huddle" after the fact, room settings, host closes → guest sees ended.
// No page or console errors. The screenshots caught four things the gate
// cannot, all fixed before the milestone 2–3 commit: start-screen heading
// clipped (cards made horizontal), join dialog's icon missing, room-settings
// sections with no spacing, and a toast that seemed stuck — which turned out
// to be headless Chrome throttling timers in a background window (hidden on
// time when the tab is in front).

import { createRequire } from 'node:module';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../server/app.js';
import { createKeyBox } from '../../server/crypto.js';
import { createMemoryStore } from '../../server/store-memory.js';

const require = createRequire(join(process.env.PW_DIR, 'node_modules', '/'));
const { chromium } = require('playwright-core');
const OUT = process.env.OUT;
const SRC = fileURLToPath(new URL('../../src/', import.meta.url));

/* ---------- the page, served the way `npm run serve` would ---------- */
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const pages = http.createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  const file = join(SRC, path.endsWith('/') ? 'index.html' : path);
  try {
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => pages.listen(8080, 'localhost', r));

/* ---------- the room server, with a fake OpenRouter behind it ---------- */
const enc = new TextEncoder();
const serverCalls = [];
const fakeServerFetch = async (url, init) => {
  const body = JSON.parse(init.body);
  serverCalls.push(body);
  const last = body.messages.at(-1).content;
  const words = `Hi! I'm **Huddle** (${body.model}). You said: “${last.split('\n').at(-1)}”`.split(/(?<= )/);
  return new Response(new ReadableStream({
    async start(c) {
      for (const w of words) {
        c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: w } }] })}\n\n`));
        await new Promise((r) => setTimeout(r, 15));
      }
      c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: {} }], usage: { cost: 0.0123 } })}\n\ndata: [DONE]\n\n`));
      c.close();
    },
  }), { status: 200 });
};
const { server } = createApp({ store: createMemoryStore(), keyBox: createKeyBox('smoke-test-secret-long-enough'), fetchImpl: fakeServerFetch, allowedOrigins: ['http://localhost:8080'] });
await new Promise((r) => server.listen(8787, 'localhost', r));

/* ---------- the browser, with OpenRouter faked for individual chats ---------- */
const browserCalls = [];
async function fakeOpenRouter(route) {
  const req = route.request();
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { ...cors, 'access-control-allow-methods': 'POST, GET' } });
  if (req.url().endsWith('/models')) {
    return route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ data: [
      { id: 'anthropic/claude-x', name: 'Anthropic: Claude X', context_length: 200000, pricing: { prompt: '0.000003', completion: '0.000015' }, supported_parameters: ['reasoning'] },
      { id: 'openai/gpt-y', name: 'OpenAI: GPT Y', context_length: 128000, pricing: { prompt: '0.000001', completion: '0.000004' } },
    ] }) });
  }
  const body = JSON.parse(req.postData());
  browserCalls.push(body);
  const text = `**${body.model}** here. A short answer with a list:\n\n- one\n- two`;
  const sse = [{ reasoning: 'Thinking it over briefly.' }, { content: text }].map((d) => `data: ${JSON.stringify({ model: body.model, choices: [{ delta: d }] })}\n\n`).join('') + 'data: [DONE]\n\n';
  return route.fulfill({ headers: { ...cors, 'content-type': 'text/event-stream' }, body: sse });
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const problems = [];
async function open(name, viewport = { width: 1280, height: 820 }) {
  const context = await browser.newContext({ viewport, colorScheme: name === 'guest' ? 'dark' : 'light' });
  await context.route('https://openrouter.ai/**', fakeOpenRouter);
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`[${name}] pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && problems.push(`[${name}] console: ${m.text()}`));
  page.on('dialog', (d) => d.accept());
  return page;
}
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });
const step = (s) => console.log('·', s);

try {
  const host = await open('host');
  await host.goto('http://localhost:8080/');
  await shot(host, '01-start');
  step('start screen');

  await host.click('#open-settings');
  await host.fill('#api-key', 'sk-or-v1-fake-host-key');
  await host.fill('#display-name', 'Prothit');
  await host.click('#settings-form button[type=submit]');

  // Two voices
  await host.click('#new-chat');
  await host.click('[data-mode="duo"]');
  await host.locator('#create-models .model-btn').nth(1).click();
  await host.click('#model-options [data-index="2"]'); // OpenAI: GPT Y for model B
  await shot(host, '02-create-duo');
  await host.click('#create-submit');
  await host.fill('#input', 'Is a tomato a fruit?');
  await host.press('#input', 'Enter');
  await host.waitForFunction(() => document.querySelectorAll('.msg.assistant .msg-meta').length === 2);
  await host.fill('#input', 'So which is it?');
  await host.press('#input', 'Enter');
  await host.waitForFunction(() => document.querySelectorAll('.msg.assistant .msg-meta').length === 4);
  await shot(host, '03-duo');
  const second = browserCalls.slice(-2);
  step(`duo turn 2 sees the other: ${second.map((b) => b.messages.some((m) => /said:/.test(m.content))).join(', ')}`);

  // Side by side
  await host.click('#new-chat');
  await host.click('[data-mode="side"]');
  await host.click('#create-submit');
  await host.fill('#input', 'Name a sorting algorithm.');
  await host.press('#input', 'Enter');
  await host.waitForFunction(() => document.querySelectorAll('.pair .col .msg-meta').length === 2);
  await shot(host, '04-side');
  step('side by side');

  // Group room
  await host.click('#new-chat');
  await host.click('[data-scope="group"]');
  await host.fill('#room-name', 'Study group');
  await shot(host, '05-create-group');
  await host.click('#create-submit');
  await host.waitForSelector('text=Your room is ready');
  await host.waitForFunction(() => document.getElementById('room-status').hidden);
  await shot(host, '06-room-empty');
  await host.waitForTimeout(3200);
  step(`toast hidden after 3.2s: ${await host.evaluate(() => document.getElementById('toast').hidden)} (tab ${await host.evaluate(() => document.visibilityState)})`);
  const link = await host.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('huddle-ai:v1'));
    return `${location.origin}${location.pathname}#join=${s.rooms[0].id}.${s.rooms[0].invite}`;
  });
  step(`room created; link ${link.replace(/\.[^.]+$/, '.<invite>')}`);

  const guest = await open('guest');
  await guest.goto(link);
  await guest.waitForSelector('#join[open]');
  await shot(guest, '07-join');
  await guest.fill('#join-name', 'Maya');
  await guest.click('#join-submit');
  await guest.waitForSelector('.notice-line');
  step(`guest joined; address bar now ${await guest.evaluate(() => location.hash || '(no fragment)')}`);

  await guest.fill('#input', 'hi all');
  await guest.press('#input', 'Enter');
  await host.waitForSelector('.msg.member .bubble:has-text("hi all")');
  await guest.fill('#input', '@huddle what should we study first?');
  await guest.press('#input', 'Enter');
  await host.waitForFunction(() => [...document.querySelectorAll('.msg.huddle .prose')].some((p) => p.textContent.includes('study first')));
  await guest.waitForFunction(() => [...document.querySelectorAll('.msg.huddle .prose')].some((p) => p.textContent.includes('study first')));
  step('@huddle reply reached host and guest');

  await guest.fill('#input', 'what about graphs');
  await guest.press('#input', 'Enter');
  await guest.waitForSelector('.ask-btn');
  await shot(guest, '08-guest-ask');
  // "hi all" has an Ask button too (no @huddle): ask about the latest message.
  await guest.locator('.ask-btn').last().click();
  await guest.waitForFunction(() => [...document.querySelectorAll('.msg.huddle .prose')].some((p) => p.textContent.includes('what about graphs')));
  step(`ask-after-the-fact worked; server calls: ${serverCalls.length}; last turn: ${JSON.stringify(serverCalls.at(-1).messages.at(-1).content)}`);
  await shot(host, '09-room-host');
  await shot(guest, '10-room-guest');

  await host.click('#room-menu');
  await host.waitForSelector('#room-settings[open]');
  await shot(host, '11-room-settings');
  await host.click('[data-rs="done"]');

  await host.setViewportSize({ width: 390, height: 844 });
  await host.waitForTimeout(400); // let the drawer's slide finish
  await shot(host, '12-mobile-room');
  await host.click('#toggle-sidebar');
  await host.waitForTimeout(400);
  await shot(host, '13-mobile-sidebar');
  await host.mouse.click(370, 400); // the scrim, right of the drawer

  // The host closes the room; the guest is told.
  await host.setViewportSize({ width: 1280, height: 820 });
  await host.click('#room-menu');
  await host.click('[data-rs="close"]');
  await guest.waitForSelector('.ended-banner');
  await shot(guest, '14-guest-ended');
  step('room closed; guest sees it ended');
} catch (err) {
  console.error('FAILED:', err.message);
  process.exitCode = 1;
} finally {
  console.log(problems.length ? `problems:\n${problems.join('\n')}` : 'no page errors, no console errors');
  await browser.close();
  server.closeAllConnections();
  server.close();
  pages.close();
}
