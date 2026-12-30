import {
  ArrowLeftRight,
  ChevronRight,
  FolderOpen,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
} from 'lucide-react';
import { cliStatusDotClass, getCliConnectionState } from '../../lib/cliStatus';
import { isTauriRuntime } from '../../lib/tauriBridge';
import { CLI_TOOL_KEYS } from '../../providers';
import { useAppStore } from '../../store/useAppStore';
import type { CliToolKey } from '../../types';
import { CliInstallBox } from '../CliInstallBox';
import { ProviderBadge } from '../ProviderIcon';
import { CLI_META, type CliPreview } from './cliMeta';

interface LocalAppsSectionProps {
  cliPreviews: Partial<Record<CliToolKey, CliPreview>>;
  onBrowseBinary: (key: CliToolKey) => void;
}

/**
 * Settings → Local AI apps: detection status per CLI, sign-in / sign-out /
 * switch-account actions, install instructions and the per-CLI advanced
 * overrides (program path, launch flags, model/effort flags, timeout).
 */
export function LocalAppsSection({ cliPreviews, onBrowseBinary }: LocalAppsSectionProps) {
  const isDetectingClis = useAppStore((s) => s.isDetectingClis);
  const cliStatuses = useAppStore((s) => s.cliStatuses);
  const cliProviders = useAppStore((s) => s.settings.cliProviders);
  const cliAuthBusy = useAppStore((s) => s.cliAuthBusy) ?? {};
  const detectClis = useAppStore((s) => s.detectClis);
  const loadCliInstallPlans = useAppStore((s) => s.loadCliInstallPlans);
  const launchLogin = useAppStore((s) => s.launchLogin);
  const launchLogout = useAppStore((s) => s.launchLogout);
  const switchCliAccount = useAppStore((s) => s.switchCliAccount);
  const updateCliSettings = useAppStore((s) => s.updateCliSettings);

  return (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                      Local AI apps
                    </h3>
                    <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                      Use the AI CLI tools you already have — no API key needed.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={isDetectingClis || !isTauriRuntime()}
                    title={
                      !isTauriRuntime()
                        ? 'Local AI apps are detected in the NexusAgent desktop app only'
                        : undefined
                    }
                    onClick={() => {
                      void detectClis();
                      void loadCliInstallPlans();
                    }}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${isDetectingClis ? 'animate-spin' : ''}`}
                    />
                    Re-detect
                  </button>
                </div>

                {!isTauriRuntime() && (
                  <div
                    role="note"
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12px] leading-relaxed text-[var(--text-secondary)]"
                  >
                    Local AI apps are detected in the NexusAgent desktop app only. In browser
                    preview, connect an AI provider (for example OpenRouter) instead.
                  </div>
                )}

                {isTauriRuntime() && CLI_TOOL_KEYS.map((key) => {
                  const status = cliStatuses.find((s) => s.provider === key);
                  const cfg = cliProviders[key];
                  const meta = CLI_META[key];
                  const connection = !isTauriRuntime()
                    ? {
                        key: 'not_installed' as const,
                        label: 'Desktop app only',
                        detail:
                          'Local AI app detection runs in the NexusAgent desktop app.',
                        tone: 'muted' as const,
                        canSignIn: false,
                      }
                    : getCliConnectionState(status, isDetectingClis);

                  return (
                    <div
                      key={key}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <ProviderBadge providerId={key} size={26} />
                          <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                            {meta.title}
                          </span>
                          <span
                            className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]"
                            title={connection.detail}
                          >
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${cliStatusDotClass(connection.tone)}`}
                              aria-hidden="true"
                            />
                            {connection.label}
                          </span>
                          {status?.version && (
                            <span className="font-mono text-[11px] text-[var(--text-muted)]">
                              {status.version}
                            </span>
                          )}
                        </div>

                        {(() => {
                          const busy = cliAuthBusy[key];
                          if (busy) {
                            return (
                              <span
                                role="status"
                                aria-live="polite"
                                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-secondary)]"
                              >
                                <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                                {busy === 'signing_in' ? 'Signing in…' : 'Signing out…'}
                              </span>
                            );
                          }
                          if (connection.canSignIn) {
                            return (
                              <button
                                type="button"
                                disabled={!isTauriRuntime() || !status?.installed}
                                title={
                                  !isTauriRuntime()
                                    ? 'Signing in opens an external terminal and requires the Tauri desktop app'
                                    : !status?.installed
                                      ? 'CLI not detected — install it or set the binary path first'
                                      : `Run ${status?.loginCommand ?? 'login'} in a terminal`
                                }
                                onClick={() => void launchLogin(key)}
                                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                <LogIn className="h-3 w-3 text-[var(--accent)]" />
                                Sign in
                              </button>
                            );
                          }
                          if (connection.key === 'connected') {
                            return (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={!isTauriRuntime() || !status?.installed}
                                  title="Sign out of this CLI and clear its stored credentials"
                                  onClick={() => void launchLogout(key)}
                                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  <LogOut className="h-3 w-3 text-[var(--text-muted)]" />
                                  Sign out
                                </button>
                                <button
                                  type="button"
                                  disabled={!isTauriRuntime() || !status?.installed}
                                  title="Sign out, then sign in with another account"
                                  onClick={() => void switchCliAccount(key)}
                                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  <ArrowLeftRight className="h-3 w-3" />
                                  Switch account
                                </button>
                              </div>
                            );
                          }
                          return null;
                        })()}
                      </div>

                      {!status?.installed && (
                        <CliInstallBox tool={key} title={meta.title} />
                      )}

                      {connection.key !== 'connected' && status?.installed && (
                        <p className="text-[11px] leading-snug text-[var(--text-muted)]">
                          {connection.detail}
                        </p>
                      )}

                      <details className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 px-2.5 py-2">
                        <summary className="flex min-h-7 cursor-pointer select-none items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                          <ChevronRight className="h-3 w-3" />
                          Advanced
                          <span className="font-normal text-[var(--text-muted)]">
                            · program path, launch flags, overrides
                          </span>
                        </summary>
                        <div className="mt-2 space-y-2.5">
                      <div className="grid gap-2 sm:grid-cols-2">
                        <div>
                          <div className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                            Program path (optional)
                          </div>
                          <div className="flex items-center gap-1.5">
                            <input name="settingsmodal-program-path-optional"
                              aria-label="Program path (optional)"
                              type="text"
                              value={cfg.binaryPath}
                              onChange={(e) =>
                                updateCliSettings(key, { binaryPath: e.target.value })
                              }
                              onBlur={() => void detectClis()}
                              placeholder="Detected automatically"
                              className="min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                            />
                            <button
                              type="button"
                              onClick={() => void onBrowseBinary(key)}
                              title="Browse for executable"
                              aria-label={`Browse for ${meta.title} executable`}
                              className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                            >
                              <FolderOpen className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                        <div>
                          <div className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                            Extra launch options (optional)
                          </div>
                          <input name="settingsmodal-extra-launch-options-optional"
                            aria-label="Extra launch options (optional)"
                            type="text"
                            value={cfg.customArgs}
                            onChange={(e) =>
                              updateCliSettings(key, { customArgs: e.target.value })
                            }
                            placeholder="Optional — leave empty for defaults"
                            title={meta.argsHint}
                            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                          />
                        </div>
                      </div>

                      <details className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/50 px-2.5 py-2 text-[11px] text-[var(--text-muted)]">
                        <summary className="flex min-h-7 cursor-pointer select-none items-center font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                          Model &amp; runtime overrides (optional)
                        </summary>
                        <div className="mt-2 grid gap-2 sm:grid-cols-2">
                          <div>
                            <div className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                              Custom models (comma separated)
                            </div>
                            <input name="settingsmodal-custom-models-comma-separated"
                              aria-label="Custom models (comma separated)"
                              type="text"
                              value={cfg.customModels ?? ''}
                              onChange={(e) =>
                                updateCliSettings(key, { customModels: e.target.value })
                              }
                              placeholder="Added to the model picker"
                              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                            />
                          </div>
                          <div>
                            <div className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                              Effort levels override
                            </div>
                            <input name="settingsmodal-effort-levels-override"
                              aria-label="Effort levels override"
                              type="text"
                              value={cfg.effortValues ?? ''}
                              onChange={(e) =>
                                updateCliSettings(key, { effortValues: e.target.value })
                              }
                              placeholder={
                                status?.capabilities?.effortValues?.length
                                  ? `Detected: ${status.capabilities.effortValues.join(', ')}`
                                  : 'Auto-detected from the CLI'
                              }
                              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                            />
                          </div>
                          <div>
                            <div className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                              Run timeout (minutes, 0 = no limit)
                            </div>
                            <input name="settingsmodal-run-timeout-in-minutes"
                              aria-label="Run timeout in minutes"
                              type="number"
                              min={0}
                              value={cfg.timeoutMinutes ?? 0}
                              onChange={(e) =>
                                updateCliSettings(key, {
                                  timeoutMinutes: Math.max(0, Number(e.target.value) || 0),
                                })
                              }
                              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                            />
                          </div>
                          <div>
                            <div className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                              Model flag override
                            </div>
                            <input name="settingsmodal-model-flag-override"
                              aria-label="Model flag override"
                              type="text"
                              value={cfg.modelFlag ?? ''}
                              onChange={(e) =>
                                updateCliSettings(key, { modelFlag: e.target.value })
                              }
                              placeholder={
                                status?.capabilities?.modelFlag
                                  ? `Detected: ${status.capabilities.modelFlag} (type "none" to disable)`
                                  : 'Auto-detected from --help'
                              }
                              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                            />
                          </div>
                          <div>
                            <div className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                              Effort flag override
                            </div>
                            <input name="settingsmodal-effort-flag-override"
                              aria-label="Effort flag override"
                              type="text"
                              title="Flag used to pass the effort level. Use {value} where the level goes, for example -c model_reasoning_effort={value}."
                              value={cfg.effortFlag ?? ''}
                              onChange={(e) =>
                                updateCliSettings(key, { effortFlag: e.target.value })
                              }
                              placeholder={
                                status?.capabilities?.effortFlag
                                  ? `Detected: ${status.capabilities.effortFlag} (type "none" to disable)`
                                  : 'Auto-detected from --help'
                              }
                              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                            />
                          </div>
                          <div>
                            <div className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                              Context window hint
                            </div>
                            <input name="settingsmodal-context-window-hint"
                              aria-label="Context window hint"
                              type="text"
                              value={cfg.contextWindow ?? ''}
                              onChange={(e) =>
                                updateCliSettings(key, { contextWindow: e.target.value })
                              }
                              placeholder="e.g. 200k (optional)"
                              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                            />
                          </div>
                        </div>
                        <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                          Detected from this CLI: model flag{' '}
                          <code className="font-mono">
                            {status?.capabilities?.modelFlag ?? 'none'}
                          </code>{' '}
                          · effort flag{' '}
                          <code className="font-mono">
                            {status?.capabilities?.effortFlag ?? 'none'}
                          </code>{' '}
                          · {status?.models?.length ?? 0} model
                          {(status?.models?.length ?? 0) === 1 ? '' : 's'} discovered
                          {status?.modelsError ? ` · ${status.modelsError}` : ''}
                        </p>
                      </details>

                      <details className="text-[11px] text-[var(--text-muted)]">
                        <summary className="inline-flex min-h-7 cursor-pointer select-none items-center hover:text-[var(--text-secondary)]">
                          Technical details
                        </summary>
                        <div className="mt-1 break-all font-mono">
                          {cliPreviews[key] ? (
                            <>
                              Resolved: {cliPreviews[key]!.binary}{' '}
                              {cliPreviews[key]!.args.join(' ')}
                              {' · '}
                              {cliPreviews[key]!.promptTransport === 'stdin'
                                ? 'Prompt via stdin'
                                : cliPreviews[key]!.promptTransport === 'argv-positional'
                                  ? 'Prompt as final positional argument'
                                  : 'Prompt as CLI argument'}
                            </>
                          ) : (
                            <>Default: {meta.defaultCmd}</>
                          )}
                        </div>
                      </details>
                        </div>
                      </details>
                    </div>
                  );
                })}
              </div>
  );
}
