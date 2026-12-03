// Which ways to a working container engine this computer has, in the order
// the assistant recommends them, with every command shown exactly as it runs.
import { WSL_INSTALL_COMMAND, displayCommand, displayCommands, linuxInstallCommands, pinFor, subordinateIdsCommand, validLinuxUser } from './runtimes.mjs';

/** Stated neutrally; the assistant recommends the managed runtime or Podman. */
export const DOCKER_DESKTOP_LICENSE = 'Docker Desktop is free for personal use, education, non-commercial open source projects and small businesses (fewer than 250 employees and less than USD 10 million in annual revenue); other organizations need a paid Docker subscription.';
export const DOCKER_GROUP_WARNING = 'Membership in the docker group is equivalent to root access on this computer.';

const mb = bytes => `${Math.round(bytes / 1024 ** 2)} MB`;

/**
 * @param {Awaited<ReturnType<import('./detect.mjs').detectEnvironment>>} env
 * @returns {{ status: 'ready' | 'action_needed', recommended: string | null, paths: Array<{ id: string, title: string, summary: string, needs_admin: boolean, available: boolean, steps: Array<{ id: string, title: string, command?: string, elevated?: boolean, download?: { name: string, size: string, sha256: string } }>, notes?: string[], blocked_reason?: string }> }}
 */
