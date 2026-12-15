// `typeroll notebook import` and `pull` against an in-memory notebook: the
// mapping from an older workspace, what is left for a person to place, no
// duplicates on a second run, no overwriting, and the read-only snapshot.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runNotebookCli } from '../src/notebook-cli.js';
import { NOTEBOOK_DOCUMENT_HEADINGS, planNotebookImport, splitSections, type NotebookDocumentKind } from '../src/notebook-import.js';
import { LEGACY_NOTEBOOK_TEMPLATES } from '../src/legacy-workspace.js';
import { defaultWorkspace } from '../src/workspace.js';

const SITE = { id: 'site', organization_id: 'org', version_id: 'main' };
const PAGES = new Set(['home', 'about.us']);

interface Stored { id: string; page_id: string | null; data: Record<string, unknown>; updated_at: string }

/** A small stand-in for the portal's notebook routes. */
function fakePortal() {
  const documents = new Map<string, { markdown: string; updated_at: string }>();
  const entries = new Map<string, Stored[]>();
  const calls: Array<{ method: string; path: string; body: unknown; auth: string | null }> = [];
  let clock = 0;
  const stamp = () => `2026-12-15T10:00:${String(clock++).padStart(2, '0')}Z`;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const emptyDocument = (kind: string) => NOTEBOOK_DOCUMENT_HEADINGS[kind as NotebookDocumentKind].map(h => `## ${h}\n`).join('\n');
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const route = url.pathname.replace('/api/v1/sites/site', '');
    calls.push({ method, path: route, body, auth: new Headers(init?.headers).get('authorization') });
    if (route === '/' && method === 'GET') return json(SITE);
    if (route === '/notebook') return json({ index: [...Object.keys(NOTEBOOK_DOCUMENT_HEADINGS), 'rule', 'decision', 'log', 'question', 'source', 'page_note'].map(kind => ({ kind, label: kind[0]!.toUpperCase() + kind.slice(1).replace('_', ' '), shape: kind in NOTEBOOK_DOCUMENT_HEADINGS ? 'document' : 'entry', count: kind in NOTEBOOK_DOCUMENT_HEADINGS ? (documents.has(kind) ? 1 : 0) : entries.get(kind)?.length ?? 0, updated_at: null })) });
    let match = /^\/notebook\/documents\/([a-z_]+)$/.exec(route);
    if (match) {
      const kind = match[1]!;
      const stored = documents.get(kind);
      if (method === 'GET') return json({ document: { kind, markdown: stored?.markdown ?? emptyDocument(kind), exists: !!stored, updated_at: stored?.updated_at ?? '' } });
      if (stored && body.expected_updated_at !== stored.updated_at) return json({ error: 'changed', code: 'record_changed' }, 409);
      const split = splitSections(stored?.markdown ?? emptyDocument(kind));
      const markdown = NOTEBOOK_DOCUMENT_HEADINGS[kind as NotebookDocumentKind].map(h => `## ${h}\n\n${h === body.section ? body.content : split.sections.find(s => s.heading === h)?.content ?? ''}`.trim()).join('\n\n') + '\n';
      const updated = { markdown, updated_at: stamp() };
      documents.set(kind, updated);
      return json({ document: { kind, markdown, exists: true, updated_at: updated.updated_at } });
    }
    match = /^\/records\/notebook\/([a-z_]+)$/.exec(route);
    if (match) {
      const list = entries.get(match[1]!) ?? [];
      if (method === 'GET') return json({ records: list, next_cursor: null, total: list.length });
      const record = { id: `r${list.length + 1}`, page_id: body.page_id ?? null, data: body.data, updated_at: stamp() };
      entries.set(match[1]!, [...list, record]);
      return json({ record }, 201);
    }
    match = /^\/pages\/(.+)$/.exec(route);
    if (match) return PAGES.has(decodeURIComponent(match[1]!)) ? json({ id: match[1] }) : json({ error: 'Page not found' }, 404);
    return json({ error: `unexpected ${method} ${route}` }, 500);
  };
  return { fetchImpl, documents, entries, calls };
}

