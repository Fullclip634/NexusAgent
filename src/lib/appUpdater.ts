import { relaunch } from '@tauri-apps/plugin-process';
import { check } from '@tauri-apps/plugin-updater';
import { isTauriRuntime } from './tauriBridge';
import { computeUpdateProgress, type UpdateProgress } from './updateCheck';

export type UpdateInstallStage = 'downloading' | 'installing' | 'restarting';

export interface UpdateInstallEvent extends UpdateProgress {
  stage: UpdateInstallStage;
}

export interface AppUpdateInfo {
  version: string;
  currentVersion: string;
  date?: string;
  body?: string;
}

export interface AppUpdateHandle {
  info: AppUpdateInfo;
  /**
   * Downloads the signed update package, verifies its signature, installs it,
   * and restarts the app. On Windows the NSIS installer exits and relaunches
   * the app itself; macOS and Linux relaunch explicitly after installation.
   */
  downloadAndInstall(onEvent: (event: UpdateInstallEvent) => void): Promise<void>;
  /** Releases the pending update handle when the user cancels or re-checks. */
  close(): Promise<void>;
}

/**
 * Checks the configured updater endpoint (the latest GitHub release's
 * `latest.json`) for a newer signed version. Returns `null` when the app is
 * already up to date.
 */
export async function checkForAppUpdate(): Promise<AppUpdateHandle | null> {
  if (!isTauriRuntime()) {
    throw new Error('In-app updates require the NexusAgent desktop app.');
  }
  const update = await check();
  if (!update) return null;

  return {
    info: {
      version: update.version,
      currentVersion: update.currentVersion,
      date: update.date,
      body: update.body,
    },
    async downloadAndInstall(onEvent) {
      let downloaded = 0;
      let total: number | null = null;
      const emit = (stage: UpdateInstallStage) => {
        onEvent({ stage, ...computeUpdateProgress(downloaded, total) });
      };
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? null;
          emit('downloading');
        } else if (event.event === 'Progress') {
          downloaded += event.data.chunkLength;
          emit('downloading');
        } else {
          emit('installing');
        }
      });
      emit('restarting');
      await relaunch();
    },
    async close() {
      await update.close();
    },
  };
}
