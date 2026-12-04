import { describe, it, expect, beforeEach } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { Site, SiteVersion } from '@typeroll/shared';

// Tool-level tests for the chat surface. These exercise runTool() against the
// fixtures datastore — no Anthropic client needed.

const ORG = 'testorg';
const SITE = 'mysite';

interface Setup {
  ctx: import('../../lib/anthropic').ToolContext;
  runTool: typeof import('../../lib/anthropic').runTool;
}

async function setup(): Promise<Setup> {
  makeTmpFixtures();
  await resetDatastore();
  const { getStore } = await import('../../lib/datastore');
  const { runTool } = await import('../../lib/anthropic');
  const store = getStore();
  await store.setDoc(paths.site(ORG, SITE), {
    name: 'My Site',
    created_at: new Date().toISOString(),
  });
  await store.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), {
    name: 'Main',
    kind: 'main',
    created_at: new Date().toISOString(),
    robots_blocked: false,
  } satisfies Partial<SiteVersion>);
  const ctx: import('../../lib/anthropic').ToolContext = {
    orgId: ORG,
    siteId: SITE,
    versionId: MAIN_VERSION_ID,
    site: { id: SITE, name: 'My Site' } as Site,
    version: null,
    portalOrigin: 'http://localhost:4321',
    permission: 'admin',
  };
  return { ctx, runTool };
}

async function seedPage(id: string, html: string): Promise<void> {
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(`${paths.pages(ORG, SITE, MAIN_VERSION_ID)}/${id}`, {
    title: id,
    slug: id,
    content_mode: 'html',
    status: 'published',
    html_content: html,
  });
}

describe('find_pages_using_block', () => {
  beforeEach(async () => {
    await resetDatastore();
  });

  it('returns only the pages that include the named block', async () => {
    const { ctx, runTool } = await setup();
    await seedPage('home', '<section>hi</section><x-include name="cta" />');
    await seedPage('about', '<p>about</p>');
    await seedPage('pricing', '<x-include name="cta"></x-include>');

    const out = await runTool('find_pages_using_block', { partial_id: 'cta' }, ctx);
    const r = out.result as { partial_id: string; auto_injected: boolean; pages: Array<{ page_id: string }> };

    expect(r.partial_id).toBe('cta');
    expect(r.auto_injected).toBe(false);
    expect(r.pages.map((p) => p.page_id).sort()).toEqual(['home', 'pricing']);
  });

  it('does not match when the name attribute differs', async () => {
    const { ctx, runTool } = await setup();
    await seedPage('home', '<x-include name="newsletter" />');
    await seedPage('about', '<x-include name="cta-2" />');

    const out = await runTool('find_pages_using_block', { partial_id: 'cta' }, ctx);
    const r = out.result as { pages: unknown[] };
    expect(r.pages).toEqual([]);
  });

  it('treats header/footer as auto-injected and returns all pages', async () => {
    const { ctx, runTool } = await setup();
    await seedPage('home', '<h1>hello</h1>');
    await seedPage('about', '<p>about</p>');

    const out = await runTool('find_pages_using_block', { partial_id: 'header' }, ctx);
    const r = out.result as { auto_injected: boolean; pages: Array<{ page_id: string }> };
    expect(r.auto_injected).toBe(true);
    expect(r.pages.map((p) => p.page_id).sort()).toEqual(['about', 'home']);
  });

  it('rejects an empty partial_id', async () => {
    const { ctx, runTool } = await setup();
    const out = await runTool('find_pages_using_block', { partial_id: '' }, ctx);
    expect((out.result as { error?: string }).error).toBeTruthy();
  });

  it('escapes regex metachars in the partial id (no false matches)', async () => {
    const { ctx, runTool } = await setup();
    await seedPage('home', '<x-include name="cta-x" />');

    // ".*" as a partial id would otherwise become a wildcard.
    const out = await runTool('find_pages_using_block', { partial_id: '.*' }, ctx);
    const r = out.result as { pages: unknown[] };
    expect(r.pages).toEqual([]);
  });
});

describe('list_blocks_with_usage', () => {
  beforeEach(async () => {
    await resetDatastore();
  });

  it('counts pages per block and flags header/footer as auto-injected', async () => {
    const { ctx, runTool } = await setup();
    const { getStore } = await import('../../lib/datastore');
    const store = getStore();
    // Two pages, one with a cta include.
    await store.setDoc(`${paths.pages(ORG, SITE, MAIN_VERSION_ID)}/home`, {
      title: 'Home', slug: 'home', content_mode: 'html', status: 'published',
      html_content: '<x-include name="cta" />',
    });
    await store.setDoc(`${paths.pages(ORG, SITE, MAIN_VERSION_ID)}/about`, {
      title: 'About', slug: 'about', content_mode: 'html', status: 'published',
      html_content: '<p>about</p>',
    });
    // A header, a footer, and a free block.
    await store.setDoc(`${paths.partials(ORG, SITE, MAIN_VERSION_ID)}/header`, {
      name: 'Header', kind: 'header', status: 'published', html_content: '<nav></nav>',
    });
    await store.setDoc(`${paths.partials(ORG, SITE, MAIN_VERSION_ID)}/footer`, {
      name: 'Footer', kind: 'footer', status: 'published', html_content: '<footer></footer>',
    });
    await store.setDoc(`${paths.partials(ORG, SITE, MAIN_VERSION_ID)}/cta`, {
      name: 'CTA', kind: 'free', status: 'published', html_content: '<div>cta</div>',
    });

    const out = await runTool('list_blocks_with_usage', {}, ctx);
    const r = out.result as Array<{ id: string; auto_injected: boolean; used_on_pages: number }>;
    const byId = Object.fromEntries(r.map((x) => [x.id, x]));
    expect(byId.header).toMatchObject({ auto_injected: true, used_on_pages: 2 });
    expect(byId.footer).toMatchObject({ auto_injected: true, used_on_pages: 2 });
    expect(byId.cta).toMatchObject({ auto_injected: false, used_on_pages: 1, used_in_templates: 0, used_in_global_blocks: 0 });
  });

  it('counts template and global block references, and find_pages_using_block lists them', async () => {
    const { ctx, runTool } = await setup();
    const { getStore } = await import('../../lib/datastore');
    const store = getStore();
    const reference = { id: 'r', type: 'core/global_block', data: { global_block_id: 'cta' } };
    await store.setDoc(`${paths.partials(ORG, SITE, MAIN_VERSION_ID)}/cta`, { name: 'CTA', kind: 'free', status: 'published', content_mode: 'blocks', blocks: [] });
    await store.setDoc(`${paths.partials(ORG, SITE, MAIN_VERSION_ID)}/footer`, { name: 'Footer', kind: 'footer', status: 'published', content_mode: 'blocks', blocks: [reference] });
    await store.setDoc(`${paths.pageTemplates(ORG, SITE, MAIN_VERSION_ID)}/landing`, { name: 'landing', label: 'Landing', status: 'published', created_at: new Date().toISOString(), blocks: [reference] });

    const list = (await runTool('list_blocks_with_usage', {}, ctx)).result as Array<{ id: string; used_in_templates: number; used_in_global_blocks: number }>;
    expect(list.find(x => x.id === 'cta')).toMatchObject({ used_on_pages: 0, used_in_templates: 1, used_in_global_blocks: 1 });
    const found = (await runTool('find_pages_using_block', { partial_id: 'cta' }, ctx)).result;
    expect(found).toMatchObject({ pages: [], templates: [{ template_id: 'landing', label: 'Landing' }], global_blocks: [{ partial_id: 'footer', kind: 'footer' }] });
  });
});


