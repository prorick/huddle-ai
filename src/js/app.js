// The page: wires the DOM to the store (store.js), the network (openrouter.js
// for individual chats, room.js for group rooms) and the markdown renderer
// (render.js). Individual chats live in this browser; rooms live on the room
// server and are drawn from its live feed (ADR-0001, ADR-0002).

import {
  STORAGE_KEY, createStore, createConversation, appendMessage, removeConversation, renameConversation,
  modelFor, modelsFor, chooseModel, roomKey, findRoom, rememberRoom, forgetRoom, sidebarItems,
} from './store.js';
import { streamChatWithRetry, fetchModels, buildMessages, describeError, retryReason } from './openrouter.js';
import { renderMarkdown } from './render.js';
import { thinkingLabel, gist } from './thinking.js';
import { pickerRows, modelLabel, modelDetails } from './models.js';
import { KINDS, isPair, buildPairMessages, sideRows } from './modes.js';
import { roomApi, connectRoom, applyRoomEvent, emptyRoomView, canAsk, spendMeter, roomLink, parseJoinHash } from './room.js';
import { serverUrlFor } from './config.js';

const $ = (id) => document.getElementById(id);
const els = {
  app: $('app'),
  conversations: $('conversations'),
  kindChip: $('kind-chip'),
  title: $('chat-title'),
  avatars: $('room-avatars'),
  topModels: $('top-models'),
  invite: $('invite'),
  roomMenu: $('room-menu'),
  roomStatus: $('room-status'),
  picker: $('model-picker'),
  modelSearch: $('model-search'),
  modelOptions: $('model-options'),
  modelStatus: $('model-status'),
  rename: $('rename'),
  renameInput: $('rename-input'),
  renameSave: document.querySelector('#rename-form [type="submit"]'),
  notice: $('notice'),
  noticeText: $('notice-text'),
  toast: $('toast'),
  messages: $('messages'),
  composer: $('composer'),
  composerHint: $('composer-hint'),
  input: $('input'),
  send: $('send'),
  settings: $('settings'),
  apiKey: $('api-key'),
  toggleKey: $('toggle-key'),
  displayName: $('display-name'),
  systemPrompt: $('system-prompt'),
  think: $('think'),
  install: $('install'),
  create: $('create'),
  modeGrid: $('mode-grid'),
  groupIntro: $('group-intro'),
  createModels: $('create-models'),
  createGroup: $('create-group'),
  roomName: $('room-name'),
  hostName: $('host-name'),
  spendLimit: $('spend-limit'),
  createError: $('create-error'),
  createSubmit: $('create-submit'),
  join: $('join'),
  joinName: $('join-name'),
  joinError: $('join-error'),
  joinSubmit: $('join-submit'),
  roomSettings: $('room-settings'),
  roomSettingsBody: $('room-settings-body'),
};

const make = (tag, className, text) => {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
};

const button = (className, text, data = {}) => {
  const el = make('button', className, text);
  el.type = 'button';
  Object.assign(el.dataset, data);
  return el;
};

const SERVER = serverUrlFor(location.hostname);
const api = roomApi(SERVER);
const pageUrl = () => location.origin + location.pathname;

const store = createStore(window.localStorage);
const loaded = store.load();
let state = loaded.state;

// The individual-chat turn being streamed, if any:
// { convId, streams: [{ msg, slot, controller, outgoing, retry }] }.
// Two-model chats stream both replies at once.
let active = null;
// The DOM nodes each streaming reply is painted into, while on screen.
const liveNodes = new Map(); // msg -> { body, thinking }
let paintQueued = false;
// Replies whose thinking the reader has expanded. Kept by message object so a
// row stays open through re-renders; a reload starts with all rows collapsed.
const openThinking = new WeakSet();

/* ---------- icons ---------- */

const SVG = 'http://www.w3.org/2000/svg';
function icon(paths, size = 16, { fill = false, stroke = 1.6 } = {}) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    if (fill) path.setAttribute('fill', 'currentColor');
    else for (const [name, value] of [['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', String(stroke)], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']]) path.setAttribute(name, value);
    svg.append(path);
  }
  return svg;
}

// One shape per kind of chat, so the sidebar says at a glance what each chat
// is (ADR-0001, Prothit's follow-up); each kind also has its own colour.
const KIND_PATHS = {
  single: ['M4 5.5A2.5 2.5 0 0 1 6.5 3h7A2.5 2.5 0 0 1 16 5.5v5a2.5 2.5 0 0 1-2.5 2.5H9.2L6 15.8V13A2.5 2.5 0 0 1 4 10.5z'],
  duo: ['M2.5 5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v3.5a2 2 0 0 1-2 2H7.2L4.5 12.6v-2.2a2 2 0 0 1-2-1.9z', 'M14.8 7h.7a2 2 0 0 1 2 2v3.5a2 2 0 0 1-2 2v2.1l-2.7-2.1H10a2 2 0 0 1-2-2v-.3'],
  side: ['M3 5a2 2 0 0 1 2-2h3.2v14H5a2 2 0 0 1-2-2z', 'M11.8 3H15a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-3.2z'],
  group: ['M7.5 9a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2z', 'M2.8 16.2c.5-2.7 2.3-4.2 4.7-4.2s4.2 1.5 4.7 4.2', 'M13.2 8.6a2.2 2.2 0 1 0-.6-4.3', 'M14.3 11.6c1.7.3 2.8 1.6 3.1 3.6'],
};
const kindIcon = (kind, size = 16) => icon(KIND_PATHS[kind] ?? KIND_PATHS.single, size);
const PENCIL = ['M12.6 4.4l3 3M4 16l.7-3.4 9-9a1.4 1.4 0 0 1 2 0l1 1a1.4 1.4 0 0 1 0 2l-9 9z'];
const SPARK = ['M10 2.5l1.6 4.3a2 2 0 0 0 1.2 1.2l4.3 1.6-4.3 1.6a2 2 0 0 0-1.2 1.2L10 16.7l-1.6-4.3a2 2 0 0 0-1.2-1.2L2.9 9.6l4.3-1.6a2 2 0 0 0 1.2-1.2z'];
const CHEVRON = ['M6 8l4 4 4-4'];

function kindChip(kind, extra = '') {
  const chip = make('span', `kind-chip ${extra}`.trim());
  chip.dataset.kind = kind;
  chip.append(kindIcon(kind, extra.includes('big') ? 22 : 15));
  return chip;
}

// A person's initial on a colour picked from their id, so the same person
// keeps the same colour on every screen.
function avatar(name, seed, extra = '') {
  let hash = 0;
  for (const ch of String(seed ?? name)) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  const el = make('span', `avatar av-${hash % 8} ${extra}`.trim(), [...String(name || '?').trim()][0]?.toUpperCase() ?? '?');
  el.setAttribute('aria-hidden', 'true');
  return el;
}

function huddleAvatar(extra = '') {
  const el = make('span', `avatar huddle-av ${extra}`.trim());
  el.setAttribute('aria-hidden', 'true');
  el.append(icon(SPARK, 14, { fill: true }));
  return el;
}

/* ---------- state helpers ---------- */

// What the main pane shows: an individual chat, a room, or nothing yet.
function current() {
  if (state.activeId?.startsWith('room:')) {
    const room = findRoom(state, state.activeId.slice(5));
    return room ? { type: 'room', room } : { type: 'none' };
  }
  const conv = state.conversations.find((c) => c.id === state.activeId);
  return conv ? { type: 'conv', conv } : { type: 'none' };
}
const activeConv = () => {
  const item = current();
  return item.type === 'conv' ? item.conv : null;
};

function persist() {
  const result = store.save(state);
  if (!result.ok) {
    showNotice(
      result.reason === 'full'
        ? 'This browser’s storage for the page is full, so recent messages are not being saved. Delete some chats to make room.'
        : 'This browser is not letting the page save anything, so chats will be gone when the tab closes.',
    );
  }
  return result.ok;
}

