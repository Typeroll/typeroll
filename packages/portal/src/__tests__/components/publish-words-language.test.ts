// @vitest-environment happy-dom
// Saving, visibility and publishing in the person's interface language: the editors' status line,
// the publish question, the steps of a running publication and the confirmation's own Cancel.
// The shared words (`core.publish.`, `core.common.`, `system.visibility.`) reach a content
// component through its page's labels; without them it reads English, never a key.
import { afterEach, describe, expect, it } from 'vitest';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { INTERFACE_LANGUAGES } from '@typeroll/shared';
import { PORTAL_CATALOGS, labelsFor } from '../../i18n';
import { ContentLabelsProvider } from '../../components/content-i18n';
import { DocStatus } from '../../components/EditorStatus';
import RecordVisibility from '../../components/RecordVisibility';
import { usePublishWords, type PublishWords } from '../../components/publish-words';
import { publicationConfirmation } from '../../components/publishConfirmation';
import { coreT } from '../../components/publishing-text';
import { deployButtonState } from '../../components/PublishMenu';
import { CONFIRM_WORDS, LEAVE_WITHOUT_SAVING, LEAVE_WORDS, askInPage, confirmInPage, leaveWithoutSaving } from '../../lib/confirm-dialog';
import { slugError } from '../../lib/page-address';
import { savedLinkWarnings } from '../../lib/saved-link-warnings';
import { cacheSummary, forecastSummary } from '../../lib/publishing/cache-summary';
import { customerDeployError, customerDeployWarning, customerDeployWarnings, customerJobStatus, customerJobTarget, customerPhase, customerQueueNotice, customerTriggeredBy, customerVerificationNotice } from '../../lib/publishing/customer-messages';
import { PUBLISHING_ENGLISH, englishPublishing } from '../../lib/publishing/publishing-words';
import { publicationVisibility, saveLabel, type Visibility } from '../../lib/visibility';
import { openQuestion } from '../helpers/confirm-dialog';

const at = '2026-12-01T10:00:00.000Z';
/** What a page hands a component that shows publishing controls. */
const swedish = labelsFor('sv', 'content.common.', 'content.publish.', 'content.editor.', 'core.publish.', 'core.common.', 'system.visibility.');
/** The same without the shared words. */
const contentOnly = labelsFor('sv', 'content.common.', 'content.publish.', 'content.editor.');
const render = (element: ReactElement, labels: typeof swedish | null = swedish) => renderToStaticMarkup(createElement(ContentLabelsProvider, { labels }, element));
const sv = coreT(labelsFor('sv', 'core.publish.', 'core.common.'));
const seen = (change: Partial<Visibility> = {}): Visibility => ({ ...publicationVisibility({ status: 'published', publishedAt: at }), ...change });
const waiting = seen({ state: 'waiting', visible_since: null, earlier_version_visible: true });
const status = (props: Record<string, unknown>) => createElement(DocStatus, { save: 'idle', dirty: false, error: null, pubStatus: 'published', ...props } as never);

function wordsOf(labels: typeof swedish | null): PublishWords {
  let words: PublishWords | undefined;
  const Probe = () => { words = usePublishWords(); return null; };
  render(createElement(Probe), labels);
  return words!;
}

afterEach(() => { document.body.innerHTML = ''; document.documentElement.lang = ''; });

describe('the words of a publication', () => {
  it('are the source of the catalog, word for word, and translated in every language', () => {
    for (const [key, english] of Object.entries(PUBLISHING_ENGLISH)) {
      expect(PORTAL_CATALOGS.en[key], key).toBe(english);
      for (const language of INTERFACE_LANGUAGES) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
    }
  });

  it('keep the confirmation’s own words the same as the catalog', () => {
    for (const language of INTERFACE_LANGUAGES) {
      expect(CONFIRM_WORDS[language], language).toEqual({ cancel: PORTAL_CATALOGS[language]['core.common.cancel'], required: PORTAL_CATALOGS[language]['core.common.field_required'] });
    }
  });
});

