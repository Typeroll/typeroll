// The words of the shared models (i18n/shared/*.ts): each model carries a small English table and takes a
// translator. English stays exactly what it was, the tables equal the English catalog, and the other
// languages read from the catalogs.
import { describe, expect, it } from 'vitest';
import { ROLE_DESCRIPTIONS, ROLE_LABELS, SITE_CAPABILITY_DESCRIPTIONS, SITE_CAPABILITY_LABELS, SITE_ROLE_DESCRIPTIONS, SITE_ROLE_LABELS, NOTEBOOK_RECORD_TYPES, type InterfaceLanguage } from '@typeroll/shared';
import { labelsFor, PORTAL_CATALOGS, translator } from '../../i18n';
import { SHARED_LABELS } from '../../i18n/shared-labels';
import { organizationRoleDescription, organizationRoleName, permissionName, roleWords, siteCapabilityDescription, siteCapabilityName, siteRoleDescription, siteRoleName } from '../../i18n/roles';
import { ACCOUNT_ENGLISH } from '../../i18n/shared/account';
import { BLOCK_TEMPLATES_ENGLISH } from '../../i18n/shared/block-templates';
import { CSS_ENGLISH } from '../../i18n/shared/css';
import { DELETION_ENGLISH } from '../../i18n/shared/deletion';
import { EXPORT_ENGLISH } from '../../i18n/shared/export';
import { FONTS_ENGLISH } from '../../i18n/shared/fonts';
import { GITHUB_ENGLISH } from '../../i18n/shared/github';
import { LIFECYCLE_ENGLISH } from '../../i18n/shared/lifecycle';
import { OAUTH_ENGLISH } from '../../i18n/shared/oauth';
import { PACKAGES_ENGLISH } from '../../i18n/shared/packages';
import { RECORDS_ENGLISH } from '../../i18n/shared/records';
import { ROLES_ENGLISH } from '../../i18n/shared/roles';
import { TOKEN_ENGLISH } from '../../i18n/shared/token';
import { TRANSFER_ENGLISH } from '../../i18n/shared/transfer';
import { actionLabel, countLines, importBlockers, packageApiError, packageWords, planGroups, reportCounts, reportSections, signatureNotice, type InspectPlan, type InspectResult } from '../../components/package-import-model';
import { exportProblems, initialExportDraft } from '../../components/package-export-model';
import { importedFromLabel, templateKindLabel } from '../../components/block-template-model';
import { NOTEBOOK_KIND_COPY, appRecordNote, enumLabel, fieldLabel, formFields, kindCopy, recordWords, recordWordsFor, typeLabel, typeLabelInSentence } from '../../components/site-records-model';
import { parseServiceInput } from '../../components/font-picker-model';
import { transferFailureMessage, transferSections, type TransferInventory } from '../../lib/site-transfer-form';
import { deletionContentLine, deletionFailureMessage, deletionStepsLine, type DeletionSummary } from '../../lib/site-deletion-form';
import { lifecycleFailureMessage } from '../../lib/site-lifecycle-form';
import { oauthErrorMessage } from '../../lib/auth-errors';
import { partlyDoneMessage } from '../../lib/account-deletion';
import { siteLanguageChoices, siteLanguageLabel } from '../../lib/site-language-choices';
import { CLOUDFLARE_TOKEN_PERMISSIONS, tokenPermissionPurpose } from '../../lib/publishing/cloudflare-token-permissions';
import { githubRepositoryAccessOptions, localizedRepositoryAccessOptions } from '../../lib/publishing/github-access-guide';

const TABLES = { ACCOUNT_ENGLISH, BLOCK_TEMPLATES_ENGLISH, CSS_ENGLISH, DELETION_ENGLISH, EXPORT_ENGLISH, FONTS_ENGLISH, GITHUB_ENGLISH, LIFECYCLE_ENGLISH, OAUTH_ENGLISH, PACKAGES_ENGLISH, RECORDS_ENGLISH, ROLES_ENGLISH, TOKEN_ENGLISH, TRANSFER_ENGLISH };
const OTHERS: InterfaceLanguage[] = ['sv', 'es', 'de', 'fr', 'nl'];
const all = (language: InterfaceLanguage) => ({ language, messages: PORTAL_CATALOGS[language] });

