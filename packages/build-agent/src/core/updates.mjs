import { EventEmitter } from 'node:events';
import { shellQuote } from './shell.mjs';
import { macAppBundle, macSignature, windowsSignature } from './signature.mjs';
import { isNewer, stableVersion } from './versions.mjs';

export const RELEASE_OWNER = 'Typeroll';
export const RELEASE_REPO = 'typeroll';
export const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60_000;
/** Each app version is its own GitHub release in the Core repository. */
export const releaseTag = version => `build-agent-v${version}`;
export const releasePage = version => `https://github.com/${RELEASE_OWNER}/${RELEASE_REPO}/releases/tag/${releaseTag(version)}`;
/**
 * electron-updater's generic feed for one release. The GitHub provider cannot
 * be used: it follows the repository's single "latest" release, which is
 * Core's, so the agent names the release itself.
 */
export const releaseFeedUrl = version => `https://github.com/${RELEASE_OWNER}/${RELEASE_REPO}/releases/download/${releaseTag(version)}/`;

/** A build agent release tag: `build-agent-v` and a plain MAJOR.MINOR.PATCH, never a prerelease. */
export const RELEASE_TAG = /^build-agent-v(\d+\.\d+\.\d+)$/;
/** The release page of one version, only for a stable version. */
export const releasePageUrl = version => stableVersion(version) ? releasePage(version) : null;

