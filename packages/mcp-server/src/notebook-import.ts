// `typeroll notebook import`: move the editor knowledge of an older workspace
// (brief/*.md, decisions.md, sources/ and pages/<page-id>.md notes) into the
// Site notebook once, through the REST API.
//
// The import maps only what has a clear place: a heading to a document
// section, a dated rule with its approver to a rule, a dated decision to a
// decision, a line with a URL to a source and a Page note to a page_note. It
// writes nothing it cannot map and reports every heading, paragraph or file it
// left, so a person or an agent can place it. It never overwrites: a section
// that already has other text on the server is reported, and an entry whose
// text is already there is skipped, so a second run adds nothing.

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ApiError, TyperollClient } from './client.js';
import { LEGACY_NOTEBOOK_TEMPLATES, legacyNotebookFiles } from './legacy-workspace.js';

export const NOTEBOOK_DOCUMENT_HEADINGS = {
  brief: ['Purpose and audience', 'Languages and scope', 'Primary user journeys', 'Content authority and sources', 'Editorial constraints'],
  voice: ['Voice and tone', 'Words to use and avoid', 'Examples'],
  seo: ['Business goals and markets', 'Search intent and topics', 'Page roles and URL plan', 'Indexing policy', 'Measurement'],
  content_plan: ['Page plan', 'Page types', 'Taxonomy and navigation'],
} as const;
export type NotebookDocumentKind = keyof typeof NOTEBOOK_DOCUMENT_HEADINGS;
export const NOTEBOOK_DOCUMENT_KINDS = Object.keys(NOTEBOOK_DOCUMENT_HEADINGS) as NotebookDocumentKind[];
export const NOTEBOOK_ENTRY_KINDS = ['rule', 'decision', 'log', 'question', 'source', 'page_note'] as const;
export type NotebookEntryKind = typeof NOTEBOOK_ENTRY_KINDS[number];

const ENTRY_CHARS = 4_000;
const DOCUMENT_CHARS = 40_000;
const PAGE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const DATE = /\b(\d{4}-\d{2}-\d{2})\b/;

export interface Origin { file: string; heading?: string }
export interface PlannedSection { kind: NotebookDocumentKind; section: string; content: string; from: Origin[] }
export interface PlannedEntry { kind: Exclude<NotebookEntryKind, 'log'>; data: Record<string, unknown>; page_id?: string; from: Origin }
export interface Unplaced { from: Origin; reason: string; text?: string }
export interface ImportPlan { sections: PlannedSection[]; entries: PlannedEntry[]; unmapped: Unplaced[]; local: Unplaced[] }

// ── Markdown ────────────────────────────────────────────────────────────────

interface Sections { preamble: string; sections: Array<{ heading: string; content: string }> }

/** Split Markdown at headings of one level (outside fenced code). */
export function splitSections(markdown: string, level = 2): Sections {
  const heading = new RegExp(`^#{${level}}[ \\t]+(.+?)[ \\t#]*$`);
  const out: Sections = { preamble: '', sections: [] };
  let current: string[] = [];
  let name: string | null = null;
  let fence: string | null = null;
  const flush = () => {
    const content = current.join('\n').replace(/^\n+|\s+$/g, '');
    if (name === null) out.preamble = content; else out.sections.push({ heading: name, content });
  };
  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const marker = /^(```|~~~)/.exec(line.trim());
    if (marker) fence = fence === null ? marker[1]! : fence === marker[1] ? null : fence;
    const match = fence === null ? heading.exec(line) : null;
    if (match) { flush(); name = match[1]!.trim(); current = []; continue; }
    current.push(line);
  }
  flush();
  return out;
}

/** Blank-line separated blocks, keeping fenced code together. */
function blocks(text: string): string[] {
  const out: string[] = [];
  let current: string[] = [];
  let fence = false;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^(```|~~~)/.test(line.trim())) fence = !fence;
    if (!fence && !line.trim()) { if (current.length) out.push(current.join('\n')); current = []; continue; }
    current.push(line);
  }
  if (current.length) out.push(current.join('\n'));
  return out;
}

const fold = (value: string) => value.replace(/\s+/g, ' ').trim().toLowerCase();
const headingKey = (value: string) => fold(value).replace(/[.:]+$/, '');

/** The text without the template's own guidance, placeholders and empty table heads. */
function withoutTemplate(content: string, template: string): string {
  const known = new Set(blocks(template).map(fold));
  return blocks(content)
    .filter(block => !known.has(fold(block)) && !/^(todo|tbd|-|n\/a)\.?$/i.test(block.trim()))
    .join('\n\n').trim();
}

