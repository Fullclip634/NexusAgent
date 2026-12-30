import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUp,
  Bot,
  Check,
  ChevronDown,
  CircleHelp,
  ChevronRight,
  Clock,
  FileCode2,
  FileText,
  FolderOpen,
  Film,
  KeyRound,
  Loader2,
  MessageSquare,
  Paperclip,
  Plug,
  RefreshCw,
  Search,
  Boxes,
  Shield,
  SlidersHorizontal,
  Square,
  Terminal,
  Upload,
  X,
} from 'lucide-react';
import {
  getPermissionModeDescription,
  getPermissionModeLabel,
  getPermissionModeSummary,
  getShortPermissionModeLabel,
  PERMISSION_MODE_LABELS,
} from '../lib/permissions';
import {
  describeContextUsage,
  estimateTextTokens,
  parseSlashCommand,
} from '../lib/slashCommands';
import { isProviderUsable } from '../lib/providerReadiness';
import {
  filterModelOptions,
  isExpiredModel,
  isFreeModel,
  isGroupCollapsed,
  sortApiProviderIds,
} from '../lib/modelPicker';
import { bytesToBase64 } from '../lib/base64';
import {
  officeKindFromMime,
  officeKindFromName,
  officeMime,
} from '../lib/officeText';
import type { LocalFileInput, PermissionMode } from '../types';
import { getRegisteredSubagents, type SubagentDefinition } from '../lib/subagents';
import { filterEnabledSkills } from '../lib/projectContext';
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
  isConnectionConfigured,
  OPENAI_COMPATIBLE_PREFIX,
  parseCustomList,
  resolveApiModelId,
  resolveContextWindow,
  splitCliModelEffort,
} from '../providers';
import {
  CLI_TOOL_LABELS,
  cliStatusDotClass,
  getCliConnectionState,
} from '../lib/cliStatus';
import { USAGE_CAPABLE_CLI_TOOLS } from '../lib/cliUsage';
import { formatPricePerMillion, getModelPricing, monthlySpendUsd } from '../lib/cost';
import { toErrorMessage } from '../lib/errors';
import { effortLevelLabel, sortEffortLevels } from '../lib/effort';
import { isTauriRuntime, pickLocalFiles, readLocalFile } from '../lib/tauriBridge';
import { useAppStore } from '../store/useAppStore';
import { ProviderBadge, ProviderIcon } from './ProviderIcon';
import { UsagePanel } from './UsagePanel';
import type {
  ApiProviderId,
  ProviderId,
  QueuedMessage,
  WorkspaceNode,
} from '../types';

const COMPOSER_MIN_HEIGHT = 42;
const COMPOSER_MAX_HEIGHT = 180;
const EMPTY_QUEUE: QueuedMessage[] = [];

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

type AttachmentPreview =
  | { kind: 'image'; name: string; src: string }
  | { kind: 'text'; name: string; content: string };

