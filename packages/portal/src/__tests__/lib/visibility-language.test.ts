// What visitors see, in each interface language (lib/visibility.ts, lib/visibility-language.ts):
// the full sentences with their places and times, the labels of the editors and lists, and the
// English the API writes, which must stay what it was.

import { describe, expect, it } from 'vitest';
import { INTERFACE_LANGUAGES } from '@typeroll/shared';
import { PORTAL_CATALOGS, labelsFor } from '../../i18n';
import { localizeSnapshot } from '../../lib/chat/localize';
import type { ChatSnapshot } from '../../lib/chat/types';
import {
  VISIBILITY_ENGLISH, placeNames, publicationVisibility, saveLabel, statusLabel, unsavedMessage, visibilityLabel, visibilityMessage, visibilityShort, visibilityTranslator,
  type Visibility, type VisibilityFacts, type VisibilityPlace,
} from '../../lib/visibility';
import { isVisibilityFacts, localizedVisibility, visibilityIn, visibilityMessageIn } from '../../lib/visibility-language';

const at = '2026-12-01T10:00:00.000Z';
const place = (kind: VisibilityPlace['kind'], title = ''): VisibilityPlace => ({ kind, id: title || kind, title, address: null });
const seen = (change: Partial<Visibility> = {}): Visibility => ({ ...publicationVisibility({ status: 'published', publishedAt: at }), ...change });
const sv = visibilityIn('sv');

describe('the English sentences', () => {
  it('are the source of the catalog, word for word', () => {
    const catalog = Object.fromEntries(Object.entries(PORTAL_CATALOGS.en).filter(([key]) => key.startsWith('system.visibility.')));
    expect(catalog).toEqual(VISIBILITY_ENGLISH);
  });

  it('are what the API wrote before there were other languages', () => {
    expect(visibilityMessage(seen())).toBe(`Visible on the site since ${at}.`);
    expect(visibilityMessage(seen({ shown_in: [place('page', 'Matches'), place('page', 'Home'), place('header'), place('footer'), place('lists')] })))
      .toBe(`Visible on the site since ${at} in Matches, Home, the header and 2 more places.`);
    expect(visibilityMessage(seen({ state: 'waiting', visible_since: null, earlier_version_visible: true, waits_for_publication: [place('own_page'), place('search')], unsaved_changes: true })))
      .toBe('There are unsaved changes, which visitors do not see. Saved. Waits until the site is published. Visitors see the earlier version until then.');
    expect(visibilityMessage(seen({ earlier_version_visible: false, waits_for_publication: [place('lists'), place('search')], scheduled: { action: 'hide', at } })))
      .toBe(`Visible on the site since ${at}. Lists that include it show it when the site is published. Search on the site and search engines follow when the site is published. It becomes a draft again ${at}.`);
    expect(visibilityMessage(seen({ earlier_version_visible: true, waits_for_publication: [place('header')], site: { published_at: at, publishing_now: false, version: 'spring' } })))
      .toBe(`Visible at the address of the version “spring” since ${at}. The header keeps the earlier version until the version “spring” is published at its own address. The live site does not show the version “spring”.`);
    expect(visibilityMessage(seen({ state: 'failed', visible_since: null, earlier_version_visible: true, problem: { message: 'Not everything could be updated.', what_to_do: 'Try again, or publish the site.' } })))
      .toBe('Saved, but not shown on the live site. Visitors see the earlier version. Not everything could be updated. Try again, or publish the site.');
    expect(visibilityMessage(seen({ state: 'leaving', visible_since: null, record: { status: 'draft', has_own_page: true, deleted: false }, waits_for_publication: [place('page', 'News')] })))
      .toBe('Draft. Visitors still see it in News until the site is published.');
    expect(placeNames([place('own_page'), place('references')])).toBe('its page and pages that refer to it');
  });

  it('are what a component without labels reads', () => {
    expect(visibilityTranslator()('system.visibility.label.saved')).toBe('Saved');
    expect(visibilityTranslator({ language: 'en', messages: {} })('system.visibility.status.published')).toBe('Visible');
    // A language whose messages were not passed reads English, never a key.
    expect(visibilityMessage(seen(), { t: visibilityTranslator({ language: 'sv', messages: {} }) })).toBe(`Visible on the site since ${at}.`);
  });
});

