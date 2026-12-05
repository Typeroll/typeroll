import { describe, it, expect } from 'vitest';
import { buildCoreBlockRegistry, collectBlockAssets, renderBlocks } from '../index.js';
import type { Block } from '../types.js';

const registry = buildCoreBlockRegistry();
const timeline = (data: Record<string, unknown> = {}): Block[] => [{ id: 't', type: 'core/timeline', data: {
  items: [{ title: 'Brief' }, { title: 'Draft', color: '#f40091' }, { title: 'Publish' }], ...data } }];
const render = (blocks: Block[], renderVersion = 26, motion?: string) =>
  renderBlocks(blocks, { registry, renderVersion, ...(motion ? { context: { site: { motion } } } : {}) } as never);
const css = (blocks: Block[], renderVersion = 26) => collectBlockAssets(blocks, registry, { renderVersion }).css;

describe('timeline progress and numbered markers (render version 26)', () => {
  it('offers progress, markers and colours from version 26 with defaults that keep the dots', () => {
    const schema = registry.get('core/timeline')!.schema;
    expect(schema.find(field => field.name === 'progress')).toMatchObject({ options: ['none', 'scroll'], default: 'none', min_render_version: 26 });
    expect(schema.find(field => field.name === 'markers')).toMatchObject({ options: ['dot', 'number'], default: 'dot', min_render_version: 26 });
    for (const name of ['progress_color', 'marker_text_color']) expect(schema.find(field => field.name === name)).toMatchObject({ type: 'color', min_render_version: 26 });
    expect(schema.find(field => field.name === 'items')!.fields!.find(field => field.name === 'color')).toMatchObject({ type: 'color' });
    expect(render(timeline())).toMatch(/^<div data-block="timeline" data-layout="line" data-progress="none" data-markers="dot"><ol /);
  });

  it('renders the chosen progress, markers and colours as attributes and custom properties', () => {
    const html = render(timeline({ progress: 'scroll', markers: 'number', progress_color: 'accent', marker_text_color: '#111111' }));
    expect(html).toContain('data-progress="scroll" data-markers="number" style="--timeline-progress:var(--color-accent);--timeline-marker-text:#111111;"');
    expect(html).toContain('<li class="block-timeline-item" style="--timeline-marker:#f40091">');
    expect(html.match(/<li class="block-timeline-item">/g)).toHaveLength(2);
    // The marker stays decorative; the list itself is numbered.
    expect(html.match(/<span class="block-timeline-marker" aria-hidden="true"><\/span>/g)).toHaveLength(3);
    expect(html).toContain('<ol class="block-timeline-list">');
    expect(html).not.toContain('data-still');
  });

  it('shows the finished state on a site with reduced motion', () => {
    expect(render(timeline({ progress: 'scroll' }), 26, 'reduced')).toContain('data-progress="scroll" data-markers="dot" data-still');
    expect(render(timeline({ progress: 'none' }), 26, 'reduced')).not.toContain('data-still');
  });

  it('animates only with scroll-driven animation support and without reduced motion; the filled state is the default', () => {
    const styles = css(timeline({ progress: 'scroll' }));
    const supports = styles.indexOf('@supports (animation-timeline: view())');
    expect(supports).toBeGreaterThan(0);
    expect(styles.slice(supports)).toMatch(/^@supports \(animation-timeline: view\(\)\) \{\n {2}@media \(prefers-reduced-motion: no-preference\) \{\n {4}\[data-block="timeline"\]\[data-progress="scroll"\]:not\(\[data-still\]\)/);
    expect(styles.indexOf('animation-timeline:--typeroll-timeline-item')).toBeGreaterThan(supports);
    // Outside the animation the line and markers are filled.
    expect(styles.slice(0, supports)).toContain('[data-block="timeline"][data-progress="scroll"] .block-timeline-marker { background:var(--timeline-marker-color); }');
    expect(styles.slice(0, supports)).toContain('background:var(--timeline-fill); transform-origin:50% 0;');
    expect(styles).toContain('.block-timeline-marker::before { content:counter(timeline-step); }');
    expect(styles).toContain('--timeline-cycle:var(--timeline-marker-1, var(--timeline-fill))');
  });

  it('renders as before on version 25', () => {
    const blocks = timeline({ progress: 'scroll', markers: 'number', progress_color: 'accent' });
    const html = render(blocks, 25);
    expect(html).toMatch(/^<div data-block="timeline" data-layout="line"><ol class="block-timeline-list"><li class="block-timeline-item">/);
    expect(html).not.toMatch(/data-progress|data-markers|--timeline-/);
    expect(css(blocks, 25)).not.toContain('timeline-step');
  });
});
