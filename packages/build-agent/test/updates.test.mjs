import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { UpdateController, latestReleaseVersion, releaseFeedUrl, upgradeInstructions } from '../src/core/updates.mjs';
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
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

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

test('the newest build-agent release is found among Core and MCP releases', async () => {
  const releases = [{ tag_name: 'core-v0.3.80' }, { tag_name: 'build-agent-v0.2.0' }, { tag_name: 'build-agent-v0.10.0', prerelease: true }, { tag_name: 'build-agent-v0.3.0' }, { tag_name: 'build-agent-v0.4.0', draft: true }, { tag_name: 'mcp-v1.0.0' }];
  assert.equal(await latestReleaseVersion(async () => new Response(JSON.stringify(releases))), '0.3.0');
  await assert.rejects(latestReleaseVersion(async () => new Response('', { status: 403 })), /403/);
});

test('headless agents print the exact upgrade command and never replace themselves', () => {
  assert.equal(upgradeInstructions({ latest: '0.2.0', repositoryRoot: '/srv/typeroll' }),
    'git -C "/srv/typeroll" fetch origin tag build-agent-v0.2.0 && git -C "/srv/typeroll" checkout build-agent-v0.2.0 && npm --prefix "/srv/typeroll" ci');
  assert.equal(upgradeInstructions({ latest: '0.2.0', repositoryRoot: null }), 'Install the Typeroll Build Agent 0.2.0 from https://github.com/Typeroll/typeroll/releases/tag/build-agent-v0.2.0');
  assert.match(upgradeInstructions({ latest: null, repositoryRoot: '/srv/typeroll' }), /git -C "\/srv\/typeroll" pull/);
});
