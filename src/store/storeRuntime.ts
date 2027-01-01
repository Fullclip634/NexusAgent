import { createId } from '../lib/diffUtils';
import { isSecretFilePath } from '../lib/agentTools';
import { toErrorMessage } from '../lib/errors';
import { pluralize } from '../lib/grammar';
import { EMPTY_REPLY_MESSAGE, isBlankAssistantReply } from '../lib/replyStatus';
import { isProviderUsable } from '../lib/providerReadiness';
import { extractArtifacts } from '../lib/parser';
import { buildMcpToolRegistry,
  executeAgentTool,
  filterBuiltinToolsForNativeSearch,
  filterBuiltinToolsForRuntime,
  filterBuiltinToolsForWorkspace,
  getAppHelpToolDefinition,
  getBuiltinToolDefinitions,
  type ApprovalChoice,
  type ApprovalRequest } from '../lib/agentTools';
import { expandSlashPrompt,
  extractMentionedPaths,
  parseSlashCommand } from '../lib/slashCommands';
import {
  buildGoalContinuationPrompt,
  buildGoalStartPrompt,
  evaluateGoalAfterRun,
  MAX_GOAL_STEPS,
} from '../lib/goals';
/**
 * True when an MCP server can actually be connected in a run: stdio servers
 * need a command, http/sse servers need an endpoint URL.
 */
export function isMcpServerRunnable(server: McpServerConfig): boolean {
  if (!server.enabled) return false;
  const transport = server.transport ?? 'stdio';
  if (transport === 'http' || transport === 'sse') return Boolean(server.url?.trim());
  return server.command.trim().length > 0;
}

const STREAM_IDLE_TIMEOUT_MS = 180_000;
/** Upper bounds for pre-flight IPC (workspace scan, skill/agent reload, CLI detection). */
const PREFLIGHT_TREE_TIMEOUT_MS = 8_000;
const PREFLIGHT_REFRESH_TIMEOUT_MS = 5_000;
const PREFLIGHT_DETECT_TIMEOUT_MS = 25_000;

/**
 * Resolves with the promise's value, or with `fallback` after `ms`. Pre-flight
 * steps such as a workspace scan run before a turn becomes visible; a hung IPC
 * call there used to leave Enter/Send with no visible effect at all.
 */
function withPreflightTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(fallback);
    }, ms);
    const finish = (value: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    promise.then(finish, () => finish(fallback));
  });
}
const STREAM_STALLED_MESSAGE =
  'The model stopped responding for 3 minutes, so the turn was cancelled. Press Retry to try again.';

import { buildAgentToolDefinition,
  buildSubagentSystemPrompt,
  DEFAULT_SUBAGENT_TURNS,
  extractMentionedSubagents,
  getRegisteredSubagents,
  MAX_SUBAGENT_DEPTH,
  MAX_SUBAGENT_TURNS,
  resolveSubagent,
  subagentsDisabledNote,
  type SubagentDefinition } from '../lib/subagents';
import { buildProjectRulesBlock,
  buildSkillsCatalogBlock,
  filterEnabledSkills,
  isSkillDisabled,
  loadProjectRules,
  loadSkillContent,
  loadWorkspaceSkills,
  type SkillInfo } from '../lib/projectContext';
import { buildCompactionProviderMessages,
  buildCompactSummaryContent,
  COMPACT_INSTRUCTION,
  looksLikeUnsupportedToolsError,
  partitionForCompaction } from '../lib/compaction';
import type {
  ActivityUpdate,
  ModelConfig,
  ProviderMessage,
  ToolCallRequest,
  ToolResultMessage,
} from '../providers/types';
import { listMcpTools, type McpServerToolsReport } from '../lib/mcpBridge';
import type { McpServerConfig } from '../types';
import { budgetState,
  budgetStateLabel,
  estimateCostUsd,
  getModelPricing,
  monthlySpendUsd } from '../lib/cost';
import { notifyTurnEnd } from '../lib/notifications';
import { stripControlTags } from '../lib/controlTags';
import { gitStatus,
  gitWorktreeAdd,
  gitWorktreeRemove } from '../lib/tauriBridge';
import type { } from '../lib/diagnostics';
import { flattenTreePaths,
  isTauriRuntime,
  loadWorkspaceTree,
  readWorkspaceFileByRelative,
  saveTempAttachment } from '../lib/tauriBridge';
import { buildEffectiveSystemPrompt,
  CLI_AGENTIC_SYSTEM_PROMPT,
  classifyToolActivity,
  getApiCatalogEntry,
  getCliToolKey,
  getProvider,
  isCliProvider,
  isOpenAiCompatibleProviderId,
  NATIVE_TOOLS_NO_WORKSPACE_SYSTEM_PROMPT,
  NATIVE_TOOLS_SYSTEM_PROMPT,
  resolveApiModelId,
  resolveApiReasoningEffort,
  resolveCliReasoningEffort,
  splitCustomArgs,
  supportsNativeWebSearch } from '../providers';
import type {
  ActivityItem,
  ActivityKind,
  ApiProviderId,
  AttachedDocument,
  AttachedFile,
  ChatMessage,
  DrawerTab,
  ModifiedWorkspaceFile,
  SubagentActivityInfo,
  PendingDocumentAttachment,
  PendingImageAttachment,
  PermissionMode,
  Thread,
  TokenUsageInfo,
  ToolTranscriptMessage,
} from '../types';
import { type ActiveRun,
  activeRuns,
  subagentControllers,
  mcpCacheKeyFor,
  cliSessionToThread,
  type PendingApprovalEntry,
  approvalQueue,
  sessionGrants,
  resolveCliFlag,
  withReportedContext,
  mergeTokenUsage,
  sumTokenUsage,
  buildRequestHistory,
  normalizeConversationMessages,
  findSkillByName,
  defaultThreadTarget,
  applyThreadTarget,
  deriveThreadTitle,
  mergeTurnModifiedFiles,
  type AppState,
  persistThreads } from './storeSupport';
export { deriveThreadTitle } from './storeSupport';

import type { StoreApi } from 'zustand';
import { storeMutable } from './storeMutable';

export type StoreSet = StoreApi<AppState>['setState'];
export type StoreGet = StoreApi<AppState>['getState'];