describe('the English tables of the shared models', () => {
  it.each(Object.entries(TABLES))('%s equals the English catalog, and every language has its keys', (_name, table) => {
    for (const [key, text] of Object.entries(table)) {
      expect(PORTAL_CATALOGS.en[key], key).toBe(text);
      for (const language of OTHERS) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
    }
  });

  it('the label prefixes a page passes cover every key of the model', () => {
    const covered = (table: Record<string, string>, prefixes: readonly string[]) => Object.keys(table).filter(key => !prefixes.some(prefix => key.startsWith(prefix)));
    expect(covered(PACKAGES_ENGLISH, SHARED_LABELS.packages)).toEqual([]);
    expect(covered(RECORDS_ENGLISH, SHARED_LABELS.notebook)).toEqual([]);
    expect(covered(ROLES_ENGLISH, SHARED_LABELS.roles)).toEqual([]);
  });
});

describe('role, capability and permission names', () => {
  it('are the shared constants in English, by default and through the English catalog', () => {
    for (const t of [undefined, translator('en')]) {
      for (const role of ['owner', 'admin', 'builder', 'editor'] as const) {
        expect(organizationRoleName(role, t)).toBe(ROLE_LABELS[role]);
        expect(organizationRoleDescription(role, t)).toBe(ROLE_DESCRIPTIONS[role]);
      }
      for (const role of ['viewer', 'editor', 'builder'] as const) {
        expect(siteRoleName(role, t)).toBe(SITE_ROLE_LABELS[role]);
        expect(siteRoleDescription(role, t)).toBe(SITE_ROLE_DESCRIPTIONS[role]);
      }
      for (const capability of ['publish', 'dns', 'forms'] as const) {
        expect(siteCapabilityName(capability, t)).toBe(SITE_CAPABILITY_LABELS[capability]);
        expect(siteCapabilityDescription(capability, t)).toBe(SITE_CAPABILITY_DESCRIPTIONS[capability]);
      }
      for (const permission of ['read', 'write', 'admin']) expect(permissionName(permission, t)).toBe(permission);
    }
  });

  it('read in Swedish, with Byggare and Läsare', () => {
    const t = translator('sv');
    expect(organizationRoleName('builder', t)).toBe('Byggare');
    expect(organizationRoleName('owner', t)).toBe('Ägare');
    expect(organizationRoleName('admin', t)).toBe('Administratör');
    expect(siteRoleName('viewer', t)).toBe('Läsare');
    expect(siteRoleName('builder', t)).toBe('Byggare');
    expect(siteRoleName('editor', t)).toBe('Redaktör');
    expect(siteCapabilityName('publish', t)).toBe('Publicera');
    expect(siteRoleDescription('viewer', t)).toBe('Ser sajtens sidor och innehåll; ändrar ingenting.');
    expect(permissionName('unknown-value', t)).toBe('unknown-value');
  });

  it('use the agreed terms in every language, for a component with labels too', () => {
    const builder = { sv: 'Byggare', de: 'Gestalter', es: 'Constructor', fr: 'Concepteur', nl: 'Bouwer' } as const;
    const viewer = { sv: 'Läsare', de: 'Betrachter', es: 'Lector', fr: 'Lecteur', nl: 'Lezer' } as const;
    for (const language of OTHERS) {
      const t = roleWords(labelsFor(language, ...SHARED_LABELS.roles));
      expect(siteRoleName('builder', t)).toBe(builder[language as keyof typeof builder]);
      expect(organizationRoleName('builder', t)).toBe(builder[language as keyof typeof builder]);
      expect(siteRoleName('viewer', t)).toBe(viewer[language as keyof typeof viewer]);
    }
  });
});

const plan: InspectPlan = {
  styles: [{ action: 'rename', from: 'hero', to: 'hero-2', name: 'Hero' }],
  block_types: [{ action: 'reuse', from: 'acme/card', to: 'acme/card' }],
  block_templates: [{ action: 'create', from: 'intro', to: 'intro', name: 'Intro' }],
  page_templates: [],
  global_blocks: [{ action: 'skip', from: 'header', to: 'header', name: 'Top', kind: 'header' }],
  menus: [],
  site_field_groups: [{ action: 'reuse', id: 'contact' }],
  pages: [{ action: 'create', from: 'about', to: 'about' }],
  design: { colors: {}, fonts: {} },
  fonts: [],
  media: [],
};
const result: InspectResult = {
  package: { id: 'acme', name: 'Acme', version: '1.0.0', kind: 'collection', created_at: '2026-01-01T00:00:00Z', counts: { block_templates: 3, styles: 1, pages: 2 }, author: { name: 'Acme' } },
  signature: { status: 'unsigned' }, plan, warnings: [], needs: { admin: true, font_licence: true, scripts: true },
};

