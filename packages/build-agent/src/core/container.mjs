import { BlockList, isIP } from 'node:net';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { execCommand } from './process.mjs';
import { contextArchive } from './tar.mjs';

export const IMAGE_NAME = 'typeroll-build-agent';
export const CONTEXT_LABEL = 'com.typeroll.build-agent.context';
export const PLATFORM_LABEL = 'com.typeroll.build-agent.platform';
export const CAPABILITIES_LABEL = 'com.typeroll.build-agent.claim-capabilities';
export const STEP_LABEL = 'com.typeroll.build-agent.step';
export const NETWORK_LABEL = 'com.typeroll.build-agent.network';
/** The official Node image the agent image starts from. */
export const NODE_IMAGE = 'node:22.23.5-bookworm-slim';
/**
 * Its multi-platform index digest (linux/amd64 and linux/arm64), checked with
 * `docker buildx imagetools inspect node:22.23.5-bookworm-slim` on 2026-12-02.
 * Change it together with NODE_IMAGE and the Dockerfile's NODE_IMAGE default.
 */
export const PINNED_NODE_IMAGE_DIGEST = 'sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb';
export const NODE_IMAGE_DIGEST = process.env.TYPEROLL_NODE_IMAGE_DIGEST || PINNED_NODE_IMAGE_DIGEST;
export const ENGINES = ['docker', 'podman'];
/** The seccomp profile for bubblewrap steps, next to the image context (see bubblewrapSeccompProfile). */
export const SECCOMP_PROFILE_FILE = 'seccomp-bubblewrap.json';
/** Where the profile is copied inside the app-managed Lima VM, whose Docker CLI cannot read the Mac's files. */
export const LIMA_SECCOMP_PATH = '/etc/typeroll-build-agent/seccomp-bubblewrap.json';
/** Image references a step may run: the image ID recorded when it was built (Docker `sha256:…`, Podman bare hex). */
export const IMAGE_ID = /^(?:sha256:)?[a-f0-9]{64}$/;

/** Tagged with the app version, which the image always equals. */
export const imageTag = appVersion => `${IMAGE_NAME}:${appVersion}`;

/**
 * The engine's own architecture as an image platform. The image is always
 * native: bubblewrap cannot create namespaces under emulation (QEMU), so an
 * emulated image could not build at all.
 */
export function hostPlatform(arch) {
  const value = String(arch ?? '').toLowerCase();
  if (['aarch64', 'arm64'].includes(value)) return 'linux/arm64';
  if (['x86_64', 'amd64', 'x64'].includes(value)) return 'linux/amd64';
  return null;
}

/**
 * Docker's default seccomp profile (container/seccomp-default.json, verbatim
 * from moby/profiles) plus `pivot_root` for containers that hold
 * CAP_SYS_ADMIN: bubblewrap pivots into its new root, and the default profile
 * refuses that call even with the capability. Nothing else is added.
 */
export function bubblewrapSeccompProfile(defaultProfile) {
  const profile = structuredClone(defaultProfile);
  const rule = profile.syscalls.find(entry => entry.action === 'SCMP_ACT_ALLOW' && entry.names?.includes('unshare') && JSON.stringify(entry.includes) === JSON.stringify({ caps: ['CAP_SYS_ADMIN'] }));
  if (profile.defaultAction !== 'SCMP_ACT_ERRNO' || !rule) throw Error('Unexpected default seccomp profile');
  if (!rule.names.includes('pivot_root')) rule.names = [...rule.names, 'pivot_root'].sort();
  return profile;
}

/**
 * Security options that let bubblewrap create its namespaces inside the step
 * container: the engine's default seccomp rules plus pivot_root (a profile
 * file, see bubblewrapSeccompProfile), and only SYS_ADMIN, NET_ADMIN
 * (bubblewrap configures the sandbox's loopback, and the root supervisor
 * installs the step's network rules), SETFCAP (Linux 5.12+ requires it to map
 * the container's root into the sandbox's user namespace), and SETUID, SETGID
 * and DAC_OVERRIDE (the supervisor runs the static uploader as the
 * unprivileged build user and removes what it wrote). Build code itself runs
 * with no capability in bubblewrap. /proc paths
 * stay masked: the executor then builds without a private /proc. AppArmor is
 * unconfined because Docker's docker-default profile denies every mount,
 * including bubblewrap's (`Failed to make / slave: Permission denied`). Every
 * other capability is dropped; the root file system stays read-only.
 */
