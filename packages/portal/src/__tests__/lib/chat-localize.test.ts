// The conversations API in the caller's language (lib/chat/localize.ts, lib/chat/callers.ts):
// a refusal, an answer that was not given, an action's line and what visitors see.

import { describe, expect, it } from 'vitest';
import { requestLanguage } from '../../lib/chat/callers';
import { chatWord, localizeBody, localizeSnapshot, localizedError } from '../../lib/chat/localize';
import { CHAT_MAX_ATTACHMENTS, CHAT_MAX_TEXT, type ChatSnapshot } from '../../lib/chat/types';
import { LANGUAGE_COOKIE } from '../../lib/interface-language';
import { PORTAL_CATALOGS } from '../../i18n';

const request = (acceptLanguage?: string) => new Request('https://portal.test/api/v1/sites/s/chat/conversations', { headers: acceptLanguage ? { 'accept-language': acceptLanguage } : {} });
const cookies = (language?: string) => ({ get: (name: string) => (language && name === LANGUAGE_COOKIE ? { value: language } : undefined) }) as never;

const snapshot = (): ChatSnapshot => ({
  id: 'c', status: 'idle', revision: 4,
  messages: [
    { id: 'u1', role: 'user', text: 'Change the opening hours', created_at: 'now' },
    {
      id: 'a1', role: 'assistant', text: 'I changed the opening hours.', created_at: 'now',
      tool_calls: [{ name: 'update_block', ok: false, error: 'Block not found.' }],
      actions: [
        {
          type: 'commit_working_copy', description: 'Commit working copy', target: 'contact', item: { type: 'page', id: 'contact' },
          visibility: { state: 'waiting', message: 'Saved. Waits until the site is published. Visitors see the earlier version until then.', in_next_publication: true, unsaved_changes: false },
          href: '/app/sites/s/pages/contact', link_label: 'Edit page',
        },
        { type: 'acme_sync_stock', description: 'Acme sync stock', visibility: { state: 'visible', message: 'Visible on the site since 10:00.', in_next_publication: true, unsaved_changes: true } },
      ],
    },
    { id: 'a2', role: 'assistant', text: '', error: 'Stopped.', error_code: 'stopped', created_at: 'now' },
    { id: 'a3', role: 'assistant', text: '', error: 'The model is overloaded.', created_at: 'now' },
  ],
});

describe('the language of a request', () => {
  it('is the portal\'s cookie, then the first offered language the client accepts', () => {
    expect(requestLanguage(request('de'), cookies('sv'))).toBe('sv');
    expect(requestLanguage(request('nb, sv;q=0.8, en;q=0.5'))).toBe('sv');
    expect(requestLanguage(request('fr-CA'), cookies('klingon'))).toBe('fr');
  });

  it('is none for a caller that names no offered language, who is answered in English', () => {
    expect(requestLanguage(request())).toBeUndefined();
    expect(requestLanguage(request('ja'))).toBeUndefined();
  });
});

describe('a refusal', () => {
  it('is said in the caller\'s language by its code, with its numbers', () => {
    expect(localizedError('sv', 'conversation_busy', 'The assistant is still working on the previous message. Wait for it or stop it.'))
      .toBe('Assistenten arbetar fortfarande med det förra meddelandet. Vänta tills den är klar eller stoppa den.');
    expect(localizedError('de', 'invalid_message', 'x')).toContain(String(CHAT_MAX_TEXT));
    expect(localizedError('de', 'invalid_message', 'x')).toContain(String(CHAT_MAX_ATTACHMENTS));
    expect(localizeBody({ error: 'No such conversation.', code: 'conversation_not_found' }, 'sv')).toEqual({ error: 'Konversationen finns inte.', code: 'conversation_not_found' });
  });

  it('stays as the API wrote it in English, without a language and for a code the catalog does not have', () => {
    const body = { error: 'No such conversation.', code: 'conversation_not_found' };
    expect(localizeBody(body, undefined)).toBe(body);
    expect(localizeBody(body, 'en')).toBe(body);
    expect(localizedError('sv', 'film_upload_refused', 'The app said no.')).toBe('The app said no.');
    expect(localizedError('sv', undefined, 'Plain.')).toBe('Plain.');
  });

  it('has the API\'s own English as the catalog\'s source', () => {
    // conversations.ts and film.ts write these; the catalog must not drift from them.
    expect(PORTAL_CATALOGS.en['chat.error.conversation_not_found']).toBe('No such conversation.');
    expect(PORTAL_CATALOGS.en['chat.error.rate_limited']).toBe('Too many messages. Try again in a moment.');
    expect(PORTAL_CATALOGS.en['chat.error.film_too_large']).toBe('A film can be up to 4 GB.');
  });
});

