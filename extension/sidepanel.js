import { QuizSession, DEADLINE_MS } from './lib/session.js';
import { PRESETS, CUSTOM_TEMPLATE } from './lib/defaults.js';

const BACKEND = 'http://127.0.0.1:8787';
const $ = (id) => document.getElementById(id);
let monitoring = null;      // { tabId, title, origin }
let state = { status: 'idle' };

// ---------- solving (only question + choices leave the browser, to the local backend) ----------
async function solve(q, signal) {
  const res = await fetch(BACKEND + '/solve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: q.question, choices: q.choices.map(({ label, text }) => ({ label, text })) }),
    signal
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 504) throw Object.assign(new Error(data.error || 'Timed out'), { deadline: true });
  if (!res.ok) throw new Error(data.error || 'Backend error (HTTP ' + res.status + ')');
  return data;
}
const session = new QuizSession({ solve, emit: render });

// ---------- rendering ----------
function render(s) {
  state = s;
  $('card').dataset.status = s.status;
  let main = '', sub = '';
  switch (s.status) {
    case 'idle': main = 'Not monitoring'; sub = 'Open your quiz tab, then click Start Monitoring.'; break;
    case 'waiting': main = 'Waiting for a question…'; sub = 'Nothing is shown on the quiz tab yet.'; break;
    case 'solving': main = 'Solving…'; break;
    case 'answered': main = s.answer.label + '. ' + s.answer.text; sub = s.explanation || ''; break;
    case 'uncertain': main = 'Uncertain'; sub = s.explanation || 'Not enough information to answer reliably.'; break;
    case 'timeout': main = 'No answer within ' + DEADLINE_MS / 1000 + ' seconds.'; break;
    case 'image': main = 'Image question requires support'; break;
    case 'error': main = 'Error'; sub = s.message || ''; break;
  }
  $('main').textContent = main;
  $('sub').textContent = sub;
  const src = $('sources');
  src.textContent = '';
  for (const x of (s.status === 'answered' || s.status === 'uncertain') && s.sources ? s.sources : []) {
    if (!/^https?:\/\//i.test(x.url)) continue;
    const a = document.createElement('a');
    a.href = x.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.textContent = x.title || new URL(x.url).hostname;
    src.appendChild(a);
  }
  $('previewText').textContent = s.question
    ? s.question.text + '\n\n' + s.question.choices.map((c) => c.label + '. ' + c.text).join('\n')
    : '(nothing yet)';
  updateMeta();
}
function updateMeta() {
  const s = state;
  let meta = '';
  if (s.status === 'solving') {
    const el = Math.max(0, Date.now() - s.detectedAt);
    meta = (el / 1000).toFixed(1) + ' s / ' + DEADLINE_MS / 1000 + ' s';
    $('barfill').style.width = Math.min(100, (el / DEADLINE_MS) * 100) + '%';
  } else if (s.elapsedMs != null) meta = 'Solved in ' + (s.elapsedMs / 1000).toFixed(1) + ' s' + (s.searched ? ' \u00b7 used web search' : '');
  $('meta').textContent = meta;
}
setInterval(updateMeta, 100);

// ---------- settings ----------
async function loadSettings() {
  const sel = $('preset');
  for (const [k, v] of Object.entries(PRESETS)) sel.add(new Option(v.label, k));
  const saved = await chrome.storage.local.get({ preset: 'auto', custom: CUSTOM_TEMPLATE });
  sel.value = PRESETS[saved.preset] ? saved.preset : 'auto';
  $('custom').value = saved.custom;
  $('customWrap').hidden = sel.value !== 'custom';
}
$('preset').addEventListener('change', () => { $('customWrap').hidden = $('preset').value !== 'custom'; });
$('save').addEventListener('click', async () => {
  await chrome.storage.local.set({ preset: $('preset').value, custom: $('custom').value });
  $('settingsMsg').textContent = 'Saved.';
  if (monitoring) { try { await inject(monitoring.tabId); $('settingsMsg').textContent = 'Saved and applied.'; } catch (e) { $('settingsMsg').textContent = String(e.message || e); } }
});
function currentConfig() {
  const p = $('preset').value;
  if (p === 'custom') return JSON.parse($('custom').value); // throws on bad JSON; caller shows message
  return PRESETS[p].config;
}

// ---------- monitoring ----------
async function inject(tabId) {
  const cfg = currentConfig();
  await chrome.scripting.executeScript({ target: { tabId }, func: (c) => { globalThis.__MCQ_CONFIG = c; }, args: [cfg] });
  await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
}
async function eject(tabId) {
  try { await chrome.scripting.executeScript({ target: { tabId }, func: () => { globalThis.__mcqSidebar && globalThis.__mcqSidebar.stop(); } }); } catch (e) { /* tab gone */ }
}

async function startMonitoring() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^https?:/i.test(tab.url || '')) throw new Error('Switch to the quiz tab (an http/https page) and try again.');
  const origin = new URL(tab.url).origin;
  const pattern = origin + '/*';
  if (!(await chrome.permissions.contains({ origins: [pattern] }))) {
    const ok = await chrome.permissions.request({ origins: [pattern] });
    if (!ok) throw new Error('Permission to read ' + origin + ' was not granted.');
  }
  await inject(tab.id);
  monitoring = { tabId: tab.id, title: tab.title || origin, origin };
  session.start();
  $('toggle').textContent = 'Stop Monitoring';
  $('toggle').classList.add('stop');
  $('target').textContent = 'Monitoring: ' + monitoring.title + ' (' + origin + ')';
}
async function stopMonitoring() {
  if (monitoring) await eject(monitoring.tabId);
  monitoring = null;
  session.stop();
  $('toggle').textContent = 'Start Monitoring';
  $('toggle').classList.remove('stop');
  $('target').textContent = 'Not monitoring any tab.';
}
$('toggle').addEventListener('click', async () => {
  try { monitoring ? await stopMonitoring() : await startMonitoring(); }
  catch (e) { render({ status: 'error', message: String((e && e.message) || e) }); }
});

// Messages from the content script of the monitored tab only.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  sendResponse({ ok: true });
  if (!monitoring || !sender.tab || sender.tab.id !== monitoring.tabId || sender.frameId !== 0) return;
  switch (msg && msg.type) {
    case 'mcq:changed': session.begin(msg.detectedAt); break;
    case 'mcq:question': session.question(msg); break;
    case 'mcq:image': session.image(msg); break;
    case 'mcq:none': session.none(); break;
  }
});

// Full page reloads/navigations destroy the content script: re-inject on load complete.
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (!monitoring || tabId !== monitoring.tabId || info.status !== 'complete') return;
  try { session.start(); await inject(tabId); }
  catch (e) { render({ status: 'error', message: 'Lost access to the tab: ' + (e.message || e) }); }
});
chrome.tabs.onRemoved.addListener((tabId) => { if (monitoring && tabId === monitoring.tabId) stopMonitoring(); });

// ---------- backend health ----------
async function checkBackend() {
  const pill = $('backend');
  try {
    const h = await (await fetch(BACKEND + '/health')).json();
    pill.className = 'pill ' + (h.mock || h.hasKey ? 'ok' : 'bad');
    pill.textContent = h.mock ? 'backend: mock mode' : h.hasKey ? 'backend: ' + h.model + ' \u00b7 search ' + h.search : 'backend: no API key';
  } catch (e) { pill.className = 'pill bad'; pill.textContent = 'backend: not running'; }
}
checkBackend(); setInterval(checkBackend, 5000);
loadSettings();
render({ status: 'idle' });
