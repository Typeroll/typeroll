// The chat in the person's interface language: its own words come from the
// portal's catalogs (i18n/chat.ts), also the step names and the suggestions.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CHAT_DIRECT_TOOLS } from '@typeroll/mcp-server/chat-tools';
import { INTERFACE_LANGUAGES, INTERFACE_TERMS, type InterfaceLanguage } from '@typeroll/shared';
import ChatInterface, { AnswerText, Message } from '../../components/ChatInterface';
import { chatLabels, PORTAL_CATALOGS } from '../../i18n';
import { chatTranslator, editLinkLabel, readableToolName, toolLabel } from '../../i18n/chat';
import { ASSISTANT_TOOLS } from '../../lib/chat/assistant-tools';
import { chatActionFor } from '../../lib/chat/actions';
import { pageSuggestions, siteSuggestions } from '../../lib/chat/suggestions';
import type { ThreadMessage } from '../../lib/chat/client';

const read = (path: string) => fs.readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const chatKeys = Object.keys(PORTAL_CATALOGS.en).filter(key => key.startsWith('chat.'));
const t = (language: InterfaceLanguage) => chatTranslator(chatLabels(language));
const sv = t('sv');

/** The chat's English texts a Swedish reader must not meet: every one that Swedish words differently and that has no placeholder. */
const ENGLISH = chatKeys
  .filter(key => !key.startsWith('chat.error.') && !key.startsWith('chat.visibility.'))
  .map(key => ({ key, text: PORTAL_CATALOGS.en[key]! }))
  .filter(({ key, text }) => !text.includes('{') && PORTAL_CATALOGS.sv[key] !== text);
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The English chat texts found in a piece of markup, as whole words; its styles and addresses are no text. */
function englishIn(html: string): string[] {
  const text = html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/(?:href|src|class)="[^"]*"/g, '');
  return ENGLISH.filter(entry => new RegExp(`(?<![\\p{L}\\p{N}])${escaped(entry.text)}(?![\\p{L}\\p{N}])`, 'u').test(text)).map(entry => `${entry.key}: ${entry.text}`);
}

describe('the chat\'s catalog', () => {
  it('has every chat text in every interface language', () => {
    expect(chatKeys.length).toBeGreaterThan(150);
    for (const language of INTERFACE_LANGUAGES) {
      for (const key of chatKeys) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
      expect(Object.keys(chatLabels(language).messages).sort(), language).toEqual([...chatKeys].sort());
    }
  });

  it('has words for every tool the assistant is offered by name, and its own', () => {
    for (const name of [...CHAT_DIRECT_TOOLS, ...ASSISTANT_TOOLS.map(tool => tool.name), 'search_tools', 'describe_tool', 'call_tool'])
      expect(PORTAL_CATALOGS.en[`chat.tool.${name}`], name).toBeTruthy();
  });

  it('keeps the English step names as the server writes them', () => {
    for (const key of chatKeys.filter(key => key.startsWith('chat.tool.'))) {
      const tool = key.slice('chat.tool.'.length);
      expect(PORTAL_CATALOGS.en[key], key).toBe(chatActionFor('s', tool, {}, '{}')!.description);
    }
  });

  it('uses the shared terms', () => {
    for (const language of INTERFACE_LANGUAGES) {
      const terms = INTERFACE_TERMS[language], say = t(language);
      expect(say('chat.tool.create_branch').toLowerCase(), language).toContain(terms['term.branch'].toLowerCase());
      expect(say('chat.tool.delete_page').toLowerCase(), language).toContain(terms['term.delete'].toLowerCase());
      expect(say('chat.tool.remove_block').toLowerCase(), language).toContain(terms['term.remove'].toLowerCase());
      expect(say('chat.action.preview').toLowerCase(), language).toBe(terms['term.preview'].toLowerCase());
      expect(say('chat.cancel').toLowerCase(), language).toBe(terms['term.cancel'].toLowerCase());
    }
    expect(sv('chat.tool.merge_branch')).toBe('Slå ihop grenen');
    expect(sv('chat.welcome.site', { count: 3 })).toContain('din sajt');
    // Product names are never translated.
    for (const language of INTERFACE_LANGUAGES) expect(t(language)('chat.error.film_not_available'), language).toContain('Advanced Design');
  });
});

