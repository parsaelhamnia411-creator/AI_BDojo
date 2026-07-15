/* Global Market Fit — frontend logic
 *
 * Streams the report from the backend over Server-Sent Events (POST + fetch
 * + ReadableStream), re-rendering the accumulated markdown on every chunk.
 */

const API_BASE = "https://ai-bdojo.onrender.com";

const els = {
  description: document.getElementById("description"),
  charCounter: document.getElementById("char-counter"),
  segments: Array.from(document.querySelectorAll(".segment")),
  analyzeBtn: document.getElementById("analyze-btn"),
  skeleton: document.getElementById("skeleton"),
  reportCard: document.getElementById("report-card"),
  reportBody: document.getElementById("report-body"),
  reportDirection: document.getElementById("report-direction"),
  errorBanner: document.getElementById("error-banner"),
  errorMessage: document.getElementById("error-message"),
  errorDismiss: document.getElementById("error-dismiss"),
};

const MAX_CHARS = 1000;
let direction = "AU_TO_JP";
let generating = false;

/* ---------- Character counter ---------- */

function updateCounter() {
  const len = els.description.value.length;
  els.charCounter.textContent = `${len} / ${MAX_CHARS}`;
  els.charCounter.classList.toggle("near-limit", len >= MAX_CHARS * 0.9);
}
els.description.addEventListener("input", updateCounter);
updateCounter();

/* ---------- Segmented direction toggle ---------- */

els.segments.forEach((btn) => {
  btn.addEventListener("click", () => {
    if (generating) return;
    direction = btn.dataset.direction;
    els.segments.forEach((b) => {
      const active = b === btn;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", String(active));
    });
  });
});

/* ---------- Error banner ---------- */

function showError(message) {
  els.errorMessage.textContent = message;
  els.errorBanner.hidden = false;
  els.errorBanner.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function hideError() {
  els.errorBanner.hidden = true;
}

els.errorDismiss.addEventListener("click", hideError);

/* ---------- Markdown rendering ---------- */

/**
 * Renders accumulated markdown into the report card.
 * marked.parse() converts markdown -> HTML; DOMPurify.sanitize() strips any
 * scripts/handlers before injection, since LLM output is untrusted input.
 */
function renderMarkdown(markdown) {
  const html = DOMPurify.sanitize(marked.parse(markdown));
  els.reportBody.innerHTML = html;
  highlightDojoSection();
}

/**
 * Finds the "Dojo Readiness Score" heading, wraps it and everything after it
 * in a highlighted section, and adds a score badge when the total (NN/100)
 * is detectable in the text. Runs on every re-render so the highlight
 * appears live as the section streams in.
 */
function highlightDojoSection() {
  const heading = Array.from(els.reportBody.querySelectorAll("h2")).find((h) =>
    h.textContent.toLowerCase().includes("dojo readiness")
  );
  if (!heading) return;

  const wrapper = document.createElement("div");
  wrapper.className = "dojo-section";
  heading.parentNode.insertBefore(wrapper, heading);
  // Move the heading and all following siblings into the wrapper (the Dojo
  // section is the report's final section, so "everything after" is safe).
  let node = heading;
  while (node) {
    const next = node.nextSibling;
    wrapper.appendChild(node);
    node = next;
  }

  // Try to surface the total as a badge, e.g. "72/100" or "72 / 100".
  const match = wrapper.textContent.match(/(\d{1,3})\s*\/\s*100/);
  if (match) {
    const badge = document.createElement("span");
    badge.className = "dojo-badge";
    badge.textContent = `${match[1]} / 100`;
    heading.appendChild(badge);
  }
}

/* ---------- SSE stream consumption ---------- */

/**
 * Reads a fetch Response body as a Server-Sent Events stream.
 * SSE frames are separated by blank lines; each frame may carry an
 * `event:` name and one or more `data:` lines. Calls the handlers as
 * frames arrive. Network chunks can split frames arbitrarily, so a
 * buffer holds any incomplete frame between reads.
 */
async function consumeSSE(response, { onChunk, onError, onDone }) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;

  const processFrame = (frame) => {
    let eventName = "message";
    const dataLines = [];
    for (const line of frame.split("\n")) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const data = dataLines.join("\n");

    if (data === "[DONE]") {
      finished = true;
      onDone();
      return;
    }

    let payload;
    try {
      payload = JSON.parse(data);
    } catch {
      return; // ignore malformed frames
    }

    if (eventName === "error" || payload.error) {
      onError(payload.error || "An unknown error occurred.");
    } else if (typeof payload.text === "string") {
      onChunk(payload.text);
    }
  };

  while (!finished) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    // Complete frames end with a blank line; keep the remainder buffered.
    let boundary;
    while ((boundary = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      processFrame(frame);
      if (finished) break;
    }
  }

  // Stream closed without an explicit [DONE] (e.g. connection dropped).
  if (!finished) onDone();
}

/* ---------- Analyze flow ---------- */

function setGenerating(state) {
  generating = state;
  els.analyzeBtn.disabled = state;
  els.analyzeBtn.textContent = state ? "Analyzing…" : "Analyze";
}

async function analyze() {
  const description = els.description.value.trim();

  if (!description) {
    showError("Please describe your startup before analyzing.");
    return;
  }
  if (description.length > MAX_CHARS) {
    showError(`Description is too long — maximum is ${MAX_CHARS} characters.`);
    return;
  }

  hideError();
  setGenerating(true);
  els.skeleton.hidden = false;
  els.reportCard.hidden = true;
  els.reportBody.innerHTML = "";
  els.reportDirection.textContent =
    direction === "AU_TO_JP" ? "Australia → Japan" : "Japan → Australia";

  let markdown = "";
  let receivedAnything = false;

  try {
    const response = await fetch(`${API_BASE}/api/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ description, direction }),
    });

    // Non-2xx responses (validation errors, missing API key) are plain JSON,
    // not an SSE stream — surface them in the banner.
    if (!response.ok) {
      let message = `Request failed (HTTP ${response.status}).`;
      try {
        const body = await response.json();
        if (body.error) message = body.error;
      } catch {
        /* body wasn't JSON; keep the generic message */
      }
      throw new Error(message);
    }

    await consumeSSE(response, {
      onChunk(text) {
        markdown += text;
        if (!receivedAnything) {
          receivedAnything = true;
          els.skeleton.hidden = true;
          els.reportCard.hidden = false;
        }
        renderMarkdown(markdown);
      },
      onError(message) {
        showError(message);
      },
      onDone() {
        if (markdown) renderMarkdown(markdown);
      },
    });

    if (!receivedAnything && els.errorBanner.hidden) {
      showError("The analysis returned no content. Please try again.");
    }
  } catch (err) {
    // Network failures (backend down, CORS, dropped connection) land here.
    showError(
      err.message ||
        "Could not reach the analysis server. Is the backend running on port 3001?"
    );
  } finally {
    els.skeleton.hidden = true;
    setGenerating(false);
  }
}

els.analyzeBtn.addEventListener("click", analyze);
