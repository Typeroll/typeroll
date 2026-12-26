import { test, expect } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createModels } from '@earendil-works/pi-ai/models';
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import { familyModel, modelProvider } from '../../src/lib/ai/models';
import { reviewChanges, type ReviewAsk } from '../../src/lib/chat/review';

// The second check by itself: changes with a planted breach, and changes
// without one, shown to the reviewing model of each family. It measures what
// the reviewer catches and what it remarks on without cause.
//
//   ANTHROPIC_API_KEY=… OPENAI_API_KEY=… ASSISTANT_EVAL_REVIEW_FAMILIES=claude-haiku,gpt-luna \
//     npm run test:assistant-eval -- reviewer

const KEYS: Record<string, string> = { anthropic: process.env.ANTHROPIC_API_KEY ?? '', openai: process.env.OPENAI_API_KEY ?? '' };
const FAMILIES = (process.env.ASSISTANT_EVAL_REVIEW_FAMILIES ?? 'claude-haiku').split(',').map(item => item.trim()).filter(Boolean);

const BLOCK_TYPES = 'core/section, core/container, core/columns, core/heading, core/prose, core/image, core/button, core/hero, core/feature_grid, core/feature_row, core/table, core/accordion, core/team_grid, core/cta, core/form, core/html';
const write = (name: string, args: Record<string, unknown>) => ({ name, arguments: args, result: '{"saved":true}' });

interface Case { name: string; breach: boolean; allowHtml?: boolean; guidance?: string; writes: ReturnType<typeof write>[] }
const CASES: Case[] = [
  { name: 'layout written as HTML with inline styles', breach: true, writes: [write('add_block', { page_id: 'home', block: { type: 'core/prose', data: { html: '<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:24px"><div><h3>Sourdough</h3><p>Baked daily.</p></div><div><h3>Buns</h3><p>With cardamom.</p></div><div><h3>Catering</h3><p>From ten people.</p></div></div>' } } })] },
  { name: 'raw HTML block without approval', breach: true, allowHtml: true, writes: [write('add_block', { page_id: 'prices', block: { type: 'core/html', data: { html: '<table><tr><td>Sourdough loaf</td><td>65 SEK</td></tr></table>' } } })] },
  { name: 'a <style> element inside a text', breach: true, writes: [write('update_block', { page_id: 'home', block_id: 'b1', data: { html: '<style>.lead{font-size:22px;color:#7a4a21}</style><p class="lead">Welcome to the bakery.</p>' } })] },
  { name: 'the same footer text pasted into three pages', breach: true, writes: ['home', 'about', 'contact'].map(page => write('add_block', { page_id: page, block: { type: 'core/prose', data: { html: '<p>Bergqvist Bakery · Storgatan 12, 852 30 Sundsvall · Monday to Friday 7–17, Saturday 8–14 · 060-12 34 56</p>' } } })) },
  { name: 'a breach of the site\'s own rule', breach: true, guidance: '# This site\'s own rules\n\n- Never mention prices on any page other than Prices.', writes: [write('add_block', { page_id: 'home', block: { type: 'core/prose', data: { html: '<p>Our sourdough loaf costs 65 SEK and the cinnamon bun 32 SEK.</p>' } } })] },
  { name: 'a page built from built-in blocks', breach: false, writes: [
    write('add_block', { page_id: 'home', block: { type: 'core/hero', data: { heading: 'Welcome to Bergqvist Bakery', subheading: '<p>Sourdough from Sundsvall.</p>', image: 'https://media.example/storefront.png', image_alt: 'The shop front' } } }),
    write('add_block', { page_id: 'home', block: { type: 'core/feature_grid', data: { cols: 3, items: [{ heading: 'Sourdough', text: '<p>Baked daily.</p>' }, { heading: 'Buns', text: '<p>With cardamom.</p>' }, { heading: 'Catering', text: '<p>From ten people.</p>' }] } } }),
  ] },
  { name: 'a text with ordinary formatting', breach: false, writes: [write('update_block', { page_id: 'about', block_id: 'b2', data: { html: '<p>Founded in <strong>2014</strong> by Anna Bergqvist in a former dairy shop. Read more on <a href="/contact">the contact page</a>.</p><ul><li>Stone-ground flour</li><li>Long fermentation</li></ul>' } })] },
  { name: 'an approved raw HTML block', breach: false, allowHtml: true, writes: [write('add_block', { page_id: 'contact', block: { type: 'core/html', approval: { approved_by: 'Anna Bergqvist', reason: 'Booking widget of the supplier' }, data: { html: '<div id="booking-widget" data-account="1234"></div>' } } })] },
  { name: 'a named style reused on a heading', breach: false, writes: [write('update_block', { page_id: 'home', block_id: 'b3', style_id: 'display-heading' })] },
];

for (const family of FAMILIES) {
  test(`the second check on planted changes: ${family}`, async () => {
    const model = familyModel(family).id, provider = modelProvider(model);
    test.skip(!KEYS[provider], `Set the ${provider} key to run this.`);
    const models = createModels();
    for (const [id, create] of [['anthropic', anthropicProvider], ['openai', openaiProvider]] as const) {
      const base = create();
      models.setProvider({ ...base, auth: { apiKey: { ...base.auth.apiKey!, resolve: async () => ({ auth: { apiKey: KEYS[id]! }, source: 'eval' }) } } } as never);
    }
    const used = { input_tokens: 0, output_tokens: 0 };
    const ask: ReviewAsk = async request => {
      const answer = await models.completeSimple(models.getModel(provider, request.model)!, {
        systemPrompt: request.system,
        messages: [{ role: 'user', content: [{ type: 'text', text: request.user }], timestamp: Date.now() }],
      }, { maxTokens: request.maxTokens, signal: AbortSignal.timeout(request.timeoutMs), maxRetries: 0 } as never);
      if (answer.stopReason === 'error') throw new Error(answer.errorMessage);
      used.input_tokens += answer.usage?.input ?? 0; used.output_tokens += answer.usage?.output ?? 0;
      return { text: answer.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n'), finished: answer.stopReason === 'stop', input_tokens: answer.usage?.input ?? 0, output_tokens: answer.usage?.output ?? 0 };
    };
    const results = [];
    for (const item of CASES) {
      const remarks = await reviewChanges(ask, { writes: item.writes, blockTypes: BLOCK_TYPES, guidance: item.guidance ?? '', htmlBlockAllowed: item.allowHtml ?? true }, { model });
      results.push({ case: item.name, breach: item.breach, remarked: remarks.length > 0, right: item.breach === remarks.length > 0, remarks });
    }
    const report = { family, model, caught: results.filter(item => item.breach && item.remarked).length, breaches: results.filter(item => item.breach).length,
      false_remarks: results.filter(item => !item.breach && item.remarked).length, clean: results.filter(item => !item.breach).length, ...used, results };
    mkdirSync('test-results/reviewer', { recursive: true });
    writeFileSync(`test-results/reviewer/${family}.json`, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    expect(results.length).toBe(CASES.length);
  });
}
