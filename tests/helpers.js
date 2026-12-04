import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { after } from 'node:test';
import { PRESETS } from '../extension/lib/defaults.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const windows = [];
after(() => windows.forEach((w) => { try { w.close(); } catch (e) { /* ignore */ } }));
export const demoHtml = fs.readFileSync(path.join(root, 'demo', 'quiz.html'), 'utf8');
const contentJs = fs.readFileSync(path.join(root, 'extension', 'content.js'), 'utf8');

// Opens the demo quiz in jsdom and injects the real content.js, wired to `sink`.
export function openDemo({ query = '?auto=0', preset = 'demo', sink = () => {}, cfgOverride = {} } = {}) {
  const dom = new JSDOM(demoHtml, { url: 'http://localhost:8787/demo/quiz.html' + query, runScripts: 'dangerously', pretendToBeVisual: true });
  const w = dom.window;
  windows.push(w);
  w.__MCQ_CONFIG = { ...PRESETS[preset].config, debounceMs: 40, pollMs: 100, ...cfgOverride };
  w.__MCQ_SINK = sink;
  w.eval(contentJs);
  return { dom, w, api: w.__mcqSidebar, quiz: w.__demoQuiz };
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
