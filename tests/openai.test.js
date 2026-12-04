import test from 'node:test';
import assert from 'node:assert/strict';
import { needsSearch, solveWithPolicy, buildOpenAIRequest, callOpenAI, parseLineFormat, extractSources, createServer } from '../backend/server.js';

const input = { question: 'Pick', choices: [{ label: 'A', text: 'x' }, { label: 'B', text: 'y' }, { label: 'C', text: 'z' }] };
const msg = (text, annotations = []) => ({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text, annotations }] }] });

test('search gate: time-sensitive / verification questions only', () => {
  for (const q of ['Who is the current UN Secretary-General?', 'What is the latest stable Node.js LTS?', 'Which country hosted the 2026 World Cup?',
    'Verify which source reports the figure', 'What is the capital of France? Cite your source'])
    assert.equal(needsSearch(q), true, q);
  for (const q of ['What is the chemical symbol for sodium?', 'What is 12 \u00d7 12?', 'Which law states that force equals mass times acceleration?',
    'According to the passage above, why did the narrator leave?', 'Which planet is known as the Red Planet?'])
    assert.equal(needsSearch(q), false, q);
});

test('direct request: strict structured output, NO tools; model id and key from env', async () => {
  let sent;
  const fetchImpl = async (url, init) => { sent = { url, init, body: JSON.parse(init.body) }; return { ok: true, json: async () => msg('{"answer":"B","explanation":"y fits"}') }; };
  const out = await callOpenAI(input, { search: false, signal: new AbortController().signal, env: { OPENAI_API_KEY: 'sk-test', OPENAI_MODEL: 'm-1' }, fetchImpl });
  assert.equal(sent.url, 'https://api.openai.com/v1/responses');
  assert.equal(sent.init.headers.Authorization, 'Bearer sk-test');
  assert.equal(sent.body.model, 'm-1');
  assert.equal(sent.body.tools, undefined);
  assert.equal(sent.body.store, false);
  assert.equal(sent.body.text.format.type, 'json_schema');
  assert.equal(sent.body.text.format.strict, true);
  assert.deepEqual(sent.body.text.format.schema.properties.answer.enum, ['A', 'B', 'C', 'UNCERTAIN']);
  assert.ok(!JSON.stringify(sent.body).includes('sk-test'), 'key only in header');
  assert.deepEqual(out, { answer: 'B', explanation: 'y fits', searched: false, sources: [] });
});

test('search request: web_search tool, auto choice, max 2 calls, low context; parses lines + citations', async () => {
  let sent;
  const fetchImpl = async (url, init) => { sent = JSON.parse(init.body); return { ok: true, json: async () => ({ status: 'completed', output: [
    { type: 'web_search_call', id: 'ws1' },
    { type: 'message', content: [{ type: 'output_text', text: 'ANSWER: C\nEXPLANATION: See [WHO](https://who.int) data.', annotations: [{ type: 'url_citation', url: 'https://who.int/x', title: 'WHO' }, { type: 'url_citation', url: 'https://who.int/x', title: 'dup' }] }] }] }) }; };
  const out = await callOpenAI(input, { search: true, signal: new AbortController().signal, env: { OPENAI_API_KEY: 'k' }, fetchImpl });
  assert.deepEqual(sent.tools, [{ type: 'web_search', search_context_size: 'low' }]);
  assert.equal(sent.tool_choice, 'auto');
  assert.equal(sent.max_tool_calls, 2);
  assert.equal(sent.text, undefined);
  assert.equal(out.answer, 'C'); assert.equal(out.searched, true);
  assert.equal(out.explanation, 'See WHO data.');
  assert.deepEqual(out.sources, [{ title: 'WHO', url: 'https://who.int/x' }]);
});