describe('buildChatSystemPrompt active page context', () => {
  it('omits the current-page block when no active page is set', async () => {
    const { buildChatSystemPrompt } = await import('../../lib/anthropic');
    const prompt = buildChatSystemPrompt('My Site', null, null);
    expect(prompt).not.toContain('The customer is currently editing');
  });

  it('renders the active page in the prompt when provided', async () => {
    const { buildChatSystemPrompt } = await import('../../lib/anthropic');
    const prompt = buildChatSystemPrompt('My Site', null, {
      id: 'about',
      title: 'About Us',
      slug: 'about',
    });
    expect(prompt).toContain('"About Us"');
    expect(prompt).toContain('id: `about`');
    expect(prompt).toContain('slug: `/about`');
    // The default scoping rule still applies; the active page just resolves
    // ambiguity, it doesn't remove the rule itself.
    expect(prompt).toContain('Scope: default to the page in front of the user');
  });
});

describe('playbook covers site-wide changes', () => {
  it('mentions the site-wide change recipe', async () => {
    const { PLAYBOOK_STARTER } = await import('../../lib/playbook');
    expect(PLAYBOOK_STARTER).toContain('site-wide change');
    expect(PLAYBOOK_STARTER).toContain('list_partials');
    expect(PLAYBOOK_STARTER).toContain('find_pages_using_block');
    expect(PLAYBOOK_STARTER).toContain('<x-include');
  });

  it('mentions the opportunistic-extraction pattern', async () => {
    const { PLAYBOOK_STARTER } = await import('../../lib/playbook');
    expect(PLAYBOOK_STARTER).toContain('Opportunistic extraction');
    expect(PLAYBOOK_STARTER).toContain('list_blocks_with_usage');
  });
});

describe('structured-data tools (shared with MCP)', () => {
  beforeEach(async () => { await resetDatastore(); });

  async function draftJsonLd(ctx: Setup['ctx'], id: string): Promise<unknown> {
    const { readWorkingCopy } = await import('../../lib/working-copy');
    const wc = await readWorkingCopy(ctx, { kind: 'page', id });
    return JSON.parse(String((wc?.fields as { json_ld?: string } | undefined)?.json_ld));
  }

  it('use the shared input schema and builder, keeping other JSON-LD on the page', async () => {
    const { ctx, runTool } = await setup();
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(`${paths.pages(ORG, SITE, MAIN_VERSION_ID)}/faq`, {
      title: 'FAQ', slug: 'faq', content_mode: 'html', status: 'published', html_content: '<h1>FAQ</h1>',
      json_ld: JSON.stringify({ '@context': 'https://schema.org', '@type': 'LocalBusiness', name: 'Acme' }),
    });

    const out = await runTool('add_faq_schema', { page_id: 'faq', items: [{ question: 'Open on Sundays?', answer: 'No.' }] }, ctx);
    expect(out.result).toMatchObject({ ok: true, schema_type: 'FAQPage', kept_other_nodes: 1, draft: true });
    expect(out.action?.description).toContain('FAQ schema (1 Q&A)');
    expect(await draftJsonLd(ctx, 'faq')).toEqual({
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'LocalBusiness', name: 'Acme' },
        { '@type': 'FAQPage', mainEntity: [{ '@type': 'Question', name: 'Open on Sundays?', acceptedAnswer: { '@type': 'Answer', text: 'No.' } }] },
      ],
    });

    // A second run merges into the draft and replaces the FAQ, not the business.
    await runTool('add_faq_schema', { page_id: 'faq', items: [{ question: 'Parking?', answer: 'Yes.' }] }, ctx);
    const graph = (await draftJsonLd(ctx, 'faq') as { '@graph': Array<{ '@type': string; mainEntity?: Array<{ name: string }> }> })['@graph'];
    expect(graph.map((n) => n['@type'])).toEqual(['LocalBusiness', 'FAQPage']);
    expect(graph[1]!.mainEntity![0]!.name).toBe('Parking?');
  });

  it('return the validation issues instead of writing invalid JSON-LD', async () => {
    const { ctx, runTool } = await setup();
    await seedPage('concert', '<h1>Concert</h1>');
    const out = await runTool('add_event_schema', { page_id: 'concert', name: 'Concert', start_date: '2026-06-12', offers_price: '100' }, ctx);
    expect(out.result).toMatchObject({ issues: ['offers_currency: Required with offers_price.'] });
    const { readWorkingCopy } = await import('../../lib/working-copy');
    expect(await readWorkingCopy(ctx, { kind: 'page', id: 'concert' })).toBeNull();
  });

  it('advertise the same input schema as the MCP tools', async () => {
    const { structuredDataInputSchema } = await import('@typeroll/mcp-server/structured-data');
    const { chatToolInputSchema } = await import('../../lib/anthropic');
    for (const kind of ['faq', 'recipe', 'event'] as const) {
      expect(chatToolInputSchema(`add_${kind}_schema`)).toEqual(structuredDataInputSchema(kind));
    }
  });
});

describe('read_design_notes', () => {
  it('serves the MCP tr-starter-design skill without its frontmatter', async () => {
    const { ctx, runTool } = await setup();
    const out = await runTool('read_design_notes', {}, ctx);
    const text = JSON.stringify(out.result);
    expect(text).toContain('# Starter design system');
    expect(text).toContain('--container-medium');
    expect(text).not.toContain('name: tr-starter-design');
  });
});

