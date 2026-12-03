import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { decodeWindowsOutput, detectEnvironment, hasSubordinateIds, linuxDistribution } from '../src/core/setup/detect.mjs';
import { DOCKER_DESKTOP_LICENSE, sandboxExplanation, setupPlan } from '../src/core/setup/plan.mjs';
import { LIMA_HOST_BLOCK_SCRIPT, LIMA_PORT_FORWARDS, PINNED, displayCommand, displayCommands, downloadVerified, elevatedWslInstall, limaCommands, limaDockerWrapper, limaInstallCommand, linuxInstallCommands, managedPaths, nextFreeSubordinateRange, pkexec, subordinateIdsCommand, windowsPodmanCommands, limaHomeFor } from '../src/core/setup/runtimes.mjs';
import { shellQuote } from '../src/core/shell.mjs';
import { SetupAssistant } from '../src/core/setup/assistant.mjs';

/** A computer described by command answers; anything unlisted is "not installed". */
const machine = (answers, files = {}) => ({
  calls: [],
  run(binary, args) { const key = [binary, ...args].join(' '); this.calls.push(key); const found = Object.entries(answers).find(([prefix]) => key.startsWith(prefix)); return Promise.resolve(found ? { stdout: '', stderr: '', code: 0, ...found[1] } : { code: null, stdout: '', stderr: '', error: 'ENOENT' }); },
  exists: name => Promise.resolve(name in files), readFile: name => Promise.resolve(files[name] ?? null),
});
const detectOn = (platform, computer, extra = {}) => detectEnvironment({ platform, arch: 'arm64', user: 'ada', uid: 1000, run: (b, a) => computer.run(b, a), exists: computer.exists, readFile: computer.readFile, ...extra });

test('detection never prompts: only non-interactive commands', async () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const computer = machine({});
    await detectOn(platform, computer);
    assert.ok(computer.calls.every(call => !/^sudo (?!-n true$)/.test(call) && !/^(\/usr\/bin\/)?pkexec /.test(call) || call === '/usr/bin/pkexec --version'), `${platform}: ${computer.calls.join(', ')}`);
    assert.ok(!computer.calls.some(call => /RunAs|Start-Process/.test(call)));
  }
});

test('macOS: a non-admin without an engine is recommended the managed runtime, Docker Desktop is listed with its license', async () => {
  const env = await detectOn('darwin', machine({ 'id -Gn': { stdout: 'staff everyone localaccounts' } }, { '/Applications/Docker.app': true }));
  assert.equal(env.admin.is_admin, false);
  assert.deepEqual(env.engines.map(engine => [engine.name, engine.running]), [['docker-desktop', false]]);
  const plan = setupPlan(env);
  assert.equal(plan.status, 'action_needed');
  assert.equal(plan.recommended, 'install:lima');
  const lima = plan.paths.find(entry => entry.id === 'install:lima');
  assert.equal(lima.needs_admin, false);
  assert.match(lima.summary, /48 MB, checksum-verified/);
  assert.deepEqual(plan.paths.find(entry => entry.id === 'start:docker-desktop').notes, [DOCKER_DESKTOP_LICENSE]);
});

test('macOS: running Colima, OrbStack or Podman machines are offered for use first', async () => {
  const env = await detectOn('darwin', machine({ 'id -Gn': { stdout: 'staff admin' }, 'docker --version': { stdout: 'Docker version 29.7.2' }, 'docker info': { stdout: '{"ServerVersion":"29.5.2"}' },
    'docker context show': { stdout: 'colima\n' }, 'colima version': { stdout: 'colima version 0.9.1' }, 'colima status': {}, 'podman --version': { stdout: 'podman version 6.2.1' },
    'podman machine list': { stdout: '[{"Name":"podman-machine-default","Running":false}]' } }));
  assert.equal(env.admin.is_admin, true);
  assert.deepEqual(env.engines.map(engine => [engine.name, engine.running]), [['colima', true], ['podman', false]]);
  const plan = setupPlan(env);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.recommended, 'use:colima');
  assert.equal(plan.paths.find(entry => entry.id === 'start:podman').steps[0].command, 'podman machine start');
});

