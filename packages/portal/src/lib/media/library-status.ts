// Words for the media library's header count and its image preparation box.
// Browser-safe; media.astro renders the first count, MediaLibrary keeps it live.

import type { Media } from '@typeroll/shared';
import { mediaKind, type MediaKind } from './media-search';
import { listedMedia } from './readiness';

/** "1 item", "17 items". */
export function mediaCountLabel(count: number): string {
  return `${count} item${count === 1 ? '' : 's'}`;
}

/** The files the library shows: neither a deleted file's forwarding entry nor an upload that was never finalized. */
export function libraryFiles<T extends Media>(items: readonly T[]): T[] {
  return listedMedia(items).filter(item => !item.replacement_media_id);
}

/** How many files the library holds, of each kind, and how many are demo content. */
export interface MediaCounts { total: number; demo: number; kinds: Partial<Record<MediaKind, number>> }

export function mediaCounts(files: readonly Media[]): MediaCounts {
  return files.reduce((counts, file) => withCounted(counts, file, 1), { total: 0, demo: 0, kinds: {} } as MediaCounts);
}

/** The counts with one file more (`change` 1) or fewer (-1). */
export function withCounted(counts: MediaCounts, file: Media, change: 1 | -1): MediaCounts {
  const kind = mediaKind(file);
  return { total: counts.total + change, demo: counts.demo + (file.demo ? change : 0), kinds: { ...counts.kinds, [kind]: (counts.kinds[kind] ?? 0) + change } };
}

/** GET media/preparation, as the library reads it. */
export interface PreparationStatus {
  state: string;
  completed: number;
  total: number;
  error: string | null;
  build_job_id?: string | null;
  retry?: { attempt: number; next_at: string };
  unreadable_media?: string[];
}

/**
 * How the preparation box reads: `done` is quiet (everything prepared),
 * `working` is neutral progress, `attention` asks for something.
 */
export function preparationSummary(status: PreparationStatus): { tone: 'done' | 'working' | 'attention'; title: string; detail: string } {
  const unreadable = status.unreadable_media?.length ?? 0;
  const skipped = unreadable ? ` ${unreadable === 1 ? '1 picture' : `${unreadable} pictures`} could not be read and ${unreadable === 1 ? 'was' : 'were'} skipped; open ${unreadable === 1 ? 'its' : 'their'} details to see what to do.` : '';
  if (status.state === 'failed') return { tone: 'attention', title: 'Image preparation needs attention', detail: status.error || 'Image preparation stopped.' };
  if (status.state === 'waiting') return { tone: 'attention', title: 'Image preparation is waiting for setup', detail: status.error || 'Finish the Builds setup in Publishing to prepare images automatically.' };
  if (status.state === 'complete') return { tone: unreadable ? 'attention' : 'done', title: 'Images prepared', detail: `Web versions are ready and are reused when you publish.${skipped}` };
  if (status.state === 'running' && status.total > 0) {
    const detail = status.completed > 0
      ? `${status.completed} of ${status.total} files ready.`
      : `Starting the build engine for ${status.total === 1 ? '1 file' : `${status.total} files`}. This can take a few minutes.`;
    return { tone: 'working', title: 'Preparing images in the background', detail: `${detail} You can keep editing or close this page.${skipped}` };
  }
  // Queued: new uploads wait for a quiet moment, or a failed round waits to retry.
  const retry = status.retry ? ` Retrying after a temporary problem (attempt ${status.retry.attempt}).` : '';
  return { tone: 'working', title: 'Preparing images in the background', detail: `Preparation starts shortly after the last upload.${retry} You can keep editing or close this page.${skipped}` };
}