const FILES: Record<string, string> = {
  'brief/site.md': LEGACY_NOTEBOOK_TEMPLATES['brief/site.md']!.replace('## Purpose and audience\n', '## Purpose and audience\n\nHomeowners in Gothenburg who need a plumber this week.\n').replace('## Languages and scope\n', '## Languages and scope\n\nSwedish only.\n'),
  'brief/brand.md': '# Brand\n\n## Voice and tone\n\nPlain, calm and practical.\n\n## Visual direction and references\n\nDark blue with orange accents.\n',
  'brief/content-model.md': '# Content model\n\n## Page plan\n\n| Title | Path | Purpose | Search intent | Status |\n| --- | --- | --- | --- | --- |\n| Home | / | Book a visit | plumber gothenburg | built |\n\n## Fields and references\n\nServices link to areas.\n',
  'brief/rules.md': LEGACY_NOTEBOOK_TEMPLATES['brief/rules.md']!
    .replace('## Writing and factual accuracy\n', '## Writing and factual accuracy\n\n- Never promise a time of arrival. Approved by Anna Berg, 2026-03-01.\n- Use "du", not "ni".\n')
    .replace('## Confirmed rules\n', '## Confirmed rules\n\n- [design] Keep the logo on white (Anna Berg, 2026-02-10)\n- Publish only on weekdays — Erik Lund, 2026-04-01\n'),
  'brief/seo.md': '# SEO strategy\n\n## Launch basics\n\n- Search Console: Domain property, verified 2026-05-01.\n\n## Indexing and canonical policy\n\nIndex every service page.\n',
  'decisions.md': '# Decisions\n\nRecord date, decision, reason, approved scope and alternatives when useful. For design-token exceptions include the source/block, fixed value, reason (e.g. white text on a photograph) and review criteria.\n\n## 2026-03-04 Keep the old article URLs\n\nReason: they rank well.\nScope: blog\n\n## Use the starter header\n\nIt fits.\n',
  'sources/README.md': LEGACY_NOTEBOOK_TEMPLATES['sources/README.md']! + '\n- [Price list 2026](https://example.test/prices.pdf) — owner\'s own\n- The owner said so on the phone\n',
  'sources/private/original.tif': 'binary',
  'sources/copy-proposals.md': '# Ideas\n',
  'pages/home.md': '---\nreview: quarterly\nnext_review: 2027-01\nlast_checked: \nresponsible: \n---\n\n# Home\n\n<!-- generated:start (page_notes.py; do not edit by hand) -->\nfacts\n<!-- generated:end -->\n\n## Purpose\n\nTurn visitors into booked visits.\n\n## Sources\n\nTODO\n\n## Publishing considerations\n\nTODO\n\n## Open questions\n\n- Set a review cadence and next review date.\n- Which areas do we cover?\n\n## Log\n\n- 2026-03-01 · comment · Note created.\n- yesterday · fixed a typo\n',
  'pages/gone.md': '# Gone\n\n## Purpose\n\nOld campaign.\n',
  'pages/index.md': '# Page notes index\n',
  'brief/migration.md': '# Migration brief\n\n- text_intent: preserve\n',
};

