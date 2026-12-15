import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Offline checks of how the migration inventory (scripts/typeroll/read_pages.cjs) saves a page.
// A fake page stands in for the browser; nothing here opens a browser or the network.
const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../workspace-templates/scripts/typeroll');
const load = createRequire(import.meta.url);
const qa = load(path.join(SCRIPTS, 'browser.cjs'));
const reader = load(path.join(SCRIPTS, 'read_pages.cjs'));

// Chromium refuses to encode a picture taller than about this, as on a very long page.
const ENCODE_LIMIT = 16384;
const TEXT = 'word '.repeat(34000);

type Shot = { path: string; fullPage?: boolean; clip?: { x: number; y: number; width: number; height: number }; type?: string };
function fakePage(height: number, options: { failAll?: boolean } = {}) {
  const shots: Shot[] = [];
  let width = 1280;
  return {
    shots,
    viewportSize: () => ({ width, height: 900 }),
    setViewportSize: async (size: { width: number }) => { width = size.width; },
    evaluate: async (fn: unknown) => fn === reader.look
      ? { url: 'https://old.example/long/', title: 'Long', outline: [{ kind: 'text', at: 'p', text: TEXT }], links: [], html: `<p>${TEXT}</p>` }
      : height,
    screenshot: async (shot: Shot) => {
      const tall = shot.clip ? shot.clip.height : height;
      if (options.failAll || tall > ENCODE_LIMIT) throw new Error('Unable to encode screenshot\n    at internals');
      shots.push(shot);
      await fs.writeFile(shot.path, 'picture');
    },
  };
}

describe('read_pages.cjs on long pages', () => {
  let dir: string;
  const original = { open: qa.open, settle: qa.settle };
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tr-read-pages-'));
    qa.open = async () => {};
    qa.settle = async () => {};
  });
  afterEach(async () => {
    Object.assign(qa, original);
    await fs.rm(dir, { recursive: true, force: true });
  });
  const plan = () => ({ out: path.join(dir, 'pages'), screens: path.join(dir, 'screens') });
  const item = { url: 'https://old.example/long/', key: 'long', name: 'long-abc123' };
  const saved = async () => JSON.parse(await fs.readFile(path.join(dir, 'pages', 'long.json'), 'utf8'));
  beforeEach(async () => { await fs.mkdir(path.join(dir, 'pages')); await fs.mkdir(path.join(dir, 'screens')); });

  it('pictures a page too tall to encode in parts and saves all of its text', async () => {
    const page = fakePage(120000);
    await reader.readPage(page, item, plan());
    const result = await saved();
    expect(result.outline[0].text).toBe(TEXT);
    expect(page.shots.every(shot => shot.clip && shot.clip.height <= 8000 && shot.type === 'jpeg')).toBe(true);
    expect(page.shots.filter(shot => shot.clip!.width === 1280).map(shot => shot.clip!.y)).toEqual([0, 8000, 16000, 24000, 32000]);
    expect(result.screens).toEqual([
      ...['', '-2', '-3', '-4', '-5'].map(part => `long-abc123-1280${part}.jpg`),
      ...['', '-2', '-3', '-4', '-5'].map(part => `long-abc123-390${part}.jpg`),
    ]);
    expect(result.screen_problems).toEqual([
      '1280 px: only the top 40000 of 120000 px is pictured; the text is complete',
      '390 px: only the top 40000 of 120000 px is pictured; the text is complete',
    ]);
    for (const name of result.screens) await fs.access(path.join(dir, 'screens', name));
  });

  it('keeps one whole picture per width for an ordinary page', async () => {
    const page = fakePage(3000);
    await reader.readPage(page, item, plan());
    const result = await saved();
    expect(page.shots.map(shot => [shot.fullPage, shot.clip])).toEqual([[true, undefined], [true, undefined]]);
    expect(result.screens).toEqual(['long-abc123-1280.jpg', 'long-abc123-390.jpg']);
    expect(result.screen_problems).toBeUndefined();
  });

  it('saves the text when no picture can be made', async () => {
    const page = fakePage(3000, { failAll: true });
    await reader.readPage(page, item, plan());
    const result = await saved();
    expect(result.outline[0].text).toBe(TEXT);
    expect(result.screens).toEqual([]);
    expect(result.screen_problems).toEqual([
      '1280 px: long-abc123-1280.jpg: Unable to encode screenshot',
      '390 px: long-abc123-390.jpg: Unable to encode screenshot',
    ]);
  });
});
