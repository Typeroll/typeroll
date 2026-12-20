import { createHash } from 'node:crypto';

// Provenance and repository instructions are regenerated outside raw page HTML.
// release.ts is the Core API/data-schema metadata, never a renderer input.
// A boundary test refuses consumers of those exports in the frozen renderer.
const METADATA = ['README.md', 'LICENSE.typeroll', '.gitignore', 'packages/shared/src/release.ts'];

/**
 * Shared modules the frozen project carries but no page can depend on: types,
 * and code for the portal, the API and MCP. A release that changes only these
 * reuses every published page. scripts/renderer-inputs.test.mjs follows the
 * renderer's imports and fails when it starts to use one; remove it here then.
 */
export const NOT_RENDERED = [
  'block-clipboard', 'block-ids', 'block-tree-warnings', 'block-type-definition', 'block-type-starters',
  'block-unknown-fields', 'blocks', 'collections', 'composition-review', 'design-token-audit', 'diff-blocks',
  'font-file', 'heading-anchors', 'json-ld-check', 'mcp-client-links', 'media-field-values',
  'page-body-starters', 'page-template-starters', 'publishing-mode', 'site-compositions', 'site-css-lint',
  'site-dns', 'site-handover', 'site-kind', 'site-lifecycle', 'site-members', 'site-package',
  'site-template-capabilities', 'site-transfer', 'types',
].map(name => `packages/shared/src/${name}.ts`);

const IGNORED = new Set([...METADATA, ...NOT_RENDERED]);
export function rendererSourceDigest(files) {
  const inputs = Object.fromEntries(Object.entries(files)
    .filter(([name]) => name !== 'publication.json' && !name.startsWith('content/') && !IGNORED.has(name))
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  return createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
}
