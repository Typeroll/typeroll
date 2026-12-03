// A systemd user service for the headless agent on Linux: `service install`
// writes the unit for this copy of the agent, starts it and asks systemd to
// keep it running without a signed-in session (lingering).
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execCommand } from './process.mjs';

export const UNIT_NAME = 'typeroll-build-agent.service';
/** `run` ends with this (EX_CONFIG) when a person must sign in again; systemd then does not restart it. */
export const EXIT_SIGN_IN = 78;

/** A quoted systemd value: specifiers and variables are literal. */
export function unitQuote(value) {
  const text = String(value);
  if (/[\0\r\n]/.test(text)) throw new TypeError('A path cannot contain a line break');
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`;
}

/**
 * Stopping the service sends SIGTERM to the agent only (KillMode=mixed): it
 * stops its containers itself and hands their steps back. No NoNewPrivileges:
 * rootless Podman needs newuidmap.
 */
export function unitText({ node, script, home }) {
  // In ExecStart `$` starts a variable even in quotes; `$$` is a literal one.
  const command = [node, script].map(value => unitQuote(value).replace(/\$/g, '$$$$')).join(' ');
  return `[Unit]
Description=Typeroll Build Agent
Documentation=https://typeroll.com

[Service]
Type=exec
ExecStart=${command} run
Environment=${unitQuote(`TYPEROLL_BUILD_AGENT_HOME=${home}`)}
Restart=on-failure
RestartSec=30
RestartPreventExitStatus=${EXIT_SIGN_IN}
KillMode=mixed
TimeoutStopSec=90

[Install]
WantedBy=default.target
`;
}

export const unitPath = ({ env = process.env, home = os.homedir() } = {}) => path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'systemd', 'user', UNIT_NAME);

const firstLine = result => String(result.stderr || result.stdout || result.error || '').trim().split('\n')[0];

export class LinuxService {
  constructor({ exec = execCommand, disk = fs, platform = process.platform, uid = process.getuid?.(), user = os.userInfo().username, env = process.env, file = unitPath({ env }) } = {}) {
    Object.assign(this, { exec, disk, platform, uid, user, env, file });
  }

  #systemctl(...args) { return this.exec('systemctl', ['--user', ...args], { timeout: 60_000, env: this.env }); }

  #check() {
    if (this.platform !== 'linux') throw Error('The background service is for Linux. On macOS and Windows, use the app.');
    if (this.uid === 0) throw Error('Install the service as the user that builds, not as root.');
  }

  async #ask(...args) {
    const result = await this.#systemctl(...args);
    if (result.code !== 0) throw Error(`systemctl --user ${args.join(' ')}: ${firstLine(result)}${/bus|XDG_RUNTIME_DIR/i.test(firstLine(result)) ? ' Sign in as this user (for example with ssh), not with su or sudo.' : ''}`);
  }

  /** Write, enable and (re)start the unit. `lingering` is false when an administrator must turn it on. */
  async install({ node, script, home }) {
    this.#check();
    await this.disk.mkdir(path.dirname(this.file), { recursive: true });
    await this.disk.writeFile(this.file, unitText({ node, script, home }), { mode: 0o644 });
    await this.#ask('daemon-reload');
    await this.#ask('enable', UNIT_NAME);
    await this.#ask('restart', UNIT_NAME);
    const linger = await this.exec('loginctl', ['enable-linger', this.user], { timeout: 30_000, env: this.env });
    return { file: this.file, lingering: linger.code === 0, lingerCommand: `sudo loginctl enable-linger ${this.user}` };
  }

  async uninstall() {
    this.#check();
    const stopped = await this.#systemctl('disable', '--now', UNIT_NAME);
    await this.disk.rm(this.file, { force: true });
    await this.#ask('daemon-reload');
    return { stopped: stopped.code === 0 };
  }

  /** `active`, `inactive`, `failed` …, or null when it is not installed here. */
  async state() {
    if (this.platform !== 'linux') return null;
    try { await this.disk.access(this.file); } catch { return null; }
    return firstLine(await this.#systemctl('is-active', UNIT_NAME)) || 'unknown';
  }
}
