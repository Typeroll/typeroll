// The Site's tools in the person's interface language: Redirects, Notebook,
// Insights, Migration, Move, New branch and Packages take their own words from
// the portal's catalogs; what people wrote and what the server answers stays.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INTERFACE_LANGUAGES, NOTEBOOK_RECORD_TYPES } from '@typeroll/shared';
import ConversionStatus from '../../components/ConversionStatus';
import Insights from '../../components/Insights';
import MigrationUrls, { redirectTargetError } from '../../components/MigrationUrls';
import NewBranchForm from '../../components/NewBranchForm';
import Notebook from '../../components/Notebook';
import PackageExport from '../../components/PackageExport';
import PackageImport, { ImportReportView, PackageSummary, PlanView } from '../../components/PackageImport';
import { SiteMoveProposal } from '../../components/SiteMoveProposal';
import { EXPORT_SECTIONS } from '../../components/package-export-model';
import { DESIGN_MODES, KIND_LABELS, WHOLE_LOOK_ADMIN_NOTE } from '../../components/package-import-model';
import { recordTypeView } from '../../components/site-records-model';
import { clientTranslator } from '../../i18n/client';
import { labelsFor, PORTAL_CATALOGS } from '../../i18n';
import { exportable, inspected as inspectedPackage } from './package-fixtures';

const PREFIXES = ['site.redirects.', 'site.notebook.', 'site.insights.', 'site.conversions.', 'site.migration.', 'site.move.', 'site.branches.', 'site.packages.'];
const page = (path: string) => fs.readFileSync(fileURLToPath(new URL(`../../pages/app/sites/[siteId]/${path}`, import.meta.url)), 'utf8');
const keys = Object.keys(PORTAL_CATALOGS.en).filter(key => PREFIXES.some(prefix => key.startsWith(prefix)));
const sv = (...prefixes: string[]) => labelsFor('sv', ...prefixes, 'site.common.');
const html = (element: ReturnType<typeof createElement>) => renderToStaticMarkup(element);
const inspected = inspectedPackage();
const coverage = { urls: [{ id: 'u1', path: '/old', sources: ['sitemap'], status: 'unhandled' }, { id: 'u2', path: '/kept', sources: ['sitemap'], status: 'migrated', target: '/kept' }], summary: { total: 2, migrated: 1, redirected: 0, excluded: 0, unhandled: 1, matched_draft: 0 } } as never;

describe('the catalog of the Site\'s tools', () => {
  it('has every text in every interface language', () => {
    expect(keys.length).toBeGreaterThan(300);
    for (const language of INTERFACE_LANGUAGES) {
      for (const key of keys) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
    }
  });

  it('keeps in English the words the package models have', () => {
    const en = PORTAL_CATALOGS.en;
    for (const { section, label, empty } of EXPORT_SECTIONS) {
      expect(en[`site.packages.export.section.${section}`]).toBe(label);
      expect(en[`site.packages.export.section_empty.${section}`]).toBe(empty);
    }
    for (const mode of DESIGN_MODES) {
      expect(en[`site.packages.import.mode.${mode.value}`]).toBe(mode.label);
      expect(en[`site.packages.import.mode_help.${mode.value}`]).toBe(mode.help);
    }
    for (const [kind, label] of Object.entries(KIND_LABELS)) expect(en[`site.packages.kind.${kind}`]).toBe(label);
    expect(en['site.packages.import.whole_look_note']).toBe(WHOLE_LOOK_ADMIN_NOTE);
  });
});

describe('the pages of the Site\'s tools', () => {
  it('take their words from the catalog and hand them to their components', () => {
    const redirects = page('redirects.astro');
    expect(redirects).toContain("<h1>{t('site.redirects.title')}</h1>");
    expect(redirects).toContain("t('site.redirects.rule_count', { count: redirects.length })");
    expect(redirects).not.toMatch(/>Add a redirect<|>No redirects yet\.<|>Undo</);
    expect(page('notebook.astro')).toContain("labels={labelsFor(language, 'site.notebook.', 'site.common.', 'site.shared.notebook.', 'content.shared.records.')}");
    expect(page('notebook.astro')).toContain("t('site.notebook.entry_count', { count })");
    expect(page('insights.astro')).toContain("labels={labelsFor(language, 'site.insights.', 'site.common.')}");
    expect(page('migration.astro')).toContain("labels={labelsFor(language, 'site.migration.', 'site.common.')}");
    expect(page('migration.astro')).toContain("t('site.migration.not_ready', { count: preflight.blockers.length })");
    expect(page('move.astro')).toContain("labels={labelsFor(language, 'site.move.', 'site.common.', 'site.shared.transfer.')}");
    expect(page('branches/new.astro')).toContain("labels={labelsFor(language, 'site.branches.', 'site.common.')}");
    expect(page('packages/index.astro')).toContain("const labels = labelsFor(language, 'site.packages.', 'site.common.', 'site.shared.export.', ...SHARED_LABELS.packages);");
    for (const path of ['redirects.astro', 'notebook.astro', 'insights.astro', 'migration.astro', 'move.astro', 'branches/new.astro', 'packages/index.astro'])
      expect(page(path), path).toContain('const t = translator(language);');
  });

  it('count in the language\'s own plural forms', () => {
    const t = clientTranslator(PORTAL_CATALOGS.en, { language: 'sv', messages: PORTAL_CATALOGS.sv });
    expect(t('site.redirects.rule_count', { count: 1 })).toBe('1 regel');
    expect(t('site.redirects.rule_count', { count: 3 })).toBe('3 regler');
    expect(t('site.notebook.entry_count', { count: 1 })).toBe('1 anteckning');
    const en = clientTranslator(PORTAL_CATALOGS.en);
    expect([en('site.redirects.rule_count', { count: 1 }), en('site.redirects.rule_count', { count: 0 })]).toEqual(['1 rule', '0 rules']);
    expect(en('site.migration.not_ready', { count: 2 })).toBe('Not ready to migrate — 2 blocker(s)');
  });
});

