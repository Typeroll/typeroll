#!/usr/bin/env node
// Headless Typeroll Build Agent: `login`, `run`, `status`, `logout`, and
// `service` (a systemd user service on Linux).
import fs from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { AgentClient } from '../src/core/api.mjs';
import { openSystemBrowser } from '../src/core/browser.mjs';
import { detectEngine } from '../src/core/container.mjs';
import { FileCredentialStore, SettingsStore } from '../src/core/credentials.mjs';
import { EXIT_SIGN_IN, LinuxService } from '../src/core/linux-service.mjs';
import { configDirectory } from '../src/core/paths.mjs';
import { acquireRunLock } from '../src/core/run-lock.mjs';
import { AgentService } from '../src/core/service.mjs';
import { upgradeInstructions } from '../src/core/updates.mjs';
import { existsSync } from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(await fs.readFile(path.join(here, '../package.json'), 'utf8'));
/** A Core checkout this CLI runs from, if any; the packaged app updates itself instead. */
const repositoryRoot = (() => { const root = path.resolve(here, '../../..'); return !root.includes('.asar') && existsSync(path.join(root, '.git')) && existsSync(path.join(root, 'packages/build-agent')) ? root : null; })();
const usage = `Usage: typeroll-build-agent <command> [options]

Commands:
  login    Sign in through the browser and register this computer
           --portal <url>        Typeroll portal (default https://app.typeroll.com)
           --scope <type>        organization (default) or site; the Site is chosen on the consent screen
           --no-browser          Sign in with a browser on another computer (the default
                                 on Linux without a desktop): open the address shown,
                                 then paste the address the browser ends on
           --name <name>         Name shown in Typeroll (default: this computer's name)
  run      Build until interrupted (Ctrl-C finishes running builds; twice stops and hands them
           back, as SIGTERM does)
           --concurrency <n>     Parallel builds, 1-8
  status   Show the sign-in, the container engine and the Organization queue
  logout   Sign out: revoke this computer in Typeroll and forget its credential
  service  install | uninstall: run in the background, also after a restart (Linux, systemd)

Environment: TYPEROLL_BUILD_AGENT_HOME overrides the configuration directory.`;

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  portal: { type: 'string' }, scope: { type: 'string' }, name: { type: 'string' }, concurrency: { type: 'string' }, 'no-browser': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
} });
const command = positionals[0];
if (values.help || !['login', 'run', 'status', 'logout', 'service'].includes(command) || (command === 'service' && !['install', 'uninstall'].includes(positionals[1]))) { console.log(usage); process.exit(values.help ? 0 : 2); }

const dir = configDirectory();
const log = message => console.log(`${new Date().toISOString()} ${message}`);
const service = new AgentService({
  credentials: new FileCredentialStore(path.join(dir, 'agent-credential.json')), settings: new SettingsStore(path.join(dir, 'settings.json')),
  contextDir: process.env.TYPEROLL_BUILD_AGENT_CONTEXT ?? path.join(here, '../container/.context'), appVersion: pkg.version,
  openBrowser: async url => { if (!await openSystemBrowser(url)) console.log('Open this address in a browser to sign in:'); }, log,
});

