import test from 'node:test';
import assert from 'node:assert/strict';
import { QuizSession } from '../extension/lib/session.js';

// Fake clock + controllable solver
function harness(deadlineMs = 15000) {
  let t = 1_000_000; const timers = new Map(); let id = 0;
  const clock = {
    now: () => t,
    setTimer: (f, ms) => { timers.set(++id, { f, at: t + ms }); return id; },
    clearTimer: (h) => timers.delete(h),
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const next = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        t = next[1].at; timers.delete(next[0]); next[1].f();
      }
      t = end;
    }
  };
  const states = []; const calls = [];
  const solve = (q, signal) => new Promise((resolve, reject) => {
    const call = { q, signal, resolve, reject, aborted: false };
    signal.addEventListener('abort', () => { call.aborted = true; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
    calls.push(call);
  });
  const s = new QuizSession({ solve, emit: (x) => states.push(x), deadlineMs, ...clock });
  return { s, clock, states, calls, last: () => states[states.length - 1] };
}
const Q = (fp, text = 'Q ' + fp) => ({ fingerprint: fp, question: text, choices: [{ label: 'A', text: 'one' }, { label: 'B', text: 'two' }, { label: 'C', text: 'three' }] });
const flush = () => new Promise((r) => setImmediate(r));

test('shows Solving… immediately on change, then the answer; elapsed time recorded', async () => {
  const h = harness(); h.s.start();
  h.s.begin(h.clock.now());
  assert.equal(h.last().status, 'solving');
  h.s.question({ ...Q('a'), detectedAt: h.clock.now() });
  h.clock.advance(3200);
  h.calls[0].resolve({ answer: 'B', explanation: 'because' });
  await flush();
  assert.equal(h.last().status, 'answered');
  assert.deepEqual(h.last().answer, { label: 'B', text: 'two' });
  assert.equal(h.last().elapsedMs, 3200);
});

test('same fingerprint is processed once', async () => {
  const h = harness(); h.s.start();
  h.s.question({ ...Q('a'), detectedAt: h.clock.now() });
  h.s.question({ ...Q('a'), detectedAt: h.clock.now() });
  assert.equal(h.calls.length, 1);
});

test('new question clears old answer immediately, aborts the pending request, discards its late response', async () => {
  const h = harness(); h.s.start();
  h.s.question({ ...Q('a'), detectedAt: h.clock.now() });
  h.clock.advance(1000);
  h.s.begin(h.clock.now());                                  // question changed
  assert.equal(h.last().status, 'solving');
  assert.equal(h.last().answer, undefined);
  assert.equal(h.calls[0].aborted, true);
  h.calls[0].resolve({ answer: 'A', explanation: 'stale' }); // late response for old question
  await flush();
  assert.equal(h.states.filter((s) => s.status === 'answered').length, 0);
  h.s.question({ ...Q('b'), detectedAt: h.clock.now() });
  h.calls[1].resolve({ answer: 'C', explanation: 'ok' });
  await flush();
  assert.equal(h.last().answer.label, 'C');
  assert.equal(h.last().question.text, 'Q b');
});

test('response from a solver that ignores abort is still discarded by the generation check', async () => {
  const h = harness(); h.s.start();
  h.s.question({ ...Q('a'), detectedAt: h.clock.now() });
  const old = h.calls[0];
  h.s.begin(h.clock.now());
  h.s.question({ ...Q('b'), detectedAt: h.clock.now() });
  old.resolve({ answer: 'A', explanation: 'stale' });   // resolves even though aborted
  await flush();
  assert.notEqual(h.last().status, 'answered');
  assert.equal(h.s.stats.discardedStale >= 1, true);
});

test('15 s deadline: timeout message, request aborted, late answer never shown', async () => {
  const h = harness(); h.s.start();
  h.s.begin(h.clock.now());
  h.s.question({ ...Q('a'), detectedAt: h.clock.now() - 0 });
  h.clock.advance(14999);
  assert.equal(h.last().status, 'solving');
  h.clock.advance(1);
  assert.equal(h.last().status, 'timeout');
  assert.equal(h.calls[0].aborted, true);
  h.calls[0].resolve({ answer: 'A', explanation: 'too late' });
  await flush();
  assert.equal(h.last().status, 'timeout');
  assert.equal(h.states.some((s) => s.status === 'answered'), false);
});

test('deadline counts from detection, not from when the question text arrives', async () => {
  const h = harness(); h.s.start();
  const t0 = h.clock.now();
  h.s.begin(t0);
  h.clock.advance(14000);
  h.s.question({ ...Q('a'), detectedAt: t0 });
  h.clock.advance(1000);
  assert.equal(h.last().status, 'timeout');
});

test('Uncertain from the model is shown as Uncertain', async () => {
  const h = harness(); h.s.start();
  h.s.question({ ...Q('a'), detectedAt: h.clock.now() });
  h.calls[0].resolve({ answer: 'UNCERTAIN', explanation: 'missing passage' });
  await flush();
  assert.equal(h.last().status, 'uncertain');
});

test('option that does not exist on the question is rejected', async () => {
  const h = harness(); h.s.start();
  h.s.question({ ...Q('a'), detectedAt: h.clock.now() });
  h.calls[0].resolve({ answer: 'D', explanation: 'x' });
  await flush();
  assert.equal(h.last().status, 'error');
});

test('image question and none() cancel pending work', async () => {
  const h = harness(); h.s.start();
  h.s.question({ ...Q('a'), detectedAt: h.clock.now() });
  h.s.begin(h.clock.now()); h.s.image({ fingerprint: 'img1' });
  assert.equal(h.last().status, 'image');
  assert.equal(h.calls[0].aborted, true);
  h.s.question({ ...Q('c'), detectedAt: h.clock.now() });
  h.s.none();
  assert.equal(h.last().status, 'waiting');
  assert.equal(h.calls[1].aborted, true);
});

test('backend deadline error is shown as the standard timeout message; sources pass through', async () => {
  const h = harness(); h.s.start();
  h.s.question({ ...Q('a'), detectedAt: h.clock.now() });
  h.calls[0].reject(Object.assign(new Error('x'), { deadline: true }));
  await flush();
  assert.equal(h.last().status, 'timeout');
  const h2 = harness(); h2.s.start();
  h2.s.question({ ...Q('a'), detectedAt: h2.clock.now() });
  h2.calls[0].resolve({ answer: 'A', explanation: 'e', searched: true, sources: [{ title: 't', url: 'https://x.example' }] });
  await flush();
  assert.equal(h2.last().searched, true);
  assert.equal(h2.last().sources.length, 1);
});