describe('typeroll notebook import and pull', () => {
  let dir: string;
  let out: string[];
  const deps = (portal: ReturnType<typeof fakePortal>, env: Record<string, string> = { TYPEROLL_API_KEY: 'typeroll_live_secret' }) => ({ env, fetchImpl: portal.fetchImpl, log: (t: string) => out.push(t), error: (t: string) => out.push(t), now: new Date('2026-12-15T12:00:00Z') });
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tr-notebook-'));
    out = [];
    await fs.writeFile(path.join(dir, 'typeroll.json'), JSON.stringify({ ...defaultWorkspace, site_id: 'site', organization_id: 'org' }));
    for (const [name, content] of Object.entries(FILES)) {
      await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true });
      await fs.writeFile(path.join(dir, name), content);
    }
  });
  afterEach(async () => {
    await fs.chmod(path.join(dir, 'notebook'), 0o755).catch(() => undefined);
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('maps headings, rules, decisions, sources and Page notes, and reports the rest', async () => {
    const plan = await planNotebookImport(dir);
    expect(plan.sections.map(s => `${s.kind}#${s.section}`)).toEqual(['brief#Purpose and audience', 'brief#Languages and scope', 'voice#Voice and tone', 'seo#Indexing policy', 'content_plan#Page plan', 'content_plan#Page types']);
    expect(plan.sections.find(s => s.section === 'Page types')!.content).toBe('### Fields and references\n\nServices link to areas.');
    // The template's guidance is not copied into the notebook.
    expect(plan.sections.find(s => s.section === 'Purpose and audience')!.content).toBe('Homeowners in Gothenburg who need a plumber this week.');
    expect(plan.entries.filter(e => e.kind === 'rule').map(e => e.data)).toEqual([
      { text: 'Keep the logo on white', area: 'design', approved_by: 'Anna Berg', approved_at: '2026-02-10T00:00:00Z' },
      { text: 'Never promise a time of arrival', area: 'writing', approved_by: 'Anna Berg', approved_at: '2026-03-01T00:00:00Z' },
    ]);
    expect(plan.entries.filter(e => e.kind === 'decision').map(e => e.data)).toEqual([{ date: '2026-03-04', decision: 'Keep the old article URLs', reason: 'they rank well.', scope: 'blog' }]);
    expect(plan.entries.filter(e => e.kind === 'source').map(e => e.data)).toEqual([{ title: 'Price list 2026', url: 'https://example.test/prices.pdf', notes: 'owner\'s own' }]);
    const notes = plan.entries.filter(e => e.kind === 'page_note');
    expect(notes.map(e => [e.page_id, e.data])).toEqual([
      ['gone', { purpose: 'Old campaign.' }],
      ['home', { purpose: 'Turn visitors into booked visits.', open_questions: ['Which areas do we cover?'], log: [{ date: '2026-03-01', text: 'comment · Note created.' }] }],
    ]);
    const unmapped = plan.unmapped.map(u => `${u.from.file}${u.from.heading ? `#${u.from.heading}` : ''}`);
    expect(unmapped).toEqual(expect.arrayContaining([
      'brief/brand.md#Visual direction and references', 'brief/rules.md#Writing and factual accuracy', 'brief/rules.md#Confirmed rules',
      'brief/seo.md#Launch basics', 'decisions.md#Use the starter header', 'sources/README.md', 'sources/copy-proposals.md',
      'pages/home.md#review metadata', 'pages/home.md#Log',
    ]));
    expect(plan.unmapped.find(u => u.text?.includes('"du"'))!.reason).toMatch(/No approver/);
    expect(plan.unmapped.find(u => u.text?.includes('weekdays'))!.reason).toMatch(/No area/);
    expect(plan.unmapped.find(u => u.from.heading === 'Use the starter header')!.reason).toMatch(/No date/);
    expect(plan.local.map(l => l.from.file)).toEqual(['sources/private/', 'brief/migration.md']);
    expect(JSON.stringify(plan)).not.toContain('Publishing considerations');
  });

  it('prints the plan on a dry run without writing, using the workspace key', async () => {
    const portal = fakePortal();
    expect(await runNotebookCli(['import', dir, '--dry-run'], deps(portal))).toBe(0);
    expect(portal.calls.every(call => call.method === 'GET')).toBe(true);
    expect(portal.calls.every(call => call.auth === 'Bearer typeroll_live_secret')).toBe(true);
    const text = out.join('\n');
    expect(text).toContain('Dry run: nothing was written.');
    expect(text).toContain('Would write (11):');
    expect(text).toContain('brief › Purpose and audience  <- brief/site.md › Purpose and audience');
    expect(text).toContain('Not imported: place these yourself');
    expect(text).toContain('pages/gone.md: There is no Page gone in this Version');
    expect(text).not.toContain('typeroll_live_secret');
  });

  it('writes once, skips what is there on a second run and never overwrites a section', async () => {
    const portal = fakePortal();
    portal.documents.set('voice', { markdown: '## Voice and tone\n\nWarm and witty.\n\n## Words to use and avoid\n\n## Examples\n', updated_at: 'v0' });
    expect(await runNotebookCli(['import', dir], deps(portal))).toBe(0);
    expect(portal.documents.get('brief')!.markdown).toContain('## Purpose and audience\n\nHomeowners in Gothenburg');
    expect(portal.documents.get('voice')!.markdown).toContain('Warm and witty.');
    expect(out.join('\n')).toContain('The notebook\'s voice › Voice and tone already has other text');
    expect(portal.entries.get('rule')!.map(r => r.data.text)).toEqual(['Keep the logo on white', 'Never promise a time of arrival']);
    expect(portal.entries.get('page_note')!.map(r => r.page_id)).toEqual(['home']);
    const writes = portal.calls.filter(call => call.method !== 'GET').length;
    // Section writes after the first one carry the updated_at they follow.
    expect(portal.calls.filter(call => call.method === 'PATCH' && call.path.endsWith('/brief')).map(call => (call.body as { expected_updated_at?: string }).expected_updated_at)).toEqual([undefined, '2026-12-15T10:00:00Z']);

    out = [];
    expect(await runNotebookCli(['import', dir, '--json'], deps(portal))).toBe(0);
    const report = JSON.parse(out[0]!);
    expect(report.writes.every((w: { status: string }) => w.status === 'exists')).toBe(true);
    expect(portal.calls.filter(call => call.method !== 'GET').length).toBe(writes);
  });

  it('refuses before reading files remotely when the binding or key is wrong', async () => {
    const portal = fakePortal();
    expect(await runNotebookCli(['import', dir], deps(portal, {}))).toBe(1);
    expect(out.join('\n')).toMatch(/TYPEROLL_API_KEY/);
    await fs.writeFile(path.join(dir, 'typeroll.json'), JSON.stringify({ ...defaultWorkspace, site_id: 'site', organization_id: 'other' }));
    expect(await runNotebookCli(['pull', dir], deps(portal))).toBe(1);
    expect(portal.calls.filter(call => call.method !== 'GET')).toEqual([]);
    expect(await runNotebookCli(['sync', dir], deps(portal))).toBe(1);
    expect(await runNotebookCli(['pull', dir, '--dry-run'], deps(portal))).toBe(1);
  });

  it('pulls a read-only, generated snapshot and replaces only its own folder', async () => {
    const portal = fakePortal();
    portal.documents.set('brief', { markdown: '## Purpose and audience\n\nHomeowners.\n', updated_at: 'v1' });
    portal.entries.set('rule', [
      { id: 'r1', page_id: null, data: { text: 'Old rule', area: 'writing', approved_by: 'Anna', superseded_by: 'r2' }, updated_at: 'x' },
      { id: 'r2', page_id: null, data: { text: 'New rule', area: 'writing', approved_by: 'Anna', approved_at: '2026-03-01T00:00:00Z' }, updated_at: 'x' },
    ]);
    portal.entries.set('page_note', [{ id: 'n1', page_id: 'home', data: { purpose: 'Bookings', log: [{ date: '2026-03-01', text: 'Created' }] }, updated_at: 'x' }]);
    expect(await runNotebookCli(['pull', dir], deps(portal))).toBe(0);
    const snapshot = path.join(dir, 'notebook');
    const files = (await fs.readdir(snapshot)).sort();
    expect(files).toEqual(['.gitignore', 'README.md', 'brief.md', 'content-plan.md', 'decisions.md', 'log.md', 'page-notes.md', 'questions.md', 'rules.md', 'seo.md', 'snapshot.json', 'sources.md', 'voice.md']);
    const rules = await fs.readFile(path.join(snapshot, 'rules.md'), 'utf8');
    expect(rules).toMatch(/^<!-- Generated by typeroll notebook pull at 2026-12-15T12:00:00.000Z from Site site\. Read-only snapshot: do not edit\. Changes are made on the server/);
    expect(rules.indexOf('### New rule')).toBeLessThan(rules.indexOf('### Old rule (superseded)'));
    expect(await fs.readFile(path.join(snapshot, 'page-notes.md'), 'utf8')).toContain('### Page home\n\nPurpose: Bookings');
    expect(await fs.readFile(path.join(snapshot, 'brief.md'), 'utf8')).toContain('Homeowners.');
    expect((await fs.stat(path.join(snapshot, 'rules.md'))).mode & 0o222).toBe(0);
    expect(await fs.readFile(path.join(snapshot, '.gitignore'), 'utf8')).toContain('*');
    expect(portal.calls.every(call => call.method === 'GET')).toBe(true);
    // A second pull replaces the snapshot; a folder it did not write is refused.
    expect(await runNotebookCli(['pull', dir], deps(portal))).toBe(0);
    await fs.rm(snapshot, { recursive: true, force: true });
    await fs.mkdir(snapshot);
    await fs.writeFile(path.join(snapshot, 'mine.md'), 'my notes');
    expect(await runNotebookCli(['pull', dir], deps(portal))).toBe(1);
    expect(out.join('\n')).toContain('was not written by typeroll notebook pull');
    expect(await fs.readFile(path.join(snapshot, 'mine.md'), 'utf8')).toBe('my notes');
  });
});