describe('create_page slug validation (regression — docs/page-slug-audit.md)', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('rejects a slug containing a slash without writing the doc', async () => {
    const { ctx, runTool } = await setup();
    const out = await runTool(
      'create_page',
      { title: 'My Post', slug: 'blog/my-post', html_content: '<p>hi</p>' },
      ctx,
    );
    // runTool returns { result: ... } where result is the tool's own
    // shape — for the create_page error path that's { error: '...' }.
    const r = out.result as Record<string, unknown>;
    expect(r.error).toBeTruthy();
    expect(String(r.error)).toMatch(/slash/i);
    expect(String(r.error)).toMatch(/collection|route_template|`path`|path field/i);

    // No doc must have been created under the broken path. Both the legit
    // sub-collection shape (`pages/blog/my-post`) and the literal slash-id
    // shape would be visible in vstore.pages, so an empty list is the
    // only valid outcome.
    const { vstore } = await import('../../lib/version-store');
    const pages = await vstore.pages(ORG, SITE, MAIN_VERSION_ID);
    expect(pages.length).toBe(0);
  });

  it('strips leading/trailing slashes and accepts the result', async () => {
    const { ctx, runTool } = await setup();
    const out = await runTool(
      'create_page',
      { title: 'About', slug: '/about/', html_content: '<p>hi</p>' },
      ctx,
    );
    // Leading/trailing slashes get normalised away, only internal slashes
    // are the gate.
    const r = out.result as Record<string, unknown>;
    expect(r.error).toBeFalsy();
    expect((r.page as Record<string, unknown>).slug).toBe('about');
  });

  it('refuses a taken explicit slug and numbers only a title-derived one', async () => {
    const { ctx, runTool } = await setup();
    await seedPage('tack', '<p>Tack</p>');
    const explicit = (await runTool('create_page', { title: 'Tack', slug: 'tack' }, ctx)).result as Record<string, unknown>;
    expect(explicit).toMatchObject({ code: 'slug_in_use', details: { page_id: 'tack', path: '/tack' } });
    const derived = (await runTool('create_page', { title: 'Tack' }, ctx)).result as Record<string, unknown>;
    expect((derived.page as Record<string, unknown>).slug).toBe('tack-2');
    expect(derived.warnings).toEqual([expect.objectContaining({ code: 'slug_adjusted', requested: 'tack', conflicting_page_id: 'tack' })]);
  });
});

// BlockType authoring via chat tools. These tools must (a) write to the
// per-site block_types collection, (b) stamp origin='ai', (c) NEVER
// persist a `script` field even if the model includes one in the input,
// (d) leave core blocks read-only.

describe('create_block_type', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('creates a block type with origin=ai stamped automatically', async () => {
    const { ctx, runTool } = await setup();
    const out = await runTool(
      'create_block_type',
      {
        name: 'fancy_card',
        label: 'Fancy Card',
        category: 'content',
        container: false,
        schema: [
          { name: 'heading', type: 'text', label: 'Heading' },
          { name: 'body', type: 'richtext', label: 'Body' },
        ],
        template: '<article data-block="fancy_card"><h2>{{heading}}</h2>{{{body}}}</article>',
        styles: ':scope{padding:1rem}',
      },
      ctx,
    );
    const r = out.result as { ok: boolean; block_type: import('@typeroll/shared').BlockType };
    expect(r.ok).toBe(true);
    expect(r.block_type.id).toBe('fancy_card');
    expect(r.block_type.origin).toBe('ai');
    expect(r.block_type.css_scope).toBe('block');
    expect(r.block_type.schema).toHaveLength(2);

    // Verify it's in the datastore at the expected path
    const { getStore } = await import('../../lib/datastore');
    const doc = await getStore().getDoc(
      `${paths.blockTypes(ORG, SITE, MAIN_VERSION_ID)}/fancy_card`,
    );
    expect(doc).toBeTruthy();
  });

  it('persists a block type script only when the site allows AI block scripts', async () => {
    const { ctx, runTool } = await setup();
    const definition = (name: string) => ({ name, label: 'Scripted', schema: [], template: `<div data-block="${name}">hi</div>`, script: 'console.log(1)' }) as Record<string, unknown>;
    const { getStore } = await import('../../lib/datastore');
    const stored = (name: string) => getStore().getDoc<import('@typeroll/shared').BlockType>(`${paths.blockTypes(ORG, SITE, MAIN_VERSION_ID)}/${name}`);

    const blocked = (await runTool('create_block_type', definition('blocked_block'), ctx)).result as { warnings: string[] };
    expect(blocked.warnings[0]).toMatch(/script/i);
    expect((await stored('blocked_block'))?.script).toBeUndefined();

    await runTool('create_block_type', definition('allowed_block'), { ...ctx, site: { ...ctx.site, ai_scripts_enabled: true } as typeof ctx.site });
    expect((await stored('allowed_block'))?.script).toBe('console.log(1)');
  });

  it('validates with the shared validator and reports every problem with a path', async () => {
    const { ctx, runTool } = await setup();
    const out = await runTool('create_block_type', {
      name: 'Bad Name With Spaces', label: 'X', schema: [{ name: 'a', type: 'warp', label: 'A' }], template: '<p>{{b}}</p>',
    }, ctx);
    const r = out.result as { error?: string; problems: Array<{ path: string }> };
    expect(r.error).toMatch(/name/i);
    expect(r.problems.map(p => p.path)).toEqual(expect.arrayContaining(['/name', '/schema/0/type']));
  });

  it('rejects duplicate ids', async () => {
    const { ctx, runTool } = await setup();
    const body = { name: 'dup', label: 'Dup', schema: [], template: '<p>dup</p>' };
    await runTool('create_block_type', body, ctx);
    const out = await runTool('create_block_type', body, ctx);
    const r = out.result as { error?: string };
    expect(r.error).toMatch(/exist/i);
  });

  it('needs admin permission on the site', async () => {
    const { ctx, runTool } = await setup();
    const out = await runTool('create_block_type', { name: 'x', label: 'X', schema: [], template: '<p>x</p>' }, { ...ctx, permission: 'write' });
    expect((out.result as { error?: string }).error).toMatch(/admin/);
  });

  it('creates through the version chain, so a type deleted on a branch can be created again', async () => {
    const { ctx, runTool } = await setup();
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(paths.version(ORG, SITE, 'spring'), { name: 'Spring', kind: 'branch', base_version_id: MAIN_VERSION_ID, created_at: '', robots_blocked: true });
    const branch = { ...ctx, versionId: 'spring' };
    const body = { name: 'promo', label: 'Promo', schema: [], template: '<p>promo</p>' };
    await runTool('create_block_type', body, ctx);
    expect((await runTool('delete_block_type', { id: 'promo' }, branch)).result).toMatchObject({ ok: true });
    expect((await runTool('read_block_type', { id: 'promo' }, branch)).result).toMatchObject({ error: expect.stringMatching(/not found/) });
    expect((await runTool('create_block_type', { ...body, label: 'Promo 2' }, branch)).result).toMatchObject({ ok: true });
    expect((await runTool('read_block_type', { id: 'promo' }, branch)).result).toMatchObject({ label: 'Promo 2' });
    const list = (await runTool('list_block_types', {}, branch)).result as Array<{ id: string }>;
    expect(list.filter(type => type.id === 'promo')).toHaveLength(1);
  });
});

