import { describe, expect, it } from 'vitest';
import { INTERFACE_LANGUAGES } from '@typeroll/shared';
import { preflightCheckIn } from '../../lib/migration-preflight-words';
import type { PreflightCheck } from '../../lib/migration-preflight';

// The texts below are what runMigrationPreflight writes for its failing checks.
const CHECKS: PreflightCheck[] = [
  {
    id: 'media_storage', label: 'Media storage (R2)', status: 'fail', severity: 'blocker',
    detail: 'Import is locked until the organization’s own storage is connected and verified.',
    fix: 'Open Publishing → Media storage and connect and verify the organization’s own storage before importing anything.',
  },
  {
    id: 'verification_origin', label: 'Pre-cutover verification URL', status: 'fail', severity: 'warning',
    detail: 'The site has no live domain yet, so verify_migration_urls has no default origin to request against. The gate that catches lost URLs before DNS moves cannot run on its own.',
    fix: 'Publish the site to its temporary address, then pass that address as target_origin to the parity check.',
  },
  {
    id: 'forms_email', label: 'Form notification email', status: 'fail', severity: 'warning',
    detail: '5 form(s) exist but no email connector is configured. Submissions are stored and nobody is notified — which looks fine in testing and loses enquiries in production.',
    fix: 'Configure an email connector in Settings → Email & notifications, or with set_email_settings / PUT /api/v1/sites/{siteId}/integrations/email (admin permission), then send a test with send_test_email.',
  },
  {
    id: 'design_reference', label: 'Target design', status: 'fail', severity: 'warning',
    detail: 'No published header partial and/or no live page. A migration rebuilds old content in the TARGET design — with nothing to imitate, imported pages inherit the old site\'s look.',
    fix: 'Build the design first (tr-new-site / tr-brand): settings, header + footer, and one or two example pages.',
  },
];

describe('migration checks in the reader’s language', () => {
  it('leaves the English exactly as the check wrote it', () => {
    for (const check of CHECKS) {
      expect(preflightCheckIn(check, 'en')).toEqual({ label: check.label, detail: check.detail, fix: check.fix });
    }
  });

  it('translates every part of every failing check', () => {
    for (const language of INTERFACE_LANGUAGES.filter((item) => item !== 'en')) {
      for (const check of CHECKS) {
        const words = preflightCheckIn(check, language);
        expect(words.label, `${language} ${check.id} label`).not.toBe(check.label);
        expect(words.detail, `${language} ${check.id} detail`).not.toBe(check.detail);
        expect(words.fix, `${language} ${check.id} fix`).not.toBe(check.fix);
        expect(`${words.detail} ${words.fix}`).not.toMatch(/\{(count|tool|tools|test_tool|parameter|skills)\}/);
      }
    }
  });

  it('keeps the tool and endpoint names as a technical tail', () => {
    const forms = preflightCheckIn(CHECKS[2]!, 'sv');
    expect(forms.detail).toContain('Det finns 5 formulär');
    expect(forms.fix).toContain('Inställningar → E-post och aviseringar');
    expect(forms.fix).toContain('set_email_settings / PUT /api/v1/sites/{siteId}/integrations/email');
    expect(forms.fix).toContain('send_test_email');
    expect(preflightCheckIn(CHECKS[1]!, 'de').detail).toContain('verify_migration_urls');
  });

  it('uses the singular for one form', () => {
    const one = { ...CHECKS[2]!, detail: CHECKS[2]!.detail.replace('5 form(s)', '1 form(s)') };
    expect(preflightCheckIn(one, 'de').detail).toContain('Es gibt 1 Formular,');
    expect(preflightCheckIn(CHECKS[2]!, 'de').detail).toContain('Es gibt 5 Formulare,');
  });

  it('falls back to the server-text translation for a detail the check did not write itself', () => {
    const other = { ...CHECKS[0]!, detail: 'Some storage answer nobody translated.' };
    const words = preflightCheckIn(other, 'sv');
    expect(words.detail).toBe('Some storage answer nobody translated.');
    expect(words.label).toBe('Medielagring (R2)');
  });

  it('leaves a check without catalog words unchanged', () => {
    const source: PreflightCheck = { id: 'source_reachable', label: 'Source site', status: 'fail', severity: 'blocker', detail: 'https://old.example answered 500.', fix: 'Verify the URL — pass the site root, not a subpage.' };
    expect(preflightCheckIn(source, 'fr')).toEqual({ label: source.label, detail: source.detail, fix: source.fix });
  });
});
