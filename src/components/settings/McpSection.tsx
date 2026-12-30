import {
  Globe,
  Plus,
  RefreshCw,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  isTauriRuntime,
} from '../../lib/tauriBridge';
import { disconnectMcpServer, } from '../../lib/mcpBridge';
import {
  BROWSER_MCP_PRESETS,
  isBrowserMcpPresetInstalled,
} from '../../lib/mcpPresets';
import { mcpServerHealth } from '../../lib/mcpStatus';
import {
  deleteMcpServerEnvSecrets,
  deleteMcpServerHeaderSecrets,
} from '../../lib/keychain';
import { McpBadge, McpIcon } from '../McpIcon';
import type {
  McpTransport,
} from '../../types';
import type { SettingsController } from './useSettingsController';

export function McpSection({ ctx }: { ctx: SettingsController }) {
  const {
    settings,
    updateSettings,
    mcpStatus,
    mcpName,
    setMcpName,
    mcpTransport,
    setMcpTransport,
    mcpCommand,
    setMcpCommand,
    mcpArgs,
    setMcpArgs,
    mcpEnvText,
    setMcpEnvText,
    mcpUrl,
    setMcpUrl,
    mcpHeadersText,
    setMcpHeadersText,
    editingMcpId,
    mcpUnloadedKeys,
    mcpUnloadedHeaderKeys,
    testingMcpId,
    mcpResults,
    setMcpResults,
    resetMcpForm,
    handleAddMcpServer,
    handleAddBrowserMcpPreset,
    handleStartEditMcp,
    handleTestMcpServer,
  } = ctx;

  return (
              <div className="space-y-4">
                <div>
                  <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                    Model Context Protocol (MCP) Servers
                  </h3>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--text-muted)]">
                    MCP servers give the assistant extra tools, such as file access or API
                    lookups. Use a local process (stdio) or a remote endpoint (Streamable HTTP
                    or legacy SSE). Direct API chats and the Claude Code, CodeBuddy, GitHub
                    Copilot, Codex, and OpenCode CLIs receive these servers automatically;
                    Antigravity, Cline, Gemini, Kilo, Pi, and Hermes keep their own MCP settings.
                  </p>
                  {!isTauriRuntime() && (
                    <div
                      role="note"
                      className="mt-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12px] leading-relaxed text-[var(--text-secondary)]"
                    >
                      MCP servers are managed by the NexusAgent desktop app. Browser preview is
                      view-only; adding, editing and testing servers requires the desktop app.
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5">
                  <div className="flex items-center gap-2">
                    <Globe className="h-4 w-4 text-[var(--accent)]" />
                    <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                      Browser automation
                    </span>
                  </div>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-muted)]">
                    Give the assistant a real browser to open pages, click, type, and read
                    console errors. Requires Node.js (<code>npx</code>) on this computer;
                    Playwright downloads its own browser on first run. Browser tools use the
                    same approval prompt as other MCP tools.
                  </p>
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    {BROWSER_MCP_PRESETS.map((preset) => {
                      const installed = isBrowserMcpPresetInstalled(
                        settings.mcpServers,
                        preset,
                      );
                      return (
                        <button
                          key={preset.key}
                          id={`mcp-preset-${preset.key}`}
                          type="button"
                          disabled={installed || !isTauriRuntime()}
                          title={
                            !isTauriRuntime()
                              ? 'MCP servers require the NexusAgent desktop app'
                              : installed
                                ? `${preset.name} is already configured`
                                : preset.description
                          }
                          onClick={() => handleAddBrowserMcpPreset(preset)}
                          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated-hover)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-55"
                        >
                          <Plus className="h-3 w-3" />
                          {installed ? `${preset.name} added` : `Add ${preset.name}`}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {settings.mcpServers.length === 0 && (
                  <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] px-4 py-5 text-center text-[12px] text-[var(--text-muted)]">
                    No MCP servers configured yet. Local example: name <code>filesystem</code>,
                    command <code>npx</code>, args <code>-y @modelcontextprotocol/server-filesystem .</code>
                    — or choose a remote transport and enter its endpoint URL.
                  </div>
                )}

                {settings.mcpServers.map((server) => {
                  const result = mcpResults[server.id];
                  const isTesting = testingMcpId === server.id;
                  const health = mcpServerHealth({
                    name: server.name,
                    enabled: server.enabled,
                    testResult: result,
                    statusErrors: mcpStatus?.errors ?? [],
                  });
                  return (
                    <div
                      key={server.id}
                      className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <McpBadge server={server} size={26} />
                          <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                            {server.name}
                          </span>
                          <span
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${health.dotClass}`}
                            role="img"
                            aria-label={health.title}
                            title={health.title}
                          />
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              if (server.enabled) {
                                void disconnectMcpServer(server.id);
                              }
                              setMcpResults((prev) => {
                                const next = { ...prev };
                                delete next[server.id];
                                return next;
                              });
                              updateSettings({
                                mcpServers: settings.mcpServers.map((s) =>
                                  s.id === server.id
                                    ? { ...s, enabled: !s.enabled }
                                    : s,
                                ),
                              });
                            }}
                            className="rounded-md px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated-hover)] hover:text-[var(--text-primary)]"
                          >
                            {server.enabled ? 'Disable' : 'Enable'}
                          </button>
                          <button
                            type="button"
                            disabled={isTesting}
                            onClick={() => void handleTestMcpServer(server.id)}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[var(--accent-text)] hover:bg-[var(--accent-soft)] disabled:opacity-50"
                          >
                            <RefreshCw
                              className={`h-3 w-3 ${isTesting ? 'animate-spin' : ''}`}
                            />
                            {isTesting ? 'Starting…' : 'Test & List Tools'}
                          </button>
                          <button
                            type="button"
                            aria-label={`Edit ${server.name}`}
                            title="Edit server"
                            onClick={() => void handleStartEditMcp(server.id)}
                            className="rounded-md px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated-hover)] hover:text-[var(--text-primary)]"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            aria-label={`Remove ${server.name}`}
                            title="Remove server"
                            onClick={() => {
                              void disconnectMcpServer(server.id);
                              void deleteMcpServerEnvSecrets(server).catch(() => undefined);
                              void deleteMcpServerHeaderSecrets(server).catch(() => undefined);
                              setMcpResults((prev) => {
                                const next = { ...prev };
                                delete next[server.id];
                                return next;
                              });
                              updateSettings({
                                mcpServers: settings.mcpServers.filter(
                                  (s) => s.id !== server.id,
                                ),
                              });
                            }}
                            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      <div className="font-mono text-[11px] text-[var(--text-secondary)]">
                        {server.transport === 'http' || server.transport === 'sse'
                          ? `${server.transport.toUpperCase()} ${server.url ?? ''}`
                          : `${server.command} ${server.args.join(' ')}`}
                      </div>
                      {result && (
                        <div className="rounded-lg bg-[var(--bg-elevated)] p-2.5 text-[12px]">
                          {result.error ? (
                            <div className="text-[var(--danger)]">{result.error}</div>
                          ) : (
                            <>
                              <div className="mb-1.5 font-medium text-[var(--success)]">
                                Connected · {result.toolNames.length} tool(s)
                              </div>
                              {result.toolNames.length > 0 && (
                                <div className="flex max-h-24 flex-wrap gap-x-2.5 gap-y-0.5 overflow-y-auto font-mono text-[11px] text-[var(--text-secondary)]">
                                  {result.toolNames.slice(0, 50).map((name) => (
                                    <span key={name}>{name}</span>
                                  ))}
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}

                <div className="space-y-2.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3.5">
                  <div className="flex items-center gap-2">
                    <McpIcon
                      server={{
                        name: mcpName,
                        command: mcpCommand,
                        args: mcpArgs.split(/\s+/).filter(Boolean),
                        url: mcpUrl,
                      }}
                      size={15}
                      className="text-[var(--text-secondary)]"
                    />
                    <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                      {editingMcpId ? 'Edit MCP Server' : 'Add MCP Server'}
                    </span>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <input name="settingsmodal-server-name"
                      aria-label="Server name"
                      type="text"
                      value={mcpName}
                      onChange={(e) => setMcpName(e.target.value)}
                      placeholder="Server name (e.g. filesystem)"
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                    <select name="settingsmodal-field-2018"
                      value={mcpTransport}
                      onChange={(e) => setMcpTransport(e.target.value as McpTransport)}
                      aria-label="MCP transport"
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    >
                      <option value="stdio">Local process (stdio)</option>
                      <option value="http">Remote · Streamable HTTP</option>
                      <option value="sse">Remote · SSE (legacy)</option>
                    </select>
                  </div>
                  {mcpTransport === 'stdio' ? (
                    <>
                      <input name="settingsmodal-command"
                        aria-label="Command"
                        type="text"
                        value={mcpCommand}
                        onChange={(e) => setMcpCommand(e.target.value)}
                        placeholder="Command (e.g. npx, node, uvx, python)"
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      />
                      <input name="settingsmodal-arguments"
                        aria-label="Arguments"
                        type="text"
                        value={mcpArgs}
                        onChange={(e) => setMcpArgs(e.target.value)}
                        placeholder="Arguments (e.g. -y @modelcontextprotocol/server-memory)"
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      />
                      <textarea name="settingsmodal-environment-secrets"
                        aria-label="Environment secrets"
                        value={mcpEnvText}
                        onChange={(e) => setMcpEnvText(e.target.value)}
                        rows={2}
                        placeholder="Environment secrets (KEY=VALUE per line, stored in OS keychain)"
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      />
                      {editingMcpId && mcpUnloadedKeys.length > 0 && (
                        <div className="text-[11px] text-[var(--text-secondary)]">
                          Stored secrets that could not be read ({mcpUnloadedKeys.join(', ')}) are
                          kept unchanged if left empty.
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <input name="settingsmodal-server-url"
                        aria-label="Server URL"
                        type="text"
                        value={mcpUrl}
                        onChange={(e) => setMcpUrl(e.target.value)}
                        placeholder={
                          mcpTransport === 'http'
                            ? 'Server URL (e.g. https://example.com/mcp)'
                            : 'SSE URL (e.g. https://example.com/sse)'
                        }
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      />
                      <textarea name="settingsmodal-http-headers"
                        aria-label="HTTP headers"
                        value={mcpHeadersText}
                        onChange={(e) => setMcpHeadersText(e.target.value)}
                        rows={2}
                        placeholder="HTTP headers (Authorization: Bearer … per line, stored in OS keychain)"
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      />
                      {editingMcpId && mcpUnloadedHeaderKeys.length > 0 && (
                        <div className="text-[11px] text-[var(--text-secondary)]">
                          Stored headers that could not be read (
                          {mcpUnloadedHeaderKeys.join(', ')}) are kept unchanged if left empty.
                        </div>
                      )}
                    </>
                  )}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={!isTauriRuntime()}
                      title={
                        !isTauriRuntime()
                          ? 'MCP servers require the NexusAgent desktop app'
                          : undefined
                      }
                      onClick={() => void handleAddMcpServer()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {editingMcpId ? 'Save Changes' : 'Add Server'}
                    </button>
                    {editingMcpId && (
                      <button
                        type="button"
                        onClick={resetMcpForm}
                        className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>

                {!isTauriRuntime() && (
                  <div className="flex items-center gap-2 text-[12px] text-[var(--text-muted)]">
                    <Zap className="h-3.5 w-3.5" />
                    MCP connections run inside the Tauri desktop runtime.
                  </div>
                )}
              </div>
  );
}
