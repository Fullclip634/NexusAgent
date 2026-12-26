import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  FileCode2,
  ImagePlus,
  KeyRound,
  Paperclip,
  Shield,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import {
  getPermissionModeLabel,
  getPermissionModeSummary,
  getShortPermissionModeLabel,
  PERMISSION_MODE_LABELS,
} from '../lib/permissions';
import {
  describeContextUsage,
  estimateTextTokens,
} from '../lib/slashCommands';
import type { PermissionMode } from '../types';
import {
  API_PROVIDER_ORDER,
  CLI_PROVIDER_ORDER,
  DEFAULT_DEEPSEEK_CONNECTION_ID,
  getCliToolKey,
  getConnectionLabel,
  getConnectionPreset,
  getPresetLabel,
  getProvider,
  isCliProvider,
  isConnectionConfigured,
  MODEL_PRESETS,
  OPENAI_COMPATIBLE_PREFIX,
} from '../providers';
import { useAppStore } from '../store/useAppStore';
import { ProviderBadge, ProviderIcon } from './ProviderIcon';
import type {
  ApiProviderId,
  ModelPreset,
  ProviderId,
  WorkspaceNode,
} from '../types';

const COMPOSER_MIN_HEIGHT = 42;
const COMPOSER_MAX_HEIGHT = 180;

function flattenFiles(nodes: WorkspaceNode[]): WorkspaceNode[] {
  const files: WorkspaceNode[] = [];
  const walk = (list: WorkspaceNode[]) => {
    for (const node of list) {
      if (node.isDir) {
        if (node.children) walk(node.children);
      } else {
        files.push(node);
      }
    }
  };
  walk(nodes);
  return files;
}