function showNotice(text) {
  els.noticeText.textContent = text;
  els.notice.hidden = false;
}

let toastTimer = null;
function toast(text) {
  els.toast.textContent = text;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2800);
}

async function copyLink(link) {
  try {
    await navigator.clipboard.writeText(link);
    toast('Invite link copied. Anyone with it can join.');
  } catch {
    window.prompt('Copy this invite link:', link);
  }
}

// Two models with the same short name would be indistinguishable in the
// thread and to each other; tell them apart by column.
function pairLabels(conv) {
  const [a, b] = modelsFor(state, conv).map(modelLabel);
  return a === b ? [`${a} (A)`, `${b} (B)`] : [a, b];
}

/* ---------- sidebar ---------- */

function renderSidebar() {
  const rows = sidebarItems(state).map((item) => {
    const isActive = item.key === state.activeId;
    const ended = item.room?.ended;
    const row = make('div', `conv${isActive ? ' active' : ''}${ended ? ' ended' : ''}`);
    const open = button('conv-open', null, { open: item.key });
    open.title = `${KINDS[item.kind].label} · ${item.title}${ended ? ' (ended)' : ''}`;
    if (isActive) open.setAttribute('aria-current', 'true');
    open.append(kindChip(item.kind), make('span', 'conv-title', item.title));
    if (item.room?.role === 'host') open.append(make('span', 'conv-badge', 'host'));
    row.append(open);
    if (item.conv) {
      const rename = button('conv-act conv-rename', null, { rename: item.key });
      rename.setAttribute('aria-label', `Rename “${item.title}”`);
      rename.title = 'Rename';
      rename.append(icon(PENCIL, 15, { stroke: 1.5 }));
      row.append(rename);
    }
    const del = button('conv-act conv-del', '×', { del: item.key });
    const verb = item.conv ? 'Delete' : ended ? 'Remove' : item.room.role === 'host' ? 'Close' : 'Leave';
    del.setAttribute('aria-label', `${verb} “${item.title}”`);
    del.title = verb;
    row.append(del);
    return row;
  });
  els.conversations.replaceChildren(...(rows.length ? rows : [make('p', 'conv-empty', 'No chats yet.')]));
}

/* ---------- top bar ---------- */

function modelButton({ label, title, slot = null, onClick, disabled = false, voice = null, huddle = false }) {
  const b = button(`model-btn${voice != null ? ` voice-${voice}` : ''}${huddle ? ' huddle-model' : ''}`);
  b.title = title;
  b.disabled = disabled;
  if (huddle) b.append(icon(SPARK, 12, { fill: true }));
  else if (voice != null) b.append(make('span', 'voice-dot'));
  b.append(make('span', 'model-name', label));
  if (!disabled) b.append(icon(CHEVRON, 13, { stroke: 1.7 }));
  if (slot != null) b.dataset.slot = String(slot);
  b.addEventListener('click', onClick);
  return b;
}

function renderTopbar() {
  const item = current();
  const room = item.type === 'room';
  els.invite.hidden = !room || Boolean(item.room.ended);
  els.roomMenu.hidden = !room;
  els.avatars.hidden = !room;
  els.kindChip.hidden = item.type === 'none';

  if (item.type === 'none') {
    els.title.textContent = 'Huddle';
    els.title.disabled = true;
    document.title = 'Huddle';
    // Typing straight away starts a one-model chat on the last model used.
    const model = modelFor(state, null);
    els.topModels.replaceChildren(modelButton({ label: modelLabel(model), title: `Model for a new chat: ${model} — click to choose another`, onClick: () => openPicker({ current: model, onPick: (id) => { chooseModel(state, null, id); persist(); render(); } }) }));
    return;
  }

  if (item.type === 'conv') {
    const { conv } = item;
    els.kindChip.replaceWith((els.kindChip = Object.assign(kindChip(conv.kind), { id: 'kind-chip', title: KINDS[conv.kind].label })));
    els.title.textContent = conv.title;
    els.title.disabled = false;
    els.title.title = 'Rename this chat';
    document.title = `${conv.title} · Huddle`;
    const models = modelsFor(state, conv);
    els.topModels.replaceChildren(
      ...models.map((model, slot) =>
        modelButton({
          label: isPair(conv.kind) ? pairLabels(conv)[slot] : modelLabel(model),
          title: `${isPair(conv.kind) ? `Model ${'AB'[slot]}` : 'Model'} for this chat: ${model} — click to choose another`,
          voice: isPair(conv.kind) ? slot : null,
          onClick: () => openPicker({ current: model, onPick: (id) => { chooseModel(state, conv, id, slot); persist(); render(); } }),
        }),
      ),
    );
    return;
  }

  // A room: its name, who is here, Huddle's model, and the invite button.
  const view = session?.id === item.room.id ? session.view : emptyRoomView();
  const name = view.room?.name ?? item.room.name;
  const isHost = item.room.role === 'host';
  els.kindChip.replaceWith((els.kindChip = Object.assign(kindChip('group'), { id: 'kind-chip', title: KINDS.group.label })));
  els.title.textContent = name;
  els.title.disabled = false;
  els.title.title = isHost ? 'Room settings' : 'Who is here';
  document.title = `${name} · Huddle`;

  const shown = view.members.slice(0, 4).map((m) => {
    const a = avatar(m.name, m.id, 'stacked');
    a.title = m.name;
    return a;
  });
  if (view.members.length > 4) shown.push(make('span', 'avatar more stacked', `+${view.members.length - 4}`));
  els.avatars.replaceChildren(...shown);
  els.avatars.title = view.members.map((m) => m.name).join(', ');

  const model = view.room?.model;
  els.topModels.replaceChildren(
    ...(model
      ? [modelButton({
          label: modelLabel(model),
          title: isHost ? `Huddle answers with ${model} — click to choose another` : `Huddle answers with ${model}`,
          huddle: true,
          disabled: !isHost || Boolean(view.ended),
          onClick: () => openPicker({ current: model, onPick: (id) => updateRoom({ model: id }) }),
        })]
      : []),
  );
}

/* ---------- individual chats: rendering ---------- */

function typingDots() {
  const dots = make('span', 'typing');
  dots.setAttribute('aria-label', 'Waiting for the reply');
  dots.append(make('i'), make('i'), make('i'));
  return dots;
}

// The "Thought for…" row: a native <details>, so the expand button, keyboard
// handling and screen-reader state come from the browser.
function paintThinking(node, message, stillThinking) {
  node.label.textContent = stillThinking ? 'Thinking…' : thinkingLabel(message.thinkingMs);
  node.gist.textContent = gist(message.reasoning, { from: stillThinking ? 'end' : 'start' });
  if (node.details.open) node.body.replaceChildren(renderMarkdown(message.reasoning));
}

function thinkingEl(message, isLive) {
  const details = make('details', 'thinking');
  const summary = make('summary');
  const node = { details, label: make('span', 'thinking-label'), gist: make('span', 'thinking-gist'), body: make('div', 'thinking-body prose') };
  summary.append(node.label, node.gist);
  details.append(summary, node.body);
  details.open = openThinking.has(message);
  details.addEventListener('toggle', () => {
    if (details.open) {
      openThinking.add(message);
      node.body.replaceChildren(renderMarkdown(message.reasoning));
    } else {
      openThinking.delete(message);
    }
  });
  paintThinking(node, message, isLive && !message.content);
  return { details, node };
}

const streamOf = (message) => active?.streams.find((s) => s.msg === message) ?? null;
const lastUserIndex = (conv) => conv.messages.findLastIndex((m) => m.role === 'user');

function userEl(message) {
  const article = make('article', 'msg user');
  article.append(make('div', 'bubble', message.content));
  return article;
}

