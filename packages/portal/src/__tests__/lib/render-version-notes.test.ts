// What each render version changes, in the person's interface language (lib/render-version-notes.ts).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { INTERFACE_LANGUAGES, RENDER_VERSIONS, catalogIssues, type InterfaceLanguage } from '@typeroll/shared';
import { RENDER_NOTES, renderNoteSource, renderVersionsIn } from '../../lib/render-version-notes';

const english = JSON.parse(readFileSync(new URL('../../i18n/render-notes/en.json', import.meta.url), 'utf8')) as Record<string, string>;
const languages = INTERFACE_LANGUAGES.filter((code): code is Exclude<InterfaceLanguage, 'en'> => code !== 'en');

/** Names of markup, CSS and fields (`data-template-block`, `template/page_title`): kept as English wrote them, so not words of the language. */
const technicalNames = (text: string) => text.match(/[A-Za-z0-9]+(?:[-_/.][A-Za-z0-9]+)+/g) ?? [];

describe('the render version notes', () => {
  it('are translated from the English that shared holds: en.json is RENDER_VERSIONS, note by note', () => {
    // After a note is added or edited in @typeroll/shared: update en.json and translate the note in the other files.
    expect(english).toEqual(renderNoteSource());
  });

  it('have every title and change in every language, without words the term list rules out', () => {
    for (const language of languages) {
      const notes = RENDER_NOTES[language];
      const withoutNames = Object.fromEntries(Object.entries(notes).map(([key, text]) => [key, technicalNames(english[key] ?? '').reduce((rest, name) => rest.replaceAll(name, ''), text)]));
      const source = Object.fromEntries(Object.entries(english).map(([key, text]) => [key, technicalNames(text).reduce((rest, name) => rest.replaceAll(name, ''), text)]));
      expect(catalogIssues(language, withoutNames, source), language).toEqual([]);
      for (const [key, text] of Object.entries(notes)) expect(text, `${language} ${key}`).not.toBe(english[key]);
    }
  });
});

describe('renderVersionsIn()', () => {
  it('gives English as shared wrote it, and the same versions for no language', () => {
    expect(renderVersionsIn('en')).toEqual([...RENDER_VERSIONS]);
    expect(renderVersionsIn(null)).toEqual([...RENDER_VERSIONS]);
  });

  it('gives each version its title and changes in the language, in the same order and number', () => {
    const swedish = renderVersionsIn('sv');
    expect(swedish.map(info => [info.version, info.core_version, info.changes.length])).toEqual(RENDER_VERSIONS.map(info => [info.version, info.core_version, info.changes.length]));
    const second = swedish.find(info => info.version === 2)!;
    expect(second.title).toBe('Semantiska rubriker och läsbara standardvärden');
    expect(second.changes[0]).toContain('<hgroup>');
    expect(second.changes[0]).not.toBe(RENDER_VERSIONS[1]!.changes[0]);
    expect(renderVersionsIn('de').find(info => info.version === 2)!.title).toBe('Semantische Überschriften und lesbare Standardwerte');
  });

  it('reads a note the language lacks in English', () => {
    const later = [{ version: 999, core_version: '9.9.9', title: 'A later version', changes: ['Something new.'] }];
    expect(renderVersionsIn('fr', later)).toEqual(later);
  });
});
