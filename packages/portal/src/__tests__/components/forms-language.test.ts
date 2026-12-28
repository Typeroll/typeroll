// The Forms and Workflows screens in the person's interface language: their own
// words come from the portal's catalogs (i18n/catalogs/<language>/forms.json).
// What visitors read (a field's label, the button text, the success message)
// is the form's content and stays as it was written.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CONNECTOR_CATALOG, INTERFACE_LANGUAGES, INTERFACE_TERMS, catalogIssues, type InterfaceLanguage } from '@typeroll/shared';
import FormsManager from '../../components/FormsManager';
import FormEditor from '../../components/FormEditor';
import FormSubmissions, { SPAM_REASON_LABELS } from '../../components/FormSubmissions';
import FormSubmissionRetention from '../../components/FormSubmissionRetention';
import FormSpamProtection, { spamUpgradeNote, type SpamProtectionState } from '../../components/FormSpamProtection';
import WorkflowDetail from '../../components/WorkflowDetail';
import StartWorkflow from '../../components/StartWorkflow';
import { submissionsExportSummary } from '../../components/form-submissions-export-model';
import { actionText, formsTranslator } from '../../components/forms-i18n';
import { actionRegistry } from '../../lib/forms/actions';
import { CONNECTOR_ACTION_PREFIX } from '../../lib/connectors/registry';
import { connectorConfigFields } from '../../lib/connectors/form-action';
import { PORTAL_CATALOGS, labelsFor, translator } from '../../i18n';
import { FIELD_TYPE_LABELS, fieldTypeLabel } from '../../lib/forms/field-type-labels';
import { successEmailWarning } from '../../lib/forms/success-email';
import { FAILURE_KINDS, describeFailureConsequences, describeFailureKinds, type FailureWindow } from '../../lib/forms/delivery-failures';
import { workflows } from '../../lib/workflows/registry';
import type { WorkflowRecord } from '../../lib/workflows/types';

const read = (path: string) => fs.readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const formsKeys = Object.keys(PORTAL_CATALOGS.en).filter(key => key.startsWith('forms.'));
const only = (language: InterfaceLanguage) => Object.fromEntries(Object.entries(PORTAL_CATALOGS[language]).filter(([key]) => key.startsWith('forms.')));
const titled = (word: string) => word[0]!.toUpperCase() + word.slice(1);
const sv = labelsFor('sv', 'forms.');
const en = translator('en') as (key: string, values?: Record<string, string | number>) => string;
const text = (html: string) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<\/?(strong|em|code|a)\b[^>]*>/g, '').replace(/<[^>]+>/g, ' ');

const form = { id: 'contact', name: 'Kontakt', kind: 'form', field_count: 3, step_count: 2, has_steps: true, action_count: 1, submission_count: 1, created_at: '2026-01-01T00:00:00.000Z' };
const editor = (extra: Record<string, unknown> = {}) => ({
  siteId: 'cafe', formId: 'contact',
  initialForm: {
    name: 'Contact', submit_text: 'Send it', success_message: 'Thanks for writing', success_redirect_url: '', partial_ttl_days: 30,
    has_steps: false, steps: [], allow_back: null, show_progress: false as const, required_marker: false, actions: [],
  },
  fields: [{ name: 'message', label: 'Your message', type: 'textarea', required: true, placeholder: 'Write here', options: [] }],
  fieldsEditable: true, stepWarnings: [], hasConnector: false, canWrite: true, canManageActions: true,
  ...extra,
});
const spamState: SpamProtectionState = {
  mode: 'platform', platform_turnstile_available: true, provider: null, site_key: null, secret_key: null, updated_at: null, crypto_configured: true,
  content_filter: 'standard', live_pages_published: false, site_render_version: 45, live_render_version: null, live_pages_have_ticket: false,
  own_widget_required_on_older_pages: false, enforced_forms: [],
};