test('Windows: admin enables WSL 2 through UAC after a click; non-admins get a message for IT; Podman waits for WSL', async () => {
  const utf16 = value => [...value].join('\u0000');
  const adminGroups = 'BUILTIN\\Administrators Alias S-1-5-32-544 Group used for deny only';
  const admin = await detectOn('win32', machine({ 'whoami /groups': { stdout: adminGroups }, 'wsl --status': { code: 1, stdout: utf16('WSL is not installed') }, systeminfo: { stdout: 'Virtualization Enabled In Firmware: Yes' } }));
  assert.deepEqual([admin.admin.is_admin, admin.admin.elevated, admin.wsl.installed, admin.wsl.virtualization], [true, false, false, 'enabled']);
  const plan = setupPlan(admin);
  assert.equal(plan.recommended, 'wsl:enable');
  assert.equal(plan.paths.find(entry => entry.id === 'wsl:enable').steps[0].command, 'wsl.exe --install --no-distribution');
  assert.equal(plan.paths.find(entry => entry.id === 'install:podman').available, false);
  assert.deepEqual(elevatedWslInstall(), ['powershell.exe', ['-NoProfile', '-Command', "Start-Process -FilePath wsl.exe -ArgumentList '--install','--no-distribution' -Verb RunAs -Wait"]]);

  const user = await detectOn('win32', machine({ 'whoami /groups': { stdout: 'BUILTIN\\Users Alias S-1-5-32-545' }, 'wsl --status': { code: 1 }, systeminfo: { stdout: 'Virtualization Enabled In Firmware: No' } }));
  const userPlan = setupPlan(user);
  assert.equal(userPlan.recommended, 'wsl:ask-it');
  const ask = userPlan.paths.find(entry => entry.id === 'wsl:ask-it');
  assert.match(ask.notes[0], /wsl\.exe --install --no-distribution/);
  assert.match(ask.notes[1], /firmware/);

  const ready = await detectOn('win32', machine({ 'whoami /groups': { stdout: 'BUILTIN\\Users S-1-5-32-545' }, 'wsl --status': { stdout: utf16('Default Version: 2') }, systeminfo: { stdout: 'A hypervisor has been detected.' } }));
  assert.equal(ready.wsl.default_version, 2);
  assert.equal(setupPlan(ready).recommended, 'install:podman');
  assert.equal(decodeWindowsOutput('a\u0000b\r\n'), 'ab\n');
});

test('Linux: sudo users get the exact package command, others a message; docker group is flagged root-equivalent', async () => {
  const ubuntu = 'ID=ubuntu\nID_LIKE=debian\nPRETTY_NAME="Ubuntu 24.04 LTS"\n';
  const sudoer = await detectOn('linux', machine({ 'id -Gn': { stdout: 'ada sudo' }, '/usr/bin/pkexec --version': { stdout: 'pkexec version 124' } }, { '/etc/os-release': ubuntu }), {});
  assert.deepEqual([sudoer.admin.is_admin, sudoer.admin.passwordless_sudo, sudoer.admin.pkexec, sudoer.distribution.package_manager], [true, false, true, 'apt']);
  const plan = setupPlan(sudoer);
  assert.equal(plan.recommended, 'linux:install-podman');
  assert.equal(plan.paths[0].steps[0].command, 'sudo apt-get update && sudo apt-get install -y podman uidmap slirp4netns passt', 'apt refreshes its package lists first');
  for (const [manager, command] of [['dnf', 'dnf install -y podman passt'], ['zypper', 'zypper --non-interactive install podman passt'], ['pacman', 'pacman -S --needed --noconfirm podman passt']])
    assert.equal(displayCommands(linuxInstallCommands(manager)), command);

  const user = await detectOn('linux', machine({ 'id -Gn': { stdout: 'ada docker' }, 'docker --version': { stdout: 'Docker version 27.0.1' }, 'docker info': { code: 1 } }, { '/etc/os-release': 'ID=fedora\n' }));
  assert.equal(user.admin.can_elevate, false);
  assert.equal(user.docker.docker_group, true);
  const userPlan = setupPlan(user);
  assert.equal(userPlan.recommended, 'linux:ask-admin');
  assert.match(userPlan.paths.find(entry => entry.id === 'linux:ask-admin').notes[0], /sudo dnf install -y podman passt/);
  const missing = await detectOn('linux', machine({ 'id -Gn': { stdout: 'ada' } }, {}));
  assert.equal(missing.engines.length, 0);
});

