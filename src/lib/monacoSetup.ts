import * as monaco from 'monaco-editor/editor/editor.api';
import 'monaco-editor/basic-languages/monaco.contribution';
import { loader } from '@monaco-editor/react';
import editorWorker from 'monaco-editor/editor/editor.worker?worker';

type MonacoWorkerEnvironment = {
  getWorker: (workerId: string, label: string) => Worker;
};

/**
 * Configures Monaco to run completely offline using bundled local core editor,
 * lightweight basic-language Monarch grammars, and a single local editor worker.
 * No CDN scripts (cdn.jsdelivr.net) and no heavyweight language-server workers
 * are needed for Code / Diff inspection.
 */
(globalThis as typeof globalThis & { MonacoEnvironment: MonacoWorkerEnvironment }).MonacoEnvironment =
  {
    getWorker() {
      return new editorWorker();
    },
  };

loader.config({ monaco });
