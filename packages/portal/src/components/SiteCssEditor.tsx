import { useState } from 'react';
import { announceSaved } from './saved-notice';
import type { SiteStyle } from '@typeroll/shared';
import CustomCssEditor from './CustomCssEditor';
import { useMediaWords, withNodes } from './use-media-words';
import type { Labels } from '../i18n/client';

/** Site-wide custom CSS on the Styles page, with a preview of the site. */
export default function SiteCssEditor({ siteId, initialCss, styles, canEdit, labels }: { siteId: string; initialCss: string; styles: SiteStyle[]; canEdit: boolean; labels?: Labels | null }) {
  const t = useMediaWords(labels);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const hints = styles
    .filter(style => !['body', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'link'].includes(style.role ?? ''))
    .map(style => ({ className: `s-${style.id}`, label: t('media.css.hint_label', { name: style.name }) }));

  async function openPreview() {
    setPreviewError(null);
    const res = await fetch(`/api/sites/${siteId}/preview-link`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const body = await res.json().catch(() => ({})) as { url?: string; error?: string };
    if (!res.ok || !body.url) { setPreviewError(body.error ?? t('media.css.preview_failed')); return; }
    window.open(body.url, '_blank', 'noopener');
  }

  if (!canEdit) {
    return <section className="site-css" aria-labelledby="site-css-title">
      <h2 id="site-css-title">{t('media.css.heading')}</h2>
      <p className="muted">{t('media.css.admins_only')}</p>
      {initialCss && <pre className="site-css__readonly">{initialCss}</pre>}
    </section>;
  }

  return (
    <section className="site-css" aria-labelledby="site-css-title">
      <h2 id="site-css-title">{t('media.css.heading')}</h2>
      <CustomCssEditor
        labels={labels}
        theme="light"
        label={t('media.css.label')}
        value={initialCss}
        classHints={hints}
        help={<>{withNodes(t('media.css.help'), { style_class: <code key="style">.s-…</code>, data_block: <code key="data">[data-block]</code>, block_class: <code key="block">.block-…</code> })}</>}
        onSave={async css => {
          const res = await fetch(`/api/sites/${siteId}/custom-css`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ css }) });
          const body = await res.json().catch(() => ({})) as { warnings?: string[]; error?: string };
          if (!res.ok) throw new Error(body.error ?? t('media.css.saving_failed', { status: res.status }));
          announceSaved();
          return body.warnings;
        }}
      />
      <div style={{ display: 'flex', gap: '.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" className="btn btn--secondary" onClick={() => void openPreview()}>{t('media.css.preview_site')}</button>
        <span className="muted" style={{ fontSize: '.85rem' }}>{t('media.css.preview_note')}</span>
        {previewError && <span role="alert" style={{ color: 'var(--color-danger)' }}>{previewError}</span>}
      </div>
      <style>{`.site-css { display: grid; gap: .75rem; margin-top: 2.5rem; padding-top: 1.5rem; border-top: 1px solid var(--color-border); max-width: 960px; } .site-css h2 { font-size: 1.25rem; } .site-css__readonly { white-space: pre-wrap; font: 12px/1.6 var(--font-mono); background: #fff; border: 1px solid var(--color-border); padding: 10px; border-radius: 6px; }`}</style>
    </section>
  );
}