describe('the Swedish sentences', () => {
  const say = (change: Partial<Visibility>, words = {}) => visibilityMessage(seen(change), { t: sv, ...words });

  it('name the places and the times', () => {
    expect(say({})).toBe(`Synlig på sajten sedan ${at}.`);
    expect(say({}, { time: () => '10:00' })).toBe('Synlig på sajten sedan 10:00.');
    expect(say({ shown_in: [place('page', 'Matcher'), place('page', 'Hem'), place('header'), place('footer'), place('lists')] }))
      .toBe(`Synlig på sajten sedan ${at} i Matcher, Hem, sidhuvudet och 2 ställen till.`);
    expect(say({ shown_in: [place('page', 'Matcher'), place('lists')] })).toBe(`Synlig på sajten sedan ${at} i Matcher och listor som innehåller den.`);
    expect(placeNames([place('page', 'A'), place('page', 'B'), place('page', 'C'), place('page', 'D')], sv)).toBe('A, B, C och 1 ställe till');
  });

  it('say what waits for a publication, and for which version', () => {
    expect(say({ state: 'waiting', visible_since: null, earlier_version_visible: true, waits_for_publication: [place('own_page')], unsaved_changes: true }))
      .toBe('Det finns osparade ändringar, som besökare inte ser. Sparad. Väntar tills sajten publiceras. Besökare ser den tidigare versionen till dess.');
    expect(say({ state: 'waiting', visible_since: null, earlier_version_visible: false, site: { published_at: null, publishing_now: false, version: null } }))
      .toBe('Sparad. Väntar tills sajten publiceras för första gången. Besökare ser den inte förrän då.');
    expect(say({ earlier_version_visible: false, waits_for_publication: [place('own_page'), place('search')], scheduled: { action: 'hide', at } }))
      .toBe(`Synlig på sajten sedan ${at}. Den egna sidan visar den när sajten publiceras. Sökningen på sajten och sökmotorer följer med när sajten publiceras. Den blir ett utkast igen ${at}.`);
    expect(say({ earlier_version_visible: true, waits_for_publication: [place('header')], site: { published_at: at, publishing_now: false, version: 'vår' } }))
      .toBe(`Synlig på adressen för versionen ”vår” sedan ${at}. Sidhuvudet behåller den tidigare versionen tills versionen ”vår” publiceras på sin egen adress. Den publicerade sajten visar inte versionen ”vår”.`);
  });

  it('say what went wrong in the server\'s own sentences, and leave another text as it is', () => {
    expect(say({ state: 'failed', visible_since: null, earlier_version_visible: true, problem: { message: 'Not everything could be updated.', what_to_do: 'Try again, or publish the site.' } }))
      .toBe('Sparad, men den visas inte på den publicerade sajten. Besökare ser den tidigare versionen. Allt kunde inte uppdateras. Försök igen eller publicera sajten.');
    expect(say({ state: 'leaving', visible_since: null, record: { status: 'draft', has_own_page: true, deleted: false }, problem: { message: 'R2 said no.', what_to_do: 'Try again, or publish the site.' } }))
      .toBe('Utkast, men besökare ser den fortfarande. R2 said no. Försök igen eller publicera sajten.');
  });

  it('are the labels of the editors and the lists', () => {
    expect(saveLabel({ status: 'draft', live: false }, sv)).toEqual({ full: 'Spara utkast', short: 'Spara utkast' });
    expect(saveLabel({ status: 'published', live: true }, sv)).toEqual({ full: 'Spara och visa på sajten', short: 'Spara och visa' });
    expect(statusLabel('review', sv)).toBe('Under granskning');
    expect(statusLabel('archived', sv)).toBe('archived');
    expect(visibilityLabel(seen({ state: 'waiting', earlier_version_visible: false }), 'published', undefined, sv)).toEqual({ label: 'Inte synlig än', note: 'Väntar tills sajten publiceras', tone: 'waiting' });
    expect(visibilityLabel(seen({ state: 'scheduled', scheduled: { action: 'show', at } }), 'draft', () => 'i morgon 09:00', sv)).toEqual({ label: 'Schemalagd', note: 'Blir synlig i morgon 09:00', tone: 'waiting' });
    expect(visibilityShort(seen(), () => '10:00', sv)).toBe('Synlig sedan 10:00');
    expect(visibilityShort(seen({ state: 'draft', record: { status: 'draft', has_own_page: true, deleted: false } }), undefined, sv)).toBe('Utkast. Besökare ser den inte');
    expect(unsavedMessage(seen(), sv)).toBe('Osparade ändringar. Besökare ser den tidigare versionen.');
    expect(unsavedMessage(null, sv)).toBe('Osparade ändringar. Besökare ser dem inte.');
  });

  it('reach a component through its labels', () => {
    const t = visibilityTranslator(labelsFor('sv', 'system.visibility.'));
    expect(visibilityShort(seen({ state: 'updating' }), undefined, t)).toBe('Sparad. Läggs ut på sajten nu');
  });
});

