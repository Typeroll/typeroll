import { expect, it, vi } from 'vitest';
import { freezeBuildMedia, readBuildMedia } from '../../lib/builds/media-source';
import { encodeSource, sha256, type BuildIdentity } from '../../lib/builds/contract.mjs';
import type { BuildInput } from '../../lib/builds/state';
const identity = { org_id: 'org', publication_id: 'a'.repeat(64), source_sha256: 'b'.repeat(64) } as BuildIdentity;
const publication = { publication_id: identity.publication_id, media_manifest: { entries: [{ id: 'image' }] }, retained_media_manifests: [], pages: ['must not enter the index'], settings: { secret: 'not needed' } };
it('reads only a hash-bound media subset, not the frozen source, for every batch', async () => {
  const bytes = freezeBuildMedia(publication, identity.source_sha256), digest = sha256(bytes);
  const storage = { read: vi.fn(async () => bytes) };
  const result = await readBuildMedia(storage, { media_source_sha256: digest } as BuildInput, identity);
  expect(storage.read).toHaveBeenCalledExactlyOnceWith(`builds/org/sources/${digest}.media.json`, 32 * 1024 * 1024);
  expect(result.media_manifest).toEqual(publication.media_manifest);
  expect(JSON.stringify(result)).not.toMatch(/pages|settings|secret/);
});
it('rejects altered bytes and a valid index for another source or publication', async () => {
  const bytes = freezeBuildMedia(publication, identity.source_sha256), input = { media_source_sha256: sha256(bytes) } as BuildInput;
  await expect(readBuildMedia({ read: async () => Buffer.from('altered') }, input, identity)).rejects.toThrow('changed');
  for (const field of ['publication_id', 'source_sha256']) await expect(readBuildMedia({ read: async () => bytes }, input, { ...identity, [field]: 'c'.repeat(64) })).rejects.toThrow('another publication');
});
it('continues an old frozen job using its verified full source', async () => {
  const bytes = encodeSource({ 'publication.json': JSON.stringify(publication) });
  const storage = { read: vi.fn(async () => bytes) };
  expect(await readBuildMedia(storage, { source_key: 'legacy' } as BuildInput, { ...identity, source_sha256: sha256(bytes) })).toEqual(publication);
  expect(storage.read).toHaveBeenCalledExactlyOnceWith('legacy', 32 * 1024 * 1024);
});
