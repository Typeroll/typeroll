/**
 * An invented brand for the animated logo tests: a lamp that lights up in
 * `frames` steps, beside a wordmark that stands still. Each frame is a bar of
 * its own height and colour in the same place, so a test can tell them apart.
 */
export const FRAME_COLOURS = ['#112233', '#224466', '#336699', '#4488cc', '#55aaff', '#66ccee', '#77eedd', '#88ff66', '#aaff44', '#ccff22', '#eeff00', '#ffcc00'];

export function lampLogo(options: { frames?: number; hidden?: boolean; root?: string; before?: string; after?: string; frame?: (index: number) => string } = {}): string {
  const count = options.frames ?? 6;
  const frame = options.frame ?? ((index: number) => `<g id="frame-${index + 1}"${options.hidden && index ? ' display="none"' : ''}><rect x="4" y="${36 - 3 * (index % 12)}" width="32" height="${3 * (index % 12) + 4}" fill="${FRAME_COLOURS[index % FRAME_COLOURS.length]}"/></g>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 40"${options.root ?? ''}>${options.before ?? ''}`
    + Array.from({ length: count }, (_, index) => frame(index)).join('')
    + `<g id="wordmark" fill="currentColor"><path d="M48 10h8v20h-8zM60 10h8v20h-8zM72 10h40v6H72zM72 24h70v6H72z"/></g>${options.after ?? ''}</svg>`;
}