function assistantEl(message, conv, { showVoice = false } = {}) {
  const index = conv.messages.indexOf(message);
  const article = make('article', `msg assistant${message.slot != null ? ` voice-${message.slot}` : ''}`);
  const stream = streamOf(message);
  const isLive = Boolean(stream);

  if (showVoice) {
    const head = make('div', 'voice-head');
    head.append(make('span', 'voice-dot'), make('span', 'voice-name', pairLabels(conv)[message.slot ?? 0]));
    article.append(head);
  }
  let thinking = null;
  if (message.reasoning) {
    const t = thinkingEl(message, isLive);
    thinking = t.node;
    article.append(t.details);
  }
  const body = make('div', 'prose');
  if (message.content) body.append(renderMarkdown(message.content));
  else if (isLive) {
    // Between tries of an automatic retry, say what is happening.
    if (stream.retry) body.append(make('p', 'retry-note', `${retryReason(stream.retry.status)}. Trying again (attempt ${stream.retry.attempt + 1} of ${stream.retry.of})…`));
    body.append(typingDots());
  }
  if (isLive) liveNodes.set(message, { body, thinking, article });
  article.append(body);

  if (message.error) {
    const error = make('div', 'msg-error');
    error.append(make('span', null, message.error));
    if (!active && index > lastUserIndex(conv)) error.append(button('link-btn', 'Retry', { action: 'retry', index: String(index) }));
    article.append(error);
  }

  if (!isLive && message.content) {
    const meta = make('div', 'msg-meta');
    if (message.model) meta.append(make('span', null, message.model));
    if (message.noThinking) meta.append(make('span', null, 'no thinking shared'));
    meta.append(button('link-btn', 'Copy', { action: 'copy', index: String(index) }));
    article.append(meta);
  }
  return article;
}

function convEmpty(conv) {
  const wrap = make('div', 'empty');
  wrap.append(kindChip(conv.kind, 'big'));
  const kind = KINDS[conv.kind];
  wrap.append(make('h2', null, conv.kind === 'single' ? 'What’s on your mind?' : kind.label));
  if (isPair(conv.kind)) {
    const [a, b] = pairLabels(conv);
    wrap.append(make('p', null, conv.kind === 'duo' ? `${a} and ${b} will both answer, and each will see what the other said.` : `${a} and ${b} will answer side by side, without seeing each other.`));
  }
  if (!state.settings.apiKey) {
    wrap.append(make('p', null, 'Add an OpenRouter API key to start. It stays in this browser.'));
    wrap.append(button('btn primary', 'Add key', { action: 'settings' }));
  }
  return wrap;
}

// The first screen: the four kinds of chat, one tap each.
function startScreen() {
  const wrap = make('div', 'empty start');
  wrap.append(make('h2', null, 'Start a huddle'));
  wrap.append(make('p', null, 'Talk to one model, two at once, or bring friends into a room.'));
  const grid = make('div', 'start-grid');
  for (const kind of ['single', 'duo', 'side', 'group']) {
    const card = button('start-card', null, { start: kind });
    const text = make('span', 'card-text');
    text.append(make('span', 'card-title', KINDS[kind].label), make('span', 'card-blurb', KINDS[kind].blurb));
    card.append(kindChip(kind, 'big'), text);
    grid.append(card);
  }
  wrap.append(grid);
  if (!state.settings.apiKey) {
    const p = make('p', 'start-key', 'You’ll need an OpenRouter API key to start a chat or a room. Joining someone’s room needs nothing.');
    wrap.append(p, button('btn', 'Add key', { action: 'settings' }));
  }
  return wrap;
}

function renderConvThread(conv, thread) {
  if (!conv.messages.length) return thread.append(convEmpty(conv));
  if (conv.kind === 'side') {
    for (const row of sideRows(conv.messages)) {
      if (row.user) thread.append(userEl(row.user));
      if (!row.replies.some(Boolean)) continue;
      const pair = make('div', 'pair');
      row.replies.forEach((reply, slot) => {
        const col = make('div', `col voice-${slot}`);
        const head = make('div', 'voice-head');
        head.append(make('span', 'voice-dot'), make('span', 'voice-name', pairLabels(conv)[slot]));
        col.append(head);
        if (reply) col.append(assistantEl(reply, conv));
        else col.append(make('p', 'col-empty', 'No reply'));
        pair.append(col);
      });
      thread.append(pair);
    }
    return;
  }
  for (const message of conv.messages) {
    thread.append(message.role === 'user' ? userEl(message) : assistantEl(message, conv, { showVoice: conv.kind === 'duo' }));
  }
}

/* ---------- rooms: rendering ---------- */

// The open room's live state: { id, entry, view, feed, status }. Only the
// room on screen holds a connection.
let session = null;
const roomLive = new Map(); // message id -> body element, for replies still streaming

function roomEmpty(view) {
  const wrap = make('div', 'empty');
  wrap.append(kindChip('group', 'big'));
  wrap.append(make('h2', null, 'Your room is ready'));
  wrap.append(make('p', null, 'Share the link, then say hello. Type @huddle in a message to bring in the AI.'));
  if (view.room?.invite) wrap.append(button('btn primary', 'Copy invite link', { action: 'copy-invite' }));
  return wrap;
}

function endedBanner(ended) {
  const box = make('div', 'ended-banner');
  box.append(make('strong', null, ended === 'removed' ? 'You were removed from this room.' : 'This room has ended.'));
  box.append(make('span', null, ended === 'removed' ? 'Ask the host for a new link to join again.' : 'The host closed it, or it went 14 days without a message.'));
  box.append(button('btn', 'Remove from list', { action: 'forget-room' }));
  return box;
}

function roomMessageEl(message, view, grouped) {
  if (message.kind === 'huddle') {
    const article = make('article', `msg huddle${grouped ? ' grouped' : ''}`);
    article.append(grouped ? make('span', 'avatar-gap') : huddleAvatar());
    const col = make('div', 'msg-col');
    if (!grouped) {
      const head = make('div', 'msg-head');
      head.append(make('span', 'msg-author huddle-name', 'Huddle'));
      if (message.model) head.append(make('span', 'tag', modelLabel(message.model)));
      col.append(head);
    }
    const body = make('div', 'prose');
    if (message.text) body.append(renderMarkdown(message.text));
    else if (message.status === 'streaming') body.append(typingDots());
    if (message.status === 'streaming') roomLive.set(message.id, body);
    col.append(body);
    if (message.error) col.append(make('div', 'msg-error', message.error));
    article.append(col);
    return article;
  }

  const mine = message.authorId === view.you?.id;
  const article = make('article', `msg ${mine ? 'user' : 'member'}${grouped ? ' grouped' : ''}`);
  const bubble = make('div', `bubble${mine ? '' : ' other'}`, message.text);
  if (mine) {
    article.append(bubble);
  } else {
    article.append(grouped ? make('span', 'avatar-gap') : avatar(message.authorName, message.authorId));
    const col = make('div', 'msg-col');
    if (!grouped) {
      const head = make('div', 'msg-head');
      head.append(make('span', 'msg-author', message.authorName));
      col.append(head);
    }
    col.append(bubble);
    article.append(col);
  }
  if (canAsk(view, message)) {
    const ask = button('ask-btn', null, { action: 'ask', id: message.id });
    ask.append(icon(SPARK, 12, { fill: true }), make('span', null, 'Ask Huddle'));
    ask.title = 'Ask Huddle about this message';
    const row = make('div', 'msg-actions');
    row.append(ask);
    if (mine) article.append(row);
    else article.lastChild.append(row);
  }
  return article;
}

