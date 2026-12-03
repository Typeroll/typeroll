// One running agent per configuration directory: two would claim with the same
// credential. The lock is a socket, so it disappears with its process.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { privateDirectory } from './credentials.mjs';

/** A Windows pipe has no folder to protect it, so its name is a random value kept in the private one. */
export async function pipeName(dir) {
  const file = path.join(dir, 'run-pipe');
  await fs.writeFile(file, randomBytes(16).toString('hex'), { flag: 'wx', mode: 0o600 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  const id = await fs.readFile(file, 'utf8');
  if (!/^[a-f0-9]{32}$/.test(id)) throw Error(`The file ${file} is damaged. Delete it and start the agent again.`);
  return `\\\\.\\pipe\\typeroll-build-agent-${id}`;
}

const RUNNING = 'The agent is already running on this computer with this sign-in (perhaps as a service).';

/** Whether a process holds the lock. Only a refusal means that none does. */
const answers = address => new Promise((resolve, reject) => {
  const socket = net.connect(address);
  socket.once('connect', () => { socket.destroy(); resolve(true); });
  socket.once('error', error => ['ECONNREFUSED', 'ENOENT'].includes(error.code) ? resolve(false) : reject(error));
});

const listen = (server, address) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(address, () => { server.removeListener('error', reject); resolve(); });
});

/**
 * Take over a socket whose process is gone. Another agent may do the same at
 * the same time, so the file is moved aside first and checked again: if it has
 * become that agent's own socket, it is put back.
 */
async function replaceStale(server, address) {
  const aside = path.join(path.dirname(address), `s${randomBytes(3).toString('hex')}`);
  await fs.rename(address, aside).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (await answers(aside)) {
    await fs.link(aside, address).catch(error => { if (error.code !== 'EEXIST') throw error; });
    await fs.rm(aside, { force: true });
    throw Error(RUNNING);
  }
  await fs.rm(aside, { force: true });
  await listen(server, address).catch(error => { throw error.code === 'EADDRINUSE' ? Error(RUNNING) : error; });
}

/** Hold the lock until `release`, or refuse when another agent runs. */
export async function acquireRunLock(dir, { platform = process.platform } = {}) {
  const socket = path.join(dir, 'run.sock');
  // The operating system's limit for a socket path; Node would silently cut it.
  if (platform !== 'win32' && Buffer.byteLength(socket) > 103) throw Error(`The configuration directory path is too long: ${dir}. Set TYPEROLL_BUILD_AGENT_HOME to a shorter one.`);
  await privateDirectory(dir, { platform });
  const address = platform === 'win32' ? await pipeName(dir) : socket;
  const server = net.createServer(socket => socket.destroy());
  try { await listen(server, address); }
  catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    if (platform === 'win32' || await answers(address)) throw Error(RUNNING);
    await replaceStale(server, address);
  }
  server.unref();
  return { release: () => new Promise(resolve => server.close(resolve)) };
}
