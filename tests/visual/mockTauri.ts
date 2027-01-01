import type { Page } from '@playwright/test';

/**
 * Mock desktop state for screenshot tests. The real app talks to Rust through
 * `window.__TAURI_INTERNALS__`; installing a stub before the bundle runs lets
 * us drive connected-CLI states in a plain Chromium page. `plugin:store|load`
 * rejects on purpose so settings/threads fall back to localStorage, which the
 * init script seeds first.
 */

const NOW = Date.now();

const EMPTY_CAPS = {
  modelFlag: null,
  effortFlag: null,
  effortValues: [],
  supportsStreamJson: false,
  supportsModelListing: false,
  rawHelpAvailable: false,
};

function status(overrides: Record<string, unknown>) {
  return {
    provider: 'claude',
    binaryName: 'claude',
    resolvedPath: '/usr/local/bin/claude',
    installed: true,
    version: '1.0.0',
    loginCommand: 'claude auth login',
    authHint: 'Run the CLI login command to sign in.',
    auth: 'signed_in',
    authDetail: 'Signed in (visual test mock)',
    authMethod: 'Mock account',
    loginExpiresAt: null,
    models: [],
    modelsError: null,
    capabilities: EMPTY_CAPS,
    checkedAt: NOW,
    ...overrides,
  };
}

