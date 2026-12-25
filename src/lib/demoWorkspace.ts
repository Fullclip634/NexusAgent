import type { ChatMessage, Thread } from '../types';

const SAMPLE_BEFORE_FILE = `export interface RateLimiterOptions {
  maxRequests: number;
  windowMs: number;
}

export class RateLimiter {
  private hits = new Map<string, number[]>();

  constructor(private readonly options: RateLimiterOptions) {}

  allow(key: string): boolean {
    const now = Date.now();
    const history = this.hits.get(key) ?? [];
    const active = history.filter((ts) => now - ts < this.options.windowMs);
    if (active.length >= this.options.maxRequests) {
      return false;
    }
    active.push(now);
    this.hits.set(key, active);
    return true;
  }
}`;

const SAMPLE_AFTER_FILE = `export interface RateLimiterOptions {
  maxRequests: number;
  windowMs: number;
  maxKeys?: number;
}

export class RateLimiter {
  private hits = new Map<string, number[]>();
  private readonly maxKeys: number;

  constructor(private readonly options: RateLimiterOptions) {
    this.maxKeys = options.maxKeys ?? 10_000;
  }

  allow(key: string, now = Date.now()): { allowed: boolean; retryAfterMs: number } {
    const history = this.hits.get(key) ?? [];
    const active = history.filter((ts) => now - ts < this.options.windowMs);

    if (active.length >= this.options.maxRequests) {
      const oldest = active[0] ?? now;
      return {
        allowed: false,
        retryAfterMs: Math.max(0, this.options.windowMs - (now - oldest)),
      };
    }

    if (!this.hits.has(key) && this.hits.size >= this.maxKeys) {
      const firstKey = this.hits.keys().next().value;
      if (firstKey !== undefined) {
        this.hits.delete(firstKey);
      }
    }

    active.push(now);
    this.hits.set(key, active);
    return { allowed: true, retryAfterMs: 0 };
  }

  prune(now = Date.now()): number {
    let removed = 0;
    for (const [key, timestamps] of this.hits) {
      const active = timestamps.filter((ts) => now - ts < this.options.windowMs);
      if (active.length === 0) {
        this.hits.delete(key);
        removed++;
      } else {
        this.hits.set(key, active);
      }
    }
    return removed;
  }
}`;

const SAMPLE_ARTIFACT_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: Inter, -apple-system, BlinkMacSystemFont, sans-serif;
      background: #171715;
      color: #eceae4;
      padding: 28px;
      line-height: 1.5;
    }
    .card {
      background: #1f1f1c;
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 12px;
      padding: 22px;
    }
    h2 {
      font-size: 16px;
      font-weight: 600;
      margin-bottom: 6px;
    }
    p {
      font-size: 13px;
      color: #a39f95;
      margin-bottom: 18px;
    }
    .row {
      display: flex;
      gap: 10px;
      align-items: center;
      margin-bottom: 16px;
    }
    button {
      background: #d97757;
      color: #fff;
      border: none;
      border-radius: 8px;
      padding: 8px 14px;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
    }
    button.secondary {
      background: transparent;
      border: 1px solid rgba(255,255,255,0.14);
      color: #eceae4;
    }
    button:hover { opacity: 0.9; }
    .slots {
      display: grid;
      grid-template-columns: repeat(5, 1fr);
      gap: 8px;
      margin-bottom: 14px;
    }
    .slot {
      height: 36px;
      border-radius: 6px;
      background: rgba(255,255,255,0.04);
      border: 1px solid rgba(255,255,255,0.08);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 11px;
      color: #7c786e;
    }
    .slot.used {
      background: rgba(93, 168, 122, 0.18);
      border-color: rgba(93, 168, 122, 0.45);
      color: #82ca9d;
    }
    .slot.blocked {
      background: rgba(217, 107, 107, 0.18);
      border-color: rgba(217, 107, 107, 0.45);
      color: #e58e8e;
    }
    .log {
      font-family: "JetBrains Mono", ui-monospace, monospace;
      font-size: 12px;
      color: #b7b3a9;
      background: #141412;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid rgba(255,255,255,0.06);
    }
  </style>
