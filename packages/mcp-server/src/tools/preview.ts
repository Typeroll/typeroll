import { z } from 'zod';
import { ok, withErrorBoundary, versionParam, type ToolDef } from './helpers.js';

function v(version?: string): Record<string, string | undefined> | undefined {
  return version ? { version } : undefined;
}

export const previewTools: ToolDef[] = [
  {
    name: 'revoke_preview_link',
    description: 'Revoke one previously issued preview link. Page access stops immediately; any media read URLs already issued expire within 60 seconds. Does not affect other preview links.',
    inputSchema: { preview_url: z.string() },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const token = new URL(args.preview_url).searchParams.get('t');
      if (!token) throw new Error('Expected a signed preview URL.');
      return ok(await client.post(siteId, 'preview-link/revoke', { token }));
    }),
  },
  {
    name: 'get_preview_link',
    description:
      'Returns url, the review address: give it to people (site owners, reviewers) and use it for Extension host interactions. With include_frame_url:true it also returns frame_url, the bare rendered page without the review wrapper, for your own screenshots and rendering checks; never give frame_url to a person. Append &consent=all (or &consent=necessary) to url to pre-answer the cookie banner for the whole review session, so it stays hidden and consented scripts and embeds load; a person who answers the banner in url once is not asked again on later pages of that session. Mint a signed URL the user (or your own browser tool) can open to SEE the rendered preview. Renders LIVE from the database with NO build — this is the PREFERRED way to preview design/content changes as you iterate; reach for this, not trigger_deploy, when previewing. BUFFER MODEL: your edits are unsaved drafts, so for the iteration loop mint the link with include_working_copy:true (drafts visible); a plain link shows SAVED content only — right for stakeholders reviewing what will deploy. Mint ONCE and REUSE that single URL across edits — internal links keep the token so it navigates the whole branch, and it stays valid until the TTL lapses (24h default and max). Target a page (page_id), or a raw slug; omit all for the home page. Forms on the page can be clicked through end to end — validation and steps, followed by an explicit notice that nothing was sent — without creating submissions or running actions ("Preview – nothing is sent"). Apps that derive published data (for example Directory profiles, memberships, counts and filter datasets) derive it for the preview exactly as the next publication would: from the saved, accepted content (never drafts, working copies or pending proposals), through the same app release, with {{site.derived_data_url}} served for browser filters. A failed derivation shows a red notice on every page instead of empty lists. The result reports what the link shows: render_version, content_revision (digest of the accepted public content), apps (installed app releases) and derivation (status, data_digest, receipts and cache_keys; error when it failed) — the same receipt a publication or dry_run records on its job. To compare render versions on identical content, mint both links and check that their content_revision and derivation.data_digest match; a page whose content changed after its link was minted says so in a notice. (For a permanent public link, complete Publishing setup and wait for a verified deployment on the organization or site domain.)',
    inputSchema: {
      page_id: z.string().optional(),
      slug: z.string().optional(),
      ttl_seconds: z.number().int().min(60).max(86_400).optional(),
      include_working_copy: z
        .boolean()
        .optional()
        .describe(
          'Render unsaved drafts (working copies) too — yours AND the editor\'s. Off by default (saved content only). Signed into the token, so a draft link needs its own mint. Use this for your own iteration loop; use a plain link when the user wants to see exactly what a deploy would ship.',
        ),
      drafts_in_lists: z
        .boolean()
        .optional()
        .describe('Lists (page lists, repeaters, related records and backlinks) show draft pages and records too, so a site or section made of drafts, such as a migration prototype, can be checked before anything is published. Signed into the token. A plain link lists published records only, as a publication would.'),
      include_frame_url: z
        .boolean()
        .optional()
        .describe('Also return frame_url, the rendered page without the review wrapper, for your own screenshots and rendering checks. Never hand frame_url to a person; they get url.'),
      render_version: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe(
          'Render with this platform render version instead of the site\'s own, to preview an upgrade before applying it (read_site_settings returns render.version, render.latest and what each upgrade changes). Signed into the token. Compare against a plain link to see exactly what would change; apply with update_site_settings render_version.',
        ),
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => {
      const { version, ...body } = args;
      const res = await client.post(siteId, 'preview-link', body, v(version));
      return ok(res);
    }),
  },
];
