// Packaging for macOS (dmg + zip, arm64 + x64), Windows (nsis) and Linux (AppImage, deb).
// The macOS zip and latest-mac.yml and the Windows nsis and latest.yml are what
// signed copies update from. .github/workflows/build-agent-release.yml builds
// Windows (signed) and Linux (no latest-linux.yml: Linux never updates itself)
// into a draft GitHub release `build-agent-v<version>` of Typeroll/typeroll;
// scripts/release-macos.mjs adds the signed, notarized macOS build on the Mac
// mini and publishes it (docs/local-build-agents.md, Signing and release).
//
// Unsigned development artifacts build without certificates. Release builds
// sign when these are set (never commit them):
//   macOS:   the Developer ID Application identity in the Mac mini's signing
//            keychain (CSC_NAME), and for notarization APPLE_ID +
//            APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID (or APPLE_API_KEY +
//            APPLE_API_KEY_ID + APPLE_API_ISSUER)
//   Windows: WIN_CSC_LINK + WIN_CSC_KEY_PASSWORD, from the protected GitHub
//            environment build-agent-release
// Only a signed release updates itself (src/core/updates.mjs updatePolicy): a
// notarized macOS app, or a Windows app signed by PUBLISHER. Unsigned builds
// run and point to the release page for new versions; Linux never updates
// itself.
// The container build context from `npm run build` ships as a resource.
// Electron fuses are flipped in afterPack (scripts/fuses.cjs), before signing.
const signing = Boolean(process.env.CSC_LINK || process.env.WIN_CSC_LINK || process.env.CSC_NAME);
const notarize = Boolean(process.env.APPLE_API_KEY || process.env.APPLE_ID);
/** The signing certificate's subject CN; electron-updater installs a Windows update only if it is signed by this publisher. */
const PUBLISHER = 'Autopilot Sverige AB';

module.exports = {
  appId: 'com.typeroll.build-agent',
  productName: 'Typeroll Build Agent',
  copyright: 'Copyright (c) 2026 Typeroll contributors',
  directories: { output: 'dist', buildResources: 'build' },
  // electron-builder adds the production dependency tree (electron-updater) itself.
  files: ['package.json', 'src/**/*', 'bin/**/*', '!**/*.test.mjs'],
  extraResources: [{ from: 'container/.context', to: 'container', filter: ['**/*'] }],
  // No spaces: GitHub renames an asset with spaces, and then latest*.yml would name a file that does not exist.
  artifactName: 'Typeroll-Build-Agent-${version}-${arch}.${ext}',
  asar: true,
  npmRebuild: false,
  afterPack: './scripts/fuses.cjs',
  mac: {
    icon: 'build/icon-mac.png',
    category: 'public.app-category.developer-tools',
    target: [{ target: 'dmg', arch: ['arm64', 'x64'] }, { target: 'zip', arch: ['arm64', 'x64'] }],
    hardenedRuntime: true,
    gatekeeperAssess: false,
    // Minimal hardened-runtime entitlements (JIT only), for the app and its helpers.
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    // null skips signing entirely when no certificate is configured.
    identity: signing ? undefined : null,
    notarize,
  },
  dmg: { sign: false },
  win: {
    icon: 'build/icon.png',
    target: [{ target: 'nsis', arch: ['x64', 'arm64'] }],
    // electron-builder 26 keeps win.publisherName under signtoolOptions; it must match the certificate.
    signtoolOptions: { publisherName: [PUBLISHER] },
    verifyUpdateCodeSignature: true,
  },
  nsis: { artifactName: 'Typeroll-Build-Agent-Setup-${version}.${ext}', oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true },
  // The package name is scoped, which is no valid executable or Debian package name.
  linux: { icon: 'build/icon.png', target: ['AppImage', 'deb'], executableName: 'typeroll-build-agent', category: 'Development', maintainer: 'Typeroll contributors <hello@typeroll.com>', synopsis: 'Builds Typeroll CMS publications on this computer' },
  // electron-builder's defaults plus the sound and display libraries Electron loads at start.
  deb: { packageName: 'typeroll-build-agent', depends: ['libgtk-3-0', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6', 'xdg-utils', 'libatspi2.0-0', 'libuuid1', 'libsecret-1-0', 'libasound2t64 | libasound2', 'libgbm1'] },
  // Generates app-update.yml and latest*.yml. The app reads the release named
  // build-agent-v<version> itself (see src/core/updates.mjs), because this
  // repository's "latest" release is Core's; the workflow uploads with
  // `gh release` so the release is never marked latest.
  // publisherName is written to app-update.yml whatever signs the build, so electron-updater always checks an
  // installer's Authenticode publisher; an unsigned build never updates itself at all.
  publish: { provider: 'github', owner: 'Typeroll', repo: 'typeroll', releaseType: 'release', publisherName: [PUBLISHER] },
};
