import { describe, expect, it } from 'vitest';
import { encodeBuildSource } from '../../lib/builds/source-size';
import { decodeSource, sha256, MAX_SOURCE_BYTES } from '../../lib/builds/contract.mjs';

describe('build source size', () => {
  // The hard cap is MAX_LARGE_SOURCE_BYTES (512 MiB); the message is the same at any limit, so this checks it at 32 MiB.
  it('names a source over the engine limit instead of failing as an internal error', () => {
    const files = { 'publication.json': 'x'.repeat(MAX_SOURCE_BYTES - 1024 * 1024), 'content/metadata/source_impact_snapshot.json': 'y'.repeat(2 * 1024 * 1024), 'README.md': 'z' };
    let failure: any;
    try { encodeBuildSource(files, { maxBytes: MAX_SOURCE_BYTES }); } catch (error) { failure = error; }
    expect(failure).toMatchObject({ status: 409, code: 'build_source_too_large', details: { limit_bytes: MAX_SOURCE_BYTES } });
    expect(failure.details.source_bytes).toBeGreaterThan(MAX_SOURCE_BYTES);
    expect(failure.message).toContain('publication.json (31.0 MiB)');
    expect(failure.details.largest_files.map((file: any) => file.name)).toEqual(['publication.json', 'content/metadata/source_impact_snapshot.json', 'README.md']);
  });

  it('keeps the limit that older engines decode with', () => {
    const source = encodeBuildSource({ 'publication.json': '{}' });
    expect(decodeSource(source, sha256(source))).toEqual({ 'publication.json': '{}' });
    expect(() => encodeBuildSource({ 'bad/../path': '' })).toThrow(/Invalid/);
  });
});
