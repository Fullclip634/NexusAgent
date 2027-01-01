import {
  AlertCircle,
  Bot,
  RefreshCw,
} from 'lucide-react';
import { isSkillDisabled, skillSourceLabel } from '../../lib/projectContext';
import {
  isTauriRuntime,
} from '../../lib/tauriBridge';
import { effortLevelLabel, sortEffortLevels } from '../../lib/effort';
import {
  getPermissionModeDescription,
  getPermissionModeLabel,
  getPermissionModeSummary,
  PERMISSION_MODE_LABELS,
} from '../../lib/permissions';
import {
  CLI_TOOL_LABELS,
} from '../../lib/cliStatus';
import {
  getCliToolKey,
} from '../../providers';
import { useAppStore } from '../../store/useAppStore';
import type { SettingsController } from './useSettingsController';
import {
  getUpdateButtonLabel,
  getUpdateSummary,
  renderInlineCode,
} from './settingsHelpers';

export function GeneralSection({ ctx }: { ctx: SettingsController }) {
  const {
    settings,
    customAgentErrors,
    registeredSubagents,
    skills,
    refreshSkills,
    toggleSkillDisabled,
    revealWorkspaceEntry,
    skillsReloading,
    setSkillsReloading,
    updateSettings,
    activeThreadProviderId,
    updateState,
    globalEffortOptions,
    handleCheckUpdates,
    handleInstallUpdate,
    handleOpenReleasePage,
    handlePermissionModeSelect,
  } = ctx;

  return (
              <div className="space-y-5">
                <div>
                  <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                    Agent &amp; Behavior
                  </h3>
                  <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                    Permissions, approvals, response style, notifications, and updates.
                    Changes apply immediately.
                  </p>
                </div>
                <div>
                  <div className="mb-1.5 block text-[13px] font-medium text-[var(--text-primary)]">
                    Permissions — how much the assistant can do without asking
                  </div>
                  <p className="mb-2 text-[11px] text-[var(--text-muted)]">
                    Applies to all threads by default; you can change it for the current
                    thread from the composer. Changing it here resets per-thread overrides.
                  </p>
                  <details className="mb-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                    <summary className="inline-flex min-h-7 cursor-pointer select-none items-center hover:text-[var(--text-secondary)]">
                      How this maps to each local app
                    </summary>
                    <p className="mt-1">
                      Local AI app wrappers also receive this permission mode and map it to each provider’s native flags. With the approval bridge on (below), Claude Code, CodeBuddy, and Codex route their Ask and Auto-edit permission prompts to NexusAgent’s approval dialog through a loopback bridge; other CLIs still run headless (unapproved actions are denied). Custom args keep those flags enforced.
                    </p>
                  </details>
                  <div className="grid grid-cols-2 gap-2">
                    {(Object.keys(PERMISSION_MODE_LABELS) as import('../../types').PermissionMode[]).map(
                      (mode) => {
                        const toolKey = activeThreadProviderId
                          ? getCliToolKey(activeThreadProviderId) ?? undefined
                          : undefined;
                        const claudeBridge = settings.cliApprovalBridge !== false;
                        return (
                          <div
                            key={mode}
                            className={`rounded-xl border p-3 transition-colors ${
                              settings.permissionMode === mode
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]'
                            }`}
                          >
                            <button
                              type="button"
                              aria-pressed={settings.permissionMode === mode}
                              onClick={() => void handlePermissionModeSelect(mode)}
                              className="w-full text-left"
                            >
                              <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                                {getPermissionModeLabel(mode)}
                              </div>
                              <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                                {getPermissionModeSummary(mode)}
                              </div>
                            </button>
                            <details className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                              <summary className="inline-flex min-h-7 cursor-pointer select-none items-center hover:text-[var(--text-secondary)]">
                                Details
                              </summary>
                              <div className="mt-1">
                                {renderInlineCode(getPermissionModeDescription(mode))}
                              </div>
                              {toolKey ? (
                                <div className="mt-1.5">
                                  <span className="font-medium text-[var(--text-secondary)]">
                                    In {CLI_TOOL_LABELS[toolKey]}:
                                  </span>{' '}
                                  {renderInlineCode(
                                    getPermissionModeDescription(mode, toolKey, claudeBridge),
                                  )}
                                </div>
                              ) : null}
                            </details>
                          </div>
                        );
                      },
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        Session approvals
                      </div>
                      <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        “Allow for this session” grants apply only to the current thread.
                        They are cleared when you switch or create a thread, change the
                        permission mode, or revoke them here.
                      </div>
                    </div>
                    <button
                      type="button"
                      id="settings-revoke-session-grants"
                      onClick={() => {
                        const revoked = useAppStore.getState().clearSessionGrants();
                        useAppStore
                          .getState()
                          .pushToast(
                            'info',
                            revoked > 0
                              ? `Revoked ${revoked} session approval${revoked === 1 ? '' : 's'}.`
                              : 'No session approvals were active.',
                          );
                      }}
                      className="inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                    >
                      Revoke session approvals
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        Let local apps ask NexusAgent before running tools
                      </div>
                      <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        Claude Code, CodeBuddy and Codex show NexusAgent&apos;s approval
                        dialog instead of being blocked when they need permission.
                      </div>
                      <details className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
                        <summary className="inline-flex min-h-7 cursor-pointer select-none items-center hover:text-[var(--text-secondary)]">
                          Technical details
                        </summary>
                        <p className="mt-1">
                          In Ask and Auto-edit modes, Claude Code (MCP permission tool),
                          CodeBuddy (PreToolUse hook), and Codex (PermissionRequest hook)
                          route their permission prompts through a loopback bridge. Takes
                          effect on the next run. Plan is read-only and Full auto skips
                          prompts.
                        </p>
                      </details>
                    </div>
                    <button
                      type="button"
                      id="settings-cli-approval-bridge"
                      role="switch"
                      aria-checked={settings.cliApprovalBridge !== false}
                      aria-label="Route CLI permission prompts to NexusAgent"
                      onClick={() =>
                        updateSettings({ cliApprovalBridge: settings.cliApprovalBridge === false })
                      }
                      className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                        settings.cliApprovalBridge !== false
                          ? 'bg-[var(--primary-bg)] shadow-[inset_0_0_0_1px_var(--primary-bg)]'
                          : 'bg-[var(--bg-elevated-hover)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                      }`}
                    >
                      <span
                        className={`absolute left-0.5 top-1/2 h-4.5 w-4.5 -translate-y-1/2 rounded-full transition-transform ${
                          settings.cliApprovalBridge !== false
                            ? 'translate-x-[calc(100%+0.25rem)] bg-[var(--primary-fg)]'
                            : 'translate-x-0 bg-[var(--text-muted)]'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                <div
                  id="settings-subagents-card"
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        Subagents (direct API chats)
                      </div>
                      <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        Let the model spawn subagents on its own. Off by default: you
                        can still enable subagents for one message by mentioning{' '}
                        <code className="font-mono">@explore</code>,{' '}
                        <code className="font-mono">@plan</code>,{' '}
                        <code className="font-mono">@general</code> or a custom{' '}
                        <code className="font-mono">@agent</code>, or with{' '}
                        <code className="font-mono">/subagent &lt;agent&gt; &lt;task&gt;</code>.
                        Local AI apps manage their own subagents.
                      </div>
                    </div>
                    <button
                      type="button"
                      id="settings-subagents-auto"
                      role="switch"
                      aria-checked={Boolean(settings.subagentsAuto)}
                      aria-label="Let the model spawn subagents automatically"
                      onClick={() =>
                        updateSettings({ subagentsAuto: !settings.subagentsAuto })
                      }
                      className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                        settings.subagentsAuto
                          ? 'bg-[var(--primary-bg)] shadow-[inset_0_0_0_1px_var(--primary-bg)]'
                          : 'bg-[var(--bg-elevated-hover)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                      }`}
                    >
                      <span
                        className={`absolute left-0.5 top-1/2 h-4.5 w-4.5 -translate-y-1/2 rounded-full transition-transform ${
                          settings.subagentsAuto
                            ? 'translate-x-[calc(100%+0.25rem)] bg-[var(--primary-fg)]'
                            : 'translate-x-0 bg-[var(--text-muted)]'
                        }`}
                      />
                    </button>
                  </div>
                  <div className="mt-3 border-t border-[var(--border-subtle)] pt-3">
                    <div className="text-[12px] font-medium text-[var(--text-primary)]">
                      Available agents
                    </div>
                    <p className="mt-0.5 text-[11px] leading-snug text-[var(--text-muted)]">
                      Built-in agents plus custom Markdown agents from{' '}
                      <code className="font-mono">.agents/agents/</code> in the workspace
                      and <code className="font-mono">~/.nexus/agents/</code>. Project
                      agents override user agents and built-ins with the same name.
                    </p>
                    <ul className="mt-2 space-y-1.5">
                      {registeredSubagents.map((agent) => (
                        <li
                          key={agent.name}
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 px-2.5 py-2"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <Bot
                              className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                              aria-hidden="true"
                            />
                            <span className="font-mono text-[12px] font-medium text-[var(--text-primary)]">
                              @{agent.name}
                            </span>
                            <span className="rounded-md bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                              {agent.source === 'builtin'
                                ? 'Built-in'
                                : agent.source === 'project'
                                  ? 'Project'
                                  : 'User'}
                            </span>
                            {agent.model && (
                              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                model: {agent.model}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 text-[11px] leading-snug text-[var(--text-secondary)]">
                            {agent.description}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                            <span className="break-all">
                              {agent.tools && agent.tools.length > 0
                                ? `tools: ${agent.tools.join(', ')}`
                                : 'tools: all workspace tools allowed by the permission mode'}
                            </span>
                            {agent.isolation === 'worktree' && (
                              <span className="break-all">isolation: worktree</span>
                            )}
                            {agent.mcpServers && agent.mcpServers.length > 0 && (
                              <span className="break-all">
                                mcp: {agent.mcpServers.join(', ')}
                              </span>
                            )}
                            {agent.skills && agent.skills.length > 0 && (
                              <span className="break-all">
                                skills: {agent.skills.join(', ')}
                              </span>
                            )}
                            {agent.path && (
                              <span className="break-all">
                                {agent.relativePath ?? agent.path}
                              </span>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                    {(customAgentErrors ?? []).length > 0 && (
                      <div className="mt-2 rounded-lg border border-[var(--danger)]/40 bg-[var(--danger)]/10 px-2.5 py-2 text-[11px] leading-relaxed text-[var(--danger)]">
                        <div className="font-medium">Some agent files were skipped:</div>
                        {(customAgentErrors ?? []).map((issue) => (
                          <div key={issue.path} className="break-all font-mono">
                            {issue.path}: {issue.error}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div
                  id="settings-skills-card"
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        Skills{skills.length > 0 ? ` (${skills.length})` : ''}
                      </div>
                      <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        <code className="font-mono">SKILL.md</code> workflows loaded from{' '}
                        <code className="font-mono">.agents/skills</code>,{' '}
                        <code className="font-mono">.codex/skills</code>,{' '}
                        <code className="font-mono">.claude/skills</code>,{' '}
                        <code className="font-mono">.nexus/skills</code> and{' '}
                        <code className="font-mono">.gemini/skills</code> in the workspace and
                        your home folder. Type <code className="font-mono">/skill-name</code> in
                        the composer to run one. A skill that is turned off is hidden from the
                        model and from the <code className="font-mono">/</code> menu.
                      </div>
                    </div>
                    <button
                      type="button"
                      id="settings-skills-reload"
                      disabled={skillsReloading}
                      onClick={() => {
                        setSkillsReloading(true);
                        void refreshSkills().finally(() => setSkillsReloading(false));
                      }}
                      className="inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${skillsReloading ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      Reload
                    </button>
                  </div>
                  <div className="mt-3 border-t border-[var(--border-subtle)] pt-3">
                    {skills.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-[var(--border-subtle)] px-3 py-4 text-[11px] leading-relaxed text-[var(--text-muted)]">
                        No skills found yet. Add a folder with a{' '}
                        <code className="font-mono">SKILL.md</code> file (YAML frontmatter with{' '}
                        <code className="font-mono">name</code> and{' '}
                        <code className="font-mono">description</code>, then Markdown
                        instructions) under{' '}
                        <code className="font-mono">.agents/skills/&lt;name&gt;/SKILL.md</code> in
                        your workspace or{' '}
                        <code className="font-mono">~/.agents/skills/&lt;name&gt;/SKILL.md</code>{' '}
                        for every project — the other supported folders are{' '}
                        <code className="font-mono">.codex/skills</code>,{' '}
                        <code className="font-mono">.claude/skills</code>,{' '}
                        <code className="font-mono">.nexus/skills</code> and{' '}
                        <code className="font-mono">.gemini/skills</code>. Press Reload after
                        adding one.
                      </div>
                    ) : (
                      <ul className="space-y-1.5">
                        {skills.map((skill) => {
                          const disabled = isSkillDisabled(skill, settings.disabledSkills);
                          const relativePath = skill.relativePath;
                          return (
                            <li
                              key={skill.path}
                              className={`rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 px-2.5 py-2 transition-opacity ${
                                disabled ? 'opacity-60' : ''
                              }`}
                            >
                              <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="truncate font-mono text-[12px] font-medium text-[var(--text-primary)]">
                                      /{skill.name}
                                    </span>
                                    <span className="rounded-md bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                                      {relativePath ? 'Project' : 'User'}
                                    </span>
                                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                      {skillSourceLabel(skill)}
                                    </span>
                                  </div>
                                  <div className="mt-1 text-[11px] leading-snug text-[var(--text-secondary)]">
                                    {skill.description || 'No description in SKILL.md'}
                                  </div>
                                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                                    <span className="min-w-0 break-all font-mono text-[11px] text-[var(--text-muted)]">
                                      {relativePath ?? skill.path}
                                    </span>
                                    {relativePath && (
                                      <button
                                        type="button"
                                        onClick={() => void revealWorkspaceEntry(relativePath)}
                                        className="inline-flex min-h-7 items-center rounded-md px-1.5 text-[11px] font-medium text-[var(--text-secondary)] underline decoration-[var(--border-strong)] underline-offset-2 transition-colors hover:text-[var(--text-primary)]"
                                      >
                                        Reveal folder
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => {
                                        void navigator.clipboard
                                          ?.writeText(skill.path)
                                          .then(() =>
                                            useAppStore
                                              .getState()
                                              .pushToast('success', 'Copied skill path.'),
                                          )
                                          .catch(() =>
                                            useAppStore.getState().pushToast('info', skill.path),
                                          );
                                      }}
                                      className="inline-flex min-h-7 items-center rounded-md px-1.5 text-[11px] font-medium text-[var(--text-secondary)] underline decoration-[var(--border-strong)] underline-offset-2 transition-colors hover:text-[var(--text-primary)]"
                                    >
                                      Copy path
                                    </button>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={!disabled}
                                  aria-label={`Skill ${skill.name}`}
                                  title={
                                    disabled
                                      ? 'Turned off — hidden from the model and the / menu'
                                      : 'Enabled'
                                  }
                                  onClick={() => toggleSkillDisabled(skill.path, !disabled)}
                                  className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                                    !disabled
                                      ? 'bg-[var(--primary-bg)] shadow-[inset_0_0_0_1px_var(--primary-bg)]'
                                      : 'bg-[var(--bg-elevated-hover)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                                  }`}
                                >
                                  <span
                                    className={`absolute left-0.5 top-1/2 h-4.5 w-4.5 -translate-y-1/2 rounded-full transition-transform ${
                                      !disabled
                                        ? 'translate-x-[calc(100%+0.25rem)] bg-[var(--primary-fg)]'
                                        : 'translate-x-0 bg-[var(--text-muted)]'
                                    }`}
                                  />
                                </button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        Desktop notifications when a reply finishes
                      </div>
                      <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        Get a system notification when a reply ends or fails while
                        NexusAgent is in the background. Clicking it returns to that
                        thread. Mute individual threads from the sidebar.
                      </div>
                    </div>
                    <button
                      type="button"
                      id="settings-notify-turn-end"
                      role="switch"
                      aria-checked={settings.notifyOnTurnEnd !== false}
                      aria-label="Notify when a reply finishes"
                      onClick={() =>
                        updateSettings({
                          notifyOnTurnEnd: settings.notifyOnTurnEnd === false,
                        })
                      }
                      className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                        settings.notifyOnTurnEnd !== false
                          ? 'bg-[var(--primary-bg)] shadow-[inset_0_0_0_1px_var(--primary-bg)]'
                          : 'bg-[var(--bg-elevated-hover)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                      }`}
                    >
                      <span
                        className={`absolute left-0.5 top-1/2 h-4.5 w-4.5 -translate-y-1/2 rounded-full transition-transform ${
                          settings.notifyOnTurnEnd !== false
                            ? 'translate-x-[calc(100%+0.25rem)] bg-[var(--primary-fg)]'
                            : 'translate-x-0 bg-[var(--text-muted)]'
                        }`}
                      />
                    </button>
                  </div>
                  <div className="mt-3 border-t border-[var(--border-subtle)] pt-3">
                    <label
                      htmlFor="settings-monthly-budget"
                      className="mb-1.5 block text-[13px] font-medium text-[var(--text-primary)]"
                    >
                      Monthly budget warning (USD)
                    </label>
                    <input name="settingsmodal-settings-monthly-budget"
                      id="settings-monthly-budget"
                      type="number"
                      min={0}
                      step={1}
                      value={settings.monthlyBudgetUsd || ''}
                      placeholder="Off"
                      onChange={(e) =>
                        updateSettings({
                          monthlyBudgetUsd: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="w-40 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                    <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
                      Estimated from provider catalog prices × reported tokens. NexusAgent
                      warns at 80% and 100% of this month&apos;s spend; it never blocks a
                      request. Leave empty to turn warnings off.
                    </p>
                  </div>
                </div>

                <div
                  id="settings-update-card"
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-3"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        NexusAgent v{__APP_VERSION__}
                      </div>
                      <div className="text-[12px] text-[var(--text-muted)]" aria-live="polite">
                        {getUpdateSummary(updateState, isTauriRuntime())}
                      </div>
                    </div>
                    {updateState.kind === 'available' ? (
                      updateState.url && !isTauriRuntime() ? (
                        <button
                          type="button"
                          onClick={() => {
                            if (updateState.url) void handleOpenReleasePage(updateState.url);
                          }}
                          className="shrink-0 rounded-lg bg-[var(--primary-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)]"
                        >
                          Download v{updateState.version}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleInstallUpdate()}
                          className="shrink-0 rounded-lg bg-[var(--primary-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)]"
                        >
                          Download &amp; install v{updateState.version}
                        </button>
                      )
                    ) : (
                      <button
                        type="button"
                        disabled={
                          updateState.kind !== 'idle' &&
                          updateState.kind !== 'up-to-date' &&
                          updateState.kind !== 'error'
                        }
                        onClick={() => void handleCheckUpdates()}
                        className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium disabled:opacity-50 ${
                          updateState.kind === 'error'
                            ? 'border-[var(--primary-bg)] bg-[var(--primary-bg)] text-[var(--primary-fg)] hover:bg-[var(--primary-hover)]'
                            : 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--accent)]'
                        }`}
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${updateState.kind === 'checking' ? 'animate-spin' : ''}`}
                        />
                        {getUpdateButtonLabel(updateState)}
                      </button>
                    )}
                  </div>
                  {updateState.kind === 'error' && (
                    <div
                      role="alert"
                      className="mt-2 flex items-start gap-2 rounded-lg border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-2.5 py-2 text-[11px] leading-snug text-[var(--danger)]"
                    >
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="min-w-0 break-words">{updateState.message}</span>
                    </div>
                  )}
                  {updateState.kind === 'downloading' && (
                    <div
                      className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]"
                      role="progressbar"
                      tabIndex={0}
                      aria-label="Update download progress"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={updateState.percent ?? undefined}
                    >
                      <div
                        className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-200"
                        style={{ width: `${updateState.percent ?? 10}%` }}
                      />
                    </div>
                  )}
                  {updateState.kind === 'available' && updateState.notes && (
                    <details className="mt-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      <summary className="inline-flex min-h-7 cursor-pointer select-none items-center text-[var(--text-muted)] hover:text-[var(--text-secondary)]">
                        What&apos;s new
                      </summary>
                      <div className="mt-1 whitespace-pre-wrap">{updateState.notes}</div>
                    </details>
                  )}
                </div>

                <div>
                  <div className="mb-1.5 block text-[13px] font-medium text-[var(--text-primary)]">
                    Mode (CLIs &amp; Direct API)
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      aria-pressed={settings.promptMode === 'agentic'}
                      onClick={() => updateSettings({ promptMode: 'agentic' })}
                      className={`rounded-xl border p-3 text-left transition-colors ${
                        settings.promptMode === 'agentic'
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        Agent Mode
                      </div>
                      <div className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                        The model reads files, edits the workspace, and runs
                        commands according to your permission mode. Every edit
                        shows up as a reviewable diff and previews update live.
                      </div>
                    </button>
                    <button
                      type="button"
                      aria-pressed={settings.promptMode === 'chat'}
                      onClick={() => updateSettings({ promptMode: 'chat' })}
                      className={`rounded-xl border p-3 text-left transition-colors ${
                        settings.promptMode === 'chat'
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        Chat Mode
                      </div>
                      <div className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                        Conversational assistant with clean Markdown and optional
                        artifacts.
                      </div>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <div className="mb-1.5 block text-[13px] font-medium text-[var(--text-primary)]">
                      Temperature ({settings.temperature.toFixed(1)})
                    </div>
                    <input name="settingsmodal-temperature"
                      aria-label="Temperature"
                      type="range"
                      min={0}
                      max={1}
                      step={0.1}
                      value={settings.temperature}
                      onChange={(e) =>
                        updateSettings({ temperature: Number.parseFloat(e.target.value) })
                      }
                      className="h-7 w-full accent-[var(--accent)]"
                    />
                    <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
                      0 = focused and repeatable, 1 = more varied. 0.2–0.7 works well for
                      coding.
                    </p>
                  </div>
                  <div>
                    <div className="mb-1.5 block text-[13px] font-medium text-[var(--text-primary)]">
                      Max Output Tokens
                    </div>
                    <input
                      id="settings-max-output-tokens"
                      name="maxOutputTokens"
                      aria-label="Max output tokens"
                      type="number"
                      min={256}
                      max={131072}
                      step={256}
                      value={settings.maxTokens}
                      onChange={(e) =>
                        updateSettings({
                          maxTokens: Math.max(256, Number(e.target.value) || 4096),
                        })
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                    <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
                      Longest reply the model may return, in tokens. Default is 16384;
                      4096 is a safe lower setting.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <div className="mb-1.5 block text-[13px] font-medium text-[var(--text-primary)]">
                      Default Reasoning Effort (threads can override per model)
                    </div>
                    <select name="settingsmodal-default-reasoning-effort"
                      aria-label="Default reasoning effort"
                      value={settings.reasoningEffort ?? ''}
                      onChange={(e) =>
                        updateSettings({
                          reasoningEffort: e.target.value || undefined,
                        })
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    >
                      <option value="">Default (provider decides)</option>
                      {sortEffortLevels(globalEffortOptions).map((level) => (
                        <option key={level} value={level}>
                          {effortLevelLabel(level)}
                        </option>
                      ))}
                    </select>
                    <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
                      How long a reasoning model may think before answering. Higher is
                      slower and usually better on hard tasks.
                    </p>
                  </div>
                  <div>
                    <div className="mb-1.5 block text-[13px] font-medium text-[var(--text-primary)]">
                      Max Tool Rounds per Turn
                    </div>
                    <input name="settingsmodal-max-tool-rounds-per-turn"
                      aria-label="Max tool rounds per turn"
                      type="number"
                      min={1}
                      max={60}
                      value={settings.maxToolRounds ?? 20}
                      onChange={(e) =>
                        updateSettings({
                          maxToolRounds: Math.min(
                            60,
                            Math.max(1, Number(e.target.value) || 20),
                          ),
                        })
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                    <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
                      Safety cap on tool steps per reply (read → edit → test). 20 is
                      enough for most tasks.
                    </p>
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 block text-[13px] font-medium text-[var(--text-primary)]">
                    Additional System Instructions
                  </div>
                  <textarea name="settingsmodal-additional-system-instructions"
                    aria-label="Additional system instructions"
                    rows={3}
                    value={settings.customSystemPrompt}
                    onChange={(e) =>
                      updateSettings({ customSystemPrompt: e.target.value })
                    }
                    placeholder="Optional coding conventions, preferred frameworks, or response style…"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
                  />
                  <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
                    Added to every conversation. Good for house rules, frameworks, or a
                    preferred response style.
                  </p>
                </div>
              </div>
  );
}
