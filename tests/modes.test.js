// Two-model chats (ADR-0001's Decision): what each model is sent.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPairMessages, sideRows } from '../src/js/modes.js';

// One turn so far: the person asked, both models answered (A in slot 0, B in
// slot 1, one of B's earlier tries failed), and the person asked again.
const thread = [
  { role: 'user', content: 'Is a tomato a fruit?' },
  { role: 'assistant', slot: 0, content: 'Botanically, yes.', model: 'a/one' },
  { role: 'assistant', slot: 1, content: 'Culinarily, it is a vegetable.', model: 'b/two' },
  { role: 'user', content: 'So which is it?' },
];
const labels = ['claude-x', 'gpt-y'];

test('two voices: each model sees the other’s earlier reply as the other’s words, and its own as its own', () => {
  const forA = buildPairMessages(thread, { kind: 'duo', slot: 0, labels });
  assert.equal(forA[0].role, 'system');
  assert.match(forA[0].content, /The other model is gpt-y/);
  assert.deepEqual(forA.slice(1), [
    { role: 'user', content: 'Is a tomato a fruit?' },
    { role: 'assistant', content: 'Botanically, yes.' },
    { role: 'user', content: 'gpt-y said:\nCulinarily, it is a vegetable.\n\nSo which is it?' },
  ]);

  const forB = buildPairMessages(thread, { kind: 'duo', slot: 1, labels });
  assert.match(forB[0].content, /The other model is claude-x/);
  // B's own reply comes after A's in the thread, so A's words join the
  // person's first message, and B's own words are its turn.
  assert.deepEqual(forB.slice(1), [
    { role: 'user', content: 'Is a tomato a fruit?\n\nclaude-x said:\nBotanically, yes.' },
    { role: 'assistant', content: 'Culinarily, it is a vegetable.' },
    { role: 'user', content: 'So which is it?' },
  ]);
});

test('two voices keep the person’s own system prompt ahead of the note about the other model', () => {
  const out = buildPairMessages(thread, { kind: 'duo', slot: 0, labels, systemPrompt: '  Answer in French.  ' });
  assert.match(out[0].content, /^Answer in French\.\n\nYou are one of two AI models/);
});

test('side by side: each model sees only its own column, as if the other were not there', () => {
  const forA = buildPairMessages(thread, { kind: 'side', slot: 0, labels });
  assert.deepEqual(forA, [
    { role: 'user', content: 'Is a tomato a fruit?' },
    { role: 'assistant', content: 'Botanically, yes.' },
    { role: 'user', content: 'So which is it?' },
  ]);
  const forB = buildPairMessages(thread, { kind: 'side', slot: 1, labels, systemPrompt: 'Be brief.' });
  assert.deepEqual(forB, [
    { role: 'system', content: 'Be brief.' },
    { role: 'user', content: 'Is a tomato a fruit?' },
    { role: 'assistant', content: 'Culinarily, it is a vegetable.' },
    { role: 'user', content: 'So which is it?' },
  ]);
});

test('a reply that failed before its first word is not sent to either model', () => {
  const withFailure = [
    { role: 'user', content: 'Hi' },
    { role: 'assistant', slot: 0, content: '', error: 'Rate limited.' },
    { role: 'assistant', slot: 1, content: 'Hello!' },
    { role: 'user', content: 'Again?' },
  ];
  const forA = buildPairMessages(withFailure, { kind: 'duo', slot: 0, labels });
  assert.deepEqual(forA.slice(1), [{ role: 'user', content: 'Hi\n\ngpt-y said:\nHello!\n\nAgain?' }]);
});

test('side-by-side rows pair each message with its two replies, in column order', () => {
  const rows = sideRows(thread);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].user.content, 'Is a tomato a fruit?');
  assert.deepEqual(rows[0].replies.map((r) => r.model), ['a/one', 'b/two']);
  assert.deepEqual(rows[1].replies, [null, null], 'the new message waits for its replies');

  // A column answered out of order still lands in its own column.
  const swapped = sideRows([thread[0], thread[2], thread[1]]);
  assert.deepEqual(swapped[0].replies.map((r) => r.slot), [0, 1]);
});
