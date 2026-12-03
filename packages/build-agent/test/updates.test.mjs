import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { UpdateController, latestReleaseVersion, releaseFeedUrl, updatePolicy, upgradeInstructions } from '../src/core/updates.mjs';
import { compareVersions, isNewer, validVersion } from '../src/core/versions.mjs';

test('versions compare as semver', () => {
  assert.equal(compareVersions('0.1.0', '0.1.0'), 0);
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1);
  assert.equal(compareVersions('1.0.0-beta.1', '1.0.0'), -1);
  assert.equal(isNewer('0.2.0', '0.1.9'), true); assert.equal(isNewer('0.1.0', '0.1.0'), false); assert.equal(isNewer(null, '0.1.0'), false);
  assert.equal(validVersion('v0.1.0'), false); assert.throws(() => compareVersions('x', '0.1.0'), TypeError);
});

/** electron-updater's autoUpdater, scripted. */
function fakeUpdater({ offer } = {}) {
  const updater = new EventEmitter();
  Object.assign(updater, { feeds: [], installs: 0,
    setFeedURL(feed) { updater.feeds.push(feed); },
    async checkForUpdates() {
      if (!offer) { updater.emit('update-not-available', {}); return; }
      updater.emit('download-progress', { percent: 50 });
      setImmediate(() => updater.emit('update-downloaded', { version: offer }));
    },
    quitAndInstall() { updater.installs++; } });
  return updater;
}
/** Event loop turns, not milliseconds: a stalled CI machine runs a short timer before the updater's setImmediate. */
const settle = async () => { for (let turn = 0; turn < 20; turn++) await new Promise(resolve => setImmediate(resolve)); };

test('a newer release downloads, waits for running builds, then installs', async () => {
  const updater = fakeUpdater({ offer: '0.2.0' }), statuses = [];
  let building = true, drained = 0;
  const controller = new UpdateController({ currentVersion: '0.1.0', updater, serverLatest: () => '0.2.0', githubLatest: async () => { throw Error('not asked'); },
    isBuilding: () => building, drain: async () => { drained++; building = false; } });
  controller.on('change', state => statuses.push(state.status));
  await controller.check();
  await settle();
  assert.deepEqual(updater.feeds, [{ provider: 'generic', url: 'https://github.com/Typeroll/typeroll/releases/download/build-agent-v0.2.0/' }]);
  assert.deepEqual(statuses, ['checking', 'downloading', 'downloading', 'downloaded', 'waiting_for_builds', 'installing']);
  assert.equal(drained, 1, 'claiming stopped and running builds finished first');
  assert.equal(updater.installs, 1);
});

test('nothing newer leaves the app as it is; GitHub is asked only without a coordinator answer', async () => {
  const updater = fakeUpdater();
  let asked = 0;
  const controller = new UpdateController({ currentVersion: '0.2.0', updater, githubLatest: async () => { asked++; return '0.2.0'; }, isBuilding: () => false, drain: async () => {} });
  assert.equal((await controller.check()).status, 'up_to_date');
  assert.equal(asked, 1);
  assert.deepEqual(updater.feeds, []);
});

test('a failed install after draining resumes building on the current version', async () => {
  const updater = fakeUpdater({ offer: '0.2.0' });
  updater.quitAndInstall = () => updater.emit('error', Error('Could not get code signature for running application'));
  let resumed = 0;
  const controller = new UpdateController({ currentVersion: '0.1.0', updater, serverLatest: () => '0.2.0', isBuilding: () => false, drain: async () => {}, resume: async () => { resumed++; } });
  await controller.check(); await settle();
  assert.equal(controller.state.status, 'error');
  assert.match(controller.state.error, /code signature/);
  assert.equal(resumed, 1);
});

