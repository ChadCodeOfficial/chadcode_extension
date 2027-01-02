// Opens a file in the app the system uses for it.
const OPENERS: Partial<Record<NodeJS.Platform, string>> = { darwin: 'open', win32: 'explorer.exe' };

/** `path` is absolute, so it can't be read as an option. */
export function openInApp(path: string): void {
  const opener = OPENERS[process.platform] ?? 'xdg-open';
  Bun.spawn([opener, path], { stdio: ['ignore', 'ignore', 'ignore'] }).unref();
}
