import { Check } from 'lucide-react';

interface DiagnosticsSectionProps {
  report: string;
  copied: boolean;
  onCopy: () => void;
}

/**
 * Settings → Diagnostics: the copyable health report built by
 * buildDiagnosticsReport (app/runtime version, connections without keys,
 * local AI apps, recent errors). Presentational; the parent owns the report
 * and the clipboard action.
 */
export function DiagnosticsSection({ report, copied, onCopy }: DiagnosticsSectionProps) {
  return (
              <div className="space-y-4">
                <div>
                  <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                    Diagnostics
                  </h3>
                  <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                    App version, runtime, connections, local AI apps and recent errors.
                    API keys are never included — copy this when reporting a problem.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    id="diagnostics-copy-btn"
                    onClick={() => onCopy()}
                    className="inline-flex min-h-7 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)]"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    {copied ? 'Copied' : 'Copy diagnostics'}
                  </button>
                  <span
                    role="status"
                    aria-live="polite"
                    className="text-[11px] text-[var(--text-muted)]"
                  >
                    {copied ? 'Copied to clipboard.' : ''}
                  </span>
                </div>
                <pre
                  id="diagnostics-report"
                  // Scrollable region: must be reachable by keyboard so it can
                  // be scrolled without a pointer (axe scrollable-region-focusable).
                  // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable read-only region has to be focusable for keyboard scrolling
                  tabIndex={0}
                  role="region"
                  aria-label="Diagnostics report"
                  className="max-h-[440px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                >
                  {report}
                </pre>
              </div>
  );
}
