// What this computer has for running build containers, and what the person
// may change. Pure apart from the injected `run` and `exists`: every command
// is non-interactive (no sudo prompt, no UAC, no password), so detection can
// run at any time without asking anything.

const ok = result => result?.code === 0;
const text = result => String(result?.stdout ?? '');
/** wsl.exe writes UTF-16LE; read either encoding. */
export const decodeWindowsOutput = value => String(value ?? '').replace(/\u0000/g, '').replace(/\r/g, '');
const version = value => /(\d+\.\d+\.\d+)/.exec(String(value ?? ''))?.[1];
const json = value => { try { return JSON.parse(value); } catch { return null; } };
/** Some CLIs print one JSON object per line instead of an array. */
export const jsonLines = value => { const whole = json(value); if (whole !== null) return Array.isArray(whole) ? whole : [whole]; return String(value ?? '').split('\n').map(line => json(line.trim())).filter(Boolean); };

/** Package manager and install command family for a Linux distribution's /etc/os-release. */
export function linuxDistribution(osRelease) {
  const fields = Object.fromEntries(String(osRelease ?? '').split('\n').map(line => /^([A-Z_]+)=(.*)$/.exec(line.trim())).filter(Boolean).map(([, key, value]) => [key, value.replace(/^"|"$/g, '')]));
  const ids = [fields.ID, ...(fields.ID_LIKE ?? '').split(/\s+/)].filter(Boolean).map(id => id.toLowerCase());
  const manager = ids.some(id => ['debian', 'ubuntu'].includes(id)) ? 'apt' : ids.some(id => ['fedora', 'rhel', 'centos', 'rocky', 'almalinux'].includes(id)) ? 'dnf'
    : ids.some(id => id.startsWith('opensuse') || ['suse', 'sles'].includes(id)) ? 'zypper' : ids.some(id => ['arch', 'manjaro', 'endeavouros'].includes(id)) ? 'pacman' : null;
  return { id: fields.ID ?? null, name: fields.PRETTY_NAME ?? fields.NAME ?? null, package_manager: manager };
}

/** Whether `user` has subordinate ids in /etc/subuid or /etc/subgid (by name or uid). */
export const hasSubordinateIds = (content, user, uid) => String(content ?? '').split('\n').some(line => { const [owner, , count] = line.trim().split(':'); return (owner === user || owner === String(uid)) && Number(count) > 0; });

/**
 * @param {{ platform?: string, arch?: string, user?: string, uid?: number, home?: string,
 *   run: (binary: string, args: string[]) => Promise<{ code: number | null, stdout?: string, stderr?: string }>,
 *   exists: (path: string) => Promise<boolean>, readFile: (path: string) => Promise<string | null>, managed?: { installed: boolean, running: boolean, kind: string } | null }} input
 */