test('parsers: bad format, refusal and incomplete responses are errors', async () => {
  assert.throws(() => parseLineFormat('I think B'), /parse/);
  assert.equal(parseLineFormat('**ANSWER: b**\nEXPLANATION: ok').answer, 'B');
  const mk = (data) => callOpenAI(input, { search: false, signal: new AbortController().signal, env: { OPENAI_API_KEY: 'k' }, fetchImpl: async () => ({ ok: true, json: async () => data }) });
  await assert.rejects(mk({ status: 'incomplete', output: [] }), /incomplete/);
  await assert.rejects(mk({ status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }] }), /refused/);
  await assert.rejects(mk(msg('not json')), /valid JSON/);
});

test('policy: direct by default (search not enabled)', async () => {
  const calls = [];
  const run = async (i, c) => { calls.push(c.search); return { answer: 'A', explanation: '' }; };
  await solveWithPolicy({ ...input, question: 'What is 2+2?' }, { signal: new AbortController().signal, env: {}, deadlineAt: Date.now() + 13000, run });
  assert.deepEqual(calls, [false]);
});
test('policy: time-sensitive question enables search on the first call', async () => {
  const calls = [];
  const run = async (i, c) => { calls.push(c.search); return { answer: 'A', explanation: '' }; };
  await solveWithPolicy({ ...input, question: 'Who is the current CEO of Acme?' }, { signal: new AbortController().signal, env: {}, deadlineAt: Date.now() + 13000, run });
  assert.deepEqual(calls, [true]);
});
test('policy: Uncertain direct answer is retried ONCE with search when >= 6 s remain, not otherwise', async () => {
  const mk = () => { const calls = []; return { calls, run: async (i, c) => { calls.push(c.search); return c.search ? { answer: 'B', explanation: 'found' } : { answer: 'UNCERTAIN', explanation: '' }; } }; };
  let a = mk();
  const r1 = await solveWithPolicy(input, { signal: new AbortController().signal, env: {}, deadlineAt: Date.now() + 13000, run: a.run });
  assert.deepEqual(a.calls, [false, true]); assert.equal(r1.answer, 'B');
  a = mk();
  const r2 = await solveWithPolicy(input, { signal: new AbortController().signal, env: {}, deadlineAt: Date.now() + 3000, run: a.run });
  assert.deepEqual(a.calls, [false]); assert.equal(r2.answer, 'UNCERTAIN');
  a = mk();
  await solveWithPolicy(input, { signal: new AbortController().signal, env: { SEARCH_MODE: 'never' }, deadlineAt: Date.now() + 13000, run: a.run });
  assert.deepEqual(a.calls, [false]);
  a = mk();
  await solveWithPolicy(input, { signal: new AbortController().signal, env: { SEARCH_MODE: 'always' }, deadlineAt: Date.now() + 13000, run: a.run });
  assert.deepEqual(a.calls, [true]);
});
test('policy: failed search retry falls back to the direct Uncertain answer', async () => {
  const run = async (i, c) => { if (c.search) throw new Error('boom'); return { answer: 'UNCERTAIN', explanation: '' }; };
  const r = await solveWithPolicy(input, { signal: new AbortController().signal, env: {}, deadlineAt: Date.now() + 13000, run });
  assert.equal(r.answer, 'UNCERTAIN');
});

test('15 s budget: a search that runs past the server budget -> 504 well before 15 s, and the AI call is aborted', async () => {
  let aborted = false;
  const srv = createServer({ env: { PORT: '0', REQUEST_TIMEOUT_MS: '700', OPENAI_API_KEY: 'k', SEARCH_MODE: 'always' },
    callModel: (i, { signal, deadlineAt }) => new Promise((_, rej) => { assert.ok(deadlineAt - Date.now() <= 700); signal.addEventListener('abort', () => { aborted = true; rej(new Error('x')); }); }) });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const t0 = Date.now();
  const r = await fetch('http://127.0.0.1:' + srv.address().port + '/solve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  const dt = Date.now() - t0;
  srv.closeAllConnections?.(); await new Promise((r2) => srv.close(r2));
  assert.equal(r.status, 504); assert.ok(dt >= 650 && dt < 1500, 'took ' + dt); assert.equal(aborted, true);
});