describe('the package import plan', () => {
  it('is unchanged in English', () => {
    expect(planGroups(plan).map(group => group.label)).toEqual(['Block templates', 'Global blocks', 'Pages', 'Site fields', 'Block types', 'Styles']);
    expect(planGroups(plan).find(group => group.section === 'styles')!.rows[0]).toMatchObject({ actionLabel: 'Rename → hero-2', detail: 'The site has a different style with this id; the import adds this one beside it, and the imported blocks use it.' });
    expect(planGroups(plan).find(group => group.section === 'global_blocks')!.rows[0]).toMatchObject({ name: 'Top (Header)', actionLabel: 'Skip' });
    expect(planGroups(plan).find(group => group.section === 'block_types')!.rows[0]!.detail).toBe('The site already has an identical block type.');
    expect(countLines(result.package.counts)).toEqual(['3 block templates', '1 style', '2 pages']);
    expect(signatureNotice(result.signature, result.package.author)).toMatchObject({ label: 'Unsigned', text: 'Nobody signed this package. It says it comes from Acme, but that is not verified. Import it only if you trust where you got it.' });
    expect(importBlockers({ result, isAdmin: false, fontLicenceConfirmed: false, only: [] })).toEqual([
      'This import changes the site’s look; only an administrator or builder can import it.', 'Confirm the font licence first.', 'Review the package’s JavaScript and allow it first.', 'Choose at least one entry.',
    ]);
    expect(packageApiError(null, 500, 'The import').message).toBe('The import failed (500).');
    expect(packageApiError(null, 500, 'Something else').message).toBe('Something else failed (500).');
    expect(packageApiError({ error: 'From the server.' }, 400, 'The import').message).toBe('From the server.');
  });

  it('reads in German', () => {
    const t = packageWords(labelsFor('de', ...SHARED_LABELS.packages));
    expect(planGroups(plan, t).map(group => group.label)).toEqual(PORTAL_CATALOGS.de && [
      'Blockvorlagen', PORTAL_CATALOGS.de['nav.partials'], PORTAL_CATALOGS.de['nav.pages'], PORTAL_CATALOGS.de['nav.site_fields'], PORTAL_CATALOGS.de['nav.blocks'], PORTAL_CATALOGS.de['nav.styles'],
    ]);
    expect(actionLabel('create', 'x', t)).toBe(PORTAL_CATALOGS.de['content.common.create']);
    expect(actionLabel('reuse', 'x', t)).toBe('Vorhandenes verwenden');
    expect(actionLabel('rename', 'hero-2', t)).toBe('Umbenennen → hero-2');
    expect(actionLabel('skip', 'x', t)).toBe('Überspringen');
    expect(planGroups(plan, t).find(group => group.section === 'block_types')!.rows[0]!.detail).toBe('Die Website hat bereits einen identischen Blocktyp.');
    expect(countLines(result.package.counts, t)).toContain('3 Blockvorlagen');
    expect(countLines(result.package.counts, t)).toContain('1 Stil');
    expect(importBlockers({ result, isAdmin: false, fontLicenceConfirmed: true, scriptsAllowed: true }, t)).toEqual(['Dieser Import ändert das Erscheinungsbild der Website; nur ein Administrator oder Gestalter kann ihn importieren.']);
    expect(packageApiError(null, 500, 'The import', t).message).toBe('Import fehlgeschlagen (500).');
    const report = { created: { block_templates: ['intro'] }, reused: { styles: 2 }, renamed: [{ section: 'styles', from: 'hero', to: 'hero-2' }] };
    const sections = reportSections(report, 'site-1', t);
    expect(sections.map(section => section.label)).toEqual(['Blockvorlagen', PORTAL_CATALOGS.de['nav.styles']]);
    expect(reportCounts(sections[1]!, report, t)).toBe('2 wiederverwendet, 1 umbenannt');
    expect(sections[1]!.renamed[0]!.label).toBe('hero-2 (vorher hero)');
  });

  it('says what blocks an export, in English and Dutch', () => {
    const draft = { ...initialExportDraft(null), meta: { ...initialExportDraft(null).meta, name: '' } };
    expect(exportProblems(draft, null, true).name).toBe('Give the package a name.');
    expect(exportProblems(draft, null, true, translator('nl')).name).toBe(PORTAL_CATALOGS.nl['site.shared.export.name_required']);
  });

  it('names a block template’s kind and origin', () => {
    expect(templateKindLabel({ kind: 'section' })).toBe('Section');
    expect(templateKindLabel({ kind: 'section' }, translator('fr'))).toBe(PORTAL_CATALOGS.fr['content.shared.block_templates.section']);
    expect(importedFromLabel({ imported_from: { package_name: 'Acme', version: '1.2.0' } as never })).toBe('From Acme 1.2.0');
    expect(importedFromLabel({ imported_from: { package_name: 'Acme', version: '1.2.0' } as never }, translator('sv'))).toBe('Från Acme 1.2.0');
  });
});

