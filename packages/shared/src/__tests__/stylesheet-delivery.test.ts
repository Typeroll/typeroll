import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { extractSharedStylesheets, inlinesSharedStylesheets, isStylesheetDelivery, STYLESHEET_DELIVERIES } from '../index.js';

const sha256 = (css: string) => createHash('sha256').update(css, 'utf8').digest('hex');
const minify = (css: string) => css.replace(/\s+/g, '');
const page = '<head><style data-tr-shared-css="platform">a { color: red }</style><style>.own{}</style>'
  + '<style data-tr-shared-css="blocks">b { color: blue }</style><style data-tr-shared-css="site-styles">\n</style></head>';

describe('stylesheet_delivery', () => {
  it('is files unless the site chose inline', () => {
    expect(STYLESHEET_DELIVERIES).toEqual(['files', 'inline']);
    expect(isStylesheetDelivery('inline')).toBe(true);
    expect(isStylesheetDelivery('files')).toBe(true);
    for (const value of [undefined, null, '', 'Inline', 'link', true]) expect(isStylesheetDelivery(value)).toBe(false);
    for (const value of [undefined, null, '', 'files', 'Inline', true]) expect(inlinesSharedStylesheets(value)).toBe(false);
    expect(inlinesSharedStylesheets('inline')).toBe(true);
  });

  it('links files by default, exactly as before the setting existed', () => {
    const files = extractSharedStylesheets(page, sha256, minify);
    expect(extractSharedStylesheets(page, sha256, minify, {})).toEqual(files);
    expect(extractSharedStylesheets(page, sha256, minify, { inline: false })).toEqual(files);
    expect(files.stylesheets.map(sheet => sheet.css)).toEqual(['a{color:red}', 'b{color:blue}']);
    expect(files.html).toBe(`<head><link rel="stylesheet" href="${files.stylesheets[0]!.path}"><style>.own{}</style><link rel="stylesheet" href="${files.stylesheets[1]!.path}"></head>`);
  });

  it('keeps the same CSS in the page at the same position when inline, and returns no file', () => {
    const inline = extractSharedStylesheets(page, sha256, minify, { inline: true });
    expect(inline.stylesheets).toEqual([]);
    expect(inline.html).toBe('<head><style>a{color:red}</style><style>.own{}</style><style>b{color:blue}</style></head>');
    expect(inline.html).not.toContain('data-tr-shared-css');
  });

  it('never lets minified CSS end its element early', () => {
    const source = '<style data-tr-shared-css="platform">a { color: red }</style>';
    const inline = extractSharedStylesheets(source, sha256, () => 'x</STYLE>', { inline: true });
    expect(inline.html).toBe('<style>a { color: red }</style>');
  });

  it('leaves CSS that reads differently from a file as it is, in both deliveries', () => {
    const relative = '<style data-tr-shared-css="site-styles">.a { background: url(a.png) }</style>';
    for (const inline of [false, true]) {
      expect(extractSharedStylesheets(relative, sha256, minify, { inline })).toEqual({ html: '<style>.a { background: url(a.png) }</style>', stylesheets: [] });
    }
  });
});
