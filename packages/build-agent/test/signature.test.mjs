import assert from 'node:assert/strict';
import { test } from 'node:test';
import { APPLE_TEAM_ID, AUTHENTICODE_SCRIPT, PUBLISHER, macAppBundle, macSignature, subjectNamesPublisher, updateConfigPublishers, windowsSignature } from '../src/core/signature.mjs';

const app = '/Applications/Typeroll Build Agent.app';
/** codesign and spctl, scripted. */
const macTools = ({ verify = 0, authority = `Developer ID Application: ${PUBLISHER} (${APPLE_TEAM_ID})`, team = APPLE_TEAM_ID, spctl = 'source=Notarized Developer ID', spctlCode = 0 } = {}) => async (binary, args) => {
  if (binary === '/usr/bin/codesign' && args[0] === '--verify') return { code: verify, stdout: '', stderr: verify ? 'code object is not signed at all' : '' };
  if (binary === '/usr/bin/codesign') return { code: 0, stdout: '', stderr: `Executable=${app}/Contents/MacOS/x\nAuthority=${authority}\nAuthority=Developer ID Certification Authority\nTeamIdentifier=${team}\n` };
  if (binary === '/usr/sbin/spctl') return { code: spctlCode, stdout: '', stderr: `${app}: accepted\n${spctl}\norigin=Developer ID Application: ${PUBLISHER} (${APPLE_TEAM_ID})\n` };
  throw Error(`unexpected ${binary}`);
};

test('macOS: only an app signed by the team and notarized counts as the signed release', async () => {
  assert.deepEqual(await macSignature(app, macTools()), { ok: true });
  assert.match((await macSignature(app, macTools({ verify: 1 }))).reason, /not signed/);
  assert.match((await macSignature(app, macTools({ team: 'ABCDE12345', authority: 'Developer ID Application: Someone Else (ABCDE12345)' }))).reason, /not signed by Autopilot Sverige AB/);
  assert.match((await macSignature(app, macTools({ authority: 'Apple Development: Someone (XYZ)' }))).reason, /not signed by Autopilot/);
  assert.match((await macSignature(app, macTools({ team: 'ABCDE12345' }))).reason, /not signed by Autopilot/, 'the team identifier must match too');
  assert.match((await macSignature(app, macTools({ spctl: 'source=Developer ID' }))).reason, /not notarized/);
  assert.match((await macSignature(app, macTools({ spctlCode: 3 }))).reason, /not notarized/);
  assert.equal((await macSignature(null, macTools())).ok, false);
  assert.equal(macAppBundle(`${app}/Contents/MacOS/Typeroll Build Agent`), app);
  assert.equal(macAppBundle('/usr/local/bin/node'), null);
});

test('Windows: a valid Authenticode signature of the publisher, and an update config that names it', async () => {
  let seen;
  const powershell = signature => async (binary, args, options) => { seen = { binary, args, env: options.env }; return { code: 0, stdout: JSON.stringify(signature) }; };
  const config = 'owner: Typeroll\nrepo: typeroll\nprovider: github\npublisherName:\n  - Autopilot Sverige AB\nupdaterCacheDirName: x\n';
  const exe = 'C:\\Program Files\\Typeroll\'s Agent\\Typeroll Build Agent.exe';
  const ok = await windowsSignature(exe, { exec: powershell({ status: 'Valid', subject: 'CN=Autopilot Sverige AB, O=Autopilot Sverige AB, L=Stockholm, C=SE' }), readFile: async () => config, resourcesPath: 'C:\\app\\resources' });
  assert.deepEqual(ok, { ok: true });
  assert.equal(seen.binary, 'powershell.exe');
  assert.equal(seen.args.at(-1), AUTHENTICODE_SCRIPT, 'the command text is fixed');
  assert.ok(!seen.args.join(' ').includes(exe), 'the path travels in the environment, never in the command');
  assert.equal(seen.env.TYPEROLL_SIGNED_FILE, exe);
  assert.match((await windowsSignature(exe, { exec: powershell({ status: 'NotSigned', subject: '' }), readFile: async () => config, resourcesPath: 'r' })).reason, /not signed/);
  assert.match((await windowsSignature(exe, { exec: powershell({ status: 'Valid', subject: 'CN=Autopilot Sverige AB Evil, O=x' }), readFile: async () => config, resourcesPath: 'r' })).reason, /not signed by Autopilot/);
  assert.match((await windowsSignature(exe, { exec: powershell({ status: 'Valid', subject: 'CN=Autopilot Sverige AB' }), readFile: async () => 'provider: github\n', resourcesPath: 'r' })).reason, /cannot verify the publisher/);
});

test('certificate subjects and update configs are read exactly', () => {
  assert.equal(subjectNamesPublisher('CN="Autopilot Sverige AB", O=Autopilot Sverige AB, C=SE'), true);
  assert.equal(subjectNamesPublisher('O=Autopilot Sverige AB, CN=Other AB'), false);
  assert.equal(subjectNamesPublisher('CN=Autopilot Sverige ABC'), false);
  assert.deepEqual(updateConfigPublishers('publisherName:\n  - Autopilot Sverige AB\n  - "Other"\nnext: 1'), ['Autopilot Sverige AB', 'Other']);
  assert.deepEqual(updateConfigPublishers('publisherName: Autopilot Sverige AB\n'), ['Autopilot Sverige AB']);
  assert.deepEqual(updateConfigPublishers(null), []);
});
