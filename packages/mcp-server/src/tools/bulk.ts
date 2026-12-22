import { z } from 'zod';
import { ok, withErrorBoundary, versionParam, type ToolDef } from './helpers.js';

function v(version?: string): Record<string, string | undefined> | undefined {
  return version ? { version } : undefined;
}

export const bulkTools: ToolDef[] = [
  {
    name: 'check_internal_links',
    description:
      'Check internal hrefs against the versioned database before deploy. Covers published Pages of every content type, partials, Page templates, generated facet routes, media URLs and redirect chains. A `#fragment` (same-page `#x` in a Page, or `/path#x` from anywhere) must match an id on the target Page as it renders: heading ids including generated ones and `anchor_id`, block `html_id`, and ids in HTML; `#` and `#top` always resolve. Returns every broken source/href pair without requesting the live site; a missing fragment has reason `missing_fragment` with `fragment` and the target Page in `resolved_path`. Also returns `issues` (with error_count and warning_count): every finding of the shared link rules that publication applies, malformed URLs included, each with code, severity, message, href, page_id, page_title, path, block_id, block_type and field. severity error (link_invalid, link_target_missing, link_redirect_loop) is exactly what refuses a publication before its build; warnings (link_empty, link_whitespace, link_scheme_doubled, link_scheme_slashes, link_scheme_unknown, link_host_invalid, link_relative, link_redirected, link_fragment_missing, link_target_unverified) never block. Draft Pages are left out of `issues`.',
    inputSchema: { version: versionParam },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      return ok(await client.get(siteId, 'internal-links', v(args.version)));
    }),
  },
  {
    name: 'bulk_replace_text',
    description:
      'Replace a literal substring or regex across Page bodies, custom Page fields, and partials. ALWAYS run with dry_run=true first and show sample_diffs before the real call. Defaults to scope=pages. BUFFER MODEL: replacements land in unsaved DRAFTS; save=true commits each touched resource through the canonical save path, and `visibility` in the answer then says how many of the saved pages visitors see at once and how many wait for a publication.',
    inputSchema: {
      pattern: z.string().min(1).describe('Literal substring (default) or JS regex source if regex=true.'),
      replacement: z.string(),
      regex: z.boolean().optional().describe('Treat pattern as a regex source. Always case-insensitive + global. Same limits as search_pages regex: at most 200 characters, no backreferences, nested quantifiers or overlapping repeated parts, text values up to 50,000 characters and a matching-work budget checked before native evaluation. A refused pattern writes nothing.'),
      scope: z.enum(['pages', 'partials', 'all']).optional().describe('Resource family to scan. Defaults to pages.'),
      page_ids: z.array(z.string()).optional().describe('Restrict to these page ids. Omit to apply to every matching page.'),
      content_type: z.string().optional().describe('Restrict replacement to Pages of this content type.'),
      partial_ids: z.array(z.string()).optional().describe('Restrict to partial ids.'),
      dry_run: z.boolean().optional(),
      save: z.boolean().optional().describe('Commit every touched page\'s draft in the same call — the usual choice after the user approved the dry-run diffs.'),
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const { version, ...body } = args;
      const res = await client.post(siteId, 'bulk-replace', body, v(version));
      return ok(res);
    }),
  },
];
