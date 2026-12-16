import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { VERSION } from './version.js';
import { BUNDLED_WORKSPACE_TEMPLATES } from './bundled-content.js';
import { ApiError, TyperollClient } from './client.js';
import { isSecureApiUrl } from './api-url.js';

export const workspaceSchema = z.object({
  schema_version: z.literal(1),
  portal: z.string().url().refine(value => {
    const url = new URL(value);
    return !url.username && !url.password && !url.search && !url.hash && url.pathname === '/' && isSecureApiUrl(url);
  }, 'Use an HTTPS portal origin (HTTP is allowed only on loopback).'),
  organization_id: z.string().min(1).nullable(), site_id: z.string().min(1).nullable(),
  version: z.string().min(1), tool_mode: z.enum(['compact', 'full']),
}).strict();
export type Workspace = z.infer<typeof workspaceSchema>;
export const defaultWorkspace: Workspace = { schema_version: 1, portal: 'https://app.typeroll.com', organization_id: null, site_id: null, version: 'main', tool_mode: 'compact' };
const lockSchema = z.object({ schema_version: z.literal(1), generator_version: z.string(), files: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)) }).strict();
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const ignores = ['.typeroll/', '.env', '.env.*', '!.env.example', '.mcp.json', '.cursor/mcp.json', '.vscode/mcp.json', 'qa/reports/', 'sources/private/', '**/__pycache__/', 'scripts/typeroll/node_modules/'];
/**
 * Pictures, films, PDFs and archives belong in the Typeroll media library, not in Git. Added by
 * init but not required by doctor: an owner can keep one file with a `!path` line after them.
 */
const MEDIA_EXTENSIONS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'heic', 'heif', 'tif', 'tiff', 'bmp', 'svg', 'psd', 'mp4', 'mov', 'm4v', 'webm', 'avi', 'mkv', 'mp3', 'wav', 'pdf', 'zip', 'rar', '7z', 'tar', 'gz', 'tgz'];
export const mediaIgnores = MEDIA_EXTENSIONS.flatMap(extension => [`*.${extension}`, `*.${extension.toUpperCase()}`]).filter((rule, index, all) => all.indexOf(rule) === index);

