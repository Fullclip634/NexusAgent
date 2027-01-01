import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  describeContextUsage,
  estimateTextTokens,
  parseSlashCommand,
} from '../../lib/slashCommands';
import { isProviderUsable } from '../../lib/providerReadiness';
import {
  filterModelOptions,
  sortApiProviderIds,
} from '../../lib/modelPicker';
import { bytesToBase64 } from '../../lib/base64';
import {
  officeKindFromMime,
  officeKindFromName,
  officeMime,
} from '../../lib/officeText';
import type { LocalFileInput, PermissionMode } from '../../types';
import { getRegisteredSubagents, type SubagentDefinition } from '../../lib/subagents';
import { filterEnabledSkills } from '../../lib/projectContext';
import {
  API_PROVIDER_ORDER,
  CLI_PROVIDER_ORDER,
  getApiModelOptions,
  getCliModelOptions,
  getCliToolKey,
  getConnectionLabel,
  getConnectionPreset,
  getEffortOptions,
  getModelLabel,
  getProvider,
  isCliProvider,
  OPENAI_COMPATIBLE_PREFIX,
  parseCustomList,
  resolveApiModelId,
  resolveContextWindow,
  splitCliModelEffort,
} from '../../providers';
import {
  getCliConnectionState,
} from '../../lib/cliStatus';
import { USAGE_CAPABLE_CLI_TOOLS } from '../../lib/cliUsage';
import { getModelPricing, monthlySpendUsd } from '../../lib/cost';
import { toErrorMessage } from '../../lib/errors';
import { isTauriRuntime, pickLocalFiles, readLocalFile } from '../../lib/tauriBridge';
import { useAppStore } from '../../store/useAppStore';
import type {
  ApiProviderId,
  ProviderId,
  WorkspaceNode,
} from '../../types';
import {
  COMPOSER_MAX_HEIGHT,
  COMPOSER_MIN_HEIGHT,
  EMPTY_QUEUE,
  flattenFiles,
  type AttachmentPreview,
} from './composerHelpers';