describe('the steps and link warnings of a publication', () => {
  it('names every fixed step in every language, with the phase itself as the English', () => {
    const steps = Object.entries(PUBLISHING_ENGLISH).filter(([key, text]) => key.startsWith('core.publish.engine_phase.') && !text.includes('{'));
    expect(steps.length).toBeGreaterThan(40);
    for (const [key, phase] of steps) {
      expect(customerPhase({ phase }), key).toBe(phase);
      for (const language of INTERFACE_LANGUAGES) {
        if (language === 'en') continue;
        const said = customerPhase({ phase }, coreT(labelsFor(language, 'core.publish.')));
        expect(said, `${language} ${key}`).toBe(PORTAL_CATALOGS[language][key]);
        expect(said, `${language} ${key}`).not.toBe(phase);
      }
    }
  });

  it('says the link summary by its codes, for one link and for several', () => {
    const summary = 'Links the build tolerates but visitors may not: 1 through a redirect (link_redirected), 3 without an address (link_empty), 2 of a new kind (link_brand_new). job.link_warnings lists them.';
    expect(customerDeployWarnings([summary]).notes).toEqual([
      '1 link goes through a redirect. It works, but linking straight to the new address is faster.',
      '3 links have no address, so they lead nowhere. Add an address or remove the links.',
      '2 links may not work for visitors. Check them.',
    ]);
    expect(customerDeployWarnings([summary], sv).notes).toEqual([
      PORTAL_CATALOGS.sv['core.publish.link_warning.redirected.one']!.replace('{count}', '1'),
      PORTAL_CATALOGS.sv['core.publish.link_warning.empty.other']!.replace('{count}', '3'),
      PORTAL_CATALOGS.sv['core.publish.link_warning.unknown.other']!.replace('{count}', '2'),
    ]);
    expect(customerDeployWarning(summary, sv).text).toContain('1 länk ');
    expect(customerDeployWarning(summary, sv).technical).toBe(summary);
    // Any other warning keeps the words it was written in.
    expect(customerDeployWarning('Something else happened.', sv).text).toBe('Something else happened.');
  });

  it('keeps the question about leaving a page the same as the catalog', () => {
    for (const language of INTERFACE_LANGUAGES) {
      const catalog = PORTAL_CATALOGS[language];
      expect(LEAVE_WORDS[language], language).toEqual({ title: catalog['core.common.leave.title'], body: catalog['core.common.leave.body'], confirm: catalog['core.common.leave.confirm'], stay: catalog['core.common.leave.stay'] });
    }
    expect(leaveWithoutSaving()).toBe(LEAVE_WITHOUT_SAVING);
    document.documentElement.lang = 'sv';
    expect(leaveWithoutSaving()).toEqual({ title: LEAVE_WORDS.sv!.title, body: [LEAVE_WORDS.sv!.body], confirmLabel: LEAVE_WORDS.sv!.confirm, cancelLabel: LEAVE_WORDS.sv!.stay, danger: true });
    document.documentElement.lang = 'pt-BR';
    expect(leaveWithoutSaving()).toBe(LEAVE_WITHOUT_SAVING);
  });
});