export const agentInstructions = `# Working on this website

Read typeroll.json first, then workflows/ only when relevant. Confirm the portal,
Organization, Site and working Version before writes. This workspace is not the
generated publication repository. The CMS owns current content and configuration;
local sources are proposals unless the user explicitly adopts them.

## Site notebook

Editor knowledge is in the Site notebook on the server, not in this workspace:
the brief, voice, confirmed rules, decisions, sources, open questions, Page notes
and the work log. Every editor and agent of the Site reads the same notebook.
After select_site (or on connecting), call read_site_instructions: it returns the
agent instructions, editorial constraints, active rules, the voice document and
an index of the notebook. Read other parts with read_notebook_document and
list_notebook_entries, and record confirmed rules, decisions, sources and Page
notes with add_notebook_entry, update_notebook_entry and update_notebook_document.
Local files are for building: migration material, structure and design drafts,
scripts and QA evidence. Never keep something an editor needs only here.
notebook/ (from typeroll notebook pull) is a read-only snapshot for offline work.

## Guided start

When the owner needs guidance or a material decision is missing, start or resume
workflows/interview.md. Read the notebook and its open questions first; ask
one short question at a time and save progress in the notebook. Do not repeat confirmed questions
or treat silence as approval. For a complete brief, proceed directly to
workflows/new-site.md or workflows/migration.md. All kickoff prompts live here
in the workspace; public docs explain the flow and link to these source files.

## Discover only what the task needs

With compact MCP, search_tools then describe_tool; call_read_tool,
call_write_tool and call_admin_tool preserve the operation's effect. In full
mode use the named tools directly. Start with get_site/get_site_capabilities.
Use list_skills and read the relevant recipe. Request read_guide sections_only
before loading specific sections, not the complete manual at every connection.
Call read_app_documentation for enabled apps when needed. Provider docs are
reference material, not permission to deploy or send messages. Never commit
private app guides or cache them as permanent project instructions.
Public documentation: https://typeroll.com/docs/llms.txt

## Edit and verify

- Read current Pages, Content types, templates, partials and relevant block schemas.
- Read the Page's note and open questions in the notebook before editing
  (list_notebook_entries, kind page_note and question, with page_id); add a dated
  log line afterward. The notebook is never published.
- Use native editable blocks; document necessary exceptions and design decisions.
- Configure palette/font roles and design scales in site settings. Read workflows/design.md
  before styling blocks; run lint_design_tokens and document hardcoded exceptions.
- Discover get_composition_starter for qualified native starting layouts. Read one
  recipe at a time; map it to the actual schema. Never overwrite an existing
  template with a starter. Sections own gutters; avoid extra nested padding.
- Keep the same Version for reads, writes, references and previews. Larger work
  on an existing site starts with create_branch; record its returned ID in
  typeroll.json and reconnect the local MCP process. Hosted calls pass version
  explicitly; the hosted server cannot read this workspace file.
- Distinguish working copies, saved CMS content and deployed output. Save within
  the user's scope, review previews and deploy only when explicitly authorized.
- Preview your edits with get_preview_link include_working_copy: true for the
  changed Page (page_id or slug); for rendering checks and screenshots mint it
  with include_frame_url: true and use frame_url. Give people url, never frame_url. Save working copies before publishing.
- Before publishing, run trigger_deploy dry_run: true and read
  get_publication_impact. A publication ships everything saved on the Site,
  including other people's and other sessions' changes. If it lists changes you
  did not make, stop and find out whose they are. After an app version switch,
  dry-run and publish soon: live keeps the published version until then.
- Before a render_version upgrade, compare previews at the current and target
  version (tr-upgrade-rendering), not the live site afterwards.
- On your own computer, run request-heavy steps slowly: ISPs, routers and DNS
  can throttle rapid requests. Prefer a cloud session for large crawls, media
  copies and full-site checks (scripts/README.md).
- Check get_import_readiness before any import. For new uploads use signed direct
  upload/finalization. Never put image bytes or customer secrets in Git.
- Inspect desktop/mobile layouts and interaction states. Read changes back.
  Record exact version, tested pages, evidence and unresolved issues in qa/.
- The signed preview is for content and layout review. Verify embeds, consent,
  analytics, fonts and measured design checks on the published test address.
- Publish one Site at a time per Organization: all Sites share one build engine.
- Record Typeroll defects in qa/typeroll-platform-feedback.md. Do not resume
  affected publishing until the fix is confirmed live.
- Never edit generated publishing source to change CMS content. Do not overwrite
  current CMS or owner answers from an old local snapshot.

## Migrations

Use the skill typeroll-migrate: six steps with saved results, where the owner
approves the content model before anything is imported and the prototype before
everything is. Decide the content type and template of every page before you
create any. typeroll-migrate-sources covers APIs and exports. They are in
.claude/skills and .agents/skills with the same text. Read tr-migration-evidence
first; tr-migrate-wp, tr-import-url, tr-migrate-astro and tr-migrate-multisite hold the platform's rules per source.
Record text_intent and design_intent separately as preserve or renew, as
notebook decisions with scope migration; design includes images. Ask if either is unclear. Standard blocks first, reviewed
custom types next, documented HTML exceptions last. Preserve or meaningfully
redirect every old public URL. Import completion is not block reconstruction
or launch acceptance. A migration is finished only when no media or Page has
failed, or each failure is reviewed and accepted. Compare text and design/images separately: preserved dimensions to the source,
renewed dimensions to their approved brief. New design never permits rewriting preserved text.
workflows/migration.md has the kickoff prompt. Read scripts/README.md for version-bound
pre-deploy and hosted QA tools. Follow workflows/design.md for layout defaults.

## Project rules and search strategy

Record the owner's confirmed rules as notebook rules with who confirmed them; put
approved search intent, topic coverage and URL/indexing strategy in the notebook's
seo document. These are project decisions, not CMS settings or permission to
publish. If a request conflicts with an agreed rule, ask and record the resulting
decision; a changed rule supersedes the old one.
Use workflows/README.md to find the relevant routine, not load every recipe.

## Everyday requests

- Links, images, menus, settings, analytics and site-wide changes: read the
  tr-edit-site recipe. Shared content becomes one global block, not N edits.
- FAQ, recipe and event pages: add_faq_schema, add_recipe_schema and
  add_event_schema build validated JSON-LD (see tr-seo); don't hand-write it.
- A blank site or the starter design: tr-starter-design lists its variables.
- The portal's built-in AI is optional. When an AI workflow (site planning,
  content generation or improvement, schema markup) reports ai_not_enabled,
  do the work yourself with the recipe it names and say so; don't retry.

Store credentials in the client's private settings or injected environment.
Run the workspace doctor after setup and after changing the binding.
`;
/** Each skill has one source text; Claude Code and Codex read it from their own folder. */
const bundledFiles = Object.fromEntries(Object.entries(BUNDLED_WORKSPACE_TEMPLATES).flatMap(([name, content]) => {
  const skill = /^skills\/([a-z0-9-]+)\.md$/.exec(name)?.[1];
  return skill ? [[`.claude/skills/${skill}/SKILL.md`, content], [`.agents/skills/${skill}/SKILL.md`, content]] : [[name, content]];
}));
export const workspaceTemplates: Record<string, string> = {
  ...bundledFiles,
  'AGENTS.md': agentInstructions,
  'CLAUDE.md': 'Read and follow the project instructions:\n\n@AGENTS.md\n',
  'README.md': `# Website workspace\n\nKeep building material here: migration material, structure and design drafts, scripts and QA evidence. Edit the website through Typeroll CMS. Editor knowledge (brief, voice, rules, decisions, sources, Page notes and the work log) lives in the Site notebook on the server; agents read it with read_site_instructions and the notebook MCP tools.\n\n1. Read AGENTS.md. For guidance, ask your agent to start or resume workflows/interview.md. Otherwise use workflows/new-site.md or workflows/migration.md. Confirmed goals, rules, decisions and SEO strategy go into the notebook; for migrations, record text and design/image choices as separate decisions.\n2. Connect hosted MCP at https://app.typeroll.com/api/mcp?tools=compact.\n3. Use an Organization key to create a site, or select an existing one.\n4. Record its IDs and working version in typeroll.json. No secrets belong there.\n5. Run npx @typeroll/mcp-server doctor . (inject TYPEROLL_API_KEY privately).\n\nStart guide: https://typeroll.com/docs/getting-started/agent-workspace/\n\nUpdate the generated scaffold with npx @typeroll/mcp-server init . --update.\nEdited files are preserved and reported for manual reconciliation. Optional local\nrecipes: init . --recipes. They are reference Markdown, not automatically loaded.\n\nAn older workspace with brief/, decisions.md, sources/ or pages/ notes: run npx @typeroll/mcp-server notebook import . --dry-run, then without --dry-run, to move them to the notebook once. notebook pull . writes a read-only snapshot to notebook/ for offline agents.\n`,
  'workflows/README.md': "# Project routines\n\nRead only the relevant routine and discover current tool schemas through MCP.\nThe CMS owns current content and configuration. The Site notebook (read_site_instructions and the notebook tools) owns the brief, voice, rules, decisions, sources and Page notes. These files hold building material.\n\n| Task | Project context | On-demand recipe |\n| --- | --- | --- |\n| Guided start | workflows/interview.md, notebook documents and open questions | Ask one question at a time; resume confirmed answers |\n| New website | workflows/new-site.md, notebook brief, voice and content_plan | tr-new-site, tr-starter-design |\n| Migration | workflows/migration.md, migration/brief.md, qa/migration/ | The skill typeroll-migrate, with tr-migration-evidence |\n| Everyday editing | Active rules and the Page's note in the notebook, and the Page | tr-edit-site |\n| Page notes and review | Notebook page_note and question entries for the Page | Read before edits; add a dated log line afterward |\n| SEO | Notebook seo document and current site settings | tr-seo |\n| New reusable block | Design rules and decisions in the notebook, workflows/design.md | tr-custom-blocks |\n| Verification and publication | qa/checklist.md, notebook decisions | Current preview/deploy tools and publishing readiness |\n| Launch | qa/checklist.md (Launch) | read_site_readiness, tr-seo |\n\nAdd project-specific routines here with inputs, steps, acceptance evidence and approval boundaries. Do not copy the complete Typeroll manual or private app guides. Discover enabled app guidance with read_app_documentation. Load a recipe when needed so instructions stay current and context stays small.\n",
};