export function useComposerController() {
  const [draft, setDraft] = useState('');
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [freeOnly, setFreeOnly] = useState(false);
  const [showUninstalledClis, setShowUninstalledClis] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [showAllModels, setShowAllModels] = useState<Record<string, boolean>>({});
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [attachSearch, setAttachSearch] = useState('');
  const [customModelInput, setCustomModelInput] = useState('');
  const [slashIndex, setSlashIndex] = useState(0);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [usagePanelOpen, setUsagePanelOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  // Rate-limit errors can ask the composer to open the model picker filtered to
  // free models.
  useEffect(() => {
    const onOpenPicker = (event: Event) => {
      const detail = (event as CustomEvent<{ freeOnly?: boolean }>).detail;
      setFreeOnly(Boolean(detail?.freeOnly));
      setModelMenuOpen(true);
    };
    window.addEventListener('nexus:open-model-picker', onOpenPicker);
    return () => window.removeEventListener('nexus:open-model-picker', onOpenPicker);
  }, []);

  // Accept files dropped anywhere in the window, not only on the composer box.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (event: DragEvent) =>
      Array.from(event.dataTransfer?.types ?? []).includes('Files');
    const onDragEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth += 1;
      setIsDraggingFiles(true);
    };
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
    };
    const onDragLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setIsDraggingFiles(false);
    };
    const onDrop = (event: DragEvent) => {
      if (!event.dataTransfer?.files?.length) return;
      event.preventDefault();
      depth = 0;
      setIsDraggingFiles(false);
      dropHandlerRef.current(Array.from(event.dataTransfer.files));
    };
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const modelMenuElRef = useRef<HTMLDivElement>(null);
  const attachMenuRef = useRef<HTMLDivElement>(null);
  const usagePanelRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const attachButtonRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [previewAttachment, setPreviewAttachment] = useState<AttachmentPreview | null>(null);
  const dropHandlerRef = useRef<(files: File[]) => void>(() => undefined);
  const [compactPlaceholder, setCompactPlaceholder] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 480px)').matches
      : false,
  );
  const [modelMenuBox, setModelMenuBox] = useState<{
    left: number;
    bottom: number;
    width: number;
  } | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 480px)');
    const update = () => setCompactPlaceholder(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  // The model popover renders in a portal (see the JSX below) with fixed
  // viewport coordinates: react-resizable-panels gives the center Panel
  // `overflow: hidden`, so an absolutely-positioned menu anchored to the model
  // button was clipped at the center panel's right edge and hidden behind the
  // right panel whenever both were open. Anchored to the model button's rect
  // and clamped to the viewport, so its right side is never cut off at
  // 360–430 px widths either.
  useLayoutEffect(() => {
    if (!modelMenuOpen) {
      setModelMenuBox(null);
      return;
    }
    const update = () => {
      const anchor = modelMenuRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const gap = 8;
      const width = Math.min(340, window.innerWidth - gap * 2);
      const maxLeft = window.innerWidth - width - gap;
      const viewportLeft = Math.max(gap, Math.min(rect.left, maxLeft));
      setModelMenuBox({
        left: viewportLeft,
        // Same geometry as the old `bottom-10` (40px) on the 32px-tall anchor:
        // 8px above the model button.
        bottom: window.innerHeight - rect.top + gap,
        width,
      });
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [modelMenuOpen]);

  const activeThread = useAppStore((s) =>
    s.threads.find((t) => t.id === s.activeThreadId),
  );
  const settings = useAppStore((s) => s.settings);
  const allThreads = useAppStore((s) => s.threads);
  const threadPricing = activeThread
    ? getModelPricing(settings, activeThread.providerId, activeThread.model)
    : undefined;
  const monthlySpend = monthlySpendUsd(allThreads);
  const cliStatuses = useAppStore((s) => s.cliStatuses);
  const activeThreadId = useAppStore((s) => s.activeThreadId);
  const isRunning = useAppStore((s) => s.runningThreadIds.includes(s.activeThreadId));
  const runState = useAppStore((s) => s.runStates[s.activeThreadId]);
  const queuedMessages = useAppStore(
    (s) => s.threadQueues[s.activeThreadId] ?? EMPTY_QUEUE,
  );
  const isDetectingClis = useAppStore((s) => s.isDetectingClis);
  const cliContextWindows = useAppStore((s) => s.cliContextWindows);
  const cliUsage = useAppStore((s) => s.cliUsage);
  const cliUsageLoading = useAppStore((s) => s.cliUsageLoading);
  const refreshCliUsage = useAppStore((s) => s.refreshCliUsage);
  const fileTree = useAppStore((s) => s.fileTree);
  const workspacePath = useAppStore((s) => s.workspacePath);
  const workspaceFolderName = workspacePath?.split(/[\\/]/).filter(Boolean).pop();
  const customAgents = useAppStore((s) => s.customAgents);
  const skills = useAppStore((s) => s.skills);
  const refreshSkills = useAppStore((s) => s.refreshSkills);
  const disabledSkills = settings.disabledSkills;
  const setThreadSubagentsEnabled = useAppStore((s) => s.setThreadSubagentsEnabled);
  const stopSubagent = useAppStore((s) => s.stopSubagent);
  const attachedFiles = useAppStore((s) => s.attachedFiles);
  const pendingImages = useAppStore((s) => s.pendingImages);
  const pendingDocuments = useAppStore((s) => s.pendingDocuments);

  const sendMessage = useAppStore((s) => s.sendMessage);
  const stopStreaming = useAppStore((s) => s.stopStreaming);
  const setThreadModel = useAppStore((s) => s.setThreadModel);
  const setThreadEffort = useAppStore((s) => s.setThreadEffort);
  const refreshProviderModels = useAppStore((s) => s.refreshProviderModels);
  const removeQueuedMessage = useAppStore((s) => s.removeQueuedMessage);
  const updateProviderSettings = useAppStore((s) => s.updateProviderSettings);
  const updateCliSettings = useAppStore((s) => s.updateCliSettings);
  const attachFileFromTree = useAppStore((s) => s.attachFileFromTree);
  const removeAttachment = useAppStore((s) => s.removeAttachment);
  const removePendingImage = useAppStore((s) => s.removePendingImage);
  const removePendingDocument = useAppStore((s) => s.removePendingDocument);
  const attachLocalFiles = useAppStore((s) => s.attachLocalFiles);
  const selectWorkspaceFolder = useAppStore((s) => s.selectWorkspaceFolder);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const setThreadPermissionMode = useAppStore((s) => s.setThreadPermissionMode);
  const requestConfirm = useAppStore((s) => s.requestConfirm);
  const compactActiveThread = useAppStore((s) => s.compactActiveThread);
  const isCompacting = useAppStore((s) => s.isCompacting);
  const mcpStatus = useAppStore((s) => s.mcpStatus);
  const redoStack = useAppStore((s) => s.redoStack);
  const redoLastUndo = useAppStore((s) => s.redoLastUndo);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const setHelpOpen = useAppStore((s) => s.setHelpOpen);

  const currentProviderId: ProviderId = activeThread?.providerId ?? 'claude-cli';
  const providerUnset = Boolean(activeThread?.providerUnset);
  const currentProvider = getProvider(currentProviderId);
  const currentIsCli = isCliProvider(currentProviderId);
  const currentCliToolKey = currentIsCli
    ? currentProvider.capabilities.cliToolKey
    : undefined;
  const currentCliStatus = currentIsCli
    ? cliStatuses.find((item) => item.provider === currentCliToolKey)
    : undefined;
  const providerUsable =
    !providerUnset && isProviderUsable(currentProviderId, settings, cliStatuses);
  const providerChecking =
    !providerUnset &&
    currentIsCli &&
    (isDetectingClis || !currentCliStatus?.checkedAt);
  const needsProviderSetup = !providerUnset && !providerUsable && !providerChecking;

  const allFiles = useMemo(() => flattenFiles(fileTree), [fileTree]);
  const registeredAgents = useMemo(() => getRegisteredSubagents(customAgents), [customAgents]);
  const enabledSkills = useMemo(
    () => filterEnabledSkills(skills, disabledSkills),
    [skills, disabledSkills],
  );
  useEffect(() => {
    void refreshSkills(workspacePath);
  }, [refreshSkills, workspacePath]);
  const runningSubagents = useMemo(() => {
    if (!activeThread) return [];
    const out: Array<{
      id: string;
      label: string;
      name: string;
      model?: string;
      startedAt: number;
    }> = [];
    for (const msg of activeThread.messages) {
      for (const act of msg.activities ?? []) {
        if (act.kind === 'subagent' && act.status === 'running') {
          out.push({
            id: act.id,
            label: act.label,
            name: act.subagent?.name ?? act.label.replace(/^Subagent · /, ''),
            model: act.subagent?.model,
            startedAt: act.startedAt,
          });
        }
      }
    }
    return out;
  }, [activeThread]);
  // Tick once a second while subagents run so the strip shows live elapsed time.
  const [subagentTick, setSubagentTick] = useState(() => Date.now());
  useEffect(() => {
    if (runningSubagents.length === 0) return;
    setSubagentTick(Date.now());
    const timer = setInterval(() => setSubagentTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [runningSubagents.length]);
  const formatSubagentElapsed = (startedAt: number) => {
    const seconds = Math.max(0, Math.floor((subagentTick - startedAt) / 1000));
    if (seconds < 60) return `${seconds}s`;
    return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
  };
  const effectiveSubagentsEnabled =
    Boolean(activeThread?.subagentsEnabled) || Boolean(settings.subagentsAuto);
  const toggleThreadSubagents = () => {
    if (!activeThread) return;
    if (settings.subagentsAuto) {
      useAppStore
        .getState()
        .pushToast(
          'info',
          'Automatic subagent delegation is on in Settings → Agent & Behavior.',
        );
      return;
    }
    const next = !activeThread.subagentsEnabled;
    setThreadSubagentsEnabled(activeThread.id, next);
    useAppStore
      .getState()
      .pushToast(
        'info',
        next
          ? 'Subagents enabled for this thread: the model may delegate work on its own. You can also mention @explore, @plan, @general or @custom-agent per message.'
          : 'Subagents off for this thread. Mention @explore, @plan, @general or @custom-agent in a message (or use /subagent <agent> <task>) to spawn one.',
      );
  };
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
      if (
        modelMenuRef.current &&
        !modelMenuRef.current.contains(target) &&
        !modelMenuElRef.current?.contains(target)
      ) {
        setModelMenuOpen(false);
      }
      if (attachMenuRef.current && !attachMenuRef.current.contains(target)) {
        setAttachMenuOpen(false);
      }
      if (usagePanelRef.current && !usagePanelRef.current.contains(target)) {
        setUsagePanelOpen(false);
      }
      if (moreMenuRef.current && !moreMenuRef.current.contains(target)) {
        setMoreMenuOpen(false);
      }
    };
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Return focus to the trigger when a popover owned it, so keyboard and
        // screen-reader users are not dropped back onto the document body.
        // The model menu is portaled to <body>, so it is no longer a descendant
        // of modelMenuRef; check the document for it instead.
        if (document.getElementById('model-switcher-menu')) {
          setModelMenuOpen(false);
          modelButtonRef.current?.focus();
        } else {
          setModelMenuOpen(false);
        }
        if (attachMenuRef.current?.querySelector('[role="menu"]')) {
          setAttachMenuOpen(false);
          attachMenuRef.current.querySelector<HTMLButtonElement>('button')?.focus();
        } else {
          setAttachMenuOpen(false);
        }
        setUsagePanelOpen(false);
        setMoreMenuOpen(false);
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
    setMentionIndex(0);
  }, []);

  const slashPreview = parseSlashCommand(draft.trim());
  const isLocalSlashCommand =
    slashPreview?.kind === 'builtin' &&
    (slashPreview.name === 'clear' ||
      slashPreview.name === 'help' ||
      (slashPreview.name === 'plan' && !slashPreview.args));
  const canSend = providerUsable || isLocalSlashCommand;

  const handlePermissionChange = async (mode: PermissionMode) => {
    if (mode === 'full_auto' && effectivePermissionMode !== 'full_auto') {
      const ok = await requestConfirm({
        title: 'Enable Full auto for this thread?',
        message:
          'Full auto runs file edits and shell commands without asking for approval. Secret/credential files still require explicit consent. Only use it in projects you trust.',
        confirmLabel: 'Enable Full auto',
        danger: true,
      });
      if (!ok) return;
    }
    setThreadPermissionMode(mode);
  };

  const handleSubmit = () => {
    if (!draft.trim()) return;
    if (!canSend) {
      // Never swallow Enter / Send silently: tell the user what is missing and
      // take them to the control that fixes it. The draft is kept so nothing is
      // lost while they connect a model.
      const store = useAppStore.getState();
      if (providerChecking) {
        // No status yet (first check still running, or an earlier detection
        // failed): start one so the disabled state can recover by itself.
        if (!isDetectingClis) void store.detectClis();
        store.pushToast('info', 'Checking local AI apps — try sending again in a moment.');
        return;
      }
      if (providerUnset) {
        window.dispatchEvent(new CustomEvent('nexus:open-model-picker'));
        store.pushToast('info', 'Choose a model before sending a message.');
        return;
      }
      store.pushToast(
        'info',
        currentIsCli
          ? `${currentProvider.shortName} isn’t installed or signed in yet — finish setup in Settings to send messages.`
          : `${currentConnectionLabel ?? currentProvider.shortName} isn’t connected yet — add its API key in Settings to send messages.`,
      );
      store.setSettingsOpen(true, currentIsCli ? 'clis' : currentProviderId);
      return;
    }
    if (effortSelectionMissing) {
      useAppStore
        .getState()
        .pushToast('info', 'Choose a reasoning effort for this model before sending.');
      document
        .querySelector<HTMLSelectElement>('select[aria-label="Reasoning effort (required)"]')
        ?.focus();
      return;
    }
    const text = draft;
    updateDraft('');
    // Surface an unexpected failure instead of dropping it with the cleared draft.
    void sendMessage(text).catch((err: unknown) => {
      useAppStore
        .getState()
        .pushToast('error', err instanceof Error ? err.message : String(err));
    });
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionSuggestions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIndex((i) => (i + 1) % mentionSuggestions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIndex((i) => (i - 1 + mentionSuggestions.length) % mentionSuggestions.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const chosen =
          mentionSuggestions[Math.min(mentionIndex, mentionSuggestions.length - 1)];
        if (chosen) applyMention(chosen);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        updateDraft(draft.slice(0, mentionMatch?.start ?? draft.length));
        return;
      }
    }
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
      if (e.key === 'Tab') {
        e.preventDefault();
        const chosen = slashSuggestions[Math.min(slashIndex, slashSuggestions.length - 1)];
        if (chosen) updateDraft(`/${chosen.name} `);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        const chosen = slashSuggestions[Math.min(slashIndex, slashSuggestions.length - 1)];
        // Enter on an already-complete command runs it; only a partial match
        // is completed first. Tab remains the "complete and add args" key.
        if (chosen && draft.slice(1).toLowerCase() !== chosen.name) {
          updateDraft(`/${chosen.name} `);
        } else {
          handleSubmit();
        }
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
  // The portaled menu only mounts once modelMenuBox has been measured in the
  // layout effect above, so this waits for that render; the ref keeps a later
  // resize-driven box update from stealing focus back into the search field.
  const modelMenuFocusedRef = useRef(false);
  useEffect(() => {
    if (!modelMenuOpen) {
      modelMenuFocusedRef.current = false;
      return;
    }
    if (!modelMenuBox || modelMenuFocusedRef.current) return;
    const menu = modelMenuElRef.current;
    if (!menu) return;
    modelMenuFocusedRef.current = true;
    const search = menu.querySelector<HTMLInputElement>('input[data-model-search]');
    if (search) {
      search.focus();
      return;
    }
    menu.focus();
  }, [modelMenuOpen, modelMenuBox]);
  // Reset the picker's filters each time it closes so it always opens clean.
  useEffect(() => {
    if (modelMenuOpen) return;
    setModelQuery('');
    setFreeOnly(false);
    setShowUninstalledClis(false);
    setCollapsedGroups({});
    setShowAllModels({});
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


  const currentModel = activeThread?.model ?? '';
  const currentCliConnection = currentIsCli
    ? getCliConnectionState(currentCliStatus, isDetectingClis)
    : null;
  const warnIfNoVision = () => {
    if (currentIsCli || currentProvider.capabilities.supportsVision) return;
    useAppStore
      .getState()
      .pushToast(
        'info',
        `${currentProvider.shortName} doesn’t accept image input — attached images will be ignored when you send.`,
      );
  };

  /** Reads browser File objects (drag/drop, paste, or the web file picker). */
  const readBrowserFile = async (file: File): Promise<LocalFileInput> => {
    const base: LocalFileInput = {
      name: file.name,
      path: `upload://${file.name}`,
      size: file.size,
      mimeType: file.type || null,
      kind: 'binary',
    };
    const imageMimes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
    if (imageMimes.includes(file.type)) {
      if (file.size > 1_800_000) {
        throw new Error(`${file.name} is too large (max 1.8 MB per image).`);
      }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
        reader.readAsDataURL(file);
      });
      const idx = dataUrl.indexOf(',');
      return {
        ...base,
        kind: 'image',
        base64: idx >= 0 ? dataUrl.slice(idx + 1) : '',
      };
    }
    const officeKind = officeKindFromName(file.name) ?? officeKindFromMime(file.type);
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (isPdf || officeKind) {
      if (file.size > 10_000_000) {
        throw new Error(`${file.name} is too large (max 10 MB for PDF and Office files).`);
      }
      const buffer = await file.arrayBuffer();
      return {
        ...base,
        mimeType: isPdf ? 'application/pdf' : officeKind ? officeMime(officeKind) : file.type,
        kind: 'document',
        base64: bytesToBase64(new Uint8Array(buffer)),
      };
    }
    if (file.size <= 2_000_000) {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      if (!bytes.includes(0)) {
        try {
          const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          return { ...base, kind: 'text', text };
        } catch {
          // Not valid UTF-8 text: treat as a binary attachment.
        }
      }
    }
    return base;
  };

  const handleBrowserFiles = async (files: File[]) => {
    if (files.length === 0) return;
    const inputs: LocalFileInput[] = [];
    for (const file of files) {
      try {
        inputs.push(await readBrowserFile(file));
      } catch (err) {
        useAppStore
          .getState()
          .pushToast(
            'error',
            toErrorMessage(err, `Could not read ${file.name}.`),
          );
      }
    }
    if (inputs.some((input) => input.kind === 'image')) warnIfNoVision();
    await attachLocalFiles(inputs);
  };
  dropHandlerRef.current = (files) => {
    void handleBrowserFiles(files);
  };

  const handleUploadFiles = async () => {
    setAttachMenuOpen(false);
    if (isTauriRuntime()) {
      try {
        const paths = await pickLocalFiles();
        if (paths.length === 0) return;
        const inputs: LocalFileInput[] = [];
        for (const path of paths) {
          try {
            inputs.push(await readLocalFile(path));
          } catch (err) {
            useAppStore
              .getState()
              .pushToast(
                'error',
                toErrorMessage(err, `Could not read ${path}.`),
              );
          }
        }
        await attachLocalFiles(inputs);
      } catch (err) {
        useAppStore
          .getState()
          .pushToast(
            'error',
            toErrorMessage(err, 'Could not open the file picker.'),
          );
      }
      return;
    }
    fileInputRef.current?.click();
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
  const modelForLabel = currentIsCli
    ? currentModel
    : currentModel.trim() || currentApiCfg?.customModel.trim() || '';
  const currentModelLabel = modelForLabel
    ? getModelLabel(currentProviderId, modelForLabel, settings, cliStatuses)
    : '';
  const currentLabel = currentIsCli
    ? currentModelLabel
      ? `${currentProvider.shortName} · ${currentModelLabel}`
      : currentProvider.shortName
    : currentIsConnection
      ? modelForLabel
        ? currentModelLabel
        : `${currentConnectionLabel} · Default model`
      : currentModelLabel || currentProvider.shortName;
  const modelButtonLabel = providerUnset
    ? 'Choose a model'
    : needsProviderSetup
      ? `${currentLabel} · Not connected`
      : currentLabel;

  const apiProviderIds = useMemo<ApiProviderId[]>(() => {
    const dynamicIds = Object.keys(settings.providers).filter(
      (id): id is ApiProviderId =>
        id.startsWith(OPENAI_COMPATIBLE_PREFIX) && Boolean(settings.providers[id]),
    );
    const legacy: ApiProviderId[] = settings.providers.custom ? ['custom'] : [];
    return [...API_PROVIDER_ORDER, ...dynamicIds, ...legacy];
  }, [settings.providers]);
  const orderedApiProviderIds = useMemo(
    () => sortApiProviderIds(apiProviderIds, settings.providers),
    [apiProviderIds, settings.providers],
  );
  const modelSearchActive = modelQuery.trim().length > 0 || freeOnly;
  const uninstalledCliCount = CLI_PROVIDER_ORDER.filter((providerId) => {
    const toolKey = getCliToolKey(providerId);
    const status = cliStatuses.find((s) => s.provider === toolKey);
    return !status?.installed;
  }).length;
  const pickerHasMatches = useMemo(() => {
    const cliMatch = CLI_PROVIDER_ORDER.some((providerId) => {
      const toolKey = getCliToolKey(providerId);
      const status = cliStatuses.find((s) => s.provider === toolKey);
      if (!status?.installed && !modelSearchActive) return false;
      return (
        filterModelOptions(
          getCliModelOptions(providerId, settings, cliStatuses),
          modelQuery,
          freeOnly,
        ).length > 0
      );
    });
    if (cliMatch) return true;
    return apiProviderIds.some(
      (providerId) =>
        filterModelOptions(getApiModelOptions(providerId, settings), modelQuery, freeOnly)
          .length > 0,
    );
  }, [cliStatuses, settings, apiProviderIds, modelQuery, freeOnly, modelSearchActive]);

  const effortOptions = getEffortOptions(
    currentProviderId,
    currentIsCli ? currentModel : modelForLabel,
    settings,
    cliStatuses,
  );
  const currentEffort =
    activeThread?.effort ??
    (currentIsCli ? (splitCliModelEffort(currentProviderId, currentModel).effort ?? '') : '');
  // Antigravity rejects a run when the model's effort tier is ambiguous, so the
  // user must pick one explicitly instead of relying on a fake "Default".
  const antigravityEffortRequired = currentIsCli && currentProviderId === 'antigravity-cli';
  const effortSelectionMissing =
    antigravityEffortRequired &&
    effortOptions.length > 0 &&
    !effortOptions.includes(currentEffort);
  const effectivePermissionMode = activeThread?.permissionMode ?? settings.permissionMode;
  const permissionCliKey = providerUnset ? undefined : currentCliToolKey;
  const permissionsLocked =
    settings.promptMode === 'chat' && (!currentIsCli || providerUnset);
  const hasMessages = (activeThread?.messages.length ?? 0) > 0;

  const contextWindowResolution = useMemo(
    () =>
      resolveContextWindow(
        currentProviderId,
        modelForLabel,
        settings,
        cliStatuses,
        cliContextWindows,
      ),
    [currentProviderId, modelForLabel, settings, cliStatuses, cliContextWindows],
  );

  const contextStats = useMemo(() => {
    const msgs = activeThread?.messages ?? [];
    let tokens = 0;
    for (const m of msgs) {
      tokens += estimateTextTokens(m.content) + estimateTextTokens(m.thinking ?? '');
      if (m.attachments) {
        for (const a of m.attachments) tokens += estimateTextTokens(a.content);
      }
      for (const doc of m.attachedDocuments ?? []) {
        tokens += estimateTextTokens(doc.text ?? '');
      }
    }
    for (const a of attachedFiles) tokens += estimateTextTokens(a.content);
    for (const doc of pendingDocuments) tokens += estimateTextTokens(doc.text ?? '');
    // Providers and CLIs report the real prompt size of their latest request;
    // prefer it over the local text estimate so the meter reflects system
    // prompts, tool output and cached context too.
    // Prefer the latest provider-reported context count even if the newest
    // message is an error/stopped placeholder (e.g. after switching to an
    // invalid model) so the meter does not drop to a local-only estimate.
    let reported = 0;
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const msg = msgs[i];
      if (msg.role === 'assistant' && (msg.tokenUsage?.contextTokens ?? 0) > 0) {
        reported = msg.tokenUsage?.contextTokens ?? 0;
        break;
      }
    }
    const used = reported > 0 ? Math.max(tokens, reported) : tokens;
    return describeContextUsage(used, contextWindowResolution.value, reported > 0);
  }, [
    activeThread?.messages,
    attachedFiles,
    pendingDocuments,
    contextWindowResolution.value,
  ]);

  const activeCliUsage = currentCliToolKey ? cliUsage[currentCliToolKey] : undefined;
  const activeCliUsageLoading = Boolean(
    currentCliToolKey && cliUsageLoading[currentCliToolKey],
  );

  // Refresh account limits when the panel opens (or the provider changes while
  // it is open) if the last snapshot is stale.
  useEffect(() => {
    if (!usagePanelOpen || !currentIsCli || !currentCliToolKey) return;
    if (!USAGE_CAPABLE_CLI_TOOLS.includes(currentCliToolKey)) return;
    const fetchedAt = useAppStore.getState().cliUsage[currentCliToolKey]?.fetchedAt ?? 0;
    if (Date.now() - fetchedAt > 60_000) {
      void refreshCliUsage(currentCliToolKey);
    }
  }, [usagePanelOpen, currentIsCli, currentCliToolKey, refreshCliUsage]);

  // While the panel stays open, poll stale limits once a minute.
  useEffect(() => {
    if (!usagePanelOpen || !currentIsCli || !currentCliToolKey) return;
    if (!USAGE_CAPABLE_CLI_TOOLS.includes(currentCliToolKey)) return;
    const timer = setInterval(() => {
      const fetchedAt = useAppStore.getState().cliUsage[currentCliToolKey]?.fetchedAt ?? 0;
      if (Date.now() - fetchedAt > 60_000) {
        void refreshCliUsage(currentCliToolKey);
      }
    }, 60_000);
    return () => clearInterval(timer);
  }, [usagePanelOpen, currentIsCli, currentCliToolKey, refreshCliUsage]);

  const applyCustomModel = () => {
    const clean = customModelInput.trim();
    if (!clean) return;
    if (currentIsCli && currentCliToolKey) {
      const cfg = settings.cliProviders[currentCliToolKey];
      const next = [...parseCustomList(cfg?.customModels), clean].filter(
        (id, index, arr) => arr.indexOf(id) === index,
      );
      updateCliSettings(currentCliToolKey, { customModels: next.join(', ') });
      setThreadModel(currentProviderId, clean);
    } else {
      const providerId = currentProviderId as ApiProviderId;
      const cfg = settings.providers[providerId];
      // Typed display names / vendor-prefixed ids map onto the provider's
      // catalog id when unambiguous (e.g. "DeepSeek-V4.1-Flash" → deepseek-flash).
      const modelId = resolveApiModelId(providerId, clean, settings);
      const next = [...(cfg?.customModels ?? []), modelId].filter(
        (id, index, arr) => arr.indexOf(id) === index,
      );
      updateProviderSettings(providerId, { customModels: next });
      setThreadModel(providerId, modelId, cfg?.openAiApiStyle);
    }
    setCustomModelInput('');
    setModelMenuOpen(false);
    modelButtonRef.current?.focus();
  };

  const slashSuggestions = useMemo(() => {
    if (!draft.startsWith('/') || /\s/.test(draft)) return [];
    const query = draft.slice(1).toLowerCase();
    const all = [
      { name: 'compact', hint: 'Summarize older turns to free context' },
      { name: 'clear', hint: 'Clear this thread’s messages' },
      { name: 'plan', hint: 'Switch to Plan (read-only) mode' },
      { name: 'goal', hint: 'Set a long-running goal: /goal <objective>' },
      { name: 'subagent', hint: 'Delegate one task: /subagent <agent> <task>' },
      { name: 'review', hint: 'Review code for bugs and security issues' },
      { name: 'explain', hint: 'Explain how the code works' },
      { name: 'test', hint: 'Write and run tests for code' },
      { name: 'fix', hint: 'Diagnose and fix an issue' },
      { name: 'help', hint: 'List all commands and tips' },
    ];
    const builtinNames = new Set(all.map((c) => c.name.toLowerCase()));
    const builtins = all
      .filter((c) => c.name.startsWith(query))
      .map((c) => ({ ...c, kind: 'builtin' as const }));
    const skillItems = enabledSkills
      .filter(
        (skill) =>
          !builtinNames.has(skill.name.toLowerCase()) &&
          (!query || skill.name.toLowerCase().includes(query)),
      )
      .slice(0, 6)
      .map((skill) => ({
        name: skill.name,
        hint: skill.description || 'Skill',
        kind: 'skill' as const,
      }));
    // Built-ins and skills both stay reachable at "/" (the popover scrolls);
    // truncating a combined list would push skills out behind their prefix.
    return [...builtins, ...skillItems];
  }, [draft, enabledSkills]);

  // Keep the keyboard-highlighted slash option in view inside the scrollable
  // popover as the user arrows through built-ins and skills.
  useEffect(() => {
    if (slashSuggestions.length === 0) return;
    const active = document.querySelector<HTMLElement>(
      `[data-slash-option="${slashIndex}"]`,
    );
    active?.scrollIntoView({ block: 'nearest' });
  }, [slashIndex, slashSuggestions]);

  const mentionMatch = useMemo(() => {
    // An @mention being typed at the end of the draft (quoted or plain).
    const match = /(?:^|\s)@(?:"([^"]*)"?|([^\s@]*))$/.exec(draft);
    if (!match) return null;
    return {
      query: (match[1] ?? match[2] ?? '').toLowerCase(),
      start: match.index + match[0].indexOf('@'),
    };
  }, [draft]);

  type MentionSuggestion =
    | { kind: 'agent'; key: string; agent: SubagentDefinition }
    | { kind: 'file'; key: string; file: WorkspaceNode };

  const mentionSuggestions = useMemo<MentionSuggestion[]>(() => {
    if (!mentionMatch) return [];
    const q = mentionMatch.query;
    // Subagents need a workspace folder, so do not suggest @explore/@plan/@general
    // when no folder is open.
    const agents: MentionSuggestion[] = !workspacePath
      ? []
      : registeredAgents
          .filter(
            (agent) =>
              !q ||
              agent.name.toLowerCase().includes(q) ||
              agent.description.toLowerCase().includes(q),
          )
          .slice(0, 4)
          .map((agent) => ({ kind: 'agent' as const, key: `agent:${agent.name}`, agent }));
    const files: MentionSuggestion[] = allFiles
      .filter((file) => !q || file.relativePath.toLowerCase().includes(q))
      .slice(0, Math.max(0, 8 - agents.length))
      .map((file) => ({ kind: 'file' as const, key: `file:${file.relativePath}`, file }));
    return [...agents, ...files];
  }, [mentionMatch, allFiles, registeredAgents, workspacePath]);

  const unresolvedMentions = useMemo(() => {
    if (!draft.includes('@') || allFiles.length === 0) return [];
    const tokens = [...draft.matchAll(/(?:^|\s)@(?:"([^"]+)"|([^\s@]+))/g)].map((m) =>
      (m[1] ?? m[2] ?? '').replace(/[.,;:!?]+$/, ''),
    );
    return [
      ...new Set(
        tokens.filter(
          (t) =>
            t &&
            !allFiles.some(
              (f) =>
                f.relativePath === t ||
                f.relativePath.split('/').pop()?.toLowerCase() === t.toLowerCase(),
            ) &&
            !registeredAgents.some((a) => a.name.toLowerCase() === t.toLowerCase()),
        ),
      ),
    ];
  }, [draft, allFiles, registeredAgents]);

  const applyMention = (suggestion: MentionSuggestion) => {
    if (!mentionMatch) return;
    if (suggestion.kind === 'agent') {
      updateDraft(`${draft.slice(0, mentionMatch.start)}@${suggestion.agent.name} `);
      textareaRef.current?.focus();
      return;
    }
    const node = suggestion.file;
    const token = /\s/.test(node.relativePath)
      ? `@"${node.relativePath}"`
      : `@${node.relativePath}`;
    updateDraft(`${draft.slice(0, mentionMatch.start)}${token} `);
    void attachFileFromTree(node);
    textareaRef.current?.focus();
  };


  return {
    draft,
    setDraft,
    modelMenuOpen,
    setModelMenuOpen,
    modelQuery,
    setModelQuery,
    freeOnly,
    setFreeOnly,
    showUninstalledClis,
    setShowUninstalledClis,
    collapsedGroups,
    setCollapsedGroups,
    showAllModels,
    setShowAllModels,
    attachMenuOpen,
    setAttachMenuOpen,
    attachSearch,
    setAttachSearch,
    customModelInput,
    setCustomModelInput,
    slashIndex,
    setSlashIndex,
    mentionIndex,
    setMentionIndex,
    usagePanelOpen,
    setUsagePanelOpen,
    moreMenuOpen,
    setMoreMenuOpen,
    textareaRef,
    modelMenuRef,
    modelMenuElRef,
    attachMenuRef,
    usagePanelRef,
    moreMenuRef,
    modelButtonRef,
    attachButtonRef,
    fileInputRef,
    isDraggingFiles,
    setIsDraggingFiles,
    previewAttachment,
    setPreviewAttachment,
    dropHandlerRef,
    compactPlaceholder,
    setCompactPlaceholder,
    modelMenuBox,
    setModelMenuBox,
    activeThread,
    settings,
    allThreads,
    threadPricing,
    monthlySpend,
    cliStatuses,
    activeThreadId,
    isRunning,
    runState,
    queuedMessages,
    isDetectingClis,
    cliContextWindows,
    cliUsage,
    cliUsageLoading,
    refreshCliUsage,
    fileTree,
    workspacePath,
    workspaceFolderName,
    customAgents,
    skills,
    refreshSkills,
    disabledSkills,
    setThreadSubagentsEnabled,
    stopSubagent,
    attachedFiles,
    pendingImages,
    pendingDocuments,
    sendMessage,
    stopStreaming,
    setThreadModel,
    setThreadEffort,
    refreshProviderModels,
    removeQueuedMessage,
    updateProviderSettings,
    updateCliSettings,
    attachFileFromTree,
    removeAttachment,
    removePendingImage,
    removePendingDocument,
    attachLocalFiles,
    selectWorkspaceFolder,
    updateSettings,
    setThreadPermissionMode,
    requestConfirm,
    compactActiveThread,
    isCompacting,
    mcpStatus,
    redoStack,
    redoLastUndo,
    setSettingsOpen,
    setHelpOpen,
    currentProviderId,
    providerUnset,
    currentProvider,
    currentIsCli,
    currentCliToolKey,
    currentCliStatus,
    providerUsable,
    providerChecking,
    needsProviderSetup,
    allFiles,
    registeredAgents,
    enabledSkills,
    runningSubagents,
    subagentTick,
    setSubagentTick,
    formatSubagentElapsed,
    effectiveSubagentsEnabled,
    toggleThreadSubagents,
    filteredFiles,
    fitTextarea,
    updateDraft,
    slashPreview,
    isLocalSlashCommand,
    canSend,
    handlePermissionChange,
    handleSubmit,
    handleKeyDown,
    modelMenuFocusedRef,
    handleMenuArrowNav,
    currentModel,
    currentCliConnection,
    warnIfNoVision,
    readBrowserFile,
    handleBrowserFiles,
    handleUploadFiles,
    currentApiCfg,
    currentIsConnection,
    currentConnectionLabel,
    currentPresetKey,
    modelForLabel,
    currentModelLabel,
    currentLabel,
    modelButtonLabel,
    apiProviderIds,
    orderedApiProviderIds,
    modelSearchActive,
    uninstalledCliCount,
    pickerHasMatches,
    effortOptions,
    currentEffort,
    antigravityEffortRequired,
    effortSelectionMissing,
    effectivePermissionMode,
    permissionCliKey,
    permissionsLocked,
    hasMessages,
    contextWindowResolution,
    contextStats,
    activeCliUsage,
    activeCliUsageLoading,
    applyCustomModel,
    slashSuggestions,
    mentionMatch,
    mentionSuggestions,
    unresolvedMentions,
    applyMention,
  };
}

export type ComposerController = ReturnType<typeof useComposerController>;