describe('the chat\'s words', () => {
  it('count pages and steps by the language\'s plural rules', () => {
    expect(sv('chat.steps', { count: 1 })).toBe('1 steg');
    expect(t('de')('chat.steps', { count: 1 })).toBe('1 Schritt');
    expect(t('de')('chat.steps', { count: 4 })).toBe('4 Schritte');
    expect(chatTranslator()('chat.steps', { count: 1 })).toBe('1 step');
    expect(chatTranslator()('chat.steps', { count: 3 })).toBe('3 steps');
    expect(sv('chat.welcome.site', { count: 1 })).toContain('Här finns 1 sida.');
    expect(sv('chat.welcome.site', { count: 12 })).toContain('Här finns 12 sidor.');
  });

  it('are English without labels, and English for a text a language lacks', () => {
    expect(chatTranslator()('chat.send')).toBe('Send');
    expect(chatTranslator({ language: 'sv', messages: {} })('chat.send')).toBe('Send');
  });

  it('name a step by its tool, and keep the server\'s text for a tool without words', () => {
    expect(toolLabel(sv, 'list_pages')).toBe('Lista sidor');
    expect(toolLabel(sv, 'commit_working_copy', 'Commit working copy')).toBe('Spara ändringarna');
    expect(toolLabel(chatTranslator(), 'commit_working_copy')).toBe('Commit working copy');
    // An app's tool, or one added after this catalog.
    expect(toolLabel(sv, 'acme_sync_stock', 'Acme sync stock')).toBe('Acme sync stock');
    expect(toolLabel(sv, 'acme_sync_stock')).toBe('Acme sync stock');
    expect(toolLabel(sv, '')).toBe('Steg');
    expect(readableToolName('read-page')).toBe('Read page');
  });

  it('name the editor link by the kind of item changed', () => {
    expect(editLinkLabel(sv, 'page', 'Edit page')).toBe('Redigera sidan');
    expect(editLinkLabel(sv, 'menu', 'Edit menu')).toBe('Redigera menyn');
    expect(editLinkLabel(sv, 'media', 'Open file')).toBe('Open file');
    expect(editLinkLabel(sv, undefined)).toBe('Redigera');
  });
});

describe('the suggestions', () => {
  it('are in the person\'s language and still name only pages the Site has', () => {
    expect(siteSuggestions([], sv)).toEqual(['Föreslå en slogan för sajten', 'Leta efter stavfel på sajten', 'Lägg till en ny sida som heter Tjänster', 'Gör rubrikerna slagkraftigare']);
    expect(siteSuggestions([{ title: 'Start', slug: 'home' }, { title: 'Kontakt', slug: 'kontakt' }], sv))
      .toEqual(['Uppdatera sloganen på startsidan', 'Rätta stavfelen på sidan ”Kontakt”', 'Lägg till en ny sida som heter Tjänster', 'Gör rubriken på startsidan slagkraftigare']);
    expect(pageSuggestions(sv)).toEqual(['Gör rubriken slagkraftigare', 'Förbättra metabeskrivningen', 'Lägg till en uppmaning längst ner', 'Skriv om det här i en vänligare ton']);
  });

  it('do not offer a Services page the Site has under its name in that language', () => {
    expect(siteSuggestions([{ title: 'Tjänster', slug: 'tjanster' }], sv)).toContain('Lägg till en ny sida');
    expect(siteSuggestions([{ title: 'Services', slug: 'services' }], sv)).toContain('Lägg till en ny sida');
    expect(siteSuggestions([{ title: 'Leistungen', slug: 'leistungen' }], t('de'))).toContain('Eine neue Seite hinzufügen');
  });
});