export function bubblewrapSecurityArgs(engine, seccompProfile) {
  if (typeof seccompProfile !== 'string' || !seccompProfile || seccompProfile === 'unconfined') throw new TypeError('bubblewrap steps need the seccomp profile');
  return ['--cap-drop', 'ALL', '--cap-add', 'SYS_ADMIN', '--cap-add', 'NET_ADMIN', '--cap-add', 'SETFCAP', '--cap-add', 'SETUID', '--cap-add', 'SETGID', '--cap-add', 'DAC_OVERRIDE',
    '--security-opt', `seccomp=${seccompProfile}`, '--security-opt', 'apparmor=unconfined', '--security-opt', 'no-new-privileges'];
}

/**
 * bubblewrap's probe: the namespaces and mounts every step needs, with the
 * mounts the executor falls back to (no private /proc, four device nodes),
 * which a masked /proc and a restricted /dev still allow.
 */
export const SANDBOX_PROBE = ['--unshare-all', '--unshare-user', '--die-with-parent', '--new-session', '--uid', '1000', '--gid', '1000', '--cap-drop', 'ALL', '--ro-bind', '/', '/',
  '--dir', '/proc', '--dir', '/dev', '--dev-bind', '/dev/null', '/dev/null', '--dev-bind', '/dev/urandom', '/dev/urandom', '--dir', '/tmp', '/bin/true'];
/** The step's network rules need nftables in the container's network namespace. */
export const NETWORK_RULES_PROBE = ['--file', '-'];
export const NETWORK_RULES_PROBE_INPUT = 'table inet typeroll_agent_probe {\n  chain output {\n    type filter hook output priority 0; policy accept;\n    ip daddr 10.0.0.0/8 reject\n  }\n}\n';

/**
 * Whether bubblewrap starts in a step container with bubblewrapSecurityArgs
 * on this engine, and whether its supervisor can install the step's network
 * rules there. 'bubblewrap' when both work. Anything else is 'unavailable',
 * with the reason the window shows, and no step starts: without bubblewrap,
 * build code would have network access in every step and no rules keeping it
 * off this computer's networks.
 */
export async function probeSandbox({ engine, image, platform, seccompProfile, exec = engineExec }) {
  const common = ['run', '--rm', '--pull', 'never', '--platform', platform, '--network', 'none', '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=16m', ...bubblewrapSecurityArgs(engine, seccompProfile)];
  const result = await exec(engine, [...common, '--entrypoint', '/usr/bin/bwrap', image, ...SANDBOX_PROBE], { timeout: 60_000 });
  if (result.code !== 0) return { sandbox: 'unavailable', reason: firstLine(result.stderr) || result.error || `exit ${result.code}` };
  const rules = await exec(engine, ['run', '--rm', '-i', ...common.slice(2), '--entrypoint', '/usr/sbin/nft', image, ...NETWORK_RULES_PROBE], { timeout: 60_000, input: NETWORK_RULES_PROBE_INPUT });
  if (rules.code !== 0) return { sandbox: 'unavailable', reason: `network rules cannot be installed: ${firstLine(rules.stderr) || rules.error || `exit ${rules.code}`}` };
  return { sandbox: 'bubblewrap' };
}

/**
 * The claim body: the image executor's capabilities, without the shared
 * dependency cache, which the agent container neither restores nor stores.
 */
export function agentClaimCapabilities(capabilities) {
  const { dependency_cache: _cache, dependency_cache_format: _format, ...rest } = capabilities;
  return rest;
}
export const nodeImageReference = (digest = NODE_IMAGE_DIGEST) => digest ? `${NODE_IMAGE}@${digest}` : NODE_IMAGE;

/** The network every step of one agent joins: its own, never the engine's default bridge. */
export const agentNetworkName = agentId => {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(String(agentId ?? ''))) throw new TypeError('Invalid agent id');
  return `typeroll-agent-${agentId}`;
};

/**
 * The options that keep containers on one network from reaching each other.
 * Docker turns inter-container traffic off for the bridge; Podman cannot, so
 * each Podman step gets a network of its own (see runContainerStep) and
 * `isolate` keeps it from other networks.
 */
export function networkCreateArgs(engine, name) {
  if (engine === 'podman') return ['network', 'create', '--driver', 'bridge', '--label', `${NETWORK_LABEL}=1`, '--opt', 'isolate=true', name];
  return ['network', 'create', '--driver', 'bridge', '--label', `${NETWORK_LABEL}=1`, '--opt', 'com.docker.network.bridge.enable_icc=false', name];
}

