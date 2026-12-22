// Site launch readiness. One read-only report of what the site needs to be
// found, shared and understood; every item has a fix and a guide link.

import { ok, withErrorBoundary, versionParam, type ToolDef } from './helpers.js';

export const readinessTools: ToolDef[] = [
  {
    name: 'read_site_readiness',
    description:
      'Read-only launch readiness report for the selected site and version: share image, home page description, organization and profile links, favicon, analytics and consent, Analytics setup (a live, read-only check that Cloudflare has the app\'s Web Analytics site enabled for the site\'s host, and whether event rules wait for a disabled Analytics), Search Console, privacy and contact pages, indexable and orphan pages, duplicate titles and descriptions, H1 per page, description length, duplicate font loads, custom CSS that overrides the theme, blocks with a required field left empty (an image without a file, a button without a link; item empty_required_fields), conflicts between the site\'s ai_crawler_policy and the Cloudflare zone\'s AI crawler settings, page JSON-LD problems, and what the last publication of the main version measured on the published address: compression (compressed_pages), HTML a visitor downloads (page_weight, at most 100 kB) and whether each embed answers and lets the site show it (embeds). ' +
      'Returns {site_id, checked_at, summary:{ok, suggestions, warnings}, delivery:{status: passed|failed|not_measured, message, address, measured_at, checks, not_measured_here, script}, items:[{id, status, message, fix, guide, details?, links?, code?}]}. Items are warnings or suggestions, never blockers; a missing default share image is a suggestion. ' +
      'With delivery.status failed or not_measured the site does not count as ready to deliver; publishing is never stopped. passed is not enough either: LCP on a slow phone, the picture files of the logo and hero, and WebKit need a browser, so run scripts/typeroll/check_delivery.cjs from the site workspace on the published address. ' +
      'Run it before launch and after larger changes, then fix or record each open item. It reads the Cloudflare zone only when the existing connection already may; it never changes zone settings or content.',
    inputSchema: { version: versionParam },
    handler: withErrorBoundary(async (args, { client, siteId }) =>
      ok(await client.get(siteId, 'readiness', args.version ? { version: args.version } : undefined))),
  },
];
