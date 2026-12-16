import { createHash } from 'node:crypto';
import { mapPublicationParts } from './parallel';
import { paths } from '@typeroll/shared';
import { getStore } from '../datastore';
import { digest } from './providers.mjs';
import { ConnectionError } from './connections';

interface SnapshotContext { orgId: string; siteId: string; jobId: string }
export interface SnapshotReference { snapshot_chunks: number; snapshot_digest: string; snapshot_format?: 1 }

const snapshotPath = (args: SnapshotContext, reference?: SnapshotReference) => reference?.snapshot_format === 1
  ? `${paths.deploy(args.orgId, args.siteId, args.jobId)}/snapshot_versions/${reference.snapshot_digest}/chunks`
  : `${paths.deploy(args.orgId, args.siteId, args.jobId)}/snapshot_chunks`;

export async function saveSnapshot(args: SnapshotContext, value: unknown) {
  const serialized = JSON.stringify(value);
  const chunks = Math.ceil(serialized.length / 120_000);
  if (chunks > 250) throw new ConnectionError('The publication is too large. Reduce generated content before publishing.', 413);
  const reference: SnapshotReference = { snapshot_chunks: chunks, snapshot_digest: digest(serialized), snapshot_format: 1 };
  await mapPublicationParts(Array.from({ length: chunks }, (_, i) => i), async i => {
    const path = `${snapshotPath(args, reference)}/${String(i).padStart(4, '0')}`, data = serialized.slice(i * 120_000, (i + 1) * 120_000);
    if (!await getStore().createDocIfMissing(path, { data })) {
      const saved = await getStore().getDoc<{ data: string }>(path);
      if (saved?.data !== data) throw new ConnectionError('Frozen publication changed during preparation. Retry this publication.', 409, 'publication_snapshot_conflict');
    }
  });
  return reference;
}

export async function readSnapshot(args: SnapshotContext, publication: SnapshotReference) {
  if (!/^[a-f0-9]{64}$/.test(publication.snapshot_digest) || (publication.snapshot_format !== undefined && publication.snapshot_format !== 1)) throw new ConnectionError('Invalid frozen publication identity', 409, 'publication_snapshot_invalid');
  if (!Number.isSafeInteger(publication.snapshot_chunks) || publication.snapshot_chunks < 1 || publication.snapshot_chunks > 250) throw new ConnectionError('Invalid frozen publication size', 409, 'publication_snapshot_invalid');
  const parts = await mapPublicationParts(Array.from({ length: publication.snapshot_chunks }, (_, i) => i), async i => {
    const chunk = await getStore().getDoc<{ data: string }>(`${snapshotPath(args, publication)}/${String(i).padStart(4, '0')}`);
    if (typeof chunk?.data !== 'string') throw new ConnectionError('Frozen publication is incomplete', 409, 'publication_snapshot_incomplete');
    return chunk.data;
  });
  // A large site's snapshot is tens of MB of text, often two bytes a character.
  // Hashing the chunks one by one avoids a UTF-8 copy of the whole text, and
  // releasing them before parsing keeps at most two copies alive at once (the
  // chunks and the joined text, then the joined text and the parsed value).
  if (snapshotDigest(parts) !== publication.snapshot_digest) throw new ConnectionError('Frozen publication failed integrity verification', 409, 'publication_snapshot_integrity');
  const serialized = parts.join('');
  parts.length = 0;
  return JSON.parse(serialized);
}

/**
 * The digest of the joined chunks, as `digest(parts.join(''))`. saveSnapshot
 * cuts at UTF-16 code units, so a chunk may end inside a surrogate pair; that
 * half is carried to the next chunk instead of being hashed on its own.
 */
export function snapshotDigest(parts: string[]) {
  const hash = createHash('sha256');
  let carry = '';
  for (const part of parts) {
    let text = carry + part;
    const last = text.charCodeAt(text.length - 1);
    carry = last >= 0xd800 && last <= 0xdbff ? text.slice(-1) : '';
    if (carry) text = text.slice(0, -1);
    hash.update(text, 'utf8');
  }
  if (carry) hash.update(carry, 'utf8');
  return hash.digest('hex');
}
