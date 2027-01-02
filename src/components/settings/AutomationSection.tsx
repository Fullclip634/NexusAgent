import { useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Clock, Copy, Plus, QrCode, RefreshCw, Trash2 } from 'lucide-react';
import { copyTextToClipboard } from '../../lib/clipboard';
import { createId } from '../../lib/diffUtils';
import { buildRemoteQrSvg, generateRemoteToken } from '../../lib/remoteAccess';
import { computeNextRunAt, describeSchedule, MAX_INTERVAL_MINUTES } from '../../lib/scheduledTasks';
import { runScheduledTask } from '../../lib/scheduledRunner';
import { isTauriRuntime, setBackgroundMode } from '../../lib/tauriBridge';
import { toErrorMessage } from '../../lib/errors';
import { useAppStore } from '../../store/useAppStore';
import type { ScheduledTask, ScheduledTaskSchedule } from '../../types';

interface RemoteInfo {
  port: number;
  token: string;
  urls: string[];
  certFingerprint?: string;
  tls?: boolean;
}

interface RemoteStatus {
  running: boolean;
  port: number | null;
  token: string | null;
  urls: string[];
  certFingerprint: string | null;
  tls: boolean;
}

function formatWhen(ms: number | null): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const inputClass =
  'w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]';
const primaryButtonClass =
  'inline-flex items-center gap-1.5 rounded-md bg-[var(--primary-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--primary-fg)] transition-colors hover:bg-[var(--primary-hover)] disabled:opacity-50';
const ghostButtonClass =
  'inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] px-2.5 py-1.5 text-[12px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)]/50 hover:text-[var(--text-primary)] disabled:opacity-50';

/**
 * Settings → Automation: local scheduled prompt tasks and the LAN remote
 * console (HTTPS + token-protected link + QR code). Both run entirely on this machine.
 */