try {
  if (command === 'login') {
    if (values.scope && !['organization', 'site'].includes(values.scope)) throw Error('--scope must be organization or site');
    await service.settingsStore.load().then(settings => { service.settings = settings; });
    service.credential = await service.credentials.load();
    if (service.credential) throw Error(`Already signed in to ${service.credential.portal}. Run logout first.`);
    const elsewhere = values['no-browser'] ?? (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY);
    const input = elsewhere ? createInterface({ input: process.stdin, output: process.stdout }) : null;
    // The terminal's Ctrl-C reaches readline, not the process.
    input?.on('SIGINT', () => process.exit(130));
    const ended = input && new Promise(resolve => input.once('close', () => resolve(null)));
    // Echo is fine: the code in the address works once, only with this process's PKCE verifier.
    const readCallback = input ? problem => {
      if (problem) console.log(problem);
      return Promise.race([ended, new Promise(resolve => input.question('Paste the address here: ', resolve))]);
    } : undefined;
    const onUrl = (url, redirectUri) => console.log(elsewhere ? `Open this address in a browser, on any computer:

${url}

After you approve, the browser goes to an address that starts with ${redirectUri}
and may say that it cannot connect. Copy that whole address from the address bar.
Paste it only here; never send it to anyone.
` : url);
    try { await service.signIn({ portal: values.portal, scopeType: values.scope ?? 'organization', name: values.name, onUrl, readCallback, start: false }); }
    finally { input?.close(); }
    const { credential } = service.snapshot();
    console.log(`Registered agent ${credential.agent_id} for ${credential.site_id ? `Site ${credential.site_name ?? credential.site_id} in ` : ''}Organization ${credential.org_name ?? credential.org_id}. Start building with: typeroll-build-agent run`);
  } else if (command === 'logout') {
    // An unreadable or refused credential file still has to go; only a loaded one can be revoked.
    const credential = await service.credentials.load().catch(error => { log(error.message); return null; });
    service.credential = credential;
    await service.signOut();
  } else if (command === 'service') {
    const unit = new LinuxService();
    if (positionals[1] === 'uninstall') {
      console.log(await unit.uninstall() ? 'Removed the service. The sign-in is kept; use logout to revoke it. Lingering stays on; turn it off with: loginctl disable-linger' : 'The service is not installed.');
    } else {
      if (!await service.credentials.load()) throw Error('Not signed in. Run `typeroll-build-agent login` first.');
      const installed = await unit.install({ node: process.execPath, script: fileURLToPath(import.meta.url), home: dir });
      console.log(`The agent runs in the background (${installed.file}). Its log: journalctl --user -u typeroll-build-agent`);
      if (!installed.lingering) console.log(`It stops when you sign out of this computer, until an administrator runs: ${installed.lingerCommand}`);
      console.log('After installing a new version of the agent, run `service install` from it again.');
    }
  } else if (command === 'status') {
    const background = await new LinuxService().state();
    if (background) console.log(`Background service: ${background}`);
    const credential = await service.credentials.load();
    const engine = await detectEngine();
    console.log(credential ? `Signed in: ${credential.portal} · Organization ${credential.org_name ?? credential.org_id}${credential.site_id ? ` · Site ${credential.site_name ?? credential.site_id}` : ''} · agent ${credential.agent_id} (${credential.name})${credential.expires_at ? ` · sign-in expires ${credential.expires_at}` : ''}` : 'Not signed in.');
    console.log(engine.ok ? `Container engine: ${engine.engine} ${engine.version ?? ''} (${engine.cpus ?? '?'} CPUs, ${engine.memory ? Math.round(engine.memory / 1024 ** 3) : '?'} GiB)` : `Container engine: ${engine.error}`);
    if (credential) {
      const queue = await new AgentClient({ portal: credential.portal, agentId: credential.agent_id, orgId: credential.org_id, secret: credential.agent_secret, appVersion: pkg.version }).queue();
      console.log(queue.length ? 'Queue:' : 'Queue: empty');
      for (const item of queue) console.log(`  ${item.site_name ?? item.site_id}  ${item.kind}  ${item.status}  ${item.runner?.type === 'agent' ? `agent ${item.runner.name ?? ''}` : item.runner?.type ?? '-'}${item.stage ? `  ${item.stage}` : ''}`);
    }
  } else if (command === 'run') {
    const lock = await acquireRunLock(dir);
    if (values.concurrency) { service.settings = await service.settingsStore.load(); await service.setConcurrency(values.concurrency); }
    await service.init();
    if (!service.credential) throw Object.assign(Error(service.error ?? 'Not signed in. Run `typeroll-build-agent login` first.'), { exitCode: EXIT_SIGN_IN });
    let stops = 0;
    const finish = async (force, code) => {
      await service.stopAgent({ force });
      service.close();
      await lock.release();
      process.exit(code);
    };
    const stop = async () => {
      stops++;
      if (stops === 1) log('Stopping: no new builds; waiting for running builds to finish (Ctrl-C again to stop them now).');
      if (stops > 2) process.exit(130);
      await finish(stops > 1, 0);
    };
    process.on('SIGINT', stop);
    // A service stop or a shutdown does not wait for a build: its step is handed back.
    process.on('SIGTERM', () => { stops = 2; log('Stopping: running builds are handed back.'); finish(true, 0); });
    const ended = () => { log('This sign-in has ended. Run: typeroll-build-agent logout, then: typeroll-build-agent login'); finish(true, EXIT_SIGN_IN); };
    if (service.agent?.revoked) setImmediate(ended); else service.agent?.on('revoked', () => setImmediate(ended));
    // No self-replacement: stop claiming (the agent does) and say exactly how to upgrade.
    service.on('update-required', gate => {
      log(`This agent (${pkg.version}) is below the minimum version ${gate.min_version ?? '?'} the Typeroll server accepts. It builds nothing until it is upgraded${gate.latest_version ? ` to ${gate.latest_version}` : ''}. The queue is still shown. Upgrade with:`);
      console.log(`  ${upgradeInstructions({ latest: gate.latest_version, repositoryRoot })}`);
      console.log('  then restart: typeroll-build-agent run');
    });
    log(`Building for Organization ${service.credential.org_id} with ${service.concurrency} slot(s); engine ${service.engine.engine ?? 'missing'}, image ${service.image.state}`);
  }
} catch (error) { console.error(`typeroll-build-agent: ${error.message}`); process.exit(error.exitCode ?? 1); }