function renderRoomThread(room, thread) {
  roomLive.clear();
  const view = session?.id === room.id ? session.view : emptyRoomView();
  const ended = room.ended ?? view.ended;
  if (!view.room && !ended) {
    const wait = make('div', 'empty');
    wait.append(kindChip('group', 'big'), make('h2', null, room.name), make('p', null, 'Connecting to the room…'));
    thread.append(wait);
    return;
  }
  if (!view.messages.some((m) => m.kind !== 'notice') && !ended) thread.append(roomEmpty(view));
  let previous = null;
  for (const message of view.messages) {
    if (message.kind === 'notice') {
      thread.append(make('div', 'notice-line', message.text));
      previous = null;
      continue;
    }
    const who = message.kind === 'huddle' ? 'huddle' : message.authorId;
    thread.append(roomMessageEl(message, view, previous === who));
    previous = who;
  }
  if (ended) thread.append(endedBanner(ended));
}

const STATUS_TEXT = {
  connecting: 'Connecting to the room…',
  waking: 'Waking Huddle’s server — the first visit in a while can take up to a minute.',
  reconnecting: 'Connection lost. Reconnecting…',
};

function renderRoomStatus() {
  const text = current().type === 'room' && session ? STATUS_TEXT[session.status] : null;
  els.roomStatus.hidden = !text;
  els.roomStatus.textContent = text ?? '';
  els.roomStatus.classList.toggle('waking', session?.status === 'waking');
}

/* ---------- the main pane ---------- */

function renderThread({ follow = true } = {}) {
  const box = els.messages;
  const wasNearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  liveNodes.clear();
  const thread = make('div', 'thread');
  const item = current();
  if (item.type === 'conv') renderConvThread(item.conv, thread);
  else if (item.type === 'room') renderRoomThread(item.room, thread);
  else thread.append(startScreen());
  thread.classList.toggle('wide', item.type === 'conv' && item.conv.kind === 'side');
  box.replaceChildren(thread);
  if (follow || wasNearBottom) box.scrollTop = box.scrollHeight;
}

function updateComposer() {
  const item = current();
  const inRoom = item.type === 'room';
  const ended = inRoom && Boolean(item.room.ended ?? session?.view.ended);
  const busy = !inRoom && Boolean(active);
  els.think.hidden = inRoom;
  els.think.setAttribute('aria-pressed', String(state.settings.thinking));
  els.input.placeholder = inRoom ? (ended ? 'This room has ended' : 'Message the room · @huddle asks the AI') : 'Message';
  els.input.disabled = ended;
  els.composerHint.textContent = inRoom ? 'Enter to send · type @huddle to bring in the AI' : 'Enter to send · Shift + Enter for a new line';
  els.send.classList.toggle('busy', busy);
  els.send.setAttribute('aria-label', busy ? 'Stop' : 'Send');
  els.send.disabled = ended || (!busy && (!els.input.value.trim() || posting));
}

// Opens or closes the room connection to match what is on screen.
function syncSession() {
  const item = current();
  if (item.type !== 'room' || item.room.ended) {
    if (session && !(item.type === 'room' && session.id === item.room.id)) closeSession();
    if (item.type === 'room' && item.room.ended && !session) session = { id: item.room.id, entry: item.room, view: emptyRoomView(), feed: null, status: 'ended' };
    return;
  }
  if (session?.id === item.room.id) {
    session.entry = item.room; // the same room, perhaps reloaded from another tab
    return;
  }
  openSession(item.room);
}

function render({ follow = true } = {}) {
  syncSession();
  renderSidebar();
  renderTopbar();
  renderRoomStatus();
  renderThread({ follow });
  updateComposer();
}

// While replies stream, only their own nodes are repainted, at most once a
// frame. The view follows the text only if the reader has not scrolled up.
function queuePaint() {
  if (paintQueued) return;
  paintQueued = true;
  requestAnimationFrame(() => {
    paintQueued = false;
    const box = els.messages;
    const following = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    if (active && state.activeId === active.convId) {
      for (const stream of active.streams) {
        const node = liveNodes.get(stream.msg);
        if (!node) continue;
        const msg = stream.msg;
        if (msg.reasoning) {
          if (!node.thinking) {
            const t = thinkingEl(msg, true);
            node.thinking = t.node;
            node.body.before(t.details);
          } else paintThinking(node.thinking, msg, !msg.content);
        }
        if (msg.content) node.body.replaceChildren(renderMarkdown(msg.content));
      }
    }
    if (session) {
      for (const [id, body] of roomLive) {
        const message = session.view.messages.find((m) => m.id === id);
        if (message?.text) body.replaceChildren(renderMarkdown(message.text));
      }
    }
    if (following) box.scrollTop = box.scrollHeight;
  });
}

function autosize() {
  els.input.style.height = 'auto';
  els.input.style.height = `${Math.min(els.input.scrollHeight, 220)}px`;
}

/* ---------- individual chats: talking to the models ---------- */

function outgoingFor(conv, history, slot) {
  if (!isPair(conv.kind)) return buildMessages(history, state.settings.systemPrompt);
  return buildPairMessages(history, { kind: conv.kind, slot, systemPrompt: state.settings.systemPrompt, labels: pairLabels(conv) });
}

async function streamSlot(conv, stream) {
  const { msg, controller } = stream;
  const askedToThink = state.settings.thinking;
  let thinkingSince = null;
  const endThinking = () => {
    if (thinkingSince !== null && msg.thinkingMs === undefined) msg.thinkingMs = Math.round(performance.now() - thinkingSince);
  };
  let stopped = false;
  try {
    // Rate limits, timeouts and provider errors are retried a few times before
    // the reader sees an error (my-AI-harness ADR-0004).
    for await (const event of streamChatWithRetry({ apiKey: state.settings.apiKey, model: msg.model, messages: stream.outgoing, reasoning: askedToThink, signal: controller.signal })) {
      if (event.type === 'retry') {
        // The failed try is void: drop its thinking, and say what is happening.
        delete msg.reasoning;
        delete msg.thinkingMs;
        thinkingSince = null;
        stream.retry = event;
        if (state.activeId === conv.id) renderThread({ follow: false });
        continue;
      }
      if (stream.retry) {
        stream.retry = null;
        if (state.activeId === conv.id) renderThread({ follow: false });
      }
      if (event.type === 'reasoning') {
        thinkingSince ??= performance.now();
        msg.reasoning = (msg.reasoning ?? '') + event.text;
      } else if (event.type === 'text') {
        endThinking(); // the thinking time ends when the answer starts
        msg.content += event.text;
      } else if (event.type === 'model') {
        msg.model = event.id;
      } else {
        continue;
      }
      queuePaint();
    }
  } catch (err) {
    if (err?.name === 'AbortError') stopped = true;
    else msg.error = describeError(err);
  } finally {
    endThinking();
    // Thinking was asked for and none was shared: say so, or a missing row looks like a bug.
    if (askedToThink && !msg.reasoning && msg.content && !msg.error) msg.noThinking = true;
    // A reply stopped before its first word leaves nothing worth keeping.
    if (stopped && !msg.content) conv.messages = conv.messages.filter((m) => m !== msg);
  }
}

// Streams the replies to the person's latest message: one for a one-model
// chat, both at once for a two-model chat. `replacing` are failed replies to
// retry in place (so a column keeps its position).
async function runTurn(conv, slots, replacing = []) {
  const models = modelsFor(state, conv);
  const history = conv.messages.slice(0, lastUserIndex(conv) + 1);
  if (!isPair(conv.kind)) conv.model = models[0];
  const turn = { convId: conv.id, streams: [] };
  slots.forEach((slot, i) => {
    const msg = { role: 'assistant', content: '', model: models[slot] };
    if (isPair(conv.kind)) msg.slot = slot;
    const old = replacing[i];
    if (old && conv.messages.includes(old)) conv.messages[conv.messages.indexOf(old)] = msg;
    else conv.messages.push(msg);
    turn.streams.push({ msg, slot, controller: new AbortController(), outgoing: outgoingFor(conv, history, slot), retry: null });
  });
  active = turn;
  conv.updatedAt = Date.now();
  persist();
  render();
  await Promise.all(turn.streams.map((stream) => streamSlot(conv, stream)));
  active = null;
  conv.updatedAt = Date.now();
  persist();
  render({ follow: false });
}