describe('update_block_type', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('updates whitelisted fields and shallow-merges into the existing doc', async () => {
    const { ctx, runTool } = await setup();
    await runTool('create_block_type', {
      name: 'note',
      label: 'Note',
      template: '<p data-block="note">{{text}}</p>',
      schema: [{ name: 'text', type: 'text', label: 'Text' }],
    }, ctx);

    const out = await runTool('update_block_type', {
      id: 'note',
      label: 'Renamed Note',
      template: '<aside data-block="note">{{text}}</aside>',
    }, ctx);
    const r = out.result as { block_type: import('@typeroll/shared').BlockType };
    expect(r.block_type.label).toBe('Renamed Note');
    expect(r.block_type.template).toContain('<aside');
    // Schema preserved (wasn't in the patch)
    expect(r.block_type.schema).toHaveLength(1);
    expect(r.block_type.origin).toBe('ai');           // origin not overwritten
  });

  it('reads a type inherited from main on a branch', async () => {
    const { ctx, runTool } = await setup();
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(paths.version(ORG, SITE, 'spring'), { name: 'Spring', kind: 'branch', base_version_id: MAIN_VERSION_ID, created_at: '', robots_blocked: true });
    await runTool('create_block_type', { name: 'note', label: 'Note', schema: [], template: '<p>n</p>' }, ctx);
    const out = await runTool('update_block_type', { id: 'note', label: 'On the branch' }, { ...ctx, versionId: 'spring' });
    expect((out.result as { ok?: boolean }).ok).toBe(true);
    expect(await getStore().getDoc(`${paths.blockTypes(ORG, SITE, 'spring')}/note`)).toMatchObject({ label: 'On the branch' });
    expect(await getStore().getDoc(`${paths.blockTypes(ORG, SITE, MAIN_VERSION_ID)}/note`)).toMatchObject({ label: 'Note' });
  });

  it('refuses to edit core blocks', async () => {
    const { ctx, runTool } = await setup();
    const out = await runTool('update_block_type', {
      id: 'core/heading',
      label: 'Hax',
    }, ctx);
    const r = out.result as { error?: string };
    expect(r.error).toMatch(/core/i);
  });

  it('does NOT update the script field even if sent', async () => {
    const { ctx, runTool } = await setup();
    await runTool('create_block_type', {
      name: 'note',
      label: 'Note',
      schema: [],
      template: '<p data-block="note">note</p>',
    }, ctx);
    const out = await runTool('update_block_type', {
      id: 'note',
      label: 'New Label',
      script: 'alert(1)',
    } as Record<string, unknown>, ctx);
    expect((out.result as { warnings: string[] }).warnings[0]).toMatch(/script/i);
    const { getStore } = await import('../../lib/datastore');
    const doc = await getStore().getDoc<import('@typeroll/shared').BlockType>(
      `${paths.blockTypes(ORG, SITE, MAIN_VERSION_ID)}/note`,
    );
    expect(doc?.label).toBe('New Label');
    expect(doc?.script).toBeUndefined();
  });

  it('returns error when type is missing', async () => {
    const { ctx, runTool } = await setup();
    const out = await runTool('update_block_type', { id: 'nope', label: 'x' }, ctx);
    const r = out.result as { error?: string };
    expect(r.error).toMatch(/not found/i);
  });
});

describe('delete_block_type', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('removes a custom block type', async () => {
    const { ctx, runTool } = await setup();
    await runTool('create_block_type', { name: 'tmp', label: 'Tmp', schema: [], template: '<div data-block="tmp"></div>' }, ctx);
    const out = await runTool('delete_block_type', { id: 'tmp' }, ctx);
    const r = out.result as { ok?: boolean };
    expect(r.ok).toBe(true);

    const { getStore } = await import('../../lib/datastore');
    const doc = await getStore().getDoc(
      `${paths.blockTypes(ORG, SITE, MAIN_VERSION_ID)}/tmp`,
    );
    expect(doc).toBeNull();
  });

  it('refuses a type a page uses and says where', async () => {
    const { ctx, runTool } = await setup();
    await runTool('create_block_type', { name: 'tmp', label: 'Tmp', schema: [], template: '<div></div>' }, ctx);
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(`${paths.pages(ORG, SITE, MAIN_VERSION_ID)}/home`, {
      title: 'Home', slug: 'home', status: 'published', content_mode: 'blocks', blocks: [{ id: 'a', type: 'tmp', data: {} }],
    });
    const out = await runTool('delete_block_type', { id: 'tmp' }, ctx);
    const r = out.result as { error?: string; usage?: { pages: Array<{ page_id: string }> } };
    expect(r.error).toMatch(/in use/);
    expect(r.usage?.pages.map(p => p.page_id)).toEqual(['home']);
  });

  it('refuses to delete core blocks', async () => {
    const { ctx, runTool } = await setup();
    const out = await runTool('delete_block_type', { id: 'core/heading' }, ctx);
    const r = out.result as { error?: string };
    expect(r.error).toMatch(/core/i);
  });

  it('returns error when type is missing', async () => {
    const { ctx, runTool } = await setup();
    const out = await runTool('delete_block_type', { id: 'ghost' }, ctx);
    const r = out.result as { error?: string };
    expect(r.error).toMatch(/not found/i);
  });
});

// Block-instance tools now accept `target: { kind, id }` for partials and
// templates in addition to the legacy `page_id` shorthand. These tests
// exercise the new dispatcher.

