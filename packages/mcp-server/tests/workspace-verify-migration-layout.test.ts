import { describe, it, expect } from 'vitest';
import { execFile, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

// Offline checks of the element-level layout comparison in scripts/typeroll/verify_migration.cjs and .py.
// Fixture boxes stand in for what the browser collects; nothing here opens a browser or the network.
const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../workspace-templates/scripts/typeroll');
const layout = createRequire(import.meta.url)(path.join(SCRIPTS, 'verify_migration.cjs'));
const hasPython = spawnSync('python3', ['--version']).status === 0;
const run = promisify(execFile);

type Box = Record<string, unknown>;
const text = (tag: string, words: string, y: number, extra: Box = {}): Box => ({
  kind: /^h\d$/.test(tag) ? 'heading' : tag === 'li' ? 'list' : tag === 'a' ? 'button' : 'text',
  tag, text: words, x: 20, y, width: 350, height: 24, font_size: 16, line_height: 24, ...extra,
});
const media = (kind: 'image' | 'video', name: string, y: number, extra: Box = {}): Box => ({
  kind, tag: kind === 'image' ? 'img' : 'video', name, x: 20, y, width: 300, height: 200, font_size: null, line_height: null, ...extra,
});
const page = (): Box[] => [
  text('h1', 'Welcome to the site', 40, { height: 40, font_size: 32, line_height: 40 }),
  text('h2', 'Our services', 100, { height: 34, font_size: 28, line_height: 34 }),
  text('p', 'We build things that last.', 146),
  text('li', 'First item', 186),
  text('li', 'Second item', 210),
  text('a', 'Contact us', 250, { width: 116, height: 44 }),
  media('image', 'photo-1024x683.jpg', 310),
];

describe('verify_migration.cjs layout comparison', () => {
  it('normalizes texts and media names so the same content matches', () => {
    expect(layout.normalizeText('  Our   SERVICES — 2026! ')).toBe('our services 2026');
    expect(layout.normalizeText('Café au lait')).toBe('café au lait');
    expect(layout.mediaKey('https://old.example/wp-content/uploads/photo-1024x683.jpg?ver=2')).toBe('photo');
    expect(layout.mediaKey('photo-scaled.webp')).toBe('photo');
    expect(layout.mediaKey('Photo@2x.PNG')).toBe('photo');
    expect(layout.mediaKey('team%20photo.jpg')).toBe('team photo');
  });

  it('reports every matched element and no differences for an identical page', () => {
    const result = layout.compareLayouts(page(), page());
    expect(result.counts).toEqual({ source: 7, target: 7, matched: 7, differing: 0, unmatched_source: 0, unmatched_target: 0 });
    expect(result.first_drift).toBeNull();
    expect(result.largest).toEqual([]);
    expect(result.largest_delta).toBe(0);
    const paragraph = result.elements[2];
    expect(paragraph).toMatchObject({ tag: 'p', label: 'We build things that last.', match: 'text', flags: [] });
    expect(paragraph.source).toEqual({ x: 20, y: 146, width: 350, height: 24, font_size: 16, line_height: 24, gap: 12 });
    expect(result.elements[0].source.gap).toBeNull();
    expect(result.elements[6]).toMatchObject({ kind: 'image', match: 'name' });
    expect(result.elements[6].delta.font_size).toBeNull();
  });

  it('pins a larger heading margin to the element below it and reports the drift after it', () => {
    // Typeroll puts 36 px under the heading where the old site had 12 px.
    const target = page().map(box => (box.y as number) > 100 ? { ...box, y: (box.y as number) + 24 } : box);
    const result = layout.compareLayouts(page(), target);
    expect(result.elements[2].flags).toEqual(['y', 'gap']);
    expect(result.elements[2].delta).toMatchObject({ y: 24, gap: 24, height: 0 });
    // Everything below moved with it, but its own gap is unchanged.
    expect(result.elements.slice(3).every((element: { flags: string[] }) => element.flags.join() === 'y')).toBe(true);
    expect(result.by_property).toMatchObject({ y: 5, gap: 1, x: 0, font_size: 0 });
    expect(result.first_drift).toEqual({ index: 2, tag: 'p', label: 'We build things that last.', y: 24 });
    expect(result.largest).toEqual([{ index: 2, tag: 'p', label: 'We build things that last.', changes: { gap: 24 } }]);
    expect(result.counts.differing).toBe(5);
  });

  it('flags only differences beyond the documented tolerances', () => {
    expect(layout.TOLERANCES).toEqual({ position: 4, size: 4, font_size: 1, line_height: 2, gap: 4 });
    const within = page().map(box => box.tag === 'h2' ? { ...box, x: 24, width: 354, font_size: 29, line_height: 36 } : box);
    expect(layout.compareLayouts(page(), within).counts.differing).toBe(0);
    const beyond = page().map(box => box.tag === 'h2' ? { ...box, x: 25, width: 355, font_size: 29.5, line_height: 36.5 } : box);
    const result = layout.compareLayouts(page(), beyond);
    expect(result.elements[1].flags).toEqual(['x', 'width', 'font_size', 'line_height']);
    expect(result.elements[1].delta).toMatchObject({ x: 5, width: 5, font_size: 1.5, line_height: 2.5 });
    // Custom tolerances are merged over the defaults.
    expect(layout.compareLayouts(page(), beyond, { position: 10, size: 10 }).elements[1].flags).toEqual(['font_size', 'line_height']);
  });

  it('pairs repeated texts in order and lists unmatched elements on both sides', () => {
    const source = [text('h2', 'News', 0), text('p', 'Read more', 40), text('p', 'Read more', 80), text('p', 'Only on the old site', 120)];
    const target = [text('h2', 'News', 0), text('p', 'Read more', 40), text('p', 'Added in Typeroll', 70), text('p', 'Read more', 100)];
    const result = layout.compareLayouts(source, target);
    expect(result.elements.map((element: { label: string }) => element.label)).toEqual(['News', 'Read more', 'Read more']);
    expect(result.elements[2].delta.y).toBe(20);
    expect(result.elements[2].target.gap).toBe(36);
    expect(result.unmatched.source).toEqual([{ kind: 'text', tag: 'p', label: 'Only on the old site', x: 20, y: 120, width: 350, height: 24 }]);
    expect(result.unmatched.target.map((box: { label: string }) => box.label)).toEqual(['Added in Typeroll']);
    expect(result.counts).toMatchObject({ matched: 3, unmatched_source: 1, unmatched_target: 1 });
  });

  it('matches media by file name, then renamed files by order between matched neighbours', () => {
    const source = [text('h2', 'Gallery', 0), media('image', 'a-300x200.jpg', 40), media('image', 'old-name.jpg', 260), media('video', 'clip.mp4', 480), text('p', 'End', 700)];
    const target = [text('h2', 'Gallery', 0), media('image', 'a.webp', 40), media('video', 'clip-new.mp4', 260), media('image', 'renamed.webp', 480), text('p', 'End', 700)];
    const result = layout.compareLayouts(source, target);
    const matched = result.elements.map((element: { label: string; match: string; kind: string }) => [element.label, element.match]);
    expect(matched).toEqual([['Gallery', 'text'], ['a-300x200.jpg', 'name'], ['old-name.jpg', 'order'], ['clip.mp4', 'order'], ['End', 'text']]);
    // An image never pairs with a video.
    expect(result.elements[2].delta.y).toBe(220);
    expect(result.elements[3].delta.y).toBe(-220);
    expect(result.counts.unmatched_source + result.counts.unmatched_target).toBe(0);
  });

  it('pairs the same text with the same kind and heading level before any other element', () => {
    // The new page has a sub-menu item "Our services" above the heading and a paragraph that repeats a button text.
    const source = [text('h2', 'Our services', 100), text('a', 'Read more ›', 150, { width: 240, height: 49 })];
    const target = [
      text('li', 'Our services', 40, { font_size: 14 }),
      text('h2', 'Our services', 100),
      text('p', 'Read more ›', 140, { height: 29, font_size: 14, line_height: 9.6 }),
      text('a', 'Read more ›', 150, { width: 240, height: 49 }),
    ];
    const result = layout.compareLayouts(source, target);
    expect(result.elements.map((element: Box) => `${element.tag}>${element.target_tag}`)).toEqual(['h2>h2', 'a>a']);
    expect(result.counts).toMatchObject({ matched: 2, differing: 0, unmatched_target: 2 });
    // A paragraph that became a heading still pairs, as the next best match.
    const changed = layout.compareLayouts([text('p', 'Sleep', 100)], [text('h3', 'Sleep', 100)]);
    expect(changed.elements.map((element: Box) => `${element.tag}>${element.target_tag}`)).toEqual(['p>h3']);
  });

  it('counts a wider or shifted text box only when the text itself moved', () => {
    // A centred heading: shrink-wrapped on the old site, full width on the new one, text in the same place.
    const old = text('h1', 'Welcome', 40, { x: 84, width: 222, ink: { left: 84, right: 306 }, align: 'center' });
    const same = text('h1', 'Welcome', 40, { x: 22, width: 346, ink: { left: 84, right: 306 }, align: 'center' });
    const quiet = layout.compareLayouts([old], [same]);
    expect(quiet.elements[0].flags).toEqual([]);
    expect(quiet.elements[0].delta).toMatchObject({ x: -62, width: 124 });
    const moved = layout.compareLayouts([old], [{ ...same, ink: { left: 22, right: 244 }, align: 'left' }]);
    expect(moved.elements[0].flags).toEqual(['x', 'width']);
    // Without a text measure (a button, or input from an older script) the box itself counts.
    const button = layout.compareLayouts([text('a', 'Go', 40, { width: 100 })], [text('a', 'Go', 40, { width: 140 })]);
    expect(button.elements[0].flags).toEqual(['width']);
  });

  it('ignores empty text and boxes without a position, and accepts missing input', () => {
    const source = [text('p', ' — ', 0), text('p', 'Kept', 30), { kind: 'text', tag: 'p', text: 'No box' }];
    expect(layout.compareLayouts(source, [text('p', 'Kept', 30)]).counts).toMatchObject({ source: 1, target: 1, matched: 1 });
    expect(layout.compareLayouts(undefined, null).counts).toMatchObject({ source: 0, target: 0, matched: 0 });
  });

  it('draws the side-by-side picture with differing elements outlined and labels escaped', () => {
    const target = page().map(box => box.tag === 'p' ? { ...box, y: 170 } : box);
    const result = layout.compareLayouts(page(), [...target, text('p', '<script>alert(1)</script>', 600)]);
    const html = layout.sideBySideHtml({ src: 'data:image/png;base64,AAA', width: 390, height: 800, title: 'Old site, 390 px' }, { src: 'data:image/png;base64,BBB', width: 390, height: 820, title: 'Typeroll & co, 390 px' }, result);
    expect(html).toContain('src="data:image/png;base64,AAA"');
    expect(html).toContain('src="data:image/png;base64,BBB"');
    expect(html).toContain('Typeroll &amp; co, 390 px');
    expect(html).toContain('class="mark differs" style="left:20px;top:146px;');
    expect(html).toContain('class="mark differs" style="left:20px;top:170px;');
    expect(html).toContain('class="mark unmatched" style="left:20px;top:600px;');
    expect(html).not.toContain('<script>');
    expect(layout.shotName('/', 768)).toBe('home-768.png');
    expect(layout.shotName('/about/team/', 390)).toBe('about-team-390.png');
  });
});

async function python(code: string) {
  const prelude = `import sys, json; sys.path.insert(0, ${JSON.stringify(SCRIPTS)})\n`;
  // -B keeps __pycache__ out of the shipped templates; -I ignores the caller's Python environment.
  const { stdout } = await run('python3', ['-B', '-I', '-c', prelude + code], { env: { PATH: process.env.PATH ?? '' } });
  return JSON.parse(stdout);
}

describe.skipIf(!hasPython)('verify_migration.py layout findings', () => {
  const fixture = () => {
    const moved = page().map(box => (box.y as number) > 100 ? { ...box, y: (box.y as number) + 24 } : box);
    return {
      widths: [390, 768, 1024, 1440],
      tolerances: layout.TOLERANCES,
      pages: [
        { path: '/', width: 390, result: layout.compareLayouts(page(), page()), screenshot: 'layout/home-390.png' },
        { path: '/about/', width: 768, result: layout.compareLayouts([...page(), text('p', 'Old only', 600)], moved), screenshot: 'layout/about-768.png' },
        { path: '/contact/', width: 1440, error: 'the old page does not open' },
      ],
    };
  };

  it('reports differences as notes by default, so pass/fail stays as before', async () => {
    const value = await python(`
import verify_migration as vm
per_path, summary, lines = vm.layout_findings(json.loads(${JSON.stringify(JSON.stringify(fixture()))}))
print(json.dumps({'per_path': per_path, 'summary': summary, 'lines': lines}))`);
    expect(value.per_path['/']).toEqual({ problems: [], notes: [] });
    expect(value.per_path['/about/'].problems).toEqual([]);
    expect(value.per_path['/about/'].notes).toEqual([
      'layout differs from the old site (768 px: 5 elements, such as p "We build things that last." (gap above +24 px))',
      'old page elements not found (768 px: 1, such as p "Old only")',
    ]);
    expect(value.per_path['/contact/'].notes).toEqual(['layout not compared (1440 px: the old page does not open)']);
    expect(value.summary).toMatchObject({
      strict: false, compared: 2, not_compared: 1, with_differences: 1, matched: 14, differing: 5,
      unmatched_source: 1, unmatched_target: 0, report: 'qa/reports/migration/layout.json',
    });
    expect(value.summary.by_property).toMatchObject({ y: 5, gap: 1 });
    expect(value.lines[0]).toBe('- / at 390 px: 7 of 7 elements matched, no differences beyond the tolerances');
    expect(value.lines[1]).toContain('first moves at p "We build things that last." (top +24 px)');
    expect(value.lines[1]).toContain('picture: qa/reports/migration/layout/about-768.png');
    expect(value.lines[2]).toBe('- /contact/ at 1440 px: not compared, the old page does not open');
  });

  it('counts differences and pages not compared as problems with --strict-layout', async () => {
    const value = await python(`
import verify_migration as vm
per_path, summary, lines = vm.layout_findings(json.loads(${JSON.stringify(JSON.stringify(fixture()))}), strict=True)
print(json.dumps({'per_path': per_path, 'summary': summary}))`);
    expect(value.per_path['/about/'].notes).toEqual([]);
    expect(value.per_path['/about/'].problems).toHaveLength(2);
    // A page that could not be compared is not a pass.
    expect(value.per_path['/contact/'].problems).toEqual(['layout not compared (1440 px: the old page does not open)']);
    expect(value.summary.strict).toBe(true);
  });
});
