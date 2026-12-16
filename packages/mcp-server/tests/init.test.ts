import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runInit, runInitCli } from '../src/init.js';
import { LEGACY_NOTEBOOK_TEMPLATES } from '../src/legacy-workspace.js';
import { workspaceTemplates } from '../src/workspace.js';
import { doctor, readWorkspace, defaultWorkspace, writeWorkspaceFiles, workspaceClient, workspaceSchema, verifyWorkspaceBinding, UntrustedPortalError, ignores, mediaIgnores } from '../src/workspace.js';

describe('agent-neutral workspace', () => {
  let dir: string;
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tr-workspace-')); });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });
  const read = (name: string) => fs.readFile(path.join(dir, name), 'utf8');
  it('creates a small non-secret scaffold with on-demand recipes and no client lock-in', async () => {
    await runInit({ dir });
    // The migration skills have one text, placed where Claude Code and Codex look for skills.
    const names = ['typeroll-migrate', 'typeroll-migrate-sources'];
    for (const folder of ['.claude', '.agents']) expect((await fs.readdir(path.join(dir, folder, 'skills'))).sort()).toEqual(names);
    expect(await fs.readdir(path.join(dir, '.claude'))).toEqual(['skills']);
    for (const name of names) {
      const text = await read(`.claude/skills/${name}/SKILL.md`);
      expect(text).toBe(await read(`.agents/skills/${name}/SKILL.md`));
      expect(text).toContain(`name: ${name}\n`);
      expect(text.length).toBeLessThan(6000);
      // Scripts a skill names exist.
      for (const [, script] of text.matchAll(/\b([a-z_]+\.(?:py|cjs))\b/g)) await fs.access(path.join(dir, 'scripts/typeroll', script!));
    }
    expect(await read('CLAUDE.md')).toContain('@AGENTS.md');
    expect(await fs.readdir(dir)).not.toContain('skills');
    expect(await fs.readdir(dir)).not.toContain('typeroll-skills');
    expect(await readWorkspace(dir)).toEqual(defaultWorkspace);
    expect(await read('AGENTS.md')).toContain('describe_tool');
    expect(await read('AGENTS.md')).not.toContain('loads them automatically');
    // Help that used to live only in the portal chat reaches the workspace agent.
    for (const pointer of ['tr-edit-site', 'add_faq_schema', 'tr-starter-design', 'ai_not_enabled', 'tr-migration-evidence', 'tr-migrate-wp', 'tr-import-url', 'typeroll-migrate']) expect(await read('AGENTS.md')).toContain(pointer);
    expect(await read('.gitignore')).toContain('.mcp.json');
    expect(await read('.gitignore')).toContain('.env');
    // Editor knowledge lives in the Site notebook on the server, not in the workspace.
    for (const gone of ['brief', 'decisions.md', 'sources', 'pages']) expect(await fs.readdir(dir)).not.toContain(gone);
    for (const pointer of ['read_site_instructions', 'Site notebook', 'add_notebook_entry', 'Local files are for building']) expect(await read('AGENTS.md')).toContain(pointer);
    expect(await read('AGENTS.md')).not.toMatch(/brief\/|decisions\.md|pages\/ notes/);
    expect(await read('migration/brief.md')).toContain('text_intent and design_intent');
    expect(await read('migration/brief.md')).toContain('notebook decisions');
    expect(await read('.gitignore')).toContain('sources/private/');
    expect(await read('AGENTS.md')).toContain('workflows/interview.md');
    expect(await read('workflows/new-site.md')).toContain('Create [website]');
    expect(await read('scripts/typeroll/trlib.py')).toContain('organization_id');
    expect(await read('scripts/README.md')).toContain('check_unsaved.py');
    expect(await read('qa/checklist.md')).toContain('check_url_parity.py');
    expect(await read('workflows/design.md')).toContain('last_row: start');
  });
  it('preserves edited files and configuration while updating unchanged managed templates', async () => {
    await writeWorkspaceFiles(dir, { 'AGENTS.md': 'old', 'brief/site.md': 'original' }, false);
    await fs.writeFile(path.join(dir, 'brief/site.md'), 'customer brief');
    await fs.writeFile(path.join(dir, 'typeroll.json'), JSON.stringify({ ...defaultWorkspace, site_id: 'selected' }));
    const result = await writeWorkspaceFiles(dir, { 'AGENTS.md': 'new', 'brief/site.md': 'new defaults', 'typeroll.json': JSON.stringify(defaultWorkspace) }, true);
    expect(await read('AGENTS.md')).toBe('new');
    expect(await read('brief/site.md')).toBe('customer brief');
    expect((await readWorkspace(dir)).site_id).toBe('selected');
    expect(result.find(row => row.path === 'brief/site.md')?.action).toBe('modified');
  });
  it('keeps an older workspace\'s brief, decisions and Page notes and points at notebook import', async () => {
    await writeWorkspaceFiles(dir, { 'AGENTS.md': 'Previous starter', ...Object.fromEntries(Object.entries(LEGACY_NOTEBOOK_TEMPLATES).filter(([name]) => name !== 'brief/rules.md')) }, false);
    await fs.mkdir(path.join(dir, 'brief'), { recursive: true });
    await fs.writeFile(path.join(dir, 'brief/rules.md'), 'Keep approved legal copy unchanged.');
    await fs.writeFile(path.join(dir, 'brief/seo.md'), 'Preserve our existing article URLs.');
    await fs.writeFile(path.join(dir, 'brief/interview.md'), 'Text: preserve. Design: renew. Next question: images to retain.');
    await fs.mkdir(path.join(dir, 'pages'), { recursive: true });
    await fs.writeFile(path.join(dir, 'pages/home.md'), '## Purpose\n\nBookings.\n');
    await fs.writeFile(path.join(dir, 'pages/index.md'), '# Page notes index\n');
    const result = await runInit({ dir, update: true });
    expect(await read('brief/rules.md')).toBe('Keep approved legal copy unchanged.');
    expect(await read('brief/seo.md')).toBe('Preserve our existing article URLs.');
    expect(await read('brief/interview.md')).toBe('Text: preserve. Design: renew. Next question: images to retain.');
    // Untouched templates (brief/site.md, decisions.md, sources/README.md) stay and are not reported.
    expect(await read('decisions.md')).toBe(LEGACY_NOTEBOOK_TEMPLATES['decisions.md']);
    expect(result.notebook_import).toEqual(['brief/interview.md', 'brief/rules.md', 'brief/seo.md', 'pages/home.md']);
    const logs: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation(text => { logs.push(String(text)); });
    try { expect(await runInitCli([dir, '--update'])).toBe(0); } finally { log.mockRestore(); }
    expect(logs.join('\n')).toMatch(/brief\/rules\.md.*typeroll notebook import .* --dry-run/s);
    expect(await read('workflows/migration.md')).toContain('Migrate [source URL]');
    expect(await read('workflows/migration.md')).toContain('no manual editor conversion');
    expect(await read('workflows/README.md')).toContain('tr-seo');
    expect(await read('AGENTS.md')).toContain('read_site_instructions');
  });
  it('reports nothing to import in a new workspace', async () => {
    expect((await runInit({ dir })).notebook_import).toBeUndefined();
  });
  it('reruns without duplicating ignore rules and keeps existing untracked agent instructions', async () => {
    await fs.writeFile(path.join(dir, 'AGENTS.md'), 'My project rules');
    await runInit({ dir }); const ignore = await read('.gitignore');
    await runInit({ dir, update: true });
    expect(await read('AGENTS.md')).toBe('My project rules');
    expect(await read('.gitignore')).toBe(ignore);
  });
  it('ignores media files by default, keeps an owner exception and does not require the media rules', async () => {
    await fs.writeFile(path.join(dir, '.gitignore'), 'node_modules/\n!brief/logo.svg\n');
    await runInit({ dir });
    const lines = (await read('.gitignore')).split('\n');
    for (const rule of ['*.jpg', '*.JPG', '*.jpeg', '*.png', '*.webp', '*.svg', '*.mp4', '*.mov', '*.pdf', '*.PDF', '*.zip', '*.tar', '*.gz']) expect(lines).toContain(rule);
    expect(lines.slice(0, 2)).toEqual(['node_modules/', '!brief/logo.svg']);
    expect(lines.filter(line => line === '*.jpg')).toHaveLength(1);
    // Templates the workspace ships are never ignored by these rules.
    for (const name of Object.keys(workspaceTemplates)) expect(mediaIgnores.some(rule => name.toLowerCase().endsWith(rule.slice(1).toLowerCase()))).toBe(false);
    await runInit({ dir, update: true });
    expect((await read('.gitignore')).split('\n').filter(line => line === '*.png')).toHaveLength(1);
    // A workspace from before the media rules still passes doctor's ignore check.
    await fs.writeFile(path.join(dir, '.gitignore'), ignores.join('\n') + '\n');
    const report = await doctor(dir, true, {});
    expect(report.checks.find(row => row.check === 'ignore_entries')?.status).toBe('passed');
  });
  it.each(['claude', 'cursor', 'vscode'] as const)('writes opt-in %s configuration without keys and preserves custom servers', async client => {
    const file = client === 'claude' ? '.mcp.json' : client === 'cursor' ? '.cursor/mcp.json' : '.vscode/mcp.json';
    await runInit({ dir, client });
    expect(await read(file)).toContain('workspace-mcp');
    expect(await read(file)).not.toContain('API_KEY');
    await fs.writeFile(path.join(dir, file), '{"custom":"preserve me"}');
    const updated = await runInit({ dir, client, update: true });
    expect(await read(file)).toBe('{"custom":"preserve me"}');
    expect(updated.files.find(row => row.path === file)?.action).toBe('modified');
  });
  it('installs optional recipes into a neutral directory and preserves edits on update', async () => {
    const source = path.join(dir, 'fixture'); await fs.mkdir(source);
    await fs.writeFile(path.join(source, 'tr-new-site.md'), 'v1');
    await runInit({ dir, recipes: true, sourceDir: source });
    await fs.writeFile(path.join(source, 'tr-new-site.md'), 'v2');
    await runInit({ dir, recipes: true, sourceDir: source, update: true });
    expect(await read('typeroll-skills/tr-new-site.md')).toBe('v2');
    await fs.writeFile(path.join(dir, 'typeroll-skills/tr-new-site.md'), 'custom');
    await runInit({ dir, recipes: true, sourceDir: source, update: true });
    expect(await read('typeroll-skills/tr-new-site.md')).toBe('custom');
  });
  it('rejects symlink destinations before writing scaffold files', async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'tr-outside-'));
    try {
      await fs.symlink(outside, path.join(dir, 'workflows'));
      await expect(runInit({ dir })).rejects.toThrow(/linked/);
      expect(await fs.readdir(outside)).toEqual([]);
      expect(await fs.readdir(dir)).toEqual(['workflows']);
    } finally { await fs.rm(outside, { recursive: true, force: true }); }
  });
  it('rejects unknown flags and unsafe credential-bearing portal config', async () => {
    expect(await runInitCli([dir, '--force'])).toBe(1);
    expect(workspaceSchema.safeParse({ ...defaultWorkspace, api_key: 'secret' }).success).toBe(false);
    expect(workspaceSchema.safeParse({ ...defaultWorkspace, portal: 'https://user:secret@example.com' }).success).toBe(false);
    expect(workspaceSchema.safeParse({ ...defaultWorkspace, portal: 'http://example.com' }).success).toBe(false);
  });
  it('checks the actual Site, Organization and Version with GETs only, without exposing credentials', async () => {
    await runInit({ dir });
    await fs.writeFile(path.join(dir, 'typeroll.json'), JSON.stringify({ ...defaultWorkspace, site_id: 'site', organization_id: 'org', version: 'draft-branch' }));
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(init?.method).toBe('GET'); calls.push(String(input));
      return Response.json(String(input).includes('/site/') && !String(input).includes('capabilities') ? { id: 'site', organization_id: 'org', version_id: 'draft-branch' } : { sites: [], supported: true });
    };
    const report = await doctor(dir, false, { TYPEROLL_API_KEY: 'test-secret' }, fetchImpl);
    expect(report.passed).toBe(true);
    expect(calls.filter(url => url.includes('/site/')).every(url => url.includes('version=draft-branch'))).toBe(true);
    expect(JSON.stringify(report)).not.toContain('test-secret');
    expect(report.checks.find(row => row.check === 'writes_and_publishing')?.status).toBe('not_checked');
    const mismatch = await doctor(dir, false, { TYPEROLL_API_KEY: 'test-secret' }, async () => Response.json({ id: 'other' }));
    expect(mismatch.passed).toBe(false);
  });
  it('refuses a bound MCP session when the portal Organization does not match', async () => {
    const config = { ...defaultWorkspace, site_id: 'site', organization_id: 'expected' };
    const client = workspaceClient(config, { TYPEROLL_API_KEY: 'synthetic' }, async () => Response.json({ id: 'site', version_id: 'main', organization_id: 'other' }));
    await expect(verifyWorkspaceBinding(config, client)).rejects.toThrow(/does not match/);
  });
  it('never sends the key to a committed non-default portal unless TYPEROLL_API_URL confirms it', async () => {
    await runInit({ dir });
    const forked = { ...defaultWorkspace, portal: 'https://attacker.example', site_id: 'site', organization_id: 'org' };
    await fs.writeFile(path.join(dir, 'typeroll.json'), JSON.stringify(forked));
    let requests = 0;
    const fetchImpl: typeof fetch = async () => { requests++; return Response.json({ id: 'site', organization_id: 'org', version_id: 'main' }); };
    expect(() => workspaceClient(forked, { TYPEROLL_API_KEY: 'secret' }, fetchImpl)).toThrow(UntrustedPortalError);
    expect(() => workspaceClient(forked, { TYPEROLL_API_KEY: 'secret' }, fetchImpl)).toThrow(/set TYPEROLL_API_URL=https:\/\/attacker\.example/);
    const report = await doctor(dir, false, { TYPEROLL_API_KEY: 'secret' }, fetchImpl);
    expect(requests).toBe(0);
    expect(report.passed).toBe(false);
    expect(report.checks.find(row => row.check === 'connection')?.message).toMatch(/TYPEROLL_API_URL/);
    const confirmed = await doctor(dir, false, { TYPEROLL_API_KEY: 'secret', TYPEROLL_API_URL: 'https://attacker.example/' }, fetchImpl);
    expect(requests).toBeGreaterThan(0);
    expect(confirmed.checks.find(row => row.check === 'authentication')?.status).toBe('passed');
  });
  it('skips the connection without a key instead of failing it, and says how to check it through hosted MCP', async () => {
    await runInit({ dir });
    await fs.writeFile(path.join(dir, 'typeroll.json'), JSON.stringify({ ...defaultWorkspace, site_id: 'site', organization_id: 'org' }));
    let requests = 0;
    const report = await doctor(dir, false, {}, async () => { requests++; return Response.json({}); });
    expect(requests).toBe(0);
    const connection = report.checks.find(row => row.check === 'connection');
    expect(connection?.status).toBe('not_checked');
    expect(connection?.message).toMatch(/Skipped, not failed: no TYPEROLL_API_KEY/);
    expect(connection?.message).toMatch(/get_site/);
    expect(report.passed).toBe(true);
    // An empty site_id is still required, with or without a key.
    await fs.writeFile(path.join(dir, 'typeroll.json'), JSON.stringify(defaultWorkspace));
    expect((await doctor(dir, false, {})).passed).toBe(false);
    // A key that the portal refuses is a failed connection.
    await fs.writeFile(path.join(dir, 'typeroll.json'), JSON.stringify({ ...defaultWorkspace, site_id: 'site', organization_id: 'org' }));
    const refused = await doctor(dir, false, { TYPEROLL_API_KEY: 'secret' }, async () => new Response('{}', { status: 401 }));
    expect(refused.passed).toBe(false);
    expect(refused.checks.find(row => row.check === 'connection')).toMatchObject({ status: 'required', message: expect.stringMatching(/^The connection failed: portal HTTP 401/) });
  });
  it('reports offline checks honestly and rejects environment conflicts', async () => {
    await runInit({ dir }); const report = await doctor(dir, true, {});
    expect(report.checks.find(row => row.check === 'connection')?.status).toBe('not_checked');
    expect(report.passed).toBe(false);
    expect(() => workspaceClient(defaultWorkspace, { TYPEROLL_API_KEY: 'secret', TYPEROLL_API_URL: 'https://wrong.example' })).toThrow(/conflicts/);
  });
});
