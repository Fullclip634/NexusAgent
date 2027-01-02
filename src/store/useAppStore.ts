import { create } from 'zustand';
import type { } from '../lib/diagnostics';
import { CLI_TOOL_KEYS } from '../providers';
import { DEFAULT_SETTINGS,
  type AppState,
  initialStarter,
  initialArtifact } from './storeSupport';
export { deriveThreadTitle } from './storeSupport';

import { createStoreRuntime } from './storeRuntime';

import { createSettingsActions } from './slices/settingsActions';
import { createUiActions } from './slices/uiActions';
import { createCliActions } from './slices/cliActions';
import { createWorkspaceActions } from './slices/workspaceActions';
import { createThreadsActions } from './slices/threadsActions';
import { createTasksActions } from './slices/tasksActions';
import { createScheduleActions } from './slices/scheduleActions';
import { createGoalActions } from './slices/goalActions';
import { createCheckpointsActions } from './slices/checkpointsActions';

export const useAppStore = create<AppState>((set, get) => {
  const rt = createStoreRuntime(set, get);

  return {
  hydrated: false,
  settings: DEFAULT_SETTINGS,
  keychainBackend: 'OS Keychain',
  keychainAvailable: true,
  apiKeyErrors: {},
  threads: [initialStarter],
  activeThreadId: initialStarter.id,
  workspacePath: null,
  fileTree: [],
  isLoadingTree: false,
  customAgents: [],
  customAgentErrors: [],
  skills: [],
  attachedFiles: [],
  pendingImages: [],
  pendingDocuments: [],

  cliStatuses: CLI_TOOL_KEYS.map((key) => ({
    provider: key,
    binaryName:
      key === 'antigravity'
        ? 'agy'
        : key === 'codebuddy'
          ? 'codebuddy'
          : key === 'cursor'
            ? 'cursor-agent'
            : key,
    resolvedPath: null,
    installed: false,
    version: null,
    loginCommand:
      key === 'claude'
        ? 'claude auth login'
        : key === 'opencode'
          ? 'opencode auth login'
          : key === 'cline'
            ? 'cline auth'
            : key === 'gemini'
              ? 'gemini'
              : key === 'kilo'
                ? 'kilo auth login'
                : key === 'pi'
                  ? 'pi'
                  : key === 'hermes'
                    ? 'hermes auth'
                    : key === 'cursor'
                      ? 'cursor-agent login'
                      : key === 'antigravity'
                        ? 'agy login'
                        : key === 'codebuddy'
                          ? 'codebuddy'
                          : `${key} login`,
    authHint:
      key === 'codebuddy'
        ? 'Run `codebuddy`, then use `/login` (or set CODEBUDDY_API_KEY / CODEBUDDY_AUTH_TOKEN).'
        : `Run the sign-in command in your terminal.`,
    auth: 'unknown',
    authDetail: null,
    authMethod: null,
    loginExpiresAt: null,
    models: [],
    modelsError: null,
    capabilities: {
      modelFlag: null,
      effortFlag: null,
      effortValues: [],
      supportsStreamJson: false,
      supportsModelListing: false,
      rawHelpAvailable: false,
    },
    checkedAt: 0,
  })),
  isDetectingClis: false,
  cliDetectError: null,
  cliAuthBusy: {},
  cliInstallPlans: {},
  cliInstall: null,
  mcpStatus: null,
  cliContextWindows: {},
  connectionChecks: {},
  cliUsage: {},
  cliUsageLoading: {},

  isSidebarOpen: true,
  isDrawerOpen: false,
  drawerTab: 'preview',
  isTerminalOpen: false,
  activeArtifact: initialArtifact,
  inspector: null,
  editorTabs: [],
  isSettingsOpen: false,
  settingsTab: null,
  isCheckpointsOpen: false,
  isHelpOpen: false,
  paletteMode: null,
  backgroundTasks: [],
  scheduledTasks: [],
  runningThreadIds: [],
  runStates: {},
  threadQueues: {},
  isCompacting: false,
  pendingApproval: null,
  remoteNotice: null,
  pendingConfirm: null,
  toasts: [],
  recentErrors: [],
  redoStack: [],
    ...createSettingsActions(set, get),
    ...createUiActions(set, get),
    ...createCliActions(set, get),
    ...createWorkspaceActions(set, get),
    ...createThreadsActions(set, get, rt),
    ...createTasksActions(set, get),
    ...createScheduleActions(set, get),
  ...createGoalActions(set, get),
    ...createCheckpointsActions(set, get),
  };
});
