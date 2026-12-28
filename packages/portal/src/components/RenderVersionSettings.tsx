import { useMemo, useState } from 'react';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import { clientTranslator, type Labels } from '../i18n/client';
import type { RenderVersionInfo } from '@typeroll/shared';

interface Props {
  siteId: string;
  version: number;
  latest: number;
  /** Every known version, oldest first. */
  versions: RenderVersionInfo[];
  canChange: boolean;
  /** The card's words in the person's interface language (labelsFor(language, 'site.settings.', 'site.common.')); English when left out. */
  labels?: Labels;
}

/**
 * Shows the site's platform render version and lets an admin preview and
 * apply an upgrade. Nothing changes until "Upgrade" is pressed; the preview
 * opens the site rendered with the target version.
 */
export default function RenderVersionSettings({ siteId, version, latest, versions, canChange, labels }: Props) {
  const t = useMemo(() => clientTranslator(english, labels), [labels]);
  const [current, setCurrent] = useState(version);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const upgrades = versions.filter(info => info.version > current);
  const target = upgrades.length ? latest : null;

  async function preview(renderVersion: number) {
    setError('');
    const response = await fetch(`/api/sites/${siteId}/preview-link`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ render_version: renderVersion }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.url) { setError(body.error ?? t('site.settings.rendering.preview_failed')); return; }
    window.open(body.url, '_blank', 'noopener');
  }

  async function apply(renderVersion: number) {
    setBusy(true);
    setError('');
    const response = await fetch(`/api/sites/${siteId}/render-version`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ render_version: renderVersion }),
    });
    const body = await response.json().catch(() => ({}));
    setBusy(false);
    if (!response.ok) { setError(body.error ?? t('site.settings.rendering.change_failed')); return; }
    setCurrent(renderVersion);
  }

  return (
    <div className="card stack">
      <h2 style={{ fontSize: '1.125rem', margin: 0 }}>{t('site.settings.design.rendering.title')}</h2>
      <p className="muted text-sm" style={{ margin: 0 }}>
        {t('site.settings.rendering.intro')}
      </p>
      <p style={{ margin: 0 }}>
        {t('site.settings.rendering.current_before')}<strong>{t('site.settings.rendering.current_version', { version: current })}</strong>
        {current === latest ? t('site.settings.rendering.current_latest') : t('site.settings.rendering.current_available', { latest })}
      </p>
      {upgrades.length > 0 && (
        <div className="stack" style={{ gap: '.5rem' }}>
          {upgrades.map(info => (
            <div key={info.version}>
              <strong>{t('site.settings.rendering.version_heading', { version: info.version, title: info.title })}</strong>
              <ul style={{ margin: '.25rem 0 0 1.25rem' }}>
                {info.changes.map(change => <li key={change}>{change}</li>)}
              </ul>
            </div>
          ))}
        </div>
      )}
      {error && <p role="alert" style={{ margin: 0, color: 'var(--color-danger)' }}>{error}</p>}
      <div className="row" style={{ gap: '.5rem', flexWrap: 'wrap' }}>
        {target !== null && (
          <button type="button" className="btn btn--secondary" onClick={() => preview(target)}>
            {t('site.settings.rendering.preview', { version: target })}
          </button>
        )}
        {target !== null && canChange && (
          <button type="button" className="btn" disabled={busy} onClick={() => apply(target)}>
            {t('site.settings.rendering.upgrade', { version: target })}
          </button>
        )}
        {current > 1 && canChange && (
          <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => apply(current - 1)}>
            {t('site.settings.rendering.return', { version: current - 1 })}
          </button>
        )}
      </div>
    </div>
  );
}