const inventory: TransferInventory = {
  blockers: [{ code: 'x', message: 'Blocked.' }], moves: [{ kind: 'pages', message: '12 pages' }], stays: [{ kind: 'domain', message: 'The domain' }],
  revoked: [{ kind: 'keys', message: 'API keys' }], needs_reconnect: [{ kind: 'publishing', message: 'Publishing' }], backup: [{ kind: 'backup', message: 'A backup' }],
  removed_from_source: [{ kind: 'pages', message: 'The Pages project' }], digest: 'd',
};

describe('site transfers', () => {
  it('keep their English section headings and messages', () => {
    expect(transferSections(inventory).map(section => section.heading)).toEqual([
      'Resolve first', 'Moves to the receiving Organization', 'Stays with this Organization', 'Revoked', 'The receiver connects again', 'Backed up before anything moves', 'Removed from this Organization afterwards',
    ]);
    expect(transferFailureMessage(401, null)).toBe('Your session has ended. Sign in again and open the transfer again.');
    expect(transferFailureMessage(0, null)).toBe('The request failed (network error). Try again.');
    expect(transferFailureMessage(500, null)).toBe('The request failed (500). Try again.');
  });

  it('read in French', () => {
    const t = translator('fr');
    expect(transferSections(inventory, t).map(section => section.heading)).toEqual([
      'À régler d’abord', 'Passe à l’organisation destinataire', 'Reste dans cette organisation', 'Révoqué', 'Le destinataire reconnecte', 'Sauvegardé avant tout déplacement', 'Retiré de cette organisation ensuite',
    ]);
    // The lines are the server's own and stay as served.
    expect(transferSections(inventory, t)[1]!.lines).toEqual(['12 pages']);
    expect(transferFailureMessage(401, null, t)).toBe('Votre session a expiré. Connectez-vous de nouveau et rouvrez le transfert.');
  });
});

const summary: DeletionSummary = {
  site: 's', name: 'S', status: 'ready', archived: false, media_records: 2, pages: 1, versions: 3, forms: 1, submissions: 4, documents: 20, api_keys: 1, removed: [], untouched: [], blockers: [],
};

describe('site deletion, archiving and restoring', () => {
  it('are unchanged in English', () => {
    expect(deletionContentLine(summary)).toBe('1 page, 3 versions, 2 media files, 1 form, 4 form submissions, and everything else stored for the site (20 records in all).');
    expect(deletionStepsLine(summary)).toBe('Typeroll archives the site, removes its media from your organization\'s storage, revokes its API keys and deletes its content. This cannot be undone. If it stops half way, start it again here to finish.');
    expect(deletionStepsLine({ ...summary, archived: true, media_records: 0, api_keys: 0 })).toBe('Typeroll deletes its content. This cannot be undone. If it stops half way, start it again here to finish.');
    expect(deletionFailureMessage(0, null)).toBe('The site could not be deleted (network error). Try again; the deletion continues where it stopped.');
    expect(deletionFailureMessage(503, null)).toBe('A service did not answer. Nothing more was deleted. Try Delete site again in a moment; it continues where it stopped.');
    expect(lifecycleFailureMessage('archive', 403, null)).toBe('You do not have permission to archive this site. An administrator of the organization can.');
    expect(lifecycleFailureMessage('restore', 409, { error: 'Busy.' })).toBe('The site could not be restored: Busy.');
    expect(lifecycleFailureMessage('archive', 0, null)).toBe('Could not archive the site (network error). Try again.');
  });

  it('read in Swedish and Spanish', () => {
    expect(deletionContentLine(summary, translator('sv'))).toBe('1 sida, 3 versioner, 2 mediefiler, 1 formulär, 4 formulärsvar och allt annat som finns lagrat för sajten (totalt 20 poster).');
    expect(deletionStepsLine(summary, translator('sv'))).toContain('arkiverar sajten, tar bort dess media från organisationens lagring, återkallar dess API-nycklar och raderar dess innehåll');
    expect(lifecycleFailureMessage('archive', 403, null, translator('es'))).toBe(PORTAL_CATALOGS.es['site.shared.lifecycle.forbidden.archive']);
  });
});