/** The newest published `build-agent-v<semver>` release, never a draft or prerelease. */
export async function latestReleaseVersion(fetchImpl = fetch) {
  const response = await fetchImpl(`https://api.github.com/repos/${RELEASE_OWNER}/${RELEASE_REPO}/releases?per_page=100`, {
    headers: { Accept: 'application/vnd.github+json' }, redirect: 'follow', signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw Error(`GitHub releases answered HTTP ${response.status}`);
  const releases = await response.json();
  let latest = null;
  for (const release of Array.isArray(releases) ? releases : []) {
    const version = RELEASE_TAG.exec(typeof release?.tag_name === 'string' ? release.tag_name : '')?.[1];
    if (release.draft !== false || release.prerelease !== false || !stableVersion(version)) continue;
    if (!latest || isNewer(version, latest)) latest = version;
  }
  return latest;
}

/** electron-updater could not find the release's update file (the release or its asset is not there yet). */
export const feedMissing = error => error?.code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' || /HttpError: 404\b|\b404 Not Found\b/.test(String(error?.message ?? ''));

/**
 * How this copy of the app may update itself:
 * - `auto`: download and install releases (electron-updater);
 * - `notify`: say a newer release exists and link to it, never download it;
 * - `disabled`: do not look.
 * Linux never updates itself (the deb would be installed with pkexec and the
 * AppImage is unsigned). macOS and Windows update only a copy whose signature
 * the operating system verifies as Autopilot Sverige AB's (see signature.mjs).
 * @param {{ platform: string, packaged: boolean, env?: NodeJS.ProcessEnv, signature: () => Promise<{ ok: boolean, reason?: string }> }} input
 * @returns {Promise<{ mode: 'auto' | 'notify' | 'disabled', reason: string | null }>}
 */
export async function updatePolicy({ platform, packaged, env = process.env, signature }) {
  if (!packaged) return { mode: 'disabled', reason: 'Development build: update by rebuilding.' };
  if (env.TYPEROLL_BUILD_AGENT_UPDATES === 'off') return { mode: 'disabled', reason: 'Turned off with TYPEROLL_BUILD_AGENT_UPDATES=off.' };
  if (platform === 'linux') return { mode: 'notify', reason: 'This app does not update itself on Linux. Download new versions from the release page.' };
  if (platform !== 'darwin' && platform !== 'win32') return { mode: 'notify', reason: 'This app does not update itself here.' };
  let checked;
  try { checked = await signature(); } catch (error) { checked = { ok: false, reason: `Its signature could not be checked (${error?.message ?? error}).` }; }
  if (checked?.ok === true) return { mode: 'auto', reason: null };
  return { mode: 'notify', reason: `${checked?.reason ?? 'This copy is not signed.'} It cannot update itself; download new versions from the release page.` };
}

/** The signature check for the running app on this platform. */
export function runningAppSignature({ platform = process.platform, execPath = process.execPath, resourcesPath = process.resourcesPath, exec } = {}) {
  if (platform === 'darwin') return () => macSignature(macAppBundle(execPath), ...(exec ? [exec] : []));
  if (platform === 'win32') return () => windowsSignature(execPath, { resourcesPath, ...(exec ? { exec } : {}) });
  return async () => ({ ok: false, reason: 'No signature check on this platform.' });
}

/**
 * Keeps the app current. Checks at start and every four hours, and at once
 * when the coordinator names a newer version. Downloads in the background;
 * once downloaded, stops claiming, lets running builds finish, then restarts
 * into the new version, whose own image is built on start.
 *
 * `updater` is electron-updater's autoUpdater (or a stand-in in tests):
 * setFeedURL, checkForUpdates, quitAndInstall, and the events
 * download-progress, update-downloaded, update-not-available and error.
 *
 * In `notify` mode (Linux, and macOS or Windows copies that are not the
 * signed release) it only reports a newer release and its page; the updater
 * is never used.
 *
 * status: disabled | idle | checking | up_to_date | available | downloading |
 * waiting_for_builds | installing | error
 */
export class UpdateController extends EventEmitter {
  /**
   * @param {{ currentVersion: string, updater?: any, disabledReason?: string | null, serverLatest?: () => string | null, githubLatest?: () => Promise<string | null>,
   *   isBuilding: () => boolean, drain: () => Promise<void>, resume?: () => Promise<void>, interval?: number, setIntervalImpl?: typeof setInterval, clearIntervalImpl?: typeof clearInterval, now?: () => number, log?: (message: string) => void }} options
   */
  constructor({ currentVersion, updater, mode = 'auto', disabledReason = null, notice = null, serverLatest = () => null, githubLatest = () => latestReleaseVersion(), isBuilding, drain, resume = async () => {},
    interval = UPDATE_CHECK_INTERVAL_MS, setIntervalImpl = setInterval, clearIntervalImpl = clearInterval, now = Date.now, log = () => {} }) {
    super();
    if (disabledReason) mode = 'disabled';
    if (!['auto', 'notify', 'disabled'].includes(mode)) throw new TypeError(`Unknown update mode ${mode}`);
    Object.assign(this, { currentVersion, updater, mode, notice, serverLatest, githubLatest, isBuilding, drain, resume, interval, setIntervalImpl, clearIntervalImpl, now, log });
    this.state = mode === 'disabled' ? { status: 'disabled', current: currentVersion, reason: disabledReason ?? notice } : { status: 'idle', current: currentVersion, ...(notice ? { notice } : {}) };
    if (mode === 'auto') {
      updater.on('download-progress', progress => this.#set({ status: 'downloading', version: this.state.version, progress: Math.round(Number(progress?.percent ?? 0)) / 100 }));
      updater.on('update-downloaded', info => { this.#set({ status: 'downloaded', version: info?.version ?? this.state.version }); this.install().catch(error => this.#fail(error)); });
      updater.on('update-not-available', () => this.#set({ status: 'up_to_date', checked_at: this.now() }));
      // A failed check is handled where it was started (it may fall back to another release); later errors are download or install failures.
      updater.on('error', error => { if (!this.checking) this.#fail(error); });
    }
  }

  get disabled() { return this.mode === 'disabled'; }
  get busy() { return ['checking', 'downloading', 'downloaded', 'waiting_for_builds', 'installing'].includes(this.state.status); }

  #set(patch) { this.state = { current: this.currentVersion, ...(this.notice ? { notice: this.notice } : {}), ...patch }; this.emit('change', this.state); }
  #fail(error) {
    const drained = ['waiting_for_builds', 'installing'].includes(this.state.status);
    this.log(`update failed: ${error?.message ?? error}`);
    this.#set({ status: 'error', version: this.state.version, error: String(error?.message ?? error).split('\n')[0].slice(0, 300), checked_at: this.now() });
    // An install that failed after the agent stopped claiming (an unsigned macOS app cannot update itself) builds again.
    if (drained) this.resume().catch(() => {});
  }

  /** Which version to move to: the coordinator's latest if it named a stable release, otherwise the newest stable release on GitHub. */
  async latest() {
    const fromServer = this.serverLatest();
    if (stableVersion(fromServer)) return fromServer;
    const fromGitHub = await this.githubLatest();
    return stableVersion(fromGitHub) ? fromGitHub : null;
  }

  async #download(version) {
    this.log(`update ${version} available; downloading`);
    this.#set({ status: 'downloading', version, progress: 0 });
    this.updater.setFeedURL({ provider: 'generic', url: releaseFeedUrl(version) });
    this.checking = true;
    try { await this.updater.checkForUpdates(); } finally { this.checking = false; }
  }

  async check() {
    if (this.disabled || this.busy) return this.state;
    this.#set({ status: 'checking' });
    try {
      const latest = await this.latest();
      if (!isNewer(latest, this.currentVersion)) { this.#set({ status: 'up_to_date', latest, checked_at: this.now() }); return this.state; }
      if (this.mode === 'notify') { this.#set({ status: 'available', version: latest, url: releasePageUrl(latest), checked_at: this.now() }); return this.state; }
      try { await this.#download(latest); }
      catch (error) {
        // The coordinator may name a version whose release (or this platform's update file) is not published yet: take the newest release GitHub has.
        if (!feedMissing(error)) throw error;
        const published = await this.githubLatest();
        if (!stableVersion(published) || published === latest || !isNewer(published, this.currentVersion)) throw error;
        this.log(`update ${latest} is not published yet; using ${published}`);
        await this.#download(published);
      }
    } catch (error) { this.#fail(error); }
    return this.state;
  }

  /** Install once nothing is building: stop claiming, let running builds finish, restart. */
  async install() {
    if (this.mode !== 'auto') return;
    if (this.isBuilding()) {
      this.#set({ status: 'waiting_for_builds', version: this.state.version });
      this.log(`update ${this.state.version} downloaded; no new builds start, installing after the running ones finish`);
    }
    await this.drain();
    this.#set({ status: 'installing', version: this.state.version });
    this.updater.quitAndInstall(true, true);
  }

  /** The coordinator's version gate changed: a newer latest, or this version is now too old. */
  onServerVersion(gate) {
    if (stableVersion(gate?.latest_version) && isNewer(gate.latest_version, this.currentVersion) && !this.busy) this.check();
  }

  start() {
    if (this.disabled) return this;
    this.check();
    this.timer = this.setIntervalImpl(() => this.check(), this.interval);
    this.timer?.unref?.();
    return this;
  }

  stop() { if (this.timer) this.clearIntervalImpl(this.timer); }
}

/**
 * What a headless agent prints when the coordinator requires a newer version.
 * The CLI never replaces itself: from a Core checkout it names the git and npm
 * commands, otherwise the release to install.
 */
export function upgradeInstructions({ latest, repositoryRoot }) {
  const target = stableVersion(latest) ? releaseTag(latest) : null;
  const root = repositoryRoot ? shellQuote(repositoryRoot) : null;
  if (root && target) return `git -C ${root} fetch origin tag ${target} && git -C ${root} checkout ${target} && npm --prefix ${root} ci`;
  if (root) return `git -C ${root} pull && npm --prefix ${root} ci`;
  return target ? `Install the Typeroll Build Agent ${latest} from ${releasePage(latest)}` : `Install the latest Typeroll Build Agent from https://github.com/${RELEASE_OWNER}/${RELEASE_REPO}/releases`;
}
