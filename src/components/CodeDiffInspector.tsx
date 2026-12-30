import '../lib/monacoSetup';
import { useEffect, useRef, useState } from 'react';
import Editor, { DiffEditor, type DiffOnMount, type OnMount } from '@monaco-editor/react';
import { Check, Code2, Columns2, Eye, FileCode2, Save, X } from 'lucide-react';
import { artifactTypeForPath } from '../lib/preview';
import { useAppStore } from '../store/useAppStore';
import type { ArtifactItem } from '../types';
import { ArtifactPreviewBody } from './ArtifactPreview';

export function CodeDiffInspector() {
  const inspector = useAppStore((s) => s.inspector);
  const editorTabs = useAppStore((s) => s.editorTabs);
  const switchEditorTab = useAppStore((s) => s.switchEditorTab);
  const closeEditorTab = useAppStore((s) => s.closeEditorTab);
  const isCliDiff = useAppStore((s) =>
    inspector?.messageId
      ? s.threads.some((t) =>
          t.messages.some(
            (m) =>
              m.id === inspector.messageId &&
              m.detectedFiles?.some(
                (f) => f.relativePath === inspector.relativePath,
              ),
          ),
        )
      : false,
  );
  const theme = useAppStore((s) => s.settings.theme);
  const updateInspectorModified = useAppStore((s) => s.updateInspectorModified);
  const saveInspectorFile = useAppStore((s) => s.saveInspectorFile);
  const acceptFileEdit = useAppStore((s) => s.acceptFileEdit);
  const rejectFileEdit = useAppStore((s) => s.rejectFileEdit);
  const [sideBySide, setSideBySide] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const diffSubRef = useRef<{ dispose: () => void } | null>(null);
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);

  useEffect(() => {
    return () => {
      diffSubRef.current?.dispose();
    };
  }, []);

  // Reset to source whenever another file opens so preview never sticks.
  // biome-ignore lint/correctness/useExhaustiveDependencies: path change is the trigger
  useEffect(() => {
    setShowPreview(false);
  }, [inspector?.relativePath]);

  const revealLine = () => {
    const line = inspector?.revealLine;
    const editor = editorRef.current;
    if (!line || !editor || inspector?.mode !== 'file') return;
    const target = Math.max(1, line);
    editor.revealLineInCenter(target);
    editor.setPosition({ lineNumber: target, column: 1 });
    editor.focus();
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: reveal when the requested line changes
  useEffect(() => {
    revealLine();
  }, [inspector?.revealLine, inspector?.relativePath]);

  const handleDiffMount: DiffOnMount = (editor) => {
    diffSubRef.current?.dispose();
    const modified = editor.getModifiedEditor();
    diffSubRef.current = modified.onDidChangeModelContent(() => {
      updateInspectorModified(modified.getValue());
    });
  };

  if (!inspector) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center">
        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--text-muted)]">
          <FileCode2 className="h-4 w-4" />
        </div>
        <h3 className="text-[14px] font-medium text-[var(--text-primary)]">
          Code &amp; Diff
        </h3>
        <p className="mt-1.5 max-w-[260px] text-[12px] leading-relaxed text-[var(--text-muted)]">
          Click any file in the workspace tree, or{' '}
          <span className="text-[var(--text-secondary)]">View Diff</span> on a
          file change, to open it here.
        </p>
      </div>
    );
  }

  const monacoTheme = theme === 'dark' ? 'vs-dark' : 'vs';
  const previewType = artifactTypeForPath(inspector.relativePath);
  const previewArtifact: ArtifactItem | null = previewType
    ? {
        id: `inspector:${inspector.relativePath}`,
        title: inspector.relativePath,
        type: previewType,
        content: inspector.modifiedContent,
        messageId: inspector.messageId ?? '',
        createdAt: 0,
      }
    : null;
  const previewing = showPreview && previewArtifact !== null;

  const tabs = [...editorTabs, inspector];

  return (
    <div className="flex h-full min-h-0 flex-col">
      {tabs.length > 1 && (
        <div
          role="tablist"
          aria-label="Open files"
          className="flex shrink-0 items-end gap-0.5 overflow-x-auto border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 pt-1"
        >
          {tabs.map((tab) => {
            const active = tab.relativePath === inspector.relativePath;
            const name = tab.relativePath.split('/').pop() ?? tab.relativePath;
            return (
              <div
                key={tab.relativePath}
                className={`group flex max-w-[180px] shrink-0 items-center gap-1 rounded-t-md border border-b-0 px-2 py-1 text-[12px] ${
                  active
                    ? 'border-[var(--border-subtle)] bg-[var(--bg-drawer)] text-[var(--text-primary)]'
                    : 'border-transparent text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-secondary)]'
                }`}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  title={tab.relativePath}
                  onClick={() => switchEditorTab(tab.relativePath)}
                  className="flex min-w-0 items-center gap-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <span className="truncate font-mono">{name}</span>
                  {tab.isDirty && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]"
                      title="Unsaved changes"
                      aria-label="Unsaved changes"
                    />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void closeEditorTab(tab.relativePath)}
                  title={`Close ${name}`}
                  aria-label={`Close ${name}`}
                  className="flex h-4 w-4 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
        <div className="min-w-0">
          <div className="truncate font-mono text-[12px] font-medium text-[var(--text-primary)]">
            {inspector.relativePath}
          </div>
          <div className="text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
            {inspector.mode === 'diff'
              ? (inspector.diffLabel ?? 'Diff Review')
              : inspector.language}
            {inspector.isDirty ? ' · modified' : ''}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {previewArtifact && (
            <div className="flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
              <button
                type="button"
                aria-pressed={!previewing}
                onClick={() => setShowPreview(false)}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors ${
                  !previewing
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                }`}
              >
                <Code2 className="h-3 w-3" />
                Code
              </button>
              <button
                type="button"
                aria-pressed={previewing}
                onClick={() => setShowPreview(true)}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors ${
                  previewing
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                }`}
              >
                <Eye className="h-3 w-3" />
                Preview
              </button>
            </div>
          )}
          {!previewing && inspector.mode === 'diff' && (
            <button
              type="button"
              aria-pressed={sideBySide}
              onClick={() => setSideBySide((v) => !v)}
              title={sideBySide ? 'Switch to inline diff view' : 'Switch to side-by-side diff view'}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                sideBySide
                  ? 'border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Columns2 className="h-3 w-3" />
              Side by side
            </button>
          )}
          {!previewing && inspector.mode === 'diff' && inspector.messageId && inspector.editId ? (
            <>
              {inspector.editStatus === 'accepted' ? (
                <span className="text-[11px] font-medium text-[var(--success)]">
                  {isCliDiff ? 'Kept' : 'Applied'}
                </span>
              ) : inspector.editStatus === 'rejected' ? (
                <span className="text-[11px] font-medium text-[var(--danger)]">
                  {isCliDiff ? 'Undone' : 'Rejected'}
                </span>
              ) : null}
              <button
                type="button"
                disabled={
                  ((inspector.editStatus === 'accepted' ||
                    inspector.editStatus === 'rejected') &&
                    !inspector.isDirty)
                }
                onClick={() =>
                  void acceptFileEdit(
                    inspector.messageId!,
                    inspector.editId!,
                    inspector.relativePath,
                    inspector.modifiedContent,
                  )
                }
                className="inline-flex items-center gap-1 rounded-md bg-[var(--primary-bg)] px-2.5 py-1 text-[12px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)] disabled:opacity-50"
              >
                <Check className="h-3 w-3" />
                {isCliDiff ? 'Keep' : 'Apply'}
              </button>
              <button
                type="button"
                disabled={
                  inspector.editStatus !== undefined &&
                  inspector.editStatus !== 'pending'
                }
                onClick={() =>
                  void rejectFileEdit(inspector.messageId!, inspector.editId!)
                }
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--danger)]/40 hover:text-[var(--danger)] disabled:opacity-45"
              >
                <X className="h-3 w-3" />
                {isCliDiff ? 'Undo file' : 'Reject'}
              </button>
            </>
          ) : !previewing && inspector.mode === 'file' ? (
            <button
              type="button"
              disabled={!inspector.isDirty}
              onClick={() => void saveInspectorFile()}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated-hover)] disabled:opacity-45"
            >
              <Save className="h-3 w-3" />
              Save
            </button>
          ) : null}
        </div>
      </div>

      <div className="min-h-0 flex-1">
        {previewing && previewArtifact ? (
          <ArtifactPreviewBody artifact={previewArtifact} />
        ) : inspector.mode === 'diff' ? (
          <DiffEditor
            height="100%"
            language={inspector.language}
            original={inspector.originalContent}
            modified={inspector.modifiedContent}
            originalModelPath={`nexus-diff-original://file/${inspector.relativePath}`}
            modifiedModelPath={`nexus-diff-modified://file/${inspector.relativePath}`}
            theme={monacoTheme}
            onMount={handleDiffMount}
            options={{
              readOnly: false,
              originalEditable: false,
              renderSideBySide: sideBySide,
              wordWrap: 'off',
              diffWordWrap: 'off',
              minimap: { enabled: false },
              fontSize: 12.5,
              lineHeight: 20,
              fontFamily: '"JetBrains Mono", ui-monospace, monospace',
              scrollBeyondLastLine: false,
              automaticLayout: true,
            }}
          />
        ) : (
          <Editor
            height="100%"
            path={`nexus-file://file/${inspector.path.replace(/\\/g, '/')}`}
            language={inspector.language}
            value={inspector.modifiedContent}
            theme={monacoTheme}
            onMount={(editor) => {
              editorRef.current = editor;
              revealLine();
            }}
            onChange={(value) => updateInspectorModified(value ?? '')}
            options={{
              minimap: { enabled: false },
              fontSize: 12.5,
              lineHeight: 20,
              fontFamily: '"JetBrains Mono", ui-monospace, monospace',
              scrollBeyondLastLine: false,
              automaticLayout: true,
              tabSize: 2,
            }}
          />
        )}
      </div>
    </div>
  );
}
