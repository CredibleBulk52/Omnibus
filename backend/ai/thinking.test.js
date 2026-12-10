'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { thinkingTokens } = require('./aiClient');

test('thinkingTokens: exact when reported, estimated for Claude, 0 without thinking, null without usage', () => {
  assert.equal(thinkingTokens({ usage: { output_tokens: 500, thinking_tokens: 320 } }), 320);   // Gemini / OpenAI
  const text = 'x'.repeat(360);   // ~100 visible tokens
  assert.equal(thinkingTokens({ usage: { output_tokens: 900 }, content: [{ type: 'thinking', thinking: 'summary' }, { type: 'text', text }] }), 800);
  assert.equal(thinkingTokens({ usage: { output_tokens: 900 }, content: [{ type: 'text', text }] }), 0);
  assert.equal(thinkingTokens({ usage: { output_tokens: 50 }, content: [{ type: 'redacted_thinking' }, { type: 'text', text: 'y'.repeat(3600) }] }), 0);
  assert.equal(thinkingTokens(null), null);
});

test('thinking off: a model that refuses "disabled" is asked again with "between_tools", and remembered (Sonnet 5.5, 2026-12-02)', async () => {
  const { createAiClient } = require('./aiClient');
  const sent = [];
  const axios = { post: async (url, body) => {
    sent.push(body.thinking);
    if (body.thinking?.type === 'disabled') throw Object.assign(new Error('Request failed with status code 400'), { response: { status: 400, data: { error: { type: 'invalid_request_error', message: 'To turn thinking off on this model, send "thinking": {"type": "between_tools"} instead of {"type": "disabled"}.' } } } });
    return { data: { model: body.model, content: [{ type: 'thinking', thinking: '…' }, { type: 'text', text: '{"ok":true}' }], usage: { input_tokens: 10, output_tokens: 5 }, stop_reason: 'end_turn' } };
  } };
  const ai = createAiClient({ axios, getAnthropicKey: () => 'k', modelFor: () => 'claude-sonnet-5-5' });
  const r = await ai.complete({ task: 'book_enricher', prompt: 'x', thinking: 'off' });
  assert.equal(r.text, '{"ok":true}');
  await ai.complete({ task: 'book_enricher', prompt: 'y', thinking: 'off' });
  assert.deepEqual(sent.map(t => t.type), ['disabled', 'between_tools', 'between_tools']);
});

test('temperature (2026-12-08, the book classifier asks for 0): sent to Claude; a model that refuses it is asked again without, and remembered', async () => {
  const { createAiClient } = require('./aiClient');
  const sent = [];
  let refuse = true;
  const axios = { post: async (url, body) => {
    sent.push([body.model, body.temperature]);
    if (refuse && body.model === 'claude-opus-5-5' && body.temperature != null) throw Object.assign(new Error('Request failed with status code 400'), { response: { status: 400, data: { error: { type: 'invalid_request_error', message: 'temperature may only be set to 1 when thinking is enabled' } } } });
    return { data: { model: body.model, content: [{ type: 'text', text: '{"ok":true}' }], usage: { input_tokens: 10, output_tokens: 5 }, stop_reason: 'end_turn' } };
  } };
  let model = 'claude-opus-5-5';
  const ai = createAiClient({ axios, getAnthropicKey: () => 'k', modelFor: () => model });
  assert.equal((await ai.complete({ task: 'book_classifier', prompt: 'x', temperature: 0 })).text, '{"ok":true}');
  await ai.complete({ task: 'book_classifier', prompt: 'y', temperature: 0 });
  model = 'claude-haiku-5-5';
  await ai.complete({ task: 'book_classifier', prompt: 'z', temperature: 0 });
  assert.deepEqual(sent, [['claude-opus-5-5', 0], ['claude-opus-5-5', undefined], ['claude-opus-5-5', undefined], ['claude-haiku-5-5', 0]]);
});

test('a fresh run is its own run even inside another (chapter summaries started during a question, 2026-12-10)', async () => {
  const { aiRun } = require('./aiClient');
  const { createAiClient } = require('./aiClient');
  const seen = [];
  const axios = { post: async (url, body) => ({ data: { model: body.model, content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } } }) };
  const ai = createAiClient({ axios, getAnthropicKey: () => 'k', modelFor: () => 'claude-haiku-5-5', onCall: e => seen.push(e.run?.label) });
  await aiRun({ label: 'Question' }, async () => {
    await ai.request({ model: 'claude-haiku-5-5', max_tokens: 5, messages: [{ role: 'user', content: 'a' }] });
    await aiRun({ label: 'Nested' }, () => ai.request({ model: 'claude-haiku-5-5', max_tokens: 5, messages: [{ role: 'user', content: 'b' }] }));
    await aiRun({ label: 'Chapter summaries: X', fresh: true }, () => ai.request({ model: 'claude-haiku-5-5', max_tokens: 5, messages: [{ role: 'user', content: 'c' }] }));
  });
  assert.deepEqual(seen, ['Question', 'Question', 'Chapter summaries: X']);
});
