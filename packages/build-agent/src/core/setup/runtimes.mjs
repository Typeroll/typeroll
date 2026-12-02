// Downloads and commands for the runtimes the setup assistant can install.
// Every download is pinned by version and SHA-256 here, verified while it
// streams, and written only below the app's own data directory.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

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

/** Where the app keeps a runtime it manages: only below its own data directory. */
export function managedPaths(dataDir) {
  const root = path.join(dataDir, 'runtime');
  return { root, downloads: path.join(root, 'downloads'), lima: path.join(root, 'lima'), limaHome: path.join(root, 'lima-home'), podman: path.join(root, 'podman'), bin: path.join(root, 'bin') };
}

export const LIMA_INSTANCE = 'typeroll';

/**
 * The app-managed macOS runtime: Lima's own VM (Apple Virtualization, vz)
 * under the person's account, with Docker inside. No administrator rights:
 * everything lives in the app's data directory, including LIMA_HOME, so it
 * never touches ~/.lima, /usr/local or other system paths.
 */
export function limaCommands(dataDir, { cpus = 4, memoryGiB = 6, diskGiB = 60 } = {}) {
  const paths = managedPaths(dataDir), limactl = path.join(paths.lima, 'bin', 'limactl');
  const env = { LIMA_HOME: paths.limaHome };
  return {
    env, limactl,
    extract: ['/usr/bin/tar', ['-xzf', path.join(paths.downloads, 'lima.tar.gz'), '-C', paths.lima]],
    create: [limactl, ['create', '--tty=false', `--name=${LIMA_INSTANCE}`, '--vm-type=vz', `--cpus=${cpus}`, `--memory=${memoryGiB}`, `--disk=${diskGiB}`, 'template:docker-rootful']],
    start: [limactl, ['start', '--tty=false', LIMA_INSTANCE]],
    status: [limactl, ['list', '--json', LIMA_INSTANCE]],
    stop: [limactl, ['stop', LIMA_INSTANCE]],
    remove: [limactl, ['delete', '--force', LIMA_INSTANCE]],
  };
}

/**
 * A `docker` on the agent's own PATH that runs the Docker CLI inside the
 * managed VM. Only the agent puts this directory first on its PATH; the VM's
 * Docker socket is not exposed to the rest of the computer.
 */
export function limaDockerWrapper(dataDir) {
  const { limactl, env } = limaCommands(dataDir);
  return `#!/bin/sh\n# Generated by the Typeroll Build Agent: Docker inside its own Lima VM.\nexport LIMA_HOME=${JSON.stringify(env.LIMA_HOME)}\nexec ${JSON.stringify(limactl)} shell --workdir / ${LIMA_INSTANCE} sudo docker "$@"\n`;
}

/** Per-user Podman on Windows: the pinned remote client in the app's data dir and a WSL machine. No installer, no administrator. */
export function windowsPodmanCommands(dataDir) {
  const paths = managedPaths(dataDir), podman = path.join(paths.podman, 'podman.exe');
  return {
    podman,
    extract: ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath '${path.join(paths.downloads, 'podman.zip')}' -DestinationPath '${paths.podman}' -Force`]],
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
export function linuxInstallCommand(manager) {
  const packages = LINUX_PODMAN_PACKAGES[manager];
  if (!packages) return null;
  if (manager === 'apt') return ['apt-get', ['install', '-y', ...packages]];
  if (manager === 'dnf') return ['dnf', ['install', '-y', ...packages]];
  if (manager === 'zypper') return ['zypper', ['--non-interactive', 'install', ...packages]];
  return ['pacman', ['-S', '--needed', '--noconfirm', ...packages]];
}
/** Subordinate ids for rootless Podman, for the person running the agent. */
export const subordinateIdsCommand = user => ['usermod', ['--add-subuids', '100000-165535', '--add-subgids', '100000-165535', user]];

/** Show a command exactly as it runs, quoted for a POSIX shell (or PowerShell-friendly on Windows). */
export function displayCommand([binary, args], { sudo = false } = {}) {
  const quote = value => /^[A-Za-z0-9_./:=@%+,-]+$/.test(value) ? value : `'${String(value).replace(/'/g, "'\\''")}'`;
  return [...(sudo ? ['sudo'] : []), binary, ...args].map(quote).join(' ');
}

/** Run a privileged Linux command through polkit's graphical prompt; only ever after the person clicks. */
export const pkexec = ([binary, args]) => ['pkexec', [binary, ...args]];
