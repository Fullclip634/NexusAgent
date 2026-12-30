import type {
  ProviderSettingsMap,
} from '../../types';

export function providerEditSignature(providers: ProviderSettingsMap): string {
  return JSON.stringify(providers, (key, value) =>
    key === 'models' || key === 'modelCatalog' || key === 'modelsFetchedAt'
      ? undefined
      : value,
  );
}


export type UpdateUiState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'up-to-date' }
  | { kind: 'available'; version: string; notes?: string; url?: string }
  | { kind: 'downloading'; version: string; percent: number | null }
  | { kind: 'installing'; version: string }
  | { kind: 'restarting'; version: string }
  | { kind: 'error'; phase: 'check' | 'install'; message: string };

export function getUpdateSummary(state: UpdateUiState, tauri: boolean): string {
  switch (state.kind) {
    case 'checking':
      return 'Checking for updates…';
    case 'up-to-date':
      return `You are up to date (v${__APP_VERSION__}).`;
    case 'available':
      return `Update available: v${state.version}`;
    case 'downloading':
      return state.percent === null
        ? 'Downloading update…'
        : `Downloading update… ${state.percent}%`;
    case 'installing':
      return 'Installing update… NexusAgent will restart when it finishes.';
    case 'restarting':
      return 'Update installed. Restarting…';
    case 'error':
      return state.message;
    default:
      return tauri
        ? 'Check for a new version; updates download, install, and restart in-app.'
        : 'Check GitHub Releases for updates';
  }
}

export function getUpdateButtonLabel(state: UpdateUiState): string {
  switch (state.kind) {
    case 'checking':
      return 'Checking…';
    case 'downloading':
      return 'Downloading…';
    case 'installing':
      return 'Installing…';
    case 'restarting':
      return 'Restarting…';
    case 'error':
      return 'Try again';
    default:
      return 'Check for updates';
  }
}

/** Renders inline `code` spans in permission descriptions as styled <code>. */
export function renderInlineCode(text: string) {
  return text.split(/(`[^`]+`)/g).map((part, index) =>
    part.startsWith('`') && part.endsWith('`') && part.length > 2 ? (
      <code
        key={index}
        className="rounded-md bg-[var(--bg-elevated)] px-1 py-0.5 font-mono text-[11px] text-[var(--text-primary)]"
      >
        {part.slice(1, -1)}
      </code>
    ) : (
      <span key={index}>{part}</span>
    ),
  );
}
