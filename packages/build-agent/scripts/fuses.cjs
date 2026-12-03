// Electron fuses for the packaged app, flipped in electron-builder's afterPack
// (before signing). Each one closes a way to run other code with the app's
// identity and its access (Keychain/safeStorage, the agent credential):
// - RunAsNode off: ELECTRON_RUN_AS_NODE cannot turn the app into plain Node;
// - EnableNodeOptionsEnvironmentVariable off: NODE_OPTIONS cannot preload code;
// - EnableNodeCliInspectArguments off: --inspect cannot attach a debugger;
// - OnlyLoadAppFromAsar on: only the packaged app.asar runs;
// - EnableEmbeddedAsarIntegrityValidation on: a changed app.asar does not run;
// - EnableCookieEncryption on: the session's cookies are encrypted at rest.
const { FuseV1Options, FuseVersion } = require('@electron/fuses');

const FUSES = Object.freeze({
  RunAsNode: false,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableNodeCliInspectArguments: false,
  OnlyLoadAppFromAsar: true,
  EnableEmbeddedAsarIntegrityValidation: true,
  EnableCookieEncryption: true,
});

/** The @electron/fuses configuration; macOS ad-hoc signatures are reset so an unsigned arm64 build still launches. */
function fuseConfig() {
  return { version: FuseVersion.V1, resetAdHocDarwinSignature: true, ...Object.fromEntries(Object.entries(FUSES).map(([name, value]) => [FuseV1Options[name], value])) };
}

/** electron-builder afterPack hook. */
async function afterPack(context) {
  await context.packager.addElectronFuses(context, fuseConfig());
}

module.exports = afterPack;
module.exports.default = afterPack;
module.exports.FUSES = FUSES;
module.exports.fuseConfig = fuseConfig;