export async function readWorkspace(dir: string): Promise<Workspace> {
  try { return workspaceSchema.parse(JSON.parse(await fs.readFile(path.join(dir, 'typeroll.json'), 'utf8'))); }
  catch { throw new Error('Invalid or missing typeroll.json. Run init and use its documented non-secret fields.'); }
}

/** Reject linked destinations, including linked ancestor folders inside the workspace. */
export async function safeDestination(dir: string, relative: string) {
  if (path.isAbsolute(relative) || relative.split(/[\\/]/).some(part => part === '..')) throw new Error('Unsafe workspace path');
  let target = dir;
  for (const part of relative.split('/')) {
    target = path.join(target, part);
    const stat = await fs.lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
    if (stat?.isSymbolicLink()) throw new Error(`Refusing linked workspace path: ${relative}`);
  }
  return target;
}

/** The generated files' hashes from typeroll.lock.json, or none. */
export async function readLockFiles(dir: string): Promise<Record<string, string>> {
  try { return lockSchema.parse(JSON.parse(await fs.readFile(path.join(dir, 'typeroll.lock.json'), 'utf8'))).files; }
  catch { return {}; }
}

export async function writeWorkspaceFiles(dir: string, templates: Record<string, string>, update: boolean) {
  await fs.mkdir(dir, { recursive: true });
  const root = await fs.realpath(dir);
  const lockFile = await safeDestination(root, 'typeroll.lock.json');
  let previous: z.infer<typeof lockSchema> = { schema_version: 1, generator_version: VERSION, files: {} };
  try { previous = lockSchema.parse(JSON.parse(await fs.readFile(lockFile, 'utf8'))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Invalid typeroll.lock.json; restore it before updating.'); }
  // Validate every destination before performing any writes.
  for (const name of [...Object.keys(templates), '.gitignore']) await safeDestination(root, name);
  const results: Array<{ path: string; action: 'created' | 'updated' | 'kept' | 'modified' }> = [];
  const files = { ...previous.files };
  for (const [name, content] of Object.entries(templates)) {
    const target = path.join(root, name);
    const existing = await fs.readFile(target, 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
    if (existing !== null && existing !== content && (!update || hash(existing) !== previous.files[name])) {
      results.push({ path: name, action: 'modified' }); continue;
    }
    if (existing !== content) {
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, content, { mode: 0o600 });
    }
    files[name] = hash(content);
    results.push({ path: name, action: existing === content ? 'kept' : existing === null ? 'created' : 'updated' });
  }
  const ignoreFile = path.join(root, '.gitignore');
  const current = await fs.readFile(ignoreFile, 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; return ''; });
  const lines = current.split(/\r?\n/);
  const missing = ignores.filter(rule => !lines.includes(rule));
  const media = mediaIgnores.filter(rule => !lines.includes(rule));
  const blocks = [
    ...(missing.length ? ['# Typeroll workspace private files\n' + missing.join('\n')] : []),
    ...(media.length ? ['# Media: upload it to the Typeroll media library instead. To keep one file in Git,\n# add a line with ! and its path after these.\n' + media.join('\n')] : []),
  ];
  if (blocks.length) await fs.writeFile(ignoreFile, current + (current && !current.endsWith('\n') ? '\n' : '') + blocks.map(block => '\n' + block + '\n').join(''));
  // Config is always user-owned, never replaced by an update.
  delete files['typeroll.json'];
  await fs.writeFile(lockFile, JSON.stringify({ schema_version: 1, generator_version: VERSION, files }, null, 2) + '\n');
  return results;
}

/** The hosted Typeroll Cloud portal: the only origin trusted from typeroll.json alone. */
export const OFFICIAL_PORTAL_ORIGIN = 'https://app.typeroll.com';

/** Raised before any credential is sent when the committed portal is not confirmed by the environment. */
export class UntrustedPortalError extends Error {}

/**
 * typeroll.json is committed and can be changed by anyone who can open a pull
 * request, so its portal alone never receives the injected API key. Another
 * origin must be confirmed through the private TYPEROLL_API_URL setting.
 */
export function assertTrustedPortal(config: Workspace, env: NodeJS.ProcessEnv) {
  const portal = config.portal.replace(/\/$/, '');
  const confirmed = env.TYPEROLL_API_URL?.trim().replace(/\/$/, '');
  if (confirmed) {
    if (confirmed !== portal) throw new Error('TYPEROLL_API_URL conflicts with typeroll.json.');
    return;
  }
  if (portal !== OFFICIAL_PORTAL_ORIGIN) {
    throw new UntrustedPortalError(`typeroll.json names the portal ${portal}. The API key is sent only to ${OFFICIAL_PORTAL_ORIGIN} unless you confirm another portal: set TYPEROLL_API_URL=${portal} in your private client settings or environment.`);
  }
}

export function workspaceClient(config: Workspace, env: NodeJS.ProcessEnv, fetchImpl?: typeof fetch) {
  if (!env.TYPEROLL_API_KEY) throw new Error('Inject TYPEROLL_API_KEY through private client settings or the environment.');
  assertTrustedPortal(config, env);
  if (env.TYPEROLL_SITE_ID && env.TYPEROLL_SITE_ID !== config.site_id) throw new Error('TYPEROLL_SITE_ID conflicts with typeroll.json.');
  return new TyperollClient({ baseUrl: config.portal, apiKey: env.TYPEROLL_API_KEY, defaultVersion: config.version, fetchImpl });
}

export async function verifyWorkspaceBinding(config: Workspace, client: TyperollClient) {
  if (!config.site_id || !config.organization_id) throw new Error('Set site_id and organization_id before starting a bound workspace connection.');
  const site = await client.get<{ id: string; version_id: string; organization_id?: string }>(config.site_id, '');
  if (site.id !== config.site_id || site.version_id !== config.version || site.organization_id !== config.organization_id) throw new Error('Portal Site, Organization or Version does not match typeroll.json. Run doctor before editing.');
}

const HOSTED_MCP_CHECK = 'Skipped, not failed: no TYPEROLL_API_KEY in this environment. With hosted MCP, check the connection there: call get_site and confirm that its id, organization_id and version_id equal site_id, organization_id and version in typeroll.json. To check it here, inject TYPEROLL_API_KEY privately and run doctor again.';

export async function doctor(dir: string, offline: boolean, env: NodeJS.ProcessEnv = process.env, fetchImpl?: typeof fetch) {
  const checks: Array<{ check: string; status: 'passed' | 'required' | 'not_checked'; message: string }> = [];
  const config = await readWorkspace(dir);
  checks.push({ check: 'workspace', status: 'passed', message: 'Valid non-secret workspace configuration.' });
  const ignore = await fs.readFile(path.join(dir, '.gitignore'), 'utf8').catch(() => '');
  checks.push({ check: 'ignore_entries', status: ignores.every(rule => ignore.split(/\r?\n/).includes(rule)) ? 'passed' : 'required', message: 'Checks required .gitignore entries only. Run init if missing; inspect overriding rules and already tracked files separately.' });
  if (!config.site_id) checks.push({ check: 'site', status: 'required', message: 'Create/select a Site through hosted MCP or the portal, then set site_id in typeroll.json.' });
  if (offline) checks.push({ check: 'connection', status: 'not_checked', message: 'Offline check: authentication, permissions, Version and readiness were not checked.' });
  // Hosted MCP signs in with OAuth and needs no key here: skipping the check is not a failure.
  else if (!env.TYPEROLL_API_KEY) checks.push({ check: 'connection', status: 'not_checked', message: HOSTED_MCP_CHECK });
  else {
    try {
      const client = workspaceClient(config, env, fetchImpl);
      await client.rootGet('sites');
      checks.push({ check: 'authentication', status: 'passed', message: 'The portal accepted the credential.' });
      if (config.site_id) {
        const site = await client.get<{ id: string; version_id: string; organization_id?: string }>(config.site_id, '');
        if (site.id !== config.site_id || site.version_id !== config.version) throw new Error('Site or Version differs from the workspace binding.');
        checks.push({ check: 'site_version', status: 'passed', message: 'Site and Version match the workspace.' });
        checks.push({ check: 'organization', status: config.organization_id && config.organization_id === site.organization_id ? 'passed' : 'required', message: site.organization_id ? `Confirm organization_id matches ${site.organization_id}.` : 'This portal does not return the Site Organization ID; verify it before writes.' });
        await client.get(config.site_id, 'capabilities');
        checks.push({ check: 'capabilities', status: 'passed', message: 'Capabilities are readable. Read relevant block schemas and app documentation on demand.' });
      }
      checks.push({ check: 'writes_and_publishing', status: 'not_checked', message: 'Read-only doctor. No edits, media transfer, app activation or publication was attempted; check publishing/import readiness for those tasks.' });
    } catch (error) {
      checks.push({ check: 'connection', status: 'required', message: error instanceof ApiError ? `The connection failed: portal HTTP ${error.status}. Check credential scope, portal and Site/Version.` : error instanceof UntrustedPortalError ? error.message : 'The connection failed. Check injected credentials, matching environment, network and Site/Version.' });
    }
  }
  return { passed: !checks.some(check => check.status === 'required'), generator_version: VERSION, checks };
}
