// Words for the media library's header count and its image preparation box.
// Browser-safe; media.astro renders the first count, MediaLibrary keeps it live.

import type { Media } from '@typeroll/shared';
import { mediaKind, type MediaKind } from './media-search';
import { listedMedia } from './readiness';
import { englishMediaWords, type MediaTranslator } from './media-words';

/** "1 item", "17 items". */
export function mediaCountLabel(count: number, t: MediaTranslator = englishMediaWords): string {
  return t('media.library.count', { count });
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
export function preparationSummary(status: PreparationStatus, t: MediaTranslator = englishMediaWords): { tone: 'done' | 'working' | 'attention'; title: string; detail: string } {
  const unreadable = status.unreadable_media?.length ?? 0;
  const skipped = unreadable ? ` ${t('media.preparation.skipped', { count: unreadable })}` : '';
  if (status.state === 'failed') return { tone: 'attention', title: t('media.preparation.failed.title'), detail: status.error || t('media.preparation.failed.detail') };
  if (status.state === 'waiting') return { tone: 'attention', title: t('media.preparation.waiting.title'), detail: status.error || t('media.preparation.waiting.detail') };
  if (status.state === 'complete') return { tone: unreadable ? 'attention' : 'done', title: t('media.preparation.complete.title'), detail: `${t('media.preparation.complete.detail')}${skipped}` };
  if (status.state === 'running' && status.total > 0) {
    const detail = status.completed > 0
      ? t('media.preparation.running.ready', { completed: status.completed, total: status.total })
      : t('media.preparation.running.starting', { count: status.total });
    return { tone: 'working', title: t('media.preparation.working.title'), detail: `${detail} ${t('media.preparation.keep_editing')}${skipped}` };
  }
  // Queued: new uploads wait for a quiet moment, or a failed round waits to retry.
  const retry = status.retry ? ` ${t('media.preparation.retrying', { attempt: status.retry.attempt })}` : '';
  return { tone: 'working', title: t('media.preparation.working.title'), detail: `${t('media.preparation.queued')}${retry} ${t('media.preparation.keep_editing')}${skipped}` };
}