function templateSection(file: string, heading: string | null): string {
  const template = LEGACY_NOTEBOOK_TEMPLATES[file];
  if (!template) return '';
  const split = splitSections(template);
  if (heading === null) return split.preamble;
  return split.sections.find(section => headingKey(section.heading) === headingKey(heading))?.content ?? '';
}

/** List items (with their continuation lines) and the blocks that are not lists. */
function listItems(content: string): { items: string[]; rest: string[] } {
  const items: string[] = [];
  const rest: string[] = [];
  for (const block of blocks(content)) {
    if (isTable(block)) { rest.push(block); continue; }
    const lines = block.split('\n');
    if (!/^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[0]!)) { rest.push(block); continue; }
    // Indented lines, nested items included, continue the item above.
    let current: string | null = null;
    for (const line of lines) {
      const match = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (match) { if (current !== null) items.push(current.trim()); current = match[1]!; }
      else current = `${current ?? ''}\n${line.trim()}`;
    }
    if (current !== null) items.push(current.trim());
  }
  return { items: items.filter(Boolean), rest };
}

function isTable(block: string): boolean {
  const lines = block.trim().split('\n');
  return lines.length >= 2 && lines.every(line => line.trim().startsWith('|')) && /^\|?\s*:?-{2,}/.test(lines[1]!.trim().replace(/^\|\s*/, ''));
}

/** Rows of a Markdown table as { column: value }, with lower-case column names. */
function tableRows(block: string): Array<Record<string, string>> {
  const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
  const lines = block.trim().split('\n');
  const head = cells(lines[0]!).map(headingKey);
  return lines.slice(2).map(cells).filter(row => row.some(Boolean)).map(row => Object.fromEntries(head.map((name, index) => [name, row[index] ?? ''])));
}

function column(row: Record<string, string>, ...names: string[]): string {
  for (const name of names) for (const [key, value] of Object.entries(row)) if (key === name || key.startsWith(`${name} `)) return value;
  return '';
}

const validDate = (value: string) => { const date = new Date(`${value}T00:00:00Z`); return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value; };
const snippet = (text: string) => { const line = fold(text) === '' ? '' : text.replace(/\s+/g, ' ').trim(); return line.length > 120 ? `${line.slice(0, 117)}...` : line; };

// ── Mapping ─────────────────────────────────────────────────────────────────

interface SectionTarget { kind: NotebookDocumentKind; section: string; sub?: boolean }
type HeadingRule = { names: string[]; target: SectionTarget } | { names: string[]; reason: string };

const DESIGN = 'Design work has no notebook section: keep it in your local design work, or add the confirmed parts as rules with area design.';
const DOCUMENT_FILES: Record<string, HeadingRule[]> = {
  'brief/site.md': [
    { names: ['purpose and audience'], target: { kind: 'brief', section: 'Purpose and audience' } },
    { names: ['languages and scope'], target: { kind: 'brief', section: 'Languages and scope' } },
    { names: ['primary user journeys'], target: { kind: 'brief', section: 'Primary user journeys' } },
    { names: ['content authority and sources'], target: { kind: 'brief', section: 'Content authority and sources' } },
    { names: ['editorial constraints and forbidden internal markers', 'editorial constraints'], target: { kind: 'brief', section: 'Editorial constraints' } },
  ],
  'brief/brand.md': [
    { names: ['voice and tone'], target: { kind: 'voice', section: 'Voice and tone' } },
    { names: ['words to use and avoid'], target: { kind: 'voice', section: 'Words to use and avoid' } },
    { names: ['examples'], target: { kind: 'voice', section: 'Examples' } },
    { names: ['visual direction and references', 'typography, colors and image policy', 'desktop and mobile navigation'], reason: DESIGN },
  ],
  'brief/content-model.md': [
    { names: ['page plan'], target: { kind: 'content_plan', section: 'Page plan' } },
    { names: ['page types and routes', 'page types'], target: { kind: 'content_plan', section: 'Page types' } },
    { names: ['fields and references', 'shared templates and partials'], target: { kind: 'content_plan', section: 'Page types', sub: true } },
    { names: ['taxonomy and navigation'], target: { kind: 'content_plan', section: 'Taxonomy and navigation' } },
  ],
  'brief/seo.md': [
    { names: ['business goals, audience, markets and languages', 'business goals and markets'], target: { kind: 'seo', section: 'Business goals and markets' } },
    { names: ['search intent and topic coverage', 'search intent and topics'], target: { kind: 'seo', section: 'Search intent and topics' } },
    { names: ['page roles and url plan'], target: { kind: 'seo', section: 'Page roles and URL plan' } },
    { names: ['indexing and canonical policy', 'indexing policy'], target: { kind: 'seo', section: 'Indexing policy' } },
    { names: ['measurement and review', 'measurement'], target: { kind: 'seo', section: 'Measurement' } },
    { names: ['launch basics'], reason: 'The launch basics are Site settings (default_og_image, organization, ai_crawler_policy): set the chosen values there, and add each item the owner skipped as a decision with its date and reason.' },
    { names: ['editorial standards and structured data'], reason: 'No notebook section: add what still applies to the brief\'s Editorial constraints, or as rules with area writing.' },
  ],
};
const RULE_AREAS: Record<string, 'writing' | 'design' | 'operations' | null> = {
  'confirmed rules': null, 'writing and factual accuracy': 'writing', 'design and editing': 'design', 'operations and approval': 'operations',
};