export function ComposerBar() {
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
    if (!draft.trim() || !canSend) return;
    if (effortSelectionMissing) return;
    const text = draft;
    updateDraft('');
    void sendMessage(text);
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

  return (
    <div
      className={`shrink-0 ${
        (activeThread?.messages.length ?? 0) > 0
          ? 'border-t border-[var(--border-subtle)]'
          : ''
      } bg-[var(--bg-canvas)] px-4 pb-4 pt-3`}
    >
      <div className="@container mx-auto w-full max-w-3xl">
        {settings.promptMode === 'chat' && (!currentIsCli || providerUnset) && (
          <div
            id="chat-mode-notice"
            role="status"
            className="mb-1.5 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-2 text-[11px] leading-snug text-[var(--text-secondary)]"
          >
            <MessageSquare
              className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1">
              Chat mode: file, web, command and subagent tools are off — NexusAgent
              answers from the conversation only.
            </span>
            <button
              type="button"
              id="chat-mode-switch-btn"
              onClick={() => updateSettings({ promptMode: 'agentic' })}
              className="inline-flex min-h-7 shrink-0 items-center rounded-md border border-[var(--accent)] bg-[var(--accent-soft)] px-2.5 text-[11px] font-semibold text-[var(--accent-text)] transition-colors hover:border-[var(--accent)]"
            >
              Switch to Agent mode
            </button>
          </div>
        )}
        {runningSubagents.length > 0 && (
          <div
            id="active-subagents-strip"
            className="mb-1.5 flex flex-wrap items-center gap-1.5 px-1 text-[11px] text-[var(--text-muted)]"
          >
            {runningSubagents.map((sub) => (
              <span
                key={sub.id}
                className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] pl-2 pr-1 text-[var(--text-secondary)]"
              >
                <Loader2
                  className="h-3 w-3 shrink-0 animate-spin text-[var(--accent)]"
                  aria-hidden="true"
                />
                <span className="max-w-[220px] truncate font-medium">{sub.label}</span>
                <span className="sr-only"> running</span>
                {sub.model && (
                  <span className="hidden max-w-[140px] truncate font-mono text-[11px] text-[var(--text-muted)] @max-[520px]:hidden">
                    {sub.model}
                  </span>
                )}
                <span
                  className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--text-muted)]"
                  title="Elapsed time"
                >
                  {formatSubagentElapsed(sub.startedAt)}
                </span>
                <button
                  type="button"
                  onClick={() => stopSubagent(activeThreadId, sub.id)}
                  aria-label={`Stop ${sub.label}`}
                  title={`Stop ${sub.label}`}
                  className="inline-flex min-h-7 items-center rounded px-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--danger)]"
                >
                  Stop
                </button>
              </span>
            ))}
          </div>
        )}
        <div
          className={`relative rounded-xl border bg-[var(--bg-input)] transition-colors focus-within:border-[var(--accent)] focus-within:ring-2 focus-within:ring-[var(--accent)]/25 ${
            isDraggingFiles
              ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/25'
              : 'border-[var(--border-strong)]'
          }`}
        >
          {isDraggingFiles && (
            <div className="pointer-events-none absolute inset-0 z-[var(--z-overlay)] flex items-center justify-center rounded-xl bg-[var(--bg-input)]/90 text-[13px] font-medium text-[var(--accent-text)]">
              Drop files to attach
            </div>
          )}
          {/* Attached workspace files */}
          {attachedFiles.length > 0 && (
            <div className="flex flex-wrap gap-1.5 border-b border-[var(--border-subtle)] px-3.5 py-2">
              {attachedFiles.map((file) => (
                <span
                  key={file.path}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]"
                  title={
                    file.referenceOnly
                      ? `${file.name} — passed to the CLI agent by local path, not inlined`
                      : file.source === 'upload'
                        ? `${file.name} — uploaded from your computer`
                        : file.relativePath
                  }
                >
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewAttachment({
                        kind: 'text',
                        name: file.name,
                        content: file.content,
                      })
                    }
                    disabled={file.referenceOnly || !file.content}
                    className="inline-flex items-center gap-1.5 text-left disabled:cursor-default"
                    title={
                      file.referenceOnly || !file.content
                        ? undefined
                        : `Preview ${file.name}`
                    }
                  >
                    {file.referenceOnly ? (
                      <Film className="h-3 w-3 text-[var(--accent)]" />
                    ) : file.source === 'upload' ? (
                      <Upload className="h-3 w-3 text-[var(--accent)]" />
                    ) : (
                      <FileCode2 className="h-3 w-3 text-[var(--accent)]" />
                    )}
                    <span className="max-w-[180px] truncate">{file.name}</span>
                  </button>
                  {file.referenceOnly && (
                    <span className="rounded-md bg-[var(--accent-soft)] px-1 text-[11px] font-semibold text-[var(--accent-text)]">
                      path
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => removeAttachment(file.path)}
                    className="rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    title="Remove attachment"
                    aria-label={`Remove attachment ${file.name}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {needsProviderSetup && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2 text-[12px] leading-snug">
              <span className="flex min-w-0 items-center gap-1.5 text-[var(--text-secondary)]">
                <Plug
                  className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                  aria-hidden="true"
                />
                <span className="min-w-0">
                  <span className="font-medium text-[var(--text-primary)]">
                    {currentConnectionLabel ?? currentProvider.shortName}
                  </span>
                  {currentIsCli
                    ? ' isn’t installed or signed in yet.'
                    : ' isn’t connected yet.'}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setHelpOpen(true)}
                  title="How NexusAgent works"
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                >
                  <CircleHelp className="h-3 w-3 text-[var(--accent)]" aria-hidden="true" />
                  Help
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true, currentIsCli ? 'clis' : currentProviderId)}
                  className="shrink-0 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                >
                  Set up in Settings
                </button>
              </span>
            </div>
          )}

          {slashSuggestions.length > 0 && (
            <div
              role="listbox"
              aria-label="Slash commands"
              tabIndex={-1}
              className="mx-2 mt-2 max-h-[292px] overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-sm"
            >
              {slashSuggestions.map((cmd, index) => (
                <button
                  key={cmd.name}
                  type="button"
                  role="option"
                  data-slash-option={index}
                  aria-selected={index === slashIndex}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    updateDraft(`/${cmd.name} `);
                  }}
                  onMouseEnter={() => setSlashIndex(index)}
                  className={`flex w-full items-center justify-between px-3 py-2 text-left text-[12px] ${
                    index === slashIndex ? 'bg-[var(--bg-canvas)]' : ''
                  }`}
                >
                  <span className="shrink-0 font-mono font-medium text-[var(--accent-text)]">
                    /{cmd.name}
                  </span>
                  <span className="min-w-0 truncate pl-3 text-[11px] text-[var(--text-muted)]">
                    {cmd.kind === 'skill' ? `Skill · ${cmd.hint}` : cmd.hint}
                  </span>
                </button>
              ))}
            </div>
          )}

          {mentionSuggestions.length > 0 && (
            <div
              role="listbox"
              aria-label="Workspace files and subagents"
              tabIndex={-1}
              className="mx-2 mt-2 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-sm"
            >
              {mentionSuggestions.map((suggestion, index) => (
                <button
                  key={suggestion.key}
                  type="button"
                  role="option"
                  aria-selected={index === mentionIndex}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyMention(suggestion);
                  }}
                  onMouseEnter={() => setMentionIndex(index)}
                  className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[12px] ${
                    index === mentionIndex ? 'bg-[var(--bg-canvas)]' : ''
                  }`}
                >
                  {suggestion.kind === 'agent' ? (
                    <>
                      <span className="flex min-w-0 flex-1 items-center gap-2">
                        <Bot
                          className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                          aria-hidden="true"
                        />
                        <span className="shrink-0 font-medium text-[var(--text-primary)]">
                          @{suggestion.agent.name}
                        </span>
                        <span
                          className="min-w-0 flex-1 truncate text-[11px] text-[var(--text-muted)]"
                          title={suggestion.agent.description}
                        >
                          {suggestion.agent.description}
                        </span>
                      </span>
                      <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                        Subagent
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="truncate font-mono text-[12px] text-[var(--text-primary)]">
                        {suggestion.file.relativePath}
                      </span>
                      <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                        Enter to attach
                      </span>
                    </>
                  )}
                </button>
              ))}
            </div>
          )}
          {mentionMatch && mentionSuggestions.length === 0 && (
            <div className="mx-2 mt-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12px] text-[var(--text-muted)]">
              {workspacePath
                ? `No files or subagents match “${mentionMatch.query}”.`
                : 'Open a project folder to mention workspace files or subagents.'}
            </div>
          )}

          {pendingDocuments.length > 0 && (
            <div className="flex flex-wrap gap-1.5 border-b border-[var(--border-subtle)] px-3.5 py-2">
              {pendingDocuments.map((doc) => (
                <span
                  key={doc.id}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 pr-2 text-[11px] text-[var(--text-secondary)]"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewAttachment({
                        kind: 'text',
                        name: doc.name,
                        content: doc.text?.trim()
                          ? doc.text
                          : 'No selectable text could be extracted from this PDF (it may be scanned images).',
                      })
                    }
                    className="inline-flex items-center gap-1.5 text-left"
                    title={`Preview ${doc.name}`}
                  >
                    <FileText className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                    <span className="max-w-[160px] truncate">{doc.name}</span>
                    {doc.pages ? (
                      <span className="rounded-md bg-[var(--accent-soft)] px-1 text-[11px] font-semibold text-[var(--accent-text)]">
                        {doc.pages} {doc.pages === 1 ? 'page' : 'pages'}
                      </span>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    onClick={() => removePendingDocument(doc.id)}
                    className="rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    title="Remove PDF"
                    aria-label={`Remove PDF ${doc.name}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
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
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewAttachment({
                        kind: 'image',
                        name: img.name,
                        src: `data:${img.mimeType};base64,${img.data}`,
                      })
                    }
                    className="shrink-0"
                    title={`Preview ${img.name}`}
                  >
                    <img
                      src={`data:${img.mimeType};base64,${img.data}`}
                      alt={img.name}
                      className="h-8 w-8 rounded-md object-cover"
                    />
                  </button>
                  <span className="max-w-[120px] truncate">{img.name}</span>
                  <button
                    type="button"
                    onClick={() => removePendingImage(img.id)}
                    className="rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    title="Remove image"
                    aria-label={`Remove image ${img.name}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {previewAttachment && (
            <div className="absolute inset-x-2 bottom-full z-[var(--z-overlay)] mb-2 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)]">
              <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5">
                <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                  {previewAttachment.name}
                </span>
                <button
                  type="button"
                  onClick={() => setPreviewAttachment(null)}
                  className="rounded-md p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  title="Close preview"
                  aria-label="Close attachment preview"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              {previewAttachment.kind === 'image' ? (
                <div className="flex max-h-64 items-center justify-center overflow-auto p-2">
                  <img
                    src={previewAttachment.src}
                    alt={previewAttachment.name}
                    className="max-h-60 max-w-full rounded-md object-contain"
                  />
                </div>
              ) : (
                <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words px-3 py-2 font-mono text-[11px] leading-snug text-[var(--text-secondary)]">
                  {previewAttachment.content}
                </pre>
              )}
            </div>
          )}

          {queuedMessages.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] px-3.5 py-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <Clock className="h-3 w-3" aria-hidden="true" />
                Queued ({queuedMessages.length})
              </span>
              {queuedMessages.map((item) => (
                <span
                  key={item.id}
                  className="inline-flex max-w-[260px] items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                  title={item.text}
                >
                  <span className="truncate">{item.text}</span>
                  <button
                    type="button"
                    onClick={() => removeQueuedMessage(activeThreadId, item.id)}
                    className="rounded-md text-[var(--text-muted)] hover:text-[var(--danger)]"
                    title="Remove queued message"
                    aria-label="Remove queued message"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {isRunning && runState && (
            <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2 text-[12px] text-[var(--text-secondary)]">
              {runState.status === 'waiting_approval' ? (
                <Shield className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]" aria-hidden="true" />
              ) : (
                <Loader2
                  className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]"
                  aria-hidden="true"
                />
              )}
              <span className="min-w-0 flex-1 truncate font-medium">
                {runState.status === 'waiting_approval'
                  ? 'Waiting for your approval…'
                  : runState.status === 'stopping'
                    ? 'Stopping…'
                    : runState.activity
                      ? `${runState.activity.label}${runState.activity.detail ? ` · ${runState.activity.detail}` : ''}`
                      : 'Working…'}
              </span>
              <span className="hidden shrink-0 text-[11px] text-[var(--text-muted)] sm:inline">
                Keep typing — follow-ups are queued.
              </span>
            </div>
          )}

          {/* Auto-expanding textarea */}
          <textarea name="composerbar-composer-input"
            id="composer-input"
            data-no-focus-ring
            aria-label="Message NexusAgent"
            ref={textareaRef}
            rows={1}
            value={draft}
            onChange={(e) => updateDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={(e) => {
              const pastedFiles = Array.from(e.clipboardData.files ?? []);
              if (pastedFiles.length > 0) {
                e.preventDefault();
                void handleBrowserFiles(pastedFiles);
              }
            }}
            placeholder={
              isRunning
                ? compactPlaceholder
                  ? 'Queue a follow-up…'
                  : 'Queue a follow-up — it runs when this turn finishes…'
                : currentIsCli && currentCliConnection?.key === 'connected'
                  ? compactPlaceholder
                    ? `Message ${currentProvider.shortName}…`
                    : `Message ${currentProvider.shortName} inside your workspace…`
                  : compactPlaceholder
                    ? 'Message NexusAgent…'
                    : settings.promptMode === 'chat'
                      ? 'Ask NexusAgent to explain or discuss…'
                      : 'Ask NexusAgent to code, explain, or propose edits…'
            }
            className="block max-h-[180px] min-h-[42px] w-full resize-none bg-transparent px-4 pt-3 pb-1.5 text-[14px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />

          {/* Bottom controls bar — one clean row: attach, permissions and subagents on the left; effort, model and send on the right. */}
          <div className="flex items-center gap-2 px-2.5 pb-2.5 pt-1 @max-[620px]:gap-1.5">
            <div className="flex min-w-0 shrink-0 items-center gap-1.5 @max-[620px]:gap-1">
              {/* Attach files button */}
              <div className="relative" ref={attachMenuRef}>
                <button
                  id="attach-context-btn"
                  ref={attachButtonRef}
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={attachMenuOpen}
                  aria-label="Attach files"
                  onClick={() => setAttachMenuOpen((v) => !v)}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-transparent text-[var(--text-secondary)] transition-colors hover:border-[var(--border-subtle)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                  title="Attach workspace files to prompt"
                >
                  <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
                </button>

                {attachMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Attach workspace files"
                    onKeyDown={(e) => handleMenuArrowNav(e, '[role="menuitem"]')}
                    className="absolute bottom-10 left-0 z-[var(--z-popover)] w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] animate-fade-in"
                  >
                    <div className="border-b border-[var(--border-subtle)] p-1">
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => void handleUploadFiles()}
                        className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-canvas)]"
                      >
                        <Upload className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                        <span className="min-w-0">
                          <span className="block text-[13px] font-medium text-[var(--text-primary)]">
                            Upload files from computer…
                          </span>
                          <span className="block text-[11px] leading-snug text-[var(--text-muted)]">
                            Text, images (PNG, JPEG, WebP, GIF · up to 1.8 MB each),
                            PDFs and Office files (Word, Excel, PowerPoint · up to
                            10 MB each) are sent with the message. Video and audio
                            are passed to local CLI agents by path.
                          </span>
                        </span>
                      </button>
                    </div>
                    {!workspacePath ? (
                      <div className="p-3 text-[12px] text-[var(--text-secondary)]">
                        <p className="mb-2 leading-relaxed">
                          Open a workspace folder to also attach project files by path.
                        </p>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setAttachMenuOpen(false);
                            void selectWorkspaceFolder();
                          }}
                          className="w-full rounded-lg bg-[var(--primary-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)]"
                        >
                          Select Folder
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="border-b border-[var(--border-subtle)] p-2">
                          <input name="composerbar-filter-workspace-files"
                            // biome-ignore lint/a11y/noAutofocus: the attach popover opens on demand; focus search immediately
                            autoFocus
                            aria-label="Filter workspace files"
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
                id="composer-file-input"
                name="composerFiles"
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = '';
                  void handleBrowserFiles(files);
                }}
              />

              {/* Permissions and Subagents pills. In compact mode they move into the More popover. */}
              <div className="flex items-center gap-1.5 @max-[620px]:gap-1 @max-[470px]:hidden">
                <span
                  aria-hidden="true"
                  className="mx-0.5 h-5 w-px shrink-0 bg-[var(--border-subtle)]"
                />
                <div
                  className={`relative flex h-8 shrink-0 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] pl-2 pr-1.5 transition-colors hover:border-[var(--border-strong)] ${
                    permissionsLocked ? 'cursor-not-allowed opacity-60' : ''
                  }`}
                  title={
                    permissionsLocked
                      ? 'Permissions are ignored in Chat mode. Switch to Agent mode to use them.'
                      : `${getPermissionModeSummary(
                          effectivePermissionMode,
                          permissionCliKey,
                          settings.cliApprovalBridge !== false,
                        )}\n${getPermissionModeDescription(
                          effectivePermissionMode,
                          permissionCliKey,
                          settings.cliApprovalBridge !== false,
                        )}`
                  }
                >
                  <Shield className="h-3 w-3 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                  <select name="composerbar-permissions"
                    aria-label="Permissions"
                    disabled={permissionsLocked}
                    value={effectivePermissionMode}
                    onChange={(e) =>
                      void handlePermissionChange(e.target.value as PermissionMode)
                    }
                    className="h-8 max-w-[104px] cursor-pointer appearance-none bg-transparent pl-1.5 pr-4 text-[12px] font-medium text-[var(--text-primary)] outline-none disabled:cursor-not-allowed"
                  >
                    {(Object.keys(PERMISSION_MODE_LABELS) as PermissionMode[]).map((mode) => (
                      <option
                        key={mode}
                        value={mode}
                        title={getPermissionModeLabel(
                          mode,
                          permissionCliKey,
                          settings.cliApprovalBridge !== false,
                        )}
                        className="bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                      >
                        {getShortPermissionModeLabel(
                          mode,
                          permissionCliKey,
                          settings.cliApprovalBridge !== false,
                        )}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    className="pointer-events-none absolute right-1.5 h-3.5 w-3.5 text-[var(--text-muted)]"
                    aria-hidden="true"
                  />
                </div>
                {!currentIsCli && workspacePath && (
                  <button
                    type="button"
                    id="composer-subagents-chip"
                    onClick={toggleThreadSubagents}
                    aria-pressed={effectiveSubagentsEnabled}
                    aria-label={
                      settings.subagentsAuto
                        ? `Subagents: automatic via Settings. Thread override ${activeThread?.subagentsEnabled ? 'on' : 'off'}.`
                        : `Subagents: ${effectiveSubagentsEnabled ? 'on' : 'off'} for this thread. Click to ${effectiveSubagentsEnabled ? 'turn off' : 'turn on'}.`
                    }
                    title={
                      settings.subagentsAuto
                        ? 'Automatic subagent delegation is on in Settings → Agent & Behavior. This chip toggles the per-thread override.'
                        : 'Let the model spawn subagents on its own for this thread. Off by default: mention @explore, @plan, @general or @custom-agent in a message to allow subagents for that message only.'
                    }
                    className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors ${
                      effectiveSubagentsEnabled
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                    Subagents
                  </button>
                )}
              </div>
            </div>

            <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-1.5 @max-[620px]:gap-1 @max-[470px]:gap-1.5">
              {effortOptions.length > 0 && (
                <div
                  className={`relative flex h-8 shrink-0 items-center rounded-lg border bg-[var(--bg-elevated)] pl-2 pr-1.5 transition-colors @max-[470px]:hidden ${
                    effortSelectionMissing
                      ? 'border-[var(--warning)]'
                      : 'border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                  }`}
                  title={
                    effortSelectionMissing
                      ? 'Required: choose a reasoning effort for this Antigravity model before sending'
                      : 'Reasoning effort for this thread'
                  }
                >
                  <span className="shrink-0 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)] @max-[620px]:hidden">
                    Effort{effortSelectionMissing ? ' *' : ''}
                  </span>
                  <select name="composerbar-field-1790"
                    aria-label={
                      antigravityEffortRequired
                        ? 'Reasoning effort (required)'
                        : 'Reasoning effort'
                    }
                    aria-required={effortSelectionMissing || undefined}
                    value={effortOptions.includes(currentEffort) ? currentEffort : ''}
                    onChange={(e) => setThreadEffort(e.target.value || undefined)}
                    className="h-8 max-w-[96px] cursor-pointer appearance-none bg-transparent pl-1.5 pr-4 text-[12px] font-medium text-[var(--text-primary)] outline-none"
                  >
                    {effortSelectionMissing ? (
                      <option
                        value=""
                        disabled
                        className="bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                      >
                        Choose effort…
                      </option>
                    ) : !antigravityEffortRequired ? (
                      <option
                        value=""
                        className="bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                      >
                        Default
                      </option>
                    ) : null}
                    {sortEffortLevels(effortOptions).map((level) => (
                      <option
                        key={level}
                        value={level}
                        className="bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                      >
                        {effortLevelLabel(level)}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    className="pointer-events-none absolute right-1.5 h-3.5 w-3.5 text-[var(--text-muted)]"
                    aria-hidden="true"
                  />
                </div>
              )}

              {/* Unified Agent & Auth Switcher */}
              <div className="relative min-w-0 shrink-0 max-w-[260px] @max-[620px]:min-w-[104px] @max-[620px]:flex-1 @max-[470px]:min-w-[72px]" ref={modelMenuRef}>
                <button
                  id="model-switcher-btn"
                  ref={modelButtonRef}
                  type="button"
                  aria-haspopup="dialog"
                  aria-expanded={modelMenuOpen}
                  onClick={() => setModelMenuOpen((v) => !v)}
                  title={
                    providerUnset
                      ? 'Choose a model to start chatting'
                      : needsProviderSetup
                        ? `${currentLabel} — not set up yet. Pick a connected model or finish setup.`
                        : isRunning
                          ? `${currentLabel} · changes apply to your next message`
                          : currentLabel
                  }
                  className="flex h-8 w-full min-w-0 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
                >
                  {providerUnset ? (
                    <Boxes
                      className="h-[15px] w-[15px] shrink-0 text-[var(--text-muted)]"
                      aria-hidden="true"
                    />
                  ) : (
                    <ProviderIcon
                      providerId={currentProviderId}
                      preset={currentPresetKey}
                      model={currentModel}
                      size={15}
                    />
                  )}
                  <span className="min-w-0 flex-1 truncate text-left">{modelButtonLabel}</span>
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                </button>

                {modelMenuOpen &&
                  modelMenuBox &&
                  typeof document !== 'undefined' &&
                  createPortal(
                    <div
                      id="model-switcher-menu"
                      ref={modelMenuElRef}
                      role="dialog"
                      aria-label="Select model"
                      tabIndex={-1}
                      onKeyDown={(e) => handleMenuArrowNav(e, '[data-model-option]')}
                      style={{
                        left: modelMenuBox.left,
                        bottom: modelMenuBox.bottom,
                        width: modelMenuBox.width,
                      }}
                      className="fixed z-[var(--z-popover)] flex max-h-[min(70vh,560px)] flex-col overflow-hidden rounded-xl bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] animate-fade-in focus:outline-none"
                    >
                      <div className="border-b border-[var(--border-subtle)] p-2">
                        <div className="flex items-center gap-1.5 rounded-lg bg-[var(--bg-input)] px-2 ring-1 ring-[var(--border-subtle)] focus-within:ring-[var(--accent)]">
                          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                          <input name="composerbar-field-1884"
                            data-model-search
                            data-no-focus-ring
                            type="text"
                            value={modelQuery}
                            onChange={(e) => setModelQuery(e.target.value)}
                            placeholder="Search models…"
                            aria-label="Search models"
                            className="h-8 min-w-0 flex-1 bg-transparent text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                          />
                          {modelQuery && (
                            <button
                              type="button"
                              onClick={() => setModelQuery('')}
                              aria-label="Clear search"
                              className="flex h-5 w-5 items-center justify-center rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                        <div className="mt-1.5 flex items-center justify-between px-0.5">
                          <span className="text-[11px] text-[var(--text-muted)]">
                            {freeOnly ? 'Showing free models only' : 'All prices'}
                          </span>
                          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                            <input name="composerbar-field-1910"
                              type="checkbox"
                              checked={freeOnly}
                              onChange={(e) => setFreeOnly(e.target.checked)}
                              className="h-3 w-3 accent-[var(--accent)]"
                            />
                            Free only
                          </label>
                        </div>
                        {freeOnly && (
                          <p className="mt-1 px-0.5 text-[11px] leading-snug text-[var(--text-muted)]">
                            Free tiers may be rate-limited (OpenRouter ≈20 RPM / 50 RPD without credits).
                          </p>
                        )}
                        {isRunning && (
                          <p className="mt-1.5 rounded-md bg-[var(--accent-soft)] px-2 py-1 text-[11px] leading-snug text-[var(--accent-text)]">
                            Applies to your next message — the running turn keeps its current model.
                          </p>
                        )}
                      </div>
                      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
                        {modelSearchActive && !pickerHasMatches && (
                          <p
                            role="status"
                            aria-live="polite"
                            className="px-2.5 py-3 text-[12px] leading-snug text-[var(--text-muted)]"
                          >
                            No models match {modelQuery.trim() ? `“${modelQuery.trim()}”` : 'this filter'}.
                            {freeOnly ? ' Try turning off “Free only”.' : ''}
                          </p>
                        )}
                        {/* Local AI apps */}
                        <div className="mb-1.5">
                          <div className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            <Terminal className="h-3 w-3 text-[var(--text-muted)]" aria-hidden="true" />
                            <span>Local AI apps</span>
                          </div>
                          {!isTauriRuntime() ? (
                            <p className="px-2.5 py-1.5 text-[11px] leading-snug text-[var(--text-muted)]">
                              Local AI apps are detected in the NexusAgent desktop app only.
                            </p>
                          ) : null}
                          {isTauriRuntime() && CLI_PROVIDER_ORDER.map((providerId) => {
                            const provider = getProvider(providerId);
                            const toolKey = getCliToolKey(providerId);
                            const status = cliStatuses.find(
                              (s) => s.provider === toolKey,
                            );
                            const connection = getCliConnectionState(
                              status,
                              isDetectingClis,
                            );
                            const selected = currentProviderId === providerId;
                            const allModels = getCliModelOptions(
                              providerId,
                              settings,
                              cliStatuses,
                            );
                            const models = filterModelOptions(
                              allModels,
                              modelQuery,
                              freeOnly,
                            );
                            const installed = Boolean(status?.installed);
                            // Installed CLIs and the active selection stay visible;
                            // the rest fold behind "Show not installed" unless searching.
                            if (
                              !installed &&
                              !selected &&
                              !showUninstalledClis &&
                              !modelSearchActive
                            ) {
                              return null;
                            }
                            if (modelSearchActive && models.length === 0) return null;
                            return (
                              <div key={providerId} className="mb-0.5">
                                <button
                                  type="button"
                                  data-model-option="true"
                                  aria-pressed={selected}
                                  onClick={() => {
                                    if (!selected) setThreadModel(providerId, '');
                                  }}
                                  className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors ${
                                    selected
                                      ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]'
                                  }`}
                                >
                                  <span className="flex min-w-0 items-center gap-2.5 font-medium">
                                    <ProviderBadge providerId={providerId} size={22} />
                                    <span className="truncate">
                                      {toolKey ? CLI_TOOL_LABELS[toolKey] : provider.displayName}
                                    </span>
                                  </span>
                                  <span className="ml-2 flex shrink-0 items-center gap-1.5">
                                    <span
                                      className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]"
                                      title={connection.detail}
                                    >
                                      <span
                                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${cliStatusDotClass(connection.tone)}`}
                                        aria-hidden="true"
                                      />
                                      {connection.label}
                                    </span>
                                    {selected && (
                                      <Check className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    )}
                                  </span>
                                </button>
                                {selected && (
                                  <div className="mb-1 ml-8 mr-1 mt-0.5 space-y-0.5 border-l border-[var(--border-subtle)] pl-2">
                                    {(showAllModels[providerId]
                                      ? models
                                      : models.slice(0, 40)
                                    ).map((option) => {
                                      const modelSelected =
                                        splitCliModelEffort(currentProviderId, currentModel).model ===
                                        option.id;
                                      return (
                                        <button
                                          key={option.id || 'default'}
                                          type="button"
                                          data-model-option="true"
                                          aria-current={modelSelected ? 'true' : undefined}
                                          onClick={() => {
                                            setThreadModel(providerId, option.id);
                                            setModelMenuOpen(false);
                                            modelButtonRef.current?.focus();
                                            if (isRunning) {
                                              useAppStore
                                                .getState()
                                                .pushToast(
                                                  'info',
                                                  'Model updated — applies to your next message.',
                                                );
                                            }
                                          }}
                                          className={`flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-[12px] transition-colors ${
                                            modelSelected
                                              ? 'bg-[var(--bg-canvas)] font-medium text-[var(--text-primary)]'
                                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]'
                                          }`}
                                        >
                                          <span className="truncate">{option.label}</span>
                                          <span className="ml-2 flex shrink-0 items-center gap-1 text-[11px] text-[var(--text-secondary)]">
                                            {option.effortLevels?.length ? (
                                              <span
                                                title={`Reasoning effort: ${option.effortLevels.join(', ')}`}
                                              >
                                                {option.effortLevels.length} effort
                                                {option.effortLevels.length === 1 ? '' : 's'}
                                              </span>
                                            ) : null}
                                            {modelSelected && (
                                              <Check className="h-3 w-3 text-[var(--accent)]" />
                                            )}
                                          </span>
                                        </button>
                                      );
                                    })}
                                    {models.length > 40 && !showAllModels[providerId] && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setShowAllModels((s) => ({
                                            ...s,
                                            [providerId]: true,
                                          }))
                                        }
                                        className="px-2 py-1 text-[11px] font-medium text-[var(--accent-text)] hover:underline"
                                      >
                                        Show all {models.length} models
                                      </button>
                                    )}
                                    {connection.key === 'sign_in' && (
                                      <p className="px-2 py-1 text-[11px] leading-snug text-[var(--warning)]">
                                        Installed but not signed in — open Settings → Local AI apps to sign in.
                                      </p>
                                    )}
                                    {connection.key === 'not_installed' && (
                                      <p className="px-2 py-1 text-[11px] leading-snug text-[var(--text-muted)]">
                                        Not installed yet. Install it, then re-detect in Settings.
                                      </p>
                                    )}
                                    {status?.modelsError && (
                                      <p className="px-2 py-1 text-[11px] leading-snug text-[var(--text-muted)]">
                                        Model discovery: {status.modelsError}
                                      </p>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                          {isTauriRuntime() && uninstalledCliCount > 0 && !modelSearchActive && (
                            <button
                              type="button"
                              onClick={() => setShowUninstalledClis((v) => !v)}
                              aria-expanded={showUninstalledClis}
                              className="mt-1 flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                            >
                              <ChevronRight
                                className={`h-3 w-3 transition-transform ${
                                  showUninstalledClis ? 'rotate-90' : ''
                                }`}
                              />
                              <span>
                                {showUninstalledClis ? 'Hide' : 'Show'} not installed (
                                {uninstalledCliCount})
                              </span>
                            </button>
                          )}
                        </div>

                        <div className="my-1.5 border-t border-[var(--border-subtle)]" />

                        {/* Direct API / Local Ollama */}
                        <div>
                          <div className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            <KeyRound className="h-3 w-3 text-[var(--text-muted)]" aria-hidden="true" />
                            <span>AI providers</span>
                          </div>
                          {orderedApiProviderIds.map((providerId) => {
                            const cfg = settings.providers[providerId];
                            if (!cfg) return null;
                            const allModels = getApiModelOptions(providerId, settings);
                            const models = filterModelOptions(
                              allModels,
                              modelQuery,
                              freeOnly,
                            );
                            const isConnection =
                              providerId === 'custom' ||
                              providerId.startsWith(OPENAI_COMPATIBLE_PREFIX);
                            const configured = isConnectionConfigured(
                              providerId,
                              settings.providers,
                            );
                            const groupLabel = isConnection
                              ? getConnectionLabel(providerId, settings.providers)
                              : getProvider(providerId).shortName;
                            const groupPresetKey = getConnectionPreset(providerId, cfg)?.key;
                            const groupKey = `api:${providerId}`;
                            const isActiveGroup = currentProviderId === providerId;
                            const collapsed =
                              !modelSearchActive &&
                              isGroupCollapsed(collapsedGroups, groupKey, isActiveGroup);
                            if (modelSearchActive && models.length === 0) return null;
                            const visibleModels = showAllModels[groupKey]
                              ? models
                              : models.slice(0, 40);
                            return (
                              <div key={providerId} className="mb-1 last:mb-0">
                                <div className="flex items-center justify-between px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setCollapsedGroups((s) => ({
                                        ...s,
                                        [groupKey]: !collapsed,
                                      }))
                                    }
                                    aria-expanded={!collapsed}
                                    className="flex min-w-0 items-center gap-1.5 rounded-md px-0.5 py-0.5 text-left hover:text-[var(--text-primary)]"
                                  >
                                    <ChevronRight
                                      className={`h-3 w-3 shrink-0 transition-transform ${
                                        collapsed ? '' : 'rotate-90'
                                      }`}
                                    />
                                    <ProviderIcon
                                      providerId={providerId}
                                      preset={groupPresetKey}
                                      model={cfg.customModel}
                                      size={14}
                                    />
                                    <span className="truncate">{groupLabel}</span>
                                    <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                                      {models.length}
                                    </span>
                                  </button>
                                  <span className="flex items-center gap-1.5">
                                    {!configured && <span>API key missing</span>}
                                    <button
                                      type="button"
                                      disabled={!configured}
                                      onClick={() => void refreshProviderModels(providerId)}
                                      className="flex h-4 w-4 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                                      title={
                                        configured
                                          ? `Refresh models for ${groupLabel}`
                                          : 'Add an API key first to refresh models'
                                      }
                                      aria-label={`Refresh models for ${groupLabel}`}
                                    >
                                      <RefreshCw className="h-3 w-3" />
                                    </button>
                                  </span>
                                </div>
                                {!collapsed && models.length === 0 && (
                                  <p className="px-2.5 py-1 text-[11px] text-[var(--text-muted)]">
                                    No models yet — refresh or add one below.
                                  </p>
                                )}
                                {!collapsed &&
                                  visibleModels.map((option) => {
                                    const selected =
                                      currentProviderId === providerId &&
                                      resolveApiModelId(providerId, modelForLabel, settings) ===
                                        option.id;
                                    const meta: ReactNode[] = [];
                                    const freeOption = isFreeModel(option);
                                    if (freeOption) {
                                      meta.push(
                                        <span key="free" className="font-medium text-[var(--success)]">
                                          Free
                                        </span>,
                                      );
                                    } else {
                                      const inputPrice = formatPricePerMillion(
                                        option.promptPricePerToken,
                                      );
                                      const outputPrice = formatPricePerMillion(
                                        option.completionPricePerToken,
                                      );
                                      if (inputPrice) {
                                        meta.push(
                                          <span
                                            key="price"
                                            className="font-mono"
                                            title={`Input ${inputPrice}${outputPrice ? ` · Output ${outputPrice}` : ''} per 1M tokens`}
                                          >
                                            {inputPrice} in
                                          </span>,
                                        );
                                      }
                                    }
                                    if (isExpiredModel(option)) {
                                      meta.push(
                                        <span
                                          key="expired"
                                          className="font-medium text-[var(--warning)]"
                                          title={`Catalog expiration date: ${new Date(
                                            option.expiresAt ?? 0,
                                          ).toLocaleDateString()}`}
                                        >
                                          Expired
                                        </span>,
                                      );
                                    }
                                    if (option.contextWindow) {
                                      meta.push(
                                        <span
                                          key="context"
                                          title="Context window from the provider catalog"
                                        >
                                          {option.contextWindow}
                                        </span>,
                                      );
                                    }
                                    if (option.effortLevels?.length) {
                                      meta.push(
                                        <span
                                          key="efforts"
                                          title={`Reasoning effort: ${option.effortLevels.join(', ')}`}
                                        >
                                          {option.effortLevels.length} effort
                                          {option.effortLevels.length === 1 ? '' : 's'}
                                        </span>,
                                      );
                                    }
                                    return (
                                      <button
                                        key={`${providerId}-${option.id}`}
                                        type="button"
                                        data-model-option="true"
                                        aria-current={selected ? 'true' : undefined}
                                        onClick={() => {
                                          setThreadModel(
                                            providerId,
                                            option.id,
                                            option.defaultApiStyle ?? cfg.openAiApiStyle,
                                          );
                                          setModelMenuOpen(false);
                                          modelButtonRef.current?.focus();
                                        }}
                                        className={`flex w-full flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors ${
                                          selected
                                            ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]'
                                        }`}
                                      >
                                        <span className="flex w-full min-w-0 items-center gap-2">
                                          <ProviderIcon
                                            providerId={providerId}
                                            preset={groupPresetKey}
                                            model={option.id}
                                            size={14}
                                          />
                                          <span
                                            className="min-w-0 flex-1 overflow-hidden font-medium leading-snug [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2]"
                                            title={option.label}
                                          >
                                            {option.label}
                                          </span>
                                          {selected && (
                                            <Check
                                              className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                                              aria-hidden="true"
                                            />
                                          )}
                                        </span>
                                        {meta.length > 0 && (
                                          <span className="ml-[22px] flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[var(--text-muted)]">
                                            {meta.map((item, index) => (
                                              <span key={index} className="inline-flex items-center gap-1.5">
                                                {index > 0 && (
                                                  <span aria-hidden="true">·</span>
                                                )}
                                                {item}
                                              </span>
                                            ))}
                                          </span>
                                        )}
                                      </button>
                                    );
                                  })}
                                {!collapsed &&
                                  models.length > 40 &&
                                  !showAllModels[groupKey] && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setShowAllModels((s) => ({
                                          ...s,
                                          [groupKey]: true,
                                        }))
                                      }
                                      className="px-2.5 py-1 text-[11px] font-medium text-[var(--accent-text)] hover:underline"
                                    >
                                      Show all {models.length} models
                                    </button>
                                  )}
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2">
                        <div className="mb-1 px-0.5 text-[11px] text-[var(--text-muted)]">
                          Add to{' '}
                          <span className="font-medium text-[var(--text-secondary)]">
                            {currentIsCli
                              ? currentProvider.shortName
                              : (currentConnectionLabel ?? currentProvider.shortName)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <input name="composerbar-field-2372"
                            value={customModelInput}
                            onChange={(e) => setCustomModelInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') applyCustomModel();
                            }}
                            placeholder="Add a custom model ID…"
                            aria-label={
                              currentIsCli
                                ? `Add a custom model ID for ${currentProvider.shortName}`
                                : `Add a custom model ID for ${currentConnectionLabel ?? currentProvider.shortName}`
                            }
                            title={
                              currentIsCli
                                ? `Add a custom model ID for ${currentProvider.shortName}`
                                : `Add a custom model ID for ${currentConnectionLabel ?? currentProvider.shortName}`
                            }
                            className="min-w-0 flex-1 rounded-lg bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none ring-1 ring-[var(--border-subtle)] focus:ring-[var(--accent)]"
                          />
                          <button
                            type="button"
                            onClick={applyCustomModel}
                            className="rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] ring-1 ring-[var(--border-strong)] hover:bg-[var(--bg-elevated-hover)]"
                          >
                            Use
                          </button>
                        </div>
                      </div>
                    </div>,
                    document.body,
                  )}
              </div>
              {/* Compact-mode overflow: permissions, subagents, reasoning effort. */}
              <div className="relative hidden shrink-0 @max-[470px]:block" ref={moreMenuRef}>
                <button
                  id="composer-more-btn"
                  type="button"
                  aria-label="More composer options"
                  aria-haspopup="dialog"
                  aria-expanded={moreMenuOpen}
                  onClick={() => setMoreMenuOpen((v) => !v)}
                  title="Permissions, subagents and reasoning effort"
                  className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
                    moreMenuOpen
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                {moreMenuOpen && (
                  <div
                    role="dialog"
                    aria-label="More composer options"
                    className="absolute right-0 bottom-10 z-[var(--z-popover)] w-[300px] max-w-[calc(100vw-2rem)] space-y-3 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3 shadow-[var(--shadow-popover)] animate-fade-in"
                  >
                    <div>
                      <label
                        htmlFor="composer-more-permissions"
                        className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]"
                      >
                        Permissions
                      </label>
                      <select name="composerbar-composer-more-permissions"
                        id="composer-more-permissions"
                        aria-label="Permissions"
                        disabled={permissionsLocked}
                        value={effectivePermissionMode}
                        onChange={(e) => {
                          void handlePermissionChange(e.target.value as PermissionMode);
                          setMoreMenuOpen(false);
                        }}
                        className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 text-[12px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {(Object.keys(PERMISSION_MODE_LABELS) as PermissionMode[]).map((mode) => (
                          <option key={mode} value={mode}>
                            {getShortPermissionModeLabel(
                              mode,
                              permissionCliKey,
                              settings.cliApprovalBridge !== false,
                            )}
                          </option>
                        ))}
                      </select>
                      <p className="mt-1.5 text-[11px] leading-snug text-[var(--text-secondary)]">
                        {permissionsLocked
                          ? 'Permissions are ignored in Chat mode. Switch to Agent mode to use them.'
                          : getPermissionModeDescription(
                              effectivePermissionMode,
                              permissionCliKey,
                              settings.cliApprovalBridge !== false,
                            )}
                      </p>
                    </div>
                    {!currentIsCli && workspacePath && (
                      <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
                        <div className="min-w-0">
                          <div
                            id="composer-more-subagents-label"
                            className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]"
                          >
                            Subagents
                          </div>
                          <p className="mt-0.5 text-[11px] leading-snug text-[var(--text-secondary)]">
                            Let the model spawn subagents for this thread.
                          </p>
                        </div>
                        <button
                          type="button"
                          id="composer-more-subagents"
                          role="switch"
                          aria-checked={effectiveSubagentsEnabled}
                          aria-labelledby="composer-more-subagents-label"
                          onClick={toggleThreadSubagents}
                          className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                            effectiveSubagentsEnabled
                              ? 'bg-[var(--primary-bg)] shadow-[inset_0_0_0_1px_var(--primary-bg)]'
                              : 'bg-[var(--bg-elevated-hover)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
                          }`}
                        >
                          <span
                            className={`absolute left-0.5 top-1/2 h-4.5 w-4.5 -translate-y-1/2 rounded-full transition-transform ${
                              effectiveSubagentsEnabled
                                ? 'translate-x-[calc(100%+0.25rem)] bg-[var(--primary-fg)]'
                                : 'translate-x-0 bg-[var(--text-muted)]'
                            }`}
                          />
                        </button>
                      </div>
                    )}
                    {effortOptions.length > 0 && (
                      <div className="border-t border-[var(--border-subtle)] pt-3">
                        <label
                          htmlFor="composer-more-effort"
                          className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]"
                        >
                          Reasoning effort{effortSelectionMissing ? ' *' : ''}
                        </label>
                        <select name="composerbar-composer-more-effort"
                          id="composer-more-effort"
                          aria-label={
                            antigravityEffortRequired
                              ? 'Reasoning effort (required)'
                              : 'Reasoning effort'
                          }
                          aria-required={effortSelectionMissing || undefined}
                          value={effortOptions.includes(currentEffort) ? currentEffort : ''}
                          onChange={(e) => {
                            setThreadEffort(e.target.value || undefined);
                            setMoreMenuOpen(false);
                          }}
                          className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 text-[12px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        >
                          {effortSelectionMissing ? (
                            <option value="" disabled>
                              Choose effort…
                            </option>
                          ) : !antigravityEffortRequired ? (
                            <option value="">Default</option>
                          ) : null}
                          {sortEffortLevels(effortOptions).map((level) => (
                            <option key={level} value={level}>
                              {effortLevelLabel(level)}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <p className="text-[11px] leading-snug text-[var(--text-muted)]">
                      Applies to this thread. Change the defaults in Settings → Agent &amp;
                      Behavior.
                    </p>
                  </div>
                )}
              </div>

              {/* Send / Stop buttons — high-contrast primary action */}
              <div className="flex shrink-0 items-center gap-1.5">
                {isRunning && (
                  <button
                    id="stop-stream-btn"
                    type="button"
                    onClick={() => stopStreaming(activeThreadId)}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--text-primary)] text-[var(--bg-canvas)] transition-opacity hover:opacity-90"
                    title="Stop this run and clear queued messages"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                  </button>
                )}
                <button
                  id="send-message-btn"
                  type="button"
                  disabled={!draft.trim() || !canSend || effortSelectionMissing}
                  onClick={handleSubmit}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--text-primary)] text-[var(--bg-canvas)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:bg-[var(--bg-elevated)] disabled:text-[var(--text-muted)] disabled:opacity-100"
                  title={
                    !canSend
                      ? providerChecking
                        ? 'Checking local AI apps…'
                        : providerUnset
                          ? 'Choose a model to send messages'
                          : 'Connect a model to send messages'
                      : isRunning
                        ? 'Queue message (runs after the current turn finishes)'
                        : 'Send message (Enter)'
                  }
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Footer: one quiet status line under the composer — folder & context on the left, hints & Compact on the right. */}
        <div className="mt-1.5 flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-1 text-[11px] text-[var(--text-muted)]">
          <div ref={usagePanelRef} className="relative flex min-w-0 items-center gap-1.5">
            {workspacePath && (
            <button
              type="button"
              id="composer-workspace-chip"
              onClick={() => void selectWorkspaceFolder()}
              title={
                workspacePath
                  ? `Workspace: ${workspacePath} — click to switch folder`
                  : 'No project folder open — file tools are off until you open one. Click to choose a folder.'
              }
              aria-label={
                workspacePath
                  ? `Workspace folder: ${workspaceFolderName}. Click to switch folder.`
                  : 'Open folder — no project folder open. Click to open a folder.'
              }
              className={`inline-flex min-h-7 min-w-0 max-w-[180px] items-center gap-1 rounded-md px-1 py-0.5 transition-colors hover:bg-[var(--bg-elevated)] @max-[620px]:max-w-[118px] ${
                workspacePath
                  ? 'hover:text-[var(--text-secondary)]'
                  : 'text-[var(--accent-text)] hover:text-[var(--accent-text)]'
              }`}
            >
              <FolderOpen
                className="h-3 w-3 shrink-0 text-[var(--accent)]"
                aria-hidden="true"
              />
              <span className="truncate">{workspaceFolderName}</span>
            </button>
            )}
            {!providerUnset && (
              <>
                {workspacePath && (
                  <span aria-hidden="true" className="text-[var(--border-strong)]">
                    ·
                  </span>
                )}
                <button
                  type="button"
                  id="context-meter-btn"
                  onClick={() => setUsagePanelOpen((open) => !open)}
                  aria-expanded={usagePanelOpen}
                  aria-controls={usagePanelOpen ? 'usage-panel' : undefined}
                  className="inline-flex min-h-7 items-center gap-1.5 rounded-md px-1 py-0.5 text-left transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-secondary)]"
                  title="Context window usage — ≥ means reported by the provider, ≈ is a local estimate. Also shows thread token totals and CLI account limits."
                >
                  <span>{contextStats.label}</span>
                  {contextStats.pct !== null && (
                    <span className="h-1 w-14 overflow-hidden rounded-full bg-[var(--border-subtle)]">
                      <span
                        className={`block h-full rounded-full ${
                          contextStats.pct >= 85
                            ? 'bg-[var(--danger)]'
                            : contextStats.pct >= 65
                              ? 'bg-[var(--warning)]'
                              : 'bg-[var(--accent)]'
                        }`}
                        style={{ width: `${contextStats.pct}%` }}
                      />
                    </span>
                  )}
                </button>
              </>
            )}
            {mcpStatus && mcpStatus.total > 0 && (
              <>
                <span
                  aria-hidden="true"
                  className="hidden text-[var(--border-strong)] sm:inline"
                >
                  ·
                </span>
                <span
                  className={`inline-flex shrink-0 items-center gap-1 px-0.5 ${
                    mcpStatus.connected === 0
                      ? 'text-[var(--danger)]'
                      : mcpStatus.errors.length > 0
                        ? 'text-[var(--warning)]'
                        : 'text-[var(--text-muted)]'
                  }`}
                  title={
                    mcpStatus.errors.length > 0
                      ? `MCP: ${mcpStatus.connected}/${mcpStatus.total} connected · ${mcpStatus.tools} tools\n${mcpStatus.errors.join('\n')}`
                      : `MCP: ${mcpStatus.connected}/${mcpStatus.total} connected · ${mcpStatus.tools} tools ready`
                  }
                >
                  <Plug className="h-3 w-3" aria-hidden="true" />
                  MCP {mcpStatus.connected}/{mcpStatus.total}
                </span>
              </>
            )}
            {usagePanelOpen && (
              <UsagePanel
                modelLabel={
                  providerUnset
                    ? 'No model selected'
                    : currentModelLabel || currentProvider.shortName
                }
                isCli={currentIsCli}
                cliTool={currentCliToolKey}
                contextStats={contextStats}
                contextWindowSource={contextWindowResolution.source}
                messages={activeThread?.messages ?? []}
                cliUsage={activeCliUsage}
                usageLoading={activeCliUsageLoading}
                pricing={threadPricing}
                monthlySpend={monthlySpend}
                monthlyBudgetUsd={settings.monthlyBudgetUsd}
                onRefresh={() => {
                  if (currentCliToolKey) void refreshCliUsage(currentCliToolKey);
                }}
                onClose={() => setUsagePanelOpen(false)}
              />
            )}
          </div>
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-1.5 gap-y-0.5">
            {!mentionMatch && unresolvedMentions.length > 0 && (
              <span
                className="truncate font-medium text-[var(--warning)]"
                title={`Not found in this workspace: ${unresolvedMentions.map((m) => `@${m}`).join(', ')}`}
              >
                Not found: {unresolvedMentions.map((m) => `@${m}`).join(', ')}
              </span>
            )}
            <span className="hidden truncate sm:inline">
              @ file or subagent · / for commands
            </span>
            <span
              aria-hidden="true"
              className="hidden text-[var(--border-strong)] sm:inline"
            >
              ·
            </span>
            {redoStack.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => void redoLastUndo()}
                  className="inline-flex min-h-7 items-center rounded-md px-1.5 py-0.5 font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                  title={`Redo: ${redoStack[redoStack.length - 1]?.label ?? 'last undo'}`}
                >
                  Redo
                </button>
                <span aria-hidden="true" className="text-[var(--border-strong)]">
                  ·
                </span>
              </>
            )}
            <button
              type="button"
              disabled={isCompacting || isRunning || !hasMessages}
              onClick={() => void compactActiveThread()}
              className="inline-flex min-h-7 items-center whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:opacity-50"
              title={
                hasMessages
                  ? 'Compact: summarize older turns into a short recap to free context space (/compact). Recent messages are kept as-is.'
                  : 'Nothing to compact yet — send a message first'
              }
            >
              {isCompacting ? 'Compacting…' : 'Compact'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