test('checks run at start, every four hours and when the coordinator names a newer version', async () => {
  const updater = fakeUpdater(), intervals = [];
  let checks = 0;
  const controller = new UpdateController({ currentVersion: '0.1.0', updater, githubLatest: async () => { checks++; return '0.1.0'; }, isBuilding: () => false, drain: async () => {},
    setIntervalImpl: (fn, ms) => { intervals.push(ms); return 1; }, clearIntervalImpl: () => {} });
  controller.start(); await settle();
  assert.deepEqual(intervals, [4 * 60 * 60_000]);
  assert.equal(checks, 1);
  controller.serverLatest = () => '0.3.0';
  controller.onServerVersion({ latest_version: '0.3.0', update_required: true });
  await settle();
  assert.equal(updater.feeds.at(-1).url, releaseFeedUrl('0.3.0'));
  controller.onServerVersion({ latest_version: '0.1.0' });
  assert.equal(updater.feeds.length, 1, 'an older or equal version starts nothing');
});

test('a development build never updates itself', async () => {
  const controller = new UpdateController({ currentVersion: '0.1.0', updater: undefined, disabledReason: 'Development build', isBuilding: () => false, drain: async () => {} });
  assert.equal((await controller.check()).status, 'disabled');
  controller.start();
});

test('the newest build-agent release is found among Core and MCP releases; drafts, prereleases and other tags are ignored', async () => {
  const published = tag => ({ tag_name: tag, draft: false, prerelease: false });
  const releases = [published('core-v0.3.80'), published('build-agent-v0.2.0'), { ...published('build-agent-v0.10.0'), prerelease: true }, published('build-agent-v0.3.0'),
    { ...published('build-agent-v0.4.0'), draft: true }, published('mcp-v1.0.0'), published('build-agent-v0.9.0-beta.1'), published('build-agent-v0.8.0x'), published('xbuild-agent-v0.7.0'),
    published('build-agent-v0.6.0/evil'), { tag_name: 'build-agent-v0.5.0' }];
  assert.equal(await latestReleaseVersion(async () => new Response(JSON.stringify(releases))), '0.3.0');
  await assert.rejects(latestReleaseVersion(async () => new Response('', { status: 403 })), /403/);
});

test('a prerelease the coordinator names is ignored; the newest stable release is used', async () => {
  const updater = fakeUpdater({ offer: '0.2.0' });
  let asked = 0;
  const controller = new UpdateController({ currentVersion: '0.1.0', updater, serverLatest: () => '0.3.0-beta.1', githubLatest: async () => { asked++; return '0.2.0'; }, isBuilding: () => false, drain: async () => {} });
  await controller.check(); await settle();
  assert.equal(asked, 1);
  assert.deepEqual(updater.feeds.map(feed => feed.url), [releaseFeedUrl('0.2.0')]);
  const prerelease = new UpdateController({ currentVersion: '0.1.0', updater: fakeUpdater(), githubLatest: async () => '0.4.0-rc.1', isBuilding: () => false, drain: async () => {} });
  assert.equal((await prerelease.check()).status, 'up_to_date', 'a prerelease from GitHub is never installed');
});