test('Linux: pkexec and every tool run by absolute path; several commands share one prompt', () => {
  assert.deepEqual(pkexec(linuxInstallCommands('dnf')), ['/usr/bin/pkexec', ['/usr/bin/dnf', 'install', '-y', 'podman', 'passt']]);
  assert.deepEqual(pkexec(linuxInstallCommands('apt')), ['/usr/bin/pkexec', ['/bin/sh', '-c', '/usr/bin/apt-get update && /usr/bin/apt-get install -y podman uidmap slirp4netns passt']]);
  assert.deepEqual(pkexec([subordinateIdsCommand('ada')]), ['/usr/bin/pkexec', ['/usr/sbin/usermod', '--add-subuids', '100000-165535', '--add-subgids', '100000-165535', 'ada']]);
  assert.throws(() => pkexec([['bash', ['-c', 'id']]]), TypeError, 'only known tools');
});

test('Linux: installed Podman without subordinate ids is prepared before use', async () => {
  const env = await detectOn('linux', machine({ 'id -Gn': { stdout: 'ada wheel' }, 'podman --version': { stdout: 'podman version 5.6.0' }, 'newuidmap --help': { code: 1 } },
    { '/etc/os-release': 'ID=fedora', '/etc/subuid': 'someone:100000:65536\n', '/etc/subgid': '' }));
  assert.deepEqual(env.rootless, { subuid: false, subgid: false, newuidmap: false, ready: false, files: { subuid: 'someone:100000:65536\n', subgid: '' } });
  const plan = setupPlan(env);
  // someone already has 100000-165535 in /etc/subuid: the next free range is used; /etc/subgid is empty.
  assert.equal(plan.paths.find(entry => entry.id === 'linux:subids').steps[0].command, 'sudo usermod --add-subuids 165536-231071 --add-subgids 100000-165535 ada');
  assert.deepEqual(subordinateIdsCommand('ada'), ['usermod', ['--add-subuids', '100000-165535', '--add-subgids', '100000-165535', 'ada']]);
  assert.equal(hasSubordinateIds('ada:100000:65536', 'ada', 1000), true);
  assert.equal(hasSubordinateIds('1000:100000:65536', 'ada', 1000), true);
  assert.equal(hasSubordinateIds('ada:100000:0', 'ada', 1000), false);
  assert.equal(linuxDistribution('ID=opensuse-tumbleweed\nID_LIKE="opensuse suse"').package_manager, 'zypper');
  assert.equal(linuxDistribution('ID=gentoo').package_manager, null);
});

test('subordinate id ranges never overlap an existing range', () => {
  assert.deepEqual(nextFreeSubordinateRange(''), { start: 100000, end: 165535 });
  assert.deepEqual(nextFreeSubordinateRange('a:100000:65536\nb:165536:65536\n'), { start: 231072, end: 296607 });
  assert.deepEqual(nextFreeSubordinateRange('a:300000:65536\n'), { start: 100000, end: 165535 }, 'a gap that fits is used');
  assert.deepEqual(nextFreeSubordinateRange('a:150000:10\n'), { start: 165536, end: 231071 }, 'an odd range ends the candidate; the next block in the usual layout follows');
  assert.deepEqual(nextFreeSubordinateRange('a:120000:100000\nbroken line\nb:x:y\n'), { start: 231072, end: 296607 });
  for (const content of ['a:100000:65536\nb:165536:65536\n', 'a:150000:10\n', 'a:120000:100000\n']) {
    const { start, end } = nextFreeSubordinateRange(content);
    for (const line of content.trim().split('\n')) { const [, from, size] = line.split(':').map(Number); assert.ok(end < from || start >= from + size, `${start}-${end} overlaps ${line}`); }
  }
});