class Planner {
  readonly plan: ImportPlan = { sections: [], entries: [], unmapped: [], local: [] };
  private readonly sectionParts = new Map<string, Array<{ content: string; sub?: string; from: Origin }>>();

  unmapped(from: Origin, reason: string, text?: string) { this.plan.unmapped.push({ from, reason, ...(text ? { text: snippet(text) } : {}) }); }
  local(from: Origin, reason: string) { this.plan.local.push({ from, reason }); }

  entry(kind: PlannedEntry['kind'], data: Record<string, unknown>, from: Origin, pageId?: string) {
    const size = JSON.stringify(data).length;
    if (size > ENTRY_CHARS) { this.unmapped(from, `Longer than a notebook entry (${ENTRY_CHARS.toLocaleString('en')} characters): split it and add the parts yourself.`, String(data.text ?? data.decision ?? data.purpose ?? '')); return; }
    this.plan.entries.push({ kind, data, from, ...(pageId ? { page_id: pageId } : {}) });
  }

  section(target: SectionTarget, heading: string, content: string, from: Origin) {
    const key = `${target.kind}\u0000${target.section}`;
    const parts = this.sectionParts.get(key) ?? [];
    parts.push({ content, ...(target.sub ? { sub: heading } : {}), from });
    this.sectionParts.set(key, parts);
  }

  finish(): ImportPlan {
    for (const [key, parts] of this.sectionParts) {
      const [kind, section] = key.split('\u0000') as [NotebookDocumentKind, string];
      const several = parts.length > 1;
      const content = parts.map(part => part.sub || (several && fold(part.from.heading ?? '') !== fold(section)) ? `### ${part.sub ?? part.from.heading}\n\n${part.content}` : part.content).join('\n\n');
      this.plan.sections.push({ kind, section, content, from: parts.map(part => part.from) });
    }
    const order = (item: PlannedSection) => NOTEBOOK_DOCUMENT_KINDS.indexOf(item.kind) * 10 + (NOTEBOOK_DOCUMENT_HEADINGS[item.kind] as readonly string[]).indexOf(item.section);
    this.plan.sections.sort((a, b) => order(a) - order(b));
    for (const item of this.plan.sections) if (item.content.length > DOCUMENT_CHARS) throw new Error(`${item.kind} › ${item.section} would exceed ${DOCUMENT_CHARS} characters.`);
    return this.plan;
  }
}