function sendToConv(text) {
  let conv = activeConv();
  if (!conv) {
    conv = createConversation({ model: modelFor(state, null) });
    state.conversations.push(conv);
    state.activeId = conv.id;
  }
  appendMessage(conv, { role: 'user', content: text });
  return runTurn(conv, isPair(conv.kind) ? [0, 1] : [0]);
}

function retryReply(index) {
  const conv = activeConv();
  const msg = conv?.messages[index];
  if (!conv || active || !msg?.error) return;
  return runTurn(conv, [msg.slot ?? 0], [msg]);
}

function stop() {
  for (const stream of active?.streams ?? []) stream.controller.abort();
}

/* ---------- rooms: the live feed ---------- */

function openSession(entry) {
  closeSession();
  const s = { id: entry.id, entry, view: emptyRoomView(), feed: null, status: 'connecting' };
  session = s;
  s.feed = connectRoom({
    serverUrl: SERVER,
    roomId: entry.id,
    token: entry.token,
    onEvent: (event) => session === s && onRoomEvent(s, event),
    onStatus: (status) => {
      if (session !== s) return;
      s.status = status;
      renderRoomStatus();
    },
  });
}

function closeSession() {
  session?.feed?.stop();
  session = null;
  roomLive.clear();
}

function onRoomEvent(s, event) {
  applyRoomEvent(s.view, event);
  if (event.type === 'delta') return queuePaint();

  // Keep this browser's entry for the room in step with the room itself.
  const entry = s.entry;
  let changed = false;
  const room = s.view.room;
  if (room && room.name !== entry.name) [entry.name, changed] = [room.name, true];
  if (room?.invite && room.invite !== entry.invite) [entry.invite, changed] = [room.invite, true];
  const last = s.view.messages.at(-1)?.createdAt;
  if (last && last > entry.updatedAt) [entry.updatedAt, changed] = [last, true];
  if (s.view.ended && entry.ended !== s.view.ended) [entry.ended, changed] = [s.view.ended, true];
  if (changed) {
    persist();
    renderSidebar();
  }
  if (current().type !== 'room' || current().room.id !== s.id) return;
  if (event.type === 'members' || event.type === 'room' || event.type === 'snapshot' || s.view.ended) renderTopbar();
  if (els.roomSettings.open) paintRoomSettings();
  renderThread({ follow: event.type === 'snapshot' || (event.type === 'message' && event.message.authorId === s.view.you?.id) });
  updateComposer();
}

let posting = false;
async function sendToRoom(room, text) {
  posting = true;
  updateComposer();
  try {
    await api.post(room.id, room.token, text);
  } catch (err) {
    // Give the words back, so nothing typed is lost.
    if (!els.input.value.trim()) {
      els.input.value = text;
      autosize();
    }
    toast(err.message);
  } finally {
    posting = false;
    updateComposer();
  }
}

async function askHuddle(messageId) {
  const item = current();
  if (item.type !== 'room') return;
  try {
    await api.ask(item.room.id, item.room.token, messageId);
  } catch (err) {
    toast(err.message);
  }
}

async function updateRoom(patch) {
  const item = current();
  if (item.type !== 'room') return false;
  try {
    const room = await api.update(item.room.id, item.room.token, patch);
    if (session?.id === item.room.id) applyRoomEvent(session.view, { type: 'room', room });
    if (patch.model) {
      state.settings.roomModel = patch.model;
      persist();
    }
    render({ follow: false });
    return true;
  } catch (err) {
    toast(err.message);
    return false;
  }
}

// Leaving, closing, or tidying away a room that has already ended.
async function dropRoom(room, { confirmFirst = true } = {}) {
  if (!room.ended) {
    const question = room.role === 'host'
      ? `Close “${room.name}” for everyone? Its messages and your stored key are deleted. This cannot be undone.`
      : `Leave “${room.name}”? You’ll need a new link to come back.`;
    if (confirmFirst && !window.confirm(question)) return;
    try {
      if (room.role === 'host') await api.close(room.id, room.token);
      else await api.remove(room.id, room.token, room.memberId);
    } catch (err) {
      // Already gone or already out: nothing left to undo on the server.
      if (err.status !== 401 && err.status !== 404) return toast(err.message);
    }
  }
  if (session?.id === room.id) closeSession();
  forgetRoom(state, room.id);
  persist();
  render();
}

/* ---------- composer ---------- */

els.composer.addEventListener('submit', (event) => {
  event.preventDefault();
  const item = current();
  if (item.type !== 'room' && active) return stop();
  const text = els.input.value.trim();
  if (!text) return;
  if (item.type === 'room') {
    if (item.room.ended || posting) return;
    els.input.value = '';
    autosize();
    sendToRoom(item.room, text);
    return;
  }
  if (!state.settings.apiKey) return openSettings(); // the draft stays in the box
  els.input.value = '';
  autosize();
  sendToConv(text);
});

els.input.addEventListener('input', () => {
  autosize();
  updateComposer();
});

els.input.addEventListener('keydown', (event) => {
  // Enter sends; Shift+Enter is a new line. Enter that confirms an IME
  // composition (Japanese, Chinese, Korean input) must not send.
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  if (current().type === 'room' || !active) els.composer.requestSubmit();
});

els.think.addEventListener('click', () => {
  state.settings.thinking = !state.settings.thinking;
  els.think.setAttribute('aria-pressed', String(state.settings.thinking));
  persist();
  els.input.focus();
});

/* ---------- sidebar actions ---------- */

els.conversations.addEventListener('click', (event) => {
  const open = event.target.closest('[data-open]');
  const rename = event.target.closest('[data-rename]');
  const del = event.target.closest('[data-del]');
  if (rename) return openRename(rename.dataset.rename);
  if (open) {
    state.activeId = open.dataset.open;
    persist();
    closeSidebar();
    render();
    return;
  }
  if (!del) return;
  const key = del.dataset.del;
  if (key.startsWith('room:')) {
    const room = findRoom(state, key.slice(5));
    if (room) dropRoom(room);
    return;
  }
  const conv = state.conversations.find((c) => c.id === key);
  if (!conv || !window.confirm(`Delete “${conv.title}”? This cannot be undone.`)) return;
  if (active?.convId === conv.id) stop();
  removeConversation(state, conv.id);
  persist();
  render();
});

async function copyText(text, el) {
  const label = el.textContent;
  try {
    await navigator.clipboard.writeText(text);
    el.textContent = 'Copied';
  } catch {
    el.textContent = 'Could not copy';
  }
  setTimeout(() => {
    el.textContent = label;
  }, 1400);
}

els.messages.addEventListener('click', (event) => {
  const start = event.target.closest('[data-start]');
  if (start) return openCreate(start.dataset.start);
  const el = event.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  const item = current();
  if (action === 'settings') openSettings();
  else if (action === 'retry') retryReply(Number(el.dataset.index));
  else if (action === 'copy') copyText(activeConv()?.messages[Number(el.dataset.index)]?.content ?? '', el);
  else if (action === 'copy-code') copyText(el.closest('.code')?.querySelector('pre code')?.textContent ?? '', el);
  else if (action === 'ask') askHuddle(el.dataset.id);
  else if (action === 'copy-invite' && item.type === 'room') copyInvite();
  else if (action === 'forget-room' && item.type === 'room') dropRoom(item.room, { confirmFirst: false });
});

function copyInvite() {
  const item = current();
  if (item.type !== 'room') return;
  const invite = session?.view.room?.invite || item.room.invite;
  if (invite) copyLink(roomLink(pageUrl(), item.room.id, invite));
}
els.invite.addEventListener('click', copyInvite);

/* ---------- new chat (ADR-0001: group or individual, then the mode) ---------- */

