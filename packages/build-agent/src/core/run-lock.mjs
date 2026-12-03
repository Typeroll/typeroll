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

// macOS answers EEXIST when two processes bind at the same moment.
const inUse = error => ['EADDRINUSE', 'EEXIST'].includes(error.code);
/** Socket names in order: run.sock, r1, r2 … */
const nameOf = number => number === 0 ? 'run.sock' : `r${number}`;
const numberOf = name => name === 'run.sock' ? 0 : /^r[1-9]\d{0,5}$/.test(name) ? Number(name.slice(1)) : -1;
const sockets = async dir => (await fs.readdir(dir)).map(numberOf).filter(number => number >= 0).sort((a, b) => a - b);

/**
 * Try once. A socket whose process is gone is never taken over, because
 * another agent may be taking it over too: the next number is bound instead,
 * which only one process can do. Whoever binds then looks for any other live
 * socket and gives up if there is one. The later of two binds always sees the
 * earlier, so two agents never both hold the lock.
 */
async function claim(dir, server) {
  const alive = async number => answers(path.join(dir, nameOf(number)));
  const before = await sockets(dir);
  for (const number of before) if (await alive(number)) return 'held';
  const mine = before.length ? before.at(-1) + 1 : 0;
  try { await listen(server, path.join(dir, nameOf(mine))); }
  catch (error) { if (inUse(error)) return 'contested'; throw error; }
  const others = (await sockets(dir)).filter(number => number !== mine);
  for (const number of others) if (await alive(number)) { await close(server); return 'contested'; }
  // Only the holder removes what a killed process left.
  for (const number of others) await fs.rm(path.join(dir, nameOf(number)), { force: true });
  return 'mine';
}

const close = server => new Promise(resolve => server.close(resolve));

/** Hold the lock until `release`, or refuse when another agent runs. */
export async function acquireRunLock(dir, { platform = process.platform } = {}) {
  const socket = path.join(dir, 'run.sock');
  // The operating system's limit for a socket path; Node would silently cut it.
  if (platform !== 'win32' && Buffer.byteLength(socket) > 103) throw Error(`The configuration directory path is too long: ${dir}. Set TYPEROLL_BUILD_AGENT_HOME to a shorter one.`);
  await privateDirectory(dir, { platform });
  for (let attempt = 0; attempt < 5; attempt++) {
    const server = net.createServer(connection => connection.destroy());
    let result;
    if (platform === 'win32') {
      // The system removes a named pipe with its process.
      result = await listen(server, await pipeName(dir)).then(() => 'mine', error => { if (inUse(error)) return 'held'; throw error; });
    } else result = await claim(dir, server);
    if (result === 'mine') { server.unref(); return { release: () => close(server) }; }
    if (result === 'held') break;
    // Two agents may both have given up; a random wait lets one through.
    await new Promise(resolve => setTimeout(resolve, 20 + Math.random() * 80));
  }
  throw Error(RUNNING);
}