describe('sign-in and account messages', () => {
  it('are unchanged in English', () => {
    expect(oauthErrorMessage('state_mismatch')).toBe('This sign-in has expired or was already used, for example in another tab. Please sign in again.');
    expect(oauthErrorMessage('account_not_linked')).toBe('An account already uses this email address, and GitHub has not verified it. Verify the address in your GitHub email settings, or sign in with your email and password.');
    expect(oauthErrorMessage('account_not_linked', { provider: 'Acme', passwordSignIn: false })).toBe('An account already uses this email address, and Acme has not confirmed that the address is verified. Verify it with Acme and try again.');
    expect(oauthErrorMessage('anything', { provider: 'Acme' })).toBe('Could not sign in with Acme. Please try again or use your email and password.');
    expect(oauthErrorMessage('anything', { provider: 'Acme', passwordSignIn: false })).toBe('Could not sign in with Acme. Please try again.');
    expect(partlyDoneMessage(new URLSearchParams('left=2&invitations=revoked'))).toBe('Your account could not be deleted right now. Your devices, API tokens and AI connections were signed out, you left 2 Organizations and pending invitations were revoked. Try again.');
    expect(partlyDoneMessage(new URLSearchParams(''))).toBe('Your account could not be deleted right now. Your devices, API tokens and AI connections were signed out. Try again.');
  });

  it('read in the person’s language', () => {
    expect(oauthErrorMessage('access_denied', { provider: 'Acme', t: translator('sv') })).toBe('Inloggningen med Acme avbröts.');
    expect(partlyDoneMessage(new URLSearchParams('left=1'), translator('de'))).toBe(`${PORTAL_CATALOGS.de['core.shared.account_delete.partly_done']!.replace('{done}', `${PORTAL_CATALOGS.de['core.shared.account_delete.signed_out']} und ${PORTAL_CATALOGS.de['core.shared.account_delete.left.one']!.replace('{count}', '1')}`)}`);
  });

  it('name the site languages in the person’s language', () => {
    expect(siteLanguageLabel('sv')).toBe('Swedish (svenska)');
    expect(siteLanguageChoices('en-GB')[0]).toMatchObject({ tag: 'en-GB' });
    expect(siteLanguageLabel('de', 'sv')).toBe('tyska (Deutsch)');
    expect(siteLanguageChoices(null, 'sv').map(choice => choice.tag).sort()).toEqual(siteLanguageChoices(null).map(choice => choice.tag).sort());
  });
});