describe('the components of the Site\'s tools', () => {
  it('show the migration inventory in Swedish, and in English without labels', () => {
    const swedish = html(createElement(MigrationUrls, { siteId: 'cafe', initial: coverage, labels: sv('site.migration.') }));
    for (const text of ['Hitta publika WordPress-adresser', 'Källsajt', 'Ohanterade', 'Migrerade', 'Sökväg', 'Lägg till omdirigering', 'Undanta', 'Räkna om', '>ohanterad<', 'placeholder="Filtrera på sökväg"'])
      expect(swedish, text).toContain(text);
    expect(swedish).not.toMatch(/>Unhandled<|>Add redirect<|>Recompute<|Mark excluded/);
    // The address and where it came from stay as they are.
    expect(swedish).toContain('>/old<');
    expect(swedish).toContain('>sitemap<');
    const english = html(createElement(MigrationUrls, { siteId: 'cafe', initial: coverage }));
    for (const text of ['Discover public WordPress URLs', 'Source website', '>Unhandled<', 'Mark excluded', '>Recompute<', '>unhandled<', 'aria-label="Migration URL inventory"'])
      expect(english, text).toContain(text);
  });

  it('say what is wrong with a redirect target in the language given', () => {
    const t = clientTranslator(PORTAL_CATALOGS.en, sv('site.migration.'));
    expect(redirectTargetError('/old', '', t)).toBe('Ange sökvägen att omdirigera till, till exempel /services.');
    expect(redirectTargetError('/old', '/old', t)).toBe('Välj en annan adress än den du omdirigerar från.');
    expect(redirectTargetError('/old', '')).toBe('Enter the path to redirect to, such as /services.');
    expect(redirectTargetError('/old', '/new', t)).toBeNull();
  });

  it('show the new-branch form in Swedish with the version\'s own name', () => {
    const swedish = html(createElement(NewBranchForm, { siteId: 'cafe', base: { id: 'main', name: 'Huvudversion' }, returnTo: '/app/sites/cafe', labels: sv('site.branches.') }));
    expect(swedish).toContain('Utgår från <strong data-branch-base="true">Huvudversion</strong>. Grenen visar innehållet i Huvudversion tills du ändrar något på den.');
    expect(swedish).toContain('>Namn</label>');
    expect(swedish).toContain('>Skapa gren</button>');
    expect(swedish).toContain('>Avbryt</a>');
    const english = html(createElement(NewBranchForm, { siteId: 'cafe', base: { id: 'main', name: 'Main' }, returnTo: '/app/sites/cafe' }));
    expect(english).toContain('Starts from <strong data-branch-base="true">Main</strong>. The branch shows the content of Main until you change something on it. Main stays as it is, and search engines are kept away from the branch.');
    expect(english).toContain('>Create branch</button>');
  });

  it('show the move form in Swedish and keep the domain and the Organization names', () => {
    const organizations = [{ id: 'acme', name: 'Acme AB', groups: [{ id: 'default', name: 'Default' }] }];
    const swedish = html(createElement(SiteMoveProposal, { siteId: 'cafe', domain: 'cafe.example', organizations, labels: sv('site.move.') }));
    for (const text of ['Mottagande organisation', 'Flytta även cafe.example, utan avbrott för besökare där Cloudflare tillåter det', 'Befintliga formulärsvar', 'Flytta med sajten', 'Visa vad som flyttas', 'aria-label="Vad som flyttas"', '>Acme AB<'])
      expect(swedish, text).toContain(text);
    expect(swedish).not.toMatch(/Receiving Organization|Show what moves/);
    const english = html(createElement(SiteMoveProposal, { siteId: 'cafe', domain: 'cafe.example', organizations }));
    for (const text of ['Receiving Organization', 'Move cafe.example too, with no break for visitors where Cloudflare allows it', 'Existing form submissions', '>Show what moves<', 'placeholder="Organization id"'])
      expect(english, text).toContain(text);
  });

  it('show the notebook\'s own words in Swedish', () => {
    const brief = NOTEBOOK_RECORD_TYPES.find(item => item.shape === 'document')!;
    const swedish = html(createElement(Notebook, { siteId: 'cafe', view: recordTypeView(brief, 'read'), labels: sv('site.notebook.') }));
    expect(swedish).toContain('Du kan läsa anteckningsboken. Redaktörer och administratörer ändrar den.');
    expect(swedish).toContain('>Läser in…<');
    const english = html(createElement(Notebook, { siteId: 'cafe', view: recordTypeView(brief, 'read') }));
    expect(english).toContain('You can read the notebook. Editors and administrators change it.');
    expect(english).toContain('>Loading…<');
  });

  it('show Insights and the form conversions in Swedish while they load', () => {
    const insights = html(createElement(Insights, { siteId: 'cafe', labels: sv('site.insights.') }));
    expect(insights).toContain('>30 dagar<');
    expect(insights).toContain('>Läser in…<');
    expect(html(createElement(Insights, { siteId: 'cafe' }))).toContain('>30 days<');
    expect(html(createElement(ConversionStatus, { siteId: 'cafe', labels: sv('site.conversions.') }))).toContain('Läser in formulärkonverteringar…');
    expect(html(createElement(ConversionStatus, { siteId: 'cafe' }))).toContain('Loading form conversions…');
  });

  it('show the package export in Swedish, and in English without labels', () => {
    const labels = sv('site.packages.');
    const swedish = html(createElement(PackageExport, { siteId: 'cafe', canEdit: true, isAdmin: false, initial: exportable, labels }));
    for (const text of ['Exportera ett paket', 'Vad som ska exporteras', 'Mallar och delar', 'Hel sajt', 'Bara en sajtadministratör kan exportera hela sajten.', 'Blockmallar och sektioner', 'Stilar och design', 'Om paketet', '>Namn</label>', '(valfritt)', '>Exportera paketet</button>'])
      expect(swedish, text).toContain(text);
    expect(swedish).not.toMatch(/Export a package|What to export|>Whole site<|\(optional\)/);
    expect(swedish).toContain('<code>.typeroll</code>-fil');
    const english = html(createElement(PackageExport, { siteId: 'cafe', canEdit: true, isAdmin: false, initial: exportable }));
    for (const text of ['Export a package', 'Save parts of this site as a <code>.typeroll</code> file that anyone can import into their own site. The package carries no link to this Organization or Site: its images and fonts travel inside it.', 'Block templates and sections', 'Description <span class="muted">(optional)</span>', '>Export package</button>'])
      expect(english, text).toContain(text);
    expect(html(createElement(PackageExport, { siteId: 'cafe', canEdit: false, isAdmin: false, labels }))).toContain('Det krävs skrivbehörighet till sajten för att exportera ett paket.');
  });

  it('show the package import in Swedish, and in English without labels', () => {
    const labels = sv('site.packages.');
    expect(html(createElement(PackageImport, { siteId: 'cafe', canEdit: false, isAdmin: false, labels }))).toContain('Det krävs skrivbehörighet till sajten för att importera ett paket.');
    const idle = html(createElement(PackageImport, { siteId: 'cafe', canEdit: true, isAdmin: true, labels }));
    for (const text of ['Importera ett paket', 'Välj en .typeroll-fil', 'eller släpp den här.']) expect(idle, text).toContain(text);
    const summary = html(createElement(PackageSummary, { result: inspected, labels }));
    for (const text of ['>Utgivare<', '>Licens<', '>Innehåller<', 'aria-label="Signatur"', '>Mallar och delar<']) expect(summary, text).toContain(text);
    // The package's own name stays.
    expect(summary).toContain(inspected.package.name);
    const plan = html(createElement(PlanView, { result: inspected, labels }));
    expect(plan).toContain('>Vad importen gör<');
    const report = html(createElement(ImportReportView, { siteId: 'cafe', report: { created: {}, reused: {}, renamed: {}, warnings: [] } as never, result: inspected, labels }));
    expect(report).toContain(`${inspected.package.name} ${inspected.package.version} har importerats.`);
    const english = html(createElement(PackageSummary, { result: inspected }));
    for (const text of ['>Publisher<', '>Licence<', '>Contains<', 'aria-label="Signature"', '>Templates and parts<']) expect(english, text).toContain(text);
    expect(html(createElement(PackageImport, { siteId: 'cafe', canEdit: true, isAdmin: true }))).toContain('from a <code>.typeroll</code> file, for example a template pack you bought.');
  });
});