export const MOCK_CLI_STATUSES = [
  status({
    provider: 'claude',
    binaryName: 'claude',
    version: '2.1.318',
    loginCommand: 'claude auth login',
    models: [{ id: 'claude-sonnet-5-5', label: 'claude-sonnet-5-5', effortLevels: [], defaultEffort: null }],
    capabilities: {
      ...EMPTY_CAPS,
      modelFlag: '--model',
      effortFlag: '--effort',
      effortValues: ['low', 'medium', 'high', 'xhigh', 'max'],
      supportsStreamJson: true,
      supportsModelListing: true,
      rawHelpAvailable: true,
    },
  }),
  status({
    provider: 'codex',
    binaryName: 'codex',
    version: '0.180.0',
    loginCommand: 'codex login',
    models: [
      {
        id: 'gpt-6.1-sol',
        label: 'GPT-6.1 Sol',
        effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: 'low',
      },
    ],
    capabilities: {
      ...EMPTY_CAPS,
      modelFlag: '--model',
      effortFlag: '-c model_reasoning_effort={value}',
      effortValues: [],
      supportsStreamJson: true,
      supportsModelListing: true,
      rawHelpAvailable: true,
    },
  }),
  status({
    provider: 'antigravity',
    binaryName: 'agy',
    version: '1.6.4',
    loginCommand: 'agy login',
    models: [
      {
        id: 'gemini-4-neon',
        label: 'Gemini 4 Neon',
        effortLevels: ['low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'high',
      },
      { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Neon)', effortLevels: [], defaultEffort: null },
    ],
    capabilities: {
      ...EMPTY_CAPS,
      modelFlag: '--model',
      effortFlag: '--effort',
      effortValues: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
      supportsStreamJson: true,
      supportsModelListing: true,
      rawHelpAvailable: true,
    },
  }),
  status({
    provider: 'opencode',
    binaryName: 'opencode',
    version: '2.0.4',
    loginCommand: 'opencode auth login',
    models: [{ id: 'opencode/big-pickle', label: 'Big Pickle', effortLevels: [], defaultEffort: null }],
    capabilities: {
      ...EMPTY_CAPS,
      modelFlag: '--model',
      effortFlag: '--variant',
      effortValues: [],
      supportsStreamJson: true,
      supportsModelListing: true,
      rawHelpAvailable: true,
    },
  }),
  status({
    provider: 'gemini',
    binaryName: 'gemini',
    version: '0.34.0',
    loginCommand: 'gemini',
    auth: 'signed_out',
    authDetail: 'Not signed in',
    authMethod: null,
  }),
  ...['copilot', 'codebuddy', 'cline', 'kilo', 'pi', 'hermes'].map((provider) =>
    status({
      provider,
      binaryName: provider,
      installed: false,
      resolvedPath: null,
      version: null,
      auth: 'unknown',
      authDetail: 'Not installed',
      authMethod: null,
    }),
  ),
  // Cursor CLI and Grok Build CLI: detected-but-missing, same as the other
  // install-script CLIs, so Settings shows their official install commands.
  status({
    provider: 'cursor',
    binaryName: 'cursor-agent',
    installed: false,
    resolvedPath: null,
    version: null,
    loginCommand: 'cursor-agent login',
    auth: 'unknown',
    authDetail: 'Not installed',
    authMethod: null,
  }),
  status({
    provider: 'grok',
    binaryName: 'grok',
    installed: false,
    resolvedPath: null,
    version: null,
    loginCommand: 'grok login',
    auth: 'unknown',
    authDetail: 'Not installed',
    authMethod: null,
  }),
];

export const MOCK_SETTINGS = {
  theme: 'dark',
  providers: {
    'openai-compatible:deepseek': {
      apiKey: 'sk-visual-mock',
      baseUrl: 'https://api.deepseek.com/v1',
      customModel: 'deepseek-flash',
      openAiApiStyle: 'chat_completions',
      name: 'DeepSeek',
      preset: 'deepseek',
      models: ['deepseek-flash', 'deepseek-v4-pro'],
      modelsFetchedAt: NOW,
      modelCatalog: {
        'deepseek-flash': {
          displayName: 'DeepSeek-V4.1-Flash',
          contextLength: 1_048_576,
          effortLevels: ['low', 'high', 'max'],
          defaultEffort: 'high',
        },
        'deepseek-v4-pro': {
          displayName: 'DeepSeek-V4-Pro',
          contextLength: 1_048_576,
          effortLevels: ['low', 'high', 'max'],
          defaultEffort: 'high',
        },
      },
    },
    anthropic: {
      apiKey: 'sk-ant-visual-mock',
      baseUrl: 'https://api.anthropic.com',
      customModel: 'claude-opus-5-6',
      models: ['claude-opus-5-6'],
      modelsFetchedAt: NOW,
    },
  },
};

export const MOCK_THREADS = {
  activeThreadId: 'thread-visual',
  threads: [
    {
      id: 'thread-visual',
      title: 'Visual test thread',
      providerId: 'antigravity-cli',
      model: 'gemini-4-neon',
      messages: [],
      workspacePath: null,
      createdAt: NOW - 60_000,
      updatedAt: NOW - 60_000,
    },
  ],
};

export async function installMockDesktop(
  page: Page,
  options: { cliStatuses?: unknown[] } = {},
): Promise<void> {
  await page.addInitScript(
    (payload) => {
      try {
        window.localStorage.setItem('nexus-agent:settings_v1', JSON.stringify(payload.settings));
        window.localStorage.setItem('nexus-agent:threads_v1', JSON.stringify(payload.threads));
      } catch {
        // localStorage unavailable (about:blank); the seed runs again on the app origin.
      }
      /* eslint-disable @typescript-eslint/no-explicit-any */
      const callbacks = new Map<number, { callback: (payload: unknown) => void; once: boolean }>();
      let nextCallbackId = 1;
      const cliStatuses = payload.cliStatuses as any[];
      const internals = {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        convertFileSrc: (filePath: string) => filePath,
        transformCallback: (callback: (payload: unknown) => void, once = false) => {
          const id = nextCallbackId++;
          callbacks.set(id, { callback, once });
          return id;
        },
        unregisterCallback: (id: number) => {
          callbacks.delete(id);
        },
        invoke: async (cmd: string, args?: Record<string, any>) => {
          // Fault injection for resilience tests: localStorage 'nexus-agent:__fault_inject'
          // holds a command name ("git_status" → throws, "git_status:null" → returns null).
          if (!cmd.startsWith('plugin:event|')) {
            let fault: string | null = null;
            try {
              fault = window.localStorage.getItem('nexus-agent:__fault_inject');
            } catch {
              fault = null;
            }
            if (fault === cmd) throw new Error(`visual-test fault injection: ${cmd}`);
            if (fault === `${cmd}:null`) return null;
          }
          switch (cmd) {
            case 'detect_cli_tools':
              return cliStatuses;
            case 'detect_cli_status':
              return cliStatuses.find((item) => item.provider === args?.provider) ?? null;
            case 'plan_cli_installs':
            case 'list_workspace_skills':
              return [
                {
                  name: 'deploy-staging',
                  description: 'Deploy the current branch to the staging environment',
                  path: '/home/user/projects/my-app/.claude/skills/deploy-staging/SKILL.md',
                  relativePath: '.claude/skills/deploy-staging/SKILL.md',
                  source: 'claude',
                },
                {
                  name: 'pdf-tools',
                  description: 'Extract tables and text from PDF files',
                  path: '/home/user/.agents/skills/pdf-tools/SKILL.md',
                  relativePath: null,
                  source: 'agents',
                },
              ];
            case 'read_skill_file_safe':
              return '---\nname: deploy-staging\ndescription: Deploy the current branch to the staging environment\n---\n# Deploy to staging\n\nRun the staging deploy checklist and verify the health endpoint.\n';
            case 'list_custom_agents':
              return [
                {
                  name: 'code-auditor',
                  path: '/home/user/projects/my-app/.agents/agents/code-auditor.md',
                  relativePath: '.agents/agents/code-auditor.md',
                  source: 'project',
                  content:
                    '---\nname: code-auditor\ndescription: Reviews code for security issues and missing tests. Read-only.\ntools:\n  - read_file\n  - search_files\nmodel: demo-model\n---\nYou are a security-focused code auditor. Report findings with file paths.\n',
                },
                {
                  name: 'isolated-fixer',
                  path: '/home/user/projects/my-app/.agents/agents/isolated-fixer.md',
                  relativePath: '.agents/agents/isolated-fixer.md',
                  source: 'project',
                  content:
                    '---\nname: isolated-fixer\ndescription: Applies small fixes in an isolated git worktree.\ntools:\n  - read_file\n  - write_file\n  - apply_patch\nisolation: worktree\nmcpServers:\n  - github\nskills:\n  - deploy-staging\n---\nYou are a careful fixer. Make the smallest change and report it.\n',
                },
              ];
            case 'scan_workspace':
            case 'list_workspace_dir_children':
              return [
                {
                  name: 'src',
                  path: '/home/user/projects/my-app/src',
                  relativePath: 'src',
                  isDir: true,
                  children: [
                    {
                      name: 'server.ts',
                      path: '/home/user/projects/my-app/src/server.ts',
                      relativePath: 'src/server.ts',
                      isDir: false,
                    },
                    {
                      name: 'health.test.ts',
                      path: '/home/user/projects/my-app/src/health.test.ts',
                      relativePath: 'src/health.test.ts',
                      isDir: false,
                    },
                  ],
                },
                {
                  name: 'README.md',
                  path: '/home/user/projects/my-app/README.md',
                  relativePath: 'README.md',
                  isDir: false,
                },
              ];
            case 'git_status': {
              const ws = String(args?.workspacePath ?? '');
              if (ws.includes('.nexus-worktrees')) {
                return {
                  isRepo: true,
                  branch: 'nexus-agent/isolated-fixer',
                  upstream: null,
                  ahead: 0,
                  behind: 0,
                  files: [{ path: 'src/app.ts', status: 'M', staged: false, unstaged: true }],
                  error: null,
                };
              }
              return {
                isRepo: true,
                branch: 'feat/health-endpoint',
                upstream: 'origin/feat/health-endpoint',
                ahead: 1,
                behind: 0,
                files: [
                  { path: 'src/server.ts', status: 'M', staged: false, unstaged: true },
                  { path: 'src/health.test.ts', status: 'A', staged: true, unstaged: false },
                ],
                error: null,
              };
            }
            case 'git_worktree_add':
              return {
                path: '/home/user/projects/.nexus-worktrees/isolated-fixer',
                branch: args?.branch ?? 'nexus-agent/isolated-fixer',
                head: 'abc123',
                isMain: false,
                detached: false,
                prunable: false,
                bare: false,
                repoRoot: args?.workspacePath ?? '/home/user/projects/my-app',
              };
            case 'git_worktree_remove':
              return null;
            case 'git_branches':
              return [
                { name: 'feat/health-endpoint', current: true },
                { name: 'main', current: false },
              ];
            case 'git_file_diff':
              return {
                original: 'app.get("/", (_req, res) => res.send("ok"));\n',
                modified:
                  'app.get("/", (_req, res) => res.send("ok"));\napp.get("/health", (_req, res) => res.json({ status: "ok" }));\n',
                isBinary: false,
                originalExists: true,
                modifiedExists: true,
              };
            case 'remote_access_status':
              return (
                (window as any).__mockRemoteAccess ?? {
                  running: false,
                  port: null,
                  token: null,
                  urls: [],
                  certFingerprint: null,
                  tls: true,
                }
              );
            case 'remote_access_start': {
              const info = {
                port: args?.port,
                token: args?.token,
                urls: [`https://192.168.1.10:${args?.port}/?token=${args?.token}`],
                certFingerprint:
                  'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
                tls: true,
              };
              (window as any).__mockRemoteAccess = { running: true, ...info };
              return info;
            }
            case 'remote_access_stop':
              (window as any).__mockRemoteAccess = null;
              return null;
            case 'remote_access_set_state':
              return null;
            case 'get_keychain_status':
              return { available: true, backend: 'Mock OS keychain' };
            case 'get_api_key':
            case 'set_api_key':
            case 'delete_api_key':
            case 'set_allowed_api_origins':
              return null;
            case 'get_runtime_info':
              return {
                os: 'linux',
                arch: 'x86_64',
                version: '0.14.0',
                cliWrappersSupported: false,
                mcpSupported: true,
              };
            case 'plugin:event|listen':
              return 1;
            case 'plugin:event|unlisten':
            case 'plugin:event|emit':
              return null;
            default:
              // Reject plugin-store so the app uses its localStorage fallback.
              if (cmd.startsWith('plugin:store|')) {
                throw new Error('visual-test: plugin-store disabled for mocked screenshots');
              }
              return null;
          }
        },
      };
      (window as any).__TAURI_INTERNALS__ = internals;
    },
    {
      cliStatuses: options.cliStatuses ?? MOCK_CLI_STATUSES,
      settings: MOCK_SETTINGS,
      threads: MOCK_THREADS,
    },
  );
}
