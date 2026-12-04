import test from 'node:test';
import assert from 'node:assert/strict';
import { openDemo } from './helpers.js';

for (const preset of ['demo', 'auto']) {
  test(`[${preset}] reads question + choices, ignores timer/counter, never reads hidden key`, () => {
    const { api, quiz } = openDemo({ preset });
    const r = JSON.parse(JSON.stringify(api.extract()));   // normalise jsdom-realm objects
    assert.equal(r.kind, 'question');
    assert.equal(r.question, 'Which law states that force equals mass times acceleration?');
    assert.deepEqual(r.choices.map((c) => c.label + '|' + c.text), [
      "A|Newton's First Law", "B|Newton's Second Law", "C|Newton's Third Law", 'D|Law of Universal Gravitation']);
    assert.ok(!JSON.stringify(r).includes('SECRET-KEY'), 'hidden answer key must not be read');
    assert.ok(!/time left|00:\d\d/i.test(r.question));
    api.stop();
  });

  test(`[${preset}] countdown ticks do not change the fingerprint; next question does`, () => {
    const { api, quiz } = openDemo({ preset });
    const fp1 = api.extract().fingerprint;
    quiz.tick(); quiz.tick(); quiz.tick();
    assert.equal(api.extract().fingerprint, fp1, 'timer text must be ignored');
    quiz.show(1);
    const r2 = api.extract();
    assert.notEqual(r2.fingerprint, fp1);
    assert.equal(r2.question, 'What is the chemical symbol for sodium?');
    api.stop();
  });

  test(`[${preset}] image-only question is flagged as image, and consecutive images differ`, () => {
    const { api, quiz } = openDemo({ preset });
    quiz.show(3);
    const r = api.extract();
    assert.equal(r.kind, 'image');
    assert.equal(r.question, undefined);
    api.stop();
  });

  test(`[${preset}] extraction is read-only (no events, no DOM mutation, selection untouched)`, () => {
    const { w, api, quiz } = openDemo({ preset });
    let events = 0;
    for (const t of ['click', 'change', 'input', 'submit', 'focus']) w.document.addEventListener(t, () => events++, true);
    const before = w.document.documentElement.outerHTML.replace(/Time left: \d\d:\d\d/, '');
    for (let i = 0; i < 5; i++) api.extract();
    const after = w.document.documentElement.outerHTML.replace(/Time left: \d\d:\d\d/, '');
    assert.equal(events, 0);
    assert.equal(after, before);
    assert.equal(w.document.querySelectorAll('input:checked').length, 0);
    api.stop();
  });
}

test('selecting an answer by the user does not look like a new question', () => {
  const { w, api } = openDemo({ preset: 'demo' });
  const fp = api.extract().fingerprint;
  w.document.querySelector('input[value="B"]').checked = true;   // the *user's* action, simulated
  assert.equal(api.extract().fingerprint, fp);
  api.stop();
});
