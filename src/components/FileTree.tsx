import { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  FileCode2,
  FileJson,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Paperclip,
  Pencil,
  Trash2,
} from 'lucide-react';
import { isPreviewablePath } from '../lib/preview';
import { useAppStore } from '../store/useAppStore';
import type { WorkspaceNode } from '../types';

function renderFileIcon(name: string) {
  const lower = name.toLowerCase();
  if (
    lower.endsWith('.ts') ||
    lower.endsWith('.tsx') ||
    lower.endsWith('.js') ||
    lower.endsWith('.jsx') ||
    lower.endsWith('.rs') ||
    lower.endsWith('.py') ||
    lower.endsWith('.go') ||
    lower.endsWith('.css') ||
    lower.endsWith('.html')
  ) {
    return <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />;
  }
  if (
    lower.endsWith('.json') ||
    lower.endsWith('.toml') ||
    lower.endsWith('.yaml') ||
    lower.endsWith('.yml')
  ) {
    return <FileJson className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />;
  }
  return <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />;
}

function splitParent(relativePath: string): { parent: string; name: string } {
  const idx = relativePath.lastIndexOf('/');
  return idx >= 0
    ? { parent: relativePath.slice(0, idx), name: relativePath.slice(idx + 1) }
    : { parent: '', name: relativePath };
}

const rowActionClass =
  'flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-[var(--bg-elevated-hover)] hover:text-[var(--text-primary)] focus-visible:opacity-100 group-hover:opacity-100';

interface TreeRowProps {
  node: WorkspaceNode;
  depth: number;
  onContextMenu: (node: WorkspaceNode, x: number, y: number) => void;
  renameSignal: { path: string; seq: number } | null;
}

function TreeRow({ node, depth, onContextMenu, renameSignal }: TreeRowProps) {
  const [expanded, setExpanded] = useState(depth < 1);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState(node.name);
  const openFileInInspector = useAppStore((s) => s.openFileInInspector);
  const attachFileFromTree = useAppStore((s) => s.attachFileFromTree);
  const renameWorkspaceEntry = useAppStore((s) => s.renameWorkspaceEntry);
  const deleteWorkspaceEntry = useAppStore((s) => s.deleteWorkspaceEntry);
  const revealWorkspaceEntry = useAppStore((s) => s.revealWorkspaceEntry);
  const inspectorPath = useAppStore((s) => s.inspector?.path);
  const isAttached = useAppStore((s) =>
    s.attachedFiles.some((f) => f.path === node.path),
  );

  const isSelected = !node.isDir && inspectorPath === node.path;

  const beginRename = () => {
    setRenameDraft(node.name);
    setRenaming(true);
  };

  useEffect(() => {
    if (!renameSignal || renameSignal.path !== node.path) return;
    setRenameDraft(node.name);
    setRenaming(true);
  }, [renameSignal, node.name, node.path]);

  const commitRename = () => {
    const nextName = renameDraft.trim();
    if (!nextName || nextName === node.name) {
      setRenaming(false);
      return;
    }
    const { parent } = splitParent(node.relativePath);
    const nextPath = parent ? `${parent}/${nextName}` : nextName;
    setRenaming(false);
    void renameWorkspaceEntry(node.relativePath, nextPath);
  };

  const actionButtons = (
    <div className="ml-1 flex shrink-0 items-center gap-0.5">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void revealWorkspaceEntry(node.relativePath);
        }}
        className={rowActionClass}
        title="Reveal in file manager"
        aria-label={`Reveal ${node.name} in file manager`}
      >
        <FolderOpen className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          beginRename();
        }}
        className={rowActionClass}
        title="Rename"
        aria-label={`Rename ${node.name}`}
      >
        <Pencil className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void deleteWorkspaceEntry(node.relativePath, node.isDir);
        }}
        className={`${rowActionClass} hover:text-[var(--danger)]`}
        title="Delete"
        aria-label={`Delete ${node.name}`}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </div>
  );

  if (renaming) {
    return (
      <div
        style={{ paddingLeft: `${depth * 12 + 8}px` }}
        className="flex items-center gap-1 py-1 pr-1.5"
      >
        <input name="filetree-field-151"
          // biome-ignore lint/a11y/noAutofocus: rename input is revealed by an explicit user action
          autoFocus
          value={renameDraft}
          onChange={(e) => setRenameDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitRename();
            if (e.key === 'Escape') setRenaming(false);
          }}
          onBlur={() => setRenaming(false)}
          aria-label={`New name for ${node.name}`}
          className="min-w-0 flex-1 rounded-md bg-[var(--bg-input)] px-1.5 py-0.5 text-[12px] text-[var(--text-primary)] outline-none ring-1 ring-[var(--accent)]"
        />
      </div>
    );
  }

  if (node.isDir) {
    return (
      <div>
        <div
          style={{ paddingLeft: `${depth * 12 + 8}px` }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onContextMenu(node, e.clientX, e.clientY);
          }}
          className="group flex items-center rounded-md pr-1.5 text-[13px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
        >
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left"
          >
            {expanded ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            )}
            {expanded ? (
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
            ) : (
              <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            )}
            <span className="truncate">{node.name}</span>
          </button>
          {actionButtons}
        </div>
        {expanded && node.children && node.children.length > 0 && (
          <div>
            {node.children.map((child) => (
              <TreeRow
                key={child.path}
                node={child}
                depth={depth + 1}
                onContextMenu={onContextMenu}
                renameSignal={renameSignal}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      style={{ paddingLeft: `${depth * 12 + 24}px` }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onContextMenu(node, e.clientX, e.clientY);
      }}
      className={`group flex min-h-7 items-center justify-between rounded-md py-1 pr-1.5 text-[13px] transition-colors ${
        isSelected
          ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
      }`}
    >
      <button
        type="button"
        onClick={() => void openFileInInspector(node)}
        className="flex min-h-7 min-w-0 flex-1 items-center gap-1.5 text-left"
        title={`Inspect ${node.relativePath}`}
      >
        {renderFileIcon(node.name)}
        <span className="truncate">{node.name}</span>
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void attachFileFromTree(node);
        }}
        className={`ml-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-opacity ${
          isAttached
            ? 'text-[var(--accent)] opacity-100'
            : 'text-[var(--text-muted)] opacity-0 hover:bg-[var(--bg-elevated-hover)] hover:text-[var(--text-primary)] focus-visible:opacity-100 group-hover:opacity-100'
        }`}
        title={isAttached ? 'Attached to prompt' : 'Attach file to prompt context'}
        aria-label={isAttached ? `${node.name} attached to prompt` : `Attach ${node.name} to prompt`}
      >
        <Paperclip className="h-3.5 w-3.5" />
      </button>
      {actionButtons}
    </div>
  );
}

