// Every script and stylesheet the renderer writes into a page comes from a
// string here. A template literal silently eats a single backslash, so "\s"
// arrives as "s" and "\u0000" as a raw byte the HTML parser replaces, which
// breaks the whole script (window.typerollConversions, 2026-12).
import { describe, expect, it } from 'vitest';
import * as shared from '../index.js';

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const strings = Object.entries(shared).filter((entry): entry is [string, string] => typeof entry[1] === 'string');

describe('inline runtime text', () => {
  it('has no control characters other than tab, line feed and carriage return', () => {
    expect(strings.length).toBeGreaterThan(20);
    expect(strings.filter(([, value]) => CONTROL.test(value)).map(([name]) => name)).toEqual([]);
  });

  it('parses every exported script', () => {
    const scripts = strings.filter(([name]) => /_(JS|SCRIPT)$/.test(name));
    expect(scripts.map(([name]) => name)).toContain('CONVERSIONS_RUNTIME_JS');
    for (const [name, code] of scripts) expect(() => new Function(code), name).not.toThrow();
  });
});
