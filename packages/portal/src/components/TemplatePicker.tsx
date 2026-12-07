// Page templates apply to every Page; content-type restrictions filter choices.

import { useEffect, useState } from 'react';
import { contentTypeAllowsTemplate, countBlockH1s, isRepeatedPageTitle, pageBodyH1s, resolveTemplateH1Conflict, type Block, type ContentType, type PageTemplate } from '@typeroll/shared';
import { ExternalLink } from 'lucide-react';

interface Props {
  siteId: string;
  pageId: string;
  currentTemplate?: string;
  contentType?: string;
  defaultTemplate?: string;
  onChange: (template: string) => void;
  /** The page's current blocks and title: with `onFixHeadings`, a template that shows the title as H1 offers to fix the page's own H1s. */
  blocks?: Block[];
  pageTitle?: string;
  /** Replaces the page's blocks with the fixed ones (lib: resolveTemplateH1Conflict). */
  onFixHeadings?: (blocks: Block[]) => void;
}

/**
 * The page's own H1s that clash with a template showing the title as H1, and
 * the button text for the one-step fix: a heading that only repeats the title
 * is removed, any other H1 becomes an H2. Null when nothing clashes.
 */
export function templateHeadingConflict(template: Pick<PageTemplate, 'blocks'> | undefined, blocks: Block[] | undefined, title: string): { headings: string[]; action: string } | null {
  if (!template || !blocks || !countBlockH1s(template.blocks ?? [])) return null;
  const h1s = pageBodyH1s(blocks);
  if (!h1s.length) return null;
  const repeated = new Set<string>();
  const walk = (list: Block[]) => { for (const block of list) { if (isRepeatedPageTitle(block, title)) repeated.add(block.id); walk(block.children ?? []); for (const slot of block.slots ?? []) walk(slot); } };
  walk(blocks);
  const removed = h1s.filter(h1 => repeated.has(h1.block_id)).length;
  const action = removed === h1s.length ? (removed === 1 ? 'Remove the repeated title' : 'Remove the repeated titles')
    : removed ? 'Remove the repeated title, change the rest to H2' : 'Change to H2';
  return { headings: h1s.map(h1 => h1.text ? `“${h1.text}”` : h1.type === 'template/page_title' ? 'the Page title block' : 'an H1 in the HTML'), action };
}

export default function TemplatePicker({ siteId, currentTemplate, contentType = 'page', defaultTemplate, onChange, blocks, pageTitle = '', onFixHeadings }: Props) {
  const [templates, setTemplates] = useState<PageTemplate[]>([]);
  const [allTemplates, setAllTemplates] = useState<PageTemplate[]>([]);
  const [selected, setSelected] = useState<string>(currentTemplate ?? '');
  const [type, setType] = useState<ContentType | undefined>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(null);
    Promise.all([fetch(`/api/sites/${siteId}/templates`, { signal: controller.signal }), fetch(`/api/sites/${siteId}/content-types`, { signal: controller.signal })])
      .then(async ([templates, types]) => {
        if (!templates.ok || !types.ok) throw new Error('Could not load template choices. Reload and try again.');
        return Promise.all([templates.json(), types.json()]);
      })
      .then(([data, definitions]) => {
        const definition = (definitions.content_types as ContentType[]).find(type => type.id === contentType);
        setType(definition);
        setAllTemplates(data.templates as PageTemplate[]);
        setTemplates((data.templates as PageTemplate[]).filter(template => template.status === 'published' && definition && contentTypeAllowsTemplate(definition, template)));
        setLoading(false);
      }).catch(error => { if (error.name !== 'AbortError') { setError(error.message); setLoading(false); } });
    return () => controller.abort();
  }, [siteId, contentType]);
  useEffect(() => { setSelected(currentTemplate ?? ''); }, [currentTemplate]);
  // The template the page uses: its own choice, else the content type's default.
  const effectiveId = selected || type?.template || defaultTemplate;
  const conflict = onFixHeadings ? templateHeadingConflict(allTemplates.find(template => template.id === effectiveId), blocks, pageTitle) : null;

  return (
    <div style={shell}>
      <div style={header}>
        <strong style={headerLabel}>Template</strong>
        <a
          href={`/app/sites/${siteId}/templates`}
          target="_blank"
          rel="noopener"
          style={extLink}
          title="Open the template list"
        >
          <ExternalLink size={11} />
        </a>
      </div>
      {loading ? <p style={muted}>Loading templates…</p> : error ? <p role="alert" style={errorMsg}>{error}</p> : (
        <>
          <select
            aria-label="Page template"
            value={selected}
            disabled={loading}
            onChange={(e) => { setSelected(e.target.value); onChange(e.target.value); }}
            style={selectInput}
          >
            <option value="">{(type?.template || defaultTemplate) ? "Use content type’s default template" : "No default template"}</option>
            {selected && !templates.some(template => template.id === selected) && <option value={selected} disabled>Current template unavailable — choose another</option>}
            {templates.map((t) => (
              <option key={t.id} value={t.id}>{t.label}</option>
            ))}
          </select>
          {selected && (
            <p style={muted}>
              The page's own blocks appear where the template's Page content block is.
            </p>
          )}
          {conflict && (
            <div role="status" data-template-heading-conflict style={conflictBox}>
              <p style={{ margin: 0 }}>
                This template shows the page title as the main heading (H1), and a page has only one H1.
                The page's own H1 {conflict.headings.length === 1 ? 'heading' : 'headings'} {conflict.headings.join(', ')} must go or become H2 before the page can be saved.
              </p>
              <button type="button" className="btn btn--secondary" style={fixButton} onClick={() => onFixHeadings!(resolveTemplateH1Conflict(blocks ?? [], pageTitle))}>{conflict.action}</button>
            </div>
          )}
        </>
      )}
      <p style={muted}>Save the page to apply this choice. Choosing the default follows future changes to the content type’s template.</p>
    </div>
  );
}

const shell: React.CSSProperties = {
  padding: '0.75rem',
  border: '1px solid var(--color-border, #2a2a30)',
  borderRadius: 8,
  marginTop: '0.5rem',
};
const header: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 4, marginBottom: 6,
};
const headerLabel: React.CSSProperties = { fontSize: '.85rem' };
const extLink: React.CSSProperties = {
  color: '#a1a1aa', textDecoration: 'none', display: 'inline-flex', alignItems: 'center',
};
const selectInput: React.CSSProperties = {
  width: '100%', padding: '.4rem .6rem', background: '#1f1f23', color: '#fafafa',
  border: '1px solid #2a2a30', borderRadius: 6, fontSize: '.85rem',
};
const muted: React.CSSProperties = {
  color: '#a1a1aa', fontSize: '.8rem', margin: '.5rem 0 0',
};
const link: React.CSSProperties = { color: '#a5b4fc' };
const errorMsg: React.CSSProperties = { marginTop: 8, color: '#ef4444', fontSize: '.85rem' };
const conflictBox: React.CSSProperties = {
  display: 'grid', gap: 8, marginTop: 8, padding: '.6rem .7rem', borderRadius: 6, fontSize: '.82rem', lineHeight: 1.45,
  color: '#fde68a', background: 'rgba(245, 158, 11, .1)', border: '1px solid rgba(245, 158, 11, .45)',
};
const fixButton: React.CSSProperties = { justifySelf: 'start', minHeight: 36 };