export function AutomationSection() {
  const tasks = useAppStore((s) => s.scheduledTasks);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const keepRunningInBackground = useAppStore(
    (s) => s.settings.keepRunningInBackground ?? false,
  );
  const saveScheduledTask = useAppStore((s) => s.saveScheduledTask);
  const deleteScheduledTask = useAppStore((s) => s.deleteScheduledTask);
  const toggleScheduledTask = useAppStore((s) => s.toggleScheduledTask);
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [kind, setKind] = useState<'interval' | 'daily'>('interval');
  const [minutes, setMinutes] = useState('60');
  const [time, setTime] = useState('09:00');
  const [formError, setFormError] = useState('');

  const [portText, setPortText] = useState('8765');
  const [token, setToken] = useState(() => generateRemoteToken());
  const [remote, setRemote] = useState<RemoteInfo | null>(null);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [remoteError, setRemoteError] = useState('');
  const [copied, setCopied] = useState(false);
  const desktop = isTauriRuntime();

  useEffect(() => {
    if (!desktop) return;
    let cancelled = false;
    void invoke<RemoteStatus>('remote_access_status')
      .then((status) => {
        if (cancelled || !status.running || !status.port) return;
        // Restore the running server's token, HTTPS URLs, and certificate fingerprint
        // so reopening Settings keeps the QR code and link visible.
        setPortText(String(status.port));
        if (status.token) setToken(status.token);
        setRemote({
          port: status.port,
          token: status.token ?? '',
          urls: status.urls ?? [],
          certFingerprint: status.certFingerprint ?? undefined,
          tls: status.tls,
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [desktop]);

  const link = remote?.urls[0] ?? '';
  const qrDataUrl = useMemo(() => {
    if (!link) return '';
    try {
      // Rendered as an <img> data URL (allowed by CSP img-src data:) so no raw HTML is injected.
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(buildRemoteQrSvg(link))}`;
    } catch {
      return '';
    }
  }, [link]);

  const handleAdd = () => {
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) {
      setFormError('Write the prompt NexusAgent should send.');
      return;
    }
    let schedule: ScheduledTaskSchedule;
    if (kind === 'interval') {
      const value = Math.floor(Number(minutes));
      if (!Number.isFinite(value) || value < 1 || value > MAX_INTERVAL_MINUTES) {
        setFormError('Interval must be between 1 minute and 7 days (10080 minutes).');
        return;
      }
      schedule = { kind: 'interval', minutes: value };
    } else {
      if (!/^\d{2}:\d{2}$/.test(time)) {
        setFormError('Pick a time of day.');
        return;
      }
      schedule = { kind: 'daily', time };
    }
    if (!computeNextRunAt(schedule, Date.now())) {
      setFormError('That schedule is not valid.');
      return;
    }
    const task: ScheduledTask = {
      id: createId('task'),
      name: name.trim() || trimmedPrompt.slice(0, 40),
      prompt: trimmedPrompt,
      schedule,
      enabled: true,
      createdAt: Date.now(),
      nextRunAt: null,
      lastRunAt: null,
    };
    saveScheduledTask(task);
    setName('');
    setPrompt('');
    setFormError('');
  };

  const handleStart = async () => {
    setRemoteError('');
    if (!desktop) {
      setRemoteError('Remote control is available in the desktop app.');
      return;
    }
    const port = Number(portText);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      setRemoteError('Choose a port between 1024 and 65535.');
      return;
    }
    setRemoteBusy(true);
    try {
      const info = await invoke<RemoteInfo>('remote_access_start', { port, token });
      setRemote(info);
    } catch (err) {
      setRemoteError(String(err));
    } finally {
      setRemoteBusy(false);
    }
  };

  const handleStop = async () => {
    setRemoteBusy(true);
    try {
      if (desktop) await invoke('remote_access_stop');
      setRemote(null);
      setCopied(false);
      setToken(generateRemoteToken());
    } catch (err) {
      setRemoteError(String(err));
    } finally {
      setRemoteBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!link) return;
    const ok = await copyTextToClipboard(link);
    setCopied(ok);
    if (ok) window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="space-y-5" data-testid="automation-section">
      <div>
        <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">Automation</h3>
        <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
          Scheduled prompts and remote control. Both run locally while NexusAgent is open.
        </p>
      </div>

      <section className="rounded-lg border border-[var(--border-subtle)] p-3.5">
        <div className="flex items-start gap-2">
          <Clock className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
          <div>
            <h4 className="text-[13px] font-semibold text-[var(--text-primary)]">Scheduled tasks</h4>
            <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
              NexusAgent sends the prompt in a new thread at the chosen time. Tasks only run while
              the app is open; nothing is sent to a server.
            </p>
          </div>
        </div>

        <label className="mt-3 flex min-h-7 items-start gap-2 text-[12px] text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={keepRunningInBackground}
            onChange={(e) => {
              const enabled = e.target.checked;
              updateSettings({ keepRunningInBackground: enabled });
              void setBackgroundMode(enabled).catch((err) => {
                setRemoteError(
                  toErrorMessage(err, 'Could not change background mode.'),
                );
              });
            }}
            className="mt-0.5 h-4 w-4 shrink-0"
          />
          <span>
            <span className="font-medium text-[var(--text-primary)]">
              Keep running in the background
            </span>
            <span className="mt-0.5 block text-[11px] leading-snug text-[var(--text-muted)]">
              Closing the window hides it and leaves a tray icon, so scheduled tasks keep firing.
              Use the tray icon to reopen the window or quit. Off by default.
            </span>
          </span>
        </label>

        <div className="mt-3 grid gap-2">
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block text-[11px] text-[var(--text-muted)]">
              Name
              <input
                aria-label="Scheduled task name"
                className={`${inputClass} mt-1`}
                placeholder="Morning summary"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block text-[11px] text-[var(--text-muted)]">
                Schedule
                <select
                  aria-label="Schedule type"
                  className={`${inputClass} mt-1`}
                  value={kind}
                  onChange={(e) => setKind(e.target.value === 'daily' ? 'daily' : 'interval')}
                >
                  <option value="interval">Every…</option>
                  <option value="daily">Daily at…</option>
                </select>
              </label>
              {kind === 'interval' ? (
                <label className="block text-[11px] text-[var(--text-muted)]">
                  Minutes
                  <input
                    aria-label="Interval minutes"
                    className={`${inputClass} mt-1`}
                    type="number"
                    min={1}
                    max={MAX_INTERVAL_MINUTES}
                    value={minutes}
                    onChange={(e) => setMinutes(e.target.value)}
                  />
                </label>
              ) : (
                <label className="block text-[11px] text-[var(--text-muted)]">
                  Time
                  <input
                    aria-label="Daily run time"
                    className={`${inputClass} mt-1`}
                    type="time"
                    value={time}
                    onChange={(e) => setTime(e.target.value)}
                  />
                </label>
              )}
            </div>
          </div>
          <label className="block text-[11px] text-[var(--text-muted)]">
            Prompt
            <textarea
              aria-label="Scheduled task prompt"
              className={`${inputClass} mt-1 min-h-[64px] resize-y`}
              placeholder="Summarize today's changes in this workspace and list anything that needs attention."
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
          </label>
          {formError && <p className="text-[11px] text-[var(--danger)]">{formError}</p>}
          <div>
            <button type="button" className={primaryButtonClass} onClick={handleAdd}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Add scheduled task
            </button>
          </div>
        </div>

        {tasks.length > 0 && (
          <ul className="mt-3 space-y-2" aria-label="Scheduled tasks">
            {tasks.map((task) => (
              <li
                key={task.id}
                className="flex flex-wrap items-start justify-between gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2"
                data-testid="scheduled-task-row"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                    {task.name}
                  </p>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {describeSchedule(task.schedule)} · Next: {task.enabled ? formatWhen(task.nextRunAt) : 'paused'}
                  </p>
                  {task.lastStatus && (
                    <p className="truncate text-[11px] text-[var(--text-muted)]">
                      Last: {formatWhen(task.lastRunAt)} — {task.lastStatus}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={task.enabled}
                    aria-label={`${task.enabled ? 'Pause' : 'Resume'} ${task.name}`}
                    className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
                      task.enabled
                        ? 'bg-[var(--primary-bg)] shadow-[inset_0_0_0_1px_var(--primary-bg)]'
                        : 'bg-[var(--bg-elevated-hover)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                    }`}
                    onClick={() => toggleScheduledTask(task.id)}
                  >
                    <span
                      className={`absolute top-0.5 h-4 w-4 rounded-full transition-all ${
                        task.enabled
                          ? 'left-[18px] bg-[var(--primary-fg)]'
                          : 'left-0.5 bg-[var(--text-muted)]'
                      }`}
                    />
                  </button>
                  <button
                    type="button"
                    className={ghostButtonClass}
                    onClick={() => void runScheduledTask(task.id, { manual: true })}
                  >
                    Run now
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${task.name}`}
                    className={ghostButtonClass}
                    onClick={() => deleteScheduledTask(task.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-lg border border-[var(--border-subtle)] p-3.5">
        <div className="flex items-start gap-2">
          <QrCode className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
          <div>
            <h4 className="text-[13px] font-semibold text-[var(--text-primary)]">
              Remote control (LAN, HTTPS)
            </h4>
            <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
              Scan the QR code or open the encrypted link on a phone on the same Wi-Fi to open the
              real NexusAgent UI mirrored from this desktop: live threads, messages and a composer
              that sends, stops and switches threads here. Free and local — no account, no cloud
              relay.
            </p>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className="block text-[11px] text-[var(--text-muted)]">
            Port
            <input
              aria-label="Remote control port"
              className={`${inputClass} mt-1 w-28`}
              type="number"
              min={1024}
              max={65535}
              value={portText}
              disabled={Boolean(remote)}
              onChange={(e) => setPortText(e.target.value)}
            />
          </label>
          {!remote ? (
            <>
              <button
                type="button"
                className={primaryButtonClass}
                disabled={remoteBusy}
                onClick={() => void handleStart()}
              >
                Start remote control
              </button>
              <button
                type="button"
                className={ghostButtonClass}
                title="Generate a new session token"
                onClick={() => setToken(generateRemoteToken())}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                New token
              </button>
            </>
          ) : (
            <button
              type="button"
              className={ghostButtonClass}
              disabled={remoteBusy}
              onClick={() => void handleStop()}
            >
              Stop remote control
            </button>
          )}
        </div>

        {remoteError && <p className="mt-2 text-[11px] text-[var(--danger)]">{remoteError}</p>}
        {!desktop && (
          <p className="mt-2 text-[11px] text-[var(--text-muted)]">
            Browser preview: starting the LAN server requires the desktop app.
          </p>
        )}

        {remote && (
          <div className="mt-3 space-y-2" data-testid="remote-control-active">
            <p className="text-[11px] text-[var(--warning)]">
              Encrypted (HTTPS) with a temporary self-signed certificate. Your phone browser will
              show a one-time warning — verify the fingerprint below before continuing. Anyone with
              this link can send prompts, change the model or permissions, and approve tool actions
              (Allow/Deny) while remote control is running.
            </p>
            {qrDataUrl && (
              <div className="inline-block rounded-lg bg-white p-2">
                <img
                  src={qrDataUrl}
                  alt="QR code to open the remote console"
                  data-testid="remote-qr"
                  className="h-40 w-40"
                />
              </div>
            )}
            {link ? (
              <div className="flex flex-wrap items-center gap-2">
                <code
                  className="max-w-full break-all rounded bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-secondary)]"
                  data-testid="remote-link"
                >
                  {link}
                </code>
                <button type="button" className={ghostButtonClass} onClick={() => void handleCopy()}>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  {copied ? 'Copied' : 'Copy link'}
                </button>
              </div>
            ) : (
              <p className="text-[11px] text-[var(--text-muted)]">
                Remote control is already running on port {remote.port}. Stop it to see a fresh link.
              </p>
            )}
            {remote.certFingerprint && (
              <div className="space-y-1">
                <p className="text-[11px] text-[var(--text-muted)]">
                  Certificate fingerprint (SHA-256)
                </p>
                <code
                  className="block max-w-full break-all rounded bg-[var(--bg-canvas)] px-2 py-1 font-mono text-[11px] text-[var(--text-secondary)]"
                  data-testid="remote-fingerprint"
                >
                  {remote.certFingerprint}
                </code>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