/** Whether an existing network (`network inspect` JSON) is one this agent created, with inter-container traffic off. */
export function networkIsolated(engine, inspected) {
  const value = Array.isArray(inspected) ? inspected[0] : inspected;
  if (!value || typeof value !== 'object') return false;
  const labels = value.Labels ?? value.labels ?? {}, options = value.Options ?? value.options ?? {};
  if (labels[NETWORK_LABEL] !== '1' || (value.Driver ?? value.driver) !== 'bridge') return false;
  return engine === 'podman' ? options.isolate === 'true' : options['com.docker.network.bridge.enable_icc'] === 'false';
}

/**
 * Make sure the agent's network exists with inter-container traffic off. A
 * network of that name without it (created by hand, or by an older agent) is
 * replaced; if it cannot be removed, no step starts.
 */
export async function ensureNetwork({ engine, name, exec = engineExec }) {
  const inspect = await exec(engine, ['network', 'inspect', '--format', '{{json .}}', name], { timeout: 20_000 });
  if (inspect.code === 0) {
    let parsed = null;
    try { parsed = JSON.parse(inspect.stdout); } catch { /* Replaced below. */ }
    if (networkIsolated(engine, parsed)) return name;
    const removed = await exec(engine, ['network', 'rm', name], { timeout: 20_000 });
    if (removed.code !== 0) throw Error(`The network ${name} allows containers to reach each other and could not be replaced: ${firstLine(removed.stderr)}`);
  }
  const created = await exec(engine, networkCreateArgs(engine, name), { timeout: 30_000 });
  if (created.code !== 0) throw Error(`Could not create the network ${name}: ${firstLine(created.stderr)}`);
  return name;
}

/**
 * A runtime the setup assistant installed for this app (a Lima VM's `docker`
 * wrapper, or per-user Podman): its directory goes first on the agent's PATH,
 * with its environment, for the agent's own engine commands only.
 * @type {{ bin: string, env: Record<string, string> } | null}
 */
let managedRuntime = null;
export function setManagedRuntime(runtime) { managedRuntime = runtime?.bin ? { bin: runtime.bin, env: runtime.env ?? {} } : null; }

/** The environment every engine command runs with. */
export function engineEnvironment(env = process.env, platform = process.platform) {
  const separator = platform === 'win32' ? ';' : ':';
  const search = engineSearchPath(env, platform);
  return { ...env, ...(managedRuntime?.env ?? {}), PATH: managedRuntime ? `${managedRuntime.bin}${separator}${search}` : search };
}
const engineExec = (binary, args, options = {}) => execCommand(binary, args, { env: engineEnvironment(), ...options });
/** Run an engine command with the agent's engine environment (managed runtime first on PATH). */
export const engineCommand = engineExec;

/** Common install locations, since a GUI app on macOS does not inherit the shell's PATH. */
export function engineSearchPath(env = process.env, platform = process.platform) {
  const extra = platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin', '/Applications/Docker.app/Contents/Resources/bin', `${os.homedir()}/.rd/bin`]
    : platform === 'win32' ? [] : ['/usr/local/bin', '/usr/bin', '/bin'];
  const separator = platform === 'win32' ? ';' : ':';
  return [...new Set([...(env.PATH ?? '').split(separator).filter(Boolean), ...extra])].join(separator);
}

/**
 * Find a working container engine: Docker first, then Podman, or the one the
 * person chose. Reports whether its daemon or machine answers, its version,
 * and the CPU and memory it has (Docker Desktop, Colima and Podman machines
 * run a VM with less than the host).
 * @param {{ exec?: typeof execCommand, preferred?: string, env?: NodeJS.ProcessEnv }} [options]
 */
/** What to install when no engine was found, for this platform. */
export function engineMissingMessage(platform = process.platform) {
  if (platform === 'linux') return 'Install Podman (or Docker Engine) to build on this computer.';
  if (platform === 'win32') return 'Install Podman or Docker Desktop to build on this computer.';
  return 'Install Docker Desktop, Podman or Colima to build on this computer.';
}

