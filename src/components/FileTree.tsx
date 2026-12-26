import { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  Paperclip,
} from 'lucide-react';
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
  if (lower.endsWith('.json') || lower.endsWith('.toml') || lower.endsWith('.yaml') || lower.endsWith('.yml')) {
    return <FileJson className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />;
  }
  return <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />;
}

interface TreeRowProps {
  node: WorkspaceNode;
  depth: number;
}

function TreeRow({ node, depth }: TreeRowProps) {
  const [expanded, setExpanded] = useState(depth < 1);
  const openFileInInspector = useAppStore((s) => s.openFileInInspector);
  const attachFileFromTree = useAppStore((s) => s.attachFileFromTree);
  const inspectorPath = useAppStore((s) => s.inspector?.path);
  const isAttached = useAppStore((s) =>
    s.attachedFiles.some((f) => f.path === node.path),
  );

  const isSelected = !node.isDir && inspectorPath === node.path;

  if (node.isDir) {
    return (
      <div>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{ paddingLeft: `${depth * 12 + 8}px` }}
          className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-[12.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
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
        {expanded && node.children && node.children.length > 0 && (
          <div>
            {node.children.map((child) => (
              <TreeRow key={child.path} node={child} depth={depth + 1} />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      style={{ paddingLeft: `${depth * 12 + 24}px` }}
      className={`group flex items-center justify-between rounded-md py-1 pr-1.5 text-[12.5px] transition-colors ${
        isSelected
          ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
      }`}
    >
      <button
        type="button"
        onClick={() => void openFileInInspector(node)}
        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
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
        className={`ml-1 flex h-5 w-5 shrink-0 items-center justify-center rounded transition-opacity ${
          isAttached
            ? 'text-[var(--accent)] opacity-100'
            : 'text-[var(--text-muted)] opacity-0 hover:bg-[var(--bg-elevated-hover)] hover:text-[var(--text-primary)] focus-visible:opacity-100 group-hover:opacity-100'
        }`}
        title={isAttached ? 'Attached to prompt' : 'Attach file to prompt context'}
      >
        <Paperclip className="h-3 w-3" />
      </button>
    </div>
  );
}

interface FileTreeProps {
  nodes: WorkspaceNode[];
}

export function FileTree({ nodes }: FileTreeProps) {
  if (nodes.length === 0) {
    return (
      <p className="px-2 py-2 text-[12px] text-[var(--text-muted)]">
        No readable files found in this folder.
      </p>
    );
  }

  return (
    <div className="space-y-0.5 py-1">
      {nodes.map((node) => (
        <TreeRow key={node.path} node={node} depth={0} />
      ))}
    </div>
  );
}
