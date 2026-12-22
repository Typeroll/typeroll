// The `live_files` contract: an app gets the records visitors may see and
// returns whole files (docs-site extensions/live-files). Pure, so what a valid
// request and a valid answer are can be tested without a network.

import { EXTENSION_LIVE_FILES_FORMAT, type ExtensionLiveFiles } from '@typeroll/shared';
import { stableDigest } from '../publishing/build-derivation';
import { APP_FILE_NAME } from '../publishing/live-files';
import { appWarnings, plainText, type AppRecords, type AppWarning } from '../app-records/load';

export const LIVE_FILES_LIMITS = { requestBytes: 8 * 1024 * 1024, responseBytes: 16 * 1024 * 1024 };
const MAX_FILES = 100;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Records all files of a site's apps show together; beyond it what a record's page says would be a guess. */
const MAX_SHOWN_RECORDS = 6000;

export interface AppSiteContext { url: string | null; live_base_url: string | null; time_zone: string; language: string }
export interface LiveFilesContent { pages: Array<Record<string, unknown> & { id: string }>; content_types: unknown[] }

/** The request body, with a digest of each part and the digest the answer must repeat. */
export function liveFilesRequest(input: { org_id: string; site_id: string; provider_version: string; config: Record<string, unknown>; records: AppRecords; content: LiveFilesContent; site: AppSiteContext }) {
  const body = {
    input_format: EXTENSION_LIVE_FILES_FORMAT, ...input,
    config_digest: stableDigest(input.config), records_digest: stableDigest(input.records), content_digest: stableDigest(input.content), site_digest: stableDigest(input.site),
  };
  return { body, digest: stableDigest({ format: body.input_format, org: body.org_id, site: body.site_id, provider: body.provider_version,
    config: body.config_digest, content: body.content_digest, records: body.records_digest, context: body.site_digest }) };
}

export interface ReturnedFile { name: string; title: string; summary: string; body: string; bytes: number; record_ids: string[] }

/** What each kind of file must look like from its first to its last character: a cut-off file never replaces a whole one. */
const SHAPE: Record<string, RegExp> = {
  ics: /^BEGIN:VCALENDAR\r?\n(?:[\s\S]*\r?\n)?END:VCALENDAR(?:\r?\n)*$/,
  vcf: /^BEGIN:VCARD\r?\n(?:[\s\S]*\r?\n)?END:VCARD(?:\r?\n)*$/,
  // No markup where a table begins, so no browser can take it for a page.
  csv: /^(?!\s*<)[\s\S]+$/,
};

/** Everything is a refusal, never a repair: the files from before stay. */
export function liveFilesAnswer(raw: Record<string, unknown>, expected: { digest: string; call: ExtensionLiveFiles; sent: ReadonlySet<string> }): { files: ReturnedFile[]; warnings: AppWarning[] } {
  if (raw.input_digest !== expected.digest) throw new Error('The answer is not for the request it was given');
  if (!Array.isArray(raw.files) || raw.files.length > MAX_FILES) throw new Error(`files must be a list of at most ${MAX_FILES}`);
  const names = new Set<string>();
  let shown = 0;
  const files = raw.files.map((entry): ReturnedFile => {
    const file = entry as Record<string, unknown> | null, name = typeof file?.name === 'string' ? file.name : '';
    const extension = APP_FILE_NAME.exec(name)?.[1];
    if (!extension || !expected.call.extensions.includes(extension)) throw new Error(`${name.slice(0, 100) || 'A file'} has a name or a type the app may not use`);
    if (names.has(name)) throw new Error(`${name} is returned twice`);
    names.add(name);
    if (typeof file!.body !== 'string') throw new Error(`${name} has no body`);
    const bytes = Buffer.byteLength(file!.body);
    if (bytes > MAX_FILE_BYTES) throw new Error(`${name} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MiB`);
    if (file!.body.includes('\0') || !SHAPE[extension]!.test(file!.body)) throw new Error(`${name} is not a complete ${extension} file`);
    const ids = file!.record_ids;
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !expected.sent.has(id))) throw new Error(`${name} must name the records it shows in record_ids, all of them records it was sent`);
    shown += ids.length;
    return { name, title: plainText(file!.title, 120).replace(/\n/g, ' '), summary: plainText(file!.summary, 1000), body: file!.body, bytes, record_ids: [...new Set(ids as string[])] };
  });
  if (shown > MAX_SHOWN_RECORDS) throw new Error(`The files show more than ${MAX_SHOWN_RECORDS} records together`);
  return { files, warnings: appWarnings(raw.warnings) };
}
