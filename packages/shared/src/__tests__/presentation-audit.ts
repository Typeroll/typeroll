// Which presentational declarations in a core block's CSS a site can change.
//
// Used by presentation-settings.test.ts ("every presentational declaration a
// core block writes is reachable") and by the block parts guide
// (docs/plans/block-parts.md), which tells agents to run it when they declare
// parts. A declaration is reachable when its value reads a variable (a field
// or setting sets it), or when every element it styles in the block's sample
// markup is one a style reaches and a style property sets that property:
//
// - a declared part (`BlockType.parts`), through part styles;
// - the element a block's `style_id` lands on (`style_element_class`, else
//   the root);
// - the root's block margins, through `style_overrides.spacing_before/after`.
//
// Focus indicators (selectors with :focus) are not counted: they stay the
// platform's, so no style can remove them.
import { Window } from 'happy-dom';
import {
  blockOutputForVersion,
  blockPartQuery,
  blockPartsAt,
  renderBlocks,
  renderFormHtml,
  type Block,
  type BlockType,
  type Form,
  type RenderBlocksOptions,
  type RenderContext,
} from '../index.js';

/** Properties whose value is a visible opinion of the block. */
const PRESENTATIONAL = /^(?:font-size|font-weight|font-family|font-style|line-height|letter-spacing|text-transform|text-decoration(?:-line|-color|-thickness)?|text-underline-offset|color|background|background-color|border(?:-(?:top|right|bottom|left|width|style|color|radius|block|inline)(?:-(?:width|style|color))?)?|border-radius|box-shadow|opacity|gap|row-gap|column-gap|margin(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?|padding(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?)$/;
/** Values that state no opinion. */
const NEUTRAL = new Set(['0', 'inherit', 'initial', 'unset', 'currentcolor', 'transparent', 'auto']);
/** Properties a style (StyleProps) sets. */
const STYLE_SETS = /^(?:font-size|font-weight|font-family|font-style|line-height|letter-spacing|text-transform|text-decoration(?:-line)?|text-underline-offset|color|background|background-color|border(?:-(?:top|right|bottom|left|width|style|color|block|inline))?|border-radius|box-shadow|opacity|gap|row-gap|column-gap|margin(?:-(?:top|bottom|block(?:-start|-end)?))?|padding(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?)$/;
/** Root properties `style_overrides.spacing_before/after` set. */
const SPACING = /^margin(?:-(?:top|bottom|block(?:-start|-end)?))?$/;

export interface CssDeclaration {
  /** One selector of the rule (comma lists are split). */
  selector: string;
  property: string;
  value: string;
}

/** Flat declarations of a stylesheet; @media/@supports bodies are read, @keyframes skipped. */
export function cssDeclarations(css: string): CssDeclaration[] {
  const out: CssDeclaration[] = [];
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const walk = (text: string) => {
    let index = 0;
    while (index < text.length) {
      const open = text.indexOf('{', index);
      if (open < 0) break;
      const prelude = text.slice(index, open).trim();
      let depth = 1, end = open + 1;
      while (end < text.length && depth) { if (text[end] === '{') depth++; else if (text[end] === '}') depth--; end++; }
      const body = text.slice(open + 1, end - 1);
      if (prelude.startsWith('@')) { if (/^@(?:media|supports|container)\b/.test(prelude)) walk(body); }
      else {
        const selectors = splitList(prelude);
        for (const part of body.split(';')) {
          const colon = part.indexOf(':');
          if (colon < 0) continue;
          const property = part.slice(0, colon).trim().toLowerCase();
          const value = part.slice(colon + 1).trim().replace(/\s+/g, ' ');
          if (!property || !value) continue;
          for (const selector of selectors) out.push({ selector, property, value });
        }
      }
      index = end;
    }
  };
  walk(source);
  return out;
}

/** Split a selector list on top-level commas. */
function splitList(list: string): string[] {
  const out: string[] = [];
  let depth = 0, quote = '', start = 0;
  for (let i = 0; i < list.length; i++) {
    const char = list[i]!;
    if (quote) { if (char === quote) quote = ''; continue; }
    if (char === '"' || char === "'") quote = char;
    else if (char === '(' || char === '[') depth++;
    else if (char === ')' || char === ']') depth--;
    else if (char === ',' && depth === 0) { out.push(list.slice(start, i).trim().replace(/\s+/g, ' ')); start = i + 1; }
  }
  out.push(list.slice(start).trim().replace(/\s+/g, ' '));
  return out.filter(Boolean);
}

/** A selector without state: attribute filters (except the block scope), pseudo-classes and pseudo-elements removed. */
function structural(selector: string): string {
  let out = selector.replace(/\[(?:[^\]"']|"[^"]*"|'[^']*')*\]/g, match => /^\[data-block=/.test(match) ? match : '');
  // :is() and :where() stay: their arguments are the elements (core/container is `:is([data-block="container"], …)`).
  for (let previous = ''; previous !== out;) { previous = out; out = out.replace(/::?(?!(?:is|where)\()[\w-]+(?:\([^()]*\))?/g, ''); }
  return out.replace(/\s*([>+~])\s*/g, ' $1 ').replace(/(?:^|\s)[>+~](?=\s*$)/g, '').replace(/^\s*[>+~]\s*/, '').replace(/\s+/g, ' ').trim();
}

export function isLiteralPresentation({ property, value }: Pick<CssDeclaration, 'property' | 'value'>): boolean {
  if (!PRESENTATIONAL.test(property)) return false;
  if (value.includes('var(')) return false;
  const bare = value.replace(/\s*!important$/i, '').trim().toLowerCase();
  return !bare.split(/\s+/).every(token => NEUTRAL.has(token) || /^0(?:px|rem|em|%)?$/.test(token));
}

/** The key an allowlist entry uses: `selector { property: value }`. */
export const declarationKey = (d: CssDeclaration) => `${d.selector} { ${d.property}: ${d.value} }`;

export interface SampleDom {
  root: Element;
  container: Element;
}

/** The block's sample markup in a document. */
/** A form's markup comes from renderFormHtml, as on a site, not from the block type's template. */
const sampleForm = (registry: Map<string, BlockType>, renderVersion: number) => (id: string) => renderFormHtml(
  { id, name: 'Sample', steps: [{ id: 's', blocks: [{ id: 'n', type: 'form/text', data: { name: 'name', label: 'Name' } }] }] } as unknown as Form,
  { submit_url: '/submit', submit_token: null }, { registry, renderVersion });

export function sampleDom(block: Block, registry: Map<string, BlockType>, renderVersion: number): SampleDom | null {
  const window = new Window();
  const container = window.document.createElement('div');
  container.innerHTML = renderBlocks([block], { registry, renderVersion, context: PART_SAMPLE_CONTEXTS[block.type], menuSource: PART_SAMPLE_MENUS[block.type], formSource: sampleForm(registry, renderVersion) });
  const root = container.firstElementChild as unknown as Element | null;
  if (root) PART_SAMPLE_MARKUP[block.type]?.(root);
  return root ? { root, container: container as unknown as Element } : null;
}

/** Elements in the sample that a style reaches: declared parts and the style element. */
function styledElements(type: BlockType, dom: SampleDom, renderVersion: number): { parts: Set<Element>; styleElement: Element | null } {
  const parts = new Set<Element>();
  for (const part of blockPartsAt(type, renderVersion)) for (const element of dom.root.querySelectorAll(blockPartQuery(part.selector))) parts.add(element);
  const hasStyleField = type.schema.some(field => field.type === 'style' && field.name === 'style_id');
  const styleElement = !hasStyleField ? null
    : type.style_element_class ? dom.root.querySelector(`.${type.style_element_class}`) ?? null : dom.root;
  return { parts, styleElement };
}

/**
 * The block's literal presentational declarations at a render version that no
 * field, style or variable reaches.
 */
export function unreachablePresentation(type: BlockType, block: Block, registry: Map<string, BlockType>, renderVersion: number): CssDeclaration[] {
  const css = blockOutputForVersion(type, renderVersion).styles ?? '';
  const dom = sampleDom(block, registry, renderVersion);
  const styled = dom ? styledElements(type, dom, renderVersion) : { parts: new Set<Element>(), styleElement: null };
  const out: CssDeclaration[] = [];
  const seen = new Set<string>();
  for (const declaration of cssDeclarations(css)) {
    // Focus indicators stay the platform's: a style never replaces them.
    if (!isLiteralPresentation(declaration) || /:focus/.test(declaration.selector)) continue;
    let matched: Element[] = [];
    const query = structural(declaration.selector);
    if (dom && query) {
      try { matched = [...dom.container.querySelectorAll(query)]; } catch { matched = []; }
    }
    const reachable = matched.length > 0 && matched.every(element =>
      (STYLE_SETS.test(declaration.property) && (styled.parts.has(element) || element === styled.styleElement))
      || (element === dom?.root && SPACING.test(declaration.property)));
    if (reachable) continue;
    const key = declarationKey(declaration);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(declaration);
  }
  return out;
}

/**
 * Data that renders every part of a block. A block that declares parts adds
 * an entry here, so the part guards see each part element.
 */
export const PART_SAMPLES: Record<string, Record<string, unknown>> = {
  'core/prose': {
    html: '<h1>Title</h1><h2>Section</h2><h3>Topic</h3><h4>Detail</h4><p>Read <a href="/guide/">the guide</a> and run <code>npm test</code>.</p>'
      + '<ul><li>One</li></ul><ol><li>Two</li></ol><blockquote><p>Quote</p></blockquote><pre><code>npm test</code></pre>'
      + '<table><thead><tr><th>Name</th></tr></thead><tbody><tr><td>Value</td></tr></tbody></table><p><img src="/media/sample.jpg" alt=""></p>',
  },
  'core/image': { src: '/media/sample.jpg', caption_html: 'Photo: <a href="/credits/">Studio</a>' },
  'core/list': { items: [{ html: 'Read <a href="/guide/">the guide</a>' }, { html: 'Steps<ol><li>Nested</li></ol>' }] },
  'core/table': {
    caption: 'Plans',
    rows: [
      { cells: [{ html: 'Plan', header: true }, { html: 'Price', header: true }] },
      { cells: [{ html: '<a href="/basic/">Basic</a>' }, { html: '10' }] },
      { cells: [{ html: 'Pro' }, { html: '20' }] },
    ],
    source: 'Source: <a href="/prices/">price list</a>',
  },
  'core/repeater': {
    item_block: 'core/prose', layout: 'carousel', autoplay: true,
    items: [{ html: '<p>One</p>' }, { html: '<p>Two</p>' }],
  },
  'core/tabs': { headline: 'Plans', labels: [{ label: 'Monthly', icon: 'star' }, { label: 'Yearly' }, { label: 'Compare', href: '/compare/', icon: 'check' }] },
  // The links render up to version 14; from 15 the menu (PART_SAMPLE_MENUS) with its submenus.
  'core/navigation_links': { group_label: 'Explore', links: [{ label: 'Home', href: '/' }, { label: 'About', href: '/about/', icon: 'star' }], source: 'menu', menu: 'location:primary', direction: 'row' },
  'core/rich_heading': { level: 'h2', html: 'Read <a href="/guide/">the guide</a>' },
  'core/heading': { level: 'h2', eyebrow: 'Eyebrow', text: 'Heading', subtitle: 'Subtitle' },
  'core/button': { label: 'Get started', href: '/start/' },
  'core/hero': {
    eyebrow: 'Eyebrow', heading: 'Heading', subheading: '<p>Subheading</p>', image: '/media/hero.jpg',
    primary_label: 'Start', primary_url: '/start/', secondary_label: 'More', secondary_url: '/more/',
  },
  'core/pricing_plan': {
    name: 'Pro', price: '$29', period: '/month', description: 'For growing teams', badge: 'Popular', cta_href: '/start/',
    features: [{ text: 'Unlimited pages', included: true }, { text: 'Priority support', included: false }],
  },
  'core/team_member': {
    name: 'Ada Lovelace', role: 'Engineer', bio: '<p>Writes the first programs.</p>', photo: '/media/ada.jpg', link: '/team/ada/',
    socials: [{ network: 'github', url: 'https://github.com/ada' }],
  },
  'core/testimonial': {
    quote: '<p>It changed how we work.</p>', name: 'Grace Hopper', role: 'CTO', company: 'Acme',
    avatar: '/media/grace.jpg', logo: '/media/acme.svg', rating: 5,
  },
  // No image, so the placeholder (also the image part) and its icon render; the download comes from the item.
  'core/post_card': {
    title: 'Release notes', excerpt: 'What changed', date: '2026-01-01', author: 'Ada', show_author: true, href: '/notes/',
    missing_image: 'placeholder', placeholder_icon: 'image', title_icon: 'file-text', action_label: 'Read more',
    download_url_field: 'pdf',
  },
  'core/logo_item': { src: '/media/logo.svg', alt: 'Acme', link: 'https://acme.example/' },
  'core/step_card': { number: '1', icon: 'check', title: 'Sign up', text: '<p>Create an account.</p>' },
  'core/stats': { items: [{ value: '120', label: 'Customers', description: 'Across Sweden' }, { value: '98 %', label: 'Satisfied' }] },
  'core/timeline': { items: [{ date: '2019', title: 'Founded', text: '<p>We start.</p>', image: '/media/t.jpg', image_alt: 'Office' }, { date: '2024', title: 'Grown', text: '<p>Ten people.</p>' }] },
  'core/audio': { src: '/media/episode.mp3', title: 'Episode 1', description: '<p>About us.</p>', cover: '/media/cover.jpg', transcript_url: '/transcript/' },
  'core/before_after': { before_image: '/media/before.jpg', after_image: '/media/after.jpg' },
  'core/share_buttons': { label: 'Share this' },
  'core/announcement_bar': { text: '<p>Open on Saturdays</p>', link_url: '/hours/' },
  'core/scroll_steps': { items: [{ title: 'One', text: '<p>First.</p>', image: '/media/1.jpg' }, { title: 'Two', text: '<p>Second.</p>', image: '/media/2.jpg' }] },
  'core/site_field': { field: 'opening_hours', label: 'Opening hours' },
  'core/svg_animation': { svg: '<svg viewBox="0 0 100 60" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 50 L50 10 L90 50 Z"/></svg>', caption: 'A roof' },
  'core/scroll_film': { frames_pattern: '/media/film/{nnn}.webp', frame_count: 3, captions: [{ text: '<p>Caption</p>', start: 0, end: 50 }] },
  'core/media_card': { image: '/media/card.jpg', eyebrow: 'Eyebrow', heading: 'Heading', text: '<p>Text</p>', button_label: 'Start', button_url: '/start/', secondary_label: 'More', secondary_url: '/more/' },
  'core/feature_row': {
    eyebrow: 'Eyebrow', heading: 'Heading', text: '<p>Text</p>', image: '/media/feature.jpg',
    primary_label: 'Start', primary_url: '/start/', secondary_label: 'More', secondary_url: '/more/',
  },
  // The separate link renders when the card itself is not the link.
  'core/icon_box': { icon: 'star', heading: 'Heading', text: '<p>Text</p>', link: '/more/', link_label: 'Learn more' },
  'form/radio_group': { choices: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
  'form/checkbox_group': { choices: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
  'form/help': { body: '<p>See <a href="/help/">the guide</a></p>' },
  'core/field_list': { title: 'Facts', fields: [{ field: 'city' }, { field: 'website' }, { field: 'tags' }] },
  'core/navigation_form': { destination: '/quote/', button_icon: '→', fields: [{ name: 'address', label: 'Address' }] },
  // The image renders beside the text (image_position left or right) from render version 16.
  'core/cta': {
    eyebrow: 'Eyebrow', heading: 'Heading', subheading: '<p>Subheading</p>', background_image: '/media/cta.jpg',
    primary_label: 'Start', primary_url: '/start/', secondary_label: 'More', secondary_url: '/more/',
  },
  // A file plays in <video>; PART_SAMPLE_MARKUP adds the embed player.
  'core/video': { source: 'youtube', video_url: 'https://youtu.be/dQw4w9WgXcQ', click_to_load: true, caption: 'Caption' },
  'core/icon': { icon: 'star', link: '/more/' },
  // Without a page, the link to / is the current page's.
  'core/navigation': { links: [{ label: 'Home', href: '/' }, { label: 'About', href: '/about/' }] },
  'core/accordion': {
    items: [{ title: 'Question', content: '<p>Answer</p>' }, { title: 'Another question', content: '<p>Another answer</p>' }],
  },
};

/** Render context a block's sample needs besides its data (repeater item data, a field list's Page fields, template page and site values). */
/** Site menus for samples that show one (render version 15). */
export const PART_SAMPLE_MENUS: Record<string, RenderBlocksOptions['menuSource']> = {
  'core/navigation_links': {
    pages: () => [],
    menus: [{ id: 'main', name: 'Main', locations: ['primary'], items: [
      { id: 'home', type: 'url', href: '/', label: 'Home' },
      { id: 'about', type: 'url', href: '/about/', label: 'About', icon: 'star', children: [
        { id: 'team', type: 'url', href: '/about/team/', label: 'Team', description: 'Who we are' },
      ] },
      { id: 'work', type: 'heading', label: 'Work', children: [
        { id: 'homes', type: 'heading', label: 'Homes', children: [{ id: 'villa', type: 'url', href: '/work/villa/', label: 'Villa' }] },
        { id: 'public', type: 'url', href: '/work/public/', label: 'Public', children: [{ id: 'school', type: 'url', href: '/work/school/', label: 'School' }] },
      ] },
    ] }],
  },
};

export const PART_SAMPLE_CONTEXTS: Record<string, RenderContext> = {
  'core/post_card': { item: { pdf: '/media/notes.pdf' } },
  'core/field_list': {
    content_type: { fields: [
      { name: 'city', type: 'text', label: 'City' },
      { name: 'website', type: 'url', label: 'Website' },
      { name: 'tags', type: 'multiselect', label: 'Tags', options: ['a', 'b'] },
    ] },
    page: { fields: { city: 'Stockholm', website: 'https://example.com/', tags: ['a', 'b'] } },
  },
  // The table of contents lists the page's headings.
  'core/table_of_contents': { page: { body: '<h2>One</h2><h3>Two</h3><h2>Three</h2>' } },
  // Template blocks read the page and the site.
  'template/page_date': { page: { date_published: '2026-01-02' } },
  'template/page_author': { page: { author: { name: 'Ada Lovelace', avatar: '/media/ada.jpg' } } },
  'template/page_breadcrumbs': { page: { breadcrumbs: [{ label: 'Blog', href: '/blog/' }, { label: 'Post', current: true }] } },
  'template/site_logo': { site: { name: 'Acme', logo: '/media/logo.svg' } },
  'template/page_featured_image': { page: { title: 'About', og_image: '/media/hero.jpg' } },
  // A site field with opening hours shows the week.
  // Exceptions with a note around today, so the week shows a day with other hours whatever the date.
  'core/site_field': { site: { fields: { opening_hours: { note: 'Lunch closed 12–13', days: [{ day: 'monday', opens: '09:00', closes: '17:00', note: 'Lunch closed' }],
    exceptions: [-1, 0, 1].map(offset => ({ date: new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10), closed: true, note: 'Holiday' })) } } } },
};

/**
 * Markup no data renders on the server, added to a block's sample so the
 * guards see those parts too: what the block's script writes in the browser,
 * or what another option renders instead.
 */
export const PART_SAMPLE_MARKUP: Record<string, (root: Element) => void> = {
  // The script marks the link of the heading in view.
  'core/table_of_contents': root => root.querySelector('a')?.setAttribute('aria-current', 'location'),
  // The script mounts Pagefind's search UI, or the note where the index cannot load (the editor preview).
  'core/search': root => root.querySelector('.block-search-mount')?.insertAdjacentHTML('beforeend', '<p class="block-search-note">Search is available on the published site.</p><input class="block-search-preview" type="search" placeholder="Search…" disabled>'
    + '<div class="pagefind-ui"><form class="pagefind-ui__form" role="search"><input class="pagefind-ui__search-input" type="text" placeholder="Search…"><button class="pagefind-ui__search-clear">Clear</button>'
    + '<div class="pagefind-ui__drawer"><div class="pagefind-ui__results-area"><p class="pagefind-ui__message">1 result for guide</p><ol class="pagefind-ui__results"><li class="pagefind-ui__result"><div class="pagefind-ui__result-inner">'
    + '<p class="pagefind-ui__result-title"><a class="pagefind-ui__result-link" href="/guide/">Guide</a></p><p class="pagefind-ui__result-excerpt">The <mark>guide</mark></p></div></li></ol>'
    + '<button type="button" class="pagefind-ui__button">Load more results</button></div></div></form></div>'),
  // The script adds a pause and play button to a looping drawing.
  'core/svg_animation': root => root.querySelector('.block-svg-stage')?.insertAdjacentHTML('beforeend', '<button type="button" class="block-svg-toggle" aria-label="Pause">❚❚</button>'),
  // The sample plays a file (<video>); YouTube and Vimeo play in an iframe.
  'core/video': root => { if (!root.querySelector('video')) root.insertAdjacentHTML('beforeend', '<video src="/media/sample.mp4"></video>'); if (!root.querySelector('iframe')) root.insertAdjacentHTML('beforeend', '<iframe src="https://www.youtube-nocookie.com/embed/sample" title="Video"></iframe>'); },
};


/** A sample block: field defaults, required fields filled in, then PART_SAMPLES. */
export function partSampleBlock(type: BlockType): Block {
  const data: Record<string, unknown> = {};
  for (const field of type.schema) {
    if (field.default !== undefined) data[field.name] = field.default;
    else if (field.required) data[field.name] = field.type === 'richtext' ? '<p>Sample <a href="/link/">link</a></p>' : field.type === 'url' ? '/sample/' : field.type === 'image' ? '/media/sample.jpg' : `Sample ${field.name}`;
  }
  Object.assign(data, PART_SAMPLES[type.id] ?? {});
  const block: Block = { id: 'sample', type: type.id, data };
  if (type.container === true) block.children = [{ id: 'sample-child', type: 'core/prose', data: { html: '<p>Child</p>' } }];
  if (type.container === 'slots') block.slots = Array.from({ length: type.slot_count ?? type.slot_labels?.length ?? 2 }, (_, index) => [{ id: `sample-slot-${index}`, type: 'core/prose', data: { html: '<p>Slot</p>' } }]);
  return block;
}
