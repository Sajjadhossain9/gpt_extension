# MCQ Sidebar

Chrome (Manifest V3) side-panel helper for **practice quizzes where AI assistance is allowed**.
Click **Start Monitoring** once; each new multiple-choice question on that tab is read, solved by an AI model
through a small local backend (OpenAI Responses API), and the suggested answer appears in the sidebar. **You** pick and submit answers.

* Read-only on the page: never clicks, selects, submits, navigates, and never reads hidden elements (hidden answer keys).
* Only the visible question text + choice texts are sent, to your own backend. The API key lives only in `backend/.env`.
* 15-second deadline per question, counted from detection. Stale / late answers are discarded.

## How answers are produced (OpenAI Responses API)
* **Direct by default:** one call, no tools, strict JSON-schema output (`answer` is limited to the real option letters or `UNCERTAIN`).
* **Web search only when needed** (`SEARCH_MODE=auto`): questions that look time-sensitive or ask for source verification
  ("current", "latest", "today", "2026", "verify", "cite"...) enable the built-in `web_search` tool (`search_context_size: low`,
  at most 2 tool calls, the model may still skip it). If a direct answer comes back `Uncertain` and at least 6 s of budget remain,
  it is retried once with search. `SEARCH_MODE=always` / `never` override this.
* **15 s total:** the backend stops everything at `REQUEST_TIMEOUT_MS` (13.5 s, search included) and the sidebar shows
  "No answer within 15 seconds."; the extension's own 15 s clock still runs from detection. Late answers are never shown.
* When search was used the sidebar says so and shows up to 3 clickable source links.
* The search-assisted reply uses a strict two-line format (`ANSWER: B` / `EXPLANATION: ...`) instead of JSON schema, because
  structured output combined with `web_search` has been reported to truncate; the option is still validated server-side.
* Privacy: with search on, the model may put words from the question into web queries.
* Set `OPENAI_MODEL` in `.env` to a model on your account that supports `web_search`.

## Windows setup (about 5 minutes)

**1. Install Node.js 18+** from https://nodejs.org (LTS). Check in PowerShell: `node -v`.

**2. Configure the backend** (no `npm install` needed to run it):
```powershell
cd path\to\mcq-sidebar\backend
copy .env.example .env
notepad .env        # paste your key after OPENAI_API_KEY=  then save
```
No key yet? Set `MOCK_AI=1` in `.env` (or run `node server.js --mock`) to try the flow with fake answers.

**3. Start it** (keep this window open while you use the extension):
```powershell
cd path\to\mcq-sidebar
node backend\server.js
```
You should see `MCQ Sidebar backend on http://127.0.0.1:8787`.

## Load the extension unpacked in Chrome

1. Open `chrome://extensions`, turn on **Developer mode** (top right).
2. Click **Load unpacked** and choose the **`extension`** folder (the one containing `manifest.json`).
3. Optional hardening: copy the extension's ID and put it in `.env` as `ALLOWED_EXTENSION_ID=...`, then restart the backend.
4. Pin the extension; click its icon to open the side panel. The pill at the top should read `backend: <model> · search auto` (or `mock mode`).

## Use it

1. Open the quiz tab and make it the active tab.
2. Open the sidebar, click **Start Monitoring**. Chrome asks once to allow access to *that site only* - accept.
3. Answer questions yourself; the sidebar shows e.g. **B. Newton's Second Law** plus a one-line explanation.
   Other states: `Solving…`, `Uncertain`, `No answer within 15 seconds.`, `Image question requires support`.
4. **Stop Monitoring** when done. Closing the panel also stops updates.

### Try the local demo quiz
With the backend running, open http://localhost:8787/demo/quiz.html (questions change every 20 s with no reload,
a countdown timer, a hidden answer key, one image-only question, one unanswerable question). In the sidebar open
**Detection settings** and choose **Local demo quiz** (or leave **Auto-detect**, both work), then Start Monitoring.
Add `?interval=5` to the URL for faster questions.

### Other quiz sites / ICSBook
The ICSBook page was not supplied, so no ICSBook-specific selectors are included and none were assumed.
**Auto-detect** handles common layouts (radio buttons with labels, ARIA radios/options, fieldset+legend).
If it misreads a page: Detection settings -> **Custom JSON**, e.g.
```json
{ "containerSelector": ".question-card", "questionSelector": ".question-text",
  "choiceSelector": ".options .option", "choiceTextSelector": ".option-text",
  "ignoreSelectors": [".timer", ".countdown"] }
```
Expand **Detected question** in the sidebar to see exactly what was read. If you send me the HTML of one question
(right-click -> Inspect -> copy outer HTML), I can write exact selectors.

## Tests
```powershell
npm install        # one-time, installs jsdom for the tests only
npm test
```
* `session.test.js` - deadline, stale/late discard, abort, Uncertain, invalid option (fake clock)
* `detect.test.js` - extraction on the demo page, timer ignored, hidden key unread, read-only
* `e2e-demo.test.js` - real content script on the auto-changing demo + real session logic: detection, elapsed time, stale answer
* `backend.test.js` - validation, option verification, only question+choices forwarded, origin checks, abort, timeout

## Known limitations (v1)
* Single-answer questions (radio / ARIA radio / option). Checkbox multi-select is not detected.
* Top frame only: quizzes inside an iframe are not scanned.
* Text-only: image questions (or image choices) show "Image question requires support".
* The side panel must stay open; the answer deadline timer runs in the panel.
