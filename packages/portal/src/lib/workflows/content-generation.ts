// CONTENT_GENERATION workflow.
//
// On-demand: generate a new page from a topic prompt. Useful both as a
// user-triggered action ("write a page about X") and as a sub-step of
// other workflows (filling a keyword gap, etc.). The output is saved as a
// draft for review.

import { paths, slugify , MAIN_VERSION_ID } from '@typeroll/shared';
import { vstore } from '../version-store';
import type { Page, SiteSettings } from '@typeroll/shared';
import { type WorkflowDef } from './types';
import { generateText } from '../ai/claude';

export const contentGenerationWorkflow: WorkflowDef = {
  type: 'content_generation',
  label: 'Generate page',
  requiresAi: true,
  description: 'AI writes a new page on a topic, saved as a draft for review.',
  steps: [
    {
      name: 'generate',
      label: 'Write the page',
      async run(ctx) {
        const topic = String(ctx.config.topic ?? '').trim();
        if (!topic) throw new Error('Missing topic in config');
        const tone = String(ctx.config.tone ?? 'professional, friendly');
        const audience = String(ctx.config.audience ?? 'general readers');

        const settings = await vstore.settings(ctx.orgId, ctx.siteId, MAIN_VERSION_ID);
        const siteName = settings?.site_name ?? 'this site';
        ctx.log(`Generating "${topic}" for ${siteName}…`);

        const html = await generateText(
          ctx,
          `You are a writer producing a single web page for "${siteName}". Output HTML body only (no <html>/<body>, no markdown fences, no style attributes or classes: the site's design styles it). Use semantic tags (h1, h2, p, ul). Write for ${audience} in a ${tone} tone. Be specific — no filler.`,
          `Topic: ${topic}\n\nWrite the page. Include a clear H1, scannable structure, and at least one call to action when relevant.`
        );

        const title = extractTitle(html, topic);
        const slug = slugify(title) || `page-${Date.now()}`;
        const doc: Omit<Page, 'id'> = {
          title,
          slug,
          // A block page like every other: the text is one Text block the editor can split up.
          content_mode: 'blocks',
          blocks: [{ id: 'body', type: 'core/prose', data: { html: stripFences(html) } }],
          status: 'draft',
          ai_generated: true,
          date_updated: new Date().toISOString(),
        };
        const pageId = slug;
        if (!await ctx.store.createDocIfMissing(`${paths.pages(ctx.orgId, ctx.siteId)}/${pageId}`, doc))
            throw new Error('A Page already exists at the generated identity; existing content was not replaced.');
        ctx.log(`Saved draft at /${slug}`);
        return { results: { page_id: pageId, slug, title } };
      },
    },
  ],
};

function extractTitle(html: string, fallback: string): string {
  const m = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  if (m) return m[1].replace(/<[^>]+>/g, '').trim() || fallback;
  return fallback;
}

function stripFences(s: string): string {
  return s.replace(/^```(?:html)?\s*\n/, '').replace(/\n```\s*$/, '').trim();
}
