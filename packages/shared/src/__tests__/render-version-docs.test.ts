/**
 * Every render version must be documented before it ships: the Render
 * versions table in the settings reference lists each one, so a site owner
 * can read what an upgrade changes. Add the row together with the version.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { RENDER_VERSIONS } from '../index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SETTINGS_DOC = resolve(HERE, '../../../docs-site/src/content/docs/tools/settings.md');

function documentedVersions(): number[] {
  const doc = readFileSync(SETTINGS_DOC, 'utf8');
  const section = doc.slice(doc.indexOf('## Render versions'));
  const table = section.slice(0, section.indexOf('\n## ') > 0 ? section.indexOf('\n## ') : undefined);
  return [...table.matchAll(/^\|\s*(\d+)\s*\|\s*\S/gm)].map(match => Number(match[1]));
}

describe('render version documentation', () => {
  it('lists every render version, in order, in the settings reference', () => {
    expect(documentedVersions()).toEqual(RENDER_VERSIONS.map(info => info.version));
  });
});