const draft = { scope: 'individual', kind: 'single', single: [], pair: [], group: [] };
let creating = false;

function openCreate(kind = null) {
  closeSidebar();
  draft.kind = kind && kind !== 'group' ? kind : draft.kind === 'group' ? 'single' : draft.kind;
  draft.scope = kind === 'group' ? 'group' : 'individual';
  // Each picker starts on the last model used in that place, or the default
  // (ADR-0001, QST-GROUP-AI's answer).
  draft.single = [modelFor(state, null)];
  draft.pair = [...state.settings.pairModels];
  draft.group = [state.settings.roomModel];
  els.roomName.value = '';
  els.hostName.value = state.settings.name;
  els.spendLimit.value = '2';
  els.createError.hidden = true;
  paintCreate();
  els.create.showModal();
}

const draftModels = () => (draft.scope === 'group' ? draft.group : isPair(draft.kind) ? draft.pair : draft.single);

function paintCreate() {
  for (const seg of els.create.querySelectorAll('.seg')) seg.setAttribute('aria-checked', String(seg.dataset.scope === draft.scope));
  const group = draft.scope === 'group';
  els.modeGrid.hidden = group;
  els.groupIntro.hidden = !group;
  els.createGroup.hidden = !group;

  els.modeGrid.replaceChildren(
    ...['single', 'duo', 'side'].map((kind) => {
      const card = button('mode-card', null, { mode: kind });
      card.setAttribute('role', 'radio');
      card.setAttribute('aria-checked', String(draft.kind === kind));
      card.append(kindChip(kind), make('span', 'card-title', KINDS[kind].label), make('span', 'card-blurb', KINDS[kind].blurb));
      return card;
    }),
  );
  if (group) {
    const intro = make('div', 'group-card');
    intro.append(kindChip('group', 'big'));
    const words = make('div');
    words.append(make('strong', null, 'A room anyone can join by link'), make('span', null, 'Friends join with just a name. Huddle, the room’s AI, answers when someone writes @huddle. You control who stays, the link, and the spending.'));
    intro.append(words);
    els.groupIntro.replaceChildren(intro);
  }

  const models = draftModels();
  const labels = group ? ['Huddle’s model'] : isPair(draft.kind) ? ['Model A', 'Model B'] : ['Model'];
  els.createModels.replaceChildren(
    ...models.map((model, slot) => {
      const field = make('div', 'field');
      field.append(make('span', 'field-label', labels[slot]));
      field.append(
        modelButton({
          label: modelLabel(model),
          title: `${model} — click to choose another`,
          voice: !group && isPair(draft.kind) ? slot : null,
          huddle: group,
          onClick: () => openPicker({ current: model, onPick: (id) => { draftModels()[slot] = id; paintCreate(); } }),
        }),
      );
      return field;
    }),
  );
  els.createModels.classList.toggle('two', models.length === 2);
  if (!creating) els.createSubmit.textContent = group ? 'Create room' : 'Start chat';
}

els.create.addEventListener('click', (event) => {
  const seg = event.target.closest('[data-scope]');
  const mode = event.target.closest('[data-mode]');
  if (seg) {
    draft.scope = seg.dataset.scope;
    paintCreate();
  } else if (mode) {
    draft.kind = mode.dataset.mode;
    paintCreate();
  } else if (event.target === els.create && !creating) {
    els.create.close();
  }
});
$('cancel-create').addEventListener('click', () => els.create.close());

function createError(text) {
  els.createError.textContent = text;
  els.createError.hidden = false;
}

$('create-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (creating) return;
  els.createError.hidden = true;

  if (draft.scope === 'individual') {
    const kind = draft.kind;
    const conv = isPair(kind) ? createConversation({ kind, models: draft.pair }) : createConversation({ kind, model: draft.single[0] });
    if (isPair(kind)) state.settings.pairModels = [...draft.pair];
    else state.settings.model = draft.single[0];
    // A chat that was started and never used does not need to stay.
    state.conversations = state.conversations.filter((c) => c.messages.length || (active && c.id === active.convId));
    state.conversations.push(conv);
    state.activeId = conv.id;
    persist();
    els.create.close();
    render();
    els.input.focus();
    return;
  }

  const apiKey = state.settings.apiKey;
  const hostName = els.hostName.value.trim();
  const limitText = els.spendLimit.value.trim();
  if (!apiKey) return createError('Add your OpenRouter API key in Settings first: it pays for Huddle’s replies in this room.');
  if (!hostName) return createError('Enter the name others will see.');
  const spendLimitUsd = limitText === '' ? null : Number(limitText);
  if (spendLimitUsd !== null && (!Number.isFinite(spendLimitUsd) || spendLimitUsd < 0)) return createError('The spending limit must be a positive amount, or empty for none.');

  creating = true;
  els.createSubmit.disabled = true;
  els.createSubmit.textContent = 'Creating…';
  // Render's free tier sleeps; the first request can take up to a minute.
  const slow = setTimeout(() => {
    els.createSubmit.textContent = 'Waking the server…';
  }, 4000);
  try {
    const created = await api.create({ name: els.roomName.value, hostName, apiKey, model: draft.group[0], spendLimitUsd });
    const entry = rememberRoom(state, created);
    state.settings.name = hostName;
    state.settings.roomModel = draft.group[0];
    state.activeId = roomKey(entry.id);
    persist();
    els.create.close();
    render();
    toast('Room ready. Use Invite to share the link.');
  } catch (err) {
    createError(err.message);
  } finally {
    clearTimeout(slow);
    creating = false;
    els.createSubmit.disabled = false;
    paintCreate();
  }
});

$('new-chat').addEventListener('click', () => openCreate());

/* ---------- joining by link ---------- */

let pendingJoin = null;

function clearJoinHash() {
  if (parseJoinHash(location.hash)) history.replaceState(null, '', location.pathname + location.search);
}

function checkJoinLink() {
  const link = parseJoinHash(location.hash);
  if (!link) return;
  const known = findRoom(state, link.roomId);
  if (known && !known.ended) {
    clearJoinHash();
    state.activeId = roomKey(known.id);
    persist();
    render();
    return;
  }
  pendingJoin = link;
  els.joinName.value = state.settings.name;
  els.joinError.hidden = true;
  els.joinSubmit.disabled = false;
  els.joinSubmit.textContent = 'Join room';
  $('join-icon').replaceChildren(kindIcon('group', 22));
  if (!els.join.open) els.join.showModal();
  els.joinName.focus();
}

$('join-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = els.joinName.value.trim();
  if (!pendingJoin || !name) return;
  els.joinSubmit.disabled = true;
  els.joinSubmit.textContent = 'Joining…';
  const slow = setTimeout(() => {
    els.joinSubmit.textContent = 'Waking the server…';
  }, 4000);
  try {
    const joined = await api.join(pendingJoin.roomId, { invite: pendingJoin.invite, name });
    const entry = rememberRoom(state, joined);
    state.settings.name = name;
    state.activeId = roomKey(entry.id);
    pendingJoin = null;
    persist();
    els.join.close();
    render();
  } catch (err) {
    els.joinError.textContent = err.message;
    els.joinError.hidden = false;
    els.joinSubmit.disabled = false;
    els.joinSubmit.textContent = 'Join room';
  } finally {
    clearTimeout(slow);
  }
});
$('cancel-join').addEventListener('click', () => els.join.close());
// The link's secret leaves the address bar once it has been used or declined.
els.join.addEventListener('close', () => {
  pendingJoin = null;
  clearJoinHash();
});
window.addEventListener('hashchange', checkJoinLink);

/* ---------- room settings (ADR-0001, QST-ROOM-GUARDS = B) ---------- */

function openRoomSettings() {
  if (current().type !== 'room') return;
  closeSidebar();
  paintRoomSettings({ fresh: true });
  els.roomSettings.showModal();
}

