// `typeroll notebook pull`: a read-only snapshot of the Site notebook in
// notebook/, for agents that work offline. There is no two-way sync: the
// files say they are generated, are written read-only and are replaced on the
// next pull. Changes are made on the server.

import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { TyperollClient } from './client.js';
import { safeDestination } from './workspace.js';
import { NOTEBOOK_DOCUMENT_KINDS, NOTEBOOK_ENTRY_KINDS, type NotebookEntryKind } from './notebook-import.js';

export const SNAPSHOT_DIR = 'notebook';
const MARKER = 'snapshot.json';

interface Entry { id: string; page_id: string | null; data: Record<string, unknown>; created_at?: string; created_by?: string; updated_at?: string; updated_by?: string }
interface Document { kind: string; markdown: string; exists: boolean; updated_at: string; updated_by?: string }
interface Summary { index: Array<{ kind: string; label: string; shape: string; count: number; updated_at: string | null }> }

const FILES: Record<string, string> = {
  brief: 'brief.md', voice: 'voice.md', seo: 'seo.md', content_plan: 'content-plan.md',
  rule: 'rules.md', decision: 'decisions.md', log: 'log.md', question: 'questions.md', source: 'sources.md', page_note: 'page-notes.md',
};

async function entries(client: TyperollClient, siteId: string, kind: string): Promise<Entry[]> {
  const out: Entry[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.get<{ records: Entry[]; next_cursor: string | null }>(siteId, `records/notebook/${kind}`, { include_superseded: 'true', limit: 200, cursor });
    out.push(...page.records);
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  return out;
}

const str = (value: unknown) => (typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value)).trim();
const list = (value: unknown) => Array.isArray(value) ? value.map(item => `- ${typeof item === 'string' ? item : JSON.stringify(item)}`).join('\n') : '';
const field = (label: string, value: unknown) => str(value) ? `- ${label}: ${str(value).replace(/\n+/g, ' ')}` : '';
const lines = (...parts: string[]) => parts.filter(Boolean).join('\n');

function renderEntries(kind: NotebookEntryKind, records: Entry[]): string {
  if (!records.length) return '_No entries._\n';
  const superseded = (record: Entry) => !!record.data.superseded_by;
  const blocks: string[] = [];
  const add = (record: Entry, title: string, body: string) => blocks.push(`### ${title.replace(/\n+/g, ' ').slice(0, 200)}\n\n${lines(body, `- id: ${record.id}`)}`);
  const ordered = kind === 'rule' || kind === 'decision' ? [...records.filter(r => !superseded(r)), ...records.filter(superseded)] : records;
  for (const record of ordered) {
    const d = record.data;
    const stale = superseded(record) ? ' (superseded)' : '';
    switch (kind) {
      case 'rule': add(record, `${str(d.text)}${stale}`, lines(field('Area', d.area), field('Approved by', d.approved_by), field('Approved at', d.approved_at), field('Superseded by', d.superseded_by))); break;
      case 'decision': add(record, `${str(d.date)} ${str(d.decision)}${stale}`.trim(), lines(str(d.decision).includes('\n') ? str(d.decision) + '\n' : '', field('Reason', d.reason), field('Scope', d.scope), field('Alternatives', d.alternatives), field('Superseded by', d.superseded_by))); break;
      case 'log': add(record, `${str(d.at)} ${str(d.actor)}`.trim(), lines(str(d.summary), list(d.links))); break;
      case 'question': add(record, str(d.text), lines(field('Status', d.status ?? 'open'), field('Asked of', d.asked_of), field('Page', record.page_id), field('Answer', d.answer))); break;
      case 'source': add(record, str(d.title), lines(field('URL', d.url), field('Media', d.media_id), field('Authority', d.authority), field('Used for', d.used_for), field('Page', record.page_id), field('Notes', d.notes))); break;
      case 'page_note': {
        const log = Array.isArray(d.log) ? (d.log as Array<{ date?: string; text?: string }>).map(item => `- ${item.date ?? ''} ${item.text ?? ''}`.trimEnd()).join('\n') : '';
        add(record, `Page ${record.page_id}`, lines(str(d.purpose) ? `Purpose: ${str(d.purpose)}\n` : '', list(d.sources) ? `Sources:\n${list(d.sources)}\n` : '', list(d.open_questions) ? `Open questions:\n${list(d.open_questions)}\n` : '', log ? `Log:\n${log}\n` : ''));
        break;
      }
    }
  }
  return blocks.join('\n\n') + '\n';
}

