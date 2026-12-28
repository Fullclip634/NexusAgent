export interface SseEvent {
  event: string;
  data: string;
}

/**
 * Parses a ReadableStream<Uint8Array> formatted as Server-Sent Events (SSE).
 * Handles multi-line `data:` fields, CRLF/LF endings, and abort signals.
 */
export async function readSseStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: SseEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let currentEvent = 'message';
  let dataLines: string[] = [];

  const flush = () => {
    if (dataLines.length > 0) {
      onEvent({ event: currentEvent, data: dataLines.join('\n') });
      dataLines = [];
      currentEvent = 'message';
    }
  };

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel();
        return;
      }
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (line === '') {
          flush();
          continue;
        }
        if (line.startsWith(':')) {
          continue;
        }
        const colonIdx = line.indexOf(':');
        const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
        let val = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
        if (val.startsWith(' ')) val = val.slice(1);

        if (field === 'event') {
          currentEvent = val;
        } else if (field === 'data') {
          dataLines.push(val);
        }
      }
    }
    if (buffer.trim()) {
      if (buffer.startsWith('data:')) {
        dataLines.push(buffer.slice(5).trimStart());
      }
    }
    flush();
  } finally {
    reader.releaseLock();
  }
}

export async function extractHttpError(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text) return `HTTP ${response.status} ${response.statusText}`;
    try {
      const json = JSON.parse(text) as {
        error?: { message?: string } | string;
        message?: string;
      };
      if (typeof json.error === 'string') return `HTTP ${response.status}: ${json.error}`;
      if (json.error?.message) return `HTTP ${response.status}: ${json.error.message}`;
      if (json.message) return `HTTP ${response.status}: ${json.message}`;
    } catch {
      // Plain text error body
    }
    return `HTTP ${response.status}: ${text.slice(0, 300)}`;
  } catch {
    return `HTTP ${response.status} ${response.statusText}`;
  }
}
