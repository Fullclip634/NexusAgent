import { useEffect } from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { CenterPane } from './components/CenterPane';
import { LeftSidebar } from './components/LeftSidebar';
import { RightDrawer } from './components/RightDrawer';
import { SettingsModal } from './components/SettingsModal';
import { ApprovalModal } from './components/ApprovalModal';
import { TitleBar } from './components/TitleBar';
import { ToastStack } from './components/ToastStack';
import { useAppStore } from './store/useAppStore';

export function App() {
  const hydrate = useAppStore((s) => s.hydrate);
  const isSidebarOpen = useAppStore((s) => s.isSidebarOpen);
  const isDrawerOpen = useAppStore((s) => s.isDrawerOpen);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <TitleBar />

      <div className="min-h-0 flex-1">
        <PanelGroup direction="horizontal" autoSaveId="nexus-agent-layout">
          {isSidebarOpen && (
            <>
              <Panel
                id="sidebar-panel"
                order={1}
                defaultSize={20}
                minSize={15}
                maxSize={34}
              >
                <LeftSidebar />
              </Panel>
              <PanelResizeHandle className="panel-resize-handle" />
            </>
          )}

          <Panel id="center-panel" order={2} minSize={32}>
            <CenterPane />
          </Panel>

          {isDrawerOpen && (
            <>
              <PanelResizeHandle className="panel-resize-handle" />
              <Panel
                id="drawer-panel"
                order={3}
                defaultSize={34}
                minSize={22}
                maxSize={52}
              >
                <RightDrawer />
              </Panel>
            </>
          )}
        </PanelGroup>
      </div>

      <SettingsModal />
      <ApprovalModal />
      <ToastStack />
    </div>
  );
}

export default App;