describe('the editor’s status line in Swedish', () => {
  it('says what visitors see, in full and in short', () => {
    const html = render(status({ visibility: waiting }));
    expect(html).toContain('Sparad. Väntar tills sajten publiceras. Besökare ser den tidigare versionen till dess.');
    expect(html).toContain('<span class="doc-status__short">Sparad. Väntar tills sajten publiceras</span>');
    expect(render(status({ lastDeployedAt: at }))).toContain(`Synlig på sajten sedan ${at}.`);
    expect(render(status({ visibility: waiting, dirty: true }))).toContain('Osparade ändringar. Besökare ser den tidigare versionen.');
  });

  it('is English without labels, and for a page whose labels lack the shared words', () => {
    expect(render(status({ visibility: waiting }), null)).toContain('Saved. Waits until the site is published. Visitors see the earlier version until then.');
    const html = render(status({ visibility: waiting }), contentOnly);
    expect(html).toContain('Saved. Waits until the site is published.');
    expect(html).not.toContain('system.visibility.');
  });

  it('says the same under a record’s visibility choice and on the save button', () => {
    const html = render(createElement(RecordVisibility, { status: 'published', visibility: waiting, hasUnsaved: false, busy: false, canWrite: true, onChange: () => {}, onRetry: () => {}, retrying: false }));
    expect(html).toContain('Sparad. Väntar tills sajten publiceras.');
    const { visibility } = wordsOf(swedish);
    expect(saveLabel({ status: 'draft', live: false }, visibility).full).toBe(PORTAL_CATALOGS.sv['system.visibility.save.draft']);
    expect(saveLabel({ status: 'published', live: true }, visibility).full).toBe(PORTAL_CATALOGS.sv['system.visibility.save.show']);
    expect(saveLabel({ status: 'published', live: true }, visibility).full).not.toBe('Save and show on the site');
  });
});

