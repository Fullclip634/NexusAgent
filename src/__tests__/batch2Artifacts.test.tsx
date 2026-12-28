import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  activeArtifact: null as null | { id: string },
  inspector: {
    mode: 'file',
    path: '/ws/src/index.ts',
    relativePath: 'src/index.ts',
    language: 'typescript',
    originalContent: '',
    modifiedContent: '',
  } as null | { relativePath: string },
  workspacePath: '/ws' as string | null,
  setDrawerTab: vi.fn(),
}));

vi.mock('../store/useAppStore', () => {
  const useAppStore = (selector: (state: typeof mockState) => unknown) =>
    selector(mockState);
  useAppStore.getState = () => mockState;
  useAppStore.setState = vi.fn();
  return { useAppStore };
});

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => path,
}));

import { ArtifactPreview } from '../components/ArtifactPreview';

describe('M4 artifacts empty state links to the open file and Git', () => {
  it('names the open file and links to Git when they are available', () => {
    const html = renderToStaticMarkup(<ArtifactPreview />);
    expect(html).toContain('No artifacts yet');
    expect(html).toContain('Open index.ts');
    expect(html).toContain('View Git changes');
  });
});
