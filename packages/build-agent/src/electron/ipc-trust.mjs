// Which IPC calls the main process answers. Only the app's own window, its
// top frame showing the bundled renderer page, may call the agent; a frame
// that navigated elsewhere, a subframe or another web contents never can.
// No Electron import, so this is testable in plain Node.
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/**
 * @param {{ sender?: { id: number }, senderFrame?: { url: string, parent: unknown } | null }} event
 * @param {{ webContentsId: number | undefined, rendererFile: string }} expected
 */
export function trustedSender(event, { webContentsId, rendererFile }) {
  const frame = event?.senderFrame;
  if (!frame || frame.parent || webContentsId === undefined || event.sender?.id !== webContentsId) return false;
  let url;
  try { url = new URL(frame.url); } catch { return false; }
  if (url.protocol !== 'file:' || url.search || url.hash) return false;
  try { return path.resolve(fileURLToPath(url)) === path.resolve(rendererFile); } catch { return false; }
}

/** Wrap each handler so an untrusted sender gets an error and the handler never runs. */
export function guardHandlers(handlers, expected) {
  return Object.fromEntries(Object.entries(handlers).map(([channel, handler]) => [channel, (event, ...args) => {
    if (!trustedSender(event, expected())) throw Error(`Refused ${channel} from an untrusted frame`);
    return handler(event, ...args);
  }]));
}
