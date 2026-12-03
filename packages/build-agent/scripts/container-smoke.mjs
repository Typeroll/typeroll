// Offline container smoke test of the agent's step containers.
//
// Needs Docker or Podman. Builds the agent image for the engine's own
// architecture when missing (from `npm run build`'s context), probes the
// sandbox like the app, and runs a fake coordinator, build storage and Pages
// candidate on an internal network with no internet route. Each step
// container starts exactly as the agent starts it (plus a test CA in a
// throwaway image layer):
//   1. a static verification job end to end;
//   2. a publication job end to end in the probed sandbox, checking that the
//      render step has no network while the media step has;
//   3. the explicit `container` sandbox mode in the same image;
//   4. in bubblewrap mode, on an agent network with internet access: the
//      step's network rules keep build code from the host, the gateway and
//      private ranges while public DNS and HTTPS work, and the static uploader
//      runs as the build user.
// The fake coordinator's network uses 203.0.113.0/24 (TEST-NET-3): private
// ranges are exactly what the step's network rules reject.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CONTAINER_MODE_SECURITY_ARGS, SECCOMP_PROFILE_FILE, detectEngine, ensureImage, ensureNetwork, probeSandbox, runContainerStep, stepRunArgs } from '../src/core/container.mjs';
import { loadImageContext } from '../src/core/service.mjs';
import { parseExecutorLine } from '../src/core/progress.mjs';
import { smokeSite } from './smoke/site.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const { encodeSource, BUILD_PROTOCOL, BUILD_RUNTIME } = await import(pathToFileURL(path.resolve(here, '../../portal/src/lib/builds/contract.mjs')).href);
const engine = await detectEngine();
if (!engine.ok) { console.log(`SKIP: ${engine.error}`); process.exit(0); }
const context = await loadImageContext(path.resolve(here, '../container/.context'));
const seccompProfile = path.join(context.context_dir, SECCOMP_PROFILE_FILE);
const { tag, id: imageId } = await ensureImage({ engine: engine.engine, image: context, platform: engine.platform, onLog: console.log });
const { sandbox, reason } = await probeSandbox({ engine: engine.engine, image: imageId, platform: engine.platform, seccompProfile });
console.log(`engine ${engine.engine} ${engine.version} ${engine.platform}; image ${tag} (${imageId.slice(0, 19)}); sandbox probe: ${sandbox}${reason ? ` (${reason})` : ''}`);
if (sandbox === 'unavailable') throw Error(`The sandbox is unavailable here: ${reason}`);
const run = (...args) => execFileSync(engine.engine, args, { encoding: 'utf8' }).trim();

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-agent-smoke-'));
const id = randomBytes(4).toString('hex'), network = `typeroll-smoke-${id}`, server = `typeroll-smoke-coordinator-${id}`, smokeImage = `typeroll-build-agent-smoke:${id}`, agentNetwork = `typeroll-agent-smoke-${id}`;
const revision = 'rev-smoke', storage = 'smoketest.r2.cloudflarestorage.com';
try {
  // Test-only TLS: a throwaway CA trusted by the step through NODE_EXTRA_CA_CERTS.
  const names = ['coordinator.typeroll.test', storage, 'candidate.smoke.pages.dev'];
  const ssl = args => execFileSync('openssl', args, { stdio: 'ignore' });
  ssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=Typeroll smoke CA', '-keyout', path.join(dir, 'ca.key'), '-out', path.join(dir, 'ca.pem'), '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign']);
  ssl(['req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=smoke', '-keyout', path.join(dir, 'server.key'), '-out', path.join(dir, 'server.csr')]);
  await fs.writeFile(path.join(dir, 'ext.cnf'), `subjectAltName=${names.map(name => `DNS:${name}`).join(',')}\nextendedKeyUsage=serverAuth\n`);
  ssl(['x509', '-req', '-in', path.join(dir, 'server.csr'), '-CA', path.join(dir, 'ca.pem'), '-CAkey', path.join(dir, 'ca.key'), '-CAcreateserial', '-days', '1', '-out', path.join(dir, 'server.pem'), '-extfile', path.join(dir, 'ext.cnf')]);

  const identityFor = (name, source, publicationId) => ({ protocol: BUILD_PROTOCOL, org_id: 'org_smoke', site_id: 'site_smoke', version_id: 'main', job_id: `job_${name}`, publication_id: publicationId,
    source_sha256: createHash('sha256').update(source).digest('hex'), commit: 'c'.repeat(40), branch: 'main', node_version: BUILD_RUNTIME });
  const jobFor = (name, kind, source, publicationId, extra = {}) => ({ key: createHash('sha256').update(name).digest('hex'), lease_id: `lease-${name}`, token: `job-token-${randomBytes(12).toString('hex')}`,
    kind, identity: identityFor(name, source, publicationId), revision, source_url: `https://${storage}/source/${name}`, storage_account_id: 'smoketest', media_cursor: 0, deadline: Date.now() + 10 * 60_000, ...extra });

  const page = '<!doctype html><title>smoke</title>';
  const verification = { publication_id: 'a'.repeat(64), origin: 'https://candidate.smoke.pages.dev/', checks: [
    { route: '/', status: 200, sha256: createHash('sha256').update(page).digest('hex'), size: page.length }, { route: '/removed/', status: 404 }] };
  const verificationSource = encodeSource({ 'verification.json': JSON.stringify(verification) });
  const verifyJob = jobFor('verify', 'static_verification', verificationSource, 'a'.repeat(64), { media_total: verification.checks.length });
  const publicationSource = encodeSource(smokeSite('d'.repeat(64)));
  const publishJob = jobFor('publish', 'publication', publicationSource, 'd'.repeat(64), { media_total: 0, media_access_batched: false, direct_upload: false });
  await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify({ revision, storage, candidate: 'candidate.smoke.pages.dev', page,
    jobs: [['verify', verifyJob, verificationSource], ['publish', publishJob, publicationSource]].map(([name, job, source]) => ({ name, token: job.token, key: job.key, lease_id: job.lease_id, source_base64: source.toString('base64') })) }));
  for (const file of ['coordinator.mjs', 'sandbox-probe.mjs', 'network-probe.mjs']) await fs.copyFile(path.join(here, 'smoke', file), path.join(dir, file));
  await fs.chmod(dir, 0o755);
  for (const file of await fs.readdir(dir)) await fs.chmod(path.join(dir, file), 0o644);
  // No host mounts (Colima and Docker Desktop share only some host folders): a throwaway image adds /smoke to the agent image.
  await fs.writeFile(path.join(dir, 'Dockerfile'), `FROM ${tag}\nCOPY . /smoke/\n`);
  run('build', '--platform', engine.platform, '--pull=false', '-q', '-t', smokeImage, dir);
  const smokeImageId = run('image', 'inspect', '--format', '{{.Id}}', smokeImage);

  run('network', 'create', '--internal', '--subnet', '203.0.113.0/24', network);
  run('run', '-d', '--rm', '--name', server, '--platform', engine.platform, '--network', network, ...names.flatMap(name => ['--network-alias', name]),
    '--entrypoint', 'node', smokeImage, '/smoke/coordinator.mjs');
  for (let i = 0; i < 50 && !run('logs', server).includes('SMOKE_READY'); i++) await new Promise(resolve => setTimeout(resolve, 200));

  /** One step container with the agent's own arguments, plus the internal network and the test CA. */
  const runStep = async (job, mode) => {
    const name = `typeroll-step-smoke-${job.kind}-${id}`;
    const args = stepRunArgs({ engine: engine.engine, sandbox: mode, platform: engine.platform, image: smokeImageId, name, network, seccompProfile, origin: 'https://coordinator.typeroll.test', orgId: 'org_smoke', revision, task: job.key, cpus: 2, memoryBytes: 2 * 1024 ** 3 });
    args.splice(args.length - 1, 0, '-e', 'NODE_EXTRA_CA_CERTS=/smoke/ca.pem');
    const lines = [], started = Date.now();
    const { code } = await runContainerStep({ engine: engine.engine, args, job, name, onLine: line => lines.push(line) }).done;
    console.log(lines.map(line => `  ${job.kind}| ${line}`).join('\n'));
    assert.ok(!lines.join('\n').includes(job.token), 'the step never prints its lease token');
    return { code, lines, events: lines.map(parseExecutorLine), ms: Date.now() - started };
  };
  const coordinatorLog = () => run('logs', server).split('\n').filter(line => line.startsWith('SMOKE_'));
  const calls = jobName => coordinatorLog().filter(line => line.startsWith('SMOKE_REQUEST ')).map(line => JSON.parse(line.slice(14))).filter(call => call.host === 'coordinator.typeroll.test' && call.job === jobName);

  // 1. Static verification.
  const verified = await runStep(verifyJob, sandbox);
  assert.equal(verified.code, 0);
  assert.deepEqual(verified.events.filter(event => event.type === 'stage').map(event => event.progress === undefined ? event.stage : `${event.stage}:${event.progress}`), ['source', 'verification', 'verification:1']);
  assert.equal(verified.events.find(event => event.type === 'result')?.result.status, 'verified');
  assert.deepEqual(calls('verify').map(call => call.path.split('/').pop()), ['verification-checkpoint', 'upload', 'complete']);
  assert.ok(calls('verify').every(call => call.authorization_ok && call.revision_ok && call.lease_ok), 'every coordinator call uses the job token, revision and lease');
  console.log(`PASS static verification end to end in ${verified.ms} ms`);

  // 2. A publication in the probed sandbox.
  const published = await runStep(publishJob, sandbox);
  const log = coordinatorLog();
  console.log(log.filter(line => !line.includes('"job":"verify"')).map(line => `  coordinator| ${line}`).join('\n'));
  assert.equal(published.code, 0, 'the publication step exits 0');
  assert.ok(published.lines.includes(`TYPEROLL_SANDBOX ${JSON.stringify({ mode: sandbox })}`), `the executor reports the ${sandbox} sandbox`);
  assert.deepEqual(published.events.filter(event => event.type === 'stage').map(event => event.stage), ['source', 'dependencies', 'sandbox', 'dependencies', 'media', 'extension_assets', 'rendering', 'artifact', 'artifact']);
  assert.equal(published.events.find(event => event.type === 'result')?.result.status, 'completed');
  assert.deepEqual(calls('publish').map(call => call.path.split('/').pop()), ['upload', 'complete']);
  assert.ok(calls('publish').every(call => call.authorization_ok && call.revision_ok && call.lease_ok));
  const networkLine = log.find(line => line.startsWith('SMOKE_NETWORK '));
  const reach = JSON.parse(networkLine.slice('SMOKE_NETWORK '.length));
  assert.equal(reach.media, 'connected', 'the media step has the network it needs');
  if (sandbox === 'bubblewrap') {
    assert.ok(published.lines.some(line => line.startsWith('TYPEROLL_BUILD_LOG network: private ranges')), 'the executor installed the network rules before the build ran');
    assert.notEqual(reach.render, 'connected', 'the render step has no network');
    assert.notEqual(reach.render_by_address, 'connected', 'the render step cannot reach the coordinator by address either');
    console.log(`PASS publication end to end in bubblewrap in ${published.ms} ms; render step network: ${reach.render}, by address ${reach.render_by_address}; media step network: ${reach.media}; build uid ${reach.uid}`);
  } else console.log(`NOTE publication in container mode in ${published.ms} ms; render step network: ${reach.render}, by address ${reach.render_by_address} (no per-step isolation)`);

  // 3. The explicit container mode, with its own flags, as the fallback when the probe fails.
  const probe = (env) => JSON.parse(run('run', '--rm', '--platform', engine.platform, '--network', 'none', '--read-only', '-v', '/tmp', ...CONTAINER_MODE_SECURITY_ARGS,
    '-e', 'TYPEROLL_BUILD_AGENT_CONTAINER=1', ...env, '--entrypoint', 'node', smokeImage, '/smoke/sandbox-probe.mjs').split('\n').find(line => line.startsWith('SMOKE_SANDBOX ')).slice(14));
  const fallback = probe(['-e', 'TYPEROLL_BUILD_AGENT_SANDBOX=container']);
  console.log(`  container-mode| ${JSON.stringify(fallback)}`);
  assert.notEqual(fallback.bubblewrap, 'started', 'without SYS_ADMIN bubblewrap cannot start');
  assert.equal(fallback.fallback, true, 'the agent-chosen container mode is allowed');
  assert.deepEqual([fallback.step.uid, fallback.step.gid, fallback.step.home, fallback.step.supervisor, fallback.work_link, fallback.root_filesystem], [1000, 1000, '/tmp', 'EACCES', true, 'EROFS']);
  assert.deepEqual(fallback.step.env, ['ASTRO_TELEMETRY_DISABLED', 'HOME', 'NODE_OPTIONS', 'PATH', 'TYPEROLL_BUILD_MEDIA_ACCESS']);
  assert.equal(probe([]).fallback, false, 'without the agent choosing it, a refused bubblewrap stops the build');
  console.log('PASS container mode only when the agent chooses it: steps run as uid 1000 with a clean environment');

  // 4. The step's network rules on a real agent network (inter-container traffic off, internet on).
  if (sandbox === 'bubblewrap') {
    await ensureNetwork({ engine: engine.engine, name: agentNetwork });
    // A service on this computer's loopback: host.docker.internal reaches it through Docker Desktop, Colima or Lima.
    const listener = net.createServer(socket => socket.end('host\n'));
    await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
    try {
      const args = stepRunArgs({ engine: engine.engine, sandbox: 'bubblewrap', platform: engine.platform, image: smokeImageId, name: `typeroll-step-smoke-network-${id}`, network: agentNetwork, seccompProfile,
        origin: 'https://coordinator.typeroll.test', orgId: 'org_smoke', revision, task: 'network', cpus: 1, memoryBytes: 1024 ** 3 });
      args.splice(args.length - 1, 0, '-e', `SMOKE_HOST_PORT=${listener.address().port}`, '--entrypoint', 'node');
      const output = execFileSync(engine.engine, [...args, '/smoke/network-probe.mjs'], { encoding: 'utf8', input: '' });
      const result = JSON.parse(output.split('\n').find(line => line.startsWith('SMOKE_NETWORK_PROBE ')).slice('SMOKE_NETWORK_PROBE '.length));
      console.log(`  network| ${JSON.stringify(result)}`);
      const { before, after } = result;
      assert.equal(after.uid, 1000, 'the probe ran as the sandbox build user');
      assert.ok(['host', 'gateway'].some(name => before[name] === 'connected'), 'a positive control: without the rules the container reaches this computer or the gateway');
      for (const name of ['host', 'gateway', 'private_10', 'private_172', 'private_192', 'cgnat', 'link_local']) {
        assert.notEqual(after[name], 'connected', `build code cannot reach ${name}`);
        assert.equal(after[name], 'connect:ECONNREFUSED', `${name} is rejected by the rules at once, not merely unroutable`);
      }
      if (before.public_https.startsWith('status:')) {
        assert.equal(after.public_dns, 'resolved', 'public DNS works');
        assert.match(after.public_https, /^status:\d+$/, 'public HTTPS works');
      } else console.log(`NOTE no internet from this engine (${before.public_https}); public reachability not checked`);
      assert.deepEqual(result.uploader, { uid: 1000, wrangler: 'started' }, 'the static uploader runs as the build user');
      console.log(`PASS network rules: host ${after.host}, gateway ${after.gateway}, 10/8 ${after.private_10}, 169.254/16 ${after.link_local}; public DNS ${after.public_dns}, HTTPS ${after.public_https}; uploader uid ${result.uploader.uid}`);
    } finally { listener.close(); }
  }
} finally {
  for (const args of [['rm', '-f', server], ['network', 'rm', network], ['network', 'rm', agentNetwork], ['image', 'rm', smokeImage]]) { try { execFileSync(engine.engine, args, { stdio: 'ignore' }); } catch { /* Gone. */ } }
  await fs.rm(dir, { recursive: true, force: true });
}