test('Linux: without sudo the administrator gets the exact usermod command', async () => {
  const env = await detectOn('linux', machine({ 'id -Gn': { stdout: 'ada' }, 'podman --version': { stdout: 'podman version 5.6.0' } },
    { '/etc/os-release': 'ID=debian', '/etc/subuid': 'bob:100000:65536\n', '/etc/subgid': 'bob:100000:65536\n' }));
  const entry = setupPlan(env).paths.find(candidate => candidate.id === 'linux:ask-admin-subids');
  assert.equal(entry.steps[0].command, 'sudo usermod --add-subuids 165536-231071 --add-subgids 165536-231071 ada');
  assert.equal(entry.notes[0], 'Please add subordinate user and group ids for ada so it can run rootless Podman: sudo usermod --add-subuids 165536-231071 --add-subgids 165536-231071 ada');
  const odd = setupPlan({ ...env, user: 'ada; rm -rf /' }).paths.find(candidate => candidate.id === 'linux:ask-admin-subids');
  assert.equal(odd.steps[0].command, undefined, 'an account name usermod would not accept is never put in a command');
});

test('Windows: archive paths reach PowerShell as environment variables, never inside the command', () => {
  const data = "C:\\Users\\o'brien\\AppData\\Roaming\\Typeroll Build Agent";
  const commands = windowsPodmanCommands(data);
  assert.equal(commands.extract[1].at(-1), 'Expand-Archive -LiteralPath $env:TYPEROLL_ARCHIVE -DestinationPath $env:TYPEROLL_DESTINATION -Force');
  assert.ok(!commands.extract[1].join(' ').includes("o'brien"));
  assert.ok(commands.extractEnv.TYPEROLL_ARCHIVE.endsWith('podman.zip') && commands.extractEnv.TYPEROLL_DESTINATION.includes("o'brien"));
});

