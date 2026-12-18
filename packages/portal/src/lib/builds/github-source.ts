import media_prepared from '../../../../../scripts/fixtures/static-publication/media-prepared.mjs?raw';
import media_roles from '../../../../../scripts/fixtures/static-publication/media-roles.mjs?raw';
import media_recipe from '../../../../../scripts/fixtures/static-publication/media-recipe.mjs?raw';
import media_receipt from '../../../../../scripts/fixtures/static-publication/media-receipt.mjs?raw';
import share_fallback from '../../../../../scripts/fixtures/static-publication/share-fallback.mjs?raw';
import publication_content from '../../../../../scripts/fixtures/static-publication/content.mjs?raw';
import dependencyCacheSource from './dependency-cache.mjs?raw';
import dependencyCacheKeySource from './dependency-cache-key.mjs?raw';
import sandboxCacheSource from './sandbox-cache.mjs?raw';
import pagesRedirectLimits from '../../../../shared/src/pages-redirect-limits.mjs?raw';
import staticVerifier from './static-verifier.mjs?raw';
import uploaderPackage from './uploader-package.json?raw';
import uploaderLock from './uploader-lock.json?raw';
import directUpload from './direct-upload.mjs?raw';
import executor from './executor.mjs?raw';
import contract from './contract.mjs?raw';
import cacheReport from './render-cache-report.mjs?raw';
import assets from './assets.mjs?raw';
import diagnostics from './diagnostics.mjs?raw';
import buildBudgetSource from './build-budget.mjs?raw';
import uploaderInstall from './uploader-install.mjs?raw';
import sandbox from './github-sandbox.mjs?raw';
import runner from './github-runner.mjs?raw';
import { BUILD_RUNTIME } from './contract.mjs';
import { engineSourceDigest } from './engine-source';

export function githubBuildFiles(origin: string, org: string, revision: string) {
  return { 'media-prepared.mjs': media_prepared, 'media-roles.mjs': media_roles, 'media-recipe.mjs': media_recipe, 'media-receipt.mjs': media_receipt, 'share-fallback.mjs': share_fallback, 'content.mjs': publication_content, 'dependency-cache.mjs': dependencyCacheSource, 'dependency-cache-key.mjs': dependencyCacheKeySource, 'sandbox-cache.mjs': sandboxCacheSource, 'package.json': uploaderPackage, 'package-lock.json': uploaderLock, 'static-verifier.mjs': staticVerifier, 'pages-redirect-limits.mjs': pagesRedirectLimits, 'direct-upload.mjs': directUpload.replace('../../../../shared/src/pages-redirect-limits.mjs', './pages-redirect-limits.mjs'), 'executor.mjs': executor.replaceAll('../../../../../scripts/fixtures/static-publication/', './'), 'diagnostics.mjs': diagnostics, 'build-budget.mjs': buildBudgetSource, 'uploader-install.mjs': uploaderInstall, 'contract.mjs': contract, 'render-cache-report.mjs': cacheReport, 'assets.mjs': assets, 'github-sandbox.mjs': sandbox, 'github-runner.mjs': runner,
    'engine.json': JSON.stringify({ origin, org_id: org, revision }),
    'README.md': '# Typeroll GitHub builds\n\nGenerated organization runner. Typeroll dispatches frozen site/version publications explicitly. Source commits do not trigger builds. Images and hosting credentials are never stored in Git. Edit content in Typeroll.\n',
    '.github/workflows/build.yml': `name: Typeroll static build
run-name: Typeroll build \${{ inputs.dispatch_nonce }}
on:
  workflow_dispatch:
    inputs:
      task_key:
        type: string
        required: true
      dispatch_nonce:
        type: string
        required: true
permissions:
  contents: read
  id-token: write
jobs:
  build:
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1
        with:
          persist-credentials: false
      - uses: actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38
        with:
          node-version: '${BUILD_RUNTIME}'
      - name: Install trusted static uploader
        run: npm ci --ignore-scripts --no-audit --no-fund
      - name: Prepare qualified Linux sandbox
        run: sudo --preserve-env=GITHUB_ACTIONS,RUNNER_ENVIRONMENT "$(command -v node)" github-sandbox.mjs
      - name: Build frozen publication
        env:
          TYPEROLL_TASK_KEY: \${{ inputs.task_key }}
          TYPEROLL_DISPATCH_NONCE: \${{ inputs.dispatch_nonce }}
        run: node github-runner.mjs
` };
}
export const GITHUB_ENGINE_SOURCE = engineSourceDigest(githubBuildFiles('', '', ''));
