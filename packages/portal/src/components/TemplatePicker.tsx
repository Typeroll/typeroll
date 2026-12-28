// Page templates apply to every Page; content-type restrictions filter choices.

import { useEffect, useState } from 'react';
import { contentTypeAllowsTemplate, countBlockH1s, isRepeatedPageTitle, pageBodyH1s, resolveTemplateH1Conflict, type Block, type ContentType, type PageTemplate } from '@typeroll/shared';
import { ExternalLink } from 'lucide-react';
import { englishContent, useContentT, type ContentT } from './content-i18n';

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
export function templateHeadingConflict(template: Pick<PageTemplate, 'blocks'> | undefined, blocks: Block[] | undefined, title: string, t: ContentT = englishContent): { headings: string[]; action: string } | null {
  if (!template || !blocks || !countBlockH1s(template.blocks ?? [])) return null;
  const h1s = pageBodyH1s(blocks);
  if (!h1s.length) return null;
  const repeated = new Set<string>();
  const walk = (list: Block[]) => { for (const block of list) { if (isRepeatedPageTitle(block, title)) repeated.add(block.id); walk(block.children ?? []); for (const slot of block.slots ?? []) walk(slot); } };
  walk(blocks);
  const removed = h1s.filter(h1 => repeated.has(h1.block_id)).length;
  const action = t(removed === h1s.length ? (removed === 1 ? 'content.editor.template_picker.remove_title' : 'content.editor.template_picker.remove_titles')
    : removed ? 'content.editor.template_picker.remove_and_change' : 'content.editor.template_picker.change_h2');
  return { headings: h1s.map(h1 => h1.text ? `“${h1.text}”` : t(h1.type === 'template/page_title' ? 'content.editor.template_picker.title_block' : 'content.editor.template_picker.html_h1')), action };
}

export default function TemplatePicker({ siteId, currentTemplate, contentType = 'page', defaultTemplate, onChange, blocks, pageTitle = '', onFixHeadings }: Props) {
  const t = useContentT();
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
        if (!templates.ok || !types.ok) throw new Error(t('content.editor.template_picker.load_failed'));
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
  const conflict = onFixHeadings ? templateHeadingConflict(allTemplates.find(template => template.id === effectiveId), blocks, pageTitle, t) : null;

  return (
    <div style={shell}>
      <div style={header}>
        <strong style={headerLabel}>{t('content.editor.template_picker.heading')}</strong>
        <a
          href={`/app/sites/${siteId}/templates`}
          target="_blank"
          rel="noopener"
          style={extLink}
          title={t('content.editor.template_picker.open_list')}
        >
          <ExternalLink size={11} />
        </a>
      </div>
      {loading ? <p style={muted}>{t('content.editor.template_picker.loading')}</p> : error ? <p role="alert" style={errorMsg}>{error}</p> : (
        <>
          <select
            aria-label={t('content.editor.template_picker.select_label')}
            value={selected}
            disabled={loading}
            onChange={(e) => { setSelected(e.target.value); onChange(e.target.value); }}
            style={selectInput}
          >
            <option value="">{t((type?.template || defaultTemplate) ? 'content.editor.template_picker.use_default' : 'content.editor.template_picker.no_default')}</option>
            {selected && !templates.some(template => template.id === selected) && <option value={selected} disabled>{t('content.editor.template_picker.unavailable')}</option>}
            {templates.map((template) => (
              <option key={template.id} value={template.id}>{template.label}</option>
            ))}
          </select>
          {selected && (
            <p style={muted}>
              {t('content.editor.template_picker.where')}
            </p>
          )}
          {conflict && (
            <div role="status" data-template-heading-conflict style={conflictBox}>
              <p style={{ margin: 0 }}>
                {t('content.editor.template_picker.conflict', { count: conflict.headings.length, headings: conflict.headings.join(', ') })}
              </p>
              <button type="button" className="btn btn--secondary" style={fixButton} onClick={() => onFixHeadings!(resolveTemplateH1Conflict(blocks ?? [], pageTitle))}>{conflict.action}</button>
            </div>
          )}
        </>
      )}
      <p style={muted}>{t('content.editor.template_picker.apply_note')}</p>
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
