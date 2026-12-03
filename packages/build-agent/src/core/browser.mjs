import { spawn } from 'node:child_process';

/** The command that opens `url` in the system browser, without a shell. */
export function browserCommand(url, platform = process.platform) {
  if (!/^https?:\/\//.test(url)) throw new TypeError('Only http(s) URLs are opened');
  if (platform === 'darwin') return ['open', [url]];
  if (platform === 'win32') return ['rundll32', ['url.dll,FileProtocolHandler', url]];
  return ['xdg-open', [url]];
}

export function openSystemBrowser(url) {
  const [binary, args] = browserCommand(url);
  return new Promise(resolve => {
    const child = spawn(binary, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.once('error', () => resolve(false));
    child.once('spawn', () => { child.unref(); resolve(true); });
  });
}
