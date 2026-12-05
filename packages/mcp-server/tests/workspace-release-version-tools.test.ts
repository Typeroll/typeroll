// The workspace helper (scripts/typeroll/trlib.py) fills every tool's `version`
// with the bound site version, except for the tools it lists whose `version`
// names an Extension release or a package. A tool added with such a `version`
// must be listed there, or the helper would send the site version as a release.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { ALL_TOOLS } from '../src/server';
import { versionParam } from '../src/tools/helpers';

const TRLIB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../workspace-templates/scripts/typeroll/trlib.py');

it('lists every tool whose version is not the site version in the workspace helper', () => {
  const listed = /RELEASE_VERSION_TOOLS = frozenset\(\{([^}]*)\}\)/.exec(readFileSync(TRLIB, 'utf8'))?.[1];
  expect(listed).toBeDefined();
  const helper = [...listed!.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]).sort();
  const releases = ALL_TOOLS
    .filter((tool) => tool.inputSchema && 'version' in tool.inputSchema && tool.inputSchema.version !== versionParam)
    .map((tool) => tool.name)
    .sort();
  expect(helper).toEqual(releases);
});
