import type { McpServerToolsReport } from '../lib/mcpBridge';

/**
 * Mutable module-level state shared by the store runtime and its action slices.
 * Kept in a holder object (instead of `let` bindings) so every module can read
 * and write the same cells through normal imports.
 */
export const storeMutable: {
  compactAbortController: AbortController | null;
  compactCliSessionId: string | null;
  compactThreadId: string | null;
  mcpToolsCache: { key: string; reports: McpServerToolsReport[] } | null;
} = {
  compactAbortController: null,
  compactCliSessionId: null,
  compactThreadId: null,
  mcpToolsCache: null,
};
