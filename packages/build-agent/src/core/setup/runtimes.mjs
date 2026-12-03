// Downloads and commands for the runtimes the setup assistant can install.
// Every download is pinned by version and SHA-256 here, verified while it
// streams, and written only below the app's own data directory.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { shellQuote } from '../shell.mjs';

/**
 * Pinned downloads. Update a pin by changing version, URL, size and sha256
 * together, from the project's published SHA256SUMS / release digests.
 * Lima 2.3.0 (2026-11-06) and Podman 6.2.1 (2026-11-24).
 */
export const PINNED = {
  'lima-darwin-arm64': { name: 'Lima 2.3.0', version: '2.3.0', size: 50_317_981,
    url: 'https://github.com/lima-vm/lima/releases/download/v2.3.0/lima-2.3.0-Darwin-arm64.tar.gz',
    sha256: 'b7af444bd8f91d3c307477e562f2cf3bd7595d62b9429185e4fa841563578cfc' },
  'lima-darwin-x64': { name: 'Lima 2.3.0', version: '2.3.0', size: 37_793_345,
    url: 'https://github.com/lima-vm/lima/releases/download/v2.3.0/lima-2.3.0-Darwin-x86_64.tar.gz',
    sha256: 'd58bc7d6b8158d638720d8c8fdb17eb58527dfead6a29a5b60f48a35ee4a65a6' },
  'podman-win32-x64': { name: 'Podman 6.2.1 (remote client)', version: '6.2.1', size: 32_765_491,
    url: 'https://github.com/containers/podman/releases/download/v6.2.1/podman-remote-release-windows_amd64.zip',
    sha256: 'a42468966997bade4e161b8a5aac96f757f4f88e5d5aa8a4ccaa4e3c089bd55d' },
  'podman-win32-arm64': { name: 'Podman 6.2.1 (remote client)', version: '6.2.1', size: 29_875_401,
    url: 'https://github.com/containers/podman/releases/download/v6.2.1/podman-remote-release-windows_arm64.zip',
    sha256: '56fc19da947fbc62deaaf55ff09acb8607c017ee068f2cee879122a5d02bd15d' },
};

export const pinFor = (kind, platform, arch) => PINNED[`${kind}-${platform}-${arch}`] ?? null;

/**
 * Download a pinned file to `destination`, hashing while it streams. Nothing
 * is kept unless the size and SHA-256 match the pin. Reports progress and
 * stops on `signal`.
 */
