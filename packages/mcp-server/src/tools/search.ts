import { z } from 'zod';
import { ok, withErrorBoundary, versionParam, type ToolDef } from './helpers.js';

function v(version?: string): Record<string, string | undefined> | undefined {
  return version ? { version } : undefined;
}

export const searchTools: ToolDef[] = [
  {
    name: 'resolve_page_url',
    description: 'Find a Page by URL or path inside the selected site and version. Handles content-type routes and explicit page paths. Refuses other sites; never fetches the URL. Fragments identify positions within the returned page, not separate pages.',
    inputSchema: { url: z.string().min(1).max(4096), version: versionParam },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, 'resolve-page', { url: args.url, ...v(args.version) }))),
  },
  {
    name: 'search_pages',
    description:
      'Search saved page content by literal substring or regex: block data in block-mode pages, html_content in HTML-mode pages, and content-type text fields (the same text bulk_replace_text edits). Returns up to 500 matches, each with the matching field (blocks, html_content or fields.<name>) and an excerpt around the first hit. Use this to scope a redesign or a bulk replacement before running it. ' +
      'Pass either "contains" (case-insensitive literal) or "regex" (JS regex source without slashes) — not both. ' +
      'Example: search_pages({"contains": "kontakta oss"}) finds every page mentioning that phrase. ' +
      'Example: search_pages({"regex": "\\\\d{3}-\\\\d{3}"}) finds pages with phone-number patterns.',
    inputSchema: {
      contains: z.string().optional().describe('Case-insensitive literal substring. Example: "kontakta oss"'),
      regex: z.string().optional().describe('JS regex source without surrounding slashes, case-insensitive, at most 200 characters. Backreferences, nested quantifiers and repeated parts that can match the same text (such as ".*a.*") are refused; each text value may be at most 50,000 characters. A matching-work budget can refuse expensive evaluations before the native regex engine runs. Example: "\\\\d{3}-\\\\d{3}" matches phone patterns.'),
      limit: z.number().int().min(1).max(500).optional(),
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const { version, ...query } = args;
      const res = await client.get(siteId, 'search', { ...query, ...v(version) });
      return ok(res);
    }),
  },
];