describe('block instance tools — partial target', () => {
  beforeEach(async () => { await resetDatastore(); });

  async function seedPartial(id: string, blocks: import('@typeroll/shared').Block[] = []): Promise<void> {
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(
      `${paths.partials(ORG, SITE, MAIN_VERSION_ID)}/${id}`,
      {
        id, name: id, kind: id === 'header' || id === 'footer' ? id : 'free',
        content_mode: 'blocks', blocks, status: 'published',
      } as Record<string, unknown>,
    );
  }

  it('add_block can insert into the header partial', async () => {
    const { ctx, runTool } = await setup();
    await seedPartial('header', []);

    const out = await runTool('add_block', {
      target: { kind: 'partial', id: 'header' },
      block: { type: 'core/heading', data: { text: 'Site nav', level: 'h1', size: 'auto', align: 'left', eyebrow: '' } },
    }, ctx);
    const r = out.result as { ok?: boolean; added_id?: string };
    expect(r.ok).toBe(true);
    expect(r.added_id).toBeTruthy();

    // Buffer model: the mutation lands in the partial's WORKING COPY; the
    // saved partial is untouched until an explicit save/commit.
    const { getStore } = await import('../../lib/datastore');
    const saved = await getStore().getDoc<import('@typeroll/shared').Partial>(
      `${paths.partials(ORG, SITE, MAIN_VERSION_ID)}/header`,
    );
    expect(saved?.blocks ?? []).toHaveLength(0);

    const { readWorkingCopy, commitWorkingCopy } = await import('../../lib/working-copy');
    const CTX = { orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID };
    const wc = await readWorkingCopy(CTX, { kind: 'partial', id: 'header' });
    expect((wc?.fields.blocks as unknown[]).length).toBe(1);

    await commitWorkingCopy(CTX, { kind: 'partial', id: 'header' }, 'test');
    const partial = await getStore().getDoc<import('@typeroll/shared').Partial>(
      `${paths.partials(ORG, SITE, MAIN_VERSION_ID)}/header`,
    );
    expect(partial?.blocks).toHaveLength(1);
    expect(partial?.blocks?.[0].type).toBe('core/heading');
  });

  it('get_page_blocks reads the partial tree', async () => {
    const { ctx, runTool } = await setup();
    await seedPartial('footer', [
      { id: 'b1', type: 'core/prose', data: { html: '<p>© 2026</p>' } },
    ]);

    const out = await runTool('get_page_blocks', {
      target: { kind: 'partial', id: 'footer' },
    }, ctx);
    const r = out.result as { content_mode: string; blocks: import('@typeroll/shared').Block[] };
    expect(r.content_mode).toBe('blocks');
    expect(r.blocks).toHaveLength(1);
    expect(r.blocks[0].id).toBe('b1');
  });

  it('rejects html-mode partials', async () => {
    const { ctx, runTool } = await setup();
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(
      `${paths.partials(ORG, SITE, MAIN_VERSION_ID)}/legacy`,
      {
        id: 'legacy', name: 'legacy', kind: 'free',
        content_mode: 'html', html_content: '<p>raw</p>', status: 'published',
      } as Record<string, unknown>,
    );

    const out = await runTool('add_block', {
      target: { kind: 'partial', id: 'legacy' },
      block: { type: 'core/heading', data: {} },
    }, ctx);
    const r = out.result as { error?: string };
    expect(r.error).toMatch(/html-mode/i);
  });

  it('update_block + duplicate_block round-trip in a partial', async () => {
    const { ctx, runTool } = await setup();
    await seedPartial('cta-bar', [
      { id: 'card1', type: 'core/heading', data: { text: 'Original', level: 'h2', size: 'auto', align: 'left', eyebrow: '' } },
    ]);

    // Duplicate
    const dup = await runTool('duplicate_block', {
      target: { kind: 'partial', id: 'cta-bar' },
      block_id: 'card1',
    }, ctx);
    const dupId = (dup.result as { duplicate_id?: string }).duplicate_id;
    expect(dupId).toBeTruthy();

    // Update the duplicate
    await runTool('update_block', {
      target: { kind: 'partial', id: 'cta-bar' },
      block_id: dupId!,
      data: { text: 'Modified copy' },
    }, ctx);

    // Mutations chained on the same working copy see each other; the saved
    // partial gets them at commit.
    const { commitWorkingCopy } = await import('../../lib/working-copy');
    await commitWorkingCopy(
      { orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID },
      { kind: 'partial', id: 'cta-bar' },
      'test',
    );
    const { getStore } = await import('../../lib/datastore');
    const partial = await getStore().getDoc<import('@typeroll/shared').Partial>(
      `${paths.partials(ORG, SITE, MAIN_VERSION_ID)}/cta-bar`,
    );
    expect(partial?.blocks).toHaveLength(2);
    const updated = partial?.blocks?.find((b) => b.id === dupId);
    expect((updated?.data as { text?: string }).text).toBe('Modified copy');
  });
});

describe('block instance tools — template target', () => {
  beforeEach(async () => { await resetDatastore(); });

  async function seedTemplate(id: string, blocks: import('@typeroll/shared').Block[] = []): Promise<void> {
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(
      `${paths.pageTemplates(ORG, SITE, MAIN_VERSION_ID)}/${id}`,
      {
        id, name: id, label: id,
        applies_to: 'any',
        blocks,
        status: 'published',
        created_at: new Date().toISOString(),
      } as Record<string, unknown>,
    );
  }

  it('add_block inserts into a template tree', async () => {
    const { ctx, runTool } = await setup();
    await seedTemplate('blog-post', [
      { id: 'slot1', type: 'template_content_slot', data: {} },
    ]);

    const out = await runTool('add_block', {
      target: { kind: 'template', id: 'blog-post' },
      block: { type: 'template/page_title', data: { level: 'h1', size: 'auto', align: 'left' } },
      position: 0,
    }, ctx);
    const r = out.result as { ok?: boolean; added_id?: string };
    expect(r.ok).toBe(true);

    const { getStore } = await import('../../lib/datastore');
    const tpl = await getStore().getDoc<import('@typeroll/shared').PageTemplate>(
      `${paths.pageTemplates(ORG, SITE, MAIN_VERSION_ID)}/blog-post`,
    );
    expect(tpl?.blocks).toHaveLength(2);
    // The page_title block was inserted at position 0; the slot moved to 1
    expect(tpl?.blocks?.[0].type).toBe('template/page_title');
    expect(tpl?.blocks?.[1].type).toBe('template_content_slot');
  });

  it('returns 404 for missing template', async () => {
    const { ctx, runTool } = await setup();
    const out = await runTool('add_block', {
      target: { kind: 'template', id: 'nope' },
      block: { type: 'core/heading', data: {} },
    }, ctx);
    const r = out.result as { error?: string };
    expect(r.error).toMatch(/not found/i);
  });
});