describe('a snapshot', () => {
  it('has the server\'s own texts in the caller\'s language and leaves what people and the assistant wrote', () => {
    const original = snapshot();
    const { messages } = localizeSnapshot(original, 'sv');
    expect(messages[0]).toBe(original.messages[0]);
    expect(messages[1]!.text).toBe('I changed the opening hours.');
    // The reason a tool gave the assistant is the tool's own text.
    expect(messages[1]!.tool_calls).toEqual(original.messages[1]!.tool_calls);
    const [saved, appTool] = messages[1]!.actions!;
    expect(saved).toMatchObject({
      type: 'commit_working_copy', description: 'Spara ändringarna', link_label: 'Redigera sidan', href: '/app/sites/s/pages/contact',
      visibility: { state: 'waiting', message: 'Sparad. Besökare ser den efter nästa publicering.', in_next_publication: true, unsaved_changes: false },
    });
    // A tool the catalog has no words for (an app's) keeps the server's line.
    expect(appTool!.description).toBe('Acme sync stock');
    expect(appTool!.visibility!.message).toBe('Det finns osparade ändringar, som besökare inte ser. Besökare ser den nu. Mer följer med vid nästa publicering.');
    expect(messages[2]).toMatchObject({ error: 'Stoppad.', error_code: 'stopped' });
    // A model provider's own text has no code and is not replaced.
    expect(messages[3]!.error).toBe('The model is overloaded.');
  });

  it('is untouched in English and without a language', () => {
    const original = snapshot();
    expect(localizeSnapshot(original, 'en')).toBe(original);
    expect(localizeSnapshot(original, undefined)).toBe(original);
    expect(localizeBody({ conversation: {}, snapshot: original }, null)).toEqual({ conversation: {}, snapshot: original });
  });

  it('says the whole answer in Swedish when the action kept the write’s facts, and the short form when it did not', () => {
    const at = '2026-12-01T10:00:00.000Z';
    const place = (kind: string, title = '') => ({ kind, id: title || kind, title, address: null });
    const facts = {
      state: 'visible', visible_since: at, shown_in: [place('page', 'Matcher'), place('lists')], waits_for_publication: [place('header'), place('search')],
      earlier_version_visible: true, live_on_save: true, unsaved_changes: false, settled: true, problem: null, scheduled: null,
      record: { status: 'published', has_own_page: false, deleted: false }, site: { published_at: at, publishing_now: false, version: null },
    };
    const english = `Visible on the site since ${at} in Matches and lists that include it. The header keeps the earlier version until the site is published.`;
    const original = snapshot();
    original.messages[1]!.actions![0]!.visibility = { state: 'visible', message: english, in_next_publication: true, unsaved_changes: false, facts: facts as never };
    const [withFacts, withoutFacts] = localizeSnapshot(original, 'sv').messages[1]!.actions!;
    expect(withFacts!.visibility!.message).toBe(`Synlig på sajten sedan ${at} i Matcher och listor som innehåller den. Sidhuvudet behåller den tidigare versionen tills sajten publiceras. Sökningen på sajten och sökmotorer följer med när sajten publiceras.`);
    // The facts stay with the action, and an English reader gets the write's own sentences.
    expect(withFacts!.visibility).toMatchObject({ state: 'visible', in_next_publication: true, facts });
    expect(localizeSnapshot(original, 'en').messages[1]!.actions![0]!.visibility!.message).toBe(english);
    // A message stored before the facts were kept, and facts that lack what the sentences read.
    expect(withoutFacts!.visibility!.message).toBe('Det finns osparade ändringar, som besökare inte ser. Besökare ser den nu. Mer följer med vid nästa publicering.');
    original.messages[1]!.actions![0]!.visibility!.facts = { state: 'visible' } as never;
    expect(localizeSnapshot(original, 'sv').messages[1]!.actions![0]!.visibility!.message).toBe('Besökare ser den nu. Mer följer med vid nästa publicering.');
  });

  it('says a state it does not know in general words', () => {
    const original = snapshot();
    original.messages[1]!.actions![0]!.visibility!.state = 'something_new';
    expect(localizeSnapshot(original, 'sv').messages[1]!.actions![0]!.visibility!.message).toBe('Sparad. Det gick inte att kontrollera vad besökare ser nu. Mer följer med vid nästa publicering.');
  });
});

describe('a word of the chat', () => {
  it('is English for a caller without a language', () => {
    expect(chatWord(undefined, 'chat.conversation.attachment_title')).toBe('Attachment');
    expect(chatWord('sv', 'chat.conversation.attachment_title')).toBe('Bilaga');
  });
});
