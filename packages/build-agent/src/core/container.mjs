import os from 'node:os';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { execCommand } from './process.mjs';

export const IMAGE_NAME = 'typeroll-build-agent';
export const CONTEXT_LABEL = 'com.typeroll.build-agent.context';
export const PLATFORM_LABEL = 'com.typeroll.build-agent.platform';
export const CAPABILITIES_LABEL = 'com.typeroll.build-agent.claim-capabilities';
export const STEP_LABEL = 'com.typeroll.build-agent.step';
/** The official Node image the agent image starts from; pin a digest with TYPEROLL_NODE_IMAGE_DIGEST. */
export const NODE_IMAGE = 'node:22.23.5-bookworm-slim';
export const NODE_IMAGE_DIGEST = process.env.TYPEROLL_NODE_IMAGE_DIGEST ?? '';
export const ENGINES = ['docker', 'podman'];

/** Tagged with the app version, which the image always equals. */
export const imageTag = appVersion => `${IMAGE_NAME}:${appVersion}`;

/**
 * The engine's own architecture as an image platform. The image is always
 * native: bubblewrap cannot create namespaces under emulation (QEMU), so an
 * emulated image could only build in the weaker `container` sandbox mode.
 */
export function hostPlatform(arch) {
  const value = String(arch ?? '').toLowerCase();
  if (['aarch64', 'arm64'].includes(value)) return 'linux/arm64';
  if (['x86_64', 'amd64', 'x64'].includes(value)) return 'linux/amd64';
  return null;
}

/**
 * Security options that let bubblewrap create its namespaces inside the step
 * container: no seccomp or AppArmor profile, unmasked /proc paths, and only
 * SYS_ADMIN, NET_ADMIN (bubblewrap configures the sandbox's loopback) and
 * SETFCAP (Linux 5.12+ requires it to map the container's root into the
 * sandbox's user namespace). Every other capability is dropped; the root file
 * system stays read-only.
 */
export function bubblewrapSecurityArgs(engine) {
  return ['--cap-drop', 'ALL', '--cap-add', 'SYS_ADMIN', '--cap-add', 'NET_ADMIN', '--cap-add', 'SETFCAP',
    '--security-opt', 'seccomp=unconfined', '--security-opt', 'apparmor=unconfined',
    '--security-opt', engine === 'podman' ? 'unmask=ALL' : 'systempaths=unconfined', '--security-opt', 'no-new-privileges'];
}

/** The `container` sandbox mode: the engine's default profiles, and only what the root supervisor needs to hand files to the build user. */
export const CONTAINER_MODE_SECURITY_ARGS = ['--cap-drop', 'ALL', ...['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETUID', 'SETGID', 'KILL'].flatMap(cap => ['--cap-add', cap]),
  '--security-opt', 'no-new-privileges'];