describe('the chat in Swedish', () => {
  const pages = [{ id: 'home', title: 'Start', slug: 'home', status: 'published' }];
  const message: ThreadMessage = {
    id: 'a1', role: 'assistant', text: 'Jag ändrade öppettiderna.', created_at: '2026-01-01T00:00:00.000Z',
    after_review: true, review_remarks: [],
    attachments: [{ cdn_url: '', upload_id: 'up1' }],
    tool_calls: [{ name: 'list_pages', ok: true }, { name: 'update_block', ok: false }, { name: 'commit_working_copy', ok: true, running: true }],
    actions: [
      { type: 'commit_working_copy', description: 'Commit working copy', target: 'home', item: { type: 'page', id: 'home' }, href: '/app/sites/s/pages/home', link_label: 'Edit page', preview_url: 'https://preview.test/home' },
      { type: 'update_menu', description: 'Update menu', version: 'spring', item: { type: 'menu', id: 'main' } },
    ],
    media: [{ id: 'm1', url: 'https://media.test/a.jpg', proposed: true }],
  };

  it('opens with no English of its own', () => {
    const html = renderToStaticMarkup(createElement(ChatInterface, { siteId: 's', pages, labels: chatLabels('sv') }));
    expect(html).toContain('aria-label="Konversation"');
    expect(html).toContain('Ny konversation');
    expect(html).toContain('placeholder="Vad vill du ha gjort?"');
    expect(html).toContain('aria-label="Meddelande"');
    expect(html).toContain('aria-label="Bifoga bild"');
    expect(html).toContain('Läser in…');
    expect(html).toContain('>Skicka</button>');
    expect(englishIn(html)).toEqual([]);
  });

  it('shows an answer, its steps and its changes with no English of its own', () => {
    const html = renderToStaticMarkup(createElement(Message, { msg: message, siteId: 's', t: sv, onRetry: () => undefined, retryDisabled: false }));
    expect(html).toContain('Efter en andra kontroll');
    expect(html).toContain('<summary>3 steg</summary>');
    expect(html).toContain('<span>Lista sidor</span><span class="chat__step-state">Klart</span>');
    expect(html).toContain('<span>Uppdatera block</span><span class="chat__step-state">Misslyckades</span>');
    expect(html).toContain('<span>Spara ändringarna</span><span class="chat__step-state">Pågår</span>');
    expect(html).toContain('Uppdatera menyn (i grenen spring)');
    expect(html).toContain('Förhandsvisning ↗');
    expect(html).toContain('Redigera sidan ↗');
    expect(html).toContain('>Förslag</span>');
    expect(html).toContain('aria-label="Förstora: Bild"');
    expect(englishIn(html)).toEqual([]);
  });

  it('shows a message that was not sent with no English of its own', () => {
    const html = renderToStaticMarkup(createElement(Message, { msg: { id: 'u1', role: 'user', text: 'Hej', created_at: 'now', local: 'failed' }, siteId: 's', t: sv, onRetry: () => undefined, retryDisabled: false }));
    expect(html).toContain('Inte skickat.');
    expect(html).toContain('Försök igen');
    expect(englishIn(html)).toEqual([]);
  });

  it('is found as English by the same check when no labels are given', () => {
    const html = renderToStaticMarkup(createElement(ChatInterface, { siteId: 's', pages }));
    expect(englishIn(html).length).toBeGreaterThan(4);
    const answer = renderToStaticMarkup(createElement(Message, { msg: message, siteId: 's', t: chatTranslator(), onRetry: () => undefined, retryDisabled: false }));
    expect(answer).toContain('Commit working copy');
    expect(answer).toContain('Update menu (in the branch spring)');
    expect(englishIn(answer).length).toBeGreaterThan(6);
  });
});

describe('where the chat is shown', () => {
  const component = read('../../components/ChatInterface.tsx');

  it('gets its words from the page, in the person\'s language', () => {
    const page = read('../../pages/app/sites/[siteId]/ai.astro');
    expect(page).toContain('labels={chatLabels(language)}');
    expect(page).toContain("{t('chat.page.title')}");
    expect(page).toContain("{t('chat.page.intro')}");
    expect(read('../../pages/app/sites/[siteId]/pages/[pageId].astro')).toContain('chatLabels={aiChatEnabled ? chatLabels(language) : undefined}');
    expect(read('../../components/HtmlPageEditor.tsx')).toContain('labels={chatLabels}');
  });

  it('holds no text of its own between its tags or in its labels', () => {
    const markup = component.slice(0, component.indexOf('const styles = `'));
    // Text between tags, and literal aria-label, title and placeholder values.
    expect(markup.match(/>\s*[A-Z][a-z]+[^<>{}=]*</g) ?? []).toEqual([]);
    expect(markup.match(/(?:aria-label|title|placeholder)="[^"]+"/g) ?? []).toEqual([]);
  });
});

describe('an answer\'s text', () => {
  it('shows a table the assistant wrote as a table, and nothing in it as markup', () => {
    const html = renderToStaticMarkup(createElement(AnswerText, { text: 'Sidorna:\n\n| Sida | Status |\n| --- | --- |\n| **Start** | <script>alert(1)</script> |\n| [Kontakt](https://example.com/kontakt) | Utkast |\n\nKlart.' }));
    expect(html).toContain('<table class="chat__table"><thead><tr><th scope="col">Sida</th><th scope="col">Status</th></tr></thead>');
    expect(html).toContain('<td><strong>Start</strong></td><td>&lt;script&gt;alert(1)&lt;/script&gt;</td>');
    expect(html).toContain('<td><a href="https://example.com/kontakt" target="_blank" rel="noopener noreferrer">Kontakt</a></td>');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('| Sida |');
    expect(html).toContain('Sidorna:');
    expect(html).toContain('Klart.');
  });

  it('never shows why a step failed: that text is the tool\'s own, for the assistant', () => {
    const html = renderToStaticMarkup(createElement(Message, {
      msg: { id: 'a1', role: 'assistant', text: 'Klart.', created_at: 'now', tool_calls: [{ name: 'list_styles', ok: false, error: '<harness> [error] Tool list_styles is not available </harness>' }] },
      siteId: 's', t: sv, onRetry: () => undefined, retryDisabled: false,
    }));
    expect(html).toContain('<span>Lista stilar</span><span class="chat__step-state">Misslyckades</span>');
    expect(html).not.toContain('harness');
    expect(html).not.toContain('not available');
  });
});
