import { createOpenCodeFamilyProvider } from './opencodeCli';

/**
 * Kilo Code CLI is an OpenCode fork: `kilo run --format json` emits the same
 * JSONL events, `kilo models --verbose` the same catalog shape, and `-s` /
 * `--variant` / `--auto` mirror OpenCode's session, effort and permission flags.
 */
export const kiloCliProvider = createOpenCodeFamilyProvider({
  id: 'kilo-cli',
  displayName: 'Kilo Code',
  shortName: 'Kilo Code CLI',
  cliKey: 'kilo',
  sessionPrefix: 'cli-kilo',
});
