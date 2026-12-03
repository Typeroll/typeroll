// One running agent per configuration directory: two would claim with the same
// credential. The lock is a socket, so it disappears with its process.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { privateDirectory } from './credentials.mjs';

const lockAddress = (dir, platform) => platform === 'win32' ? `\\\\.\\pipe\\typeroll-build-agent-${createHash('sha256').update(dir).digest('hex').slice(0, 16)}` : path.join(dir, 'run.sock');

const answers = address => new Promise(resolve => {
  const socket = net.connect(address);
  socket.once('connect', () => { socket.destroy(); resolve(true); });
  socket.once('error', () => resolve(false));
});

const listen = (server, address) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(address, () => { server.removeListener('error', reject); resolve(); });
});

/** Hold the lock until `release`, or refuse when another agent runs. */
export async function acquireRunLock(dir, { platform = process.platform } = {}) {
  const address = lockAddress(dir, platform);
  // The operating system's limit for a socket path; Node would silently cut it.
  if (platform !== 'win32' && Buffer.byteLength(address) > 103) throw Error(`The configuration directory path is too long: ${dir}. Set TYPEROLL_BUILD_AGENT_HOME to a shorter one.`);
  await privateDirectory(dir, { platform });
  const server = net.createServer(socket => socket.destroy());
  try { await listen(server, address); }
  catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    if (await answers(address)) throw Error('The agent is already running on this computer with this sign-in (perhaps as a service).');
    await fs.rm(address, { force: true });
    await listen(server, address);
  }
  server.unref();
  return { release: () => new Promise(resolve => server.close(resolve)) };
}