export async function detectEngine({ exec = engineExec, preferred, env = engineEnvironment(), platform: hostOs = process.platform } = {}) {
  const candidates = preferred ? [preferred, ...ENGINES.filter(name => name !== preferred)] : ENGINES;
  let found = null;
  for (const engine of candidates) {
    const client = await exec(engine, ['--version'], { env, timeout: 10_000 });
    if (client.code !== 0) continue;
    const clientVersion = client.stdout.match(/(\d+\.\d+\.\d+)/)?.[1];
    const info = await exec(engine, ['info', '--format', '{{json .}}'], { env, timeout: 20_000 });
    if (info.code !== 0) { found ??= { ok: false, engine, installed: true, running: false, version: clientVersion, error: firstLine(info.stderr) || `${engine} is not running` }; continue; }
    let parsed = {};
    try { parsed = JSON.parse(info.stdout); } catch { /* Older clients print other formats. */ }
    const host = parsed.host ?? {};
    const version = parsed.ServerVersion ?? parsed.version?.Version ?? clientVersion;
    const cpus = Number(parsed.NCPU ?? host.cpus) || undefined;
    const memory = Number(parsed.MemTotal ?? host.memTotal) || undefined;
    const arch = parsed.Architecture ?? host.arch;
    const platform = hostPlatform(arch);
    // Rootless engines cannot give a container SYS_ADMIN over the host, so bubblewrap may not start there.
    const rootless = Boolean(parsed.SecurityOptions?.some?.(option => /rootless/.test(option)) || host.security?.rootless);
    if (!platform) return { ok: false, engine, installed: true, running: true, version, arch, error: `Unsupported ${engine} architecture ${arch}` };
    return { ok: true, engine, installed: true, running: true, version, cpus, memory, arch, platform, rootless };
  }
  return found ?? { ok: false, engine: null, installed: false, running: false, error: engineMissingMessage(hostOs) };
}

const firstLine = text => String(text ?? '').split('\n').map(line => line.trim()).find(Boolean)?.slice(0, 300) ?? '';

/**
 * CPU and memory for one build container: the engine's capacity shared by the
 * agent's slots, between 1 CPU / 1 GiB and 4 CPUs / 6 GiB per step.
 */
export function stepResources({ cpus = os.cpus().length, memory = os.totalmem(), concurrency = 1 } = {}) {
  const slots = Math.max(1, concurrency);
  const perCpu = Math.max(1, Math.min(4, Math.floor((cpus / slots) * 10) / 10));
  const gib = 1024 ** 3;
  // /tmp, where the build's work directory lives, is a tmpfs counted in this limit (see stepRunArgs).
  const perMemory = Math.max(gib, Math.min(8 * gib, Math.floor((memory * 0.85) / slots / (64 * 1024 ** 2)) * 64 * 1024 ** 2));
  return { cpus: perCpu, memoryBytes: perMemory, tmpBytes: perMemory };
}

/** The ranges the container always blocks (AGENT_BLOCKED_IPV4 and _IPV6 in the executor; a test compares them). */
export const BLOCKED_RANGES = Object.freeze(['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.168.0.0/16', '198.18.0.0/15', '224.0.0.0/4', '240.0.0.0/4',
  '::/96', '::ffff:0:0/96', '64:ff9b::/96', '64:ff9b:1::/48', '2001::/32', '2002::/16', 'fc00::/7', 'fe80::/10', 'fec0::/10', 'ff00::/8']);
// One list per family: in a shared one, `::ffff:0:0/96` would match every IPv4 address.
const blocked = { 4: new BlockList(), 6: new BlockList() };
for (const range of BLOCKED_RANGES) { const [address, prefix] = range.split('/'); blocked[isIP(address)].addSubnet(address, Number(prefix), `ipv${isIP(address)}`); }
/** Public addresses passed to a container; a computer with more builds nothing rather than leave one open. */
const MAX_HOST_ADDRESSES = 256;

/**
 * This computer's own addresses, which build code must not reach. Private
 * ranges are always blocked; a server's public address is only known here,
 * also when it is on the loopback interface. The private ones follow as far as
 * there is room: they only let a self-hosted portal on one of them be reached.
 */
export function hostAddresses(interfaces = os.networkInterfaces()) {
  const entries = Object.values(interfaces).flat().filter(Boolean).map(entry => ({ address: entry.address.split('%')[0], internal: entry.internal })).filter(entry => isIP(entry.address))
    .map(entry => ({ ...entry, open: !blocked[isIP(entry.address)].check(entry.address, `ipv${isIP(entry.address)}`) }));
  const list = keep => [...new Set(entries.filter(keep).map(entry => entry.address))].sort();
  const open = list(entry => entry.open);
  if (open.length > MAX_HOST_ADDRESSES) throw Error(`This computer has ${open.length} public addresses; at most ${MAX_HOST_ADDRESSES} can be closed to builds, so none start.`);
  return [...open, ...list(entry => !entry.open && !entry.internal)].slice(0, MAX_HOST_ADDRESSES);
}

