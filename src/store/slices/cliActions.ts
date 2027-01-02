import { createId } from '../../lib/diffUtils';
import { toErrorMessage } from '../../lib/errors';
import { mergeRateLimitWindows } from '../../lib/cliUsage';
import { writePersistedValue } from '../../lib/storage';
import type { } from '../../lib/diagnostics';
import { cancelCliInstall as cancelCliInstallRequest,
  CLI_TOOL_KEYS,
  detectCliStatus,
  detectCliTools,
  fetchCliUsage,
  installCliTool,
  launchCliLogin,
  launchCliLogout,
  listenCliInstallProgress,
  planCliInstalls } from '../../providers';
import { CLI_TOOL_LABELS } from '../../lib/cliStatus';
import type {
  CliInstallPlan,
  CliStatus,
  CliUsageSnapshot,
  CliToolKey,
} from '../../types';
import { STORAGE_KEY_CLI_USAGE,
  STORAGE_KEY_CLI_CONTEXT_WINDOWS,
  retargetUntouchedThread,
  type AppState,
  persistThreads } from '../storeSupport';
export { deriveThreadTitle } from '../storeSupport';


import type { StoreGet, StoreSet, } from '../storeRuntime';

export function createCliActions(set: StoreSet, get: StoreGet): Pick<AppState, 'detectClis' | 'launchLogin' | 'launchLogout' | 'switchCliAccount' | 'loadCliInstallPlans' | 'startCliInstall' | 'cancelCliInstall' | 'clearCliInstall' | 'recordCliContextWindow' | 'recordCliRateLimits' | 'refreshCliUsage'> {
  return {
  detectClis: async () => {
    set({ isDetectingClis: true });
    try {
      const cli = get().settings.cliProviders;
      const customPaths: Partial<Record<CliToolKey, string>> = {};
      for (const key of CLI_TOOL_KEYS) {
        const path = cli[key]?.binaryPath.trim();
        if (path) customPaths[key] = path;
      }
      const statuses = await detectCliTools(customPaths);
      const state = get();
      const nextThreads = state.threads.map((thread) => {
        if (thread.id !== state.activeThreadId) return thread;
        return retargetUntouchedThread(thread, state.settings, statuses) ?? thread;
      });
      const retargeted = nextThreads.some((thread, index) => thread !== state.threads[index]);
      set({
        cliStatuses: statuses,
        isDetectingClis: false,
        cliDetectError: null,
        ...(retargeted ? { threads: nextThreads } : {}),
      });
      if (retargeted) persistThreads(nextThreads, state.activeThreadId);
    } catch (err) {
      // Detection failure must never look like "every CLI is missing": keep the
      // last known statuses, record the reason, and tell the user.
      const detail = toErrorMessage(err, 'Local AI app detection failed.');
      set({ isDetectingClis: false, cliDetectError: detail });
      get().pushToast('error', `Could not detect local AI apps: ${detail}`);
    }
  },
  launchLogin: async (tool) => {
    const setBusy = (value: 'signing_in' | null) => {
      set((state) => {
        const next = { ...state.cliAuthBusy };
        if (value) next[tool] = value;
        else delete next[tool];
        return { cliAuthBusy: next };
      });
    };
    setBusy('signing_in');
    try {
      const customPath = get().settings.cliProviders[tool].binaryPath;
      const message = await launchCliLogin(tool, customPath);
      get().pushToast(
        'info',
        `${message} Finish signing in there — NexusAgent re-checks the connection automatically.`,
      );
      // Login happens in an external terminal/browser and often takes longer
      // than a few seconds. Poll only this CLI with a gentle backoff until it
      // reports connected (up to ~5 minutes), so a slow sign-in is still picked
      // up without the user pressing Re-detect or re-probing every other CLI.
      let attempts = 0;
      const maxAttempts = 24;
      const delays = [4000, 4000, 7000, 10000];
      const poll = async () => {
        if (attempts >= maxAttempts) {
          setBusy(null);
          return;
        }
        attempts += 1;
        try {
          const status = await detectCliStatus(tool, customPath);
          if (status) {
            set((state) => ({
              cliStatuses: state.cliStatuses.some((item) => item.provider === tool)
                ? state.cliStatuses.map((item) => (item.provider === tool ? status : item))
                : [...state.cliStatuses, status],
            }));
            if (status.installed && status.auth === 'signed_in') {
              setBusy(null);
              return;
            }
          }
        } catch {
          // Keep polling; a transient probe failure should not end the watch.
        }
        if (attempts >= maxAttempts) {
          setBusy(null);
          return;
        }
        const delay = delays[attempts - 1] ?? 15000;
        setTimeout(() => {
          void poll();
        }, delay);
      };
      setTimeout(() => {
        void poll();
      }, delays[0]);
    } catch (err) {
      setBusy(null);
      get().pushToast(
        'error',
        toErrorMessage(err, `Unable to start sign-in for ${tool}.`),
      );
    }
  },
  launchLogout: async (tool) => {
    set((state) => ({ cliAuthBusy: { ...state.cliAuthBusy, [tool]: 'signing_out' } }));
    try {
      const customPath = get().settings.cliProviders[tool].binaryPath;
      const result = await launchCliLogout(tool, customPath);
      get().pushToast(
        'success',
        result.message || `${CLI_TOOL_LABELS[tool]} signed out.`,
      );
      const applyStatus = (status: CliStatus) => {
        set((state) => ({
          cliStatuses: state.cliStatuses.some((item) => item.provider === tool)
            ? state.cliStatuses.map((item) => (item.provider === tool ? status : item))
            : [...state.cliStatuses, status],
        }));
      };
      // Re-probe auth, models and context window, then refresh account usage.
      if (result.interactive) {
        // The logout runs in an external terminal (provider picker/prompt): poll
        // this CLI until it reports a non signed-in state (up to ~2 minutes).
        for (let attempt = 0; attempt < 40; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 3000));
          try {
            const status = await detectCliStatus(tool, customPath);
            if (status) {
              applyStatus(status);
              if (status.auth !== 'signed_in') break;
            }
          } catch {
            // Keep polling; a transient probe failure should not end the watch.
          }
        }
      } else {
        const status = await detectCliStatus(tool, customPath);
        if (status) applyStatus(status);
      }
      try {
        await get().refreshCliUsage(tool);
      } catch {
        // Usage refresh is best-effort after sign-out.
      }
      return true;
    } catch (err) {
      get().pushToast(
        'error',
        toErrorMessage(err, `Unable to sign out of ${CLI_TOOL_LABELS[tool]}.`),
      );
      return false;
    } finally {
      set((state) => {
        const next = { ...state.cliAuthBusy };
        delete next[tool];
        return { cliAuthBusy: next };
      });
    }
  },
  switchCliAccount: async (tool) => {
    const signedOut = await get().launchLogout(tool);
    if (signedOut) await get().launchLogin(tool);
  },
  loadCliInstallPlans: async () => {
    try {
      const plans = await planCliInstalls();
      const next: Partial<Record<CliToolKey, CliInstallPlan>> = {};
      for (const plan of plans) next[plan.provider] = plan;
      set({ cliInstallPlans: next });
    } catch {
      // Install planning is advisory (it probes npm); keep the last known plans.
    }
  },
  startCliInstall: async (tool) => {
    if (get().cliInstall?.phase === 'running') return;
    const installId = createId('cli-install');
    const label = CLI_TOOL_LABELS[tool];
    set({
      cliInstall: {
        provider: tool,
        installId,
        phase: 'running',
        lines: [],
        message: null,
      },
    });
    let unlisten: (() => void) | null = null;
    try {
      unlisten = await listenCliInstallProgress((event) => {
        if (event.installId !== installId) return;
        set((state) => {
          const current = state.cliInstall;
          if (!current || current.installId !== installId) return {};
          return {
            cliInstall: {
              ...current,
              lines: [...current.lines, event.line].slice(-120),
            },
          };
        });
      });
      const result = await installCliTool(tool, installId);
      if (result.success) {
        set((state) =>
          state.cliInstall?.installId === installId
            ? {
                cliInstall: {
                  ...state.cliInstall,
                  phase: 'done',
                  message: 'Installed. Checking the connection…',
                },
              }
            : {},
        );
        await get().detectClis();
        const detected = get().cliStatuses.find((item) => item.provider === tool)?.installed;
        if (detected) {
          set({ cliInstall: null });
          get().pushToast('success', `${label} installed and detected.`);
        } else {
          set((state) =>
            state.cliInstall?.installId === installId
              ? {
                  cliInstall: {
                    ...state.cliInstall,
                    phase: 'done',
                    message:
                      'npm finished, but NexusAgent still cannot find this CLI. Check the log, or set its program path under Advanced.',
                  },
                }
              : {},
          );
          get().pushToast(
            'info',
            `${label} was installed, but it is not detected yet. Check its program path in Settings.`,
          );
        }
      } else if (result.cancelled) {
        set((state) =>
          state.cliInstall?.installId === installId
            ? {
                cliInstall: {
                  ...state.cliInstall,
                  phase: 'cancelled',
                  message: result.message,
                },
              }
            : {},
        );
        get().pushToast('info', `${label} installation cancelled.`);
      } else {
        set((state) =>
          state.cliInstall?.installId === installId
            ? {
                cliInstall: {
                  ...state.cliInstall,
                  phase: 'failed',
                  message: result.message,
                  lines:
                    result.outputTail.length > 0
                      ? result.outputTail.slice(-120)
                      : state.cliInstall.lines,
                },
              }
            : {},
        );
        get().pushToast('error', `${label} was not installed. ${result.message}`);
      }
    } catch (err) {
      const message = toErrorMessage(err, `Unable to install ${label}.`);
      set((state) =>
        state.cliInstall?.installId === installId
          ? { cliInstall: { ...state.cliInstall, phase: 'failed', message } }
          : {},
      );
      get().pushToast('error', message);
      // npm may be missing or was just installed; refresh the plan so the card
      // shows the right guidance.
      void get().loadCliInstallPlans();
    } finally {
      unlisten?.();
    }
  },
  cancelCliInstall: async () => {
    const current = get().cliInstall;
    if (!current || current.phase !== 'running') return;
    try {
      await cancelCliInstallRequest(current.installId);
    } catch (err) {
      get().pushToast('error', toErrorMessage(err, 'Unable to cancel the installation.'));
    }
  },
  clearCliInstall: () => set({ cliInstall: null }),
  recordCliContextWindow: (providerId, model, contextWindow) => {
    const clean = contextWindow.trim();
    if (!clean) return;
    const key = `${providerId}::${model.trim()}`;
    const prev = get().cliContextWindows;
    if (prev[key] === clean) return;
    const next = { ...prev, [key]: clean };
    set({ cliContextWindows: next });
    void writePersistedValue(STORAGE_KEY_CLI_CONTEXT_WINDOWS, next);
  },
  recordCliRateLimits: (tool, windows) => {
    if (windows.length === 0) return;
    const prev = get().cliUsage;
    const existing = prev[tool];
    const snapshot: CliUsageSnapshot = {
      provider: tool,
      windows: mergeRateLimitWindows(existing?.windows ?? [], windows),
      plan: existing?.plan ?? null,
      summaryText: existing?.summaryText ?? null,
      error: null,
      source: 'live',
      fetchedAt: Date.now(),
    };
    const next = { ...prev, [tool]: snapshot };
    set({ cliUsage: next });
    void writePersistedValue(STORAGE_KEY_CLI_USAGE, next);
  },
  refreshCliUsage: async (tool) => {
    if (get().cliUsageLoading[tool]) return;
    set((state) => ({
      cliUsageLoading: { ...state.cliUsageLoading, [tool]: true },
    }));
    try {
      const customPath = get().settings.cliProviders[tool]?.binaryPath;
      const snapshot = await fetchCliUsage(tool, customPath);
      const prev = get().cliUsage[tool];
      let merged: CliUsageSnapshot;
      if (snapshot.error && snapshot.windows.length === 0 && prev) {
        merged = {
          ...prev,
          error: snapshot.error,
          fetchedAt: snapshot.fetchedAt || Date.now(),
        };
      } else if (snapshot.error && snapshot.windows.length === 0) {
        merged = snapshot;
      } else {
        const windows = mergeRateLimitWindows(prev?.windows ?? [], snapshot.windows);
        merged = {
          ...snapshot,
          provider: tool,
          windows,
          plan: snapshot.plan ?? prev?.plan ?? null,
          summaryText: snapshot.summaryText ?? prev?.summaryText ?? null,
          // Keep the live source when a text-only refresh (Claude `/usage`)
          // leaves previously reported limit windows in place.
          source:
            snapshot.windows.length > 0
              ? snapshot.source
              : (prev?.source ?? snapshot.source),
        };
      }
      const next = { ...get().cliUsage, [tool]: merged };
      set({ cliUsage: next });
      void writePersistedValue(STORAGE_KEY_CLI_USAGE, next);
    } catch (err) {
      const prev = get().cliUsage[tool];
      const message = toErrorMessage(err, `Could not read ${tool} usage.`);
      const merged: CliUsageSnapshot = {
        ...(prev ?? {
          provider: tool,
          windows: [],
          plan: null,
          summaryText: null,
          source: 'cli' as const,
          fetchedAt: 0,
        }),
        error: message,
        fetchedAt: Date.now(),
      };
      const next = { ...get().cliUsage, [tool]: merged };
      set({ cliUsage: next });
      void writePersistedValue(STORAGE_KEY_CLI_USAGE, next);
    } finally {
      set((state) => ({
        cliUsageLoading: { ...state.cliUsageLoading, [tool]: false },
      }));
    }
  },
  };
}
