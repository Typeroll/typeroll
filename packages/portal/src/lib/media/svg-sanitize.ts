// Sanitizes uploaded SVG bytes. The allowlist itself is shared, so markup that
// a page inlines passes exactly the same rules (packages/shared/src/svg-sanitize.ts).

import { sanitizeSvgText, SvgSanitizeError } from '@typeroll/shared';

export { sanitizeSvgCss, SvgSanitizeError } from '@typeroll/shared';

export interface SvgSanitizeResult {
  /** Sanitized document, UTF-8, without an XML declaration. */
  svg: string;
  bytes: Buffer;
  /** Kinds of content that were removed, for logs and API responses. */
  removed: string[];
}

function decode(input: Uint8Array): string {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) throw new SvgSanitizeError('Compressed SVG (SVGZ) is not supported. Upload an uncompressed .svg file.');
  let label = 'utf-8', offset = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) offset = 3;
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) { label = 'utf-16be'; offset = 2; }
  else if (bytes[0] === 0xff && bytes[1] === 0xfe) { label = 'utf-16le'; offset = 2; }
  else if (bytes[0] === 0x3c && bytes[1] === 0x00) label = 'utf-16le';
  else if (bytes[0] === 0x00 && bytes[1] === 0x3c) label = 'utf-16be';
  else {
    const declared = /^\s*<\?xml[^>]*?\sencoding\s*=\s*["']([A-Za-z0-9._-]+)["']/.exec(bytes.subarray(0, 200).toString('latin1'))?.[1]?.toLowerCase();
    if (declared && declared !== 'utf-8' && declared !== 'utf8') label = declared;
  }
  try {
    return new TextDecoder(label, { fatal: true }).decode(bytes.subarray(offset));
  } catch {
    throw new SvgSanitizeError(`The SVG text encoding (${label}) could not be read.`);
  }
}

/** Sanitize SVG bytes. Throws SvgSanitizeError when the input is not a well-formed SVG document. */
export function sanitizeSvg(input: Uint8Array | string): SvgSanitizeResult {
  const { svg, removed } = sanitizeSvgText(typeof input === 'string' ? input : decode(input));
  return { svg, bytes: Buffer.from(svg, 'utf8'), removed };
}
