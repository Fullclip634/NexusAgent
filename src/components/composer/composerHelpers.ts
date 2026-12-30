import { } from 'react-dom';
import { } from '../../lib/providerReadiness';
import { } from '../../lib/base64';
import { } from '../../lib/projectContext';
import { } from '../../lib/cliUsage';
import { } from '../../lib/errors';
import { } from '../../store/useAppStore';
import { } from '../UsagePanel';
import type {
  QueuedMessage,
  WorkspaceNode,
} from '../../types';

export const COMPOSER_MIN_HEIGHT = 42;
export const COMPOSER_MAX_HEIGHT = 180;
export const EMPTY_QUEUE: QueuedMessage[] = [];

export function flattenFiles(nodes: WorkspaceNode[]): WorkspaceNode[] {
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

export type AttachmentPreview =
  | { kind: 'image'; name: string; src: string }
  | { kind: 'text'; name: string; content: string };
