import type { ArtifactItem, Thread } from '../types';

/**
 * Fresh first-run thread with an empty message list — no canned conversations
 * or fake diffs. Users start with their own real prompt and workspace.
 */
export function createStarterThread(): Thread {
  const now = Date.now();
  return {
    id: 'initial-thread',
    title: 'New Thread',
    providerId: 'claude-cli',
    model: 'claude-cli',
    messages: [],
    workspacePath: null,
    createdAt: now,
    updatedAt: now,
  };
}

const SAMPLE_ARTIFACT_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: Inter, -apple-system, BlinkMacSystemFont, sans-serif;
      background: #13151b;
      color: #eceae4;
      padding: 28px;
      line-height: 1.5;
    }
    .card {
      background: #1f1f1c;
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 12px;
      padding: 22px;
      max-width: 560px;
      margin: 24px auto;
    }
    h2 { font-size: 16px; font-weight: 600; margin-bottom: 6px; }
    p { font-size: 13px; color: #a8a49a; margin-bottom: 18px; }
    .row { display: flex; gap: 10px; align-items: center; margin-bottom: 16px; }
    button {
      background: #6366f1; color: #fff; border: none; border-radius: 8px;
      padding: 8px 14px; font-size: 13px; font-weight: 500; cursor: pointer;
    }
    button.secondary { background: transparent; border: 1px solid rgba(255,255,255,0.14); color: #eceae4; }
    button:hover { opacity: 0.9; }
    .counter { font-family: Consolas, monospace; font-size: 32px; font-weight: 600; margin-bottom: 16px; color: #f0a187; }
    .log {
      font-family: Consolas, monospace; font-size: 12px; color: #b7b3a9;
      background: #141412; padding: 10px 12px; border-radius: 8px;
      border: 1px solid rgba(255,255,255,0.06);
    }
  </style>
</head>
<body>
  <div class="card">
    <h2>Live Artifact Preview</h2>
    <p>This HTML/JavaScript runs locally inside a sandboxed iframe with zero external network requests.</p>
    <div class="counter" id="count">0 clicks</div>
    <div class="row">
      <button id="inc">Increment</button>
      <button id="reset" class="secondary">Reset</button>
    </div>
    <div class="log" id="log">Ready — click Increment to test live interaction.</div>
  </div>
  <script>
    let n = 0;
    const countEl = document.getElementById('count');
    const logEl = document.getElementById('log');
    document.getElementById('inc').onclick = () => {
      n += 1;
      countEl.textContent = n + ' click' + (n === 1 ? '' : 's');
      logEl.textContent = 'Updated locally at ' + new Date().toLocaleTimeString();
    };
    document.getElementById('reset').onclick = () => {
      n = 0;
      countEl.textContent = '0 clicks';
      logEl.textContent = 'Reset complete.';
    };
  </script>
</body>
</html>`;

/**
 * Optional sample artifact for the "Try a sample preview" button on the empty
 * welcome screen. Only added when the user explicitly clicks the button.
 */
export function createSampleArtifact(): ArtifactItem {
  return {
    id: 'sample-live-preview',
    title: 'Sample Interactive Artifact',
    type: 'html',
    content: SAMPLE_ARTIFACT_HTML,
    messageId: 'sample',
    createdAt: Date.now(),
  };
}