/** The default number of slots: half the CPUs, at most two. */
export const defaultConcurrency = (cpus = os.cpus().length) => Math.max(1, Math.min(2, Math.floor(cpus / 2)));
export const clampConcurrency = value => Math.max(1, Math.min(8, Math.round(Number(value)) || 1));

/**
 * The `run` arguments for one claimed step. The claimed job travels on
 * stdin, never in arguments or the environment. The container gets no host
 * mount: only a size-limited tmpfs at /tmp (its contents count toward the
 * memory limit, so a build cannot fill the engine's disk), a read-only root,
 * the agent's own network (inter-container traffic off), the capabilities its
 * root supervisor needs, and CPU, memory and process limits. The image is the
 * ID recorded when it was built, never a tag that could have been moved.
 * `sandbox` is what the startup probe found; only 'bubblewrap' starts a step.
 * @param {{ engine?: string, sandbox: 'bubblewrap', image: string, name: string, network: string, seccompProfile?: string, origin: string, orgId: string, revision: string, task: string, cpus: number, memoryBytes: number, tmpBytes?: number, pidsLimit?: number, platform: string }} step
 */
export function stepRunArgs({ engine = 'docker', sandbox, image, name, network, seccompProfile, origin, orgId, revision, task, cpus, memoryBytes, tmpBytes = memoryBytes, pidsLimit = 4096, platform, hostAddresses = [] }) {
  if (sandbox !== 'bubblewrap') throw new TypeError('Unknown sandbox mode');
  if (!['linux/amd64', 'linux/arm64'].includes(platform)) throw new TypeError('Unsupported platform');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(name)) throw new TypeError('Invalid container name');
  if (!IMAGE_ID.test(String(image ?? ''))) throw new TypeError('Steps run the image by its ID');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(String(network ?? '')) || ['host', 'bridge', 'default', 'none', 'podman'].includes(network)) throw new TypeError('Steps run on the agent\'s own network');
  const origin_ = new URL(origin);
  if (origin_.protocol !== 'https:' || origin_.pathname !== '/' || origin_.search || origin_.username) throw new TypeError('Build coordinator must be an https origin');
  const memory = String(Math.floor(memoryBytes)), tmp = Math.floor(tmpBytes);
  if (!Number.isSafeInteger(tmp) || tmp < 64 * 1024 ** 2) throw new TypeError('Invalid /tmp size');
  return ['run', '--rm', '-i', '--init', '--pull', 'never', '--platform', platform, '--name', name,
    '--label', `${STEP_LABEL}=${task}`, '--network', network,
    '--cpus', String(cpus), '--memory', memory, '--memory-swap', memory, '--pids-limit', String(pidsLimit),
    // exec: the build runs installed tools (esbuild and other native binaries) from its work directory under /tmp.
    '--read-only', '--tmpfs', `/tmp:rw,exec,nosuid,nodev,mode=1777,size=${tmp}`,
    ...bubblewrapSecurityArgs(engine, seccompProfile),
    '-e', 'TYPEROLL_BUILD_AGENT_CONTAINER=1',
    ...(hostAddresses.length ? ['-e', `TYPEROLL_BUILD_AGENT_HOST_ADDRESSES=${hostAddresses.join(',')}`] : []),
    '-e', `TYPEROLL_ORIGIN=${origin_.origin}`, '-e', `TYPEROLL_ORG_ID=${orgId}`, '-e', `TYPEROLL_REVISION=${revision}`,
    image];
}

export function imageBuildArgs({ tag, contextDir, contextSha, capabilities, platform, nodeImage = nodeImageReference() }) {
  return ['build', '--platform', platform, '--pull=false', '--tag', tag, '--build-arg', `NODE_IMAGE=${nodeImage}`,
    '--label', `${CONTEXT_LABEL}=${contextSha}`, '--label', `${PLATFORM_LABEL}=${platform}`, '--label', `${CAPABILITIES_LABEL}=${JSON.stringify(capabilities)}`, contextDir];
}

/** The image's ID and labels, or null when it is not there. */
export async function imageLabels(engine, tag, exec = engineExec) {
  const result = await exec(engine, ['image', 'inspect', '--format', '{{.Id}} {{json .Config.Labels}}', tag], { timeout: 20_000 });
  if (result.code !== 0) return null;
  const text = String(result.stdout ?? '').trim(), space = text.indexOf(' ');
  const id = space > 0 ? text.slice(0, space) : '';
  let labels = {};
  try { labels = JSON.parse(text.slice(space + 1)) ?? {}; } catch { /* No labels. */ }
  return { id: IMAGE_ID.test(id) ? id : null, labels };
}