export interface PullResult { dir: string; site_id: string; pulled_at: string; files: string[] }

/**
 * Replace notebook/ with a snapshot of the Site's notebook. Refuses a
 * notebook/ folder that an earlier pull did not write, and linked paths.
 */
export async function pullNotebook(root: string, client: TyperollClient, siteId: string, now = new Date()): Promise<PullResult> {
  const realRoot = await fs.realpath(root);
  const dir = await safeDestination(realRoot, SNAPSHOT_DIR);
  const stat = await fs.lstat(dir).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (stat && !stat.isDirectory()) throw new Error(`${SNAPSHOT_DIR} exists and is not a folder; move it away first.`);
  if (stat && (await fs.readdir(dir)).length && !await fs.lstat(path.join(dir, MARKER)).then(s => s.isFile()).catch(() => false)) {
    throw new Error(`${SNAPSHOT_DIR}/ was not written by typeroll notebook pull; move it away first. The snapshot replaces the whole folder.`);
  }

  // Read everything before replacing anything.
  const summary = await client.get<Summary>(siteId, 'notebook');
  const documents: Document[] = [];
  for (const kind of NOTEBOOK_DOCUMENT_KINDS) documents.push((await client.get<{ document: Document }>(siteId, `notebook/documents/${kind}`)).document);
  const records: Record<string, Entry[]> = {};
  for (const kind of NOTEBOOK_ENTRY_KINDS) records[kind] = await entries(client, siteId, kind);

  const at = now.toISOString();
  const header = `<!-- Generated by typeroll notebook pull at ${at} from Site ${siteId}. Read-only snapshot: do not edit. Changes are made on the server (the notebook MCP tools or the portal); pull again to refresh. -->\n\n`;
  const files: Record<string, string> = {};
  for (const document of documents) {
    files[FILES[document.kind]!] = header + (document.exists ? document.markdown : `_Not written yet._\n\n${document.markdown}`);
  }
  for (const kind of NOTEBOOK_ENTRY_KINDS) {
    const label = summary.index.find(item => item.kind === kind)?.label ?? kind;
    files[FILES[kind]!] = `${header}# ${label} entries\n\n${renderEntries(kind, records[kind]!)}`;
  }
  const index = summary.index.map(item => `| ${item.label} | ${FILES[item.kind] ? `[${FILES[item.kind]}](${FILES[item.kind]})` : item.kind} | ${item.count} | ${item.updated_at ?? ''} |`).join('\n');
  files['README.md'] = `${header}# Site notebook snapshot\n\nSite ${siteId}, pulled ${at}. The Site notebook lives on the server; this folder is a copy for agents that work offline. Read it, but record rules, decisions, sources and Page notes with the notebook tools (add_notebook_entry, update_notebook_entry, update_notebook_document) or in the portal, never here.\n\n| Part | File | Entries | Last change |\n| --- | --- | --- | --- |\n${index}\n`;
  files[MARKER] = JSON.stringify({ generated_by: 'typeroll notebook pull', site_id: siteId, pulled_at: at, documents, entries: records }, null, 2) + '\n';
  files['.gitignore'] = '# A generated snapshot of the Site notebook: the server holds the notebook.\n*\n';

  await fs.mkdir(dir, { recursive: true });
  if (stat) {
    for (const name of await fs.readdir(dir)) {
      const target = path.join(dir, name);
      // Links are removed too, so no write below can follow one out of the folder.
      const entry = await fs.lstat(target);
      if (entry.isFile()) await fs.chmod(target, 0o644).catch(() => undefined);
      if (!entry.isDirectory()) await fs.rm(target, { force: true });
    }
  }
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(dir, name);
    await fs.writeFile(target, content, { mode: 0o444, flag: 'wx' });
    await fs.chmod(target, 0o444);
  }
  return { dir: path.join(root, SNAPSHOT_DIR), site_id: siteId, pulled_at: at, files: Object.keys(files).sort() };
}