describe('the forms catalog', () => {
  it('has every text in every interface language, with its placeholders and without ruled-out words', () => {
    expect(formsKeys.length).toBeGreaterThan(350);
    for (const language of INTERFACE_LANGUAGES) {
      if (language === 'en') continue;
      expect(catalogIssues(language, only(language), only('en')), language).toEqual([]);
      for (const [key, message] of Object.entries(only(language))) expect(message.trim(), `${language} ${key}`).not.toBe('');
    }
  });

  it('names forms and submissions as the term list does', () => {
    for (const language of INTERFACE_LANGUAGES) {
      const t = translator(language) as typeof en, terms = INTERFACE_TERMS[language];
      expect(t('forms.list.heading'), language).toBe(titled(terms['term.form.plural']));
      expect(t('forms.editor.tab.submissions'), language).toBe(titled(terms['term.submission.plural']));
      expect(t('forms.submissions.item'), language).toBe(titled(terms['term.submission']));
      expect(t('forms.submissions.delete_confirm').toLowerCase(), language).toContain(terms['term.submission'].toLowerCase());
      expect(t('forms.manager.delete_confirm').toLowerCase(), language).toContain(terms['term.delete'].toLowerCase());
      expect(t('forms.common.remove').toLowerCase(), language).toBe(terms['term.remove']);
    }
    const t = translator('sv') as typeof en;
    expect(t('forms.manager.submissions', { count: 1 })).toBe('1 svar');
    expect(t('forms.submissions.empty')).toBe('Inga svar ännu.');
    expect(t('forms.failures.unreported')).toContain('sajtinställningarna');
  });

  it('keeps the English words of the libraries it stands in for', () => {
    for (const [type, label] of Object.entries(FIELD_TYPE_LABELS)) expect(en(`forms.field_type.${type}`), type).toBe(label);
    for (const [reason, label] of Object.entries(SPAM_REASON_LABELS)) expect(en(`forms.submissions.spam_reason.${reason}`), reason).toBe(label);
    expect(en('forms.editor.success_email_warning')).toBe(successEmailWarning({ success_message: 'We confirm by email', actions: [] }));
    for (const kind of FAILURE_KINDS) {
      const window: FailureWindow = { total: 2, late: 0, by_kind: { [kind]: 2 }, by_stage: {}, by_reason: {} };
      expect(en(`forms.failures.kind.${kind}`, { count: 2 }), kind).toBe(describeFailureKinds(window));
    }
    const all: FailureWindow = { total: 3, late: 0, by_kind: {}, by_stage: {}, by_reason: { 'ticket.network': 1, 'submit.timeout': 1, 'security_check.error': 1 } };
    expect(describeFailureConsequences(all)).toEqual([en('forms.failures.consequence.not_sent'), en('forms.failures.consequence.maybe_arrived'), en('forms.failures.consequence.kept_as_spam')]);
    for (const [type, def] of Object.entries(workflows)) {
      expect(en(`forms.workflows.type.${type}.label`), type).toBe(def.label);
      expect(en(`forms.workflows.type.${type}.description`), type).toBe(def.description);
      for (const step of def.steps) expect(en(`forms.workflows.step.${type}.${step.name}`), `${type} ${step.name}`).toBe(step.label);
    }
  });
});

describe('the forms list', () => {
  it('reads in Swedish with labels and in English without', () => {
    const swedish = text(renderToStaticMarkup(createElement(FormsManager, { siteId: 'cafe', initialForms: [form], canWrite: true, startCreating: true, labels: sv })));
    expect(swedish).toContain('1 svar');
    expect(swedish).toContain('3 fält');
    expect(swedish).toContain('2 steg');
    expect(swedish).toContain('Nytt formulär');
    expect(swedish).toContain('Skapas utifrån namnet.');
    expect(swedish).not.toMatch(/submission|New form|Create|Cancel/);
    // The form keeps the name it was given.
    expect(swedish).toContain('Kontakt');
    const english = text(renderToStaticMarkup(createElement(FormsManager, { siteId: 'cafe', initialForms: [form], canWrite: true, startCreating: true })));
    expect(english).toContain('1 submission · 3 fields · 2 steps');
    expect(english).toContain('Made from the name. Used by the Form block, the API and agents, and cannot be changed later.');
    expect(text(renderToStaticMarkup(createElement(FormsManager, { siteId: 'cafe', initialForms: [], canWrite: false, labels: sv })))).toContain('Inga formulär ännu.');
  });

  it('gets its words from the page', () => {
    const page = read('../../pages/app/sites/[siteId]/forms/index.astro');
    expect(page).toContain("labels={labelsFor(language, 'forms.common.', 'forms.manager.')}");
    expect(page).toContain("labels={labelsFor(language, 'forms.common.', 'forms.spam.')}");
    expect(page).toContain("labels={labelsFor(language, 'forms.common.', 'forms.retention.')}");
    expect(page).toContain("t('forms.list.heading')");
    expect(page).not.toContain('<h1>Forms</h1>');
  });

  it('words retention and spam protection in Swedish', () => {
    const retention = text(renderToStaticMarkup(createElement(FormSubmissionRetention, { siteId: 'cafe', initialDays: 90, labels: sv })));
    expect(retention).toContain('Lagringstid för svar');
    expect(retention).toContain('Just nu: 90 dagar.');
    expect(retention).not.toMatch(/Submission|retention/);
    expect(text(renderToStaticMarkup(createElement(FormSubmissionRetention, { siteId: 'cafe', initialDays: 90 })))).toContain('Currently: 90 days.');

    const spam = text(renderToStaticMarkup(createElement(FormSpamProtection, { siteId: 'cafe', initial: spamState, formNames: {}, labels: sv })));
    expect(spam).toContain('Skräppostskydd');
    expect(spam).toContain('Cloudflare Turnstile, utan att du behöver ställa in något');
    expect(spam).toContain('Sajten har inte publicerats ännu.');
    expect(spam).not.toMatch(/Spam protection|Content filter|Site key/);
    expect(spamUpgradeNote({ ...spamState, live_pages_published: true, live_render_version: 34 }, formsTranslator(sv)))
      .toBe('De publicerade sidorna använder renderingsversion 34. Uppgradera sajten till renderingsversion 35 och publicera den, så får formulären sidvisningsbiljetten och Turnstile-kontrollen.');
    const english = text(renderToStaticMarkup(createElement(FormSpamProtection, { siteId: 'cafe', initial: spamState, formNames: {} })));
    expect(english).toContain('ticket for each page view, Cloudflare Turnstile, with no setup needed, and a content filter. Suspected spam goes to each form’s Spam view instead of the inbox');
    expect(english).toContain('open Turnstile → Add widget, choose Managed,');
  });
});

