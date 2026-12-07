// The ID the Forms manager suggests for a new form, from the name typed first.

/**
 * A form ID suggested from its name: lowercase ASCII (å, ä, ö and other
 * accented letters lose their marks), words joined by "-", starting with a
 * letter. Empty when the name has no usable letters.
 */
export function formIdFromName(name: string): string {
  const slug = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/ß/g, 'ss').replace(/[æ]/g, 'ae').replace(/[ø]/g, 'o')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!slug) return '';
  return (/^[a-z]/.test(slug) ? slug : `form-${slug}`).slice(0, 63).replace(/-+$/, '');
}