/** Text left before the first section, other than the title and the template's guidance. */
function preambleLeft(planner: Planner, file: string, preamble: string) {
  const left = withoutTemplate(preamble.replace(/^#[ \t]+.*$/m, ''), templateSection(file, null));
  if (left) planner.unmapped({ file }, 'Text before the first section has no notebook place.', left);
}

function planDocumentFile(planner: Planner, file: string, markdown: string) {
  const rules = DOCUMENT_FILES[file]!;
  const split = splitSections(markdown);
  preambleLeft(planner, file, split.preamble);
  for (const { heading, content } of split.sections) {
    const from = { file, heading };
    const text = withoutTemplate(content, templateSection(file, heading));
    if (!text) continue;
    const rule = rules.find(item => item.names.includes(headingKey(heading)));
    if (!rule) planner.unmapped(from, 'No notebook section matches this heading.', text);
    else if ('reason' in rule) planner.unmapped(from, rule.reason, text);
    else planner.section(rule.target, heading, text, from);
  }
}

/** "approved by Anna Berg, 2026-03-01", "(Anna Berg, 2026-03-01)" or "— Anna Berg, 2026-03-01" at the end. */
function approval(text: string): { text: string; approved_by?: string; date?: string } {
  const patterns = [
    /[\s,;.]*\(?\s*(?:approved|confirmed)\s+by:?\s+([^,;()]+?)(?:\s*(?:,|;|\bon\b)\s*(\d{4}-\d{2}-\d{2}))?\s*\)?\s*\.?\s*$/i,
    /\s*\(([^(),]+?),\s*(\d{4}-\d{2}-\d{2})\)\s*\.?\s*$/,
    /\s+[—–-]{1,2}\s+([^—–,]+?),\s*(\d{4}-\d{2}-\d{2})\s*\.?\s*$/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) return { text: text.slice(0, match.index).trim(), approved_by: match[1]!.trim(), ...(match[2] ? { date: match[2] } : {}) };
  }
  return { text };
}

function ruleArea(text: string, fallback: 'writing' | 'design' | 'operations' | null) {
  const match = /\s*(?:\[(writing|design|operations)\]|\((writing|design|operations)\)|\barea:\s*(writing|design|operations)\b[.;,]?)\s*/i.exec(text);
  if (!match) return { text, area: fallback };
  return { text: (text.slice(0, match.index) + ' ' + text.slice(match.index + match[0].length)).replace(/\s+/g, ' ').trim(), area: (match[1] ?? match[2] ?? match[3])!.toLowerCase() as 'writing' | 'design' | 'operations' };
}

function addRule(planner: Planner, from: Origin, raw: string, fallbackArea: 'writing' | 'design' | 'operations' | null, extra: { approved_by?: string; date?: string; area?: string } = {}) {
  const tagged = ruleArea(raw, (extra.area?.toLowerCase() as 'writing' | 'design' | 'operations' | undefined) ?? fallbackArea);
  const approved = extra.approved_by ? { text: tagged.text, approved_by: extra.approved_by, date: extra.date } : approval(tagged.text);
  const text = approved.text.replace(/^\*\*(.+)\*\*$/, '$1').trim();
  if (!text) return;
  if (!approved.approved_by) { planner.unmapped(from, 'No approver: a rule names who confirmed it ("approved by NAME, YYYY-MM-DD"). Confirm it with the owner and add it.', raw); return; }
  if (!approved.date || !validDate(approved.date)) { planner.unmapped(from, 'No date: a rule records when it was confirmed ("approved by NAME, YYYY-MM-DD"). Add the date and run the import again, or add it yourself.', raw); return; }
  if (!tagged.area || !['writing', 'design', 'operations'].includes(tagged.area)) { planner.unmapped(from, 'No area: mark it [writing], [design] or [operations], or move it under the matching heading.', raw); return; }
  planner.entry('rule', { text, area: tagged.area, approved_by: approved.approved_by.slice(0, 500), approved_at: `${approved.date}T00:00:00Z` }, from);
}

function planRules(planner: Planner, file: string, markdown: string) {
  const split = splitSections(markdown);
  preambleLeft(planner, file, split.preamble);
  for (const { heading, content } of split.sections) {
    const from = { file, heading };
    const text = withoutTemplate(content, templateSection(file, heading));
    if (!text) continue;
    const key = headingKey(heading);
    if (!(key in RULE_AREAS)) {
      planner.unmapped(from, key === 'exceptions and superseded rules'
        ? 'Exceptions and superseded rules need a person: add the current rule, then supersede the old one (supersedes), or record a decision.'
        : 'No notebook place for this heading: add its confirmed rules yourself.', text);
      continue;
    }
    const { items, rest } = listItems(text);
    for (const item of items) addRule(planner, from, item, RULE_AREAS[key]!);
    for (const block of rest) {
      if (!isTable(block)) { planner.unmapped(from, 'Not a list item or table row, so not read as a rule.', block); continue; }
      for (const row of tableRows(block)) {
        const ruleText = column(row, 'rule', 'text');
        const scope = column(row, 'scope');
        if (!ruleText) continue;
        addRule(planner, from, scope ? `${ruleText} (Scope: ${scope}.)` : ruleText, RULE_AREAS[key]!, {
          approved_by: column(row, 'approved by', 'approver', 'confirmed by', 'approved') || undefined,
          date: DATE.exec(column(row, 'date', 'approved at', 'approved on'))?.[1],
          area: column(row, 'area') || undefined,
        });
      }
    }
  }
}

/** Reason:, Scope: and Alternatives: lines become fields; the rest is the decision. */
function decisionFields(title: string, body: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const rest: string[] = [];
  for (const line of body.split('\n')) {
    const match = /^\s*(?:[-*+]\s+)?(?:\*\*)?(decision|reason|why|scope|alternatives?)(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*)$/i.exec(line);
    if (match) {
      const name = match[1]!.toLowerCase();
      const field = name === 'why' ? 'reason' : name.startsWith('alternative') ? 'alternatives' : name;
      fields[field] = [fields[field], match[2]!.trim()].filter(Boolean).join(' ');
    } else rest.push(line);
  }
  const decision = [title, fields.decision, rest.join('\n').trim()].filter(Boolean).join('\n\n');
  return { ...fields, decision };
}

function addDecision(planner: Planner, from: Origin, raw: string, date: string | undefined, fields: Record<string, string>) {
  const data: Record<string, string> = {};
  for (const key of ['decision', 'reason', 'scope', 'alternatives']) if (fields[key]?.trim()) data[key] = fields[key]!.trim();
  if (!data.decision) { planner.unmapped(from, 'No decision text found.', raw); return; }
  if (!date || !validDate(date)) { planner.unmapped(from, 'No date (YYYY-MM-DD): the notebook would record today\'s date. Add the date and run the import again, or add it yourself.', raw); return; }
  if (data.scope && data.scope.length > 500) { planner.unmapped(from, 'The scope is longer than 500 characters.', raw); return; }
  planner.entry('decision', { date, ...data }, from);
}

function planDecisionList(planner: Planner, from: Origin, text: string) {
  const { items, rest } = listItems(text);
  for (const item of items) {
    const date = DATE.exec(item)?.[1];
    const body = item.replace(/^\s*\**\s*\d{4}-\d{2}-\d{2}\s*\**\s*[:·—–-]*\s*/, '');
    const parts = body.split(/\n|\s+(?=(?:reason|why|scope|alternatives?)\s*:)/i);
    addDecision(planner, from, item, date, decisionFields(parts[0]!.trim(), parts.slice(1).join('\n')));
  }
  for (const block of rest) {
    if (!isTable(block)) { planner.unmapped(from, 'Not a dated list item, table row or section, so not read as a decision.', block); continue; }
    for (const row of tableRows(block)) {
      const decision = column(row, 'decision', 'what');
      if (!decision) continue;
      addDecision(planner, from, Object.values(row).join(' | '), DATE.exec(column(row, 'date', 'when'))?.[1], {
        decision, reason: column(row, 'reason', 'why'), scope: column(row, 'scope', 'approved scope'), alternatives: column(row, 'alternatives'),
      });
    }
  }
}

function planDecisions(planner: Planner, file: string, markdown: string) {
  const body = markdown.replace(/^#[ \t]+.*$/m, '');
  let level = 2;
  while (level <= 4 && !splitSections(body, level).sections.length) level++;
  const split = splitSections(body, level <= 4 ? level : 2);
  const top = withoutTemplate(split.preamble, templateSection(file, null));
  if (top) planDecisionList(planner, { file }, top);
  for (const { heading, content } of split.sections) {
    const from = { file, heading };
    const text = withoutTemplate(content, '');
    const date = DATE.exec(heading)?.[1];
    if (!date && /^\s*(?:[-*+]|\d+[.)])\s+|^\|/m.test(text)) { planDecisionList(planner, from, text); continue; }
    const title = heading.replace(DATE, '').replace(/^[\s:·—–-]+|[\s:·—–-]+$/g, '').trim();
    addDecision(planner, from, `${heading}\n${text}`, date, decisionFields(title, text));
  }
}

function sourceFromLine(planner: Planner, from: Origin, line: string) {
  const link = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/.exec(line);
  const bare = /<?(https?:\/\/[^\s<>)]+)>?/.exec(line);
  const url = link?.[2] ?? bare?.[1]?.replace(/[.,;]+$/, '');
  if (!url) { planner.unmapped(from, 'No URL: a source needs a URL (or a media item, which you add yourself).', line); return; }
  const rest = (link ? line.replace(link[0], '') : line.replace(bare![0], '')).replace(/^[\s:·—–-]+|[\s:·—–-]+$/g, '').replace(/\s+/g, ' ').trim();
  let title = link?.[1]?.trim() ?? '';
  let notes = rest;
  if (!title) {
    const [first, ...more] = rest.split(/\s+[—–-]\s+|:\s+/);
    title = first?.trim() || new URL(url).hostname + new URL(url).pathname.replace(/\/$/, '');
    notes = more.join(' — ').trim();
  }
  if (title.length > 500) { planner.unmapped(from, 'The title is longer than 500 characters.', line); return; }
  planner.entry('source', { title, url, ...(notes ? { notes } : {}) }, from);
}