</head>
<body>
  <div class="card">
    <h2>Sliding-Window Rate Limiter</h2>
    <p>Max 5 requests per 6 seconds. Click rapidly to verify retry-after backpressure.</p>
    <div class="slots" id="slots"></div>
    <div class="row">
      <button id="send">Send Request</button>
      <button id="reset" class="secondary">Reset Window</button>
    </div>
    <div class="log" id="log">Ready · 0 / 5 slots used</div>
  </div>
  <script>
    const maxReq = 5;
    const windowMs = 6000;
    let hits = [];
    const slotsEl = document.getElementById('slots');
    const logEl = document.getElementById('log');

    function render(blockedMsg) {
      const now = Date.now();
      hits = hits.filter(t => now - t < windowMs);
      slotsEl.innerHTML = '';
      for (let i = 0; i < maxReq; i++) {
        const div = document.createElement('div');
        div.className = 'slot' + (i < hits.length ? ' used' : '') + (blockedMsg && i === maxReq - 1 ? ' blocked' : '');
        div.textContent = i < hits.length ? 'OK' : '—';
        slotsEl.appendChild(div);
      }
      logEl.textContent = blockedMsg || ('Allowed · ' + hits.length + ' / ' + maxReq + ' active in window');
    }

    document.getElementById('send').onclick = () => {
      const now = Date.now();
      hits = hits.filter(t => now - t < windowMs);
      if (hits.length >= maxReq) {
        const retry = Math.ceil((windowMs - (now - hits[0])) / 1000 * 10) / 10;
        render('429 Rate limited · retryAfter: ' + retry + 's');
        return;
      }
      hits.push(now);
      render();
    };

    document.getElementById('reset').onclick = () => {
      hits = [];
      render();
    };

    setInterval(() => render(), 500);
    render();
  </script>
</body>
</html>`;

export function createStarterThread(): Thread {
  const now = Date.now();
  const assistantId = 'welcome-assistant-1';
  const userMsg: ChatMessage = {
    id: 'welcome-user-1',
    role: 'user',
    content:
      'Review our `RateLimiter` helper for production readiness. Add bounded key eviction, `retryAfterMs`, and an interactive visualizer to test the sliding window.',
    createdAt: now - 45_000,
  };

  const assistantMsg: ChatMessage = {
    id: assistantId,
    role: 'assistant',
    providerId: 'claude-cli',
    model: 'claude-cli',
    createdAt: now - 30_000,
    thinking:
      '[Claude CLI] Session initialized\n[Tool] Read {"path":"src/rateLimiter.ts"}\nThe current RateLimiter stores timestamps inside an unbounded Map and returns only a boolean. Under burst traffic from unique keys, memory grows linearly.\nPlan:\n1. Add an optional maxKeys cap with FIFO eviction.\n2. Return { allowed, retryAfterMs } for Retry-After backpressure.\n3. Add prune(now) for periodic cleanup and an interactive HTML simulator.',
    content: `Here is a tightened version of \`src/rateLimiter.ts\` with bounded memory, \`retryAfterMs\` feedback, and a cleanup method.

<file_edit path="src/rateLimiter.ts">
${SAMPLE_AFTER_FILE}
</file_edit>

I also created an interactive simulator you can open in the **Artifact / Live Preview** drawer to test the 5-request sliding window directly:

<artifact title="Rate Limiter Simulator" type="html">
${SAMPLE_ARTIFACT_HTML}
</artifact>

Click **View Diff** on the card above to inspect the before/after in Monaco DiffEditor, use the **Local Subscription CLIs** panel in the sidebar to sign in with \`claude\`, \`codex\`, or \`antigravity\`, or open **Settings** for custom CLI paths and optional API keys.`,
    fileEditStatuses: {
      [`${assistantId}-edit-0`]: {
        status: 'pending',
        originalContent: SAMPLE_BEFORE_FILE,
      },
    },
  };

  return {
    id: 'starter-walkthrough',
    title: 'Rate Limiter Review',
    providerId: 'claude-cli',
    model: 'claude-cli',
    workspacePath: null,
    messages: [userMsg, assistantMsg],
    createdAt: now - 60_000,
    updatedAt: now - 30_000,
  };
}
