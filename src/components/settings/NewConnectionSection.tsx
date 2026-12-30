import {
  Eye,
  EyeOff,
  Plus,
  Zap,
} from 'lucide-react';
import {
  isTauriRuntime,
} from '../../lib/tauriBridge';
import {
  API_CONNECTION_PRESETS,
  DEFAULT_DEEPSEEK_CONNECTION_ID,
  getApiConnectionPreset,
} from '../../providers';
import type {
  OpenAIApiStyle,
} from '../../types';
import type { SettingsController } from './useSettingsController';

export function NewConnectionSection({ ctx }: { ctx: SettingsController }) {
  const {
    showKey,
    setShowKey,
    selectTab,
    newPresetKey,
    newConnName,
    setNewConnName,
    newConnBaseUrl,
    setNewConnBaseUrl,
    newConnModel,
    setNewConnModel,
    newConnStyle,
    setNewConnStyle,
    newConnKey,
    setNewConnKey,
    newConnTest,
    setNewConnTest,
    handleNewPresetChange,
    handleTestNewConnection,
    handleCreateConnection,
  } = ctx;

  return (
              <div className="space-y-4">
                <div>
                  <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                    Add OpenAI-compatible connection
                  </h3>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--text-muted)]">
                    Connect DeepSeek, OpenRouter, Groq, Ollama, LM Studio, or any
                    OpenAI-compatible endpoint. Each connection keeps its own base URL,
                    model, and API key — {isTauriRuntime()
                      ? 'stored in your OS keychain.'
                      : 'kept in browser storage in preview (the desktop app uses the OS keychain).'}
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="new-connection-preset"
                    className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]"
                  >
                    Preset
                  </label>
                  <select name="settingsmodal-new-connection-preset"
                    id="new-connection-preset"
                    value={newPresetKey}
                    onChange={(e) => handleNewPresetChange(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  >
                    {API_CONNECTION_PRESETS.map((preset) => (
                      <option key={preset.key} value={preset.key}>
                        {preset.label}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">
                    Presets fill in the base URL and a typical model — you can change both
                    below.
                  </p>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <div className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                      Connection Name
                    </div>
                    <input name="settingsmodal-connection-name"
                      aria-label="Connection name"
                      type="text"
                      value={newConnName}
                      onChange={(e) => setNewConnName(e.target.value)}
                      placeholder={
                        getApiConnectionPreset(newPresetKey)?.name ?? 'DeepSeek Work'
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <div>
                    <div className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                      API Key
                    </div>
                    <div className="relative flex items-center">
                      <input
                        id="new-connection-api-key"
                        name="newConnectionApiKey"
                        aria-label="API key"
                        autoComplete="off"
                        spellCheck={false}
                        type={showKey.__new__ ? 'text' : 'password'}
                        value={newConnKey}
                        onChange={(e) => {
                          setNewConnKey(e.target.value);
                          setNewConnTest(null);
                        }}
                        placeholder={
                          getApiConnectionPreset(newPresetKey)?.keyPlaceholder ??
                          'Bearer token'
                        }
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-2 pl-3 pr-9 font-mono text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setShowKey((state) => ({
                            ...state,
                            __new__: !state.__new__,
                          }))
                        }
                        className="absolute right-1.5 flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        title={showKey.__new__ ? 'Hide key' : 'Show key'}
                        aria-label={showKey.__new__ ? 'Hide API key' : 'Show API key'}
                      >
                        {showKey.__new__ ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                    Base URL
                  </div>
                  <input name="settingsmodal-base-url"
                    aria-label="Base URL"
                    type="text"
                    value={newConnBaseUrl}
                    onChange={(e) => {
                      setNewConnBaseUrl(e.target.value);
                      setNewConnTest(null);
                    }}
                    placeholder="https://api.deepseek.com/v1"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <div className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                      Default Model
                    </div>
                    <input name="settingsmodal-default-model"
                      aria-label="Default model"
                      type="text"
                      value={newConnModel}
                      onChange={(e) => {
                        setNewConnModel(e.target.value);
                        setNewConnTest(null);
                      }}
                      placeholder="deepseek-chat"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <div>
                    <div className="mb-1.5 block text-[12px] font-medium text-[var(--text-primary)]">
                      API Protocol
                    </div>
                    <select name="settingsmodal-api-protocol"
                      aria-label="API protocol"
                      value={newConnStyle}
                      onChange={(e) => {
                        setNewConnStyle(e.target.value as OpenAIApiStyle);
                        setNewConnTest(null);
                      }}
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    >
                      <option value="chat_completions">Chat Completions API</option>
                      <option value="responses">Responses API</option>
                    </select>
                    <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
                      Chat Completions uses <code>/chat/completions</code>; Responses uses{' '}
                      <code>/responses</code>.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCreateConnection()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Connection
                  </button>
                  <button
                    type="button"
                    disabled={newConnTest?.state === 'testing'}
                    onClick={() => void handleTestNewConnection()}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--accent-soft)] disabled:cursor-wait disabled:opacity-60"
                  >
                    <Zap className="h-3.5 w-3.5" />
                    {newConnTest?.state === 'testing' ? 'Testing…' : 'Test connection'}
                  </button>
                  <button
                    type="button"
                    onClick={() => selectTab(DEFAULT_DEEPSEEK_CONNECTION_ID)}
                    className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    Cancel
                  </button>
                  {newConnTest && newConnTest.state !== 'testing' && (
                    <span
                      role={newConnTest.state === 'error' ? 'alert' : 'status'}
                      className={`text-[12px] ${
                        newConnTest.state === 'ok'
                          ? 'text-[var(--success)]'
                          : 'text-[var(--danger)]'
                      }`}
                    >
                      {newConnTest.state === 'ok' ? 'Connection works — ' : ''}
                      {newConnTest.detail}
                    </span>
                  )}
                </div>
              </div>
  );
}
