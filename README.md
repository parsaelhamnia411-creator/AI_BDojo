# Global Market Fit

Global Market Fit is an AI-powered market analysis tool for startups expanding between Australia and Japan. Describe your startup, pick a direction (Australia → Japan or Japan → Australia), and the app streams back a structured "Global Market Fit Report" — competitor landscape, regulatory and cultural barriers, prioritized entry recommendations, and a quantified **Dojo Readiness Score** out of 100 — generated live by Google Gemini via the Gemini API.

## Features

- **Streaming reports** — the report renders token-by-token as the AI writes it (Server-Sent Events over a POST fetch stream)
- **Bidirectional analysis** — Australia → Japan or Japan → Australia, with the prompt adapted to the target market
- **Structured output** — Executive Summary, Local Competitors, Regulatory & Cultural Barriers, Market Entry Recommendations, Dojo Readiness Score
- **Dojo Readiness Score** — a 0–100 score built from four transparent subscores, highlighted with a score badge
- **Robust error handling** — invalid input, missing API key, rate limits, and network failures all surface as friendly, dismissible error banners (never a blank screen)
- **Safe markdown rendering** — LLM output is parsed with marked and sanitized with DOMPurify before touching the DOM
- **Responsive UI** — single column on mobile, comfortable ~800px column on desktop; no build step required

## Prerequisites

- **Node.js 18+** (uses the official `@google/genai` SDK, `fetch` streaming in the browser, and modern JS)
- A **Google AI Studio API key** — get one free at [aistudio.google.com/apikey](https://aistudio.google.com/apikey)

## Setup

```bash
cd backend
npm install
```

Then configure your API key:

1. Copy `backend/.env.example` to `backend/.env`
2. Open `backend/.env` and paste your Google AI Studio API key:

```
LLM_API_KEY=...your-key-here...
```

The key is only ever read from the environment — it is never hardcoded, and `.env` is gitignored.

## Running

**1. Start the backend** (from the `backend/` directory):

```bash
node server.js
```

The API listens on **http://localhost:3001** (override with the `PORT` env var). You should see:

```
Global Market Fit backend listening on http://localhost:3001
```

If you see a warning about a missing `LLM_API_KEY`, revisit the Setup step above.

**2. Serve the frontend** (from the project root, in a second terminal):

```bash
npx serve frontend
```

**3. Visit** the URL `serve` prints — typically **http://localhost:3000** — enter a startup description, choose a direction, and click **Analyze**.

> The frontend is plain HTML/CSS/JS with no build step. Any static file server works (`npx serve`, `python -m http.server`, VS Code Live Server, …). Opening `index.html` directly from disk (`file://`) also works in most browsers since the API allows cross-origin requests, but a local server is recommended.

## How the Dojo Readiness Score works

The report closes with a **Dojo Readiness Score** out of 100 — a quick read on how prepared the startup is to enter the target market. It is the sum of four subscores, each out of 25, and each shown with a one-line justification:

| Subscore | /25 | What it measures |
|---|---|---|
| **Market Demand** | 25 | How strong the appetite for this product looks in the target market |
| **Competitive Whitespace** | 25 | How much room the competitor landscape leaves (higher = less crowded) |
| **Regulatory Friction** | 25 | Licensing, data laws, industry rules — **higher = less friction** |
| **Localization Effort** | 25 | Language, cultural, and product adaptation needed — **higher = less effort** |

A score in the 80s+ suggests a comparatively smooth entry; scores in the 40s–60s usually point to specific barriers called out in the report's Regulatory & Cultural Barriers section. The score is an AI-generated heuristic to guide discussion, not a substitute for professional market research.

## Troubleshooting

**"The server is missing its API key" / startup warning about LLM_API_KEY**
The backend can't find your key. Make sure `backend/.env` exists (copy it from `backend/.env.example`), contains `LLM_API_KEY=<your key>` with no quotes or trailing spaces, and restart `node server.js`. The `.env` file must be in the `backend/` directory (dotenv loads it relative to where the server runs).

**"The API key was rejected"**
The key is present but invalid — check for copy/paste truncation, or generate a fresh key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey).

**CORS errors in the browser console**
The backend enables CORS for all origins in development, so CORS errors usually mean the browser couldn't reach the backend at all. Confirm the backend is running on port 3001 (`http://localhost:3001/api/health` should return `{"ok":true}`). If you changed the backend port, update `API_BASE` at the top of `frontend/app.js` to match.

**Port conflicts (`EADDRINUSE`)**
Something else is using port 3001. Either stop that process, or run the backend on another port — `PORT=3002 node server.js` (macOS/Linux) or `$env:PORT=3002; node server.js` (PowerShell) — and update `API_BASE` in `frontend/app.js`. If `npx serve` says 3000 is taken, it will offer another port automatically; use whatever URL it prints.

**Report stops mid-generation / network errors**
Rate limits and transient network issues are streamed back as an error banner. Wait a moment and click Analyze again — the backend never crashes on a failed LLM call.