test('every download is pinned by https URL, size and SHA-256', () => {
  for (const [key, pin] of Object.entries(PINNED)) {
    assert.match(pin.url, /^https:\/\/github\.com\//, key);
    assert.match(pin.sha256, /^[a-f0-9]{64}$/, key);
    assert.ok(Number.isSafeInteger(pin.size) && pin.size > 1_000_000, key);
    assert.ok(pin.url.includes(pin.version), key);
  }
});

test('downloads keep nothing unless size and checksum match the pin', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-download-'));
  try {
    const bytes = Buffer.from('lima release bytes');
    const pin = { name: 'Test', url: 'https://github.com/x/y/releases/download/v1/file.tar.gz', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    const fetchImpl = async () => new Response(bytes);
    const progress = [];
    const result = await downloadVerified(pin, path.join(dir, 'file.tar.gz'), { fetchImpl, onProgress: value => progress.push(value) });
    assert.equal(result.sha256, pin.sha256);
    assert.deepEqual(progress.at(-1), { received: bytes.length, total: bytes.length });
    await assert.rejects(downloadVerified({ ...pin, sha256: 'f'.repeat(64) }, path.join(dir, 'bad.tar.gz'), { fetchImpl }), /Checksum mismatch.*Nothing was installed/);
    await assert.rejects(downloadVerified({ ...pin, size: 3 }, path.join(dir, 'big.tar.gz'), { fetchImpl }), /larger than the pinned/);
    await assert.rejects(downloadVerified({ ...pin, sha256: undefined }, path.join(dir, 'x'), { fetchImpl }), /not pinned/);
    assert.deepEqual((await fs.readdir(dir)).sort(), ['file.tar.gz'], 'failed downloads leave nothing behind');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('the managed macOS runtime lives in the app data directory, its VM in a short folder of the same person', () => {
  const data = '/Users/ada/Library/Application Support/Typeroll Build Agent';
  const lima = limaCommands(data);
  // macOS refuses a socket path of 104 bytes or more; Lima's longest one is ssh.sock.<16 digits> in the instance folder.
  assert.match(lima.env.LIMA_HOME.slice(os.homedir().length), /^\/\.typeroll-agent\/[a-f0-9]{8}$/);
  for (const name of ['ada', 'a-rather-long-account-name']) assert.ok(`${limaHomeFor(`/Users/${name}/Library/Application Support/Typeroll Build Agent`, `/Users/${name}`)}/typeroll/ssh.sock.1234567890123456`.length < 104);
  assert.equal(limaHomeFor('/short'), '/short/runtime/lima-home');
  assert.notEqual(limaHomeFor(data), limaHomeFor(`${data} 2`), 'one VM folder per data directory');
  assert.deepEqual(lima.create.slice(0, 1), [`${data}/runtime/lima/bin/limactl`]);
  assert.deepEqual(lima.create[1].filter(arg => !arg.startsWith('--set=')), ['create', '--tty=false', '--name=typeroll', '--vm-type=vz', '--cpus=4', '--memory=6', '--disk=60', '--mount-none', 'template:docker-rootful']);
  assert.deepEqual(lima.extract, ['/usr/bin/tar', ['-xzf', `${data}/runtime/downloads/lima.tar.gz`, '-C', `${data}/runtime/lima`]]);
  for (const value of [lima.limactl, managedPaths(data).bin]) assert.ok(value.startsWith(data) && !value.startsWith('/usr/local'));
  // Single-quoted for sh: a $ or backtick in the path never expands.
  assert.equal(limaDockerWrapper(data), `#!/bin/sh\n# Generated by the Typeroll Build Agent: Docker inside its own Lima VM.\nLIMA_HOME=${shellQuote(limaHomeFor(data))}\nexport LIMA_HOME\nexec '${data}/runtime/lima/bin/limactl' shell --workdir / typeroll sudo docker "$@"\n`);
  assert.match(limaDockerWrapper('/Users/x/$(touch y)`id`'), /LIMA_HOME='\/Users\/x\/\$\(touch y\)`id`\/runtime\/lima-home'/);
  assert.doesNotMatch(limaDockerWrapper(data), /"\/Users/, 'never JSON-quoted');
  assert.deepEqual(limaInstallCommand('/l/limactl', '/etc/typeroll-build-agent/seccomp-bubblewrap.json'), ['/l/limactl', ['shell', '--workdir', '/', 'typeroll', 'sudo', 'install', '-D', '-m', '0644', '/dev/stdin', '/etc/typeroll-build-agent/seccomp-bubblewrap.json']]);
});

test('the managed VM mounts nothing, forwards no port or socket, and blocks its containers from the Mac', () => {
  const set = limaCommands('/data').create[1].find(arg => arg.startsWith('--set='));
  assert.ok(set.startsWith(`--set=.portForwards = ${JSON.stringify(LIMA_PORT_FORWARDS)} | .provision += [`), 'the whole forward list is replaced (the template\'s Docker socket forward too)');
  assert.ok(LIMA_PORT_FORWARDS.length && LIMA_PORT_FORWARDS.every(rule => rule.ignore === true && rule.guestPortRange[0] === 1 && rule.guestPortRange[1] === 65535 && !rule.guestSocket && !rule.hostSocket));
  assert.ok(limaCommands('/data').create[1].includes('--mount-none'));
  assert.match(LIMA_HOST_BLOCK_SCRIPT, /iptables -I DOCKER-USER -d 192\.168\.5\.2\/32 -j REJECT/);
  // Run with a fake iptables that prints what it inserts; each insert goes on top, so the last line is the first rule.
  const script = /<<'SCRIPT'\n([\s\S]*?)\nSCRIPT\n/.exec(LIMA_HOST_BLOCK_SCRIPT)[1];
  const inserted = spawnSync('/bin/sh', ['-c', `iptables() { case "$1" in -C|-D|-N) return 1 ;; *) echo "$*" ;; esac; }\n${script.replace(/^#!.*\n/, '')}`], { encoding: 'utf8' });
  assert.deepEqual(inserted.stdout.trim().split('\n').reverse(), [...['tcp', 'udp'].map(proto => `-I DOCKER-USER -d 192.168.5.2/32 -p ${proto} -m conntrack --ctorigdstport 53 -j RETURN`), '-I DOCKER-USER -d 192.168.5.2/32 -j REJECT'],
    'name lookups pass (the VM\'s resolver has that address); everything else to the Mac is rejected');
  assert.match(LIMA_HOST_BLOCK_SCRIPT, /ExecStartPost=\/etc\/typeroll-build-agent\/block-host\.sh/, 'again after every Docker start');
});

test('sandbox results are explained', () => {
  assert.match(sandboxExplanation({ engine: 'podman', rootless: true, reason: 'bwrap: x' }), /Rootless Podman did not let the build sandbox start \(bwrap: x\)/);
  assert.match(sandboxExplanation({ engine: 'podman', rootless: true, reason: 'network rules cannot be installed: y' }), /keep build code off this computer's networks/);
  assert.match(sandboxExplanation({ engine: 'docker', reason: 'bwrap: setting up uid map: Operation not permitted' }), /SETFCAP/);
  assert.match(sandboxExplanation({ engine: 'docker', reason: 'bwrap: Creating new namespace failed' }), /emulated architecture/);
});

test('the assistant runs a path only when asked, persists progress and resumes after a restart', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-setup-'));
  try {
    const { SettingsStore } = await import('../src/core/credentials.mjs');
    const settings = new SettingsStore(path.join(dir, 'settings.json')), runs = [];
    let wsl = false;
    const env = () => ({ platform: 'win32', arch: 'x64', admin: { is_admin: true, can_elevate: true, how: 'admin' }, engines: [], wsl: { installed: wsl, virtualization: 'enabled' }, docker: {}, managed: null });
    const make = () => new SetupAssistant({ dataDir: dir, stateFile: path.join(dir, 'setup.json'), settings, platform: 'win32', arch: 'x64',
      refreshEngine: async () => {}, sandboxStatus: () => ({ sandbox: 'bubblewrap' }), detect: async () => env(),
      run: async (binary, args) => { runs.push([binary, ...args].join(' ')); return { code: 0, stdout: '' }; } });
    const assistant = make();
    await assistant.detect();
    assert.deepEqual(runs, [], 'detection and planning run nothing');
    assert.equal(assistant.state.plan.recommended, 'wsl:enable');
    await assistant.runPath('wsl:enable');
    assert.equal(assistant.state.status, 'needs_restart');
    assert.deepEqual(runs, ["powershell.exe -NoProfile -Command Start-Process -FilePath wsl.exe -ArgumentList '--install','--no-distribution' -Verb RunAs -Wait"]);
    assert.equal(JSON.parse(await fs.readFile(path.join(dir, 'setup.json'), 'utf8')).awaiting_restart, true);
    // After the restart: WSL is on, the saved path is finished and Podman is next.
    wsl = true;
    const resumed = make();
    await resumed.detect();
    assert.equal(resumed.state.notice, 'WSL 2 is on. Continue with Podman.');
    assert.equal(resumed.state.plan.recommended, 'install:podman');
    assert.equal(JSON.parse(await fs.readFile(path.join(dir, 'setup.json'), 'utf8')).awaiting_restart, false);
    await assert.rejects(resumed.runPath('wsl:ask-it'), /not available/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('using an existing engine saves the choice and probes the sandbox', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'typeroll-setup-'));
  try {
    const { SettingsStore } = await import('../src/core/credentials.mjs');
    const settings = new SettingsStore(path.join(dir, 'settings.json'));
    let refreshed, probed = { sandbox: 'unavailable', reason: 'bwrap: setting up uid map', explanation: 'x' };
    const assistant = new SetupAssistant({ dataDir: dir, stateFile: path.join(dir, 'setup.json'), settings, platform: 'linux', arch: 'x64',
      refreshEngine: async choice => { refreshed = choice; }, sandboxStatus: () => probed,
      detect: async () => ({ platform: 'linux', arch: 'x64', admin: { can_elevate: false }, engines: [{ name: 'podman', label: 'Podman', installed: true, running: true, rootless: true }], rootless: { ready: true }, docker: {}, managed: null }),
      run: async () => { throw Error('nothing runs'); } });
    await assistant.detect();
    assert.equal(assistant.state.plan.recommended, 'use:podman');
    await assistant.runPath('use:podman');
    assert.deepEqual(refreshed, { engine: 'podman', runtime: null });
    assert.equal((await settings.load()).engine, 'podman');
    assert.deepEqual([assistant.state.status, assistant.state.sandbox.sandbox], ['detected', 'unavailable'], 'an engine that cannot sandbox builds is not ready');
    probed = { sandbox: 'bubblewrap' };
    await assistant.runPath('use:podman');
    assert.deepEqual([assistant.state.status, assistant.state.sandbox.sandbox], ['ready', 'bubblewrap']);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
