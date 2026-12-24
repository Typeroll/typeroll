// Workflow tools — the portal's server-side workflows (WordPress migration,
// AI site planning, SEO / link / performance audits, content generation and
// improvement, schema markup, URL parity, rebuild & deploy) and creating a
// Site together with its first workflow.

import { z } from 'zod';
import { ok, versionParam, withErrorBoundary, type ToolDef } from './helpers.js';
import { definedFields, newSiteFields } from './sites.js';

// Run by the portal with the Organization's own AI key; without access for the
// Site the run fails with failure_code ai_not_enabled. The agent then does the
// work itself with the named recipe instead of retrying.
const AI_WORKFLOWS = 'AI workflows — site_planning, content_generation, content_improvement and schema_markup — call the model with the Organization\'s own AI key and need AI access for this Site; without it the run fails with failure_code "ai_not_enabled" (failure_reason: the AI assistant is not enabled for this site). Do not retry or work around it: you are an AI agent, so do the same work yourself and tell the user you did — site_planning: tr-new-site (propose the page structure, get approval, then build); content_generation: tr-content-write (draft page); content_improvement: tr-content-write on the weakest published pages (thin text, missing seo_title/seo_description, stale), as unsaved drafts for review; schema_markup: tr-seo step 5 (add_faq_schema, add_recipe_schema, add_event_schema or json_ld). seo_audit still runs without AI and returns its issue list unprioritized. Enabling the portal AI is the Organization owner\'s or admin\'s choice, never a prerequisite for you.';

// Runs execute in the portal process; a restart (a deploy) stops them. Reads
// close a run with no heartbeat for 10 minutes as workflow_interrupted.
const INTERRUPTED = 'failure_code "workflow_interrupted" means the run stopped making progress (no heartbeat for over 10 minutes, usually because the service restarted) and will not continue: tell the user, then start_workflow again; work saved before it stopped stays saved. A run that is still running keeps a recent heartbeat_at, however slowly it progresses.';

const WORKFLOW_TYPES = [
  'migration', 'site_planning', 'seo_audit', 'content_improvement', 'link_check',
  'performance_audit', 'content_generation', 'schema_markup', 'url_parity', 'rebuild_deploy',
] as const;