describe('block instance tools — page_template target', () => {
  beforeEach(async () => { await resetDatastore(); });

  async function seedTemplate(name: string, blocks?: import('@typeroll/shared').Block[]): Promise<void> {
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(
      `${paths.pageTemplates(ORG, SITE, MAIN_VERSION_ID)}/${name}`,
      {
        id: name, name,
        label: 'Post', status: 'published', blocks: blocks ?? [],
        created_at: new Date().toISOString(),
      } as Record<string, unknown>,
    );
  }

  it('add_block writes to the template\'s blocks field', async () => {
    const { ctx, runTool } = await setup();
    await seedTemplate('blog');

    const out = await runTool('add_block', {
      target: { kind: 'template', id: 'blog' },
      block: { type: 'template/page_title', data: { level: 'h1', size: 'auto', align: 'left' } },
    }, ctx);
    const r = out.result as { ok?: boolean; added_id?: string };
    expect(r.ok).toBe(true);

    const { getStore } = await import('../../lib/datastore');
    const coll = await getStore().getDoc<import('@typeroll/shared').PageTemplate>(
      `${paths.pageTemplates(ORG, SITE, MAIN_VERSION_ID)}/blog`,
    );
    expect(coll?.blocks).toHaveLength(1);
    expect(coll?.blocks?.[0].type).toBe('template/page_title');
  });

  it('get_page_blocks returns the page_template tree', async () => {
    const { ctx, runTool } = await setup();
    await seedTemplate('blog', [
      { id: 'b1', type: 'template/page_title', data: { level: 'h1' } },
      { id: 'b2', type: 'template_content_slot', data: { max_width: 'normal' } },
    ]);

    const out = await runTool('get_page_blocks', {
      target: { kind: 'template', id: 'blog' },
    }, ctx);
    const r = out.result as { content_mode: string; blocks: import('@typeroll/shared').Block[] };
    expect(r.content_mode).toBe('blocks');
    expect(r.blocks).toHaveLength(2);
    expect(r.blocks[0].type).toBe('template/page_title');
  });

  it('returns 404 for missing template', async () => {
    const { ctx, runTool } = await setup();
    const out = await runTool('add_block', {
      target: { kind: 'template', id: 'nope' },
      block: { type: 'template/page_title', data: {} },
    }, ctx);
    const r = out.result as { error?: string };
    expect(r.error).toMatch(/not found/i);
  });

  it('move + remove + update round-trip in an item template', async () => {
    const { ctx, runTool } = await setup();
    await seedTemplate('blog', [
      { id: 'b1', type: 'template/page_title', data: { level: 'h1' } },
      { id: 'b2', type: 'template_content_slot', data: { max_width: 'normal' } },
    ]);

    // Reorder: put body before title
    await runTool('move_block', {
      target: { kind: 'template', id: 'blog' },
      block_id: 'b2',
      target_position: 0,
    }, ctx);

    // Update the title's level
    await runTool('update_block', {
      target: { kind: 'template', id: 'blog' },
      block_id: 'b1',
      data: { level: 'h2' },
    }, ctx);

    const { getStore } = await import('../../lib/datastore');
    const coll = await getStore().getDoc<import('@typeroll/shared').PageTemplate>(
      `${paths.pageTemplates(ORG, SITE, MAIN_VERSION_ID)}/blog`,
    );
    expect(coll?.blocks?.[0].id).toBe('b2');
    expect(coll?.blocks?.[1].id).toBe('b1');
    expect((coll?.blocks?.[1].data as { level?: string }).level).toBe('h2');
  });
});

describe('block instance tools — back-compat with page_id', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('legacy page_id still works on add_block', async () => {
    const { ctx, runTool } = await setup();
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(`${paths.pages(ORG, SITE, MAIN_VERSION_ID)}/home`, {
      id: 'home', title: 'Home', slug: 'home',
      content_mode: 'blocks', status: 'published',
      blocks: [],
    });

    const out = await runTool('add_block', {
      page_id: 'home',
      block: { type: 'core/heading', data: { text: 'Hello', level: 'h1', size: 'auto', align: 'left', eyebrow: '' } },
    }, ctx);
    const r = out.result as { ok?: boolean; added_id?: string };
    expect(r.ok).toBe(true);
    expect(r.added_id).toBeTruthy();
  });
});

describe('update_site_settings whitelist', () => {
  beforeEach(async () => {
    await resetDatastore();
  });

  it('needs admin permission on the site', async () => {
    const { ctx, runTool } = await setup();
    const out = await runTool('update_site_settings', { site_name: 'Hijacked', colors: { primary: '#000' } }, { ...ctx, permission: 'write' });
    expect((out.result as { error?: string }).error).toMatch(/admin permission/);
    expect(out.action).toBeUndefined();
    const { vstore } = await import('../../lib/version-store');
    const settings = (await vstore.settings(ORG, SITE, MAIN_VERSION_ID)) as unknown as Record<string, unknown> | null;
    expect(settings?.site_name).not.toBe('Hijacked');
  });

  it('round-trips default_meta_description but still drops scriptable surfaces', async () => {
    const { ctx, runTool } = await setup();

    await runTool('update_site_settings', {
      default_meta_description: 'Fallback description for all pages.',
      default_seo_suffix: ' | My Site',
      scripts_head: '<script>alert(1)</script>',
    }, ctx);

    const { vstore } = await import('../../lib/version-store');
    const settings = (await vstore.settings(ORG, SITE, MAIN_VERSION_ID)) as unknown as Record<string, unknown>;
    expect(settings.default_meta_description).toBe('Fallback description for all pages.');
    expect(settings.default_seo_suffix).toBe(' | My Site');
    expect(settings.scripts_head).toBeUndefined();
  });

  it('checks colours and the base font size as the settings API does', async () => {
    const { ctx, runTool } = await setup();
    const { vstore } = await import('../../lib/version-store');
    for (const input of [
      { colors: { primary: 'red;}body{display:none' } },
      { colors: { text: 'url(https://example.com/a.png)' } },
      { colors: { on_primary: 'white' } },
      { colors: 'red' },
      { fonts: { size_base: '16px' } },
      { fonts: { size_base: 40 } },
    ]) {
      const out = await runTool('update_site_settings', input, ctx);
      expect((out.result as { error?: string }).error, JSON.stringify(input)).toMatch(/must be/);
      expect(out.action).toBeUndefined();
    }
    expect((await vstore.settings(ORG, SITE, MAIN_VERSION_ID))?.colors?.primary).not.toBe('red;}body{display:none');
    const ok = await runTool('update_site_settings', { colors: { primary: '#0a6', on_primary: null }, fonts: { size_base: 18 } }, ctx);
    expect(ok.result).toEqual({ ok: true });
    const settings = await vstore.settings(ORG, SITE, MAIN_VERSION_ID);
    expect(settings?.colors?.primary).toBe('#0a6');
    expect(settings?.fonts?.size_base).toBe(18);
  });
});

