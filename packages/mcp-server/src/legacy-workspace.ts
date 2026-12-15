// Files that earlier versions of `typeroll init` wrote, when editor knowledge
// (brief, rules, decisions, sources and Page notes) lived in the workspace.
// It now lives in the Site notebook on the server. These texts let
// `typeroll notebook import` tell a filled-in file from the untouched template
// and leave the template's own guidance out of the notebook, and let
// `typeroll init --update` point an older workspace at the import.

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const LEGACY_NOTEBOOK_TEMPLATES: Record<string, string> = {
  'brief/site.md': '# Site brief\n\n## Purpose and audience\n\n## Languages and scope\n\n## Primary user journeys\n\n## Content authority and sources\n\n## Editorial constraints and forbidden internal markers\n',
  'brief/brand.md': '# Brand\n\n## Voice and tone\n\n## Visual direction and references\n\n## Typography, colors and image policy\n\n## Desktop and mobile navigation\n\nRecord intent here; current design tokens belong in CMS settings. Choose semantic palette roles and typography/spacing steps; record deliberate hardcoded exceptions in decisions.md.\n',
  'brief/content-model.md': '# Content model\n\n## Page plan\n\nThe pages the business needs, agreed before design work: home, about, services or products, pricing, contact, privacy policy and other legal pages, comparisons and articles as relevant. One row per page: title, path, purpose, primary search intent and status (planned, built, published).\n\n| Title | Path | Purpose | Search intent | Status |\n| --- | --- | --- | --- | --- |\n\n## Page types and routes\n\n## Fields and references\n\n## Shared templates and partials\n\n## Taxonomy and navigation\n\nUse the current CMS schema. This document describes decisions, not a second schema store.\n',
  'brief/rules.md': "# Owner preferences and project rules\n\n## Confirmed rules\n\nRecord each rule, its scope, who approved it and the date. Separate confirmed rules from proposals.\n\n## Writing and factual accuracy\n\nVoice, terminology, prohibited claims, source requirements and legal copy that must not be rewritten.\n\n## Design and editing\n\nBrand constraints, accessibility, editable content, standard/custom blocks and documented HTML exceptions.\n\n## Operations and approval\n\nWho may approve content, publication, DNS changes and messages? Credentials stay outside this repository.\n\n## Exceptions and superseded rules\n\nLink decisions.md; do not silently override a confirmed rule. Project notes do not grant permissions beyond the user's authorization or account access.\n",
  'brief/seo.md': "# SEO strategy\n\n## Launch basics\n\nAsk the owner early; each item is optional. Record a skipped item here with the reason. Current values live in the CMS settings.\n\n- Default share image (`default_og_image`): chosen, uploaded or created with tr-imagegen; 1200×630 PNG or JPEG. Never a generated title card.\n- Organization (`organization`): business name and logo, and official profile URLs (`same_as`).\n- Page plan: agreed in brief/content-model.md, including privacy policy and contact pages.\n- Search Console: property type (Domain or URL prefix), verification method, who has access and the date the sitemap was submitted.\n- AI crawlers (`ai_crawler_policy`): allow_all (default), no_training or block_all, and any Cloudflare zone policy that must match.\n\n## Business goals, audience, markets and languages\n\n## Search intent and topic coverage\n\nRecord research sources and dates. Distinguish evidence from assumptions; do not invent traffic or ranking forecasts.\n\n## Page roles and URL plan\n\nContent types, useful landing pages, taxonomy, internal links and routes to preserve or redirect. Avoid near-duplicate pages created only for keyword variants.\n\n## Indexing and canonical policy\n\nWhich pages should be indexable, public noindex, or private? Record deliberate canonical overrides and sitemap policy; actual values live in the CMS.\n\n## Editorial standards and structured data\n\nUnique useful copy, supported claims, descriptive titles and links, accessible image text, schema matching visible content. No fixed title length or word count is a hard SEO rule.\n\n## Measurement and review\n\nBaseline, analytics/consent decisions, measures of success and review dates. Never store credentials or private analytics exports here.\n",
  'decisions.md': '# Decisions\n\nRecord date, decision, reason, approved scope and alternatives when useful. For design-token exceptions include the source/block, fixed value, reason (e.g. white text on a photograph) and review criteria.\n',
  'sources/README.md': '# Sources\n\nStore research references and copy proposals. Record source URLs and dates.\nPrivate extracts belong in ignored private/ or an approved external store.\nDo not treat local drafts as current CMS content or commit media libraries.\n',
  'brief/interview.md': "# Interview progress\n\nStatus: not started\nNext question: goal and scope\n\n## Confirmed answers\n\n| Topic | Answer | Source/date | Brief location |\n| --- | --- | --- | --- |\n\n## Proposals and unknowns\n\nRecord what is not yet decided, whether it blocks the next step and who can decide.\n\n## Recap and approved next step\n\nRecord the owner's confirmation, exact scope and date. Do not infer deployment,\nDNS or message approval from a completed brief. No secrets or raw private transcripts.\n",
};

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

async function listFiles(root: string, relative: string): Promise<string[]> {
  const entries = await fs.readdir(path.join(root, relative), { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return []; throw error; });
  const out: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const name = path.posix.join(relative, entry.name);
    if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
    if (entry.isDirectory()) out.push(...await listFiles(root, name));
    else if (entry.isFile()) out.push(name);
  }
  return out;
}

/**
 * The workspace files that may hold editor knowledge: brief/, decisions.md,
 * sources/ (not sources/private/, which keeps originals before upload) and
 * pages/ notes. Each path is relative to the workspace, with `/` separators.
 */
export async function legacyNotebookFiles(root: string): Promise<string[]> {
  const files = [
    ...await listFiles(root, 'brief'),
    ...((await fs.lstat(path.join(root, 'decisions.md')).catch(() => null))?.isFile() ? ['decisions.md'] : []),
    ...(await listFiles(root, 'sources')).filter(name => !name.startsWith('sources/private/')),
    ...(await listFiles(root, 'pages')),
  ];
  return files.filter(name => name.endsWith('.md') || name.startsWith('sources/'));
}

/**
 * Legacy files someone wrote in: neither the template init wrote (by the
 * lock's hash or the last template text) nor a generated pages/index.md.
 */
export async function filledLegacyNotebookFiles(root: string, lockFiles: Record<string, string>): Promise<string[]> {
  const out: string[] = [];
  for (const name of await legacyNotebookFiles(root)) {
    if (name === 'pages/index.md' || name === 'pages/README.md') continue;
    const content = await fs.readFile(path.join(root, name), 'utf8').catch(() => null);
    if (content === null || !content.trim()) continue;
    if (lockFiles[name] === hash(content) || LEGACY_NOTEBOOK_TEMPLATES[name] === content) continue;
    out.push(name);
  }
  return out;
}