export const workflowTools: ToolDef[] = [
  {
    name: 'list_workflows',
    description: 'List the workflow types this Site can run (label, description, steps, required_permission) and its most recent runs with status. Read only. Migration, site planning and URL parity pause for review; check get_workflow for paused_for_review. A run left running after a service restart is reported failed with failure_code workflow_interrupted. Site planning, content generation, content improvement and schema markup need the Organization\'s AI key for this Site (see start_workflow).',
    inputSchema: { limit: z.number().int().min(1).max(100).optional() },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, 'workflows', args.limit ? { limit: args.limit } : undefined))),
  },
  {
    name: 'start_workflow',
    description: 'Start a server-side workflow on this Site; it runs in the background and returns workflow_id. Poll get_workflow. Config per type (same fields as the portal form): migration { wp_url, helper_api_key? } (needs verified organization import storage); site_planning { business_description }; content_generation { topic, tone?, audience? }; content_improvement { limit? }; url_parity { target_origin?, source_origin?, check_source?, statuses? }; rebuild_deploy { environment: staging | production, confirm_live_domains? } (queues a publication like trigger_deploy; its result carries job_id for get_deploy_status. Production on a cut-over site publishes to its live domain and needs confirm_live_domains: true after owner approval); seo_audit, link_check, performance_audit and schema_markup take none. Needs write permission; rebuild_deploy publishes and also needs the publish capability (admin permission holds it unless an external access provider grants capabilities). Workflows that change content write to the given version (default main) — get the user\'s agreement first. ' + AI_WORKFLOWS,
    inputSchema: {
      type: z.enum(WORKFLOW_TYPES),
      config: z.record(z.string(), z.unknown()).optional(),
      version: versionParam,
    },
    handler: withErrorBoundary(async (args, { client, siteId }) =>
      ok(await client.post(siteId, 'workflows', { type: args.type, config: args.config }, args.version ? { version: args.version } : undefined))),
  },
  {
    name: 'get_workflow',
    description: 'Read one workflow run: status (pending | running | paused_for_review | completed | failed | cancelled), current step, progress, log, review_message/review_data when paused, results, failure_reason and failure_code (newer Core; older Core reports failure_reason only). Credential config is masked. failure_code "ai_not_enabled" (or a failure_reason saying the AI assistant is not enabled for this site) means the Site has no portal AI access: do the work yourself with the recipe named in start_workflow instead of retrying. ' + INTERRUPTED,
    inputSchema: { workflow_id: z.string() },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, `workflows/${encodeURIComponent(args.workflow_id)}`))),
  },
  {
    name: 'approve_workflow',
    description: 'Approve the review gate of a run that is paused_for_review; it resumes from the next step in the background. Show the user review_message and review_data from get_workflow and get their approval first — approval is theirs to give, not the tool\'s. Write permission; any other status returns 409.',
    inputSchema: { workflow_id: z.string() },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, `workflows/${encodeURIComponent(args.workflow_id)}/approve`))),
  },
  {
    name: 'cancel_workflow',
    description: 'Cancel a run that is pending, running or paused_for_review; it is recorded as status cancelled and continues no further (a step already in flight may finish its current work, but nothing more is recorded; changes it already saved stay). Use it when the user wants to stop a run or start over. Needs the permission that starting the type needs (write; for rebuild_deploy also the publish capability). A finished run (completed, failed, cancelled) returns 409. Returns the cancelled run.',
    inputSchema: { workflow_id: z.string() },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, `workflows/${encodeURIComponent(args.workflow_id)}/cancel`))),
  },
  {
    name: 'create_site_and_migrate',
    noSite: true,
    description: 'Create a new Site in the Organization and start a WordPress migration into it, like "Migrate from WordPress" on the portal\'s New site page. Works with a personal connection (organization_id) or an organization API key, not a key bound to one site, and needs verified organization import storage (409 import_storage_required otherwise — nothing is created). Returns site and workflow ids; poll get_workflow with that site_id. Run get_migration_readiness on the new Site if you need the preflight first. Optional `id` and `language` work as in create_site; any other field is refused.',
    inputSchema: {
      name: z.string().min(1).describe('Site display name; slugified into the Site id unless `id` is given.'),
      ...newSiteFields,
      wp_url: z.string().url().describe('Public WordPress address, e.g. https://oldsite.example.'),
      helper_api_key: z.string().optional().describe('Typeroll Helper plugin key from the WordPress admin, if installed. Stored for the run and never returned.'),
    },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost('sites/create-and-migrate', definedFields(args)))),
  },
  {
    name: 'create_site_and_plan',
    noSite: true,
    description: 'Create a new Site in the Organization and start AI site planning from a business description, like "Plan a new site with AI" on the New site page. Works with a personal connection (organization_id) or an organization API key, not a key bound to one site. Needs the Organization\'s own AI key with site access "all" (read_organization_ai_settings); otherwise it answers 403 ai_not_enabled and creates nothing — then create_site a blank Site and plan it yourself with tr-new-site (propose the pages, get the user\'s approval, build), and say that you did; enabling the portal AI is the owner\'s or admin\'s choice, not a prerequisite. The plan pauses for review: read it with get_workflow and approve_workflow only after the user agrees. Optional `id` and `language` work as in create_site; any other field is refused.',
    inputSchema: {
      name: z.string().min(1).describe('Site display name; slugified into the Site id unless `id` is given.'),
      ...newSiteFields,
      business_description: z.string().min(1).describe('What the business does, for whom, and what sets it apart.'),
    },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPost('sites/create-and-plan', definedFields(args)))),
  },
];
