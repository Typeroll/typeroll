// Runs inside the agent image with the container-mode flags: checks that
// bubblewrap cannot start there, whether the executor may use container
// mode, and that a step in that mode runs as the build user with a clean
// environment and cannot read the supervisor's environment.
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { CONTAINER_BUILD_USER, containerSandboxFallback, containerStepEnvironment, linkContainerWork, runStep, sandboxFeatures, sandboxMounts } from '/opt/typeroll-runner/executor.mjs';

process.env.SUPERVISOR_ONLY_SECRET = 'supervisor-secret-value';
const temp = await fs.mkdtemp(path.join(tmpdir(), 'typeroll-build-')), work = path.join(temp, 'work');
await fs.mkdir(work); await fs.mkdir(path.join(temp, 'sandbox-tmp'));
const signal = new AbortController().signal;
const command = (binary, args, options = {}) => runStep(binary, args, { cwd: work, env: { PATH: process.env.PATH, HOME: temp }, timeout: 30000, signal, ...options });
const result = {};
try {
  await sandboxMounts(args => command('/usr/bin/bwrap', ['--unshare-all', '--unshare-user', '--die-with-parent', '--ro-bind', '/', '/', ...args, '/usr/local/bin/node', '-e', '']), sandboxFeatures(path.join(temp, 'sandbox-tmp')), () => {});
  result.bubblewrap = 'started';
} catch (error) {
  result.bubblewrap = String(error.output ?? error.message).split('\n').find(line => line.startsWith('bwrap:')) ?? error.message;
  result.fallback = containerSandboxFallback(error);
}
if (!result.fallback) { console.log('SMOKE_SANDBOX ' + JSON.stringify(result)); process.exit(0); }
await linkContainerWork(work, '/usr/local');
await fs.chmod(temp, 0o711);
await fs.writeFile(path.join(work, 'step.mjs'), `import fs from 'node:fs';
let supervisor = 'readable'; try { fs.readFileSync('/proc/1/environ'); fs.readFileSync('/proc/${process.pid}/environ'); } catch (error) { supervisor = error.code; }
fs.writeFileSync('/work/out.json', JSON.stringify({ uid: process.getuid(), gid: process.getgid(), cwd: process.cwd(), env: Object.keys(process.env).sort(), home: process.env.HOME, supervisor, node: process.execPath }));`);
await command('chown', ['-R', '-h', `${CONTAINER_BUILD_USER.uid}:${CONTAINER_BUILD_USER.gid}`, work]);
await command('/runtime/bin/node', ['step.mjs'], { cwd: '/work', env: containerStepEnvironment({ TYPEROLL_BUILD_MEDIA_ACCESS: '{}' }), user: CONTAINER_BUILD_USER });
result.step = JSON.parse(await fs.readFile(path.join(work, 'out.json'), 'utf8'));
result.work_link = await fs.realpath('/work') === await fs.realpath(work);
let rootWritable = 'writable'; try { await fs.writeFile('/probe', ''); } catch (error) { rootWritable = error.code; }
result.root_filesystem = rootWritable;
console.log('SMOKE_SANDBOX ' + JSON.stringify(result));