export function ComposerBar() {
  const [draft, setDraft] = useState('');
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [attachSearch, setAttachSearch] = useState('');
  const [customModelInput, setCustomModelInput] = useState('');
  const [slashIndex, setSlashIndex] = useState(0);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const attachMenuRef = useRef<HTMLDivElement>(null);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const attachButtonRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const activeThread = useAppStore((s) =>
    s.threads.find((t) => t.id === s.activeThreadId),
  );
  const settings = useAppStore((s) => s.settings);
  const cliStatuses = useAppStore((s) => s.cliStatuses);
  const isStreaming = useAppStore((s) => s.isStreaming);
  const isDetectingClis = useAppStore((s) => s.isDetectingClis);
  const fileTree = useAppStore((s) => s.fileTree);
  const workspacePath = useAppStore((s) => s.workspacePath);
  const attachedFiles = useAppStore((s) => s.attachedFiles);
  const pendingImages = useAppStore((s) => s.pendingImages);

  const sendMessage = useAppStore((s) => s.sendMessage);
  const stopStreaming = useAppStore((s) => s.stopStreaming);
  const setThreadModel = useAppStore((s) => s.setThreadModel);
  const attachFileFromTree = useAppStore((s) => s.attachFileFromTree);
  const removeAttachment = useAppStore((s) => s.removeAttachment);
  const addPendingImage = useAppStore((s) => s.addPendingImage);
  const removePendingImage = useAppStore((s) => s.removePendingImage);
  const selectWorkspaceFolder = useAppStore((s) => s.selectWorkspaceFolder);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const compactActiveThread = useAppStore((s) => s.compactActiveThread);
  const isCompacting = useAppStore((s) => s.isCompacting);

  const allFiles = useMemo(() => flattenFiles(fileTree), [fileTree]);
  const filteredFiles = useMemo(() => {
    const query = attachSearch.trim().toLowerCase();
    if (!query) return allFiles.slice(0, 40);
    return allFiles
      .filter((f) => f.relativePath.toLowerCase().includes(query))
      .slice(0, 40);
  }, [allFiles, attachSearch]);

  // Fit the textarea to its content. The composer mounts inside a resizable
  // panel whose width can still be zero during the first effect run, so an
  // empty draft leaves the CSS min-height in place instead of locking in a
  // height measured from a wrapped placeholder. Width changes (panel resize)
  // re-fit through the ResizeObserver below.
  const fitTextarea = useCallback((text?: string) => {
    const el = textareaRef.current;
    if (!el || el.clientWidth === 0) return;
    if (!(text ?? el.value)) {
      el.style.height = '';
      return;
    }
    el.style.height = 'auto';
    el.style.height = `${Math.min(
      Math.max(el.scrollHeight, COMPOSER_MIN_HEIGHT),
      COMPOSER_MAX_HEIGHT,
    )}px`;
  }, []);

  useEffect(() => {
    fitTextarea(draft);
  }, [draft, fitTextarea]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let lastWidth = el.clientWidth;
    const observer = new ResizeObserver(() => {
      const width = el.clientWidth;
      if (width === lastWidth) return;
      lastWidth = width;
      fitTextarea();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [fitTextarea]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (modelMenuRef.current && !modelMenuRef.current.contains(target)) {
        setModelMenuOpen(false);
      }
      if (attachMenuRef.current && !attachMenuRef.current.contains(target)) {
        setAttachMenuOpen(false);
      }
    };
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setModelMenuOpen(false);
        setAttachMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onEscape);
    };
  }, []);

  // Every draft change (typing, history recall, picking a command) resets the
  // highlighted slash suggestion. This lives in the setters instead of an
  // effect on `draft`: resetting from a passive effect re-scheduled a render
  // during the effect flush on every keystroke, which under fast typing
  // tripped React's nested-update limit (error #185).
  const updateDraft = useCallback((value: string) => {
    setDraft(value);
    setSlashIndex(0);
  }, []);

  const handleSubmit = () => {
    if (!draft.trim() || isStreaming) return;
    const text = draft;
    updateDraft('');
    void sendMessage(text);
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (slashSuggestions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashIndex((i) => (i + 1) % slashSuggestions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashIndex((i) => (i - 1 + slashSuggestions.length) % slashSuggestions.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const chosen = slashSuggestions[Math.min(slashIndex, slashSuggestions.length - 1)];
        if (chosen) updateDraft(`/${chosen.name} `);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
      return;
    }
    if (e.key === 'ArrowUp' && draft === '' && activeThread) {
      const lastUser = [...activeThread.messages]
        .reverse()
        .find((m) => m.role === 'user' && !m.isCompactSummary);
      if (lastUser) {
        e.preventDefault();
        updateDraft(lastUser.content);
      }
    }
  };

  // Move focus into an opened popover so keyboard users can arrow through it.
  useEffect(() => {
    if (!modelMenuOpen) return;
    const menu = modelMenuRef.current?.querySelector<HTMLElement>('#model-switcher-menu');
    menu?.focus();
  }, [modelMenuOpen]);
  useEffect(() => {
    if (!attachMenuOpen) return;
    const search = attachMenuRef.current?.querySelector<HTMLInputElement>(
      'input[type="text"], input:not([type])',
    );
    search?.focus();
  }, [attachMenuOpen]);

  const handleMenuArrowNav = (e: ReactKeyboardEvent<HTMLElement>, itemSelector: string) => {
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(itemSelector));
    if (items.length === 0) return;
    const active = document.activeElement as HTMLElement | null;
    const currentIndex = active ? items.indexOf(active) : -1;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(currentIndex + 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(currentIndex - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1]?.focus();
    }
  };


  const currentProviderId: ProviderId = activeThread?.providerId ?? 'claude-cli';
  const currentModel = activeThread?.model ?? 'claude-cli';
  const currentProvider = getProvider(currentProviderId);
  const currentIsCli = isCliProvider(currentProviderId);
  const currentCliToolKey = currentIsCli
    ? currentProvider.capabilities.cliToolKey
    : undefined;

  const handleImageFiles = (files: FileList | null) => {
    if (!files) return;
    for (const file of Array.from(files)) {
      if (!file.type.startsWith('image/')) continue;
      if (file.size > 1_800_000) {
        useAppStore
          .getState()
          .pushToast('info', `Skipped ${file.name}: image is too large (max ~1.8MB).`);
        continue;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const idx = result.indexOf(',');
        if (idx < 0) return;
        addPendingImage({
          name: file.name,
          mimeType: file.type,
          data: result.slice(idx + 1),
        });
      };
      reader.readAsDataURL(file);
    }
  };
  const currentApiCfg = currentIsCli
    ? null
    : settings.providers[currentProviderId as ApiProviderId] ?? null;
  const currentIsConnection =
    !currentIsCli &&
    (currentProviderId === 'custom' ||
      currentProviderId.startsWith(OPENAI_COMPATIBLE_PREFIX));
  const currentConnectionLabel = currentIsConnection
    ? getConnectionLabel(currentProviderId as ApiProviderId, settings.providers)
    : null;
  const currentPresetKey =
    !currentIsCli && currentApiCfg
      ? getConnectionPreset(currentProviderId as ApiProviderId, currentApiCfg)?.key
      : undefined;
  const currentLabel = currentIsCli
    ? currentProvider.shortName
    : currentIsConnection
      ? `${currentConnectionLabel} · ${getPresetLabel(currentProviderId, currentModel)}`
      : getPresetLabel(
          currentProviderId,
          currentModel || currentApiCfg?.customModel || currentProvider.shortName,
        );

  const apiProviderIds = useMemo<ApiProviderId[]>(() => {
    const dynamicIds = Object.keys(settings.providers).filter(
      (id): id is ApiProviderId =>
        id.startsWith(OPENAI_COMPATIBLE_PREFIX) && Boolean(settings.providers[id]),
    );
    const legacy: ApiProviderId[] = settings.providers.custom ? ['custom'] : [];
    return [...API_PROVIDER_ORDER, ...dynamicIds, ...legacy];
  }, [settings.providers]);

  const apiMenuModels = (
    providerId: ApiProviderId,
    cfg: (typeof settings.providers)[string],
  ): ModelPreset[] => {
    const presets = MODEL_PRESETS.filter((m) => m.providerId === providerId);
    const configuredModel = cfg?.customModel.trim();
    if (configuredModel && !presets.some((m) => m.id === configuredModel)) {
      return [
        {
          id: configuredModel,
          label: configuredModel,
          providerId,
          defaultApiStyle: cfg?.openAiApiStyle,
        },
        ...presets,
      ];
    }
    return presets;
  };

  const contextStats = useMemo(() => {
    const msgs = activeThread?.messages ?? [];
    let tokens = 0;
    for (const m of msgs) {
      tokens += estimateTextTokens(m.content) + estimateTextTokens(m.thinking ?? '');
      if (m.attachments) {
        for (const a of m.attachments) tokens += estimateTextTokens(a.content);
      }
    }
    for (const a of attachedFiles) tokens += estimateTextTokens(a.content);
    const preset = MODEL_PRESETS.find(
      (p) => p.providerId === currentProviderId && p.id === currentModel,
    );
    return describeContextUsage(tokens, preset?.contextWindow);
  }, [activeThread?.messages, attachedFiles, currentProviderId, currentModel]);

  const applyCustomModel = () => {
    const clean = customModelInput.trim();
    if (!clean) return;
    let targetProvider: ApiProviderId;
    if (!currentIsCli) {
      targetProvider = currentProviderId as ApiProviderId;
    } else if (settings.providers[DEFAULT_DEEPSEEK_CONNECTION_ID]) {
      targetProvider = DEFAULT_DEEPSEEK_CONNECTION_ID;
    } else {
      const dynamic = apiProviderIds.find((id) =>
        id.startsWith(OPENAI_COMPATIBLE_PREFIX),
      );
      targetProvider =
        dynamic ??
        (settings.providers.custom
          ? 'custom'
          : isConnectionConfigured('openai', settings.providers)
            ? 'openai'
            : DEFAULT_DEEPSEEK_CONNECTION_ID);
    }
    const targetStyle = settings.providers[targetProvider]?.openAiApiStyle;
    setThreadModel(targetProvider, clean, targetStyle);
    setCustomModelInput('');
    setModelMenuOpen(false);
  };

  const slashSuggestions = useMemo(() => {
    if (!draft.startsWith('/') || /\s/.test(draft)) return [];
    const query = draft.slice(1).toLowerCase();
    const all = [
      { name: 'compact', hint: 'Summarize older turns to free context' },
      { name: 'clear', hint: 'Clear this thread’s messages' },
      { name: 'plan', hint: 'Switch to Plan (read-only) mode' },
      { name: 'review', hint: 'Review code for bugs and security issues' },
      { name: 'explain', hint: 'Explain how the code works' },
      { name: 'test', hint: 'Write and run tests for code' },
      { name: 'fix', hint: 'Diagnose and fix an issue' },
      { name: 'help', hint: 'List all commands and tips' },
    ];
    return all.filter((c) => c.name.startsWith(query)).slice(0, 6);
  }, [draft]);

  return (
    <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 pb-4 pt-3">
      <div className="mx-auto w-full max-w-3xl">
        <div className="relative rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-input)] transition-colors focus-within:border-[var(--accent)]/60">
          {/* Attached workspace files */}
          {attachedFiles.length > 0 && (
            <div className="flex flex-wrap gap-1.5 border-b border-[var(--border-subtle)] px-3.5 py-2">
              {attachedFiles.map((file) => (
                <span
                  key={file.path}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]"
                >
                  <FileCode2 className="h-3 w-3 text-[var(--accent)]" />
                  <span className="max-w-[180px] truncate">{file.relativePath}</span>
                  <button
                    type="button"
                    onClick={() => removeAttachment(file.path)}
                    className="rounded text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    title="Remove attachment"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {slashSuggestions.length > 0 && (
            <div
              role="listbox"
              aria-label="Slash commands"
              tabIndex={-1}
              className="mx-2 mt-2 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-sm"
            >
              {slashSuggestions.map((cmd, index) => (
                <button
                  key={cmd.name}
                  type="button"
                  role="option"
                  aria-selected={index === slashIndex}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    updateDraft(`/${cmd.name} `);
                  }}
                  onMouseEnter={() => setSlashIndex(index)}
                  className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-[12px] ${
                    index === slashIndex ? 'bg-[var(--bg-canvas)]' : ''
                  }`}
                >
                  <span className="font-mono font-medium text-[var(--accent-text)]">
                    /{cmd.name}
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">{cmd.hint}</span>
                </button>
              ))}
            </div>
          )}

          {pendingImages.length > 0 && (
            <div className="flex flex-wrap gap-1.5 border-b border-[var(--border-subtle)] px-3.5 py-2">
              {pendingImages.map((img) => (
                <span
                  key={img.id}
                  className="relative inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 pr-2 text-[11px] text-[var(--text-secondary)]"
                >
                  <img
                    src={`data:${img.mimeType};base64,${img.data}`}
                    alt={img.name}
                    className="h-8 w-8 rounded object-cover"
                  />
                  <span className="max-w-[120px] truncate">{img.name}</span>
                  <button
                    type="button"
                    onClick={() => removePendingImage(img.id)}
                    className="rounded text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    title="Remove image"
                    aria-label={`Remove image ${img.name}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {/* Auto-expanding textarea */}
          <textarea
            id="composer-input"
            ref={textareaRef}
            rows={1}
            value={draft}
            onChange={(e) => updateDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              currentIsCli
                ? `Message ${currentProvider.shortName} inside your workspace…`
                : 'Ask NexusAgent to code, explain, or propose edits…'
            }
            className="block max-h-[180px] min-h-[42px] w-full resize-none bg-transparent px-4 pt-3 pb-1.5 text-[14px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />

          {/* Bottom controls bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 pb-2.5 pt-1">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              {/* Attach files button */}
              <div className="relative" ref={attachMenuRef}>
                <button
                  id="attach-context-btn"
                  ref={attachButtonRef}
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={attachMenuOpen}
                  onClick={() => setAttachMenuOpen((v) => !v)}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-transparent px-2.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                  title="Attach workspace files to prompt"
                >
                  <Paperclip className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Attach files</span>
                </button>

                {attachMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Attach workspace files"
                    onKeyDown={(e) => handleMenuArrowNav(e, '[role="menuitem"]')}
                    className="absolute bottom-10 left-0 z-40 w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] animate-fade-in"
                  >
                    {!workspacePath ? (
                      <div className="p-3 text-[12px] text-[var(--text-secondary)]">
                        <p className="mb-2 leading-relaxed">
                          Open a workspace folder first to attach files to your message.
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setAttachMenuOpen(false);
                            void selectWorkspaceFolder();
                          }}
                          className="w-full rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
                        >
                          Select Folder
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="border-b border-[var(--border-subtle)] p-2">
                          <input
                            // biome-ignore lint/a11y/noAutofocus: the attach popover opens on demand; focus search immediately
                            autoFocus
                            value={attachSearch}
                            onChange={(e) => setAttachSearch(e.target.value)}
                            placeholder="Filter workspace files…"
                            className="w-full rounded-lg bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none ring-1 ring-[var(--border-subtle)] focus:ring-[var(--accent)]"
                          />
                        </div>
                        <div className="max-h-56 overflow-y-auto p-1">
                          {filteredFiles.length === 0 ? (
                            <p className="px-2.5 py-3 text-center text-[12px] text-[var(--text-muted)]">
                              No matching files
                            </p>
                          ) : (
                            filteredFiles.map((file) => {
                              const already = attachedFiles.some(
                                (a) => a.path === file.path,
                              );
                              return (
                                <button
                                  key={file.path}
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    void attachFileFromTree(file);
                                    setAttachMenuOpen(false);
                                    setAttachSearch('');
                                  }}
                                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)] focus:bg-[var(--bg-canvas)] focus:text-[var(--text-primary)] focus:outline-none"
                                >
                                  <span className="truncate font-mono">
                                    {file.relativePath}
                                  </span>
                                  {already && (
                                    <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                  )}
                                </button>
                              );
                            })
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                className="hidden"
                onChange={(e) => {
                  handleImageFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <button
                id="attach-image-btn"
                type="button"
                disabled={isStreaming}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-[var(--text-secondary)] transition-colors hover:border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:opacity-50"
                title="Attach images (PNG, JPEG, WebP, GIF · max 4, ~1.8MB each)"
                aria-label="Attach images"
              >
                <ImagePlus className="h-3.5 w-3.5" />
              </button>

              {/* Permission mode for workspace tools */}
              <div
                className="flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5"
                title={getPermissionModeSummary(
                  settings.permissionMode,
                  currentCliToolKey,
                  settings.cliApprovalBridge !== false,
                )}
              >
                <Shield className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                <select
                  aria-label="Agent permission mode"
                  value={settings.permissionMode}
                  onChange={(e) =>
                    updateSettings({ permissionMode: e.target.value as PermissionMode })
                  }
                  className="h-8 max-w-[110px] cursor-pointer bg-transparent pr-1 text-[11.5px] font-medium text-[var(--text-primary)] outline-none sm:max-w-[140px]"
                >
                  {(Object.keys(PERMISSION_MODE_LABELS) as PermissionMode[]).map((mode) => (
                    <option
                      key={mode}
                      value={mode}
                      title={getPermissionModeLabel(
                        mode,
                        currentCliToolKey,
                        settings.cliApprovalBridge !== false,
                      )}
                      className="bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                    >
                      {getShortPermissionModeLabel(
                        mode,
                        currentCliToolKey,
                        settings.cliApprovalBridge !== false,
                      )}
                    </option>
                  ))}
                </select>
              </div>

              {/* Unified Agent & Auth Switcher */}
              <div className="relative" ref={modelMenuRef}>
                <button
                  id="model-switcher-btn"
                  ref={modelButtonRef}
                  type="button"
                  aria-haspopup="listbox"
                  aria-expanded={modelMenuOpen}
                  onClick={() => setModelMenuOpen((v) => !v)}
                  className="inline-flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
                >
                  <ProviderIcon
                    providerId={currentProviderId}
                    preset={currentPresetKey}
                    model={currentModel}
                    size={15}
                  />
                  <span className="max-w-[130px] truncate sm:max-w-[205px]">{currentLabel}</span>
                  <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                </button>

                {modelMenuOpen && (
                  <div
                    id="model-switcher-menu"
                    role="listbox"
                    aria-label="Select model"
                    tabIndex={-1}
                    onKeyDown={(e) => handleMenuArrowNav(e, '[role="option"]')}
                    className="absolute bottom-10 left-0 z-40 w-[340px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] animate-fade-in focus:outline-none"
                  >
                    <div className="max-h-96 overflow-y-auto p-1.5">
                      {/* Subscription CLIs */}
                      <div className="mb-1.5">
                        <div className="flex items-center gap-1.5 px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                          <Terminal className="h-3 w-3 text-[var(--accent)]" />
                          <span>Subscription CLIs</span>
                        </div>
                        {CLI_PROVIDER_ORDER.map((providerId) => {
                          const provider = getProvider(providerId);
                          const toolKey = getCliToolKey(providerId);
                          const status = cliStatuses.find(
                            (s) => s.provider === toolKey,
                          );
                          const selected = currentProviderId === providerId;
                          return (
                            <button
                              key={providerId}
                              type="button"
                              role="option"
                              aria-selected={selected}
                              onClick={() => {
                                setThreadModel(providerId, providerId);
                                setModelMenuOpen(false);
                              }}
                              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                                selected
                                  ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              <span className="flex min-w-0 items-center gap-2.5 font-medium">
                                <ProviderBadge providerId={providerId} size={22} />
                                <span className="truncate">{provider.displayName}</span>
                              </span>
                              <span
                                className={`ml-2 flex shrink-0 items-center gap-1.5 text-[10.5px] ${
                                  status?.installed
                                    ? 'text-[var(--success)]'
                                    : 'text-[var(--text-muted)]'
                                }`}
                              >
                                <span>
                                  {status?.installed
                                    ? 'Installed'
                                    : isDetectingClis
                                      ? 'Checking…'
                                      : 'Not Found'}
                                </span>
                                {selected && (
                                  <Check className="h-3.5 w-3.5 text-[var(--accent)]" />
                                )}
                              </span>
                            </button>
                          );
                        })}
                      </div>

                      <div className="my-1.5 border-t border-[var(--border-subtle)]" />

                      {/* Direct API / Local Ollama */}
                      <div>
                        <div className="flex items-center gap-1.5 px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                          <KeyRound className="h-3 w-3 text-[var(--accent)]" />
                          <span>Direct API &amp; custom endpoints</span>
                        </div>
                        {apiProviderIds.map((providerId) => {
                          const cfg = settings.providers[providerId];
                          if (!cfg) return null;
                          const models = apiMenuModels(providerId, cfg);
                          const isConnection =
                            providerId === 'custom' ||
                            providerId.startsWith(OPENAI_COMPATIBLE_PREFIX);
                          const configured = isConnectionConfigured(
                            providerId,
                            settings.providers,
                          );
                          const groupLabel = isConnection
                            ? getConnectionLabel(providerId, settings.providers)
                            : getProvider(providerId).displayName;
                          const groupPresetKey = getConnectionPreset(providerId, cfg)?.key;
                          return (
                            <div key={providerId} className="mb-1 last:mb-0">
                              <div className="flex items-center justify-between px-2.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                                <span className="flex items-center gap-2">
                                  <ProviderIcon
                                    providerId={providerId}
                                    preset={groupPresetKey}
                                    model={cfg.customModel}
                                    size={14}
                                  />
                                  <span>{groupLabel}</span>
                                </span>
                                {!configured && <span>API key missing</span>}
                              </div>
                              {models.map((preset) => {
                                const selected =
                                  currentProviderId === preset.providerId &&
                                  currentModel === preset.id;
                                return (
                                  <button
                                    key={`${preset.providerId}-${preset.id}`}
                                    type="button"
                                    role="option"
                                    aria-selected={selected}
                                    onClick={() => {
                                      setThreadModel(
                                        preset.providerId,
                                        preset.id,
                                        preset.defaultApiStyle ??
                                          cfg.openAiApiStyle,
                                      );
                                      setModelMenuOpen(false);
                                    }}
                                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                                      selected
                                        ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]'
                                    }`}
                                  >
                                    <span className="flex min-w-0 items-center gap-2">
                                      <ProviderIcon
                                        providerId={preset.providerId}
                                        preset={groupPresetKey}
                                        model={preset.id}
                                        size={14}
                                      />
                                      <span className="truncate font-medium">
                                        {preset.label}
                                      </span>
                                    </span>
                                    <span className="ml-2 flex shrink-0 items-center gap-1.5 text-[10.5px] text-[var(--text-muted)]">
                                      {preset.contextWindow && (
                                        <span>{preset.contextWindow}</span>
                                      )}
                                      {selected && (
                                        <Check className="h-3.5 w-3.5 text-[var(--accent)]" />
                                      )}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2">
                      <div className="flex items-center gap-1.5">
                        <input
                          value={customModelInput}
                          onChange={(e) => setCustomModelInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') applyCustomModel();
                          }}
                          placeholder={
                            currentIsCli
                              ? 'Custom model ID (switches to Direct API)'
                              : `Custom ${currentConnectionLabel ?? currentProvider.shortName} model ID`
                          }
                          className="min-w-0 flex-1 rounded-lg bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none ring-1 ring-[var(--border-subtle)] focus:ring-[var(--accent)]"
                        />
                        <button
                          type="button"
                          onClick={applyCustomModel}
                          className="rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--text-primary)] ring-1 ring-[var(--border-strong)] hover:bg-[var(--bg-elevated-hover)]"
                        >
                          Use
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Send / Stop button */}
            {isStreaming ? (
              <button
                id="stop-stream-btn"
                type="button"
                onClick={stopStreaming}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--text-primary)] text-[var(--bg-canvas)] transition-opacity hover:opacity-90"
                title="Stop running agent / stream"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </button>
            ) : (
              <button
                id="send-message-btn"
                type="button"
                disabled={!draft.trim()}
                onClick={handleSubmit}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-white transition-colors hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:bg-[var(--bg-elevated)] disabled:text-[var(--text-muted)]"
                title="Send message (Enter)"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {/* Context meter and quick compaction */}
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1 text-[10.5px] text-[var(--text-muted)]">
          <div className="flex items-center gap-2">
            <span>{contextStats.label}</span>
            {contextStats.pct !== null && (
              <div className="h-1 w-16 overflow-hidden rounded-full bg-[var(--border-subtle)]">
                <div
                  className={`h-full rounded-full ${
                    contextStats.pct >= 85
                      ? 'bg-[var(--danger)]'
                      : contextStats.pct >= 65
                        ? 'bg-amber-500'
                        : 'bg-[var(--accent)]'
                  }`}
                  style={{ width: `${contextStats.pct}%` }}
                />
              </div>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="hidden sm:inline">@file to attach · / for commands</span>
            <button
              type="button"
              disabled={isCompacting || isStreaming}
              onClick={() => void compactActiveThread()}
              className="rounded px-1.5 py-0.5 font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:opacity-50"
              title="Summarize older messages to free context space (/compact)"
            >
              {isCompacting ? 'Compacting…' : 'Compact'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
