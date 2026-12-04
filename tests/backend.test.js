import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, validateRequest, normalizeModelOutput } from '../backend/server.js';

const body = { question: 'Pick B', choices: [{ label: 'A', text: 'x' }, { label: 'B', text: 'y' }, { label: 'C', text: 'z' }] };
const EXT = 'chrome-extension://' + 'a'.repeat(32);

async function withServer(callModel, fn, env = {}) {
  const srv = createServer({ callModel, env: { PORT: '0', ...env } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + srv.address().port;
  try { await fn(base); } finally { srv.closeAllConnections?.(); await new Promise((r) => srv.close(r)); }
}
const post = (base, b, headers = {}) => fetch(base + '/solve', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(b) });

test('valid answer is verified and returned with page text for the option', async () => {
  await withServer(async () => ({ answer: 'b', explanation: 'Because.\nok' }), async (base) => {
    const r = await post(base, body, { Origin: EXT });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('access-control-allow-origin'), EXT);
    assert.deepEqual(await r.json(), { answer: 'B', answerText: 'y', explanation: 'Because. ok', searched: false, sources: [] });
  });
});
test('model returning a non-existent option -> 502', async () => {
  await withServer(async () => ({ answer: 'E', explanation: '' }), async (base) => assert.equal((await post(base, body)).status, 502));
});
test('UNCERTAIN passes through', async () => {
  await withServer(async () => ({ answer: 'UNCERTAIN', explanation: 'no passage' }), async (base) => assert.equal((await (await post(base, body)).json()).answer, 'UNCERTAIN'));
});
test('only question + choices are forwarded to the model (extra fields stripped)', async () => {
  let seen;
  await withServer(async (input) => { seen = input; return { answer: 'A', explanation: '' }; }, async (base) => {
    await post(base, { ...body, url: 'https://secret', cookies: 'x', choices: body.choices.map((c) => ({ ...c, extra: 1 })) });
  });
  assert.deepEqual(Object.keys(seen).sort(), ['choices', 'question']);
  assert.deepEqual(Object.keys(seen.choices[0]).sort(), ['label', 'text']);
});
test('rejects bad input, foreign origins, wrong content type', async () => {
  await withServer(async () => ({ answer: 'A', explanation: '' }), async (base) => {
    assert.equal((await post(base, { question: '', choices: [] })).status, 400);
    assert.equal((await post(base, body, { Origin: 'https://evil.example' })).status, 403);
    const r = await fetch(base + '/solve', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) });
    assert.equal(r.status, 415);
  });
});
test('client abort cancels the model call (no work for stale questions)', async () => {
  let aborted = false; let started;
  const startedP = new Promise((r) => { started = r; });
  await withServer((input, { signal }) => new Promise((_, rej) => { started(); signal.addEventListener('abort', () => { aborted = true; rej(new Error('x')); }); }), async (base) => {
    const ac = new AbortController();
    const p = post(base, body).catch(() => {});
    void p;
    const p2 = fetch(base + '/solve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal }).catch(() => {});
    await startedP; await new Promise((r) => setTimeout(r, 50)); ac.abort(); await p2;
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(aborted, true);
  }, { REQUEST_TIMEOUT_MS: '600' });
});
test('server-side timeout -> 504', async () => {
  await withServer((i, { signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(new Error('x')))), async (base) => {
    assert.equal((await post(base, body)).status, 504);
  }, { REQUEST_TIMEOUT_MS: '100' });
});
test('health never exposes the key', async () => {
  await withServer(async () => ({}), async (base) => {
    const t = await (await fetch(base + '/health')).text();
    assert.ok(!t.includes('sk-secret'));
    assert.equal(JSON.parse(t).hasKey, true);
  }, { OPENAI_API_KEY: 'sk-secret' });
});
test('unit: validate / normalize', () => {
  assert.throws(() => validateRequest({ question: 'q', choices: [{ label: 'A', text: 'x' }, { label: 'A', text: 'y' }] }));
  assert.throws(() => normalizeModelOutput({ answer: 'Z' }, body.choices));
});