describe('the publish question in Swedish', () => {
  const live = { production: true, live_domains: ['https://example.com'], targets: ['https://example.com'] };

  it('names the live website and offers Avbryt', () => {
    const { core } = wordsOf(swedish);
    expect(publicationConfirmation(live, core)).toMatchObject({ title: 'Publicera till din publika sajt example.com?', confirmLabel: 'Publicera till example.com', cancelLabel: 'Avbryt', live: true });
    expect(publicationConfirmation({ production: false, live_domains: [], targets: [] }, core).title).toBe('Publicera sajten?');
    expect(core('core.publish.setup_check_failed')).toBe('Det gick inte att kontrollera publiceringsinställningarna. Försök igen.');
  });

  it('is the English question for English, and for labels without the shared words', () => {
    expect(wordsOf(null).core).toBe(coreT());
    expect(publicationConfirmation(live, wordsOf(null).core)).toEqual(publicationConfirmation(live));
    expect(publicationConfirmation(live, wordsOf(contentOnly).core).title).toBe('Publish to your live website example.com?');
  });

  it('shows the dialog’s own Cancel and required-field text in the page’s language', async () => {
    document.documentElement.lang = 'sv';
    const answer = confirmInPage({ title: 'Radera grenen?', body: [], confirmLabel: 'Radera gren' });
    expect([...openQuestion()!.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Avbryt', 'Radera gren']);
    openQuestion()!.querySelector('button')!.click();
    expect(await answer).toBe(false);

    const asked = askInPage({ title: 'Återkalla?', body: [], confirmLabel: 'Återkalla', cancelLabel: 'Behåll', field: { label: 'Anledning', required: true } });
    const [cancel, accept] = [...openQuestion()!.querySelectorAll('button')];
    expect(cancel!.textContent).toBe('Behåll');
    accept!.click();
    expect(openQuestion()!.querySelector('[role="alert"]')!.textContent).toBe('Anledning måste fyllas i.');
    cancel!.click();
    expect(await asked).toBeNull();
  });

  it('keeps English for a page without a language or with one the portal does not offer', () => {
    for (const lang of ['', 'nb', 'en-GB']) {
      document.documentElement.lang = lang;
      void confirmInPage({ title: 'Delete?', body: [], confirmLabel: 'Delete' });
      expect(openQuestion()!.querySelector('button')!.textContent, lang).toBe('Cancel');
      openQuestion()!.querySelector('button')!.click();
    }
  });
});

describe('a running publication in Swedish', () => {
  const assigned = 'site-0123456789abcdef.example-sites.test';
  const queued = (state: string, extra: Record<string, unknown> = {}) => ({ status: 'queued', phase: 'waiting for Cloudflare (queued 3 min; x)', build_progress: { queue: { state, provider: 'cloudflare', queued_for_seconds: 185, ...extra } } });

  it('names the step on the button and explains a wait', () => {
    expect(customerPhase({ phase: `waiting for Cloudflare Pages to validate ${assigned}` }, sv)).toBe('Aktiverar din adress');
    expect(customerPhase({ phase: 'waiting for Cloudflare Pages to validate www.example.com' }, sv)).toBe('Väntar på att www.example.com ska bli aktiv');
    expect(customerPhase(queued('waiting_for_other_builds', { ahead: 1 }), sv)).toBe('Väntar på 1 annat bygge');
    expect(customerPhase(queued('waiting_for_other_builds', { ahead: 3 }), sv)).toBe('Väntar på 3 andra byggen');
    expect(customerPhase(queued('waiting_for_provider'), sv)).toBe('Väntar på att starta');
    // A step the coordinator always names the same way reads in Swedish; English is the phase itself.
    expect(customerPhase({ phase: 'uploading the site' }, sv)).toBe(PORTAL_CATALOGS.sv['core.publish.engine_phase.uploading_site']);
    expect(customerPhase({ phase: 'uploading the site' }, sv)).not.toBe('uploading the site');
    expect(customerPhase({ phase: 'uploading the site' })).toBe('uploading the site');
    expect(customerPhase({ phase: 'preparing media: 12 of 300 files ready; continuing automatically' }, sv)).toBe('förbereder media: 12 av 300 filer klara; fortsätter automatiskt');
    expect(customerPhase({ phase: 'preparing media: 12 of 300 files ready; continuing automatically' })).toBe('preparing media: 12 of 300 files ready; continuing automatically');
    expect(customerPhase({ phase: 'checking published media (3 of 9)' }, sv)).toBe('kontrollerar publicerad media (3 av 9)');
    // A step with a host in it, and one this portal does not know, stays as it was written.
    expect(customerPhase({ phase: 'waiting for old.example.com to redirect to www.example.com' }, sv)).toBe('waiting for old.example.com to redirect to www.example.com');
    expect(customerPhase({ phase: 'polishing the doorknobs' }, sv)).toBe('polishing the doorknobs');
    expect(customerQueueNotice(queued('waiting_for_provider'), sv)).toBe('Väntar på att Cloudflare ska starta bygget. Det har väntat i 3 min. Det startar av sig självt; du kan fortsätta arbeta eller lämna sidan.');
    expect(customerQueueNotice(queued('waiting_for_other_builds', { ahead: 2, queued_for_seconds: 3900 }), sv))
      .toBe('Organisationens sajter delar på en byggkö, och 2 andra byggen ligger före det här, kanske för en annan sajt. Det har väntat i 1 h 5 min. Det startar av sig självt; du kan fortsätta arbeta eller lämna sidan.');
    expect(deployButtonState({ job: { status: 'running', phase: `waiting for Cloudflare Pages to validate ${assigned}` }, changes: null, ranHere: true }, undefined, sv).label).toBe('Aktiverar din adress…');
  });

  it('writes the same English as before without a translator', () => {
    expect(customerPhase(queued('waiting_for_other_builds', { ahead: 1 }))).toBe('Waiting for 1 other build');
    expect(customerQueueNotice(queued('waiting_for_other_builds', { ahead: 1 })))
      .toBe('The sites of your organization share one build queue, and 1 other build is ahead of this one, possibly for another site. It has waited 3 min. It starts on its own; you can keep working or leave this page.');
    expect(customerQueueNotice(queued('waiting_for_other_builds', { ahead: 2, queued_for_seconds: 7200 })))
      .toBe('The sites of your organization share one build queue, and 2 other builds are ahead of this one, possibly for another site. It has waited 2 h. It starts on its own; you can keep working or leave this page.');
    expect(customerQueueNotice(queued('waiting_for_build_agent', { provider: 'github', queued_for_seconds: 10 })))
      .toBe('Waiting for the build agent on your computer to start the build. If it does not start soon, GitHub builds the site instead. It starts on its own; you can keep working or leave this page.');
    expect(customerQueueNotice({ status: 'queued', phase: 'waiting for the previous publication' })).toBe(PUBLISHING_ENGLISH['core.publish.queue.previous']);
  });

  it('says what stopped it, what the history shows and what the build did with its cache', () => {
    const failed = { failure: { code: 'publication_validation_failed', validation_issues: [{ code: 'internal_target_missing', path: '/about', message: 'Broken internal target: /team' }] } };
    const error = customerDeployError(failed as never, 'Publication validation failed: 1 error', 's1', sv);
    expect(error.text).toBe('Sajten publicerades inte: ett problem måste åtgärdas först. Den publicerade sajten har inte ändrats.');
    expect(error.issues[0]).toMatchObject({ text: 'En länk pekar på /team, men ingen publicerad sida har den adressen.', action: 'Ändra länken, eller skapa och publicera en sida på den adressen.' });
    expect(customerDeployError(failed as never, 'Publication validation failed: 1 error', 's1').text).toBe('The site was not published: one problem needs fixing first. The live site has not changed.');
    expect(customerVerificationNotice({ verification_message: 'waiting for Cloudflare Pages to validate www.example.com' }, 's1', sv))
      .toMatchObject({ text: 'www.example.com är inte aktiv hos hostingleverantören än och visar därför inte sajten. Publiceringen fortsätter att kontrollera på egen hand.', hrefLabel: 'Vad du kan kontrollera i publiceringsinställningarna' });
    expect(customerJobStatus({ status: 'succeeded' }, sv)).toBe('Publicerad');
    expect(customerJobStatus({ status: 'queued' }, sv)).toBe('Väntar på att starta');
    expect(customerJobStatus({ status: 'failed' })).toBe('Not published');
    expect(customerJobTarget({ status: 'succeeded', production: true }, sv)).toBe('publik sajt');
    expect(customerTriggeredBy('api-key:k1', 'Deploy bot', sv)).toBe('Deploy bot, via API:et');
    expect(customerTriggeredBy('someone@example.test', null, sv)).toBe('someone@example.test');
    expect(cacheSummary({ read: 'missing', save: 'saved', storage: 'uploaded', retained_routes: 12 } as never, sv)).toBe('Det fanns ingen tidigare renderingscache. Renderingscache sparad för 12 sökvägar.');
    expect(cacheSummary({ read: 'missing', save: 'saved', storage: 'uploaded', retained_routes: 12 } as never)).toBe('No previous render cache was available. Render cache saved for 12 routes.');
    expect(forecastSummary({ mode: 'full', reasons: ['cache_expired'] } as never, sv)).toBe('Byggprognos: all HTML renderas (cachen har gått ut).');
    expect(forecastSummary({ mode: 'full', reasons: ['something_new'] } as never)).toBe('Build forecast: full HTML render (no reusable baseline).');
  });
});

describe('the editors’ own lines in Swedish', () => {
  it('checks a slug and says when a link stops a publication', () => {
    expect(slugError('', sv)).toBe('Ange en slug.');
    expect(slugError('Om Oss', sv)).toBe('Använd små bokstäver, siffror och bindestreck, till exempel ”om-oss”.');
    expect(slugError('home', sv)).toBe('”home” är reserverat för startsidan.');
    expect(slugError('about', sv)).toBeNull();
    expect(slugError('x'.repeat(81))).toBe('Use at most 80 characters.');
    expect(slugError('Om Oss')).toBe('Use lowercase letters, digits and hyphens, for example “om-oss”.');
    const issues = [{ message: 'The link “htp://x” does not work.', severity: 'error' }, { message: 'A link goes through a redirect.', severity: 'warning' }];
    expect(savedLinkWarnings(issues, sv)).toEqual(['The link “htp://x” does not work. Det går inte att publicera förrän länken är rättad.', 'A link goes through a redirect.']);
    expect(savedLinkWarnings(issues)[0]).toBe('The link “htp://x” does not work. Publishing is refused until this link is fixed.');
    expect(englishPublishing('core.publish.deploy_failed')).toBe('Deploy failed');
  });
});