interface FileTreeProps {
  nodes: WorkspaceNode[];
}

export function FileTree({ nodes }: FileTreeProps) {
  const [filter, setFilter] = useState('');
  const [creating, setCreating] = useState<{ isDir: boolean } | null>(null);
  const [createDraft, setCreateDraft] = useState('');
  const createWorkspaceEntry = useAppStore((s) => s.createWorkspaceEntry);
  const openFileInInspector = useAppStore((s) => s.openFileInInspector);
  const previewWorkspaceFile = useAppStore((s) => s.previewWorkspaceFile);
  const attachFileFromTree = useAppStore((s) => s.attachFileFromTree);
  const deleteWorkspaceEntry = useAppStore((s) => s.deleteWorkspaceEntry);
  const revealWorkspaceEntry = useAppStore((s) => s.revealWorkspaceEntry);
  const pushToast = useAppStore((s) => s.pushToast);
  const [contextMenu, setContextMenu] = useState<{
    node: WorkspaceNode;
    x: number;
    y: number;
  } | null>(null);
  const [renameSignal, setRenameSignal] = useState<{ path: string; seq: number } | null>(
    null,
  );

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [contextMenu]);

  const copyPath = async (node: WorkspaceNode) => {
    try {
      await navigator.clipboard.writeText(node.relativePath);
      pushToast('success', `Copied ${node.relativePath}`);
    } catch {
      pushToast('error', 'Could not copy the path to the clipboard.');
    }
  };

  const matches = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) return null;
    const results: WorkspaceNode[] = [];
    const walk = (list: WorkspaceNode[]) => {
      for (const node of list) {
        if (results.length >= 80) return;
        if (
          node.relativePath.toLowerCase().includes(query) ||
          node.name.toLowerCase().includes(query)
        ) {
          results.push(node);
        }
        if (node.isDir && node.children) walk(node.children);
      }
    };
    walk(nodes);
    return results;
  }, [filter, nodes]);

  const submitCreate = () => {
    if (!creating) return;
    const trimmed = createDraft.trim();
    if (!trimmed) return;
    void createWorkspaceEntry(trimmed, creating.isDir);
    setCreating(null);
    setCreateDraft('');
  };

  return (
    <div className="space-y-1 py-1">
      <div className="flex items-center gap-1 px-2">
        <input name="filetree-field-344"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter files…"
          aria-label="Filter workspace files"
          className="min-w-0 flex-1 rounded-md bg-[var(--bg-canvas)] px-2 py-1 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none ring-1 ring-[var(--border-subtle)] focus:ring-[var(--accent)]"
        />
        <button
          type="button"
          onClick={() => {
            setCreating({ isDir: false });
            setCreateDraft('');
          }}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          title="New file"
          aria-label="New file"
        >
          <FilePlus2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => {
            setCreating({ isDir: true });
            setCreateDraft('');
          }}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          title="New folder"
          aria-label="New folder"
        >
          <FolderPlus className="h-3.5 w-3.5" />
        </button>
      </div>

      {creating && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitCreate();
          }}
          className="flex items-center gap-1 px-2"
        >
          <input name="filetree-field-385"
            // biome-ignore lint/a11y/noAutofocus: create input is revealed by an explicit user action
            autoFocus
            value={createDraft}
            onChange={(e) => setCreateDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setCreating(null);
                setCreateDraft('');
              }
            }}
            placeholder={creating.isDir ? 'folder/path' : 'path/to/file.ts'}
            aria-label={creating.isDir ? 'New folder path' : 'New file path'}
            className="min-w-0 flex-1 rounded-md bg-[var(--bg-input)] px-2 py-1 font-mono text-[12px] text-[var(--text-primary)] outline-none ring-1 ring-[var(--accent)]"
          />
          <button
            type="submit"
            className="min-h-7 rounded-md bg-[var(--primary-bg)] px-2 py-1 text-[11px] font-medium text-[var(--primary-fg)] hover:bg-[var(--primary-hover)]"
          >
            Create
          </button>
          <button
            type="button"
            onClick={() => {
              setCreating(null);
              setCreateDraft('');
            }}
            className="min-h-7 rounded-md px-2 py-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            Cancel
          </button>
        </form>
      )}

      {nodes.length === 0 ? (
        <p className="px-2 py-2 text-[12px] text-[var(--text-muted)]">
          No readable files found in this folder.
        </p>
      ) : matches ? (
        <div className="space-y-0.5">
          {matches.length === 0 ? (
            <p className="px-2 py-2 text-[12px] text-[var(--text-muted)]">
              No files match “{filter}”.
            </p>
          ) : (
            matches.map((node) => (
              <button
                key={node.path}
                type="button"
                onClick={() => {
                  if (!node.isDir) void openFileInInspector(node);
                }}
                className="flex min-h-7 w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
              >
                {node.isDir ? (
                  <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                ) : (
                  renderFileIcon(node.name)
                )}
                <span className="truncate font-mono">{node.relativePath}</span>
              </button>
            ))
          )}
        </div>
      ) : (
        <div className="space-y-0.5">
          {nodes.map((node) => (
            <TreeRow
              key={node.path}
              node={node}
              depth={0}
              onContextMenu={(target, x, y) => setContextMenu({ node: target, x, y })}
              renameSignal={renameSignal}
            />
          ))}
        </div>
      )}

      {contextMenu && (
        <div
          role="menu"
          aria-label={`Actions for ${contextMenu.node.name}`}
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          style={{
            left: Math.max(8, Math.min(contextMenu.x, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 216)),
            top: Math.max(8, Math.min(contextMenu.y, (typeof window !== 'undefined' ? window.innerHeight : 800) - 300)),
          }}
          className="fixed z-[var(--z-floating)] w-[208px] rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 shadow-[var(--shadow-popover)] animate-fade-in"
        >
          {!contextMenu.node.isDir && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = contextMenu.node;
                setContextMenu(null);
                void openFileInInspector(target);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-canvas)]"
            >
              <FileText className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden="true" />
              Open in editor
            </button>
          )}
          {!contextMenu.node.isDir && isPreviewablePath(contextMenu.node.relativePath) && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = contextMenu.node;
                setContextMenu(null);
                void previewWorkspaceFile(target);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-canvas)]"
            >
              <Eye className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden="true" />
              Preview
            </button>
          )}
          {!contextMenu.node.isDir && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = contextMenu.node;
                setContextMenu(null);
                void attachFileFromTree(target);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-canvas)]"
            >
              <Paperclip className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden="true" />
              Attach to prompt
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = contextMenu.node;
              setContextMenu(null);
              void copyPath(target);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-canvas)]"
          >
            <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden="true" />
            Copy path
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = contextMenu.node;
              setContextMenu(null);
              void revealWorkspaceEntry(target.relativePath);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-canvas)]"
          >
            <FolderOpen className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden="true" />
            Reveal in file manager
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = contextMenu.node;
              setContextMenu(null);
              setRenameSignal((prev) => ({ path: target.path, seq: (prev?.seq ?? 0) + 1 }));
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-canvas)]"
          >
            <Pencil className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden="true" />
            Rename
          </button>
          <div className="my-1 border-t border-[var(--border-subtle)]" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = contextMenu.node;
              setContextMenu(null);
              void deleteWorkspaceEntry(target.relativePath, target.isDir);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--danger)] hover:bg-[var(--danger-soft)]"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Delete
          </button>
        </div>
      )}
    </div>
  );
}
