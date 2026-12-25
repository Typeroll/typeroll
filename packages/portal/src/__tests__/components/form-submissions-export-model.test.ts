import { describe, expect, it } from 'vitest';
import {
  submissionsExportFileName, submissionsExportPartName, submissionsExportSummary, submissionsExportUrl,
} from '../../components/form-submissions-export-model';
import { SPAM_REASON_LABELS } from '../../components/FormSubmissions';
import { SPAM_SIGNAL_POINTS } from '@typeroll/shared';

describe('the Export control of the submissions view', () => {
  it('exports what the view shows: the inbox without spam, the Spam view spam only', () => {
    expect(submissionsExportUrl('https://portal.test', 'site a', 'contact', 'csv', 'inbox'))
      .toBe('https://portal.test/api/sites/site%20a/forms/contact/submissions/export?format=csv');
    expect(submissionsExportUrl('https://portal.test', 's', 'contact', 'json', 'spam'))
      .toBe('https://portal.test/api/sites/s/forms/contact/submissions/export?format=json&spam=only');
    expect(new URL(submissionsExportUrl('https://portal.test', 's', 'f', 'csv', 'spam', 'abc=')).searchParams.get('cursor')).toBe('abc=');
  });

  it('names each part of a large export', () => {
    expect(submissionsExportFileName('attachment; filename="contact-submissions-2026-06-10.csv"', 'x.csv')).toBe('contact-submissions-2026-06-10.csv');
    expect(submissionsExportFileName('attachment; filename="../../etc/passwd"', 'x.csv')).toBe('_.._etc_passwd');
    expect(submissionsExportFileName(null, 'submissions.json')).toBe('submissions.json');
    expect(submissionsExportPartName('contact-submissions-2026-06-10.csv', 1)).toBe('contact-submissions-2026-06-10.csv');
    expect(submissionsExportPartName('contact-submissions-2026-06-10.csv', 3)).toBe('contact-submissions-2026-06-10-part-3.csv');
    expect(submissionsExportPartName('noextension', 2)).toBe('noextension-part-2');
  });

  it('says what was exported', () => {
    expect(submissionsExportSummary(0, 0)).toBe('Nothing to export.');
    expect(submissionsExportSummary(1, 1)).toBe('Exported 1 submission.');
    expect(submissionsExportSummary(7001, 2)).toBe('Exported 7001 submissions in 2 files.');
  });
});

describe('spam reasons in the Spam view', () => {
  it('has words for every signal the spam check can record, and for a manual mark', () => {
    for (const reason of [...Object.keys(SPAM_SIGNAL_POINTS), 'manual']) {
      expect(SPAM_REASON_LABELS[reason], reason).toBeTruthy();
    }
    expect(SPAM_REASON_LABELS.script_markup).toBe('script markup in an answer');
    expect(SPAM_REASON_LABELS.html_markup).toBe('HTML markup in an answer');
  });
});