describe('every language', () => {
  const states: Array<Partial<VisibilityFacts>> = [
    {}, { shown_in: [place('page', 'A'), place('lists')] }, { state: 'draft', record: { status: 'draft', has_own_page: true, deleted: false } },
    { state: 'draft', record: { status: 'unlisted', has_own_page: false, deleted: false } }, { state: 'scheduled', scheduled: { action: 'show', at } },
    { state: 'deleted', record: { status: 'published', has_own_page: true, deleted: true }, waits_for_publication: [place('search')] },
    { record: { status: 'published', has_own_page: false, deleted: false } }, { record: { status: 'unlisted', has_own_page: true, deleted: false } },
    { state: 'waiting', site: { published_at: at, publishing_now: true, version: null } }, { state: 'waiting', site: { published_at: null, publishing_now: false, version: 'b' } },
    { state: 'updating', earlier_version_visible: true }, { state: 'failed' }, { state: 'not_listed', waits_for_publication: [place('lists')], earlier_version_visible: null },
    { state: 'leaving', settled: false, waits_for_publication: [place('page', 'A'), place('page', 'B')] }, { state: 'leaving', waits_for_publication: [place('own_page')] },
    { state: 'leaving' }, { state: 'unknown' }, { waits_for_publication: [place('references')], earlier_version_visible: true },
  ];

  it('has a whole sentence for every state, with nothing left to fill in', () => {
    for (const language of INTERFACE_LANGUAGES) {
      for (const change of states) {
        const facts = seen(change as Partial<Visibility>);
        for (const text of [visibilityMessageIn(facts, language), visibilityShort(facts, undefined, visibilityIn(language)), visibilityLabel(facts, facts.record.status, undefined, visibilityIn(language)).label]) {
          expect(text, `${language} ${facts.state}`).not.toMatch(/system\.visibility|[{}]|undefined|null/);
          expect(text.length, `${language} ${facts.state}`).toBeGreaterThan(3);
        }
      }
    }
  });

  it('is told apart from English', () => {
    for (const language of INTERFACE_LANGUAGES.filter(code => code !== 'en')) {
      expect(visibilityMessageIn(seen({ state: 'unknown' }), language), language).not.toBe(visibilityMessage(seen({ state: 'unknown' })));
    }
  });
});

describe('an answer of the API', () => {
  it('gets its message in the caller\'s language, and is left alone in English', () => {
    const answer = seen({ shown_in: [place('page', 'Hem')] });
    expect(localizedVisibility(answer, 'sv')).toEqual({ ...answer, message: `Synlig på sajten sedan ${at} i Hem.` });
    expect(localizedVisibility(answer, 'de').message).toBe(`Seit ${at} auf der Website sichtbar, in Hem.`);
    expect(localizedVisibility(answer, 'en')).toBe(answer);
    expect(localizedVisibility(answer, undefined)).toBe(answer);
  });

  it('is not rewritten from less than the sentences read', () => {
    const kept = { state: 'visible', message: 'Visible on the site since 10:00.' };
    expect(localizedVisibility(kept, 'sv')).toBe(kept);
    expect(isVisibilityFacts({ ...seen(), visible_since: null })).toBe(false);
    expect(isVisibilityFacts(seen())).toBe(true);
  });
});

describe('the chat', () => {
  const snapshot = (visibility: Record<string, unknown>): ChatSnapshot => ({
    id: 'c', status: 'idle', revision: 1,
    messages: [{ id: 'a', role: 'assistant', text: 'Done.', created_at: 'now', actions: [{ type: 'update_page', description: 'Update page', visibility: visibility as never }] }],
  });

  it('says the full sentences for an action that kept the write\'s answer', () => {
    const facts = seen({ shown_in: [place('page', 'Matcher')], earlier_version_visible: false, waits_for_publication: [place('header')] });
    const action = localizeSnapshot(snapshot({ state: 'visible', message: facts.message, in_next_publication: true, unsaved_changes: false, facts }), 'sv').messages[0]!.actions![0]!;
    expect(action.visibility!.message).toBe(`Synlig på sajten sedan ${at} i Matcher. Sidhuvudet visar den när sajten publiceras.`);
  });

  it('keeps the short form for an action that kept only the state', () => {
    const action = localizeSnapshot(snapshot({ state: 'visible', message: 'Visible on the site since 10:00.', in_next_publication: true, unsaved_changes: false }), 'sv').messages[0]!.actions![0]!;
    expect(action.visibility!.message).toBe('Besökare ser den nu. Mer följer med vid nästa publicering.');
  });
});
