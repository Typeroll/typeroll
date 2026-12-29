import { useEffect, useId, useState } from 'react';
import { askInPage, dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';
import { ENGLISH, coreT, type Labels } from './publishing-text';
import { richLabel } from './rich-label';

interface ExtensionSummary {
  id: string;
  name: string;
  distribution: 'private' | 'unlisted' | 'public';
  status: 'active' | 'suspended';
  client_id: string;
}

interface VersionSummary {
  version: string;
  status: string;
  manifest_sha256: string;
  published_at?: string;
}

const VERSION_STATUSES = ['draft', 'published', 'deprecated', 'revoked'] as const;

export default function DeveloperExtensions({ labels }: {
  /** The page's words in the person's interface language (`core.developer.`, `core.common.`); English when left out. */
  labels?: Labels;
}) {
  const t = coreT(labels);
  const cancel = t === ENGLISH ? {} : { cancelLabel: t('core.common.cancel') };
  // Stored values read as words; a value this portal has no word for reads as stored.
  const distributionWord = (value: ExtensionSummary['distribution']) => (t === ENGLISH ? value : t(`core.developer.distribution.${value}`).toLocaleLowerCase(labels?.language));
  const statusWord = (value: string) => { const known = VERSION_STATUSES.find(status => status === value); return known ? t(`core.developer.status.${known}`) : value; };
  const [extensions, setExtensions] = useState<ExtensionSummary[]>([]);
  const [versions, setVersions] = useState<Record<string, VersionSummary[]>>({});
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [manifest, setManifest] = useState('');
  const [selected, setSelected] = useState('');
  const id = useId();

  async function load() {
    const response = await fetch('/api/developer/extensions');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? t('core.developer.error.load'));
    setExtensions(data.extensions ?? []);
    const details = await Promise.all((data.extensions ?? []).map(async (extension: ExtensionSummary) => {
      const detail = await fetch(`/api/developer/extensions/${encodeURIComponent(extension.id)}`);
      const payload = await detail.json();
      return [extension.id, payload.versions ?? []] as const;
    }));
    setVersions(Object.fromEntries(details));
  }

  useEffect(() => { load().catch((err) => setError(err.message)); }, []);

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(''); setSecret(null);
    const form = new FormData(event.currentTarget);
    const response = await fetch('/api/developer/extensions', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: form.get('id'), name: form.get('name'), distribution: form.get('distribution'),
        trusted_origins: String(form.get('trusted_origins') ?? '').split(/\s+/).filter(Boolean),
      }),
    });
    const data = await response.json(); setBusy(false);
    if (!response.ok) return setError(data.error ?? t('core.developer.error.create'));
    setSecret(data.client_secret); event.currentTarget.reset(); await load();
  }

  async function saveVersion(event: React.FormEvent) {
    event.preventDefault(); if (!selected) return; setBusy(true); setError('');
    let parsed: unknown;
    try { parsed = JSON.parse(manifest); } catch { setBusy(false); return setError(t('core.developer.error.json')); }
    const response = await fetch(`/api/developer/extensions/${encodeURIComponent(selected)}/versions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ manifest: parsed }),
    });
    const data = await response.json(); setBusy(false);
    if (!response.ok) return setError(data.error ?? t('core.developer.error.validation'));
    await load();
  }

  async function publish(extensionId: string, version: string) {
    if (!await confirmInPage({ title: t('core.developer.publish.title', { version }), body: [t('core.developer.publish.body')], confirmLabel: t('core.developer.publish.confirm', { version }), ...cancel })) return;
    setBusy(true); setError('');
    const response = await fetch(`/api/developer/extensions/${encodeURIComponent(extensionId)}/versions/${encodeURIComponent(version)}/publish`, { method: 'POST' });
    const data = await response.json(); setBusy(false);
    if (!response.ok) return setError(data.error ?? t('core.developer.error.publish'));
    await load();
  }

  async function lifecycle(extensionId: string, version: string, status: 'deprecated' | 'revoked') {
    const answer = status === 'revoked'
      ? await askInPage({ ...dangerConfirmation(t('core.developer.revoke.title', { version }), t('core.developer.revoke.body'), t('core.developer.revoke.confirm')), ...cancel, field: { label: t('core.developer.revoke.reason'), required: true, maxLength: 2000 } })
      : await askInPage({ title: t('core.developer.deprecate.title', { version }), body: [t('core.developer.deprecate.body')], confirmLabel: t('core.developer.deprecate.confirm'), ...cancel });
    if (!answer) return;
    const reason = status === 'revoked' ? answer.text : undefined;
    setBusy(true); setError('');
    const response = await fetch(`/api/developer/extensions/${encodeURIComponent(extensionId)}/versions/${encodeURIComponent(version)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status, reason }),
    });
    const data = await response.json(); setBusy(false);
    if (!response.ok) return setError(data.error ?? t('core.developer.error.version'));
    await load();
  }

  async function rotateClientSecret(extensionId: string) {
    if (!await confirmInPage({ ...dangerConfirmation(t('core.developer.rotate.title'), t('core.developer.rotate.body'), t('core.developer.rotate.confirm')), ...cancel })) return;
    setBusy(true); setError(''); setSecret(null);
    const response = await fetch(`/api/developer/extensions/${encodeURIComponent(extensionId)}/credentials/rotate`, { method: 'POST' });
    const data = await response.json(); setBusy(false);
    if (!response.ok) return setError(data.error ?? t('core.developer.error.rotate'));
    setSecret(data.client_secret);
  }

  async function changeDistribution(event: React.FormEvent<HTMLFormElement>, extension: ExtensionSummary) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const distribution = String(form.get('distribution')) as ExtensionSummary['distribution'];
    if (distribution === extension.distribution) return;
    if (!await confirmInPage({ title: t('core.developer.distribution.title', { from: distributionWord(extension.distribution), to: distributionWord(distribution) }), body: [t('core.developer.distribution.body')], confirmLabel: t('core.developer.distribution.confirm'), ...cancel })) return;
    setBusy(true); setError('');
    const response = await fetch(`/api/developer/extensions/${encodeURIComponent(extension.id)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ distribution }),
    });
    const data = await response.json(); setBusy(false);
    if (!response.ok) return setError(data.error ?? t('core.developer.error.distribution'));
    await load();
  }

  // Fields and buttons use the portal's own classes (.field, .btn); rows wrap, so nothing is cut off on a phone.
  return <div style={{ display: 'grid', gap: '1rem', minWidth: 0 }}>
    {error && <p role="alert" className="notice notice--error" style={{ color: 'var(--color-danger)', overflowWrap: 'anywhere' }}>{error}</p>}
    {secret && <div className="card notice notice--warning" role="status">
      {richLabel(t('core.developer.secret.copy'))}
      <code style={{ display: 'block', marginTop: '.5rem', overflowWrap: 'anywhere' }}>{secret}</code>
    </div>}

    <section className="card" style={{ minWidth: 0 }}>
      <h2>{t('core.developer.create.title')}</h2>
      <form onSubmit={create} className="stack" style={{ maxWidth: 720, marginTop: '.75rem' }}>
        <div className="field"><label htmlFor={`${id}-id`}>{t('core.developer.create.id')}</label><input id={`${id}-id`} name="id" required placeholder="se.vendor.quote-generator" /></div>
        <div className="field"><label htmlFor={`${id}-name`}>{t('core.common.name')}</label><input id={`${id}-name`} name="name" required placeholder="Quote Generator" /></div>
        <div className="field"><label htmlFor={`${id}-distribution`}>{t('core.developer.distribution')}</label><select id={`${id}-distribution`} name="distribution" defaultValue="private"><option value="private">{t('core.developer.distribution.private')}</option><option value="unlisted">{t('core.developer.distribution.unlisted')}</option><option value="public">{t('core.developer.distribution.public')}</option></select></div>
        <div className="field"><label htmlFor={`${id}-origins`}>{t('core.developer.create.origins')} <span className="muted">{t('core.developer.create.origins_hint')}</span></label><input id={`${id}-origins`} name="trusted_origins" placeholder="https://admin.vendor.example https://api.vendor.example" /></div>
        <div><button className="btn" disabled={busy}>{t('core.developer.create.title')}</button></div>
      </form>
    </section>

    <section className="card" style={{ minWidth: 0 }}>
      <h2>{t('core.developer.manifest.title')}</h2>
      <form onSubmit={saveVersion} className="stack" style={{ marginTop: '.75rem' }}>
        <div className="field" style={{ maxWidth: 720 }}><label htmlFor={`${id}-extension`}>{t('core.developer.manifest.extension')}</label><select id={`${id}-extension`} value={selected} onChange={(event) => setSelected(event.target.value)} required><option value="">{t('core.developer.manifest.choose')}</option>{extensions.map((extension) => <option key={extension.id} value={extension.id}>{extension.name}</option>)}</select></div>
        <div className="field"><label htmlFor={`${id}-manifest`}>typeroll-extension.json</label><textarea id={`${id}-manifest`} rows={18} value={manifest} onChange={(event) => setManifest(event.target.value)} spellCheck={false} placeholder={t('core.developer.manifest.placeholder')} style={{ fontFamily: 'var(--font-mono)', fontSize: '0.875rem' }} /></div>
        <div><button className="btn" disabled={busy || !selected}>{t('core.developer.manifest.save')}</button></div>
      </form>
    </section>

    <section style={{ minWidth: 0 }}>
      <h2>{t('core.developer.list.title')}</h2>
      <div style={{ display: 'grid', gap: '.75rem', marginTop: '.75rem' }}>
        {extensions.map((extension) => <article className="card" key={extension.id} style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '.5rem 1rem', alignItems: 'start', flexWrap: 'wrap' }}>
            <div style={{ minWidth: 0 }}><h3 style={{ overflowWrap: 'anywhere' }}>{extension.name}</h3><code style={{ overflowWrap: 'anywhere' }}>{extension.id}</code><p className="muted text-sm" style={{ overflowWrap: 'anywhere' }}>{t('core.developer.list.client_id', { id: extension.client_id })}</p></div>
            <span className="status muted text-sm">{distributionWord(extension.distribution)} · {t(`core.developer.status.${extension.status}`)}</span>
          </div>
          <div style={{ marginTop: '1rem', display: 'grid', gap: '.5rem' }}>
            {(versions[extension.id] ?? []).map((version) => <div key={version.version} style={{ display: 'flex', gap: '.5rem .75rem', alignItems: 'center', flexWrap: 'wrap' }}>
              <strong>{version.version}</strong><span className="muted">{statusWord(version.status)}</span><code>{version.manifest_sha256.slice(0, 12)}</code>
              {version.status === 'draft' && <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => publish(extension.id, version.version)}>{t('core.publish.test.confirm')}</button>}
              {version.status === 'published' && <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => lifecycle(extension.id, version.version, 'deprecated')}>{t('core.developer.list.deprecate')}</button>}
              {(version.status === 'published' || version.status === 'deprecated') && <button type="button" className="btn btn--danger btn--sm" disabled={busy} onClick={() => lifecycle(extension.id, version.version, 'revoked')}>{t('core.developer.list.revoke')}</button>}
            </div>)}
          </div>
          <div style={{ marginTop: '1rem', display: 'flex', gap: '.75rem', alignItems: 'end', flexWrap: 'wrap' }}>
            <form onSubmit={(event) => changeDistribution(event, extension)} style={{ display: 'flex', gap: '.5rem', alignItems: 'end', flexWrap: 'wrap', minWidth: 0 }}>
              <div className="field"><label htmlFor={`${id}-${extension.id}-distribution`}>{t('core.developer.distribution')}</label><select id={`${id}-${extension.id}-distribution`} name="distribution" defaultValue={extension.distribution} key={extension.distribution}><option value="private">{t('core.developer.distribution.private')}</option><option value="unlisted">{t('core.developer.distribution.unlisted')}</option><option value="public">{t('core.developer.distribution.public')}</option></select></div>
              <button className="btn btn--secondary" disabled={busy}>{t('core.developer.list.update_distribution')}</button>
            </form>
            <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => rotateClientSecret(extension.id)}>{t('core.developer.list.rotate')}</button>
          </div>
        </article>)}
        {!extensions.length && <p className="muted">{t('core.developer.list.empty')}</p>}
      </div>
    </section>
  </div>;
}
