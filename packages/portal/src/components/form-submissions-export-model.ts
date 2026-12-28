// The Export control of the submissions view: which address a part of the
// export is fetched from and what its file is called. Dependency-free and
// separate from the component so it can be tested without a browser.
import english from '../i18n/catalogs/en/forms.json' with { type: 'json' };
import { clientTranslator, type ClientTranslator } from '../i18n/client';

export type SubmissionsExportFormat = 'csv' | 'json';
export type SubmissionsExportView = 'inbox' | 'spam';

/**
 * The address of one part of the export. The view is the filter: the inbox
 * exports without spam, the Spam view exports spam only.
 */
export function submissionsExportUrl(origin: string, siteId: string, formId: string, format: SubmissionsExportFormat, view: SubmissionsExportView, cursor?: string | null): string {
  const url = new URL(`/api/sites/${encodeURIComponent(siteId)}/forms/${encodeURIComponent(formId)}/submissions/export`, origin);
  url.searchParams.set('format', format);
  if (view === 'spam') url.searchParams.set('spam', 'only');
  if (cursor) url.searchParams.set('cursor', cursor);
  return url.toString();
}

/** The file name the server sent, without path characters; the fallback when it sent none. */
export function submissionsExportFileName(disposition: string | null | undefined, fallback: string): string {
  const name = /filename\s*=\s*"([^"]*)"/i.exec(disposition ?? '')?.[1] ?? '';
  return name.replace(/[\\/]/g, '_').replace(/^\.+/, '').trim() || fallback;
}

/** `name.csv` for the first part, `name-part-2.csv` and so on for the parts of a large export. */
export function submissionsExportPartName(filename: string, part: number): string {
  if (part <= 1) return filename;
  const dot = filename.lastIndexOf('.');
  return dot > 0 ? `${filename.slice(0, dot)}-part-${part}${filename.slice(dot)}` : `${filename}-part-${part}`;
}

/** What the control says when an export is done, in the person's interface language (English without a translator). */
export function submissionsExportSummary(rows: number, files: number, t: ClientTranslator = clientTranslator(english)): string {
  if (rows === 0) return t('forms.submissions.export_nothing');
  return files > 1 ? t('forms.submissions.exported_files', { count: rows, files }) : t('forms.submissions.exported', { count: rows });
}