function section(title) {
  const box = make('section', 'rs-section');
  if (title) box.append(make('h3', null, title));
  return box;
}

// Built afresh when opened; while open, only the parts that follow the room
// (people, spending) are repainted, so nothing being typed is wiped.
function paintRoomSettings({ fresh = false } = {}) {
  const item = current();
  if (item.type !== 'room') return els.roomSettings.close();
  const entry = item.room;
  const view = session?.id === entry.id ? session.view : emptyRoomView();
  const room = view.room;
  const isHost = entry.role === 'host' && !entry.ended;
  const body = els.roomSettingsBody;

  const people = section(`People here · ${view.members.length}`);
  const list = make('ul', 'people');
  for (const m of view.members) {
    const li = make('li');
    li.append(avatar(m.name, m.id), make('span', 'person', m.name));
    if (m.role === 'host') li.append(make('span', 'tag', 'host'));
    if (m.id === view.you?.id) li.append(make('span', 'tag', 'you'));
    if (isHost && m.role !== 'host') li.append(button('link-btn danger-link', 'Remove', { remove: m.id, name: m.name }));
    list.append(li);
  }
  people.append(list);
  people.dataset.part = 'people';

  const meter = spendMeter(room);
  const spending = section('Spending');
  spending.dataset.part = 'spending';
  const bar = make('progress', 'meter');
  bar.max = 1;
  if (meter.fraction != null) bar.value = meter.fraction;
  else bar.removeAttribute('value');
  spending.append(bar, make('p', 'meter-text', meter.text));

  if (!fresh) {
    body.querySelector('[data-part="people"]')?.replaceWith(people);
    body.querySelector('[data-part="spending"]')?.replaceWith(spending);
    return;
  }

  $('room-settings-title').textContent = room?.name ?? entry.name;
  const parts = [];
  if (isHost && room) {
    const form = make('form', 'rs-form');
    const nameField = make('label', 'field');
    nameField.append(make('span', 'field-label', 'Room name'));
    const nameInput = make('input', 'plain');
    nameInput.maxLength = 80;
    nameInput.value = room.name;
    nameInput.name = 'name';
    nameField.append(nameInput);

    const limitField = make('label', 'field');
    limitField.append(make('span', 'field-label', 'Spending limit'));
    const money = make('span', 'money-row');
    const limitInput = make('input', 'plain');
    Object.assign(limitInput, { type: 'number', min: '0', max: '1000', step: '0.5', name: 'limit', placeholder: 'No limit' });
    limitInput.value = room.spendLimitUsd ?? '';
    money.append(make('span', 'money-sign', '$'), limitInput);
    limitField.append(money, make('span', 'field-help', 'Empty means no limit. Huddle stops answering when the room reaches it.'));

    const keyField = make('label', 'field');
    keyField.append(make('span', 'field-label', 'Replace the OpenRouter key'));
    const keyInput = make('input');
    Object.assign(keyInput, { type: 'password', name: 'key', placeholder: 'Leave empty to keep the current one', autocomplete: 'off', spellcheck: false });
    keyField.append(keyInput);

    const save = make('button', 'btn primary', 'Save changes');
    save.type = 'submit';
    const actions = make('div', 'dialog-actions');
    actions.append(make('span', 'spacer'), save);
    form.append(nameField, limitField, keyField, actions);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const patch = {};
      if (nameInput.value.trim() && nameInput.value.trim() !== room.name) patch.name = nameInput.value;
      const limit = limitInput.value.trim() === '' ? null : Number(limitInput.value);
      if (limit !== (room.spendLimitUsd ?? null)) patch.spendLimitUsd = limit;
      if (keyInput.value.trim()) patch.apiKey = keyInput.value.trim();
      if (!Object.keys(patch).length) return els.roomSettings.close();
      save.disabled = true;
      const ok = await updateRoom(patch);
      save.disabled = false;
      if (ok) {
        toast('Room updated.');
        els.roomSettings.close();
      }
    });
    parts.push(spending, form);
  } else if (room) {
    parts.push(spending);
  }
  parts.push(people);

  const link = section('Invite link');
  const linkRow = make('div', 'rs-row');
  if (!entry.ended) linkRow.append(button('btn', 'Copy link', { rs: 'copy' }));
  if (isHost) linkRow.append(button('btn quiet', 'Make a new link', { rs: 'new-link' }));
  link.append(make('p', 'field-help', isHost ? 'Anyone with the link can join. A new link stops the old one from working; people already here stay.' : 'Anyone with the link can join.'), linkRow);
  if (!entry.ended) parts.push(link);

  const end = make('div', 'dialog-actions rs-end');
  if (entry.ended) end.append(button('btn', 'Remove from list', { rs: 'forget' }));
  else if (isHost) end.append(button('btn danger', 'Close room for everyone', { rs: 'close' }));
  else end.append(button('btn danger', 'Leave room', { rs: 'leave' }));
  end.append(make('span', 'spacer'), button('btn quiet', 'Done', { rs: 'done' }));
  parts.push(end);
  body.replaceChildren(...parts);
}

els.roomSettingsBody.addEventListener('click', async (event) => {
  const item = current();
  if (item.type !== 'room') return;
  const entry = item.room;
  const remove = event.target.closest('[data-remove]');
  if (remove) {
    if (!window.confirm(`Remove ${remove.dataset.name} from the room? They’ll need a new link to come back.`)) return;
    try {
      await api.remove(entry.id, entry.token, remove.dataset.remove);
    } catch (err) {
      toast(err.message);
    }
    return;
  }
  const action = event.target.closest('[data-rs]')?.dataset.rs;
  if (action === 'done') els.roomSettings.close();
  else if (action === 'copy') copyInvite();
  else if (action === 'new-link') {
    if (!window.confirm('Make a new link? The current link will stop working for anyone who has not joined yet.')) return;
    try {
      const room = await api.newLink(entry.id, entry.token);
      if (session?.id === entry.id) applyRoomEvent(session.view, { type: 'room', room });
      entry.invite = room.invite;
      persist();
      copyLink(roomLink(pageUrl(), entry.id, room.invite));
    } catch (err) {
      toast(err.message);
    }
  } else if (action === 'close' || action === 'leave' || action === 'forget') {
    els.roomSettings.close();
    dropRoom(entry, { confirmFirst: action !== 'forget' });
  }
});
els.roomSettings.addEventListener('click', (event) => {
  if (event.target === els.roomSettings) els.roomSettings.close();
});
els.roomMenu.addEventListener('click', openRoomSettings);

/* ---------- model picker (ADR-0005) ---------- */

// OpenRouter's list is fetched the first time the picker opens, not on every
// page load, and kept for the life of the tab.
let models = [];
let modelsState = 'idle'; // 'idle' | 'loading' | 'loaded' | 'failed'
let shownRows = [];
let highlighted = 0;
// What the picker is choosing for: { current, onPick(id) }. The same picker
// serves the top bar, both columns of a two-model chat, the new-chat dialog
// and a room's Huddle.
let pickerTarget = null;

async function loadModels() {
  if (modelsState === 'loading' || modelsState === 'loaded') return;
  modelsState = 'loading';
  paintPicker();
  try {
    models = await fetchModels();
    modelsState = 'loaded';
  } catch {
    modelsState = 'failed'; // the next opening tries again
  }
  if (els.picker.open) {
    paintPicker({ keepHighlight: false });
    scrollHighlightIntoView('center');
  }
}

function pickerStatus() {
  const query = els.modelSearch.value.trim();
  if (modelsState === 'loading') return 'Loading OpenRouter’s models…';
  if (modelsState === 'failed') return 'Could not load OpenRouter’s model list. You can still type a model id, like anthropic/claude-sonnet-4.5.';
  if (!shownRows.length) return `No model matches “${query}”.`;
  if (!query && models.length) return `${models.length} models · prices are per million tokens`;
  return '';
}