test('a coordinator version whose feed is missing falls back to the newest published release', async () => {
  const updater = fakeUpdater({ offer: '0.2.5' });
  const check = updater.checkForUpdates;
  updater.checkForUpdates = async () => {
    if (updater.feeds.at(-1).url === releaseFeedUrl('0.3.0')) {
      const error = Object.assign(Error('Cannot find channel "latest-mac.yml" update info: HttpError: 404'), { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' });
      updater.emit('error', error); throw error;
    }
    return check();
  };
  const controller = new UpdateController({ currentVersion: '0.1.0', updater, serverLatest: () => '0.3.0', githubLatest: async () => '0.2.5', isBuilding: () => false, drain: async () => {} });
  await controller.check(); await settle();
  assert.deepEqual(updater.feeds.map(feed => feed.url), [releaseFeedUrl('0.3.0'), releaseFeedUrl('0.2.5')]);
  assert.equal(controller.state.status, 'installing');
  assert.equal(updater.installs, 1);
  // Nothing newer published: the 404 is the error shown.
  const stuck = fakeUpdater();
  stuck.checkForUpdates = async () => { throw Object.assign(Error('HttpError: 404'), { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' }); };
  const none = new UpdateController({ currentVersion: '0.1.0', updater: stuck, serverLatest: () => '0.3.0', githubLatest: async () => '0.1.0', isBuilding: () => false, drain: async () => {} });
  assert.equal((await none.check()).status, 'error');
});

test('notify mode reports a newer release and its page, and never touches an updater', async () => {
  const controller = new UpdateController({ currentVersion: '0.1.0', mode: 'notify', notice: 'This app does not update itself on Linux.', githubLatest: async () => '0.2.0', isBuilding: () => false, drain: async () => { throw Error('never drains'); } });
  const state = await controller.check();
  assert.deepEqual({ status: state.status, version: state.version, url: state.url, notice: state.notice },
    { status: 'available', version: '0.2.0', url: 'https://github.com/Typeroll/typeroll/releases/tag/build-agent-v0.2.0', notice: 'This app does not update itself on Linux.' });
  await controller.install();
});

test('only a signed release updates itself: Linux and unsigned copies are told where to download', async () => {
  const signed = async () => ({ ok: true }), unsigned = async () => ({ ok: false, reason: 'This copy is not signed.' });
  assert.deepEqual(await updatePolicy({ platform: 'linux', packaged: true, env: {}, signature: signed }), { mode: 'notify', reason: 'This app does not update itself on Linux. Download new versions from the release page.' });
  assert.equal((await updatePolicy({ platform: 'darwin', packaged: true, env: {}, signature: signed })).mode, 'auto');
  assert.equal((await updatePolicy({ platform: 'win32', packaged: true, env: {}, signature: signed })).mode, 'auto');
  for (const platform of ['darwin', 'win32']) {
    const policy = await updatePolicy({ platform, packaged: true, env: {}, signature: unsigned });
    assert.equal(policy.mode, 'notify');
    assert.match(policy.reason, /not signed.*cannot update itself/);
  }
  assert.equal((await updatePolicy({ platform: 'darwin', packaged: true, env: {}, signature: async () => { throw Error('codesign missing'); } })).mode, 'notify');
  assert.equal((await updatePolicy({ platform: 'darwin', packaged: false, env: {}, signature: signed })).mode, 'disabled');
  assert.equal((await updatePolicy({ platform: 'win32', packaged: true, env: { TYPEROLL_BUILD_AGENT_UPDATES: 'off' }, signature: signed })).mode, 'disabled');
});

test('headless agents print the exact upgrade command and never replace themselves', () => {
  assert.equal(upgradeInstructions({ latest: '0.2.0', repositoryRoot: '/srv/typeroll' }),
    'git -C /srv/typeroll fetch origin tag build-agent-v0.2.0 && git -C /srv/typeroll checkout build-agent-v0.2.0 && npm --prefix /srv/typeroll ci');
  assert.equal(upgradeInstructions({ latest: '0.2.0', repositoryRoot: null }), 'Install the Typeroll Build Agent 0.2.0 from https://github.com/Typeroll/typeroll/releases/tag/build-agent-v0.2.0');
  assert.match(upgradeInstructions({ latest: null, repositoryRoot: '/srv/typeroll' }), /git -C \/srv\/typeroll pull/);
  // A path is single-quoted for the shell, never JSON-quoted: nothing in it expands when pasted.
  assert.equal(upgradeInstructions({ latest: '0.2.0', repositoryRoot: '/srv/$(touch x)/it\'s' }).split(' && ')[0], "git -C '/srv/$(touch x)/it'\\''s' fetch origin tag build-agent-v0.2.0");
  assert.match(upgradeInstructions({ latest: '0.2.0-beta.1', repositoryRoot: '/srv/typeroll' }), /pull/, 'never a prerelease tag');
});
