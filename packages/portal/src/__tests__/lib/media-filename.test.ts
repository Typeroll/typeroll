import { expect, it } from 'vitest';
import { sanitizeFilename } from '../../lib/wp/media.js';

it('cuts a long name before its extension, so the file keeps its type', () => {
  const name = sanitizeFilename('4269-specification-sheet-nordic-sensi-chair-hospital-se-a4-sep2022_final_print.pdf');
  expect(name).toHaveLength(80);
  expect(name.endsWith('.pdf')).toBe(true);
  expect(sanitizeFilename('Båt bild.jpg')).toBe('B_t_bild.jpg');
  expect(sanitizeFilename('')).toBe('file');
});