// The chat UI links each action to the editor of what changed. Block types,
// global blocks and templates are not pages: linking them under /pages/ 404s.
describe('chat action editor links', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('links created and updated block types to the block type editor; deleted ones get no link', async () => {
    const { ctx, runTool } = await setup();
    const created = await runTool('create_block_type', { name: 'counter', label: 'Counter', schema: [], template: '<div data-block="counter"></div>' }, ctx);
    expect(created.action).toMatchObject({ type: 'update_settings', target: 'counter', href: '/app/sites/mysite/blocks?type=counter', link_label: 'Edit block type' });
    const updated = await runTool('update_block_type', { id: 'counter', label: 'Counter 2' }, ctx);
    expect(updated.action).toMatchObject({ href: '/app/sites/mysite/blocks?type=counter', link_label: 'Edit block type' });
    const deleted = await runTool('delete_block_type', { id: 'counter' }, ctx);
    expect(deleted.action?.description).toMatch(/Deleted block type/);
    expect(deleted.action?.href).toBeUndefined();
  });

  it('links global block edits and saves to the global block editor', async () => {
    const { ctx, runTool } = await setup();
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(`${paths.partials(ORG, SITE, MAIN_VERSION_ID)}/header`, {
      id: 'header', name: 'Header', kind: 'header', content_mode: 'blocks', blocks: [], status: 'published',
    });
    const added = await runTool('add_block', {
      target: { kind: 'partial', id: 'header' },
      block: { type: 'core/heading', data: { text: 'Nav', level: 'h2', size: 'auto', align: 'left', eyebrow: '' } },
    }, ctx);
    expect(added.action).toMatchObject({ type: 'update_partial', href: '/app/sites/mysite/partials/header', link_label: 'Edit global block' });
    const saved = await runTool('save_changes', { kind: 'partial', id: 'header' }, ctx);
    expect(saved.action).toMatchObject({ type: 'update_partial', description: 'Saved partial header.', href: '/app/sites/mysite/partials/header', link_label: 'Edit global block' });
  });

  it('links template edits to the template editor and page edits to the page editor', async () => {
    const { ctx, runTool } = await setup();
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(`${paths.pageTemplates(ORG, SITE, MAIN_VERSION_ID)}/blog-post`, {
      id: 'blog-post', name: 'blog-post', label: 'Blog post', applies_to: 'any', blocks: [], status: 'published', created_at: new Date().toISOString(),
    });
    const tpl = await runTool('add_block', {
      target: { kind: 'template', id: 'blog-post' },
      block: { type: 'template/page_title', data: { level: 'h1', size: 'auto', align: 'left' } },
    }, ctx);
    expect(tpl.action).toMatchObject({ href: '/app/sites/mysite/templates/blog-post', link_label: 'Edit template' });

    await seedPage('about', '<p>Hi</p>');
    const seo = await runTool('update_page_seo', { page_id: 'about', seo_title: 'About us' }, ctx);
    expect(seo.action).toMatchObject({ type: 'update_page_seo', target: 'about', href: '/app/sites/mysite/pages/about', link_label: 'Edit page' });
    const saved = await runTool('save_changes', { kind: 'page', id: 'about' }, ctx);
    expect(saved.action).toMatchObject({ type: 'update_page', href: '/app/sites/mysite/pages/about', link_label: 'Edit page' });
  });
});

describe('menu tools', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('create, read, add an item to a submenu and refuse a stale replace', async () => {
    const { ctx, runTool } = await setup();
    const created = await runTool('update_menu', { menu_id: 'primary', name: 'Main menu', locations: ['primary'], items: [{ id: 'home', type: 'page', page_id: 'home' }, { id: 'services', type: 'page', page_id: 'services' }] }, ctx);
    expect(created.result).toMatchObject({ ok: true, menu: { id: 'primary', locations: ['primary'] } });
    expect(created.action).toMatchObject({ type: 'update_menu', href: `/app/sites/${SITE}/menus/primary` });

    const added = await runTool('add_menu_item', { menu_id: 'primary', parent_item_id: 'services', item: { type: 'url', href: 'https://shop.example.com', label: 'Shop' } }, ctx);
    expect(added.result).toMatchObject({ ok: true, item_id: 'shop' });
    const read = (await runTool('read_menu', { menu_id: 'primary' }, ctx)).result as { menu: import('@typeroll/shared').Menu };
    expect(read.menu.items[1]!.children!.map((item) => item.id)).toEqual(['shop']);
    expect(read.menu.locations).toEqual(['primary']);

    const unchecked = await runTool('update_menu', { menu_id: 'primary', name: 'Main menu', items: [] }, ctx);
    expect((unchecked.result as { error: string }).error).toMatch(/expected_updated_at/);
    const stale = await runTool('update_menu', { menu_id: 'primary', name: 'Main menu', items: [], expected_updated_at: created.result && (created.result as { menu: { updated_at: string } }).menu.updated_at }, ctx);
    expect((stale.result as { error: string }).error).toMatch(/saved by someone else/);

    const listed = (await runTool('list_menus', {}, ctx)).result as { menus: Array<{ id: string }> };
    expect(listed.menus.map((menu) => menu.id)).toEqual(['primary']);
  });

  it('returns validation errors with their paths', async () => {
    const { ctx, runTool } = await setup();
    const out = await runTool('update_menu', { menu_id: 'bad', name: 'Bad', items: [{ id: 'x', type: 'url' }] }, ctx);
    expect((out.result as { errors: Array<{ path: string }> }).errors.map((e) => e.path)).toContain('items[0].href');
  });

  it('teaches the assistant to change the menu rather than the header', async () => {
    const { PLAYBOOK_STARTER } = await import('../../lib/playbook');
    expect(PLAYBOOK_STARTER).toContain('add_menu_item');
    expect(PLAYBOOK_STARTER).toContain('auto_add_pages');
  });
});

