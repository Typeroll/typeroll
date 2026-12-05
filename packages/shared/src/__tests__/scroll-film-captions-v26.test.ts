import { describe, it, expect } from 'vitest';
import { buildCoreBlockRegistry, collectBlockAssets, renderBlocks } from '../index.js';
import type { Block } from '../types.js';

// Render version 26: a scroll film's captions can be large headlines straight
// on the film, and dark text for a light film.
const registry = buildCoreBlockRegistry();
const film = (data: Record<string, unknown> = {}): Block[] => [{ id: 'f', type: 'core/scroll_film', data: {
  frames_pattern: '/f/{nnn}.webp', frame_count: 3, captions: [{ text: '<p>Write once</p>' }], ...data } }];
const render = (blocks: Block[], renderVersion = 26) => renderBlocks(blocks, { registry, renderVersion });
const css = (blocks: Block[], renderVersion = 26) => collectBlockAssets(blocks, registry, { renderVersion }).css;

describe('scroll film caption look and tone (render version 26)', () => {
  it('offers the look and tone from version 26, defaulting to the panel in white', () => {
    const schema = registry.get('core/scroll_film')!.schema;
    expect(schema.find(field => field.name === 'caption_look')).toMatchObject({ type: 'select', options: ['panel', 'headline'], default: 'panel', min_render_version: 26 });
    expect(schema.find(field => field.name === 'caption_tone')).toMatchObject({ type: 'select', options: ['light', 'dark'], default: 'light', min_render_version: 26 });
    expect(render(film())).toContain('data-caption-look="panel" data-caption-tone="light"');
  });

  it('marks the film with the chosen look and tone', () => {
    expect(render(film({ caption_look: 'headline', caption_tone: 'dark' }))).toContain('data-caption-look="headline" data-caption-tone="dark"');
  });

  it('sets headlines in the heading font without the panel, with a shadow only on light text', () => {
    const styles = css(film({ caption_look: 'headline' }));
    const always = '[data-block="scroll_film"][data-caption-look="headline"] .block-film-caption { font-family:var(--font-heading, inherit); font-weight:var(--h1-weight, 700); letter-spacing:var(--h1-tracking, normal); font-size:clamp(2.75rem, 11vw, 7rem); line-height:1;';
    // Also without script, where the captions follow the still image.
    expect(styles).toContain(always);
    expect(styles).toContain('[data-block="scroll_film"][data-caption-look="headline"][data-film-ready] .block-film-caption { max-inline-size:none; padding:0; border-radius:0; background:none; -webkit-backdrop-filter:none; backdrop-filter:none;');
    expect(styles).toContain('[data-caption-look="headline"][data-film-ready]:not([data-caption-tone="dark"]) .block-film-caption { text-shadow:0 2px 24px rgb(0 0 0 / .35); }');
    // The fade and the positions stay as they were.
    expect(styles).toContain('[data-block="scroll_film"][data-film-ready] .block-film-caption[data-visible] { opacity:1; translate:none; }');
    expect(styles).toContain('[data-block="scroll_film"][data-film-ready] .block-film-caption[data-position="center"] { align-self:center; }');
  });

  it('keeps the site text colour for a dark tone and white otherwise', () => {
    const styles = css(film());
    expect(styles).toContain('[data-block="scroll_film"] { --film-length:4; position:relative; background:var(--film-bg); }');
    expect(styles).toContain('[data-block="scroll_film"]:not([data-caption-tone="dark"]) { color:var(--film-fg, #fff); --color-text:#fff;');
    expect(styles).toContain('[data-block="scroll_film"][data-caption-tone="dark"] { --film-default-bg:var(--color-background, #fff); color:var(--film-fg, var(--color-text, #0e1110));');
  });

  it('renders as before on version 25', () => {
    const blocks = film({ caption_look: 'headline', caption_tone: 'dark' });
    expect(render(blocks, 25)).not.toMatch(/data-caption-/);
    const styles = css(blocks, 25);
    expect(styles).not.toContain('data-caption-');
    expect(styles).toContain('[data-block="scroll_film"] { --film-length:4; position:relative; background:var(--film-bg); color:var(--film-fg, #fff); --color-text:#fff;');
  });
});
