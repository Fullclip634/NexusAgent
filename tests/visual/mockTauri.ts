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
  ...['copilot', 'codebuddy', 'cline', 'kilo', 'pi', 'hermes', 'cursor', 'grok'].map((provider) =>
    status({
      provider,
      binaryName: provider === 'cursor' ? 'cursor-agent' : provider,
      installed: false,
      resolvedPath: null,
      version: null,
      loginCommand:
        provider === 'cursor'
          ? 'cursor-agent login'
          : provider === 'grok'
            ? 'grok login'
            : `${provider} login`,
      auth: 'unknown',
      authDetail: 'Not installed',
      authMethod: null,
    }),
  ),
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
  options: {
    cliStatuses?: unknown[];
    settings?: unknown;
    threads?: unknown;
    /** Virtual workspace files (relative path → content) for file-writing surfaces. */
    files?: Record<string, string>;
    /** Workspace root the virtual files belong to (must match the thread's). */
    filesWorkspace?: string;
    /** Answer the GitHub commands with fixtures (off by default, as before). */
    github?: boolean;
  } = {},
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

      // Virtual disk + call log for the surfaces that touch real files and the
      // native dialogs (checkpoint restore, undo/redo, folder picker, export).
      // Keyed by workspace + relative path so a workspace switch cannot see the
      // previous repository's files.
      const fileKey = (workspacePath: unknown, relativePath: unknown) =>
        `${String(workspacePath ?? '')}\u0000${String(relativePath ?? '')}`;
      const files = new Map<string, string>(
        Object.entries(payload.files ?? {}).map(([path, content]) => [
          fileKey(payload.filesWorkspace, path),
          content,
        ]),
      );
      const calls: Array<{ cmd: string; args: Record<string, any> | undefined }> = [];
      const exports: Array<{ path: string; content: string }> = [];
      const dialogCalls: Array<{ kind: 'open' | 'save'; args: Record<string, any> | undefined }> =
        [];
      (window as any).__mockCalls = calls;
      (window as any).__mockExports = exports;
      (window as any).__mockDialogCalls = dialogCalls;
      (window as any).__mockFiles = files;
      (window as any).__mockFileKey = fileKey;
      // Specs set these before triggering the UI; unset means "user cancelled".
      (window as any).__mockDialogOpen = undefined;
      (window as any).__mockDialogSave = undefined;
      (window as any).__mockExternalFiles = {} as Record<string, any>;
      const githubEnabled = Boolean(payload.github);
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
          if (!cmd.startsWith('plugin:event|')) calls.push({ cmd, args });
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

            // --- GitHub (opt-in) ------------------------------------------------
            case 'github_identity':
              if (!githubEnabled) return null;
              return { hasToken: true, login: 'Fullclip634', scopes: ['repo'], error: null };
            case 'github_repo':
              if (!githubEnabled) return null;
              return {
                isRepo: true,
                remote: 'origin',
                url: 'https://github.com/Fullclip634/NexusAgent',
                host: 'github.com',
                owner: 'Fullclip634',
                repo: 'NexusAgent',
                isGithub: true,
                branch: 'fix/attachment-mime',
                upstream: 'origin/fix/attachment-mime',
                error: null,
              };
            case 'github_pr_list':
              if (!githubEnabled) return null;
              return [
                {
                  number: 124,
                  title: 'fix: camelCase the attachment payload',
                  state: 'open',
                  draft: false,
                  htmlUrl: 'https://github.com/Fullclip634/NexusAgent/pull/124',
                  headRef: 'fix/attachment-mime',
                  baseRef: 'main',
                  author: 'Fullclip634',
                  createdAt: '2027-01-02T09:00:00Z',
                  updatedAt: '2027-01-02T09:30:00Z',
                },
              ];
            case 'github_pr_checks':
              if (!githubEnabled) return null;
              return [
                {
                  name: 'Frontend (build & test)',
                  status: 'completed',
                  conclusion: 'success',
                  htmlUrl: 'https://github.com/Fullclip634/NexusAgent/runs/1',
                },
                {
                  name: 'Rust / Tauri (windows-latest)',
                  status: 'in_progress',
                  conclusion: 'pending',
                  htmlUrl: 'https://github.com/Fullclip634/NexusAgent/runs/2',
                },
              ];
            case 'github_pr_conversation_comments':
              if (!githubEnabled) return null;
              return [
                {
                  id: 7001,
                  body: 'Thanks for the review.',
                  author: 'maintainer',
                  createdAt: '2027-01-02T09:20:00Z',
                  htmlUrl: 'https://github.com/Fullclip634/NexusAgent/pull/124#issuecomment-7001',
                },
              ];
            case 'github_pr_comments':
              if (!githubEnabled) return null;
              return [
                {
                  id: 9001,
                  path: 'src-tauri/src/lib.rs',
                  line: 571,
                  body: 'This needs a contract test.',
                  author: 'reviewer',
                  createdAt: '2027-01-02T09:10:00Z',
                  htmlUrl: 'https://github.com/Fullclip634/NexusAgent/pull/124#discussion_r9001',
                  inReplyToId: null,
                },
              ];
            case 'github_issue_list':
              if (!githubEnabled) return null;
              return [
                {
                  number: 7,
                  title: 'Crash on startup',
                  state: 'open',
                  htmlUrl: 'https://github.com/Fullclip634/NexusAgent/issues/7',
                  author: 'reporter',
                  createdAt: '2027-01-01T00:00:00Z',
                  updatedAt: '2027-01-02T00:00:00Z',
                  commentCount: 2,
                  labels: ['bug'],
                },
              ];
            case 'github_issue_create':
              if (!githubEnabled) return null;
              return {
                number: 8,
                title: String(args?.title ?? ''),
                state: 'open',
                htmlUrl: 'https://github.com/Fullclip634/NexusAgent/issues/8',
                author: 'Fullclip634',
                createdAt: '2027-01-02T10:00:00Z',
                updatedAt: '2027-01-02T10:00:00Z',
                commentCount: 0,
                labels: [],
              };
            case 'github_pr_comment':
            case 'github_issue_comment':
              if (!githubEnabled) return null;
              return `Commented on #${args?.number}.`;

            // --- Native dialogs -------------------------------------------------
            case 'plugin:dialog|open': {
              dialogCalls.push({ kind: 'open', args });
              const answer = (window as any).__mockDialogOpen;
              return answer === undefined ? null : answer;
            }
            case 'plugin:dialog|save': {
              dialogCalls.push({ kind: 'save', args });
              const answer = (window as any).__mockDialogSave;
              return answer === undefined ? null : answer;
            }

            // --- Virtual workspace disk ----------------------------------------
            case 'read_workspace_file_safe': {
              const key = fileKey(args?.workspacePath, args?.relativePath);
              const value = files.get(key);
              if (value === undefined) {
                throw new Error(`File does not exist: ${String(args?.relativePath ?? '')}`);
              }
              return value;
            }
            case 'read_workspace_file_bytes_base64': {
              const value = files.get(fileKey(args?.workspacePath, args?.relativePath));
              return value === undefined ? null : btoa(unescape(encodeURIComponent(value)));
            }
            case 'write_workspace_file_safe':
              files.set(
                fileKey(args?.workspacePath, args?.relativePath),
                String(args?.content ?? ''),
              );
              return null;
            case 'delete_workspace_file_safe':
              files.delete(fileKey(args?.workspacePath, args?.relativePath));
              return null;
            case 'revert_workspace_file': {
              const key = fileKey(args?.workspacePath, args?.relativePath);
              if (args?.deleteFile) {
                files.delete(key);
                return null;
              }
              const base64 = args?.originalBase64 as string | undefined;
              // The virtual disk holds text only; a binary payload is decoded
              // leniently so it round-trips as a string instead of throwing.
              let restored = String(args?.originalContent ?? '');
              if (base64) {
                const raw = atob(base64);
                try {
                  restored = decodeURIComponent(escape(raw));
                } catch {
                  restored = raw;
                }
              }
              files.set(key, restored);
              return null;
            }

            // --- Attachments and export ----------------------------------------
            case 'read_external_file': {
              const path = String(args?.path ?? '');
              const table = (window as any).__mockExternalFiles as Record<string, any>;
              const entry = table[path];
              if (!entry) throw new Error(`Cannot read \`${path}\`: No such file`);
              return entry;
            }
            case 'save_temp_attachment':
              return `/tmp/nexusagent-attachments/${String(args?.name ?? 'file')}`;
            case 'write_export_file': {
              const path = String(args?.path ?? '');
              const content = String(args?.content ?? '');
              exports.push({ path, content });
              if (path.trim() === '') throw new Error('Export path is empty.');
              return null;
            }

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
      settings: options.settings ?? MOCK_SETTINGS,
      threads: options.threads ?? MOCK_THREADS,
      files: options.files ?? {},
      filesWorkspace: options.filesWorkspace ?? '/home/user/projects/my-app',
      github: options.github ?? false,
    },
  );
}