describe('the form editor', () => {
  it('translates its own words and leaves what visitors read alone', () => {
    const html = renderToStaticMarkup(createElement(FormEditor, { ...editor(), labels: sv }));
    const swedish = text(html);
    for (const word of ['Översikt', 'Åtgärder', 'Svar', 'Text på skicka-knappen', 'Bekräftelsemeddelande', 'Fält 1', 'Etikett', 'Fältnamn', 'Platshållare', 'Obligatoriskt', 'Lägg till fält', 'Lång text', 'Spara'])
      expect(swedish, word).toContain(word);
    expect(swedish).not.toMatch(/Overview|Submissions|Submit button text|Success message|Field name|Required|Add field|Long text|Save/);
    // The form's content: its name, the button text, the success message, a field's label and placeholder.
    for (const value of ['Contact', 'Send it', 'Thanks for writing', 'Your message', 'Write here']) expect(html, value).toContain(`value="${value}"`);
  });

  it('reads in English without labels, as before', () => {
    const english = text(renderToStaticMarkup(createElement(FormEditor, editor())));
    for (const word of ['Overview', 'Actions', 'Submissions', 'Submit button text', 'Success message', 'Redirect after submit (optional)', 'Mark required fields with an asterisk (*) after their label', 'Field 1', 'Label', 'Field name', 'Placeholder', 'Required', 'Add field', 'Save'])
      expect(english, word).toContain(word);
    expect(fieldTypeLabel('textarea')).toBe('Long text');
    expect(fieldTypeLabel('textarea', formsTranslator(sv))).toBe('Lång text');
    expect(fieldTypeLabel('app/custom', formsTranslator(sv))).toBe('app/custom');
  });

  it('warns in Swedish about a success message that promises an email', () => {
    const base = editor();
    const html = text(renderToStaticMarkup(createElement(FormEditor, { ...base, initialForm: { ...base.initialForm, success_message: 'We confirm by email' }, labels: sv })));
    expect(html).toContain('Bekräftelsemeddelandet nämner ett mejl');
    expect(html).toContain('Öppna Åtgärder');
  });

  it('gets its words from the page, the submissions inbox included', () => {
    expect(read('../../pages/app/sites/[siteId]/forms/[formId].astro')).toContain("labels={labelsFor(language, 'forms.common.', 'forms.editor.', 'forms.action.', 'forms.field_type.', 'forms.submissions.')}");
    expect(read('../../components/FormEditor.tsx')).toContain('canReviewSpam={canManageActions} labels={labels} />');
    expect(text(renderToStaticMarkup(createElement(FormSubmissions, { siteId: 'cafe', formId: 'contact', canWrite: true, showWebhookStatus: true, canReviewSpam: true, labels: sv }))))
      .toMatch(/Inkorg\s+Skräppost\s+Läser in…/);
    expect(text(renderToStaticMarkup(createElement(FormSubmissions, { siteId: 'cafe', formId: 'contact', canWrite: true, showWebhookStatus: true, canReviewSpam: true }))))
      .toMatch(/Inbox\s+Spam\s+Loading…/);
  });

  it('sums up an export in the language given', () => {
    const t = formsTranslator(sv);
    expect(submissionsExportSummary(0, 0, t)).toBe('Inget att exportera.');
    expect(submissionsExportSummary(1, 1, t)).toBe('1 svar exporterades.');
    expect(submissionsExportSummary(1200, 3, t)).toBe('1200 svar exporterades i 3 filer.');
    expect(submissionsExportSummary(2, 1, formsTranslator(labelsFor('de', 'forms.submissions.')))).toBe('2 Einsendungen exportiert.');
    expect(submissionsExportSummary(1, 1)).toBe('Exported 1 submission.');
    expect(submissionsExportSummary(1200, 3)).toBe('Exported 1200 submissions in 3 files.');
  });
});