function paintPicker({ keepHighlight = true } = {}) {
  const currentId = pickerTarget?.current;
  shownRows = pickerRows(models, els.modelSearch.value);
  if (!keepHighlight) highlighted = Math.max(0, shownRows.findIndex((m) => m.id === currentId));
  highlighted = Math.min(highlighted, Math.max(0, shownRows.length - 1));
  els.modelOptions.replaceChildren(
    ...shownRows.map((model, index) => {
      const row = make('li', model.id === currentId ? 'picker-row current' : 'picker-row');
      row.id = `model-option-${index}`;
      row.dataset.index = String(index);
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(index === highlighted));
      const name = make('div', 'picker-name');
      name.append(make('span', 'picker-title', model.name));
      if (model.reasoning) name.append(make('span', 'tag', 'thinks'));
      if (model.id === currentId) name.append(make('span', 'tag in-use', 'in use'));
      row.append(name, make('div', 'picker-details', modelDetails(model)));
      return row;
    }),
  );
  if (shownRows.length) els.modelSearch.setAttribute('aria-activedescendant', `model-option-${highlighted}`);
  else els.modelSearch.removeAttribute('aria-activedescendant');
  els.modelStatus.textContent = pickerStatus();
}

function scrollHighlightIntoView(block = 'nearest') {
  document.getElementById(`model-option-${highlighted}`)?.scrollIntoView({ block });
}

function highlight(index) {
  if (!shownRows.length) return;
  const next = Math.max(0, Math.min(shownRows.length - 1, index));
  document.getElementById(`model-option-${highlighted}`)?.setAttribute('aria-selected', 'false');
  highlighted = next;
  document.getElementById(`model-option-${highlighted}`)?.setAttribute('aria-selected', 'true');
  els.modelSearch.setAttribute('aria-activedescendant', `model-option-${highlighted}`);
  scrollHighlightIntoView();
}

function openPicker(target) {
  pickerTarget = target;
  if (!els.create.open && !els.roomSettings.open) closeSidebar();
  els.modelSearch.value = '';
  paintPicker({ keepHighlight: false });
  els.picker.showModal();
  els.modelSearch.focus();
  scrollHighlightIntoView('center');
  loadModels();
}

function pickModel(model) {
  if (!model || !pickerTarget) return;
  const { onPick } = pickerTarget;
  els.picker.close();
  onPick(model.id);
  if (!els.create.open && !els.roomSettings.open) els.input.focus();
}

els.modelSearch.addEventListener('input', () => {
  highlighted = 0;
  paintPicker();
  els.modelOptions.scrollTop = 0;
});
els.modelSearch.addEventListener('keydown', (event) => {
  const page = Math.max(1, Math.floor(els.modelOptions.clientHeight / 56));
  const moves = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page };
  if (event.key in moves) {
    event.preventDefault();
    highlight(highlighted + moves[event.key]);
  } else if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    pickModel(shownRows[highlighted]);
  }
});
els.modelOptions.addEventListener('click', (event) => {
  const row = event.target.closest('[data-index]');
  if (row) pickModel(shownRows[Number(row.dataset.index)]);
});
els.modelOptions.addEventListener('pointermove', (event) => {
  const row = event.target.closest('[data-index]');
  if (row && Number(row.dataset.index) !== highlighted) highlight(Number(row.dataset.index));
});
els.picker.addEventListener('click', (event) => {
  if (event.target === els.picker) els.picker.close();
});

/* ---------- renaming a chat (ADR-0005) ---------- */

// The chat being renamed, by id: by the time Save is pressed the chat may
// have been deleted, here or in another tab.
let renaming = null;

function openRename(id) {
  const conv = state.conversations.find((c) => c.id === id);
  if (!conv) return;
  closeSidebar();
  renaming = id;
  els.renameInput.value = conv.title;
  els.renameSave.disabled = false;
  els.rename.showModal();
  els.renameInput.select();
}

els.title.addEventListener('click', () => {
  const item = current();
  if (item.type === 'conv') openRename(item.conv.id);
  else if (item.type === 'room') openRoomSettings();
});
els.renameInput.addEventListener('input', () => {
  els.renameSave.disabled = !els.renameInput.value.trim();
});
$('rename-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const conv = state.conversations.find((c) => c.id === renaming);
  if (conv && renameConversation(conv, els.renameInput.value)) {
    persist();
    render({ follow: false });
  }
  els.rename.close();
});
$('cancel-rename').addEventListener('click', () => els.rename.close());
els.rename.addEventListener('click', (event) => {
  if (event.target === els.rename) els.rename.close();
});

/* ---------- settings ---------- */

function openSettings() {
  closeSidebar();
  els.apiKey.value = state.settings.apiKey;
  els.apiKey.type = 'password';
  els.toggleKey.textContent = 'Show';
  els.displayName.value = state.settings.name;
  els.systemPrompt.value = state.settings.systemPrompt;
  els.settings.showModal();
  if (!state.settings.apiKey) els.apiKey.focus();
}

$('open-settings').addEventListener('click', openSettings);
$('cancel-settings').addEventListener('click', () => els.settings.close());
els.toggleKey.addEventListener('click', () => {
  const reveal = els.apiKey.type === 'password';
  els.apiKey.type = reveal ? 'text' : 'password';
  els.toggleKey.textContent = reveal ? 'Hide' : 'Show';
});
$('settings-form').addEventListener('submit', (event) => {
  event.preventDefault();
  state.settings.apiKey = els.apiKey.value.trim();
  state.settings.name = els.displayName.value.trim().slice(0, 40);
  state.settings.systemPrompt = els.systemPrompt.value;
  persist();
  els.settings.close();
  render({ follow: false });
  els.input.focus();
});
$('clear-all').addEventListener('click', () => {
  if (!window.confirm('Delete every individual chat saved in this browser? Your rooms, key and settings stay. This cannot be undone.')) return;
  stop();
  state.conversations = [];
  if (!state.activeId?.startsWith('room:')) state.activeId = null;
  persist();
  els.settings.close();
  render();
});
els.settings.addEventListener('click', (event) => {
  if (event.target === els.settings) els.settings.close();
});

/* ---------- sidebar drawer (narrow screens) ---------- */

function closeSidebar() {
  els.app.classList.remove('sidebar-open');
}
$('toggle-sidebar').addEventListener('click', () => els.app.classList.toggle('sidebar-open'));
$('scrim').addEventListener('click', closeSidebar);
$('notice-close').addEventListener('click', () => {
  els.notice.hidden = true;
});

/* ---------- installable app (ADR-0003) ---------- */

// The service worker lets the page open without a network. It never handles
// requests to OpenRouter or the room server (see src/sw.js).
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

let installPrompt = null;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
  els.install.hidden = false;
});
els.install.addEventListener('click', async () => {
  if (!installPrompt) return;
  const prompt = installPrompt;
  installPrompt = null;
  els.install.hidden = true;
  await prompt.prompt();
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  els.install.hidden = true;
});

/* ---------- other tabs ---------- */

// Another tab of this page saved: show its version, unless a reply is
// streaming here (that reply's save will be the newer one). See
// docs/TECHNICAL-DEBT.md, "Two tabs, one store".
window.addEventListener('storage', (event) => {
  if (event.key !== STORAGE_KEY || active) return;
  state = store.load().state;
  render({ follow: false });
});

/* ---------- start ---------- */

if (loaded.problem === 'unreadable') {
  showNotice(
    loaded.backupKey
      ? `The saved chats could not be read. They were set aside untouched in this browser’s storage as “${loaded.backupKey}”, and the page started fresh.`
      : 'The saved chats could not be read, and the page started fresh.',
  );
} else if (loaded.problem === 'unavailable') {
  showNotice('This browser is blocking storage for the page, so chats and your key will not be saved.');
}

render();
autosize();
checkJoinLink();