export function setupPlan(env) {
  const paths = [];
  const running = env.engines.filter(engine => engine.running);
  const stopped = env.engines.filter(engine => !engine.running && engine.start);
  const notesFor = engine => engine.name === 'docker-desktop' ? [DOCKER_DESKTOP_LICENSE] : engine.name === 'dockerd' && env.docker?.docker_group ? [DOCKER_GROUP_WARNING] : [];

  if (env.managed?.installed) paths.push({ id: 'managed', title: env.managed.running ? 'Use the Typeroll runtime' : 'Start the Typeroll runtime', summary: 'The virtual machine this app installed for building.',
    needs_admin: false, available: true, steps: [{ id: 'managed-start', title: env.managed.running ? 'Already running' : 'Start the virtual machine' }] });
  for (const engine of running) paths.push({ id: `use:${engine.name}`, title: `Use ${engine.label}`, summary: `${engine.label}${engine.version ? ` ${engine.version}` : ''} is installed and running.`,
    needs_admin: false, available: true, steps: [{ id: 'use', title: `Build with ${engine.label}` }], notes: notesFor(engine) });
  for (const engine of stopped) paths.push({ id: `start:${engine.name}`, title: `Start ${engine.label}`, summary: `${engine.label} is installed but not running.`, needs_admin: false, available: true,
    steps: [{ id: 'start', title: `Start ${engine.label}`, command: displayCommand(engine.start) }], notes: notesFor(engine) });

  if (env.platform === 'darwin') {
    const pin = pinFor('lima', 'darwin', env.arch);
    paths.push({ id: 'install:lima', title: 'Install the Typeroll runtime', needs_admin: false, available: Boolean(pin),
      summary: `Downloads ${pin ? `${pin.name} (${mb(pin.size)}, checksum-verified)` : 'Lima'} into this app's folder and runs a small Linux VM with Docker under your account. No administrator password; nothing is installed system-wide.`,
      steps: [
        { id: 'download', title: `Download ${pin?.name ?? 'Lima'}`, ...(pin ? { download: { name: pin.name, size: mb(pin.size), sha256: pin.sha256 } } : {}) },
        { id: 'extract', title: 'Unpack into the app folder' },
        { id: 'create', title: 'Create the virtual machine (downloads its Linux image, about 600 MB)' },
        { id: 'start', title: 'Start the virtual machine' },
        { id: 'probe', title: 'Check build isolation' }],
      ...(pin ? {} : { blocked_reason: `No pinned Lima for ${env.arch}.` }) });
  }

  if (env.platform === 'win32') {
    const pin = pinFor('podman', 'win32', env.arch);
    if (!env.wsl?.installed) {
      const firmware = env.wsl?.virtualization === 'disabled_in_firmware' ? ['Virtualization is turned off in this computer\'s firmware (BIOS/UEFI). Turn it on first; this needs physical or IT access.'] : [];
      if (env.admin.can_elevate) paths.push({ id: 'wsl:enable', title: 'Turn on WSL 2', needs_admin: true, available: true, summary: 'Windows asks for administrator approval after you click, then needs a restart. Setup continues after the restart.',
        steps: [{ id: 'enable-wsl', title: 'Enable WSL 2', command: WSL_INSTALL_COMMAND, elevated: true }, { id: 'reboot', title: 'Restart Windows' }], notes: firmware });
      else paths.push({ id: 'wsl:ask-it', title: 'Ask IT to turn on WSL 2', needs_admin: true, available: true, summary: 'Your account cannot approve this change. Send this to your IT department:',
        steps: [{ id: 'message', title: 'Message for IT', command: WSL_INSTALL_COMMAND }], notes: [`Please run in an elevated PowerShell on this computer, then restart it: ${WSL_INSTALL_COMMAND}`, ...firmware] });
    }
    paths.push({ id: 'install:podman', title: 'Install Podman for your account', needs_admin: false, available: Boolean(env.wsl?.installed && pin),
      summary: `Downloads ${pin ? `${pin.name} (${mb(pin.size)}, checksum-verified)` : 'Podman'} into this app's folder and creates a WSL machine for your account. No installer and no administrator rights.`,
      steps: [{ id: 'download', title: `Download ${pin?.name ?? 'Podman'}`, ...(pin ? { download: { name: pin.name, size: mb(pin.size), sha256: pin.sha256 } } : {}) },
        { id: 'extract', title: 'Unpack into the app folder' }, { id: 'create', title: 'Create and start the Podman machine' }, { id: 'probe', title: 'Check build isolation' }],
      ...(env.wsl?.installed ? {} : { blocked_reason: 'Needs WSL 2 first.' }) });
  }

  if (env.platform === 'linux') {
    const podman = env.engines.find(engine => engine.name === 'podman');
    const install = env.distribution?.package_manager ? linuxInstallCommands(env.distribution.package_manager) : null;
    const installText = install ? displayCommands(install, { sudo: true }) : null;
    if (podman && !env.rootless?.ready && !podman.running) {
      const user = validLinuxUser(env.user) ? env.user : null;
      const command = user ? displayCommand(subordinateIdsCommand(user, env.rootless?.files), { sudo: true }) : null;
      const canRun = env.admin.can_elevate && Boolean(user);
      paths.push({ id: canRun ? 'linux:subids' : 'linux:ask-admin-subids', title: 'Prepare rootless Podman', needs_admin: true, available: true,
        summary: 'Rootless Podman needs subordinate user and group ids for your account, in ranges no other account uses.',
        steps: [{ id: 'subids', title: canRun ? 'Add subordinate ids (asks for your password)' : 'Message for your administrator', ...(command ? { command } : {}), elevated: true }],
        ...(canRun ? {} : { notes: [command ? `Please add subordinate user and group ids for ${user} so it can run rootless Podman: ${command}`
          : 'Please add subordinate user and group ids (usermod --add-subuids and --add-subgids, in ranges no other account uses) for this account so it can run rootless Podman.'] }) });
    }
    if (!podman) {
      if (env.admin.can_elevate && install) paths.push({ id: 'linux:install-podman', title: 'Install Podman', needs_admin: true, available: true,
        summary: `Installs Podman from ${env.distribution.name ?? 'your distribution'}'s packages and runs it rootless under your account. Your password is asked after you click${env.admin.pkexec ? '' : ' (in a terminal)'}.`,
        steps: [{ id: 'install', title: 'Install the packages', command: installText, elevated: true }, { id: 'probe', title: 'Check build isolation' }],
        notes: [DOCKER_GROUP_WARNING + ' Rootless Podman avoids that.'] });
      else paths.push({ id: 'linux:ask-admin', title: 'Ask your administrator to install Podman', needs_admin: true, available: true,
        summary: install ? 'Your account cannot install packages. Send this to your administrator:' : 'Install Podman with your distribution\'s package manager, or ask your administrator.',
        steps: [{ id: 'message', title: 'Message for your administrator', ...(installText ? { command: installText } : {}) }],
        notes: [`Please install rootless Podman for ${env.user ?? 'this user'}${installText ? `: ${installText}` : ''}.`] });
    }
  }

  const usable = paths.filter(entry => entry.available);
  const ready = Boolean(env.managed?.running) || running.length > 0;
  const order = ['managed', 'use:', 'start:', 'install:lima', 'install:podman', 'wsl:enable', 'linux:install-podman', 'linux:subids', 'wsl:ask-it', 'linux:ask-admin', 'linux:ask-admin-subids'];
  // Recommend the managed runtime or Podman over Docker Desktop, whose license depends on the organization.
  const rank = entry => entry.id.endsWith('docker-desktop') ? 75 : order.findIndex(prefix => entry.id.startsWith(prefix)) * 10;
  usable.sort((a, b) => rank(a) - rank(b));
  return { status: ready ? 'ready' : 'action_needed', recommended: usable[0]?.id ?? null, paths: paths.sort((a, b) => rank(a) - rank(b)) };
}

/** Why builds cannot be sandboxed here, in words a person can act on. */
export function sandboxExplanation({ engine, rootless, reason }) {
  if (/^network rules cannot be installed/i.test(reason ?? '')) return `The rules that keep build code off this computer's networks cannot be installed (${reason}).`;
  if (/uid map/i.test(reason ?? '') && !rootless) return 'The container engine refused to map users into the sandbox (missing SETFCAP or user namespaces).';
  if (rootless) return `Rootless ${engine === 'podman' ? 'Podman' : 'Docker'} did not let the build sandbox start${reason ? ` (${reason})` : ''}. Use a rootful engine, or let the cloud build.`;
  if (/namespace/i.test(reason ?? '')) return 'The container engine does not allow the user namespaces bubblewrap needs (an emulated architecture or a restricted kernel).';
  return reason ? `Bubblewrap could not start: ${reason}` : null;
}
