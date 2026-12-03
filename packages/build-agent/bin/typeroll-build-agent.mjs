#!/usr/bin/env node
// Headless Typeroll Build Agent: `login`, `run`, `status`, `logout`.
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { AgentClient } from '../src/core/api.mjs';
import { openSystemBrowser } from '../src/core/browser.mjs';
import { detectEngine } from '../src/core/container.mjs';
import { FileCredentialStore, SettingsStore } from '../src/core/credentials.mjs';
import { configDirectory } from '../src/core/paths.mjs';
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
           --name <name>         Name shown in Typeroll (default: this computer's name)
  run      Build until interrupted (Ctrl-C finishes running builds; twice stops and hands them back)
           --concurrency <n>     Parallel builds, 1-8
  status   Show the sign-in, the container engine and the Organization queue
  logout   Forget this computer's agent credential

Environment: TYPEROLL_BUILD_AGENT_HOME overrides the configuration directory.`;

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  portal: { type: 'string' }, scope: { type: 'string' }, name: { type: 'string' }, concurrency: { type: 'string' }, help: { type: 'boolean', short: 'h' },
} });
const command = positionals[0];
if (values.help || !['login', 'run', 'status', 'logout'].includes(command)) { console.log(usage); process.exit(command || values.help ? 0 : 2); }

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
    await service.signIn({ portal: values.portal, scopeType: values.scope ?? 'organization', name: values.name, onUrl: url => console.log(url), start: false });
    const { credential } = service.snapshot();
    console.log(`Registered agent ${credential.agent_id} for ${credential.site_id ? `Site ${credential.site_name ?? credential.site_id} in ` : ''}Organization ${credential.org_name ?? credential.org_id}. Start building with: typeroll-build-agent run`);
  } else if (command === 'logout') {
    await new FileCredentialStore(path.join(dir, 'agent-credential.json')).clear();
    console.log('Signed out. Remove the agent in the Organization settings to revoke it on the server as well.');
  } else if (command === 'status') {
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
    if (values.concurrency) { service.settings = await service.settingsStore.load(); await service.setConcurrency(values.concurrency); }
    await service.init();
    if (!service.credential) throw Error('Not signed in. Run `typeroll-build-agent login` first.');
    let stops = 0;
    const stop = async () => {
      stops++;
      if (stops === 1) log('Stopping: no new builds; waiting for running builds to finish (Ctrl-C again to stop them now).');
      if (stops > 2) process.exit(130);
      await service.stopAgent({ force: stops > 1 });
      service.close();
      process.exit(0);
    };
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
    // No self-replacement: stop claiming (the agent does) and say exactly how to upgrade.
    service.on('update-required', gate => {
      log(`This agent (${pkg.version}) is below the minimum version ${gate.min_version ?? '?'} the Typeroll server accepts. It builds nothing until it is upgraded${gate.latest_version ? ` to ${gate.latest_version}` : ''}. The queue is still shown. Upgrade with:`);
      console.log(`  ${upgradeInstructions({ latest: gate.latest_version, repositoryRoot })}`);
      console.log('  then restart: typeroll-build-agent run');
    });
    log(`Building for Organization ${service.credential.org_id} with ${service.concurrency} slot(s); engine ${service.engine.engine ?? 'missing'}, image ${service.image.state}`);
  }
} catch (error) { console.error(`typeroll-build-agent: ${error.message}`); process.exitCode = 1; }
