import { beforeEach, expect, it } from 'vitest';
import { paths } from '@typeroll/shared';
import { getStore } from '../../lib/datastore';
import { digest } from '../../lib/publishing/providers.mjs';
import { readSnapshot, saveSnapshot, snapshotDigest } from '../../lib/publishing/publication-snapshot';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const args = { orgId: 'org', siteId: 'site', jobId: 'job' };
beforeEach(async () => { makeTmpFixtures(); await resetDatastore(); });

it('hashes chunks like the joined text, also when a chunk ends inside a surrogate pair', () => {
  const text = `{"a":"${'x'.repeat(10)}😀 – ”${'y'.repeat(7)}😀"}`;
  for (let size = 1; size <= text.length; size++) {
    const parts = Array.from({ length: Math.ceil(text.length / size) }, (_, index) => text.slice(index * size, (index + 1) * size));
    expect(snapshotDigest(parts)).toBe(digest(text));
  }
  expect(snapshotDigest([])).toBe(digest(''));
});

it('reads a snapshot whose chunk boundary splits a character', async () => {
  // saveSnapshot cuts every 120,000 UTF-16 code units; `{"text":"` is 9 of them.
  const value = { text: `${'a'.repeat(120_000 - 9 - 1)}😀 and a two-byte – text` };
  const serialized = JSON.stringify(value);
  expect(serialized.charCodeAt(119_999)).toBeGreaterThanOrEqual(0xd800);
  expect(serialized.charCodeAt(119_999)).toBeLessThanOrEqual(0xdbff);
  const reference = await saveSnapshot(args, value);
  expect(reference.snapshot_chunks).toBe(2);
  expect(await readSnapshot(args, reference)).toEqual(value);
});

it('refuses a changed or missing chunk', async () => {
  const value = { pages: Array.from({ length: 2015 }, (_, index) => ({ id: `page-${index}`, html: `<p>Page ${index} – ${'text '.repeat(40)}</p>` })) };
  const reference = await saveSnapshot(args, value);
  expect(reference.snapshot_chunks).toBeGreaterThan(1);
  expect((await readSnapshot(args, reference)).pages).toHaveLength(2015);
  const chunk = `${paths.deploy('org', 'site', 'job')}/snapshot_versions/${reference.snapshot_digest}/chunks/0001`;
  const saved = (await getStore().getDoc<{ data: string }>(chunk))!;
  await getStore().setDoc(chunk, { data: `${saved.data.slice(0, -1)}${saved.data.endsWith('#') ? '$' : '#'}` });
  await expect(readSnapshot(args, reference)).rejects.toMatchObject({ code: 'publication_snapshot_integrity' });
  await getStore().deleteDoc(chunk);
  await expect(readSnapshot(args, reference)).rejects.toMatchObject({ code: 'publication_snapshot_incomplete' });
});
