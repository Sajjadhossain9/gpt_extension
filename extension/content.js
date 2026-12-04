// MCQ Sidebar content script. STRICTLY READ-ONLY: it never clicks, selects, submits,
// navigates, or dispatches events. It only reads visible text and watches for DOM changes.
// Hidden elements (display:none, visibility:hidden, [hidden], aria-hidden, input[type=hidden])
// are never read, so hidden answer keys are never seen.
(() => {
  'use strict';
  const g = globalThis;
  if (g.__mcqSidebar && typeof g.__mcqSidebar.stop === 'function') {
    try { g.__mcqSidebar.stop(); } catch (e) { /* ignore */ }
  }

  const DEFAULTS = {
    containerSelector: '', questionSelector: '', choiceSelector: '', choiceTextSelector: '',
    ignoreSelectors: ['[data-timer]', '[role="timer"]', '.timer', '.countdown', '#timer', '#countdown'],
    debounceMs: 150, pollMs: 1000, maxQuestionChars: 4000, maxChoiceChars: 500, maxChoices: 10
  };
  const cfg = Object.assign({}, DEFAULTS, g.__MCQ_CONFIG || {});
  const LETTERS = 'ABCDEFGHIJ';

  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'CANVAS', 'AUDIO', 'VIDEO']);
  const CONTROL = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'NAV']);
  const BLOCK = new Set(['DIV', 'P', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SECTION', 'ARTICLE',
    'HEADER', 'FOOTER', 'MAIN', 'BLOCKQUOTE', 'PRE', 'TABLE', 'TR', 'FIELDSET', 'LEGEND', 'FIGURE', 'FIGCAPTION']);
  const JUNK = [
    /^\d{1,2}:\d{2}(:\d{2})?$/,
    /^(time\s*(left|remaining)|timer|remaining time|countdown)\b[^\n]{0,24}$/i,
    /^\d{1,3}\s*(s|sec|secs|seconds)\s*(left|remaining)?$/i,
    /^(question|q)\s*\d+(\s*(of|\/)\s*\d+)?\.?:?$/i,
    /^(submit|next|previous|prev|back|skip|finish|clear)( answer| question)?$/i
  ];

  // ---------- helpers ----------
  function safeMatches(el, sel) { try { return el.matches(sel); } catch (e) { return false; } }
  function matchesIgnore(el) { return (cfg.ignoreSelectors || []).some((s) => s && safeMatches(el, s)); }
  function qsa(sel, root) { try { return Array.from(root.querySelectorAll(sel)); } catch (e) { return []; } }

  function isHidden(el) {
    if (el.hidden) return true;
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return true;
    if (el.tagName === 'INPUT' && el.type === 'hidden') return true;
    const cs = g.getComputedStyle(el);
    return cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse';
  }
  function effectivelyHidden(el) {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) if (isHidden(n)) return true;
    return false;
  }
  function firstVisible(sel, root) { return qsa(sel, root).find((e) => !effectivelyHidden(e)) || null; }
  function visibleAll(sel, root) { return qsa(sel, root).filter((e) => !effectivelyHidden(e)); }

  function visibleText(root, opts) {
    opts = opts || {};
    let out = '';
    (function walk(n, isRoot) {
      if (n.nodeType === 3) { out += n.nodeValue; return; }
      if (n.nodeType !== 1) return;
      const tag = n.tagName.toUpperCase();
      if (!isRoot) {
        if (SKIP.has(tag)) return;
        if (opts.exclude && opts.exclude.has(n)) return;
        if (matchesIgnore(n)) return;
        if (opts.skipControls && CONTROL.has(tag)) return;
      }
      if (isHidden(n)) return;
      if (tag === 'IMG') { const alt = (n.getAttribute('alt') || '').trim(); if (alt) out += ' ' + alt + ' '; return; }
      if (tag === 'BR') { out += '\n'; return; }
      const block = BLOCK.has(tag);
      if (block) out += '\n';
      for (let c = n.firstChild; c; c = c.nextSibling) walk(c, false);
      if (block) out += '\n';
    })(root, true);
    return out;
  }
  const normLines = (s) => s.replace(/\u00a0/g, ' ').split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).filter(Boolean);
  const oneLine = (s) => normLines(s).join(' ');
  const cleanQuestion = (s) => normLines(s).filter((l) => !JUNK.some((r) => r.test(l))).join('\n');
  const truncate = (s, n) => (s.length > n ? s.slice(0, n) : s);

  function imageKeys(el) {
    const keys = [];
    const nodes = (/^(IMG|SVG|CANVAS|PICTURE)$/i.test(el.tagName) ? [el] : []).concat(qsa('img,svg,canvas,picture', el));
    for (const n of nodes) {
      if (effectivelyHidden(n)) continue;
      const t = n.tagName.toLowerCase();
      keys.push(t === 'img' ? (n.currentSrc || n.getAttribute('src') || 'img') : t + ':' + (n.outerHTML || '').slice(0, 300));
    }
    return keys;
  }

  // cyrb53 string hash
  function hash(str) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }

  // Strip "A." / "B)" / "1." markers only when EVERY choice has one.
  function stripMarkers(texts) {
    const re = /^\(?([A-Ja-j]|[1-9])\s*[.):]\s+/;
    return texts.every((t) => re.test(t)) ? texts.map((t) => t.replace(re, '')) : texts;
  }

  // raw: [{text, imgs:[...]}]; qText; qImgs:[...]  ->  {kind, ...} | null (not ready / nothing there)
  function assemble(qText, qImgs, raw) {
    if (raw.length < 2) return null;
    const texts = stripMarkers(raw.map((c) => c.text));
    const choices = raw.map((c, i) => ({ text: truncate(texts[i], cfg.maxChoiceChars), imgs: c.imgs }));
    const emptyNoImg = choices.some((c) => !c.text && !c.imgs.length);
    if (emptyNoImg) return null; // still rendering
    const imgKey = hash(qImgs.join('|') + '||' + choices.map((c) => c.imgs.join('|')).join('||'));
    const qEmpty = qText.length < 2;
    const choiceImgOnly = choices.some((c) => !c.text && c.imgs.length);
    const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ');
    const fp = hash(norm(qText) + '\n' + choices.map((c) => norm(c.text)).join('\n') + '\n' + imgKey);
    if ((qEmpty && qImgs.length) || choiceImgOnly) return { kind: 'image', fingerprint: fp };
    if (qEmpty) return null;
    return {
      kind: 'question', fingerprint: fp, question: truncate(qText, cfg.maxQuestionChars),
      choices: choices.slice(0, cfg.maxChoices).map((c, i) => ({ label: LETTERS[i], text: c.text }))
    };
  }

  // ---------- configured selectors ----------
  function extractConfigured() {
    const base = cfg.containerSelector ? firstVisible(cfg.containerSelector, document) : document;
    if (!base) return null;
    const qEl = firstVisible(cfg.questionSelector, base);
    if (!qEl) return null;
    let choiceEls = visibleAll(cfg.choiceSelector, base);
    if (!cfg.containerSelector) { // nearest ancestor of the question that holds >= 2 choices
      for (let a = qEl.parentElement; a; a = a.parentElement) {
        const c = visibleAll(cfg.choiceSelector, a);
        if (c.length >= 2) { choiceEls = c; break; }
      }
    }
    const raw = choiceEls.map((el) => {
      const tEl = cfg.choiceTextSelector ? (firstVisible(cfg.choiceTextSelector, el) || el) : el;
      return { text: oneLine(visibleText(tEl)), imgs: imageKeys(el) };
    });
    return assemble(cleanQuestion(visibleText(qEl)), imageKeys(qEl), raw);
  }

  // ---------- auto-detect (radio inputs / ARIA radios & options) ----------
  function commonAncestor(els) {
    let a = els[0].parentElement;
    while (a && !els.every((e) => a.contains(e))) a = a.parentElement;
    return a || document.body;
  }
  function inViewport(el) {
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return null;
    return r.bottom > 0 && r.top < (g.innerHeight || document.documentElement.clientHeight);
  }
  function findGroups() {
    const groups = new Map();
    const seen = new Set();
    const add = (key, unit) => { if (!unit || seen.has(unit) || effectivelyHidden(unit)) return; seen.add(unit); (groups.get(key) || groups.set(key, []).get(key)).push(unit); };
    document.querySelectorAll('input[type="radio"]').forEach((inp) => {
      const unit = (inp.labels && inp.labels[0]) || inp.closest('label') || inp.parentElement;
      const key = inp.name ? 'n:' + inp.name + ':' + (inp.form ? Array.from(document.forms).indexOf(inp.form) : -1) : inp.parentElement && inp.parentElement.parentElement;
      add(key, unit);
    });
    document.querySelectorAll('[role="radio"]').forEach((el) => add(el.closest('[role="radiogroup"]') || el.parentElement, el));
    document.querySelectorAll('[role="option"]').forEach((el) => add(el.closest('[role="listbox"]') || el.parentElement, el));
    return Array.from(groups.values()).filter((u) => u.length >= 2 && u.length <= cfg.maxChoices);
  }
  function extractAuto() {
    const groups = findGroups();
    if (!groups.length) return null;
    const units = groups.find((u) => u.some((x) => inViewport(x) === true)) || groups[0];
    const exclude = new Set(units);
    const lca = commonAncestor(units);
    let qEl = null, qText = '';
    const fs = lca.closest && lca.closest('fieldset');
    const legend = fs && fs.querySelector('legend');
    if (legend && !effectivelyHidden(legend)) { qText = cleanQuestion(visibleText(legend)); qEl = legend; }
    if (!qText) {
      const grp = lca.closest && lca.closest('[role="radiogroup"],[role="listbox"]');
      const ids = grp && (grp.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
      if (ids && ids.length) {
        const els = ids.map((id) => document.getElementById(id)).filter((e) => e && !effectivelyHidden(e));
        qText = cleanQuestion(els.map((e) => visibleText(e)).join('\n')); qEl = els[0] || null;
      }
    }
    if (!qText) {
      let a = lca;
      for (let i = 0; i < 6 && a && a !== document.body && a !== document.documentElement; i++, a = a.parentElement) {
        qText = cleanQuestion(visibleText(a, { exclude, skipControls: true }));
        qEl = a;
        if (qText.length >= 8) break;
      }
    }
    // Images: only count those inside the question area / choices
    const qImgs = qEl ? imageKeys(qEl).filter((k) => !units.some((u) => imageKeys(u).includes(k))) : [];
    const raw = units.map((u) => ({ text: oneLine(visibleText(u)), imgs: imageKeys(u) }));
    return assemble(qText, qImgs, raw);
  }

  const extract = () => (cfg.questionSelector && cfg.choiceSelector ? extractConfigured() : extractAuto());

  // ---------- change detection & reporting ----------
  let stopped = false, observer = null, pollId = null, timer = null;
  let sentFp = 'none-initial', candFp = null, candSince = 0, changedSent = false;
  const sink = g.__MCQ_SINK || ((msg) => {
    try {
      const p = g.chrome.runtime.sendMessage(msg);
      if (p && p.catch) p.catch((e) => { if (/Receiving end|context invalidated/i.test(String((e && e.message) || e))) stop(); });
    } catch (e) { stop(); }
  });

  function check() {
    if (stopped) return;
    let r = null;
    try { r = extract(); } catch (e) { r = null; }
    const fp = r ? r.fingerprint : 'none';
    if (fp === sentFp) {
      if (changedSent && r) { changedSent = false; candFp = null; report(r, Date.now()); } // blip reverted
      else candFp = null;
      return;
    }
    if (fp !== candFp) {                      // first sight of something new: notify immediately
      candFp = fp; candSince = Date.now(); changedSent = true;
      if (fp !== 'none') sink({ type: 'mcq:changed', detectedAt: candSince });
      schedule();                              // confirm it is stable on the next pass
      return;
    }
    sentFp = fp; candFp = null; changedSent = false; // stable: report once
    report(r, candSince);
  }
  function report(r, detectedAt) {
    if (!r) sink({ type: 'mcq:none' });
    else if (r.kind === 'image') sink({ type: 'mcq:image', fingerprint: r.fingerprint, detectedAt });
    else sink({ type: 'mcq:question', fingerprint: r.fingerprint, detectedAt, question: r.question, choices: r.choices });
  }
  function schedule() { if (timer || stopped) return; timer = setTimeout(() => { timer = null; check(); }, cfg.debounceMs); }
  function stop() {
    stopped = true;
    if (observer) observer.disconnect();
    if (pollId) clearInterval(pollId);
    if (timer) clearTimeout(timer);
    observer = null; pollId = null; timer = null;
  }

  g.__mcqSidebar = { extract, stop, config: cfg };
  if (sink) {
    observer = new MutationObserver(schedule);
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true });
    pollId = setInterval(schedule, cfg.pollMs);
    schedule();
  }
})();
