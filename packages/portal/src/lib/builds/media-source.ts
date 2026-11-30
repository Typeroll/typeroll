import { ConnectionError } from '../publishing/connections';
import { decodeSource, MAX_SOURCE_BYTES, sha256, type BuildIdentity } from './contract.mjs';
import type { BuildInput } from './state';

/** The coordinator freezes this subset from the exact source it enqueues. */
export function freezeBuildMedia(publication: any, sourceHash: string) {
  return Buffer.from(JSON.stringify({ format: 1, source_sha256: sourceHash, publication_id: publication.publication_id,
    media_manifest: publication.media_manifest ?? null, retained_media_manifests: publication.retained_media_manifests ?? [] }));
}

/** Avoid downloading/decoding the renderer and all pages for every media batch. */
export async function readBuildMedia(storage: { read(key: string, limit?: number): Promise<Buffer> }, input: BuildInput, identity: BuildIdentity) {
  if (!input.media_source_sha256) {
    const source = decodeSource(await storage.read(input.source_key, MAX_SOURCE_BYTES), identity.source_sha256);
    return JSON.parse(source['publication.json']);
  }
  if (!/^[a-f0-9]{64}$/.test(input.media_source_sha256)) throw new ConnectionError('Invalid frozen media index.', 409);
  const bytes = await storage.read(`builds/${identity.org_id}/sources/${input.media_source_sha256}.media.json`, MAX_SOURCE_BYTES);
  if (sha256(bytes) !== input.media_source_sha256) throw new ConnectionError('Frozen media index changed.', 409);
  const value = JSON.parse(bytes.toString('utf8'));
  if (value.format !== 1 || value.source_sha256 !== identity.source_sha256 || value.publication_id !== identity.publication_id)
    throw new ConnectionError('Frozen media index belongs to another publication.', 409);
  return value;
}