describe('the failed attempts notice', () => {
  it('is worded from the catalog, in the person\'s language', () => {
    const source = read('../../components/FormDeliveryFailures.astro');
    expect(source).toContain("t('forms.failures.last_24_hours' as MessageKey, { count: failures.last_24_hours.total, week: failures.last_7_days.total })");
    expect(source).toContain("t('forms.failures.unreported')");
    expect(source).not.toContain('The visitors');
    const t = translator('sv') as typeof en;
    expect(t('forms.failures.last_7_days', { count: 1 })).toBe('1 försök att skicka formuläret misslyckades de senaste 7 dagarna, inget det senaste dygnet.');
    expect(translator('de')('forms.failures.kind.timeout' as never, { count: 1 })).toBe('1 erhielt nicht rechtzeitig eine Antwort');
    expect(translator('de')('forms.failures.kind.timeout' as never, { count: 4 })).toBe('4 erhielten nicht rechtzeitig eine Antwort');
    expect(en('forms.failures.last_24_hours', { count: 1, week: 5 })).toBe('1 attempt to send this form failed in the last 24 hours (5 in the last 7 days).');
  });
});

describe('workflows', () => {
  const run = { id: 'wf1', site_id: 'cafe', type: 'link_check', status: 'paused_for_review', current_step: 'verify_links', progress: { completed: 1, total: 2 } } as unknown as WorkflowRecord;

  it('show a run in Swedish with labels and in English without', () => {
    const labels = labelsFor('sv', 'forms.common.', 'forms.workflows.detail.', 'forms.workflows.status.');
    const swedish = text(renderToStaticMarkup(createElement(WorkflowDetail, { siteId: 'cafe', workflowId: 'wf1', initial: run, stepNames: [{ name: 'extract_links', label: 'Hämta länkar från sidorna' }], labels })));
    for (const word of ['väntar på granskning', 'Aktuellt steg: verify_links', '1/2 steg', 'Avbryt körningen', 'Granskning krävs', 'Arbetsflödet är pausat för granskning.', 'Godkänn och fortsätt', 'Hämta länkar från sidorna'])
      expect(swedish, word).toContain(word);
    expect(swedish).not.toMatch(/Current step|Cancel run|Review required|Approve/);
    const english = text(renderToStaticMarkup(createElement(WorkflowDetail, { siteId: 'cafe', workflowId: 'wf1', initial: run, stepNames: [] })));
    for (const word of ['paused for review', 'Current step: verify_links', '1/2 steps', 'Cancel run', 'Review required', 'Approve &amp; continue']) expect(english, word).toContain(word);
  });

  it('ask for a workflow\'s settings in Swedish with labels and in English without', () => {
    const labels = labelsFor('sv', 'forms.common.', 'forms.workflows.start.', 'forms.workflows.field.url_parity.', 'forms.workflows.option.');
    const html = renderToStaticMarkup(createElement(StartWorkflow, { siteId: 'cafe', type: 'url_parity', labels }));
    for (const word of ['Adress att kontrollera (valfritt)', 'Kontrollera även den gamla sajten', 'Starta arbetsflödet', '>nej</option>', '>ja</option>']) expect(html, word).toContain(word);
    // The values sent stay as they are.
    expect(html).toContain('<option value="false"');
    expect(html).toContain('placeholder="https://www.example.com"');
    const english = renderToStaticMarkup(createElement(StartWorkflow, { siteId: 'cafe', type: 'migration' }));
    for (const word of ['WordPress site URL', 'The /wp-json/ endpoint must be publicly reachable.', 'Typeroll Helper API key (optional)', 'Start workflow', 'placeholder="https://oldsite.com"']) expect(english, word).toContain(word);
    expect(renderToStaticMarkup(createElement(StartWorkflow, { siteId: 'cafe', type: 'content_generation' }))).toContain('placeholder="professional, friendly"');
    expect(text(renderToStaticMarkup(createElement(StartWorkflow, { siteId: 'cafe', type: 'seo_audit', labels })))).toContain('Arbetsflödet behöver inga inställningar.');
  });

  it('get their words from the pages', () => {
    const index = read('../../pages/app/sites/[siteId]/workflows/index.astro');
    expect(index).toContain("words(`forms.workflows.type.${type}.label`, def.label)");
    expect(index).toContain("words(`forms.workflows.status.${wf.status}`, wf.status)");
    // The status stays the class name's value.
    expect(index).toContain('class={`badge badge--${wf.status}`}');
    const detail = read('../../pages/app/sites/[siteId]/workflows/[workflowId].astro');
    expect(detail).toContain("labels={labelsFor(language, 'forms.common.', 'forms.workflows.detail.', 'forms.workflows.status.')}");
    expect(detail).toContain("label: words(`forms.workflows.step.${wf.type}.${s.name}`, s.label)");
    expect(read('../../pages/app/sites/[siteId]/workflows/new.astro')).toContain("labels={labelsFor(language, 'forms.common.', 'forms.workflows.start.', `forms.workflows.field.${type}.`, 'forms.workflows.option.', 'core.publish.', 'core.common.')}");
    const t = translator('sv') as typeof en;
    expect(t('forms.workflows.heading')).toBe(translator('sv')('nav.workflows'));
    expect(t('forms.workflows.type.site_planning.label')).toBe('Planera en ny sajt');
  });
});

