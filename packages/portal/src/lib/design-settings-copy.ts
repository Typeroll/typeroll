/** Plain names for the site colour roles in Site settings › Design. */
export const COLOR_ROLE_LABELS = {
  primary: 'Primary',
  secondary: 'Secondary',
  accent: 'Accent',
  background: 'Background',
  surface: 'Surface (cards and panels)',
  text: 'Text',
  text_light: 'Secondary text',
} as const;

export type ColorRole = keyof typeof COLOR_ROLE_LABELS;
export const COLOR_ROLES = Object.keys(COLOR_ROLE_LABELS) as ColorRole[];

/**
 * A Design setting that only applies from a rendering version on says so
 * only when this site is on an older version, with the way to change it.
 * Sites on that version or later get no version jargon at all.
 */
export function renderVersionNote(current: number, minimum: number, t?: (key: 'site.settings.design.render_note', values: { current: number; minimum: number }) => string): string | undefined {
  if (current >= minimum) return undefined;
  // In the person's interface language when the page gives its translator.
  if (t) return t('site.settings.design.render_note', { current, minimum });
  return `This site uses rendering version ${current}, so this applies once it moves to version ${minimum} or later under Rendering at the end of this page.`;
}

/** The Design cards in page order, for the jump links at the top of the section. */
export const DESIGN_CARDS = [
  { id: 'design-colors', label: 'Colors' },
  { id: 'design-header', label: 'Header' },
  { id: 'design-widths', label: 'Widths' },
  { id: 'design-footer-space', label: 'Space before the footer' },
  { id: 'design-dates-motion', label: 'Dates and motion' },
  { id: 'design-typography', label: 'Typography' },
  { id: 'design-images', label: 'Images' },
  { id: 'design-rendering', label: 'Rendering' },
] as const;
