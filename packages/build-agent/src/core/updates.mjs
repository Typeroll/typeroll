import { EventEmitter } from 'node:events';
import { isNewer, validVersion } from './versions.mjs';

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

/** The newest published `build-agent-v*` release, for when no coordinator has said which version is current. */
export async function latestReleaseVersion(fetchImpl = fetch) {
  const response = await fetchImpl(`https://api.github.com/repos/${RELEASE_OWNER}/${RELEASE_REPO}/releases?per_page=100`, {
    headers: { Accept: 'application/vnd.github+json' }, redirect: 'follow', signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw Error(`GitHub releases answered HTTP ${response.status}`);
  let latest = null;
  for (const release of await response.json()) {
    const version = /^build-agent-v(.+)$/.exec(release?.tag_name ?? '')?.[1];
    if (release.draft || release.prerelease || !validVersion(version)) continue;
    if (!latest || isNewer(version, latest)) latest = version;
  }
  return latest;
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
 * status: disabled | idle | checking | up_to_date | downloading |
 * waiting_for_builds | installing | error
 */
export class UpdateController extends EventEmitter {
  /**
   * @param {{ currentVersion: string, updater?: any, disabledReason?: string | null, serverLatest?: () => string | null, githubLatest?: () => Promise<string | null>,
   *   isBuilding: () => boolean, drain: () => Promise<void>, resume?: () => Promise<void>, interval?: number, setIntervalImpl?: typeof setInterval, clearIntervalImpl?: typeof clearInterval, now?: () => number, log?: (message: string) => void }} options
   */
  constructor({ currentVersion, updater, disabledReason = null, serverLatest = () => null, githubLatest = () => latestReleaseVersion(), isBuilding, drain, resume = async () => {},
    interval = UPDATE_CHECK_INTERVAL_MS, setIntervalImpl = setInterval, clearIntervalImpl = clearInterval, now = Date.now, log = () => {} }) {
    super();
    Object.assign(this, { currentVersion, updater, serverLatest, githubLatest, isBuilding, drain, resume, interval, setIntervalImpl, clearIntervalImpl, now, log });
    this.state = disabledReason ? { status: 'disabled', current: currentVersion, reason: disabledReason } : { status: 'idle', current: currentVersion };
    if (!disabledReason) {
      updater.on('download-progress', progress => this.#set({ status: 'downloading', version: this.state.version, progress: Math.round(Number(progress?.percent ?? 0)) / 100 }));
      updater.on('update-downloaded', info => { this.#set({ status: 'downloaded', version: info?.version ?? this.state.version }); this.install().catch(error => this.#fail(error)); });
      updater.on('update-not-available', () => this.#set({ status: 'up_to_date', checked_at: this.now() }));
      updater.on('error', error => this.#fail(error));
    }
  }

  get disabled() { return this.state.status === 'disabled'; }
  get busy() { return ['checking', 'downloading', 'downloaded', 'waiting_for_builds', 'installing'].includes(this.state.status); }

  #set(patch) { this.state = { current: this.currentVersion, ...patch }; this.emit('change', this.state); }
  #fail(error) {
    const drained = ['waiting_for_builds', 'installing'].includes(this.state.status);
    this.log(`update failed: ${error?.message ?? error}`);
    this.#set({ status: 'error', version: this.state.version, error: String(error?.message ?? error).split('\n')[0].slice(0, 300), checked_at: this.now() });
    // An install that failed after the agent stopped claiming (an unsigned macOS app cannot update itself) builds again.
    if (drained) this.resume().catch(() => {});
  }

  /** Which version to move to: the coordinator's latest if it named one, otherwise the newest release. */
  async latest() {
    const fromServer = this.serverLatest();
    if (validVersion(fromServer)) return fromServer;
    return this.githubLatest();
  }

  async check() {
    if (this.disabled || this.busy) return this.state;
    this.#set({ status: 'checking' });
    try {
      const latest = await this.latest();
      if (!isNewer(latest, this.currentVersion)) { this.#set({ status: 'up_to_date', latest, checked_at: this.now() }); return this.state; }
      this.log(`update ${latest} available; downloading`);
      this.#set({ status: 'downloading', version: latest, progress: 0 });
      this.updater.setFeedURL({ provider: 'generic', url: releaseFeedUrl(latest) });
      await this.updater.checkForUpdates();
    } catch (error) { this.#fail(error); }
    return this.state;
  }

  /** Install once nothing is building: stop claiming, let running builds finish, restart. */
  async install() {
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
    if (isNewer(gate?.latest_version, this.currentVersion) && !this.busy) this.check();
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
  const target = validVersion(latest) ? releaseTag(latest) : null;
  if (repositoryRoot && target) return `git -C ${JSON.stringify(repositoryRoot)} fetch origin tag ${target} && git -C ${JSON.stringify(repositoryRoot)} checkout ${target} && npm --prefix ${JSON.stringify(repositoryRoot)} ci`;
  if (repositoryRoot) return `git -C ${JSON.stringify(repositoryRoot)} pull && npm --prefix ${JSON.stringify(repositoryRoot)} ci`;
  return target ? `Install the Typeroll Build Agent ${latest} from ${releasePage(latest)}` : `Install the latest Typeroll Build Agent from https://github.com/${RELEASE_OWNER}/${RELEASE_REPO}/releases`;
}