/**
 * Make sure the agent image for this Core version and runner context exists,
 * building it from the bundled context when it does not. Returns the claim
 * capabilities the image's executor declared at build time, so a claim
 * never promises more than the executor that runs it can do.
 * `contextOnStdin` sends the context as an archive: the app-managed Lima VM
 * runs its Docker CLI inside the VM, which cannot read this computer's files.
 */
export async function ensureImage({ engine, image, platform, contextOnStdin = false, exec = engineExec, onLog = () => {}, buildTimeout = 30 * 60_000 }) {
  const tag = imageTag(image.app_version);
  let inspected = await imageLabels(engine, tag, exec), labels = inspected?.labels;
  if (labels?.[CONTEXT_LABEL] !== image.context_sha256 || labels?.[PLATFORM_LABEL] !== platform) {
    onLog(`Building ${tag} for ${platform} (first start, new version or another engine)`);
    // Pull the base image explicitly: `build --pull=false` then never contacts a registry for an image already present.
    const nodeImage = nodeImageReference(image.node_image_digest || NODE_IMAGE_DIGEST);
    const pull = await exec(engine, ['pull', '--platform', platform, nodeImage], { timeout: buildTimeout });
    if (pull.code !== 0) throw Error(`Could not download ${nodeImage}: ${firstLine(pull.stderr)}`);
    const built = await exec(engine, imageBuildArgs({ tag, contextDir: contextOnStdin ? '-' : image.context_dir, contextSha: image.context_sha256, capabilities: image.capabilities, platform, nodeImage }),
      { timeout: buildTimeout, ...(contextOnStdin ? { input: await contextArchive(image.context_dir) } : {}) });
    if (built.code !== 0) throw Error(`Could not build ${tag}: ${firstLine(built.stderr.split('\n').reverse().join('\n'))}`);
    inspected = await imageLabels(engine, tag, exec); labels = inspected?.labels;
    if (labels?.[CONTEXT_LABEL] !== image.context_sha256 || labels?.[PLATFORM_LABEL] !== platform) throw Error(`${tag} is not the image just built`);
  }
  let capabilities;
  try { capabilities = JSON.parse(labels?.[CAPABILITIES_LABEL] ?? ''); } catch { /* Checked below. */ }
  if (!capabilities || capabilities.protocol !== 1) throw Error(`${tag} does not declare its claim capabilities`);
  if (!inspected?.id) throw Error(`${tag} has no image ID`);
  // Steps run this ID, so moving the tag afterwards changes nothing they run.
  return { tag, id: inspected.id, capabilities };
}

/**
 * Start one claimed step in its container and report what it prints.
 * `prepare` runs first (the step's network); a failure there ends the step
 * without starting a container. `cleanup` runs after the container ends.
 * @param {{ engine: string, args: string[], job: object, name: string, onLine: (line: string, stream: 'stdout' | 'stderr') => void, prepare?: () => Promise<void>, cleanup?: () => Promise<void>, spawnImpl?: typeof spawn, exec?: typeof execCommand }} options
 * @returns {{ done: Promise<{ code: number | null, signal: string | null }>, stop: () => Promise<void> }}
 */
export function runContainerStep({ engine, args, job, name, onLine, prepare = async () => {}, cleanup = async () => {}, spawnImpl = spawn, exec = engineExec, env = engineEnvironment() }) {
  let stopped = false;
  const done = (async () => {
    try {
      try { await prepare(); }
      catch (error) { onLine(`TYPEROLL_AGENT_ERROR ${firstLine(error?.message ?? error)}`, 'stderr'); return { code: null, signal: null }; }
      if (stopped) return { code: null, signal: 'SIGKILL' };
      const child = spawnImpl(engine, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      for (const stream of ['stdout', 'stderr']) createInterface({ input: child[stream] }).on('line', line => onLine(line, stream));
      const result = new Promise(resolve => {
        child.once('error', error => { onLine(`TYPEROLL_AGENT_ERROR ${error.code ?? error.message}`, 'stderr'); resolve({ code: null, signal: null }); });
        child.once('close', (code, signal) => resolve({ code, signal }));
      });
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify(job));
      return await result;
    } finally { await cleanup().catch(() => {}); }
  })();
  return { done, stop: async () => { stopped = true; await exec(engine, ['kill', name], { env, timeout: 30_000 }); } };
}