export async function detectEnvironment({ platform = process.platform, arch = process.arch, user, uid, home, run, exists, readFile, managed = null }) {
  const engines = [];
  const add = engine => { engines.push({ installed: true, running: false, ...engine }); };

  // The docker CLI, whichever engine answers it, and its context.
  const dockerCli = await run('docker', ['--version']);
  const dockerInfo = ok(dockerCli) ? await run('docker', ['info', '--format', '{{json .}}']) : null;
  const dockerContext = ok(dockerCli) ? text(await run('docker', ['context', 'show'])).trim() || null : null;
  const dockerRunning = ok(dockerInfo);
  const dockerServer = dockerRunning ? json(text(dockerInfo)) : null;
  const podmanCli = await run('podman', ['--version']);

  if (platform === 'darwin') {
    const groups = text(await run('id', ['-Gn'])).split(/\s+/);
    const admin = { is_admin: groups.includes('admin'), can_elevate: groups.includes('admin'), how: 'member of the macOS admin group' };
    if (await exists('/Applications/Docker.app')) add({ name: 'docker-desktop', label: 'Docker Desktop', running: dockerRunning && /desktop/.test(dockerContext ?? 'default'), start: ['open', ['-a', 'Docker']] });
    if (await exists('/Applications/OrbStack.app') || ok(await run('orb', ['version']))) {
      const status = await run('orb', ['status']);
      add({ name: 'orbstack', label: 'OrbStack', running: /running/i.test(text(status)), start: ['orb', ['start']] });
    }
    const colima = await run('colima', ['version']);
    if (ok(colima)) {
      const status = await run('colima', ['status']);
      add({ name: 'colima', label: 'Colima', version: version(text(colima)), running: ok(status), start: ['colima', ['start', '--vm-type', 'vz']] });
    }
    if (await exists('/Applications/Rancher Desktop.app')) add({ name: 'rancher-desktop', label: 'Rancher Desktop', running: dockerRunning && /rancher/i.test(dockerContext ?? ''), start: ['open', ['-a', 'Rancher Desktop']] });
    if (ok(podmanCli)) {
      const machines = jsonLines(text(await run('podman', ['machine', 'list', '--format', 'json'])));
      add({ name: 'podman', label: 'Podman', version: version(text(podmanCli)), running: machines.some(machine => machine.Running === true), machines: machines.map(machine => machine.Name),
        start: machines.length ? ['podman', ['machine', 'start']] : null, needs_machine: !machines.length });
    }
    return { platform, arch, admin, engines, docker: { cli: ok(dockerCli), running: dockerRunning, context: dockerContext, server_version: dockerServer?.ServerVersion ?? null }, managed };
  }

  if (platform === 'win32') {
    const groups = decodeWindowsOutput(text(await run('whoami', ['/groups'])));
    // The Administrators SID is listed for every member; it is enabled only in an elevated session.
    const adminLine = groups.split('\n').find(line => line.includes('S-1-5-32-544')) ?? '';
    const admin = { is_admin: Boolean(adminLine), elevated: Boolean(adminLine) && !/deny only/i.test(adminLine), can_elevate: Boolean(adminLine), how: 'member of Administrators (S-1-5-32-544)' };
    const status = await run('wsl', ['--status']);
    const statusText = decodeWindowsOutput(text(status) + (status?.stderr ?? ''));
    const systemInfo = decodeWindowsOutput(text(await run('systeminfo', [])));
    const virtualization = /A hypervisor has been detected/i.test(systemInfo) ? 'enabled'
      : /Virtualization Enabled In Firmware:\s*Yes/i.test(systemInfo) ? 'enabled' : /Virtualization Enabled In Firmware:\s*No/i.test(systemInfo) ? 'disabled_in_firmware' : 'unknown';
    const wsl = { installed: ok(status), default_version: Number(/Default Version:\s*(\d)/i.exec(statusText)?.[1] ?? (ok(status) ? 2 : 0)) || null, virtualization };
    if (await exists('C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe')) add({ name: 'docker-desktop', label: 'Docker Desktop', running: dockerRunning, start: ['cmd', ['/c', 'start', '', 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe']] });
    if (ok(podmanCli)) {
      const machines = jsonLines(text(await run('podman', ['machine', 'list', '--format', 'json'])));
      add({ name: 'podman', label: 'Podman', version: version(text(podmanCli)), running: machines.some(machine => machine.Running === true), machines: machines.map(machine => machine.Name),
        start: machines.length ? ['podman', ['machine', 'start']] : null, needs_machine: !machines.length });
    }
    return { platform, arch, admin, engines, wsl, docker: { cli: ok(dockerCli), running: dockerRunning, context: dockerContext, server_version: dockerServer?.ServerVersion ?? null }, managed };
  }

  // Linux.
  const groups = text(await run('id', ['-Gn'])).split(/\s+/).filter(Boolean);
  const passwordless = ok(await run('sudo', ['-n', 'true']));
  const sudoGroup = groups.find(group => ['sudo', 'wheel', 'admin'].includes(group)) ?? null;
  const admin = { is_admin: passwordless || Boolean(sudoGroup), passwordless_sudo: passwordless, can_elevate: passwordless || Boolean(sudoGroup), pkexec: ok(await run('/usr/bin/pkexec', ['--version'])),
    how: passwordless ? 'sudo without a password' : sudoGroup ? `member of ${sudoGroup}` : 'no sudo rights' };
  const distribution = linuxDistribution(await readFile('/etc/os-release'));
  const docker_group = groups.includes('docker');
  if (ok(dockerCli) || await exists('/var/run/docker.sock')) add({ name: 'dockerd', label: 'Docker Engine', version: version(text(dockerCli)), running: dockerRunning, root_equivalent_group: docker_group });
  const subuidFile = await readFile('/etc/subuid'), subgidFile = await readFile('/etc/subgid');
  const subuid = hasSubordinateIds(subuidFile, user, uid), subgid = hasSubordinateIds(subgidFile, user, uid);
  const newuidmap = ok(await run('newuidmap', ['--help'])) || await exists('/usr/bin/newuidmap');
  let podmanRootless = null;
  if (ok(podmanCli)) {
    const info = json(text(await run('podman', ['info', '--format', 'json'])));
    podmanRootless = info?.host?.security?.rootless ?? null;
    add({ name: 'podman', label: 'Podman', version: version(text(podmanCli)), running: Boolean(info), rootless: podmanRootless });
  }
  return { platform, arch, admin, engines, distribution, docker: { cli: ok(dockerCli), running: dockerRunning, context: dockerContext, docker_group, server_version: dockerServer?.ServerVersion ?? null },
    // The files themselves pick the next free subordinate ranges (setup/runtimes.mjs).
    rootless: { subuid, subgid, newuidmap, ready: subuid && subgid && newuidmap, files: { subuid: subuidFile ?? '', subgid: subgidFile ?? '' } }, home, user, managed };
}
