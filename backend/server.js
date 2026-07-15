require("dotenv").config();

const express = require("express");
const cors = require("cors");
const { GoogleGenAI } = require("@google/genai");
const { buildSystemPrompt } = require("./prompt");

const PORT = process.env.PORT || 3001;
const MODEL = "gemini-2.5-flash";
const MAX_DESCRIPTION_LENGTH = 1000;
const VALID_DIRECTIONS = ["AU_TO_JP", "JP_TO_AU"];

if (!process.env.LLM_API_KEY) {
  console.warn(
    "\n[WARNING] LLM_API_KEY is not set.\n" +
      "The server will start, but /api/analyze requests will fail.\n" +
      "To fix: copy .env.example to .env in the backend/ directory and set\n" +
      "  LLM_API_KEY=<your Google AI Studio API key>\n" +
      "then restart the server.\n"
  );
}

// The client is constructed lazily so a missing key doesn't crash startup.
let genai = null;
function getClient() {
  if (!genai) {
    genai = new GoogleGenAI({ apiKey: process.env.LLM_API_KEY });
  }
  return genai;
}

const app = express();

// CORS is open for local development — the frontend is served from a
// different port (e.g. npx serve on :3000) than this API (:3001).
app.use(cors());
app.use(express.json());

// Content Security Policy header — restricts resource loading to trusted sources
app.use((req, res, next) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:"
  );
  next();
});

app.get("/api/health", (req, res) => {
  res.json({ ok: true });
});

/**
 * Maps Gemini API errors to human-readable messages. The Gemini API reports
 * an invalid key as HTTP 400 with "API key not valid" (not 401), so both the
 * status code and the message are inspected.
 */
function friendlyErrorMessage(err) {
  const status = err && err.status;
  const message = (err && err.message) || "";

  if (/api key/i.test(message) || status === 401 || status === 403) {
    return "The API key was rejected. Check that LLM_API_KEY in backend/.env is a valid Google AI Studio API key.";
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(message)) {
    return "The AI service is rate-limiting requests right now. Please wait a moment and try again.";
  }
  if (status >= 500 || /UNAVAILABLE|overloaded/i.test(message)) {
    return "The AI service is temporarily unavailable. Please try again shortly.";
  }
  if (/fetch failed|network|ENOTFOUND|ECONNREFUSED/i.test(message)) {
    return "Could not reach the AI service. Check the server's internet connection and try again.";
  }
  return "An unexpected error occurred while generating the report. Please try again.";
}

app.post("/api/analyze", async (req, res) => {
  const { description, direction } = req.body || {};

  // ---- Input validation (plain JSON 400s — the stream hasn't started yet) ----
  if (typeof description !== "string" || description.trim().length === 0) {
    return res
      .status(400)
      .json({ error: "Please provide a non-empty startup description." });
  }
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    return res.status(400).json({
      error: `Description is too long (${description.length} characters). Maximum is ${MAX_DESCRIPTION_LENGTH}.`,
    });
  }
  if (!VALID_DIRECTIONS.includes(direction)) {
    return res.status(400).json({
      error: 'Invalid direction. Use "AU_TO_JP" or "JP_TO_AU".',
    });
  }

  if (!process.env.LLM_API_KEY) {
    return res.status(503).json({
      error:
        "The server is missing its API key. Set LLM_API_KEY in backend/.env and restart the server.",
    });
  }

  // ---- Server-Sent Events setup ----
  // From here on the response is a text/event-stream: each chunk is written
  // as a `data:` frame, errors are sent as a named `error` event, and the
  // stream always terminates with `data: [DONE]`.
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no"); // disable proxy buffering
  res.flushHeaders();

  // Deltas are JSON-encoded so newlines inside the markdown survive the
  // SSE framing (a raw newline would be misread as a frame boundary).
  const sendChunk = (text) =>
    res.write(`data: ${JSON.stringify({ text })}\n\n`);
  const sendError = (message) =>
    res.write(`event: error\ndata: ${JSON.stringify({ error: message })}\n\n`);
  const sendDone = () => res.write("data: [DONE]\n\n");

  // If the browser disconnects mid-generation, abort the upstream LLM call
  // so we don't keep paying for tokens nobody will see. This listens on
  // `res` (not `req` — its "close" fires as soon as the request body is
  // consumed) and only aborts when the connection dropped before the
  // response finished.
  const abort = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) abort.abort();
  });

  try {
    const stream = await getClient().models.generateContentStream({
      model: MODEL,
      contents: [{ role: "user", parts: [{ text: description }] }],
      config: {
        systemInstruction: buildSystemPrompt(direction),
        maxOutputTokens: 2000,
        // Gemini 2.5 models "think" by default, and thinking tokens count
        // against maxOutputTokens — disable thinking so the entire budget
        // goes to the visible report instead of being silently truncated.
        thinkingConfig: { thinkingBudget: 0 },
        abortSignal: abort.signal,
      },
    });

    for await (const chunk of stream) {
      // chunk.text is a getter that flattens the candidate's text parts;
      // it can be undefined on safety-filtered or metadata-only chunks.
      const text = chunk.text;
      if (text) sendChunk(text);
    }

    sendDone();
  } catch (err) {
    // An aborted stream (client went away) is not a real error — just stop.
    if (abort.signal.aborted) {
      return res.end();
    }
    console.error("[/api/analyze] LLM call failed:", err.message || err);
    // Headers are already sent, so the error must travel inside the stream.
    sendError(friendlyErrorMessage(err));
    sendDone();
  } finally {
    res.end();
  }
});

app.listen(PORT, () => {
  console.log(`Global Market Fit backend listening on http://localhost:${PORT}`);
  console.log(`Health check: http://localhost:${PORT}/api/health`);
});
