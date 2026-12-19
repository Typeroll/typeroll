// The portal asks in the page (lib/confirm-dialog.ts), never with the
// browser's own prompt(), confirm() or alert(): those look like a warning
// from the browser, cannot explain or validate, and are blocked in sandboxed
// frames and some in-app browsers.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const portal = fileURLToPath(new URL('../../..', import.meta.url));
const SOURCE = /\.(?:tsx?|astro|m?js|html)$/;
// A bare call, or one on window, globalThis or self. A method of something else (`options.confirm(…)`) is not one.
const CALL = /(?:(?<![\w$.])|(?<![\w$.])(?:window|globalThis|self|top|parent)\s*(?:\?\.|\.)\s*)(confirm|prompt|alert)\s*(?:\?\.)?\(/;

const files = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap(entry =>
  entry.name === '__tests__' || entry.name === 'node_modules' ? [] : entry.isDirectory() ? files(join(folder, entry.name)) : SOURCE.test(entry.name) ? [join(folder, entry.name)] : []);

/** Calls outside comments, as "file:line". */
function browserDialogs(source: string, name: string): string[] {
  const withoutBlocks = source.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, comment => comment.replace(/[^\n]/g, ' '));
  return withoutBlocks.split('\n').flatMap((line, index) => CALL.test(line.replace(/(^|\s)\/\/.*$/, '$1')) ? [`${name}:${index + 1}`] : []);
}

it('recognizes every way to open a browser dialog', () => {
  for (const call of ['if (!confirm("Sure?")) return;', 'window.prompt("Name")', 'globalThis.alert(1)', 'await window?.confirm(text)', '<a onclick="return confirm(\'x\')">']) expect(browserDialogs(call, 'x'), call).toEqual(['x:1']);
  for (const other of ['options.confirm(text)', 'confirmInPage(text)', '// confirm() is not used', '/* alert(1)\n prompt(2) */', 'const alert = 1;', 'onConfirm()']) expect(browserDialogs(other, 'x'), other).toEqual([]);
});

it('has no browser prompt, confirm or alert in the portal', () => {
  const found = ['src', 'public'].flatMap(folder => files(join(portal, folder))).flatMap(file => browserDialogs(readFileSync(file, 'utf8'), relative(portal, file)));
  expect(found).toEqual([]);
});
