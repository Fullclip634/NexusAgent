export interface McpTestResult {
  toolNames: string[];
  error?: string;
}

export interface McpServerHealthInput {
  name: string;
  enabled: boolean;
  testResult?: McpTestResult;
  statusErrors?: string[];
}

export interface McpServerHealth {
  dotClass: string;
  title: string;
}

/**
 * An enabled MCP server is not automatically healthy: only a successful test
 * (or live connection) earns a green dot. Failures show red, and unverified
 * servers show amber so a broken server never looks connected.
 */
export function mcpServerHealth({
  name,
  enabled,
  testResult,
  statusErrors = [],
}: McpServerHealthInput): McpServerHealth {
  if (!enabled) {
    return {
      dotClass: 'bg-[var(--text-muted)]/50',
      title: 'Disabled',
    };
  }
  const liveError = statusErrors.find(
    (err) =>
      err.startsWith(`[MCP] ${name}: failed`) ||
      err.startsWith(`${name}: `),
  );
  const failure = testResult?.error || liveError;
  if (failure) {
    return {
      dotClass: 'bg-[var(--danger)]',
      title: `Connection failed — ${failure}`,
    };
  }
  if (testResult) {
    return {
      dotClass: 'bg-[var(--success)]',
      title: `Connected · ${testResult.toolNames.length} tool(s)`,
    };
  }
  return {
    dotClass: 'bg-[var(--warning)]',
    title: 'Enabled · not verified yet (click “Test & List Tools”)',
  };
}