describe('the actions a form can run', () => {
  it('are named in the person’s language: every built-in action, its settings and their help', async () => {
    const registry = await actionRegistry();
    // The core action, and each tool of the built-in catalog that adds people from a form (Mailchimp).
    const tools = CONNECTOR_CATALOG.filter(connector => connector.form_action).map(connector => ({
      type: `${CONNECTOR_ACTION_PREFIX}${connector.id}`, label: connector.form_action!.label, config_fields: connectorConfigFields(connector) }));
    const builtIn = [registry.get('webhook')!, ...tools];
    expect(tools.length).toBeGreaterThan(0);
    for (const language of INTERFACE_LANGUAGES.filter(code => code !== 'en')) {
      const t = formsTranslator(labelsFor(language, 'forms.'));
      for (const action of builtIn) {
        expect(actionText(t, action.type, 'label', action.label), `${language} ${action.type}`).not.toBe(action.label);
        for (const field of action.config_fields ?? []) {
          const label = actionText(t, action.type, `field.${field.key}`, field.label);
          // A name that is the same word in the language (Tags) is still the catalog's.
          expect(PORTAL_CATALOGS.en[`forms.action.${action.type.replace(/[^A-Za-z0-9_]+/g, '_')}.field.${field.key}` as never], `${action.type} ${field.key}`).toBe(field.label);
          expect(label).toBeTruthy();
          // A path through the tool's own menus (Mailchimp → Audience → …) is the same in every language.
          if (field.help && !field.help.includes('→')) expect(actionText(t, action.type, `help.${field.key}`, field.help), `${language} ${action.type} ${field.key} help`).not.toBe(field.help);
        }
      }
    }
    const swedish = formsTranslator(sv);
    expect(actionText(swedish, 'webhook', 'label', 'Send a webhook')).toBe(PORTAL_CATALOGS.sv['forms.action.webhook.label']);
    expect(PORTAL_CATALOGS.sv['forms.editor.email.reply_to']).toBe('Svarsadress');
  });

  it('keep the words of an app or a changed definition as served, and English without labels', () => {
    const swedish = formsTranslator(sv);
    expect(actionText(swedish, 'app/crm', 'label', 'Send to CRM')).toBe('Send to CRM');
    expect(actionText(swedish, 'webhook', 'label', 'Send a signed webhook')).toBe('Send a signed webhook');
    expect(actionText(swedish, 'webhook', 'help.url', undefined)).toBeUndefined();
    expect(actionText(formsTranslator(null), 'webhook', 'label', 'Send a webhook')).toBe('Send a webhook');
  });
});

