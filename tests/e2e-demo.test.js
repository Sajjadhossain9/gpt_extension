// Demo verification: real content.js watching the real demo quiz (DOM replaced in place, no reload),
// feeding the real QuizSession with real timers. Only the AI call is replaced by a delayed fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDemo, sleep } from './helpers.js';
import { QuizSession } from '../extension/lib/session.js';

const ANSWERS = { 0: 'B', 1: 'C', 2: 'C', 4: 'B' };
const indexOfQuestion = (text) => ['Which law', 'chemical symbol', '12', '', 'Red Planet', 'passage'].findIndex((k, i) => i !== 3 && text.includes(k));

test('auto-advancing quiz: detection, elapsed time, stale-answer handling', async () => {
  const records = [];                      // every state shown in the sidebar + what the page showed at that moment
  let w, quiz;
  const delays = { 0: 100, 1: 1600, 2: 100, 4: 100, 5: 100 };   // Q2 is slower than the 1 s question interval
  const session = new QuizSession({
    deadlineMs: 3000,
    emit: (s) => records.push({ s, pageQ: quiz ? quiz.questionText : '', at: Date.now(), pageIdx: quiz ? quiz.index : -1 }),
    solve: (q, signal) => new Promise((resolve, reject) => {
      const i = indexOfQuestion(q.question);
      const t = setTimeout(() => resolve(i === 5 ? { answer: 'UNCERTAIN', explanation: 'no passage' } : { answer: ANSWERS[i], explanation: 'e' + i }), delays[i] ?? 100);
      signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); });
    })
  });
  session.start();
  const sink = (m) => {
    if (m.type === 'mcq:changed') session.begin(m.detectedAt);
    else if (m.type === 'mcq:question') session.question(m);
    else if (m.type === 'mcq:image') session.image(m);
    else if (m.type === 'mcq:none') session.none();
  };
  const started = Date.now();
  ({ w, quiz } = openDemo({ query: '?interval=1', sink }));
  await sleep(6800);                       // ~6 questions at 1 s each
  w.__mcqSidebar.stop();

  const states = records.map((r) => r.s);
  const answered = records.filter((r) => r.s.status === 'answered');

  // 1. Detection: each question reached the sidebar, including the one that replaced the DOM without reload
  const seen = new Set(states.filter((s) => s.question).map((s) => s.question.text));
  assert.ok(seen.has('Which law states that force equals mass times acceleration?'), 'Q1 detected');
  assert.ok(seen.has('What is the chemical symbol for sodium?'), 'Q2 detected after in-page replacement');
  assert.ok(seen.has('Which planet is known as the Red Planet?'), 'Q5 detected');
  assert.ok(states.some((s) => s.status === 'image'), 'image question shown as unsupported');

  // 2. Stale handling: an answer is never displayed under a different question than the one on the page
  for (const r of answered) assert.equal(r.s.question.text, r.pageQ, 'answer must match the visible question');
  assert.ok(!answered.some((r) => r.s.question.text.includes('sodium')), 'slow Q2 answer (1.6 s > 1 s interval) must be discarded');
  assert.ok(session.stats.discardedStale + session.stats.aborted >= 1);

  // 3. Each answered state starts from "Solving…" (old answer cleared before new one)
  for (let i = 1; i < states.length; i++) {
    if (states[i].status === 'answered') {
      const prev = states.slice(0, i).reverse().find((s) => s.gen === states[i].gen);
      assert.ok(prev && prev.status === 'solving', 'Solving… precedes every answer');
    }
  }
  // Right after a page change the previous answer must be gone
  for (let i = 1; i < states.length; i++) if (states[i - 1].status === 'answered' && states[i].gen !== states[i - 1].gen) assert.notEqual(states[i].status, 'answered');

  // 4. Elapsed time: measured from detection, within deadline, and >= the fake AI latency
  assert.ok(answered.length >= 3, 'at least Q1, Q3, Q5 answered; got ' + answered.length);
  for (const r of answered) {
    assert.ok(r.s.elapsedMs >= 95, 'elapsed >= solver delay: ' + r.s.elapsedMs);
    assert.ok(r.s.elapsedMs < 1500, 'elapsed well under deadline: ' + r.s.elapsedMs);
  }
  const q1 = answered.find((r) => r.s.question.text.startsWith('Which law'));
  assert.equal(q1.s.answer.label, 'B');
  assert.ok(states.some((s) => s.status === 'uncertain'), 'passage question -> Uncertain');
  console.log('  e2e: states =', states.map((s) => s.status).join(' > '));
  console.log('  e2e: elapsed ms of answers =', answered.map((r) => r.s.elapsedMs).join(', '), '| stats', JSON.stringify(session.stats), '| wall', Date.now() - started, 'ms');
});

test('deadline: no answer within the deadline -> timeout message, late answer never shown', async () => {
  const records = [];
  let quiz;
  const session = new QuizSession({
    deadlineMs: 1500,
    emit: (s) => records.push({ s, at: Date.now() }),
    solve: (q, signal) => new Promise((resolve) => setTimeout(() => resolve({ answer: 'B', explanation: 'late' }), 3000)) // ignores abort on purpose
  });
  session.start();
  const sink = (m) => { if (m.type === 'mcq:changed') session.begin(m.detectedAt); else if (m.type === 'mcq:question') session.question(m); };
  const t0 = Date.now();
  const o = openDemo({ query: '?auto=0', sink }); quiz = o.quiz;
  await sleep(4000);                        // past the late response at ~3 s
  o.api.stop();
  const timeout = records.find((r) => r.s.status === 'timeout');
  assert.ok(timeout, 'timeout state reached');
  const waited = timeout.at - t0;
  assert.ok(waited >= 1450 && waited < 2300, 'timeout fired ~1.5 s after detection (got ' + waited + ' ms)');
  assert.ok(!records.some((r) => r.s.status === 'answered'), 'late answer must never be displayed');
  assert.equal(records[records.length - 1].s.status, 'timeout');
  assert.equal(session.stats.discardedLate, 1);
  console.log('  e2e: timeout after', waited, 'ms (deadline 1500 ms); late answer discarded');
});
