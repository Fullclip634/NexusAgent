import { } from 'react-dom';
import { } from '../../lib/providerReadiness';
import { } from '../../lib/base64';
import { } from '../../lib/projectContext';
import { } from '../../lib/cliUsage';
import { } from '../../lib/errors';
import { } from '../../store/useAppStore';
import { } from '../UsagePanel';
import type { ComposerController } from './useComposerController';

export function ComposerSlashMenu({ ctx }: { ctx: ComposerController }) {
  const {
    slashIndex,
    setSlashIndex,
    updateDraft,
    slashSuggestions,
  } = ctx;

  if (!(slashSuggestions.length > 0)) return null;
  return (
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
  );
}
