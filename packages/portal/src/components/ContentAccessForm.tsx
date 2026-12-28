// The content types one limited person may change on a site, while an external
// access provider decides access (settings/people/{userId}).

import { useEffect, useMemo, useState } from 'react';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import { clientTranslator, type Labels } from '../i18n/client';
import { ContentTypeChecks, type ContentTypeOption } from './ContentTypeChoice';

interface Props { siteId: string; userId: string; options: ContentTypeOption[]; initial: string[]; backHref: string; /** The form's words in the person's interface language (labelsFor(language, 'site.people.', 'site.common.')); English when left out. */ labels?: Labels }

export default function ContentAccessForm({ siteId, userId, options, initial, backHref, labels }: Props) {
  const t = useMemo(() => clientTranslator(english, labels), [labels]);
  const [types, setTypes] = useState(initial);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setReady(true), []);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!types.length) { setError(t('site.people.choose_content_type')); return; }
    setBusy(true); setError(null);
    try {
      const response = await fetch(`/api/sites/${encodeURIComponent(siteId)}/content-access/${encodeURIComponent(userId)}`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content_types: types }),
      });
      const body = await response.json().catch(() => null) as { error?: unknown } | null;
      if (response.ok) { window.location.assign(backHref); return; }
      setError(typeof body?.error === 'string' ? body.error : t('site.people.choice_not_saved'));
    } catch { setError(t('site.people.choice_not_saved')); }
    setBusy(false);
  }

  return (
    <form className="card stack" onSubmit={save} data-content-access-form>
      <ContentTypeChecks options={options} value={types} onChange={setTypes} idPrefix="content-access" legend={t('site.people.may_change')} disabled={!ready || busy} />
      <p className="muted text-sm" style={{ margin: 0 }}>{t('site.people.content_note')}</p>
      {error && <p role="alert" style={{ color: 'var(--color-danger)', margin: 0 }}>{error}</p>}
      <div className="row">
        <button type="submit" className="btn" disabled={!ready || busy}>{busy ? t('site.common.saving') : t('site.common.save')}</button>
        <a className="btn btn--secondary" href={backHref}>{t('site.common.cancel')}</a>
      </div>
    </form>
  );
}
