import { } from 'react-dom';
import {
  Bot,
} from 'lucide-react';
import { } from '../../lib/providerReadiness';
import { } from '../../lib/base64';
import { } from '../../lib/projectContext';
import { } from '../../lib/cliUsage';
import { } from '../../lib/errors';
import { } from '../../store/useAppStore';
import { } from '../UsagePanel';
import type { ComposerController } from './useComposerController';

export function ComposerMentionMenu({ ctx }: { ctx: ComposerController }) {
  const {
    mentionIndex,
    setMentionIndex,
    mentionSuggestions,
    applyMention,
  } = ctx;

  if (!(mentionSuggestions.length > 0)) return null;
  return (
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
  );
}
