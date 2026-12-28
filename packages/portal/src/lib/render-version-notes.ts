// What each render version changes, in the person's interface language.
//
// The titles and change lists are written in English in @typeroll/shared
// (RENDER_VERSIONS), where the MCP server and the API read them. Site
// settings › Design shows them to a person, so they are said here by version
// and item: i18n/render-notes/<language>.json holds `v<version>.title` and
// `v<version>.<n>` (the n-th change, from 1). en.json is the English they were
// translated from; a test keeps it equal to RENDER_VERSIONS, so an edited or
// added note is noticed. A note a language lacks reads in English.
//
// Server only: the files are large, and the page hands the component the
// notes already in the right language.
import { RENDER_VERSIONS, type InterfaceLanguage, type RenderVersionInfo } from '@typeroll/shared';
import sv from '../i18n/render-notes/sv.json' with { type: 'json' };
import es from '../i18n/render-notes/es.json' with { type: 'json' };
import de from '../i18n/render-notes/de.json' with { type: 'json' };
import fr from '../i18n/render-notes/fr.json' with { type: 'json' };
import nl from '../i18n/render-notes/nl.json' with { type: 'json' };

export const RENDER_NOTES: Readonly<Record<Exclude<InterfaceLanguage, 'en'>, Readonly<Record<string, string>>>> = { sv, es, de, fr, nl };

/** The notes of RENDER_VERSIONS under their keys, as en.json holds them. */
export function renderNoteSource(versions: readonly RenderVersionInfo[] = RENDER_VERSIONS): Record<string, string> {
  const source: Record<string, string> = {};
  for (const info of versions) {
    source[`v${info.version}.title`] = info.title;
    info.changes.forEach((change, index) => { source[`v${info.version}.${index + 1}`] = change; });
  }
  return source;
}

/** Every render version with its title and changes in `language`; English as shared wrote them. */
export function renderVersionsIn(language: InterfaceLanguage | null | undefined, versions: readonly RenderVersionInfo[] = RENDER_VERSIONS): RenderVersionInfo[] {
  if (!language || language === 'en') return [...versions];
  const notes = RENDER_NOTES[language];
  return versions.map(info => ({
    ...info,
    title: notes[`v${info.version}.title`] || info.title,
    changes: info.changes.map((change, index) => notes[`v${info.version}.${index + 1}`] || change),
  }));
}