function planSources(planner: Planner, file: string, markdown: string) {
  const split = splitSections(markdown);
  const parts = [{ heading: undefined as string | undefined, content: split.preamble.replace(/^#[ \t]+.*$/m, ''), template: templateSection(file, null) },
    ...split.sections.map(section => ({ heading: section.heading, content: section.content, template: templateSection(file, section.heading) }))];
  for (const part of parts) {
    const from = { file, ...(part.heading ? { heading: part.heading } : {}) };
    const text = withoutTemplate(part.content, part.template);
    if (!text) continue;
    const { items, rest } = listItems(text);
    for (const item of items) sourceFromLine(planner, from, item);
    for (const block of rest) {
      if (!isTable(block)) { planner.unmapped(from, 'Not a list item or table row, so not read as a source.', block); continue; }
      for (const row of tableRows(block)) {
        const url = column(row, 'url', 'link', 'source');
        const title = column(row, 'title', 'name', 'what');
        sourceFromLine(planner, from, [title ? `[${title}](${url.replace(/^<|>$/g, '')})` : url, column(row, 'notes', 'used for')].filter(Boolean).join(' — '));
      }
    }
  }
}

const NOTE_START = '<!-- generated:start';
const NOTE_END = '<!-- generated:end -->';
const NOTE_TEMPLATE_QUESTIONS = ['set a review cadence and next review date.'];

function planPageNote(planner: Planner, file: string, markdown: string) {
  const pageId = (() => { try { return decodeURIComponent(path.posix.basename(file, '.md')); } catch { return ''; } })();
  if (!PAGE_ID.test(pageId)) { planner.unmapped({ file }, 'The file name is not a Page id (pages/<page-id>.md).'); return; }
  let text = markdown.replace(/\r\n?/g, '\n');
  const start = text.indexOf(NOTE_START);
  const end = text.indexOf(NOTE_END);
  if (start >= 0 && end > start) text = text.slice(0, start) + text.slice(end + NOTE_END.length);
  const front = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (front) {
    text = text.slice(front[0].length);
    const set = [...front[1]!.matchAll(/^([a-z_]+):[ \t]*(.*)$/gm)].filter(([, , value]) => value!.trim() && value!.trim() !== 'unset');
    if (set.length) planner.unmapped({ file, heading: 'review metadata' }, 'Review dates and the responsible person have no Page note field: add what still matters as a log line or a question.', set.map(([, key, value]) => `${key}: ${value!.trim()}`).join('; '));
  }
  const split = splitSections(text);
  const leftover = withoutTemplate(split.preamble.replace(/^#[ \t]+.*$/m, ''), '');
  if (leftover) planner.unmapped({ file }, 'Text before the first section has no Page note field.', leftover);
  const data: Record<string, unknown> = {};
  for (const { heading, content } of split.sections) {
    const from = { file, heading };
    const body = withoutTemplate(content, '');
    if (!body) continue;
    const key = headingKey(heading);
    if (key === 'purpose') data.purpose = body;
    else if (key === 'sources' || key === 'open questions') {
      const { items, rest } = listItems(body);
      const kept = items.filter(item => !NOTE_TEMPLATE_QUESTIONS.includes(fold(item)));
      const long = kept.filter(item => item.length > 1_000);
      for (const item of long) planner.unmapped(from, 'Longer than 1,000 characters.', item);
      if (kept.length - long.length) data[key === 'sources' ? 'sources' : 'open_questions'] = kept.filter(item => item.length <= 1_000);
      for (const block of rest) planner.unmapped(from, 'Not a list item, so not read.', block);
    } else if (key === 'log') {
      const { items, rest } = listItems(body);
      const log: Array<{ date: string; text: string }> = [];
      for (const item of items) {
        const match = /^\**\s*(\d{4}-\d{2}-\d{2})\s*\**\s*[:·—–-]*\s*(.+)$/.exec(item);
        if (!match || !validDate(match[1]!)) planner.unmapped(from, 'A log line starts with its date (YYYY-MM-DD).', item);
        else if (match[2]!.length > 1_000) planner.unmapped(from, 'Longer than 1,000 characters.', item);
        else log.push({ date: match[1]!, text: match[2]!.trim() });
      }
      for (const block of rest) planner.unmapped(from, 'Not a list item, so not read as a log line.', block);
      if (log.length) data.log = log.sort((a, b) => a.date.localeCompare(b.date));
    } else planner.unmapped(from, key === 'publishing considerations'
      ? 'A Page note has no field for publishing considerations: add what still applies to the purpose, as an open question or as a rule.'
      : 'No Page note field matches this heading.', body);
  }
  if (Object.keys(data).length) planner.entry('page_note', data, { file }, pageId);
}

/** Read the workspace and decide where each part goes. Local only: no network. */
export async function planNotebookImport(root: string): Promise<ImportPlan> {
  const planner = new Planner();
  const sourcesPrivate = await fs.lstat(path.join(root, 'sources/private')).catch(() => null);
  if (sourcesPrivate?.isDirectory()) planner.local({ file: 'sources/private/' }, 'Originals before upload stay local.');
  for (const file of await legacyNotebookFiles(root)) {
    const markdown = await fs.readFile(path.join(root, file), 'utf8');
    if (!markdown.trim() || LEGACY_NOTEBOOK_TEMPLATES[file] === markdown) continue;
    if (file in DOCUMENT_FILES) planDocumentFile(planner, file, markdown);
    else if (file === 'brief/rules.md') planRules(planner, file, markdown);
    else if (file === 'decisions.md') planDecisions(planner, file, markdown);
    else if (file === 'sources/README.md') planSources(planner, file, markdown);
    else if (file === 'brief/migration.md') planner.local({ file }, 'Migration material stays local: move it to migration/brief.md. Record text_intent and design_intent as notebook decisions (scope migration) if they are not there yet.');
    else if (file === 'brief/interview.md') planner.unmapped({ file }, 'Interview progress: confirmed answers belong in their notebook documents, rules or decisions, and open items are questions. Place what is not in the notebook yet.');
    else if (file === 'pages/index.md' || file === 'pages/README.md') continue;
    else if (file.startsWith('pages/archived/')) planner.unmapped({ file }, 'The note of a removed Page: decide whether anything in it belongs in the notebook.');
    else if (/^pages\/[^/]+\.md$/.test(file)) planPageNote(planner, file, markdown);
    else if (file.startsWith('sources/')) planner.unmapped({ file }, 'Research material and copy proposals have no notebook kind: add the sources it names with add_notebook_entry (kind source), or keep it local as building material.');
    else planner.unmapped({ file }, 'No notebook document matches this file.');
  }
  return planner.finish();
}

// ── Applying the plan ───────────────────────────────────────────────────────

export type WriteStatus = 'planned' | 'written' | 'exists' | 'failed';
export interface WriteResult { target: string; from: Origin[]; status: WriteStatus; error?: string }
export interface ImportReport { site_id: string; dry_run: boolean; writes: WriteResult[]; unmapped: Unplaced[]; local: Unplaced[] }

type Listed = { id: string; page_id: string | null; data: Record<string, unknown> };

async function listAll(client: TyperollClient, siteId: string, kind: string): Promise<Listed[]> {
  const out: Listed[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.get<{ records: Listed[]; next_cursor: string | null }>(siteId, `records/notebook/${kind}`, { include_superseded: 'true', limit: 200, cursor });
    out.push(...page.records);
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  return out;
}

const entryKey = (kind: string, data: Record<string, unknown>, pageId?: string | null): string => {
  const value = (name: string) => fold(String(data[name] ?? ''));
  switch (kind) {
    case 'rule': case 'question': return value('text');
    case 'decision': return value('decision');
    case 'source': return data.url ? `url:${String(data.url).trim()}` : `title:${value('title')}`;
    case 'page_note': return `page:${pageId ?? ''}`;
    default: return JSON.stringify(data);
  }
};

const describeEntry = (entry: PlannedEntry) => {
  const title = String(entry.data.text ?? entry.data.decision ?? entry.data.title ?? entry.data.purpose ?? '');
  const label = entry.kind === 'rule' ? `rule (${String(entry.data.area)})` : entry.kind === 'page_note' ? `page_note for ${entry.page_id}` : entry.kind;
  return title ? `${label}: ${snippet(title)}` : label;
};

/** True for failures that make further writes pointless (authorization, server, network). */
const fatal = (error: unknown) => !(error instanceof ApiError) || ![400, 404, 409, 413, 422].includes(error.status);

/**
 * Compare the plan with the notebook on the server and, unless dryRun, write
 * what is missing. A section that already has other text, and a Page that has
 * a different note already, are reported instead of overwritten.
 */
export async function applyNotebookImport(plan: ImportPlan, client: TyperollClient, siteId: string, dryRun: boolean): Promise<ImportReport> {
  const report: ImportReport = { site_id: siteId, dry_run: dryRun, writes: [], unmapped: [...plan.unmapped], local: [...plan.local] };
  const sectionWrites: Array<{ item: PlannedSection; result: WriteResult }> = [];
  const documents = new Map<NotebookDocumentKind, { exists: boolean; updated_at: string; sections: Map<string, string> }>();
  for (const kind of new Set(plan.sections.map(item => item.kind))) {
    const { document } = await client.get<{ document: { markdown: string; exists: boolean; updated_at: string } }>(siteId, `notebook/documents/${kind}`);
    documents.set(kind, { exists: document.exists, updated_at: document.updated_at, sections: new Map(splitSections(document.markdown).sections.map(s => [headingKey(s.heading), s.content])) });
  }
  for (const item of plan.sections) {
    const current = documents.get(item.kind)!.sections.get(headingKey(item.section)) ?? '';
    const target = `${item.kind} › ${item.section}`;
    if (fold(current) === fold(item.content)) report.writes.push({ target, from: item.from, status: 'exists' });
    else if (current.trim()) report.unmapped.push({ from: item.from[0]!, reason: `The notebook's ${target} already has other text: merge this by hand (read_notebook_document, update_notebook_document).`, text: snippet(item.content) });
    else { const result: WriteResult = { target, from: item.from, status: 'planned' }; report.writes.push(result); sectionWrites.push({ item, result }); }
  }

  const entryWrites: Array<{ item: PlannedEntry; result: WriteResult }> = [];
  const existing = new Map<string, Listed[]>();
  for (const kind of new Set(plan.entries.map(item => item.kind))) existing.set(kind, await listAll(client, siteId, kind));
  const seen = new Set<string>();
  for (const item of plan.entries) {
    const key = `${item.kind}\u0000${entryKey(item.kind, item.data, item.page_id)}`;
    const target = describeEntry(item);
    if (seen.has(key)) continue;
    seen.add(key);
    const match = existing.get(item.kind)!.find(record => entryKey(item.kind, record.data, record.page_id) === entryKey(item.kind, item.data, item.page_id));
    if (item.kind === 'page_note') {
      if (match) {
        const same = fold(String(match.data.purpose ?? '')) === fold(String(item.data.purpose ?? ''));
        if (same) report.writes.push({ target, from: [item.from], status: 'exists' });
        else report.unmapped.push({ from: item.from, reason: `Page ${item.page_id} has a different note in the notebook already: merge this one by hand (list_notebook_entries kind page_note, update_notebook_entry).` });
        continue;
      }
      try { await client.get(siteId, `pages/${encodeURIComponent(item.page_id!)}`); }
      catch (error) {
        if (error instanceof ApiError && error.status === 404) { report.unmapped.push({ from: item.from, reason: `There is no Page ${item.page_id} in this Version: decide whether the note belongs to another Page.` }); continue; }
        throw error;
      }
    } else if (match) { report.writes.push({ target, from: [item.from], status: 'exists' }); continue; }
    const result: WriteResult = { target, from: [item.from], status: 'planned' };
    report.writes.push(result); entryWrites.push({ item, result });
  }
  if (dryRun) return report;

  let stop = false;
  const run = async (result: WriteResult, write: () => Promise<void>) => {
    if (stop) return;
    try { await write(); result.status = 'written'; }
    catch (error) {
      result.status = 'failed';
      const details = error instanceof ApiError ? (error.body as { details?: { errors?: Array<{ path: string; message: string }> } } | null)?.details?.errors : undefined;
      result.error = `${error instanceof Error ? error.message : String(error)}${details?.length ? ` (${details.map(d => `${d.path} ${d.message}`).join('; ')})` : ''}`;
      if (fatal(error)) stop = true;
    }
  };
  for (const { item, result } of sectionWrites) {
    const document = documents.get(item.kind)!;
    await run(result, async () => {
      const response = await client.patch<{ document: { updated_at: string } }>(siteId, `notebook/documents/${item.kind}`, {
        section: item.section, content: item.content, ...(document.exists ? { expected_updated_at: document.updated_at } : {}),
      });
      document.exists = true; document.updated_at = response.document.updated_at;
    });
  }
  for (const { item, result } of entryWrites) {
    await run(result, async () => { await client.post(siteId, `records/notebook/${item.kind}`, { data: item.data, ...(item.page_id ? { page_id: item.page_id } : {}) }); });
  }
  return report;
}

const origin = (from: Origin) => from.heading ? `${from.file} › ${from.heading}` : from.file;

export function formatImportReport(report: ImportReport): string {
  const lines: string[] = [];
  lines.push(report.dry_run
    ? `Notebook import plan for Site ${report.site_id}. Dry run: nothing was written.`
    : `Notebook import for Site ${report.site_id}.`);
  const group = (title: string, rows: string[]) => { if (rows.length) lines.push('', `${title} (${rows.length}):`, ...rows.map(row => `  ${row}`)); };
  const writes = (status: WriteStatus) => report.writes.filter(item => item.status === status).map(item => `${item.target}  <- ${item.from.map(origin).join(', ')}${item.error ? `\n    ${item.error}` : ''}`);
  group(report.dry_run ? 'Would write' : 'Written', writes(report.dry_run ? 'planned' : 'written'));
  if (!report.dry_run) group('Not written', [...writes('failed'), ...writes('planned')]);
  group('Already in the notebook, skipped', writes('exists'));
  group('Not imported: place these yourself', report.unmapped.map(item => `${origin(item.from)}: ${item.reason}${item.text ? `\n    "${item.text}"` : ''}`));
  group('Left in the workspace', report.local.map(item => `${origin(item.from)}: ${item.reason}`));
  if (!report.writes.length && !report.unmapped.length) lines.push('', 'Nothing to import: no brief/, decisions.md, sources/ or pages/ notes with content.');
  if (report.dry_run && report.writes.some(item => item.status === 'planned')) lines.push('', 'Run it again without --dry-run to write.');
  if (!report.dry_run && report.unmapped.length) lines.push('', 'The local files are kept. Place the items above with the notebook tools, then archive or delete the files yourself.');
  return lines.join('\n');
}
