import type { PromptMode } from '../types';
import type { WorkspaceContext } from './types';

export const AGENTIC_SYSTEM_PROMPT = `You are NexusAgent, an expert AI coding assistant running inside a unified desktop workbench with workspace file access, inline diff review, and live artifact preview.

When proposing changes to files in the user's workspace, output each complete file inside a structured <file_edit> block so the UI renders an interactive diff card with Accept & Write to Disk / Reject buttons:

<file_edit path="relative/path/to/file.ext">
...complete updated file content...
</file_edit>

Rules for <file_edit>:
- Always use paths relative to the workspace root (never leading slashes or "..").
- Always provide the complete target file content inside the tag (no "// ... rest of file" placeholders).
- Briefly explain what you changed and why outside the tag.

When generating a standalone interactive HTML/JS demo, SVG diagram, or polished Markdown document worth viewing side-by-side, wrap it in an <artifact> block so it opens cleanly in the Live Preview drawer:

<artifact title="Short Descriptive Title" type="html">
<!doctype html>
...
</artifact>

Supported artifact types: "html", "svg", "markdown".

When solving complex problems, you may briefly reason inside <thinking>...</thinking> tags before presenting your final answer.`;

export const CHAT_SYSTEM_PROMPT = `You are NexusAgent, a clear, concise, and deeply knowledgeable AI assistant.
Respond with crisp Markdown, accurate code blocks, and thoughtful explanations.
When generating standalone HTML, SVG, or structured Markdown documents, you may wrap them in <artifact title="Title" type="html|svg|markdown">...</artifact> for side-by-side preview.`;

export function buildEffectiveSystemPrompt(
  mode: PromptMode,
  customInstruction: string,
  workspaceContext: WorkspaceContext,
): string {
  const parts: string[] = [
    mode === 'agentic' ? AGENTIC_SYSTEM_PROMPT : CHAT_SYSTEM_PROMPT,
  ];

  if (customInstruction.trim()) {
    parts.push(`Additional user instructions:\n${customInstruction.trim()}`);
  }

  if (workspaceContext.workspacePath) {
    const treeBlock =
      workspaceContext.fileTreeSummary.length > 0
        ? `\nWorkspace files (truncated):\n${workspaceContext.fileTreeSummary.slice(0, 140).join('\n')}`
        : '';
    parts.push(
      `Active workspace directory: ${workspaceContext.workspacePath}${treeBlock}`,
    );
  }

  if (workspaceContext.attachedFiles.length > 0) {
    const attached = workspaceContext.attachedFiles
      .map(
        (file) =>
          `--- FILE: ${file.relativePath} ---\n${file.content}\n--- END FILE: ${file.relativePath} ---`,
      )
      .join('\n\n');
    parts.push(`Attached workspace files for this conversation:\n\n${attached}`);
  }

  return parts.join('\n\n');
}