export function createStoreRuntime(set: StoreSet, get: StoreGet) {
  const denyApprovalsForThread = (threadId: string) => {
    if (
      !approvalQueue.some((entry) => entry.threadId === threadId && !entry.detached)
    ) {
      return;
    }
    const kept: PendingApprovalEntry[] = [];
    for (const entry of approvalQueue) {
      // Background subagents keep running after the parent turn ends, so
      // their prompts stay answerable instead of being force-denied.
      if (entry.threadId === threadId && !entry.detached) entry.resolve('deny');
      else kept.push(entry);
    }
    approvalQueue.length = 0;
    approvalQueue.push(...kept);
    const head = approvalQueue[0];
    set({ pendingApproval: head ? head.request : null });
  };

  /**
   * Removes a deleted thread's linked worktree when it is clean. Uncommitted
   * changes, shared folders, or removal errors leave the worktree in place and
   * tell the user; the branch itself is never deleted.
   */
  const cleanupThreadWorktree = async (thread: Thread) => {
    const worktreePath = thread.worktreePath;
    if (!worktreePath) return;
    const repoPath = thread.worktreeRepoPath ?? thread.workspacePath ?? '';
    const branchNote = thread.worktreeBranch
      ? ` The branch "${thread.worktreeBranch}" was kept.`
      : '';
    if (get().threads.some((t) => t.workspacePath === worktreePath)) {
      get().pushToast(
        'info',
        `Worktree kept at ${worktreePath} because another thread still uses it.${branchNote}`,
      );
      return;
    }
    let dirty = false;
    try {
      const status = await gitStatus(worktreePath);
      dirty = status.isRepo && status.files.length > 0;
    } catch {
      // A missing worktree folder is fine: removal prunes the stale git entry.
    }
    if (dirty) {
      get().pushToast(
        'info',
        `Worktree kept at ${worktreePath} because it has uncommitted changes.${branchNote}`,
      );
      return;
    }
    if (!repoPath) {
      get().pushToast('info', `Worktree kept at ${worktreePath}.${branchNote}`);
      return;
    }
    try {
      await gitWorktreeRemove(repoPath, worktreePath, false);
      get().pushToast('info', `Removed worktree at ${worktreePath}.${branchNote}`);
    } catch (err) {
      get().pushToast(
        'info',
        `Worktree kept at ${worktreePath}: ${toErrorMessage(err, 'removal failed')}.${branchNote}`,
      );
    }
  };

  const appendLocalMessage = (threadId: string, content: string, title?: string) => {
    const state = get();
    const thread = state.threads.find((t) => t.id === threadId);
    if (!thread) return;
    const msg: ChatMessage = {
      id: createId('msg'),
      role: 'assistant',
      providerId: thread.providerId,
      model: thread.model,
      content,
      localOnly: true,
      createdAt: Date.now(),
    };
    const next = state.threads.map((t) =>
      t.id === threadId
        ? {
            ...t,
            title: title && t.title === 'New Thread' ? title : t.title,
            messages: [...t.messages, msg],
            updatedAt: Date.now(),
          }
        : t,
    );
    set({ threads: next });
    persistThreads(next, state.activeThreadId);
  };

  const clearThreadMessages = (threadId: string) => {
    const state = get();
    const nextThreads = state.threads.map((t) =>
      t.id === threadId
        ? { ...t, messages: [], cliSessionIds: {}, updatedAt: Date.now() }
        : t,
    );
    sessionGrants.clear();
    const isActive = state.activeThreadId === threadId;
    set({
      threads: nextThreads,
      ...(isActive
        ? {
            activeArtifact: null,
            inspector: null,
            drawerTab: 'inspector' as DrawerTab,
            pendingImages: [],
            pendingDocuments: [],
          }
        : {}),
    });
    persistThreads(nextThreads, state.activeThreadId);
  };

  const compactThread = async (threadId: string): Promise<void> => {
    const state = get();
    if (state.isCompacting) {
      get().pushToast('info', 'A compaction is already running.');
      return;
    }
    if (activeRuns.has(threadId)) {
      get().pushToast('info', 'Wait for the active run to finish before compacting.');
      return;
    }
    const thread = state.threads.find((t) => t.id === threadId);
    if (!thread) return;
    const { toSummarize, keepRecent } = partitionForCompaction(thread.messages);
    if (toSummarize.length === 0) {
      get().pushToast('info', 'Not enough history to compact yet (need at least 6 messages).');
      return;
    }

    set({ isCompacting: true });
    storeMutable.compactThreadId = threadId;
    get().pushToast('info', 'Compacting earlier conversation history…');
    const controller = new AbortController();
    const compactSessionId = createId('compact');
    storeMutable.compactAbortController = controller;
    if (isCliProvider(thread.providerId)) {
      storeMutable.compactCliSessionId = compactSessionId;
    }
    // Goal continuation may only start after a compaction that actually
    // succeeded: an aborted or failed compaction must never kick off a run.
    let compactionSucceeded = false;
    try {
      const adapter = getProvider(thread.providerId);
      const isCli = isCliProvider(thread.providerId);
      const apiCfg = isCli
        ? null
        : state.settings.providers[thread.providerId as ApiProviderId] ?? null;
      const cliCfg = isCli ? state.settings.cliProviders[getCliToolKey(thread.providerId)!] : null;
      const cliStatus = isCli
        ? state.cliStatuses.find(
            (item) => item.provider === getCliToolKey(thread.providerId),
          )
        : undefined;
      let summary = '';
      let compactionError = '';
      await adapter.sendMessage(
        buildCompactionProviderMessages(toSummarize),
        {
          providerId: thread.providerId,
          model: isCli
            ? thread.model
            : resolveApiModelId(
                thread.providerId as ApiProviderId,
                thread.model,
                state.settings,
              ),
          apiKey: apiCfg?.apiKey ?? '',
          baseUrl: apiCfg?.baseUrl ?? '',
          temperature: 0.2,
          maxTokens: 1600,
          systemPrompt: COMPACT_INSTRUCTION,
          openAiApiStyle: thread.openAiApiStyle ?? apiCfg?.openAiApiStyle,
          permissionMode: 'plan',
          tools: [],
          mcpServers: [],
          cliBinaryPath: cliCfg?.binaryPath,
          cliArgsOverride: splitCustomArgs(cliCfg?.customArgs),
          cliSessionId: undefined,
          sessionId: compactSessionId,
          reasoningEffort: isCli
            ? resolveCliReasoningEffort(
                thread.providerId,
                thread.model,
                thread.effort,
                state.settings,
                state.cliStatuses,
              )
            : resolveApiReasoningEffort(
                thread.providerId as ApiProviderId,
                thread.model,
                thread.effort,
                state.settings,
              ),
          reasoningMode: apiCfg?.reasoningMode,
          cliModelFlag: resolveCliFlag(
            cliCfg?.modelFlag,
            cliStatus?.capabilities?.modelFlag,
            cliStatus?.capabilities?.rawHelpAvailable,
          ),
          cliEffortFlag: resolveCliFlag(
            cliCfg?.effortFlag,
            cliStatus?.capabilities?.effortFlag,
            cliStatus?.capabilities?.rawHelpAvailable,
          ),
          cliTimeoutMs:
            cliCfg?.timeoutMinutes && cliCfg.timeoutMinutes > 0
              ? cliCfg.timeoutMinutes * 60_000
              : undefined,
        },
        { workspacePath: thread.workspacePath, fileTreeSummary: [], attachedFiles: [], signal: controller.signal },
        (chunk) => {
          if (chunk.type === 'text' && chunk.delta) summary += chunk.delta;
          else if (chunk.type === 'error' && chunk.error) compactionError = chunk.error;
        },
      );
      if (controller.signal.aborted) return;
      if (compactionError) throw new Error(compactionError);
      if (!summary.trim()) throw new Error('Compaction returned an empty summary.');
      const summaryMsg: ChatMessage = {
        id: createId('summary'),
        role: 'user',
        content: buildCompactSummaryContent(summary),
        isCompactSummary: true,
        createdAt: Date.now(),
      };
      const nextMessages = [summaryMsg, ...keepRecent];
      const nextThreads = get().threads.map((t) =>
        t.id === thread.id
          ? { ...t, messages: nextMessages, cliSessionIds: {}, updatedAt: Date.now() }
          : t,
      );
      set({ threads: nextThreads });
      persistThreads(nextThreads, get().activeThreadId);
      compactionSucceeded = true;
      get().pushToast('success', 'Conversation compacted.');
    } catch (err) {
      if (!controller.signal.aborted) {
        get().pushToast('error', toErrorMessage(err, 'Compaction failed.'));
      }
    } finally {
      if (storeMutable.compactAbortController === controller) {
        storeMutable.compactAbortController = null;
        storeMutable.compactThreadId = null;
        set({ isCompacting: false });
      }
      if (storeMutable.compactCliSessionId === compactSessionId) {
        storeMutable.compactCliSessionId = null;
      }
      const pendingQueue = get().threadQueues[threadId];
      if (
        pendingQueue &&
        pendingQueue.length > 0 &&
        get().threads.some((t) => t.id === threadId)
      ) {
        const [next, ...rest] = pendingQueue;
        set((state) => ({
          threadQueues: { ...state.threadQueues, [threadId]: rest },
        }));
        void startThreadRun(
          threadId,
          next.text,
          next.attachments,
          next.images,
          next.documents ?? [],
        );
      } else if (compactionSucceeded) {
        // `/goal`: a successful compaction counts as the end of a checkpoint,
        // so the goal may take its next automatic step here. The normal
        // per-turn path lives in `startThreadRun`'s finally.
        continueGoalAfterRun(threadId);
      }
    }
  };

  /**
   * `/goal` loop: after a turn (or a successful compaction) ends, finish the
   * active goal when the reply carries GOAL_COMPLETE / GOAL_BLOCKED, pause it
   * when the run was stopped or errored, or start the next automatic
   * checkpoint. Does nothing when no goal is active or another run/compaction
   * for the thread is already in flight (their own finally decides).
   */
  const continueGoalAfterRun = (
    threadId: string,
    finalMessage?: Pick<ChatMessage, 'content' | 'error' | 'stopped'>,
  ) => {
    const goalThread = get().threads.find((t) => t.id === threadId);
    const activeGoal = goalThread?.goal;
    if (!goalThread || !activeGoal || activeGoal.status !== 'active') return;
    if (activeRuns.has(threadId)) return;
    if (get().isCompacting && storeMutable.compactThreadId === threadId) return;
    const lastAssistant =
      finalMessage ??
      [...goalThread.messages].reverse().find((m) => m.role === 'assistant');
    const decision = evaluateGoalAfterRun(activeGoal, lastAssistant);
    if (decision.action === 'finish') {
      get().updateThreadGoal(threadId, {
        status: decision.status,
        ...(decision.note ? { note: decision.note } : {}),
      });
      get().pushToast(decision.toastKind, decision.toast);
    } else if (decision.action === 'continue') {
      get().updateThreadGoal(threadId, { steps: decision.step, note: undefined });
      appendLocalMessage(
        threadId,
        `Goal checkpoint ${decision.step}/${MAX_GOAL_STEPS}`,
        'Goal',
      );
      void startThreadRun(threadId, decision.prompt, [], [], [], {
        skipUserMessage: true,
      });
    }
  };


  const startThreadRunInner = async (
    threadId: string,
    rawText: string,
    queuedAttachments: AttachedFile[] = [],
    queuedImages: PendingImageAttachment[] = [],
    queuedDocuments: PendingDocumentAttachment[] = [],
    options: { skipUserMessage?: boolean } = {},
  ): Promise<void> => {
    let trimmedInput = rawText.trim();
    if (!trimmedInput || activeRuns.has(threadId)) return;

    const state = get();
    const { threads, settings } = state;
    const attachedFiles = queuedAttachments;
    const pendingImages = queuedImages;
    const pendingDocuments = queuedDocuments;
    const activeThread = threads.find((t) => t.id === threadId);
    if (!activeThread) return;
    // A run always uses its own thread's workspace, even when it starts from
    // the queue while another thread (with another workspace) is open.
    const workspacePath = activeThread.workspacePath ?? null;
    const fileTree =
      workspacePath && workspacePath === state.workspacePath
        ? state.fileTree
        : workspacePath
          ? await withPreflightTimeout(
              loadWorkspaceTree(workspacePath).catch(() => []),
              PREFLIGHT_TREE_TIMEOUT_MS,
              [],
            )
          : [];

    // Pick up newly added skills for every run; direct API runs also reload custom agents.
    // Bounded: a stuck workspace/user scan must never block the turn from starting.
    await withPreflightTimeout(
      get().refreshSkills(),
      PREFLIGHT_REFRESH_TIMEOUT_MS,
      undefined,
    );
    if (!isCliProvider(activeThread.providerId)) {
      await withPreflightTimeout(
        get().refreshCustomAgents(),
        PREFLIGHT_REFRESH_TIMEOUT_MS,
        undefined,
      );
    }

    // Handle builtin slash commands and skill invocations first.
    let slash = parseSlashCommand(trimmedInput);
    if (slash?.kind === 'builtin' && slash.name === 'clear') {
      clearThreadMessages(threadId);
      return;
    }
    if (slash?.kind === 'builtin' && slash.name === 'compact') {
      await compactThread(threadId);
      return;
    }
    if (slash?.kind === 'builtin' && slash.name === 'plan') {
      sessionGrants.clear();
      const planThreads = get().threads.map((t) =>
        t.id === threadId
          ? { ...t, permissionMode: 'plan' as PermissionMode, updatedAt: Date.now() }
          : t,
      );
      set({ threads: planThreads });
      persistThreads(planThreads, get().activeThreadId);
      if (!slash.args) {
        appendLocalMessage(
          threadId,
          'Switched permission mode to **Plan (read-only)** for built-in and MCP tools. Send a prompt (or use `/plan <task>`) to explore safely before editing.',
          'Plan mode',
        );
        return;
      }
    }
    let goalPromptOverride: string | null = null;
    let applyGoal: (() => void) | null = null;
    if (slash?.kind === 'builtin' && slash.name === 'goal') {
      const goalArgs = slash.args.trim();
      const [head, ...restParts] = goalArgs.split(/\s+/);
      const sub = (head ?? '').toLowerCase();
      const current = get().threads.find((t) => t.id === threadId)?.goal;
      const goalUsage = [
        '### Goal',
        'Keep NexusAgent working toward one durable objective across automatic checkpoints until it proves the goal is complete.',
        '',
        '- `/goal <objective>` — set (or replace) this thread’s goal',
        '- `/goal` — show the current goal',
        '- `/goal pause` — pause after the current reply',
        '- `/goal resume` — resume a paused or blocked goal',
        '- `/goal clear` — remove the goal from this thread',
      ].join('\n');
      if (!goalArgs) {
        appendLocalMessage(
          threadId,
          current
            ? [
                '### Goal',
                `- **Objective:** ${current.objective}`,
                `- **Status:** ${current.status}${current.status === 'active' ? ` (checkpoint ${current.steps}/${MAX_GOAL_STEPS})` : ''}`,
                ...(current.note ? [`- **Note:** ${current.note}`] : []),
                '',
                'Commands: `/goal <objective>`, `/goal pause`, `/goal resume`, `/goal clear`.',
              ].join('\n')
            : goalUsage,
          'Goal',
        );
        return;
      }
      if (sub === 'pause' && restParts.length === 0) {
        if (!current) {
          appendLocalMessage(threadId, goalUsage, 'Goal');
          return;
        }
        get().updateThreadGoal(threadId, {
          status: 'paused',
          note: 'Paused by you. Use /goal resume to continue.',
        });
        appendLocalMessage(
          threadId,
          'Goal paused. Use `/goal resume` to continue or `/goal clear` to remove it.',
          'Goal',
        );
        return;
      }
      if (sub === 'clear' && restParts.length === 0) {
        if (!current) {
          appendLocalMessage(threadId, goalUsage, 'Goal');
          return;
        }
        get().clearThreadGoal(threadId);
        appendLocalMessage(threadId, 'Goal cleared for this thread.', 'Goal');
        return;
      }
      if (sub === 'resume' && restParts.length === 0) {
        if (!current) {
          appendLocalMessage(threadId, goalUsage, 'Goal');
          return;
        }
        if (current.status === 'done') {
          appendLocalMessage(
            threadId,
            'This goal is already complete. Set a new one with `/goal <objective>`.',
            'Goal',
          );
          return;
        }
        // Resuming keeps the checkpoint counter: resetting it to 0 would grant
        // a fresh MAX_GOAL_STEPS budget every time the user types /goal resume.
        const resumeStep = Math.min(current.steps + 1, MAX_GOAL_STEPS);
        applyGoal = () =>
          get().updateThreadGoal(threadId, { status: 'active', note: undefined });
        goalPromptOverride = buildGoalContinuationPrompt(current.objective, resumeStep);
      } else {
        // The goal is only stored once the run is actually allowed to start
        // (provider guards below); otherwise a failed send would leave an
        // `active` goal behind that nothing continues.
        applyGoal = () => get().setThreadGoal(threadId, goalArgs);
        goalPromptOverride = buildGoalStartPrompt(goalArgs);
      }
    }
    if (slash?.kind === 'builtin' && slash.name === 'help') {
      appendLocalMessage(
        threadId,
        [
          '### NexusAgent commands',
          '- `/clear` — clear this thread’s messages (keeps thread & settings)',
          '- `/compact` — summarize older turns to free context space',
          '- `/plan [task]` — switch to Plan (read-only) mode for built-in and MCP tools',
          '- `/goal [objective | pause | resume | clear]` — keep working toward a durable goal across automatic checkpoints until it is proven complete',
          '- `/review [focus]` — code review of workspace files',
          '- `/explain [focus]` — explain code architecture and flow',
          '- `/test [focus]` — write or improve tests and run them',
          '- `/fix [issue]` — diagnose and fix an issue',
          '- `/skill-name [args]` — run an installed skill (`.agents/skills`, `.codex/skills`, `.claude/skills`, `.nexus/skills`, `.gemini/skills`)',
          '- `/subagent <agent> <task>` — run one task through a subagent (built-ins: explore, plan, general; or custom agents from `.agents/agents` and `~/.nexus/agents`)',
          '- `@filename` or `@"path with spaces"` — attach matching workspace files inline',
          '- `@explore`, `@plan`, `@general` or `@custom-agent` in a message — enable subagents for that message and restrict delegation to the mentioned agents',
          '- **Help** — open “Help & getting started” from the checklist, the setup banner, or Settings; the assistant also receives that guide.',
        ].join('\n'),
        'Commands & help',
      );
      return;
    }

    if (slash?.kind === 'builtin' && slash.name === 'subagent') {
      const agents = getRegisteredSubagents(get().customAgents);
      const parts = /^(\S+)\s+([\s\S]+)$/.exec(slash.args);
      const requested = parts?.[1]?.toLowerCase() ?? '';
      const task = parts?.[2]?.trim() ?? '';
      const resolved = requested ? resolveSubagent(agents, requested) : { error: '' };
      if (!resolved.agent || !task) {
        appendLocalMessage(
          threadId,
          [
            '### Subagents',
            'Usage: `/subagent <agent> <task>` — the same trigger as mentioning `@<agent>` in your message.',
            '',
            ...agents.map((a) => `- \`${a.name}\` — ${a.description}`),
            '',
            'Custom agents load from `.agents/agents/<name>.md` in the workspace and `~/.nexus/agents/<name>.md`.',
          ].join('\n'),
          'Subagents',
        );
        return;
      }
      // Normalize to an @mention so the trigger is visible in the thread and parsed uniformly.
      trimmedInput = `@${resolved.agent.name} ${task}`;
      slash = parseSlashCommand(trimmedInput);
    }

    let invokedSkillName: string | undefined;
    let effectivePrompt = trimmedInput;
    if (slash?.kind === 'builtin' && slash.name === 'plan') {
      effectivePrompt = slash.args;
    } else if (slash?.kind === 'builtin') {
      effectivePrompt = expandSlashPrompt(slash.name, slash.args);
    } else if (slash?.kind === 'skill') {
      const skills = await loadWorkspaceSkills(workspacePath ?? '');
      const skill = findSkillByName(skills, slash.name);
      if (!skill) {
        get().pushToast('error', `Skill "${slash.name}" not found in workspace or user skill folders.`);
        return;
      }
      if (isSkillDisabled(skill, settings.disabledSkills)) {
        get().pushToast(
          'error',
          `Skill "${skill.name}" is turned off. Turn it on in Settings → Agent & Behavior → Skills.`,
        );
        return;
      }
      invokedSkillName = skill.name;
      const body = await loadSkillContent(skill);
      effectivePrompt = [
        `Follow the instructions of this skill ("${skill.name}") to handle the user's request.`,
        '',
        '--- SKILL.md ---',
        body,
        '--- END SKILL.md ---',
        '',
        `User request: ${slash.args || 'Apply this skill to the current task in our workspace.'}`,
      ].join('\n');
    }

    if (goalPromptOverride) effectivePrompt = goalPromptOverride;

    // Fresh install: the thread starts without a chosen model. If a provider
    // became usable meanwhile, adopt it; otherwise open the model picker
    // instead of failing against an uninstalled placeholder CLI.
    if (activeThread.providerUnset) {
      const target = defaultThreadTarget(settings, get().cliStatuses);
      if (target.unset) {
        get().pushToast('info', 'Choose a model before sending a message.');
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('nexus:open-model-picker'));
        }
        return;
      }
      const nextThreads = get().threads.map((t) =>
        t.id === threadId ? applyThreadTarget(t, target) : t,
      );
      set({ threads: nextThreads });
      persistThreads(nextThreads, get().activeThreadId);
      return startThreadRun(
        threadId,
        rawText,
        queuedAttachments,
        queuedImages,
        queuedDocuments,
        options,
      );
    }

    const providerId = activeThread.providerId;
    const activePermissionMode =
      get().threads.find((t) => t.id === threadId)?.permissionMode ??
      settings.permissionMode;
    const cliKey = getCliToolKey(providerId);
    const isCli = isCliProvider(providerId);
    const apiCfg = isCli ? null : settings.providers[providerId as ApiProviderId] ?? null;
    const cliCfg = cliKey ? settings.cliProviders[cliKey] : null;
    const cliStatus = cliKey
      ? get().cliStatuses.find((item) => item.provider === cliKey)
      : undefined;
    const effectiveModel = isCli
      ? activeThread.model
      : resolveApiModelId(providerId as ApiProviderId, activeThread.model, settings);
    // Providers that accept PDFs natively; every other API provider gets the
    // extracted text inlined instead.
    const usesOpenAiAdapter =
      providerId === 'openai' ||
      providerId === 'custom' ||
      isOpenAiCompatibleProviderId(providerId);
    const nativePdf =
      !isCli &&
      (providerId === 'anthropic' ||
        providerId === 'gemini' ||
        (usesOpenAiAdapter &&
          (activeThread.openAiApiStyle ?? apiCfg?.openAiApiStyle) === 'responses'));

    // A fresh install starts on a placeholder CLI target. Wait for detection
    // once, then refuse to create an empty failed turn for an unusable provider
    // and point the user at setup instead.
    if (isCli && (get().isDetectingClis || !cliStatus?.checkedAt)) {
      await withPreflightTimeout(get().detectClis(), PREFLIGHT_DETECT_TIMEOUT_MS, undefined);
      // Detection may have retargeted this untouched thread to another
      // provider; restart the turn against the updated target.
      const refreshed = get().threads.find((t) => t.id === threadId);
      if (
        refreshed &&
        (refreshed.providerId !== activeThread.providerId ||
          Boolean(refreshed.providerUnset) !== Boolean(activeThread.providerUnset))
      ) {
        return startThreadRun(
          threadId,
          rawText,
          queuedAttachments,
          queuedImages,
          queuedDocuments,
          options,
        );
      }
    }
    if (!isProviderUsable(providerId, settings, get().cliStatuses)) {
      const providerName = getProvider(providerId).shortName;
      get().pushToast(
        'info',
        isCli
          ? `${providerName} isn’t installed or signed in yet. Finish setup in Settings to send messages.`
          : `${providerName} isn’t connected yet. Add an API key in Settings to send messages.`,
      );
      get().setSettingsOpen(true, isCli ? 'clis' : providerId);
      return;
    }

    // Provider guards passed: it is safe to persist the goal change now.
    applyGoal?.();

    // Auto-attach @mentioned workspace files so both API and CLI receive their contents.
    const knownRelPaths = flattenTreePaths(fileTree, 1200).filter((p) => !p.endsWith('/'));
    let mentionRels = workspacePath
      ? extractMentionedPaths(trimmedInput, knownRelPaths).slice(0, 6)
      : [];
    const secretMentions = mentionRels.filter((rel) => isSecretFilePath(rel));
    if (secretMentions.length > 0) {
      const ok = await get().requestConfirm({
        title: `Attach ${pluralize(secretMentions.length, 'secret file')}?`,
        message: `You mentioned ${pluralize(
          secretMentions.length,
          'secret/credential file',
        )}: ${secretMentions.join(', ')}. Their contents will be sent to the model provider. Attach them anyway?`,
        confirmLabel: 'Attach secret files',
        danger: true,
      });
      if (!ok) {
        mentionRels = mentionRels.filter((rel) => !isSecretFilePath(rel));
      }
    }
    const mentionAttachments: AttachedFile[] = [];
    for (const rel of mentionRels) {
      const content = await readWorkspaceFileByRelative(workspacePath!, rel).catch(() => null);
      if (content !== null) {
        const clipped = content.slice(0, 50_000);
        mentionAttachments.push({
          path: `${workspacePath!.replace(/[\\/]+$/, '')}/${rel}`,
          relativePath: rel,
          name: rel.split('/').pop() ?? rel,
          content: clipped,
          size: new TextEncoder().encode(clipped).length,
        });
      }
    }
    const skippedReferences: string[] = [];
    const combinedAttachments = attachedFiles.filter((file) => {
      if (!file.referenceOnly || isCli) return true;
      skippedReferences.push(file.name);
      return false;
    });
    if (skippedReferences.length > 0) {
      get().pushToast(
        'info',
        `${skippedReferences.length} local file${
          skippedReferences.length === 1 ? '' : 's'
        } (${skippedReferences.slice(0, 2).join(', ')}${
          skippedReferences.length > 2 ? '…' : ''
        }) can only be opened by a local CLI agent and ${
          skippedReferences.length === 1 ? 'was' : 'were'
        } left out of this API request.`,
      );
    }
    for (const ma of mentionAttachments) {
      if (!combinedAttachments.some((a) => a.relativePath === ma.relativePath)) {
        combinedAttachments.push(ma);
      }
    }

    const userImages = pendingImages.map((img) => ({
      data: img.data,
      mimeType: img.mimeType,
    }));
    const userDocuments: AttachedDocument[] = pendingDocuments.map((doc) => ({
      name: doc.name,
      mimeType: doc.mimeType,
      data: doc.data,
      ...(doc.pages !== undefined ? { pages: doc.pages } : {}),
      ...(doc.text ? { text: doc.text } : {}),
      ...(doc.truncated ? { truncated: true } : {}),
    }));
    if (!nativePdf && userDocuments.some((doc) => !doc.text?.trim())) {
      get().pushToast(
        'info',
        'A PDF has no selectable text (it may be scanned images). Switch to Claude, Gemini, or a local CLI agent to read it.',
      );
    }
    const userMsg: ChatMessage = {
      id: createId('msg'),
      role: 'user',
      content: trimmedInput,
      ...(invokedSkillName ? { skillName: invokedSkillName } : {}),
      attachments: combinedAttachments.length > 0 ? combinedAttachments : undefined,
      attachedImages: userImages.length > 0 ? userImages : undefined,
      attachedDocuments: userDocuments.length > 0 ? userDocuments : undefined,
      createdAt: Date.now(),
    };

    const assistantMsgId = createId('msg');
    const sessionId = isCli ? createId(`cli-${cliKey ?? 'agent'}`) : undefined;
    const assistantMsg: ChatMessage = {
      id: assistantMsgId,
      role: 'assistant',
      providerId,
      model: effectiveModel,
      content: '',
      thinking: '',
      createdAt: Date.now(),
      isStreaming: true,
    };

    const isFirstMessage = activeThread.messages.length === 0;
    const nextThreads = threads.map((t) =>
      t.id === threadId
        ? {
            ...t,
            title:
              isFirstMessage && t.title === 'New Thread'
                ? deriveThreadTitle(trimmedInput)
                : t.title,
            messages: options.skipUserMessage
              ? [...t.messages, assistantMsg]
              : [...t.messages, userMsg, assistantMsg],
            updatedAt: Date.now(),
          }
        : t,
    );

    const controller = new AbortController();
    // Inactivity watchdog: a provider stream that stops producing output
    // (no text, thinking, tool event or status update) would otherwise leave
    // the run — and the thread — wedged until the user pressed Stop, because
    // the composer only queues messages while a run is registered.
    let streamStalled = false;
    let lastStreamActivity = Date.now();
    // Created inside the run's try block (below) so no timer can outlive an
    // early return, and cleared in its finally.
    let streamWatchdog: ReturnType<typeof setInterval> | null = null;
    const startStreamWatchdog = () => {
      streamWatchdog = setInterval(() => {
        if (controller.signal.aborted || streamStalled) return;
        const live = get().runStates[threadId];
        // A tool call, background command or approval prompt is legitimate
        // silence: only a stream that is waiting on the model can be stalled.
        if (
          live &&
          (live.status === 'waiting_approval' || live.activity?.status === 'running')
        ) {
          lastStreamActivity = Date.now();
          return;
        }
        if (Date.now() - lastStreamActivity < STREAM_IDLE_TIMEOUT_MS) return;
        streamStalled = true;
        controller.abort();
      }, 10_000);
    };
    const startedAt = Date.now();
    const run: ActiveRun = {
      threadId,
      controller,
      cliSessionId: sessionId ?? null,
      providerId,
      startedAt,
    };
    activeRuns.set(threadId, run);
    if (sessionId) cliSessionToThread.set(sessionId, threadId);
    set((state) => ({
      // Functional update: another thread may have appended messages while
      // this run was loading its workspace / waiting on a confirmation.
      threads: state.threads.map((t) =>
        t.id === threadId
          ? {
              ...t,
              title:
                isFirstMessage && t.messages.length === 0 && t.title === 'New Thread'
                  ? deriveThreadTitle(trimmedInput)
                  : t.title,
              messages: options.skipUserMessage
                ? [...t.messages, assistantMsg]
                : [...t.messages, userMsg, assistantMsg],
              updatedAt: Date.now(),
            }
          : t,
      ),
      runningThreadIds: state.runningThreadIds.includes(threadId)
        ? state.runningThreadIds
        : [...state.runningThreadIds, threadId],
      runStates: {
        ...state.runStates,
        [threadId]: {
          threadId,
          status: 'running',
          providerId,
          model: effectiveModel,
          startedAt,
          lastActivityAt: startedAt,
        },
      },
    }));

    // Persist the user message and in-flight assistant slot immediately so a
    // crash/close mid-turn never loses the prompt or the record of the turn.
    persistThreads(get().threads, get().activeThreadId);

    const workspaceContext = {
      workspacePath,
      fileTreeSummary: flattenTreePaths(fileTree, 140),
      attachedFiles: combinedAttachments.map((f) => ({
        relativePath: f.relativePath,
        content: f.content,
      })),
      signal: controller.signal,
    };

    const updateAssistant = (updater: (msg: ChatMessage) => ChatMessage) => {
      set((state) => ({
        threads: state.threads.map((t) =>
          t.id === threadId
            ? {
                ...t,
                messages: t.messages.map((m) =>
                  m.id === assistantMsgId ? updater(m) : m,
                ),
                updatedAt: Date.now(),
              }
            : t,
        ),
      }));
    };

    // 40ms batched text/thinking flushing to avoid full re-render on every SSE token.
    let bufferedText = '';
    let bufferedThinking = '';
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    // Time spent actively reasoning: open while thinking deltas arrive, closed
    // when the answer or a tool call starts, accumulated across tool rounds.
    let thinkingStartedAt: number | null = null;
    let thinkingMs = 0;
    const openThinking = () => {
      if (thinkingStartedAt === null) thinkingStartedAt = Date.now();
    };
    const closeThinking = () => {
      if (thinkingStartedAt === null) return;
      thinkingMs += Date.now() - thinkingStartedAt;
      thinkingStartedAt = null;
    };
    const currentThinkingMs = () =>
      thinkingMs + (thinkingStartedAt !== null ? Date.now() - thinkingStartedAt : 0);
    const flushBuffered = () => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (!bufferedText && !bufferedThinking) return;
      const dt = bufferedText;
      const dth = bufferedThinking;
      bufferedText = '';
      bufferedThinking = '';
      const elapsedThinking = currentThinkingMs();
      updateAssistant((m) => ({
        ...m,
        content: m.content + dt,
        thinking: (m.thinking ?? '') + dth,
        thinkingMs: elapsedThinking > 0 ? elapsedThinking : m.thinkingMs,
      }));
      touchRun();
    };
    const scheduleFlush = () => {
      if (!flushTimer) flushTimer = setTimeout(flushBuffered, 40);
    };

    let lastRunTouch = 0;
    const touchRun = (force = false) => {
      const now = Date.now();
      lastStreamActivity = now;
      if (!force && now - lastRunTouch < 900) return;
      lastRunTouch = now;
      set((state) => {
        const prev = state.runStates[threadId];
        if (!prev) return {};
        return {
          runStates: {
            ...state.runStates,
            [threadId]: { ...prev, lastActivityAt: now },
          },
        };
      });
    };

    const applyActivity = (update: ActivityUpdate) => {
      const now = Date.now();
      let current: ActivityItem | undefined;
      updateAssistant((m) => {
        const activities = [...(m.activities ?? [])];
        const idx = update.id
          ? activities.findIndex((item) => item.id === update.id)
          : -1;
        if (idx >= 0) {
          const prev = activities[idx];
          current = {
            ...prev,
            kind: update.kind ?? prev.kind,
            label: update.label?.trim() || prev.label,
            detail: update.detail ?? prev.detail,
            status: update.status,
            finishedAt: update.status === 'running' ? undefined : now,
            ...(update.subagent ? { subagent: update.subagent } : {}),
          };
          activities[idx] = current;
        } else {
          current = {
            id: update.id ?? createId('act'),
            kind: update.kind,
            label: update.label?.trim() || 'Tool',
            detail: update.detail,
            status: update.status,
            startedAt: now,
            finishedAt: update.status === 'running' ? undefined : now,
            ...(update.subagent ? { subagent: update.subagent } : {}),
          };
          activities.push(current);
        }
        if (activities.length > 60) activities.splice(0, activities.length - 60);
        return { ...m, activities };
      });
      set((state) => {
        const prev = state.runStates[threadId];
        if (!prev) return {};
        return {
          runStates: {
            ...state.runStates,
            [threadId]: {
              ...prev,
              lastActivityAt: now,
              activity: current ?? prev.activity,
            },
          },
        };
      });
    };

    const requestApproval = (
      req: ApprovalRequest,
      opts?: { detached?: boolean },
    ) =>
      new Promise<ApprovalChoice>((resolve) => {
        if (controller.signal.aborted) {
          resolve('deny');
          return;
        }
        const threadTitle = get().threads.find((t) => t.id === threadId)?.title;
        const enriched = {
          ...req,
          id: req.id ?? createId('approval'),
          ...(threadTitle ? { threadLabel: threadTitle } : {}),
        };
        const approvalStartedAt = Date.now();
        const entry: PendingApprovalEntry = {
          request: enriched,
          threadId,
          ...(opts?.detached ? { detached: true } : {}),
          resolve: (choice) => {
            // Attribute the time spent waiting on this prompt to the running
            // step so its duration reflects work, not the user's thinking time.
            const waited = Date.now() - approvalStartedAt;
            if (waited > 0) {
              updateAssistant((m) => {
                const activities = m.activities ?? [];
                let idx = -1;
                for (let i = activities.length - 1; i >= 0; i -= 1) {
                  if (activities[i].status === 'running') {
                    idx = i;
                    break;
                  }
                }
                if (idx < 0) return m;
                const next = [...activities];
                next[idx] = {
                  ...next[idx],
                  approvalWaitMs: (next[idx].approvalWaitMs ?? 0) + waited,
                };
                return { ...m, activities: next };
              });
            }
            resolve(choice);
            set((state) => {
              const prev = state.runStates[threadId];
              if (!prev || prev.status !== 'waiting_approval') return {};
              return {
                runStates: {
                  ...state.runStates,
                  [threadId]: {
                    ...prev,
                    status: 'running',
                    lastActivityAt: Date.now(),
                  },
                },
              };
            });
          },
        };
        approvalQueue.push(entry);
        set((state) => ({
          pendingApproval: approvalQueue[0].request,
          runStates: state.runStates[threadId]
            ? {
                ...state.runStates,
                [threadId]: {
                  ...state.runStates[threadId],
                  status: 'waiting_approval',
                  lastActivityAt: Date.now(),
                },
              }
            : state.runStates,
        }));
      });

    try {
      startStreamWatchdog();
      let [rulesText, skillsList] = ['', [] as SkillInfo[]] as [string, SkillInfo[]];
      if (workspacePath) {
        try {
          [rulesText, skillsList] = await Promise.all([
            loadProjectRules(workspacePath),
            loadWorkspaceSkills(workspacePath),
          ]);
        } catch {
          // Context extras should never block a message
        }
      }

      const cliBasePrompt =
        isCli && settings.promptMode === 'agentic' ? CLI_AGENTIC_SYSTEM_PROMPT : undefined;
      let baseSystemPrompt = buildEffectiveSystemPrompt(
        settings.promptMode,
        settings.customSystemPrompt,
        { ...workspaceContext, attachedFiles: [] },
        cliBasePrompt,
      );
      let nativeSystemPrompt = buildEffectiveSystemPrompt(
        settings.promptMode,
        settings.customSystemPrompt,
        { ...workspaceContext, attachedFiles: [] },
        workspacePath
          ? NATIVE_TOOLS_SYSTEM_PROMPT
          : NATIVE_TOOLS_NO_WORKSPACE_SYSTEM_PROMPT,
      );
      const rulesBlock = buildProjectRulesBlock(rulesText);
      const skillsBlock = buildSkillsCatalogBlock(
        filterEnabledSkills(skillsList, settings.disabledSkills),
      );
      if (rulesBlock) {
        baseSystemPrompt += `\n\n${rulesBlock}`;
        nativeSystemPrompt += `\n\n${rulesBlock}`;
      }
      if (skillsBlock) {
        baseSystemPrompt += `\n\n${skillsBlock}`;
        nativeSystemPrompt += `\n\n${skillsBlock}`;
      }

      // Remote transports (http/sse) have a URL and no command, so a
      // command-only filter silently excluded every HTTP/SSE server from runs.
      const enabledMcpServers = settings.mcpServers.filter(isMcpServerRunnable);
      const adapter = getProvider(providerId);
      if (userImages.length > 0 && !isCli && !adapter.capabilities.supportsVision) {
        get().pushToast(
          'info',
          'Selected provider does not accept image input; images were ignored for this turn.',
        );
      }

      if (isCli) {
        if (
          enabledMcpServers.length > 0 &&
          cliKey &&
          ['claude', 'codebuddy', 'copilot'].includes(cliKey)
        ) {
          const mcpFlag = cliKey === 'copilot' ? '--additional-mcp-config' : '--mcp-config';
          updateAssistant((m) => ({
            ...m,
            thinking: `${m.thinking ?? ''}[MCP] Passing ${enabledMcpServers.length} MCP server config(s) natively to ${cliKey} CLI via ${mcpFlag}.\n`,
          }));
        }
        const cliResumeId = activeThread.cliSessionIds?.[providerId];
        if (cliResumeId) {
          updateAssistant((m) => ({
            ...m,
            thinking: `${m.thinking ?? ''}[CLI] Resuming session ${cliResumeId}\n`,
          }));
        }

        const cliConversation: ProviderMessage[] = buildRequestHistory(
          nextThreads.find((t) => t.id === threadId)!.messages,
          assistantMsgId,
        ).map((m) => {
            let content = m.id === userMsg.id ? effectivePrompt : m.content;
            if (m.id !== userMsg.id && m.role === 'user' && m.attachments?.length) {
              content += `\n\n[Previously attached files: ${m.attachments
                .map((a) => a.relativePath)
                .join(', ')}]`;
            }
            if (m.id !== userMsg.id && m.role === 'user' && m.attachedDocuments?.length) {
              content += `\n\n[Previously attached PDFs: ${m.attachedDocuments
                .map((doc) => doc.name)
                .join(', ')}]`;
            }
            return {
              role: m.role,
              content,
              ...(m.isCompactSummary ? { isCompactSummary: true } : {}),
            };
          });

        if (pendingImages.length > 0) {
          if (isTauriRuntime()) {
            const imagePaths: string[] = [];
            for (const img of pendingImages) {
              try {
                imagePaths.push(
                  await saveTempAttachment(img.name || 'image.png', img.data),
                );
              } catch (err) {
                get().pushToast(
                  'error',
                  toErrorMessage(err, `Could not prepare image ${img.name}.`),
                );
              }
            }
            if (imagePaths.length > 0) {
              effectivePrompt += `\n\n[Attached images — saved locally; open them with your file tools if the task needs them]\n${imagePaths
                .map((path) => `- ${path}`)
                .join('\n')}`;
            }
          } else {
            get().pushToast(
              'info',
              'Image attachments need the NexusAgent desktop app when using a local CLI.',
            );
          }
        }

        if (pendingDocuments.length > 0) {
          if (isTauriRuntime()) {
            const documentPaths: string[] = [];
            for (const doc of pendingDocuments) {
              try {
                documentPaths.push(
                  await saveTempAttachment(doc.name || 'document.pdf', doc.data),
                );
              } catch (err) {
                get().pushToast(
                  'error',
                  toErrorMessage(err, `Could not prepare ${doc.name}.`),
                );
              }
            }
            if (documentPaths.length > 0) {
              effectivePrompt += `\n\n[Attached PDFs — saved locally; open them with your file tools if the task needs them]\n${documentPaths
                .map((path) => `- ${path}`)
                .join('\n')}`;
            }
          } else {
            get().pushToast(
              'info',
              'PDF attachments need the NexusAgent desktop app when using a local CLI.',
            );
          }
        }

        const latestCliIdHolder: { id?: string | null } = { id: cliResumeId };
        const result = await adapter.sendMessage(
          cliConversation,
          {
            providerId,
            model: effectiveModel,
            apiKey: '',
            baseUrl: '',
            temperature: settings.temperature,
            maxTokens: settings.maxTokens,
            systemPrompt: baseSystemPrompt,
            cliBinaryPath: cliCfg?.binaryPath,
            cliArgsOverride: splitCustomArgs(cliCfg?.customArgs),
            mcpServers: enabledMcpServers,
            permissionMode: activePermissionMode,
            approvalBridge: settings.cliApprovalBridge !== false,
            cliSessionId: cliResumeId,
            sessionId,
            reasoningEffort: resolveCliReasoningEffort(
              providerId,
              activeThread.model,
              activeThread.effort,
              settings,
              get().cliStatuses,
            ),
            cliModelFlag: resolveCliFlag(
              cliCfg?.modelFlag,
              cliStatus?.capabilities?.modelFlag,
              cliStatus?.capabilities?.rawHelpAvailable,
            ),
            cliEffortFlag: resolveCliFlag(
              cliCfg?.effortFlag,
              cliStatus?.capabilities?.effortFlag,
              cliStatus?.capabilities?.rawHelpAvailable,
            ),
            cliTimeoutMs:
              cliCfg?.timeoutMinutes && cliCfg.timeoutMinutes > 0
                ? cliCfg.timeoutMinutes * 60_000
                : undefined,
          },
          workspaceContext,
          (chunk) => {
            if (chunk.type === 'text' && chunk.delta) {
              closeThinking();
              bufferedText += chunk.delta;
              scheduleFlush();
            } else if (chunk.type === 'thinking' && chunk.delta) {
              openThinking();
              bufferedThinking += chunk.delta;
              scheduleFlush();
            } else if (chunk.type === 'session_id' && chunk.sessionId !== undefined) {
              latestCliIdHolder.id = chunk.sessionId || null;
            } else if (chunk.type === 'activity' && chunk.activity) {
              flushBuffered();
              applyActivity(chunk.activity);
            } else if (chunk.type === 'modified_files' && chunk.modifiedFiles) {
              flushBuffered();
              updateAssistant((m) => ({
                ...m,
                detectedFiles: chunk.modifiedFiles,
                modifiedFilesTruncated: Boolean(chunk.modifiedFilesTruncated),
              }));
              persistThreads(get().threads, get().activeThreadId);
              if (workspacePath === get().workspacePath) void get().refreshWorkspaceTree();
            } else if (chunk.type === 'error' && chunk.error) {
              closeThinking();
              flushBuffered();
              updateAssistant((m) => ({ ...m, error: chunk.error }));
            } else if (chunk.type === 'usage' && chunk.usage) {
              const usage = withReportedContext(chunk.usage);
              updateAssistant((m) => ({
                ...m,
                tokenUsage: mergeTokenUsage(m.tokenUsage, usage),
              }));
            } else if (chunk.type === 'context_window' && chunk.contextWindow) {
              const thread = get().threads.find((t) => t.id === threadId);
              if (thread) {
                get().recordCliContextWindow(
                  thread.providerId,
                  thread.model,
                  chunk.contextWindow,
                );
                if (chunk.contextWindowModel && chunk.contextWindowModel !== thread.model) {
                  get().recordCliContextWindow(
                    thread.providerId,
                    chunk.contextWindowModel,
                    chunk.contextWindow,
                  );
                }
              }
            } else if (chunk.type === 'rate_limit' && chunk.rateLimits?.length) {
              const thread = get().threads.find((t) => t.id === threadId);
              const tool = thread ? getCliToolKey(thread.providerId) : undefined;
              if (tool) get().recordCliRateLimits(tool, chunk.rateLimits);
            } else if (chunk.type === 'tasks' && chunk.tasks) {
              flushBuffered();
              const tasks = chunk.tasks;
              updateAssistant((m) => ({ ...m, tasks }));
            }
          },
        );
        flushBuffered();
        if (result && result.startedNewSession && latestCliIdHolder.id === cliResumeId) {
          latestCliIdHolder.id = null;
        }
        if (latestCliIdHolder.id !== cliResumeId) {
          const savedSid = latestCliIdHolder.id || undefined;
          set((state) => ({
            threads: state.threads.map((t) => {
              if (t.id !== threadId) return t;
              const nextIds = { ...t.cliSessionIds };
              if (savedSid) nextIds[providerId] = savedSid;
              else delete nextIds[providerId];
              return { ...t, cliSessionIds: nextIds };
            }),
          }));
        }
      } else {
        // Direct API mode: native function-calling agent loop over built-in + MCP tools.
        const rawHistory = buildRequestHistory(
          nextThreads.find((t) => t.id === threadId)!.messages,
          assistantMsgId,
        );

        const mappedHistory: ProviderMessage[] = [];
        for (const m of rawHistory) {
          if (m.role === 'assistant' && m.contextMessages && m.contextMessages.length > 0) {
            for (const cm of m.contextMessages) {
              mappedHistory.push({
                role: cm.role,
                content: cm.content,
                ...(cm.thinking ? { thinking: cm.thinking } : {}),
                ...(cm.thinkingBlocks ? { thinkingBlocks: cm.thinkingBlocks } : {}),
                ...(cm.toolCalls ? { toolCalls: cm.toolCalls } : {}),
                ...(cm.toolResults ? { toolResults: cm.toolResults } : {}),
                ...(cm.responseOutputItems
                  ? { responseOutputItems: cm.responseOutputItems }
                  : {}),
                ...(cm.reasoningDetails?.length
                  ? { reasoningDetails: cm.reasoningDetails }
                  : {}),
              });
            }
            continue;
          }
          const isCurrentUser = m.id === userMsg.id;
          let content = isCurrentUser ? effectivePrompt : m.content;
          if (m.role === 'user' && m.attachments?.length) {
            if (isCurrentUser) {
              content += m.attachments
                .map((a) => `\n\n[Attached: ${a.relativePath}]\n\`\`\`\n${a.content}\n\`\`\``)
                .join('');
            } else {
              content += `\n\n[Previously attached files: ${m.attachments
                .map((a) => a.relativePath)
                .join(', ')}]`;
            }
          }
          if (m.role === 'user' && m.attachedDocuments?.length) {
            if (isCurrentUser) {
              content += m.attachedDocuments
                .map((doc) => {
                  const pages = doc.pages
                    ? ` (${doc.pages} page${doc.pages === 1 ? '' : 's'})`
                    : '';
                  const label = `[Attached PDF: ${doc.name}${pages}]`;
                  if (nativePdf) return `\n\n${label}`;
                  const body = doc.text?.trim()
                    ? doc.text.trim()
                    : 'No selectable text could be extracted from this PDF (it may be scanned images).';
                  return `\n\n${label}\n\`\`\`\n${body}\n\`\`\``;
                })
                .join('');
            } else {
              content += `\n\n[Previously attached PDFs: ${m.attachedDocuments
                .map((doc) => doc.name)
                .join(', ')}]`;
            }
          }
          const images =
            isCurrentUser && userImages.length > 0 && adapter.capabilities.supportsVision
              ? userImages
              : undefined;
          const documents =
            isCurrentUser && nativePdf && userDocuments.length > 0
              ? userDocuments.map((doc) => ({
                  name: doc.name,
                  mimeType: doc.mimeType,
                  data: doc.data,
                }))
              : undefined;
          mappedHistory.push({
            role: m.role,
            content,
            ...(m.isCompactSummary ? { isCompactSummary: true } : {}),
            ...(images ? { attachedImages: images } : {}),
            ...(documents ? { attachedDocuments: documents } : {}),
          });
        }
        let conversationMessages: ProviderMessage[] =
          normalizeConversationMessages(mappedHistory);

        // Server-side search (Anthropic / OpenAI Responses / Gemini) replaces the
        // built-in web tools when the connection enables it; Plan mode stays offline.
        const apiStyleForRun = activeThread.openAiApiStyle ?? apiCfg?.openAiApiStyle;
        const nativeWebSearchActive =
          !isCli &&
          activePermissionMode !== 'plan' &&
          Boolean(apiCfg?.nativeWebSearch) &&
          supportsNativeWebSearch(providerId, apiStyleForRun);
        const builtinDefs =
          settings.promptMode === 'agentic'
            ? filterBuiltinToolsForNativeSearch(
                filterBuiltinToolsForRuntime(
                  filterBuiltinToolsForWorkspace(
                    getBuiltinToolDefinitions(activePermissionMode),
                    Boolean(workspacePath),
                  ),
                  isTauriRuntime(),
                ),
                nativeWebSearchActive,
              )
            : [];

        // Subagents (direct API chats only). Explicit by default: the Agent tool is
        // offered only when the user mentioned an @agent, enabled the thread's
        // Subagents chip, or turned on automatic delegation in Settings.
        const registeredSubagents = getRegisteredSubagents(get().customAgents);
        const mentionedSubagents = extractMentionedSubagents(trimmedInput, registeredSubagents);
        const mentionRestriction =
          mentionedSubagents.length > 0
            ? mentionedSubagents.map((name) => name.toLowerCase())
            : null;
        const availableSubagents = mentionRestriction
          ? registeredSubagents.filter((agent) =>
              mentionRestriction.includes(agent.name.toLowerCase()),
            )
          : registeredSubagents;
        const subagentsAuto = Boolean(settings.subagentsAuto);
        const subagentsTriggered =
          subagentsAuto ||
          Boolean(activeThread.subagentsEnabled) ||
          mentionedSubagents.length > 0;
        const subagentsAllowed =
          settings.promptMode === 'agentic' &&
          Boolean(workspacePath) &&
          subagentsTriggered &&
          availableSubagents.length > 0;
        const subagentToolDef = subagentsAllowed
          ? buildAgentToolDefinition(availableSubagents)
          : null;
        let mcpRegistry = buildMcpToolRegistry([]);

        const mcpCacheKey = mcpCacheKeyFor(workspacePath, enabledMcpServers);
        if (enabledMcpServers.length > 0) {
          let reports: McpServerToolsReport[];
          if (storeMutable.mcpToolsCache?.key === mcpCacheKey) {
            // Sessions and tools are already live from an earlier turn.
            reports = storeMutable.mcpToolsCache.reports;
          } else {
            updateAssistant((m) => ({
              ...m,
              thinking: `${m.thinking ?? ''}[MCP] Connecting to ${enabledMcpServers.length} enabled MCP server(s)…\n`,
            }));
            reports = await listMcpTools(enabledMcpServers, workspacePath);
            storeMutable.mcpToolsCache = { key: mcpCacheKey, reports };
            for (const r of reports) {
              const line = r.error
                ? `[MCP] ${r.serverName}: failed (${r.error})\n`
                : `[MCP] ${r.serverName}: ${r.tools.length} tool(s) ready\n`;
              updateAssistant((m) => ({ ...m, thinking: (m.thinking ?? '') + line }));
            }
            // A server that cannot start must be visible outside the collapsed
            // thinking text: tell the user which server failed and where to look.
            const failed = reports.filter((r) => r.error);
            if (failed.length > 0) {
              get().pushToast(
                'error',
                `${pluralize(failed.length, 'MCP server')} failed to connect: ${failed
                  .map((r) => r.serverName)
                  .join(', ')}. See Settings → MCP Servers for details.`,
              );
            }
          }
          const allTools = reports.flatMap((r) => r.tools);
          mcpRegistry = buildMcpToolRegistry(allTools);
          set({
            mcpStatus: {
              total: reports.length,
              connected: reports.filter((r) => !r.error).length,
              tools: allTools.length,
              errors: reports
                .filter((r) => r.error)
                .map((r) => `${r.serverName}: ${r.error}`),
            },
          });
        }

        const advertisedMcpTools =
          activePermissionMode === 'plan'
            ? mcpRegistry.tools.filter(
                (t) => mcpRegistry.lookup(t.name)?.readOnlyHint === true,
              )
            : mcpRegistry.tools;
        const toolDefs = [
          ...builtinDefs,
          ...(settings.promptMode === 'agentic' ? [getAppHelpToolDefinition()] : []),
          ...(subagentToolDef ? [subagentToolDef] : []),
          ...advertisedMcpTools,
        ];
        if (subagentsAllowed) {
          const note = mentionRestriction
            ? `Subagent note: the user explicitly mentioned ${mentionedSubagents
                .map((name) => `@${name}`)
                .join(', ')}. Delegate to the mentioned subagent(s) with the Agent tool (subagent_type: ${availableSubagents
                .map((a) => a.name)
                .join(', ')}) and then summarize their results for the user.`
            : 'Subagent note: subagents are enabled for this thread. Use the Agent tool when independent research, review or implementation work can be delegated; do not spawn subagents for trivial tasks.';
          nativeSystemPrompt += `\n\n${note}`;
          baseSystemPrompt += `\n\n${note}`;
        } else if (settings.promptMode === 'agentic') {
          const note = workspacePath
            ? subagentsDisabledNote()
            : 'Subagents need a workspace folder. If the user asks for subagents, ask them to open a project folder first.';
          nativeSystemPrompt += `\n\n${note}`;
          baseSystemPrompt += `\n\n${note}`;
        }
        let useNativeTools = toolDefs.length > 0;
        let retriedWithoutTools = false;

        const effectiveCatalogEntry = getApiCatalogEntry(
          providerId as ApiProviderId,
          effectiveModel,
          settings,
        );
        const baseModelConfig: ModelConfig = {
          providerId,
          model: effectiveModel,
          apiKey: apiCfg?.apiKey ?? '',
          baseUrl: apiCfg?.baseUrl ?? '',
          temperature: settings.temperature,
          maxTokens: settings.maxTokens,
          systemPrompt: baseSystemPrompt,
          openAiApiStyle: activeThread.openAiApiStyle ?? apiCfg?.openAiApiStyle,
          nativeWebSearch: nativeWebSearchActive,
          reasoningEffort: resolveApiReasoningEffort(
            providerId as ApiProviderId,
            effectiveModel,
            activeThread.effort,
            settings,
          ),
          reasoningMode: apiCfg?.reasoningMode,
          reasoningMandatory: effectiveCatalogEntry?.reasoningMandatory,
          reasoningDefaultEnabled: effectiveCatalogEntry?.reasoningDefaultEnabled,
          mcpServers: enabledMcpServers,
          sessionId,
        };

        const toolCtx = {
          workspacePath,
          permissionMode: activePermissionMode,
          sessionGrants,
          requestApproval,
          lookupMcpTool: mcpRegistry.lookup,
          allowedToolNames: new Set(toolDefs.map((t) => t.name)),
          signal: controller.signal,
          threadId,
          registerBackgroundTask: (task: {
            id: string;
            threadId: string;
            command: string;
            runId: string;
          }) => get().registerBackgroundTask(task),
          finishBackgroundTask: (
            taskId: string,
            result: {
              exitCode: number | null;
              stdout: string;
              stderr: string;
              timedOut: boolean;
              cancelled?: boolean;
              durationMs?: number;
            },
          ) => get().finishBackgroundTask(taskId, result),
          failBackgroundTask: (taskId: string, error: string) =>
            get().failBackgroundTask(taskId, error),
          getBackgroundTask: (taskId: string) =>
            get().backgroundTasks.find((task) => task.id === taskId),
        };

        const maxToolRounds = Math.min(
          60,
          Math.max(1, Math.floor(Number(settings.maxToolRounds) || 20)),
        );

        /**
         * Runs one subagent to completion in its own context and returns its final
         * summary. Tool calls are executed with the same executor, permission mode
         * (inherited, or stricter when the agent asks for plan) and approval dialog.
         */
        type SubagentStep = {
          label: string;
          detail?: string;
          status: 'running' | 'done' | 'error';
        };
        const describeSubagentStep = (
          name: string,
          args: Record<string, unknown> | undefined,
        ): { label: string; detail?: string } => {
          const classified = classifyToolActivity(name, args);
          const rawDetail =
            classified.detail ??
            [args?.command, args?.path, args?.file_path, args?.relative_path, args?.pattern, args?.query].find(
              (value): value is string => typeof value === 'string' && value.trim().length > 0,
            );
          return {
            label: classified.label,
            detail:
              typeof rawDetail === 'string'
                ? rawDetail.replace(/\s+/g, ' ').trim().slice(0, 140)
                : undefined,
          };
        };

        /**
         * Runs one subagent to completion in its own fresh context. Supports nested
         * subagents (up to MAX_SUBAGENT_DEPTH levels), isolated Git worktrees, MCP
         * server allow-lists and preloaded skills. Returns the summary plus a compact
         * step list for the activity row.
         */
        const runSubagent = async (
          def: SubagentDefinition,
          prompt: string,
          activityId: string,
          options: {
            depth?: number;
            parentSignal?: AbortSignal;
            parentPermissionMode?: PermissionMode;
            /** Background subagent: it outlives the parent turn. */
            detached?: boolean;
          } = {},
        ): Promise<{
          status: 'done' | 'error' | 'stopped';
          summary: string;
          error?: string;
          usage?: TokenUsageInfo;
          model: string;
          modifiedFiles: ModifiedWorkspaceFile[];
          steps: SubagentStep[];
          worktree?: { path: string; branch: string; kept: boolean };
        }> => {
          const depth = options.depth ?? 1;
          const subModel = def.model?.trim() || effectiveModel;
          const maxTurns = Math.min(
            MAX_SUBAGENT_TURNS,
            Math.max(1, Math.floor(Number(def.maxTurns) || DEFAULT_SUBAGENT_TURNS)),
          );
          const baseMode: PermissionMode = options.parentPermissionMode ?? activePermissionMode;
          const subMode: PermissionMode =
            def.permissionMode === 'plan' ? 'plan' : baseMode;
          const steps: SubagentStep[] = [];
          const parentSignal = options.parentSignal ?? controller.signal;
          const subController = new AbortController();
          const onParentAbort = () => subController.abort();
          if (parentSignal.aborted) subController.abort();
          else parentSignal.addEventListener('abort', onParentAbort, { once: true });
          const runKey = `${threadId}:${activityId}`;
          subagentControllers.set(runKey, subController);
          const cleanupSub = () => {
            parentSignal.removeEventListener('abort', onParentAbort);
            if (subagentControllers.get(runKey) === subController) {
              subagentControllers.delete(runKey);
            }
          };
          let worktreeBase: string | null = null;
          let worktreeInfo: { path: string; branch: string } | undefined;
          let usage: TokenUsageInfo | undefined;
          const modifiedFiles: ModifiedWorkspaceFile[] = [];

          const finalize = async (result: {
            status: 'done' | 'error' | 'stopped';
            summary: string;
            error?: string;
            usage?: TokenUsageInfo;
            model: string;
            modifiedFiles: ModifiedWorkspaceFile[];
          }): Promise<{
            status: 'done' | 'error' | 'stopped';
            summary: string;
            error?: string;
            usage?: TokenUsageInfo;
            model: string;
            modifiedFiles: ModifiedWorkspaceFile[];
            steps: SubagentStep[];
            worktree?: { path: string; branch: string; kept: boolean };
          }> => {
            cleanupSub();
            if (!worktreeInfo) {
              return { ...result, steps };
            }
            const base = worktreeBase;
            let kept = true;
            const status = await gitStatus(worktreeInfo.path).catch(() => null);
            if (base && status && status.isRepo && status.files.length === 0) {
              await gitWorktreeRemove(base, worktreeInfo.path, false).catch(() => undefined);
              kept = false;
            }
            const note = kept
              ? `\n\n[Isolated worktree: changes are on branch ${worktreeInfo.branch} at ${worktreeInfo.path}. They are not in the main workspace.]`
              : '\n\n[Isolated worktree was clean and has been removed.]';
            return {
              ...result,
              summary: result.status === 'done' ? `${result.summary}${note}` : result.summary,
              // Edits inside an isolated worktree are not part of the main workspace.
              modifiedFiles: [],
              steps,
              worktree: { ...worktreeInfo, kept },
            };
          };

          try {
            let subWorkspace = workspacePath;
            if (def.isolation === 'worktree' && workspacePath) {
              const branch = `nexus-agent/${def.name}-${Date.now().toString(36)}`;
              try {
                const wt = await gitWorktreeAdd(workspacePath, branch);
                worktreeBase = workspacePath;
                worktreeInfo = { path: wt.path, branch: wt.branch ?? branch };
                subWorkspace = wt.path;
                steps.push({
                  label: 'worktree',
                  detail: `${worktreeInfo.branch} → ${worktreeInfo.path}`.slice(0, 140),
                  status: 'done',
                });
              } catch (err) {
                return finalize({
                  status: 'error',
                  summary: '',
                  error: `Could not create an isolated worktree: ${toErrorMessage(err)}`,
                  model: subModel,
                  modifiedFiles: [],
                });
              }
            }

            const allowSet =
              def.tools && def.tools.length > 0
                ? new Set(def.tools.map((tool) => tool.toLowerCase()))
                : null;
            const subBuiltins = filterBuiltinToolsForRuntime(
              filterBuiltinToolsForWorkspace(
                getBuiltinToolDefinitions(subMode),
                Boolean(subWorkspace),
              ),
              isTauriRuntime(),
            );
            const mcpAllowed =
              def.mcpServers && def.mcpServers.length > 0
                ? new Set(def.mcpServers.map((server) => server.toLowerCase()))
                : null;
            const subMcps = advertisedMcpTools.filter((tool) => {
              if (!mcpAllowed) return true;
              const info = mcpRegistry.lookup(tool.name);
              if (!info) return false;
              return (
                mcpAllowed.has((info.serverName ?? '').toLowerCase()) ||
                mcpAllowed.has(info.serverId.toLowerCase())
              );
            });
            const canNest = depth < MAX_SUBAGENT_DEPTH && availableSubagents.length > 0;
            const nestedAgentTool = canNest
              ? buildAgentToolDefinition(availableSubagents)
              : null;
            const subToolDefs = [
              ...subBuiltins,
              ...(nestedAgentTool ? [nestedAgentTool] : []),
              ...subMcps,
            ].filter(
              (tool) => !allowSet || allowSet.has(tool.name.toLowerCase()),
            );
            const subToolCtx = {
              ...toolCtx,
              workspacePath: subWorkspace,
              permissionMode: subMode,
              allowedToolNames: new Set(subToolDefs.map((tool) => tool.name)),
              requestApproval: (req: ApprovalRequest) =>
                requestApproval(
                  { ...req, subagentLabel: def.name },
                  { detached: Boolean(options.detached) },
                ),
              signal: subController.signal,
            };

            let skillsBlock = '';
            if (def.skills && def.skills.length > 0) {
              const enabledSkills = filterEnabledSkills(get().skills, settings.disabledSkills);
              const chunks: string[] = [];
              for (const skillName of def.skills.slice(0, 4)) {
                const match = enabledSkills.find(
                  (skill) => skill.name.toLowerCase() === skillName.toLowerCase(),
                );
                if (!match) continue;
                const body = await loadSkillContent(match).catch(() => '');
                if (body.trim()) {
                  chunks.push(`--- Skill: ${match.name} ---\n${body.slice(0, 12_000)}`);
                }
              }
              skillsBlock = chunks.join('\n\n');
            }

            const subSystemPrompt = buildSubagentSystemPrompt(def, {
              workspacePath: subWorkspace,
              permissionMode: subMode,
              toolNames: subToolDefs.map((tool) => tool.name),
              canNest: subToolDefs.some((tool) => tool.name === 'Agent'),
              rulesBlock,
              skillsBlock,
              model: subModel,
            });
            const subCatalogEntry =
              subModel === effectiveModel
                ? effectiveCatalogEntry
                : getApiCatalogEntry(providerId as ApiProviderId, subModel, settings);
            const subModelConfig: ModelConfig = {
              ...baseModelConfig,
              model: subModel,
              systemPrompt: subSystemPrompt,
              nativeWebSearch: false,
              reasoningEffort:
                subModel === effectiveModel
                  ? baseModelConfig.reasoningEffort
                  : resolveApiReasoningEffort(
                      providerId as ApiProviderId,
                      subModel,
                      undefined,
                      settings,
                    ),
              reasoningMandatory: subCatalogEntry?.reasoningMandatory,
              reasoningDefaultEnabled: subCatalogEntry?.reasoningDefaultEnabled,
              tools: subToolDefs,
            };
            const subWorkspaceContext = {
              ...workspaceContext,
              workspacePath: subWorkspace,
              fileTreeSummary: [],
              attachedFiles: [],
              signal: subController.signal,
            };
            let convo: ProviderMessage[] = [{ role: 'user', content: prompt }];
            let finalText = '';
            const stoppedResult = () =>
              finalize({
                status: 'stopped',
                summary: '',
                usage,
                model: subModel,
                modifiedFiles,
              });
            for (let turn = 0; turn < maxTurns; turn += 1) {
              if (subController.signal.aborted) {
                return stoppedResult();
              }
              let roundText = '';
              let roundToolCalls: ToolCallRequest[] = [];
              let roundUsage: TokenUsageInfo | undefined;
              let roundError = '';
              let roundResponseItems: unknown[] = [];
              let roundReasoningDetails: unknown[] = [];
              try {
                await adapter.sendMessage(
                  convo,
                  subModelConfig,
                  subWorkspaceContext,
                  (chunk) => {
                    if (chunk.type === 'text' && chunk.delta) {
                      roundText += chunk.delta;
                    } else if (chunk.type === 'reasoning_details' && chunk.reasoningDetails?.length) {
                      roundReasoningDetails = chunk.reasoningDetails;
                    } else if (chunk.type === 'tool_calls' && chunk.toolCalls) {
                      roundToolCalls = [...roundToolCalls, ...chunk.toolCalls];
                      if (chunk.responseOutputItems?.length) {
                        roundResponseItems = [...chunk.responseOutputItems];
                      }
                    } else if (chunk.type === 'error' && chunk.error) {
                      roundError = chunk.error;
                    } else if (chunk.type === 'usage' && chunk.usage) {
                      roundUsage = mergeTokenUsage(roundUsage, withReportedContext(chunk.usage));
                    }
                  },
                );
              } catch (err) {
                if (subController.signal.aborted) {
                  return stoppedResult();
                }
                return finalize({
                  status: 'error',
                  summary: '',
                  error: toErrorMessage(err, 'Subagent request failed.'),
                  usage,
                  model: subModel,
                  modifiedFiles,
                });
              }
              if (roundUsage) usage = sumTokenUsage(usage, roundUsage);
              if (subController.signal.aborted) return stoppedResult();
              if (roundError) {
                return finalize({
                  status: 'error',
                  summary: '',
                  error: roundError,
                  usage,
                  model: subModel,
                  modifiedFiles,
                });
              }
              if (roundToolCalls.length === 0) {
                finalText = roundText;
                break;
              }
              convo = [
                ...convo,
                {
                  role: 'assistant',
                  content: roundText,
                  toolCalls: roundToolCalls,
                  ...(roundResponseItems.length > 0
                    ? { responseOutputItems: roundResponseItems }
                    : {}),
                  ...(roundReasoningDetails.length > 0
                    ? { reasoningDetails: roundReasoningDetails }
                    : {}),
                },
              ];
              const results: ToolResultMessage[] = [];
              for (const toolCall of roundToolCalls) {
                if (subController.signal.aborted) break;
                if (toolCall.parseError) {
                  steps.push({
                    label: toolCall.name,
                    detail: 'invalid JSON arguments',
                    status: 'error',
                  });
                  results.push({
                    toolCallId: toolCall.id,
                    name: toolCall.name,
                    content: `Invalid JSON arguments for ${toolCall.name}: ${toolCall.parseError}`,
                    isError: true,
                  });
                  continue;
                }
                if (toolCall.name === 'Agent' || toolCall.name === 'Task') {
                  // Depth first: at the limit, Agent is (correctly) not advertised,
                  // so checking the allow-list first would tell the model "not
                  // allowed to spawn" instead of the real depth-limit reason.
                  if (depth >= MAX_SUBAGENT_DEPTH) {
                    const msg = `Nested subagent depth limit reached (max ${MAX_SUBAGENT_DEPTH} levels).`;
                    steps.push({
                      label: 'Subagent',
                      detail: 'blocked — depth limit reached',
                      status: 'error',
                    });
                    results.push({
                      toolCallId: toolCall.id,
                      name: toolCall.name,
                      content: msg,
                      isError: true,
                    });
                    continue;
                  }
                  if (!subToolCtx.allowedToolNames.has('Agent')) {
                    const msg = `The "${def.name}" subagent is not allowed to spawn nested subagents.`;
                    steps.push({
                      label: 'Subagent',
                      detail: 'blocked — Agent tool not allowed',
                      status: 'error',
                    });
                    results.push({
                      toolCallId: toolCall.id,
                      name: toolCall.name,
                      content: msg,
                      isError: true,
                    });
                    continue;
                  }
                  const childArgs = toolCall.arguments ?? {};
                  const requested = String(
                    childArgs.subagent_type ?? childArgs.agent ?? '',
                  ).trim();
                  const childPrompt = String(childArgs.prompt ?? '').trim();
                  const childLabel =
                    String(childArgs.description ?? '').trim() || childPrompt.slice(0, 80);
                  const pool = availableSubagents;
                  const resolvedChild = resolveSubagent(pool, requested);
                  if (!resolvedChild.agent || !childPrompt) {
                    const msg = !resolvedChild.agent
                      ? resolvedChild.error ?? 'Unknown subagent.'
                      : 'The Agent tool requires a non-empty prompt.';
                    steps.push({
                      label: 'Subagent',
                      detail: msg.slice(0, 140),
                      status: 'error',
                    });
                    results.push({
                      toolCallId: toolCall.id,
                      name: toolCall.name,
                      content: msg,
                      isError: true,
                    });
                    continue;
                  }
                  const child = resolvedChild.agent;
                  steps.push({
                    label: `Subagent · ${child.name}`,
                    detail: childLabel.slice(0, 140) || undefined,
                    status: 'running',
                  });
                  const childRun = await runSubagent(
                    child,
                    childPrompt,
                    `${activityId}:${toolCall.id}`,
                    {
                      depth: depth + 1,
                      parentSignal: subController.signal,
                      parentPermissionMode: subMode,
                      detached: Boolean(options.detached),
                    },
                  );
                  const childStep = steps[steps.length - 1];
                  childStep.status = childRun.status === 'done' ? 'done' : 'error';
                  for (const nestedStep of childRun.steps.slice(0, 20)) {
                    steps.push({
                      label: `↳ ${nestedStep.label}`,
                      detail: nestedStep.detail,
                      status: nestedStep.status,
                    });
                  }
                  if (childRun.usage) usage = sumTokenUsage(usage, childRun.usage);
                  if (!worktreeInfo && childRun.modifiedFiles.length > 0) {
                    modifiedFiles.push(...childRun.modifiedFiles);
                  }
                  const content =
                    childRun.status === 'done'
                      ? childRun.summary
                      : childRun.status === 'stopped'
                        ? 'Nested subagent was stopped by the user.'
                        : `Nested subagent failed: ${childRun.error ?? 'unknown error'}`;
                  results.push({
                    toolCallId: toolCall.id,
                    name: toolCall.name,
                    content,
                    isError: childRun.status !== 'done',
                  });
                  continue;
                }
                const step = describeSubagentStep(toolCall.name, toolCall.arguments);
                steps.push({ ...step, status: 'running' });
                const out = await executeAgentTool(toolCall.name, toolCall.arguments, subToolCtx);
                steps[steps.length - 1] = {
                  ...step,
                  status: out.isError ? 'error' : 'done',
                };
                if (out.modifiedFiles?.length) modifiedFiles.push(...out.modifiedFiles);
                results.push({
                  toolCallId: toolCall.id,
                  name: toolCall.name,
                  content: out.content,
                  isError: out.isError,
                  ...(out.images && out.images.length > 0 ? { images: out.images } : {}),
                });
              }
              if (subController.signal.aborted) return stoppedResult();
              convo = [...convo, { role: 'user', content: '', toolResults: results }];
              finalText = roundText;
              if (turn === maxTurns - 1) {
                finalText = roundText.trim()
                  ? roundText
                  : `Subagent stopped after reaching its ${maxTurns}-turn limit before returning a final summary.`;
              }
            }
            if (subController.signal.aborted) return stoppedResult();
            return finalize({
              status: 'done',
              summary: finalText.trim() || '(subagent returned no summary)',
              usage,
              model: subModel,
              modifiedFiles,
            });
          } catch (err) {
            if (subController.signal.aborted) {
              return finalize({
                status: 'stopped',
                summary: '',
                model: subModel,
                modifiedFiles: [],
              });
            }
            return finalize({
              status: 'error',
              summary: '',
              error: toErrorMessage(err, 'Subagent failed.'),
              model: subModel,
              modifiedFiles: [],
            });
          }
        };

        let turnUsage: TokenUsageInfo | undefined;
        const turnToolMessages: ToolTranscriptMessage[] = [];
        let lastRoundText = '';
        let lastRoundResponseItems: unknown[] = [];

        for (let round = 0; ; round++) {
          if (controller.signal.aborted) break;
          if (round >= maxToolRounds) {
            const notice = `[Stopped after ${maxToolRounds} tool rounds — send a follow-up message to continue.]`;
            updateAssistant((m) => ({
              ...m,
              content: m.content ? `${m.content}\n\n${notice}` : notice,
              thinking: `${m.thinking ?? ''}\n[Agent] Reached maximum of ${maxToolRounds} tool rounds for this turn. Send a follow-up to continue.\n`,
            }));
            break;
          }

          let roundText = '';
          let roundThinking = '';
          let roundThinkingBlocks: import('../providers/types').ThinkingBlockData[] = [];
          let roundHadError = false;
          let roundErrorMessage = '';
          let roundToolCalls: ToolCallRequest[] = [];
          let roundResponseItems: unknown[] = [];
          let roundReasoningDetails: unknown[] = [];
          let roundUsage: TokenUsageInfo | undefined;
          const assistantContentBeforeRound =
            get()
              .threads.find((t) => t.id === threadId)
              ?.messages.find((m) => m.id === assistantMsgId)?.content ?? '';
          const modelCfg: ModelConfig = {
            ...baseModelConfig,
            systemPrompt: useNativeTools ? nativeSystemPrompt : baseSystemPrompt,
            ...(useNativeTools ? { tools: toolDefs } : {}),
          };

          try {
            await adapter.sendMessage(
              conversationMessages,
              modelCfg,
              workspaceContext,
              (chunk) => {
                if (chunk.type === 'text' && chunk.delta) {
                  closeThinking();
                  roundText += chunk.delta;
                  bufferedText += chunk.delta;
                  scheduleFlush();
                } else if (chunk.type === 'thinking' && chunk.delta) {
                  openThinking();
                  roundThinking += chunk.delta;
                  bufferedThinking += chunk.delta;
                  scheduleFlush();
                } else if (chunk.type === 'model' && chunk.resolvedModel) {
                  const served = chunk.resolvedModel;
                  updateAssistant((m) => (m.model === served ? m : { ...m, model: served }));
                } else if (chunk.type === 'reasoning_details' && chunk.reasoningDetails?.length) {
                  roundReasoningDetails = chunk.reasoningDetails;
                } else if (chunk.type === 'tool_calls' && chunk.toolCalls) {
                  closeThinking();
                  roundToolCalls = [...roundToolCalls, ...chunk.toolCalls];
                  if (chunk.responseOutputItems?.length) {
                    roundResponseItems = [...chunk.responseOutputItems];
                  }
                } else if (chunk.type === 'error' && chunk.error) {
                  closeThinking();
                  roundHadError = true;
                  roundErrorMessage = chunk.error;
                  updateAssistant((m) => ({ ...m, error: chunk.error }));
                } else if (chunk.type === 'usage' && chunk.usage) {
                  roundUsage = mergeTokenUsage(roundUsage, withReportedContext(chunk.usage));
                } else if (chunk.type === 'activity' && chunk.activity) {
                  applyActivity(chunk.activity);
                } else if (chunk.type === 'done') {
                  if (chunk.thinkingBlocks?.length) {
                    roundThinkingBlocks = chunk.thinkingBlocks;
                  }
                  if (
                    chunk.responseOutputItems?.length &&
                    roundResponseItems.length === 0
                  ) {
                    roundResponseItems = [...chunk.responseOutputItems];
                  }
                }
              },
            );
          } catch (roundErr) {
            flushBuffered();
            const msg = toErrorMessage(roundErr);
            if (
              !retriedWithoutTools &&
              useNativeTools &&
              looksLikeUnsupportedToolsError(msg)
            ) {
              retriedWithoutTools = true;
              useNativeTools = false;
              round -= 1;
              updateAssistant((m) => ({
                ...m,
                content: assistantContentBeforeRound,
                error: undefined,
                thinking: `${m.thinking ?? ''}[Agent] Model/endpoint does not support native tools — retrying in standard prompt mode.\n`,
              }));
              continue;
            }
            throw roundErr;
          }

          flushBuffered();
          if (roundUsage) {
            turnUsage = sumTokenUsage(turnUsage, roundUsage);
            updateAssistant((m) => ({ ...m, tokenUsage: turnUsage }));
          }
          if (
            roundHadError &&
            !controller.signal.aborted &&
            !retriedWithoutTools &&
            useNativeTools &&
            looksLikeUnsupportedToolsError(roundErrorMessage)
          ) {
            retriedWithoutTools = true;
            useNativeTools = false;
            round -= 1;
            updateAssistant((m) => ({
              ...m,
              content: assistantContentBeforeRound,
              error: undefined,
              thinking: `${m.thinking ?? ''}[Agent] Model/endpoint does not support native tools — retrying in standard prompt mode.\n`,
            }));
            continue;
          }
          if (roundHadError || controller.signal.aborted) break;

          lastRoundText = roundText;
          lastRoundResponseItems = roundResponseItems;

          if (!useNativeTools || roundToolCalls.length === 0) break;

          // Native tool execution round: pair every tool_call_id with a result.
          conversationMessages = [
            ...conversationMessages,
            {
              role: 'assistant',
              content: roundText,
              ...(roundThinking.trim() ? { thinking: roundThinking } : {}),
              toolCalls: roundToolCalls,
              ...(roundThinkingBlocks.length > 0
                ? { thinkingBlocks: roundThinkingBlocks }
                : {}),
              ...(roundResponseItems.length > 0
                ? { responseOutputItems: roundResponseItems }
                : {}),
              ...(roundReasoningDetails.length > 0
                ? { reasoningDetails: roundReasoningDetails }
                : {}),
            },
          ];
          turnToolMessages.push({
            role: 'assistant',
            content: roundText,
            ...(roundThinking.trim() ? { thinking: roundThinking } : {}),
            ...(roundThinkingBlocks.length > 0
              ? { thinkingBlocks: roundThinkingBlocks }
              : {}),
            toolCalls: roundToolCalls,
            ...(roundResponseItems.length > 0
              ? { responseOutputItems: roundResponseItems }
              : {}),
            ...(roundReasoningDetails.length > 0
              ? { reasoningDetails: roundReasoningDetails }
              : {}),
          });
          updateAssistant((m) => ({
            ...m,
            // Separate the text streamed before this tool round from whatever
            // the model streams after it, so two text blocks never run
            // together as one paragraph ("CheckingDone").
            content:
              m.content && !/\n\s*$/.test(m.content) ? `${m.content}\n\n` : m.content,
            thinking: `${m.thinking ?? ''}\n[Agent] Executing ${pluralize(
              roundToolCalls.length,
              'tool call',
            )}: ${roundToolCalls.map((c) => c.name).join(', ')}\n`,
          }));

          const results: ToolResultMessage[] = [];
          const modifiedInRound: ModifiedWorkspaceFile[] = [];
          let truncatedInRound = false;
          const executeOne = async (call: ToolCallRequest): Promise<ToolResultMessage> => {
            if (controller.signal.aborted) {
              return {
                toolCallId: call.id,
                name: call.name,
                content: 'Cancelled before execution by user.',
              };
            }
            if (call.parseError) {
              updateAssistant((m) => ({
                ...m,
                thinking: `${m.thinking ?? ''}  → ${call.name}: invalid JSON arguments\n`,
              }));
              return {
                toolCallId: call.id,
                name: call.name,
                content: `Invalid JSON arguments for ${call.name}: ${call.parseError}`,
                isError: true,
              };
            }
            const activityId = `tool-${call.id}`;
            if (call.name === 'Agent' || call.name === 'Task') {
              const rawArgs = call.arguments ?? {};
              const requestedType = String(
                rawArgs.subagent_type ?? rawArgs.agent ?? '',
              ).trim();
              const taskPrompt = String(rawArgs.prompt ?? '').trim();
              const taskLabel =
                String(rawArgs.description ?? '').trim() || taskPrompt.slice(0, 80);
              const runInBackground =
                rawArgs.run_in_background === true || rawArgs.run_in_background === 'true';
              if (!subagentsAllowed) {
                applyActivity({
                  id: activityId,
                  kind: 'subagent',
                  label: 'Subagent',
                  detail: 'Subagents are disabled for this message',
                  status: 'error',
                });
                updateAssistant((m) => ({
                  ...m,
                  thinking: `${m.thinking ?? ''}  → ${call.name}: blocked (subagents disabled for this message)\n`,
                }));
                return {
                  toolCallId: call.id,
                  name: call.name,
                  content:
                    'Subagents are disabled for this message. Ask the user to mention @agent, use /subagent <agent> <task>, switch on the Subagents chip, or enable automatic subagent delegation in Settings.',
                  isError: true,
                };
              }
              const resolved = resolveSubagent(availableSubagents, requestedType);
              const agentDef = resolved.agent;
              if (!agentDef || !taskPrompt) {
                const reason = !agentDef
                  ? resolved.error ?? 'Unknown subagent.'
                  : 'The Agent tool requires a non-empty prompt.';
                applyActivity({
                  id: activityId,
                  kind: 'subagent',
                  label: 'Subagent',
                  detail: reason.slice(0, 180),
                  status: 'error',
                });
                return {
                  toolCallId: call.id,
                  name: call.name,
                  content: reason,
                  isError: true,
                };
              }
              const runLabel = `Subagent · ${agentDef.name}`;
              const runModel = agentDef.model?.trim() || effectiveModel;
              const runDetail = taskLabel.slice(0, 140) || undefined;
              const baseSubagent: SubagentActivityInfo = {
                name: agentDef.name,
                model: runModel,
                prompt: taskPrompt,
                ...(runInBackground ? { background: true } : {}),
              };
              applyActivity({
                id: activityId,
                kind: 'subagent',
                label: runLabel,
                detail: runDetail,
                status: 'running',
                subagent: baseSubagent,
              });
              updateAssistant((m) => ({
                ...m,
                thinking: `${m.thinking ?? ''}[Agent] Running subagent ${agentDef.name}: ${taskLabel || taskPrompt.slice(0, 80)}\\n`,
              }));
              if (runInBackground) {
                const backgroundDetail = taskLabel.slice(0, 140) || undefined;
                const finishBackground = (
                  sub: Awaited<ReturnType<typeof runSubagent>>,
                ) => {
                  const tokens = sub.usage
                    ? sub.usage.totalTokens ??
                      (sub.usage.inputTokens ?? 0) + (sub.usage.outputTokens ?? 0)
                    : undefined;
                  if (sub.usage) {
                    if (activeRuns.has(threadId) && !controller.signal.aborted) {
                      turnUsage = sumTokenUsage(turnUsage, sub.usage);
                      updateAssistant((m) => ({ ...m, tokenUsage: turnUsage }));
                    } else {
                      updateAssistant((m) => ({
                        ...m,
                        tokenUsage: sumTokenUsage(m.tokenUsage, sub.usage),
                      }));
                    }
                  }
                  if (sub.modifiedFiles.length > 0) {
                    const batch = [...sub.modifiedFiles];
                    updateAssistant((m) => ({
                      ...m,
                      detectedFiles: mergeTurnModifiedFiles(m.detectedFiles, batch),
                    }));
                    if (workspacePath === get().workspacePath) void get().refreshWorkspaceTree();
                  }
                  const finalStatus: 'done' | 'stopped' | 'error' =
                    sub.status === 'done'
                      ? 'done'
                      : sub.status === 'stopped'
                        ? 'stopped'
                        : 'error';
                  applyActivity({
                    id: activityId,
                    kind: 'subagent',
                    label: runLabel,
                    detail:
                      sub.status === 'error'
                        ? (sub.error ?? 'Subagent failed').slice(0, 180)
                        : backgroundDetail,
                    status: finalStatus,
                    subagent: {
                      name: agentDef.name,
                      model: sub.model,
                      prompt: taskPrompt,
                      background: true,
                      ...(sub.status === 'done' && sub.summary
                        ? { summary: sub.summary.slice(0, 12_000) }
                        : {}),
                      ...(sub.status === 'error' && sub.error ? { error: sub.error } : {}),
                      ...(tokens !== undefined ? { tokens } : {}),
                      ...(sub.steps.length > 0 ? { steps: sub.steps.slice(0, 40) } : {}),
                      ...(sub.worktree ? { worktree: sub.worktree } : {}),
                    },
                  });
                  updateAssistant((m) => ({
                    ...m,
                    thinking: `${m.thinking ?? ''}  → ${runLabel} (background): ${sub.status}\\n`,
                  }));
                  const stillExists = get().threads.some((t) => t.id === threadId);
                  if (stillExists) {
                    const bodyText =
                      sub.status === 'done'
                        ? sub.summary
                        : sub.status === 'stopped'
                          ? 'Stopped by the user before finishing.'
                          : `Failed: ${sub.error ?? 'unknown error'}`;
                    const outcome =
                      sub.status === 'done'
                        ? 'finished'
                        : sub.status === 'stopped'
                          ? 'stopped'
                          : 'failed';
                    const notice: ChatMessage = {
                      id: createId('msg'),
                      role: 'assistant',
                      providerId,
                      model: sub.model,
                      createdAt: Date.now(),
                      content: `**Background subagent · ${agentDef.name}** ${outcome}:\n\n${bodyText}`,
                    };
                    set((state) => ({
                      threads: state.threads.map((t) =>
                        t.id === threadId
                          ? { ...t, messages: [...t.messages, notice], updatedAt: Date.now() }
                          : t,
                      ),
                    }));
                    persistThreads(get().threads, get().activeThreadId);
                  }
                  get().pushToast(
                    sub.status === 'done' ? 'success' : 'error',
                    sub.status === 'done'
                      ? `Background subagent ${agentDef.name} finished.`
                      : `Background subagent ${agentDef.name} ${sub.status}.`,
                  );
                };
                void runSubagent(agentDef, taskPrompt, activityId, { detached: true })
                  .then(finishBackground)
                  .catch((err) => {
                    const message = toErrorMessage(err, 'Background subagent failed.');
                    applyActivity({
                      id: activityId,
                      kind: 'subagent',
                      label: runLabel,
                      detail: message.slice(0, 180),
                      status: 'error',
                      subagent: {
                        name: agentDef.name,
                        model: runModel,
                        prompt: taskPrompt,
                        background: true,
                        error: message,
                      },
                    });
                  });
                updateAssistant((m) => ({
                  ...m,
                  thinking: `${m.thinking ?? ''}[Agent] Started subagent ${agentDef.name} in the background\\n`,
                }));
                return {
                  toolCallId: call.id,
                  name: call.name,
                  content: `Subagent "${agentDef.name}" was started in the background (id: ${activityId}). Do not wait for it — its result will be posted to this thread automatically when it finishes. Continue with other work or finish your answer.`,
                  isError: false,
                };
              }
              const sub = await runSubagent(agentDef, taskPrompt, activityId);
              if (sub.usage) {
                turnUsage = sumTokenUsage(turnUsage, sub.usage);
                updateAssistant((m) => ({ ...m, tokenUsage: turnUsage }));
              }
              const subTokens = sub.usage
                ? sub.usage.totalTokens ??
                  (sub.usage.inputTokens ?? 0) + (sub.usage.outputTokens ?? 0)
                : undefined;
              if (sub.modifiedFiles.length > 0) {
                const batch = [...sub.modifiedFiles];
                updateAssistant((m) => ({
                  ...m,
                  detectedFiles: mergeTurnModifiedFiles(m.detectedFiles, batch),
                }));
                persistThreads(get().threads, get().activeThreadId);
                if (workspacePath === get().workspacePath) void get().refreshWorkspaceTree();
              }
              const finalStatus: 'done' | 'stopped' | 'error' =
                sub.status === 'done' ? 'done' : sub.status === 'stopped' ? 'stopped' : 'error';
              const finalDetail =
                sub.status === 'error'
                  ? (sub.error ?? 'Subagent failed').slice(0, 180)
                  : runDetail;
              applyActivity({
                id: activityId,
                kind: 'subagent',
                label: runLabel,
                detail: finalDetail,
                status: finalStatus,
                subagent: {
                  name: agentDef.name,
                  model: sub.model,
                  prompt: taskPrompt,
                  ...(sub.status === 'done' && sub.summary
                    ? { summary: sub.summary.slice(0, 12_000) }
                    : {}),
                  ...(sub.status === 'error' && sub.error ? { error: sub.error } : {}),
                  ...(subTokens !== undefined ? { tokens: subTokens } : {}),
                  ...(sub.steps.length > 0 ? { steps: sub.steps.slice(0, 40) } : {}),
                  ...(sub.worktree ? { worktree: sub.worktree } : {}),
                },
              });
              updateAssistant((m) => ({
                ...m,
                thinking: `${m.thinking ?? ''}  → ${runLabel}: ${sub.status}\n`,
              }));
              const content =
                sub.status === 'done'
                  ? sub.summary || '(subagent returned no summary)'
                  : sub.status === 'stopped'
                    ? 'Subagent was stopped by the user before finishing.'
                    : `Subagent failed: ${sub.error ?? 'unknown error'}`;
              return {
                toolCallId: call.id,
                name: call.name,
                content,
                isError: sub.status !== 'done',
              };
            }
            const detailParts = [
              call.arguments?.command,
              call.arguments?.path,
              call.arguments?.file_path,
              call.arguments?.relative_path,
              call.arguments?.pattern,
              call.arguments?.query,
            ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
            const mcpTool = mcpRegistry.lookup(call.name);
            const classified = classifyToolActivity(call.name, call.arguments);
            const isWebTool =
              classified.label === 'Searching the web' ||
              classified.label === 'Reading page';
            const toolDetail = isWebTool
              ? classified.detail
              : detailParts[0]?.slice(0, 180);
            const toolKind: ActivityKind =
              call.name === 'run_command'
                ? 'command'
                : call.name === 'search_files'
                  ? 'search'
                  : isWebTool
                    ? classified.kind
                    : mcpTool || call.name.includes('__') || call.name.startsWith('mcp')
                      ? 'mcp'
                      : ['read_file', 'list_files', 'write_file', 'apply_patch', 'delete_file'].includes(
                            call.name,
                          )
                        ? 'file'
                        : 'tool';
            const activityLabel = mcpTool
              ? `${mcpTool.serverName}/${mcpTool.toolName}`
              : isWebTool
                ? classified.label
                : call.name;
            applyActivity({
              id: activityId,
              kind: toolKind,
              label: activityLabel,
              detail: toolDetail,
              status: 'running',
            });
            let out = await executeAgentTool(call.name, call.arguments, toolCtx);
            if (
              out.isError &&
              mcpRegistry.lookup(call.name) &&
              /not connected|not running|connection (closed|lost)|broken pipe/i.test(out.content)
            ) {
              // The cached session died (for example `npx` crashed). Reconnect
              // once and retry the call transparently.
              storeMutable.mcpToolsCache = null;
              try {
                const refreshed = await listMcpTools(enabledMcpServers, workspacePath);
                storeMutable.mcpToolsCache = { key: mcpCacheKey, reports: refreshed };
                mcpRegistry = buildMcpToolRegistry(refreshed.flatMap((r) => r.tools));
                toolCtx.lookupMcpTool = mcpRegistry.lookup;
                toolCtx.allowedToolNames = new Set(
                  [
                    ...builtinDefs,
                    ...(subagentToolDef ? [subagentToolDef] : []),
                    ...mcpRegistry.tools,
                  ].map((t) => t.name),
                );
                out = await executeAgentTool(call.name, call.arguments, toolCtx);
              } catch {
                // Keep the original error if reconnecting fails.
              }
            }
            applyActivity({
              id: activityId,
              kind: toolKind,
              label: activityLabel,
              detail: out.isError ? out.content.slice(0, 180) : toolDetail,
              status: out.deniedBy
                ? out.deniedBy === 'user'
                  ? 'denied'
                  : 'blocked'
                : out.isError
                  ? 'error'
                  : 'done',
            });
            if (out.syntaxWarnings?.length) {
              const [first, ...rest] = out.syntaxWarnings;
              get().pushToast(
                'error',
                `Syntax check failed: ${first}${
                  rest.length > 0
                    ? ` (+${pluralize(rest.length, 'more file')})`
                    : ''
                }`,
              );
            }
            if (out.modifiedFiles?.length) {
              modifiedInRound.push(...out.modifiedFiles);
              const batch = [...out.modifiedFiles];
              updateAssistant((m) => ({
                ...m,
                detectedFiles: mergeTurnModifiedFiles(m.detectedFiles, batch),
              }));
              // Persist right after an edit so a crash mid-turn keeps the diff
              // card and its Undo action.
              persistThreads(get().threads, get().activeThreadId);
            }
            if (out.modifiedFilesTruncated) truncatedInRound = true;
            if (out.tasks) {
              const tasks = out.tasks;
              updateAssistant((m) => ({ ...m, tasks }));
            }
            updateAssistant((m) => ({
              ...m,
              thinking: `${m.thinking ?? ''}  → ${call.name}: ${
                out.deniedBy ? 'denied' : out.isError ? 'error' : 'ok'
              }\n`,
            }));
            return {
              toolCallId: call.id,
              name: call.name,
              content: out.content,
              isError: out.isError,
              ...(out.images && out.images.length > 0 ? { images: out.images } : {}),
            };
          };
          const isParallelSafe = (call: ToolCallRequest): boolean => {
            if (call.parseError || controller.signal.aborted) return false;
            if (call.name === 'Agent' || call.name === 'Task') return subagentsAllowed;
            const mcpLookup = mcpRegistry.lookup(call.name);
            if (mcpLookup) return mcpLookup.readOnlyHint === true;
            if (call.name === 'read_file') {
              return !isSecretFilePath(String(call.arguments?.path ?? ''));
            }
            return call.name === 'list_files' || call.name === 'search_files';
          };
          for (let ci = 0; ci < roundToolCalls.length; ) {
            if (isParallelSafe(roundToolCalls[ci])) {
              let cj = ci;
              while (
                cj < roundToolCalls.length &&
                isParallelSafe(roundToolCalls[cj]) &&
                cj - ci < 4
              ) {
                cj++;
              }
              const batch = await Promise.all(
                roundToolCalls.slice(ci, cj).map((call) => executeOne(call)),
              );
              results.push(...batch);
              ci = cj;
            } else {
              results.push(await executeOne(roundToolCalls[ci]));
              ci += 1;
            }
          }

          if (modifiedInRound.length > 0) {
            const batch = [...modifiedInRound];
            updateAssistant((m) => ({
              ...m,
              detectedFiles: mergeTurnModifiedFiles(m.detectedFiles, batch),
              ...(truncatedInRound ? { modifiedFilesTruncated: true } : {}),
            }));
            if (workspacePath === get().workspacePath) void get().refreshWorkspaceTree();
          } else if (truncatedInRound) {
            updateAssistant((m) => ({ ...m, modifiedFilesTruncated: true }));
          }

          conversationMessages = [
            ...conversationMessages,
            { role: 'user', content: '', toolResults: results },
          ];
          turnToolMessages.push({
            role: 'user',
            content: '',
            toolResults: results.map((r) => ({
              toolCallId: r.toolCallId,
              name: r.name,
              content:
                r.content.length > 8000
                  ? `${r.content.slice(0, 8000)}\n...[truncated]`
                  : r.content,
              isError: r.isError,
            })),
          });
          updateAssistant((m) => ({
            ...m,
            content: m.content ? `${m.content}\n\n` : m.content,
            thinking: `${m.thinking ?? ''}[Agent] Returned tool results to model (round ${round + 2}).\n`,
          }));
        }

        if (turnToolMessages.length > 0 && !controller.signal.aborted) {
          const transcript: ToolTranscriptMessage[] = [...turnToolMessages];
          // Never persist an empty assistant turn: it corrupts replayed history
          // (and tool-result-only endings are valid without a trailing message).
          if (lastRoundText.trim() || lastRoundResponseItems.length > 0) {
            transcript.push({
              role: 'assistant',
              content: lastRoundText,
              ...(lastRoundResponseItems.length > 0
                ? { responseOutputItems: lastRoundResponseItems }
                : {}),
            });
          }
          updateAssistant((m) => ({ ...m, contextMessages: transcript }));
        }
      }

      // Strip provider control tags before the reply is saved to history.
      const wasAborted = controller.signal.aborted;
      updateAssistant((m) => {
        const clean = stripControlTags(m.content);
        return {
          ...m,
          content: clean,
          isStreaming: false,
          ...(wasAborted ? { stopped: true } : {}),
          ...(!wasAborted &&
          isBlankAssistantReply({ ...m, content: clean, isStreaming: false })
            ? { error: EMPTY_REPLY_MESSAGE }
            : {}),
        };
      });

      const finishedThread = get().threads.find((t) => t.id === threadId);
      const finishedMsg = finishedThread?.messages.find((m) => m.id === assistantMsgId);
      if (finishedMsg && !finishedMsg.error && !controller.signal.aborted) {
        const artifacts = extractArtifacts(finishedMsg.content, finishedMsg.id);
        if (artifacts.length > 0) {
          const latest = artifacts[artifacts.length - 1];
          set({
            activeArtifact: {
              ...latest,
              messageId: finishedMsg.id,
              createdAt: finishedMsg.createdAt,
            },
            drawerTab: 'preview',
            isDrawerOpen: true,
          });
        }
      }
    } catch (err) {
      flushBuffered();
      if (streamStalled) {
        updateAssistant((m) => ({
          ...m,
          error: STREAM_STALLED_MESSAGE,
          isStreaming: false,
        }));
        get().pushToast('error', STREAM_STALLED_MESSAGE);
      } else if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        controller.signal.aborted
      ) {
        updateAssistant((m) => ({ ...m, isStreaming: false, stopped: true }));
      } else {
        const message = toErrorMessage(err, 'Request failed unexpectedly.');
        updateAssistant((m) => ({ ...m, error: message, isStreaming: false }));
      }
    } finally {
      if (streamWatchdog) clearInterval(streamWatchdog);
      streamStalled = false;
      closeThinking();
      flushBuffered();
      if (thinkingMs > 0) {
        const totalThinkingMs = thinkingMs;
        updateAssistant((m) => ({ ...m, thinkingMs: totalThinkingMs }));
      }
      // Estimate this turn's cost from catalog pricing × reported tokens.
      const costThread = get().threads.find((t) => t.id === threadId);
      const costMessage = costThread?.messages.find((m) => m.id === assistantMsgId);
      if (costThread && costMessage?.tokenUsage) {
        const pricing = getModelPricing(
          get().settings,
          costThread.providerId,
          costThread.model,
        );
        const cost = estimateCostUsd(costMessage.tokenUsage, pricing);
        if (cost !== undefined) {
          const spendBefore = monthlySpendUsd(get().threads);
          set((state) => ({
            threads: state.threads.map((t) =>
              t.id === threadId
                ? {
                    ...t,
                    messages: t.messages.map((m) =>
                      m.id === assistantMsgId ? { ...m, costUsd: cost } : m,
                    ),
                  }
                : t,
            ),
          }));
          const budget = get().settings.monthlyBudgetUsd;
          const before = budgetState(spendBefore, budget);
          const after = budgetState(spendBefore + cost, budget);
          if (after !== before) {
            const label = budgetStateLabel(after, budget);
            if (label) get().pushToast(after === 'over' ? 'error' : 'info', label);
          }
        }
      }
      // Notify when a reply finishes while the user is in another window.
      if (costThread && costMessage) {
        void notifyTurnEnd({
          settings: get().settings,
          thread: costThread,
          message: costMessage,
        });
      }
      activeRuns.delete(threadId);
      if (sessionId) cliSessionToThread.delete(sessionId);
      denyApprovalsForThread(threadId);
      set((state) => {
        const { [threadId]: _removed, ...restRunStates } = state.runStates;
        return {
          runningThreadIds: state.runningThreadIds.filter((id) => id !== threadId),
          runStates: restRunStates,
        };
      });
      persistThreads(get().threads, get().activeThreadId);
      const pendingQueue = get().threadQueues[threadId];
      if (
        pendingQueue &&
        pendingQueue.length > 0 &&
        get().threads.some((t) => t.id === threadId)
      ) {
        const [next, ...rest] = pendingQueue;
        set((state) => ({
          threadQueues: { ...state.threadQueues, [threadId]: rest },
        }));
        void startThreadRun(
          threadId,
          next.text,
          next.attachments,
          next.images,
          next.documents ?? [],
        );
      } else {
        // `/goal`: the turn is over — honour GOAL_COMPLETE / GOAL_BLOCKED or
        // start the next automatic checkpoint. This is the per-turn hook (the
        // compaction path above only covers `/compact` turns, which return
        // before a run is ever registered).
        const finalThread = get().threads.find((t) => t.id === threadId);
        const finalMessage = finalThread?.messages.find((m) => m.id === assistantMsgId);
        continueGoalAfterRun(
          threadId,
          finalMessage
            ? { content: finalMessage.content, error: finalMessage.error, stopped: finalMessage.stopped }
            : undefined,
        );
      }
    }
  };

  /**
   * Starts a turn and guarantees that a failure can never be silent. The run's
   * own try/catch covers everything after the run is registered; this wrapper
   * covers the pre-flight phase (workspace scan, skill/agent reload, provider
   * checks, CLI detection). Those steps run before the user's message is added
   * to the thread, so an unexpected exception there used to reject into
   * `void sendMessage(...)` — the draft was already cleared and the user saw
   * nothing happen. Now the thread gets a retryable error bubble, a toast
   * explains what failed, and the thread is released for the next send.
   */
  const startThreadRun = async (
    threadId: string,
    rawText: string,
    queuedAttachments: AttachedFile[] = [],
    queuedImages: PendingImageAttachment[] = [],
    queuedDocuments: PendingDocumentAttachment[] = [],
    options: { skipUserMessage?: boolean } = {},
  ): Promise<void> => {
    try {
      await startThreadRunInner(
        threadId,
        rawText,
        queuedAttachments,
        queuedImages,
        queuedDocuments,
        options,
      );
    } catch (err) {
      const message = toErrorMessage(err, 'Could not start this turn.');
      activeRuns.delete(threadId);
      denyApprovalsForThread(threadId);
      set((state) => {
        const { [threadId]: _removed, ...restRunStates } = state.runStates;
        return {
          runningThreadIds: state.runningThreadIds.filter((id) => id !== threadId),
          runStates: restRunStates,
        };
      });
      const failedThread = get().threads.find((t) => t.id === threadId);
      if (failedThread) {
        const errorMsg: ChatMessage = {
          id: createId('msg'),
          role: 'assistant',
          content: '',
          error: message,
          createdAt: Date.now(),
        };
        const nextThreads = get().threads.map((t) =>
          t.id === threadId
            ? { ...t, messages: [...t.messages, errorMsg], updatedAt: Date.now() }
            : t,
        );
        set({ threads: nextThreads });
        persistThreads(nextThreads, get().activeThreadId);
      }
      get().pushToast('error', message);
    }
  };


  return {
    denyApprovalsForThread,
    cleanupThreadWorktree,
    appendLocalMessage,
    clearThreadMessages,
    compactThread,
    startThreadRun,
  };
}

export type StoreRuntime = ReturnType<typeof createStoreRuntime>;
