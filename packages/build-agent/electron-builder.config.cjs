// Packaging for macOS (dmg + zip, arm64 + x64), Windows (nsis) and Linux (AppImage, deb).
// The zip, nsis, AppImage and deb artifacts and the latest*.yml files are what
// automatic updates download; .github/workflows/build-agent-release.yml uploads
// them to the GitHub release `build-agent-v<version>` of Typeroll/typeroll.
//
// Unsigned development artifacts build without certificates. Release builds
// sign when these are set (never commit them; keep them in the release
// environment's secret store):
//   macOS:   CSC_LINK + CSC_KEY_PASSWORD (Developer ID Application .p12),
//            and for notarization APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER
//            (or APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID)
//   Windows: WIN_CSC_LINK + WIN_CSC_KEY_PASSWORD (or CSC_LINK on a Windows runner)
// macOS installs updates only into a signed app: unsigned builds run, but
// their automatic updates fail and they keep their current version.
// The container build context from `npm run build` ships as a resource.
const signing = Boolean(process.env.CSC_LINK || process.env.WIN_CSC_LINK);
const notarize = Boolean(process.env.APPLE_API_KEY || process.env.APPLE_ID);

module.exports = {
  appId: 'com.typeroll.build-agent',
  productName: 'Typeroll Build Agent',
  copyright: 'Copyright (c) 2026 Typeroll contributors',
  directories: { output: 'dist', buildResources: 'build' },
  // electron-builder adds the production dependency tree (electron-updater) itself.
  files: ['package.json', 'src/**/*', 'bin/**/*', '!**/*.test.mjs'],
  extraResources: [{ from: 'container/.context', to: 'container', filter: ['**/*'] }],
  asar: true,
  npmRebuild: false,
  mac: {
    category: 'public.app-category.developer-tools',
    target: [{ target: 'dmg', arch: ['arm64', 'x64'] }, { target: 'zip', arch: ['arm64', 'x64'] }],
    hardenedRuntime: true,
    gatekeeperAssess: false,
    // null skips signing entirely when no certificate is configured.
    identity: signing ? undefined : null,
    notarize,
  },
  dmg: { sign: false },
  win: { target: [{ target: 'nsis', arch: ['x64', 'arm64'] }] },
  nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true },
  linux: { target: ['AppImage', 'deb'], category: 'Development', maintainer: 'Typeroll contributors <hello@typeroll.com>', synopsis: 'Builds Typeroll CMS publications on this computer' },
  deb: { depends: [] },
  // Generates app-update.yml and latest*.yml. The app reads the release named
  // build-agent-v<version> itself (see src/core/updates.mjs), because this
  // repository's "latest" release is Core's; the workflow uploads with
  // `gh release` so the release is never marked latest.
  publish: { provider: 'github', owner: 'Typeroll', repo: 'typeroll', releaseType: 'release' },
};