export async function downloadVerified(pin, destination, { fetchImpl = fetch, onProgress = () => {}, signal, disk = fs } = {}) {
  if (!/^[a-f0-9]{64}$/.test(pin?.sha256 ?? '') || !/^https:\/\//.test(pin?.url ?? '')) throw Error('Download is not pinned');
  await disk.mkdir(path.dirname(destination), { recursive: true });
  const partial = `${destination}.partial`;
  const response = await fetchImpl(pin.url, { redirect: 'follow', signal });
  if (!response.ok || !response.body) throw Error(`Download failed (HTTP ${response.status})`);
  const hash = createHash('sha256'), handle = await disk.open(partial, 'w', 0o600);
  let received = 0;
  try {
    for await (const chunk of response.body) {
      received += chunk.length;
      if (received > pin.size) throw Error('Download is larger than the pinned file');
      hash.update(chunk); await handle.write(chunk);
      onProgress({ received, total: pin.size });
    }
  } catch (error) { await handle.close(); await disk.rm(partial, { force: true }); throw error; }
  await handle.close();
  const digest = hash.digest('hex');
  if (received !== pin.size || digest !== pin.sha256) {
    await disk.rm(partial, { force: true });
    throw Error(`Checksum mismatch for ${pin.name}: expected ${pin.sha256}, got ${digest}. Nothing was installed.`);
  }
  await disk.rename(partial, destination);
  return { path: destination, sha256: digest, size: received };
}

/** macOS's limit for a Unix socket path, and what Lima adds below LIMA_HOME for its longest one. */
const SOCKET_PATH_MAX = 104;

/**
 * Lima keeps sockets in LIMA_HOME, and macOS refuses a socket path of 104
 * bytes or more. The app's data directory is too deep for that, so the VM then
 * lives in a short hidden folder in the person's home, one per data directory.
 */
export function limaHomeFor(dataDir, home = os.homedir()) {
  const inside = path.join(dataDir, 'runtime', 'lima-home');
  if (Buffer.byteLength(path.join(inside, LIMA_INSTANCE, 'ssh.sock.1234567890123456')) < SOCKET_PATH_MAX) return inside;
  return path.join(home, '.typeroll-agent', createHash('sha256').update(dataDir).digest('hex').slice(0, 8));
}

/** Where the app keeps a runtime it manages: below its own data directory, except LIMA_HOME (see limaHomeFor). */
export function managedPaths(dataDir) {
  const root = path.join(dataDir, 'runtime');
  return { root, downloads: path.join(root, 'downloads'), lima: path.join(root, 'lima'), limaHome: limaHomeFor(dataDir), podman: path.join(root, 'podman'), bin: path.join(root, 'bin') };
}

export const LIMA_INSTANCE = 'typeroll';

/** The host as seen from the Lima VM (host.lima.internal, user-mode networking): it forwards to the Mac's own loopback services. */
export const LIMA_HOST_ADDRESS = '192.168.5.2';

/**
 * Lima forwards every port a guest process listens on to the Mac's
 * 127.0.0.1, and the docker template also forwards the Docker socket. The
 * agent needs none of that (it runs Docker with `limactl shell`), so every
 * forward is replaced by rules that ignore all guest ports.
 */
export const LIMA_PORT_FORWARDS = [
  { guestIP: '0.0.0.0', guestIPMustBeZero: false, guestPortRange: [1, 65535], proto: 'any', ignore: true },
  { guestIP: '127.0.0.1', guestPortRange: [1, 65535], proto: 'any', ignore: true },
];

/**
 * Runs in the VM as root at every boot and after every Docker start: rejects
 * traffic from containers to the Mac (192.168.5.2 reaches the Mac's loopback
 * services), except name lookups: that address is also the VM's resolver, and
 * Lima may redirect port 53 to another port, so the original port counts.
 * DOCKER-USER is the chain Docker leaves to the administrator.
 */
export const LIMA_HOST_BLOCK_SCRIPT = `#!/bin/sh
set -eu
mkdir -p /etc/typeroll-build-agent /etc/systemd/system/docker.service.d
cat > /etc/typeroll-build-agent/block-host.sh <<'SCRIPT'
#!/bin/sh
iptables -N DOCKER-USER 2>/dev/null || true
iptables -C DOCKER-USER -d ${LIMA_HOST_ADDRESS}/32 -j REJECT 2>/dev/null || iptables -I DOCKER-USER -d ${LIMA_HOST_ADDRESS}/32 -j REJECT
for proto in udp tcp; do
  while iptables -D DOCKER-USER -d ${LIMA_HOST_ADDRESS}/32 -p "$proto" -m conntrack --ctorigdstport 53 -j RETURN 2>/dev/null; do :; done
  iptables -I DOCKER-USER -d ${LIMA_HOST_ADDRESS}/32 -p "$proto" -m conntrack --ctorigdstport 53 -j RETURN
done
SCRIPT
chmod 0755 /etc/typeroll-build-agent/block-host.sh
printf '[Service]\\nExecStartPost=/etc/typeroll-build-agent/block-host.sh\\n' > /etc/systemd/system/docker.service.d/typeroll-block-host.conf
systemctl daemon-reload
/etc/typeroll-build-agent/block-host.sh
`;

/** Lima's --set expression: no port or socket forwards, and the host block provisioned. */
export const limaTemplateEdits = () => `.portForwards = ${JSON.stringify(LIMA_PORT_FORWARDS)} | .provision += [{"mode": "system", "script": ${JSON.stringify(LIMA_HOST_BLOCK_SCRIPT)}}]`;

/**
 * The app-managed macOS runtime: Lima's own VM (Apple Virtualization, vz)
 * under the person's account, with Docker inside. No administrator rights:
 * everything lives in the app's data directory and limaHomeFor, so it
 * never touches ~/.lima, /usr/local or other system paths. The VM mounts no
 * host folder (--mount-none), forwards no port or socket to the Mac, and its
 * containers cannot reach the Mac beyond name lookups (see LIMA_HOST_BLOCK_SCRIPT).
 */
export function limaCommands(dataDir, { cpus = 4, memoryGiB = 6, diskGiB = 60 } = {}) {
  const paths = managedPaths(dataDir), limactl = path.join(paths.lima, 'bin', 'limactl');
  const env = { LIMA_HOME: paths.limaHome };
  return {
    env, limactl,
    extract: ['/usr/bin/tar', ['-xzf', path.join(paths.downloads, 'lima.tar.gz'), '-C', paths.lima]],
    create: [limactl, ['create', '--tty=false', `--name=${LIMA_INSTANCE}`, '--vm-type=vz', `--cpus=${cpus}`, `--memory=${memoryGiB}`, `--disk=${diskGiB}`, '--mount-none', `--set=${limaTemplateEdits()}`, 'template:docker-rootful']],
    start: [limactl, ['start', '--tty=false', LIMA_INSTANCE]],
    status: [limactl, ['list', '--json', LIMA_INSTANCE]],
    stop: [limactl, ['stop', LIMA_INSTANCE]],
    remove: [limactl, ['delete', '--force', LIMA_INSTANCE]],
  };
}

/** Copies a file the agent needs at container start (the seccomp profile) into the managed VM, from stdin. */
export const limaInstallCommand = (limactl, target) => [limactl, ['shell', '--workdir', '/', LIMA_INSTANCE, 'sudo', 'install', '-D', '-m', '0644', '/dev/stdin', target]];

/**
 * A `docker` on the agent's own PATH that runs the Docker CLI inside the
 * managed VM over `limactl shell` (SSH to the VM). No Docker socket or port
 * is forwarded to the Mac; anyone who can run commands as this user can
 * still reach the VM through limactl, as with any per-user VM.
 */
export function limaDockerWrapper(dataDir) {
  const { limactl, env } = limaCommands(dataDir);
  return `#!/bin/sh\n# Generated by the Typeroll Build Agent: Docker inside its own Lima VM.\nLIMA_HOME=${shellQuote(env.LIMA_HOME)}\nexport LIMA_HOME\nexec ${shellQuote(limactl)} shell --workdir / ${LIMA_INSTANCE} sudo docker "$@"\n`;
}

/**
 * Per-user Podman on Windows: the pinned remote client in the app's data dir and a WSL machine. No installer, no administrator.
 * The archive and destination travel to PowerShell as environment variables,
 * never inside the command text, so a path with quotes cannot change what runs.
 */
export function windowsPodmanCommands(dataDir) {
  const paths = managedPaths(dataDir), podman = path.join(paths.podman, 'podman.exe');
  return {
    podman,
    extract: ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Expand-Archive -LiteralPath $env:TYPEROLL_ARCHIVE -DestinationPath $env:TYPEROLL_DESTINATION -Force']],
    extractEnv: { TYPEROLL_ARCHIVE: path.join(paths.downloads, 'podman.zip'), TYPEROLL_DESTINATION: paths.podman },
    create: [podman, ['machine', 'init', '--rootful', '--now', LIMA_INSTANCE]],
    start: [podman, ['machine', 'start', LIMA_INSTANCE]],
    env: { CONTAINER_CONNECTION: `${LIMA_INSTANCE}-root` },
  };
}

/** The exact command that enables WSL 2, run elevated only after the person clicks (UAC asks then). */
export const WSL_INSTALL_COMMAND = 'wsl.exe --install --no-distribution';
export function elevatedWslInstall() {
  return ['powershell.exe', ['-NoProfile', '-Command', "Start-Process -FilePath wsl.exe -ArgumentList '--install','--no-distribution' -Verb RunAs -Wait"]];
}

/** Distribution packages for rootless Podman. */
export const LINUX_PODMAN_PACKAGES = {
  apt: ['podman', 'uidmap', 'slirp4netns', 'passt'], dnf: ['podman', 'passt'], zypper: ['podman', 'passt'], pacman: ['podman', 'passt'],
};
/** Where each privileged tool lives; pkexec runs it by absolute path, never through PATH. */
export const LINUX_TOOLS = { 'apt-get': '/usr/bin/apt-get', dnf: '/usr/bin/dnf', zypper: '/usr/bin/zypper', pacman: '/usr/bin/pacman', usermod: '/usr/sbin/usermod' };
export const PKEXEC = '/usr/bin/pkexec';

/**
 * The commands that install rootless Podman, in order (apt refreshes its
 * package lists first). Each is [tool, args] with the tool's plain name, as
 * shown to the person; pkexec() resolves it to its absolute path.
 * @returns {Array<[string, string[]]> | null}
 */
export function linuxInstallCommands(manager) {
  const packages = LINUX_PODMAN_PACKAGES[manager];
  if (!packages) return null;
  if (manager === 'apt') return [['apt-get', ['update']], ['apt-get', ['install', '-y', ...packages]]];
  if (manager === 'dnf') return [['dnf', ['install', '-y', ...packages]]];
  if (manager === 'zypper') return [['zypper', ['--non-interactive', 'install', ...packages]]];
  return [['pacman', ['-S', '--needed', '--noconfirm', ...packages]]];
}

/** Subordinate id ranges Podman needs per user (the shadow-utils default). */
export const SUBORDINATE_COUNT = 65536;
export const SUBORDINATE_FIRST = 100000;

/**
 * The first range of `count` ids at or above SUBORDINATE_FIRST that overlaps
 * no range already in /etc/subuid or /etc/subgid (`owner:start:count` lines).
 */
export function nextFreeSubordinateRange(content, count = SUBORDINATE_COUNT) {
  const used = String(content ?? '').split('\n').map(line => line.trim().split(':')).filter(parts => parts.length === 3)
    .map(([, start, size]) => [Number(start), Number(size)]).filter(([start, size]) => Number.isSafeInteger(start) && Number.isSafeInteger(size) && start >= 0 && size > 0)
    .sort((a, b) => a[0] - b[0]);
  let start = SUBORDINATE_FIRST;
  for (const [from, size] of used) {
    if (from + size <= start) continue;
    if (from >= start + count) break;
    // The next block in the usual layout (100000, 165536, 231072, …) after the range in the way.
    start = SUBORDINATE_FIRST + Math.ceil((from + size - SUBORDINATE_FIRST) / SUBORDINATE_COUNT) * SUBORDINATE_COUNT;
  }
  return { start, end: start + count - 1 };
}

/** Subordinate ids for rootless Podman, for the person running the agent, in the next free ranges of each file. */
export function subordinateIdsCommand(user, { subuid = '', subgid = '' } = {}) {
  const uids = nextFreeSubordinateRange(subuid), gids = nextFreeSubordinateRange(subgid);
  return ['usermod', ['--add-subuids', `${uids.start}-${uids.end}`, '--add-subgids', `${gids.start}-${gids.end}`, user]];
}

/** Show a command exactly as it runs, quoted for a POSIX shell. */
export function displayCommand([binary, args], { sudo = false } = {}) {
  return [...(sudo ? ['sudo'] : []), binary, ...args].map(shellQuote).join(' ');
}
/** Several commands as one line, each run only if the one before it succeeded. */
export const displayCommands = (commands, options) => commands.map(command => displayCommand(command, options)).join(' && ');

/**
 * Run privileged Linux commands through polkit's graphical prompt; only ever
 * after the person clicks. pkexec and each tool are absolute paths. Several
 * commands run in one prompt through /bin/sh with a fixed script: every word
 * is a constant from this file or a validated user name, quoted.
 * @param {Array<[string, string[]]>} commands
 */
export function pkexec(commands) {
  const resolved = commands.map(([tool, args]) => {
    const binary = LINUX_TOOLS[tool];
    if (!binary) throw TypeError(`No privileged tool ${tool}`);
    return [binary, args];
  });
  if (resolved.length === 1) return [PKEXEC, [resolved[0][0], ...resolved[0][1]]];
  return [PKEXEC, ['/bin/sh', '-c', resolved.map(([binary, args]) => [binary, ...args].map(shellQuote).join(' ')).join(' && ')]];
}

/** A Linux account name usermod accepts; anything else is never put in a command. */
export const validLinuxUser = user => typeof user === 'string' && /^[a-z_][a-z0-9_-]{0,31}\$?$/i.test(user);