describe('record lists and the Notebook', () => {
  const rule = NOTEBOOK_RECORD_TYPES.find(item => item.type === 'rule')!;
  const source = NOTEBOOK_RECORD_TYPES.find(item => item.type === 'source')!;

  it('keep English, and the kinds’ copy equals the model’s own', () => {
    for (const definition of NOTEBOOK_RECORD_TYPES) {
      if (NOTEBOOK_KIND_COPY[definition.type]) expect(kindCopy(definition)).toEqual(NOTEBOOK_KIND_COPY[definition.type]);
      expect(typeLabel(definition)).toBe(definition.label);
      expect(typeLabelInSentence(definition)).toBe(definition.label.toLowerCase());
    }
    expect(formFields(source).find(field => field.hint.startsWith('Give'))?.hint).toMatch(/^Give a [a-z ]+ or a [a-z ]+\.$/);
    expect(appRecordNote({ ...rule, app: { id: 'a', name: 'Acme' } } as never)).toBe('Kept by Acme. Records are working data about the Site and are never published, except what the app itself publishes from them.');
  });

  it('know every name, choice and description the notebook’s list types declare', () => {
    const known = (hints: boolean) => new Set<string>(Object.entries(RECORDS_ENGLISH).filter(([key]) => key.startsWith('content.shared.records.known.') && key.startsWith('content.shared.records.known.hint.') === hints).map(([, text]) => text));
    const names = known(false), hints = known(true);
    const missing: string[] = [];
    const check = (name: string, schema: { title?: string; enum?: string[]; description?: string; readOnly?: boolean; items?: { properties?: Record<string, { title?: string }> } }, where: string) => {
      if (!names.has(fieldLabel(name, schema))) missing.push(`${where}: ${fieldLabel(name, schema)}`);
      for (const value of schema.enum ?? []) if (!names.has(enumLabel(value))) missing.push(`${where}=${value}`);
      if (schema.description && !schema.enum && !schema.readOnly && !hints.has(schema.description)) missing.push(`${where} hint: ${schema.description}`);
      for (const [child, childSchema] of Object.entries(schema.items?.properties ?? {})) if (!names.has(fieldLabel(child, childSchema))) missing.push(`${where}.${child}`);
    };
    for (const definition of NOTEBOOK_RECORD_TYPES.filter(item => item.shape !== 'document')) {
      if (!names.has(definition.label)) missing.push(`type ${definition.label}`);
      for (const [name, schema] of Object.entries(definition.schema.properties)) check(name, schema as never, `${definition.type}.${name}`);
    }
    expect(missing).toEqual([]);
  });

  it('read in Swedish and German', () => {
    const sv = recordWordsFor(translator('sv'), 'sv'), de = recordWords(all('de'));
    expect(kindCopy(rule, sv).title).toBe(PORTAL_CATALOGS.sv['site.shared.notebook.kind.rule.title']);
    expect(typeLabel(rule, sv)).toBe('Regel');
    expect(typeLabelInSentence(rule, sv)).toBe('regel');
    // German keeps the capital of a noun inside a sentence.
    expect(typeLabelInSentence(rule, de)).toBe(typeLabel(rule, de));
    expect(enumLabel('answered', sv)).toBe(PORTAL_CATALOGS.sv['content.shared.records.known.answered']);
    expect(enumLabel('something_else', sv)).toBe('Something else');
    expect(formFields(source, [], sv).find(field => field.name === 'title')?.label).toBe(PORTAL_CATALOGS.sv['content.shared.records.known.title']);
  });
});

describe('publishing connections', () => {
  it('have a translated purpose for every Cloudflare token permission', () => {
    const t = translator('sv');
    for (const permission of CLOUDFLARE_TOKEN_PERMISSIONS) {
      expect(tokenPermissionPurpose(permission)).toBe(permission.purpose);
      expect(tokenPermissionPurpose(permission, t), permission.purpose).not.toBe(permission.purpose);
    }
  });

  it('translate the GitHub access choices a diagnosis carries, and keep what they do not know', () => {
    const served = githubRepositoryAccessOptions('acme');
    const local = localizedRepositoryAccessOptions(served, translator('sv'));
    expect(local.map(option => option.mode)).toEqual(['placeholder', 'existing', 'all']);
    expect(local[0]!.label).toBe('Skapa ett kodförråd som platshållare');
    expect(local[0]!.create_url).toBe(served[0]!.create_url);
    expect(local[0]!.create_instruction).toContain('acme');
    expect(local[2]!.instruction).toBe('Välj All repositories på GitHub.');
    expect(localizedRepositoryAccessOptions([{ ...served[1]!, label: 'Something newer' }], translator('sv'))[0]!.label).toBe('Something newer');
    expect(localizedRepositoryAccessOptions(served, translator('en'))).toEqual(served);
  });

  it('say what is wrong with a font service address', () => {
    expect(parseServiceInput('')).toEqual({ error: 'Enter an Adobe Fonts web project ID or a stylesheet URL.' });
    expect(parseServiceInput('', translator('fr'))).toEqual({ error: PORTAL_CATALOGS.fr['site.shared.fonts.service_required'] });
  });
});
