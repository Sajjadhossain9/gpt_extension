// Question lifecycle: one request per question, 15 s deadline, stale-answer protection.
// Pure logic (no chrome.* / DOM) so it can be tested with a fake clock.
export const DEADLINE_MS = 15000;

export class QuizSession {
  constructor({ solve, emit, now = () => Date.now(), setTimer = (f, ms) => setTimeout(f, ms),
                clearTimer = (h) => clearTimeout(h), deadlineMs = DEADLINE_MS }) {
    Object.assign(this, { solve, emit, now, setTimer, clearTimer, deadlineMs });
    this.gen = 0;            // bumps on every question change; guards all async work
    this.fp = null;          // fingerprint of the question currently being handled
    this.awaiting = false;   // begin() was called, question text not received yet
    this.ac = null;
    this.timer = null;
    this.q = null;
    this.state = { status: 'idle', gen: 0 };
    this.stats = { requests: 0, aborted: 0, discardedStale: 0, discardedLate: 0 };
  }

  _set(p) { this.state = { gen: this.gen, ...p }; this.emit(this.state); }
  _cancel() {
    if (this.ac) { this.ac.abort(); this.ac = null; this.stats.aborted++; }
    if (this.timer != null) { this.clearTimer(this.timer); this.timer = null; }
  }
  _summary() { return this.q ? { text: this.q.question, choices: this.q.choices } : null; }
  _base() { return { detectedAt: this.detectedAt, deadlineAt: this.deadlineAt, question: this._summary() }; }

  start() { this._cancel(); this.gen++; this.fp = null; this.awaiting = false; this.q = null; this._set({ status: 'waiting' }); }
  stop()  { this._cancel(); this.gen++; this.fp = null; this.awaiting = false; this.q = null; this._set({ status: 'idle' }); }
  none()  { this.start(); }

  // The page's question just changed: clear old answer, show "Solving…", start the clock.
  begin(detectedAt = this.now()) {
    this._cancel();
    const gen = ++this.gen;
    this.fp = null; this.q = null; this.awaiting = true;
    this.detectedAt = detectedAt;
    this.deadlineAt = detectedAt + this.deadlineMs;
    this._set({ status: 'solving', ...this._base() });
    const remaining = this.deadlineAt - this.now();
    if (remaining <= 0) this._timeout(gen);
    else this.timer = this.setTimer(() => this._timeout(gen), remaining);
  }

  _timeout(gen) {
    if (gen !== this.gen || this.state.status !== 'solving') return;
    this.timer = null;
    if (this.ac) { this.ac.abort(); this.ac = null; this.stats.aborted++; }
    this._set({ status: 'timeout', ...this._base(), resolvedAt: this.now() });
  }

  image(m) {
    if (!this.awaiting && m.fingerprint === this.fp) return;
    this._cancel(); this.gen++; this.fp = m.fingerprint; this.awaiting = false; this.q = null;
    this._set({ status: 'image' });
  }

  async question(m) {
    if (!this.awaiting && m.fingerprint === this.fp) return;        // same question: process once
    if (!this.awaiting) this.begin(m.detectedAt ?? this.now());
    this.awaiting = false;
    this.fp = m.fingerprint;
    this.q = m;
    if (this.state.status !== 'solving') return;                    // deadline already passed
    const gen = this.gen;
    const ac = new AbortController();
    this.ac = ac;
    this.stats.requests++;
    this._set({ status: 'solving', ...this._base() });
    let res;
    try {
      res = await this.solve(m, ac.signal);
    } catch (err) {
      if (gen !== this.gen || this.state.status !== 'solving') { this.stats.discardedStale++; return; }
      if (this.timer != null) { this.clearTimer(this.timer); this.timer = null; }
      this.ac = null;
      if (err && err.deadline) { this._set({ status: 'timeout', ...this._base(), resolvedAt: this.now() }); return; }  // backend hit its time budget
      this._set({ status: 'error', message: String((err && err.message) || err), ...this._base() });
      return;
    }
    if (gen !== this.gen) { this.stats.discardedStale++; return; }  // question changed meanwhile
    if (this.state.status !== 'solving' || this.now() >= this.deadlineAt) { this.stats.discardedLate++; return; }
    if (this.timer != null) { this.clearTimer(this.timer); this.timer = null; }
    this.ac = null;
    const resolvedAt = this.now();
    const explanation = (res && typeof res.explanation === 'string') ? res.explanation : '';
    const searched = !!(res && res.searched);
    const sources = Array.isArray(res && res.sources) ? res.sources.slice(0, 3) : [];
    if (res && res.answer === 'UNCERTAIN') {
      this._set({ status: 'uncertain', explanation, searched, sources, ...this._base(), resolvedAt, elapsedMs: resolvedAt - this.detectedAt });
      return;
    }
    const choice = res && m.choices.find((c) => c.label === res.answer);
    if (!choice) {
      this._set({ status: 'error', message: 'Model returned an option that does not exist on this question.', ...this._base() });
      return;
    }
    this._set({ status: 'answered', answer: { label: choice.label, text: choice.text }, explanation, searched, sources,
                ...this._base(), resolvedAt, elapsedMs: resolvedAt - this.detectedAt });
  }
}