describe('site field tools', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('reads and updates values, with group access and the revision check', async () => {
    const { ctx, runTool } = await setup();
    const { defineSiteFields } = await import('../../lib/site-fields-write');
    await defineSiteFields({ orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID }, [
      { id: 'booking', label: 'Booking', fields: [{ name: 'show_booking', type: 'boolean', label: 'Show the booking calendar' }] },
      { id: 'company', label: 'Company', access: 'admin', fields: [{ name: 'org_number', type: 'text', label: 'Organization number' }] },
    ], { permission: 'admin', updatedBy: 'test' });

    const read = (await runTool('read_site_fields', {}, ctx)).result as { updated_at: string; editable_groups: string[] };
    expect(read.editable_groups).toEqual(['booking', 'company']);
    const saved = await runTool('update_site_fields', { values: { show_booking: false }, expected_updated_at: read.updated_at }, ctx);
    expect(saved.result).toMatchObject({ ok: true, values: { show_booking: false } });
    expect(saved.action).toMatchObject({ type: 'update_site_fields', href: `/app/sites/${SITE}/site-fields`, link_label: 'Edit site fields' });

    const stale = await runTool('update_site_fields', { values: { show_booking: true }, expected_updated_at: read.updated_at }, ctx);
    expect((stale.result as { error: string }).error).toContain('saved by someone else');
    const invalid = await runTool('update_site_fields', { values: { show_booking: 'no' } }, ctx);
    expect((invalid.result as { errors: Array<{ path: string }> }).errors.map((e) => e.path)).toEqual(['show_booking']);

    const editor = { ...ctx, permission: 'write' as const };
    expect(((await runTool('read_site_fields', {}, editor)).result as { editable_groups: string[] }).editable_groups).toEqual(['booking']);
    expect(((await runTool('update_site_fields', { values: { org_number: '1' } }, editor)).result as { error: string }).error).toContain('administrator');
  });

  it('teaches the assistant to change the value, not the pages that show it', async () => {
    const { PLAYBOOK_STARTER } = await import('../../lib/playbook');
    expect(PLAYBOOK_STARTER).toContain('update_site_fields');
    expect(PLAYBOOK_STARTER).toContain('exceptions');
  });
});

describe('snippet tools', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('reads and replaces a dated snippet with the revision check and an editor link', async () => {
    const { ctx, runTool } = await setup();
    const week = { snippet_id: 'lunch', name: 'Lunch', kind: 'dated', entries: [{ weekday: 'monday', content: '<p>Soup</p>' }], fallback: '<p>None</p>' };
    const created = await runTool('update_snippet', { ...week, expected_updated_at: '' }, ctx);
    expect(created.result).toMatchObject({ ok: true, snippet: { id: 'lunch', updated_by: 'chat-ai' }, live: { published: false } });
    expect(created.action).toMatchObject({ type: 'update_snippet', target: 'lunch', href: `/app/sites/${SITE}/snippets#lunch`, link_label: 'Edit snippet' });
    const listed = (await runTool('read_snippet', {}, ctx)).result as { snippets: Array<{ id: string }>; live: { base_url: string | null } };
    expect(listed.snippets.map((s) => s.id)).toEqual(['lunch']);
    expect(listed.live.base_url).toBeNull();
    const one = (await runTool('read_snippet', { snippet_id: 'lunch' }, ctx)).result as { snippet: { updated_at: string } };
    expect((await runTool('update_snippet', { ...week, expected_updated_at: 'stale' }, ctx)).result).toMatchObject({ error: expect.stringContaining('someone else') });
    expect((await runTool('update_snippet', { ...week, expected_updated_at: one.snippet.updated_at }, ctx)).result).toMatchObject({ ok: true });
    const invalid = await runTool('update_snippet', { ...week, entries: [{ weekday: 'funday', content: 'x' }] }, ctx);
    expect((invalid.result as { errors: Array<{ path: string }> }).errors.map((e) => e.path)).toEqual(['entries[0].weekday']);
    expect(((await runTool('update_snippet', week, { ...ctx, permission: 'read' as const })).result as { error: string }).error).toContain('write permission');
  });

  it('teaches the assistant to put changing content in a snippet', async () => {
    const { PLAYBOOK_STARTER } = await import('../../lib/playbook');
    expect(PLAYBOOK_STARTER).toContain('update_snippet');
    expect(PLAYBOOK_STARTER).toContain('core/snippet');
  });
});

describe('font tools', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('searches the catalog and sets roles, clearing with null and refusing invalid weights', async () => {
    const { ctx, runTool } = await setup();
    const found = (await runTool('search_fonts', { query: 'Fraunces' }, ctx)).result as { fonts: Array<{ family: string; source: string }> };
    expect(found.fonts[0]).toMatchObject({ family: 'Fraunces', source: 'google' });
    const set = await runTool('set_site_fonts', { heading: 'Fraunces', display: 'Unknown Face', load: { body: { weights: [300] } } }, ctx);
    expect(set.result).toMatchObject({ ok: true, fonts: { heading: 'Fraunces', display: 'Unknown Face' }, warnings: [expect.stringContaining('fonts.display')] });
    expect(set.action).toMatchObject({ type: 'update_site_settings' });
    await runTool('set_site_fonts', { display: null }, ctx);
    const { vstore } = await import('../../lib/version-store');
    const fonts = (await vstore.settings(ORG, SITE, MAIN_VERSION_ID))?.fonts as Record<string, unknown>;
    expect(fonts).toMatchObject({ heading: 'Fraunces', load: { body: { weights: [300] } } });
    expect(fonts).not.toHaveProperty('display');
    expect((await runTool('set_site_fonts', { load: { body: { weights: [350] } } }, ctx)).result).toMatchObject({ error: expect.any(String), errors: [expect.stringContaining('fonts.load.body')] });
    expect(((await runTool('set_site_fonts', { heading: 'Inter' }, { ...ctx, permission: 'write' as const })).result as { error: string }).error).toContain('admin');
  });
});

describe('chat links to a record of a content type with an address prefix', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('point list_pages, read_page and block edits at the content-type address', async () => {
    const { ctx, runTool } = await setup();
    const { getStore } = await import('../../lib/datastore');
    const store = getStore();
    await store.setDoc(`${paths.contentTypes(ORG, SITE, MAIN_VERSION_ID)}/article`, {
      id: 'article', name: 'article', label_singular: 'Article', label_plural: 'Articles', route_template: '/artiklar/{slug}', fields: [],
    });
    await store.setDoc(`${paths.pages(ORG, SITE, MAIN_VERSION_ID)}/art-1`, {
      title: 'Mental training', slug: 'mental-training', content_type: 'article', content_mode: 'blocks', status: 'published',
      blocks: [{ id: 'h', type: 'core/heading', data: { text: 'Hello', level: 'h2' } }],
    });
    const expected = 'http://localhost:4321/api/sites/mysite/preview/browse/artiklar/mental-training?draft=1';
    const list = (await runTool('list_pages', {}, ctx)).result as Array<{ id: string; preview_url: string }>;
    expect(list.find(p => p.id === 'art-1')!.preview_url).toBe(expected);
    const read = (await runTool('read_page', { page_id: 'art-1' }, ctx)).result as { preview_url: string };
    expect(read.preview_url).toBe(expected);
    const edit = await runTool('update_block', { page_id: 'art-1', block_id: 'h', data: { text: 'Hi' } }, ctx);
    expect(edit.action?.preview_url).toBe(expected);
  });
});