/** The executor sandbox options for bubblewrap's probe; the executor itself falls back per mount where needed. */
export const SANDBOX_PROBE = ['--unshare-all', '--unshare-user', '--die-with-parent', '--new-session', '--uid', '1000', '--gid', '1000', '--cap-drop', 'ALL', '--ro-bind', '/', '/', '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '/bin/true'];

/**
 * Whether bubblewrap starts in a step container with bubblewrapSecurityArgs
 * on this engine. 'bubblewrap' when it does, otherwise 'container' and the
 * reason, which the window shows.
 */
export async function probeSandbox({ engine, tag, platform, exec = engineExec }) {
  const result = await exec(engine, ['run', '--rm', '--pull', 'never', '--platform', platform, '--network', 'none', '--read-only', '-v', '/tmp',
    ...bubblewrapSecurityArgs(engine), '--entrypoint', '/usr/bin/bwrap', tag, ...SANDBOX_PROBE], { timeout: 60_000 });
  if (result.code === 0) return { sandbox: 'bubblewrap' };
  return { sandbox: 'container', reason: firstLine(result.stderr) || result.error || `exit ${result.code}` };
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
export async function detectEngine({ exec = engineExec, preferred, env = engineEnvironment() } = {}) {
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
  return found ?? { ok: false, engine: null, installed: false, running: false, error: 'Install Docker Desktop, Podman or Colima to build on this computer.' };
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
  const perMemory = Math.max(gib, Math.min(6 * gib, Math.floor((memory * 0.85) / slots / (64 * 1024 ** 2)) * 64 * 1024 ** 2));
  return { cpus: perCpu, memoryBytes: perMemory };
}

/** The default number of slots: half the CPUs, at most two. */
export const defaultConcurrency = (cpus = os.cpus().length) => Math.max(1, Math.min(2, Math.floor(cpus / 2)));
export const clampConcurrency = value => Math.max(1, Math.min(8, Math.round(Number(value)) || 1));

/**
 * The `run` arguments for one claimed step. The claimed job travels on
 * stdin, never in arguments or the environment. The container gets no host
 * mount: only an anonymous volume at /tmp that `--rm` deletes, a read-only
 * root, the capabilities its root supervisor needs to hand files to the
 * unprivileged build user, and CPU, memory and process limits.
 * `sandbox` is what the startup probe found: 'bubblewrap' starts the container
 * so the executor's own sandbox works; 'container' keeps the engine's default
 * profiles and tells the executor to use the container as the boundary.
 * @param {{ engine?: string, sandbox: 'bubblewrap' | 'container', image: string, name: string, origin: string, orgId: string, revision: string, task: string, cpus: number, memoryBytes: number, pidsLimit?: number, platform: string }} step
 */
export function stepRunArgs({ engine = 'docker', sandbox, image, name, origin, orgId, revision, task, cpus, memoryBytes, pidsLimit = 4096, platform }) {
  if (!['bubblewrap', 'container'].includes(sandbox)) throw new TypeError('Unknown sandbox mode');
  if (!['linux/amd64', 'linux/arm64'].includes(platform)) throw new TypeError('Unsupported platform');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(name)) throw new TypeError('Invalid container name');
  const origin_ = new URL(origin);
  if (origin_.protocol !== 'https:' || origin_.pathname !== '/' || origin_.search || origin_.username) throw new TypeError('Build coordinator must be an https origin');
  const memory = String(Math.floor(memoryBytes));
  return ['run', '--rm', '-i', '--init', '--pull', 'never', '--platform', platform, '--name', name,
    '--label', `${STEP_LABEL}=${task}`,
    '--cpus', String(cpus), '--memory', memory, '--memory-swap', memory, '--pids-limit', String(pidsLimit),
    '--read-only', '-v', '/tmp',
    ...(sandbox === 'bubblewrap' ? bubblewrapSecurityArgs(engine) : CONTAINER_MODE_SECURITY_ARGS),
    '-e', 'TYPEROLL_BUILD_AGENT_CONTAINER=1', ...(sandbox === 'container' ? ['-e', 'TYPEROLL_BUILD_AGENT_SANDBOX=container'] : []),
    '-e', `TYPEROLL_ORIGIN=${origin_.origin}`, '-e', `TYPEROLL_ORG_ID=${orgId}`, '-e', `TYPEROLL_REVISION=${revision}`,
    image];
}

export function imageBuildArgs({ tag, contextDir, contextSha, capabilities, platform, nodeImage = nodeImageReference() }) {
  return ['build', '--platform', platform, '--pull=false', '--tag', tag, '--build-arg', `NODE_IMAGE=${nodeImage}`,
    '--label', `${CONTEXT_LABEL}=${contextSha}`, '--label', `${PLATFORM_LABEL}=${platform}`, '--label', `${CAPABILITIES_LABEL}=${JSON.stringify(capabilities)}`, contextDir];
}

/** The image's labels, or null when it is not there. */
export async function imageLabels(engine, tag, exec = engineExec) {
  const result = await exec(engine, ['image', 'inspect', '--format', '{{json .Config.Labels}}', tag], { timeout: 20_000 });
  if (result.code !== 0) return null;
  try { return JSON.parse(result.stdout) ?? {}; } catch { return {}; }
}

/**
 * Make sure the agent image for this Core version and runner context exists,
 * building it from the bundled context when it does not. Returns the claim
 * capabilities the image's executor declared at build time, so a claim
 * never promises more than the executor that runs it can do.
 */
export async function ensureImage({ engine, image, platform, exec = engineExec, onLog = () => {}, buildTimeout = 30 * 60_000 }) {
  const tag = imageTag(image.app_version);
  let labels = await imageLabels(engine, tag, exec);
  if (labels?.[CONTEXT_LABEL] !== image.context_sha256 || labels?.[PLATFORM_LABEL] !== platform) {
    onLog(`Building ${tag} for ${platform} (first start, new version or another engine)`);
    // Pull the base image explicitly: `build --pull=false` then never contacts a registry for an image already present.
    const nodeImage = nodeImageReference(image.node_image_digest || NODE_IMAGE_DIGEST);
    const pull = await exec(engine, ['pull', '--platform', platform, nodeImage], { timeout: buildTimeout });
    if (pull.code !== 0) throw Error(`Could not download ${nodeImage}: ${firstLine(pull.stderr)}`);
    const built = await exec(engine, imageBuildArgs({ tag, contextDir: image.context_dir, contextSha: image.context_sha256, capabilities: image.capabilities, platform, nodeImage }), { timeout: buildTimeout });
    if (built.code !== 0) throw Error(`Could not build ${tag}: ${firstLine(built.stderr.split('\n').reverse().join('\n'))}`);
    labels = await imageLabels(engine, tag, exec);
  }
  let capabilities;
  try { capabilities = JSON.parse(labels?.[CAPABILITIES_LABEL] ?? ''); } catch { /* Checked below. */ }
  if (!capabilities || capabilities.protocol !== 1) throw Error(`${tag} does not declare its claim capabilities`);
  return { tag, capabilities };
}

/**
 * Start one claimed step in its container and report what it prints.
 * @param {{ engine: string, args: string[], job: object, name: string, onLine: (line: string, stream: 'stdout' | 'stderr') => void, spawnImpl?: typeof spawn, exec?: typeof execCommand }} options
 * @returns {{ done: Promise<{ code: number | null, signal: string | null }>, stop: () => Promise<void> }}
 */
export function runContainerStep({ engine, args, job, name, onLine, spawnImpl = spawn, exec = engineExec, env = engineEnvironment() }) {
  const child = spawnImpl(engine, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  for (const stream of ['stdout', 'stderr']) createInterface({ input: child[stream] }).on('line', line => onLine(line, stream));
  const done = new Promise(resolve => {
    child.once('error', error => { onLine(`TYPEROLL_AGENT_ERROR ${error.code ?? error.message}`, 'stderr'); resolve({ code: null, signal: null }); });
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify(job));
  return { done, stop: async () => { await exec(engine, ['kill', name], { env, timeout: 30_000 }); } };
}
