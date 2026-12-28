import { useEffect, useMemo, useState, type FormEvent } from 'react';
import PublishingCard from './PublishingCard';
import PublishingCloudflareConnection from './PublishingCloudflareConnection';
import ConnectionMenu from './ConnectionMenu';
import { HostingMigrationCard } from './HostingMigrationCard';
import { cloudflareCardState, cloudflareStatus, readCloudflareReturn } from './cloudflare-return';
import { coreT } from './publishing-text';
import type { CloudflareConnectionDiagnosis } from '../lib/publishing/cloudflare-diagnosis';
import type { CloudflarePermissionReport } from '../lib/publishing/cloudflare-capabilities';
import { clientTranslator, type ClientTranslator, type Labels } from '../i18n/client';
import english from '../i18n/catalogs/en/core.json' with { type: 'json' };

type Translate = ClientTranslator<keyof typeof english>;

type Group = { id: string; name: string; revision: string; sites_domain: string | null; dns_mode: string;
  connection: { status: string; revision: string; cloudflare: { account_id?: string; account_name: string } | null };
  account_choices?: Array<{ id: string; name: string }>; cloudflare_diagnosis?: CloudflareConnectionDiagnosis; cloudflare_permissions?: CloudflarePermissionReport };
async function request(path: string, t: Translate, method = 'GET', body?: unknown) {
  const response = await fetch(path, { method, cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || t('core.hosting.error.update')), { code: data.code });
  return data;
}
const root = '/api/orgs/publishing';

export default function HostingGroups({ labels }: {
  /** The section's words in the person's language (coreLabelsFor(language, 'HostingGroups')); English without them. */
  labels?: Labels | null;
}) {
  const t = useMemo<Translate>(() => clientTranslator(english, labels), [labels]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  // Which Hosting Group the person just came back from Cloudflare for, explained inside that group's card.
  const [returned, setReturned] = useState<{ result: string; groupId: string } | null>(null);
  const [setupAvailable, setSetupAvailable] = useState(true);
  const refresh = async () => {
    const data = await request(`${root}/hosting-groups`, t);
    setGroups(data.groups);
    if (typeof data.cloudflare_setup?.available === 'boolean') setSetupAvailable(data.cloudflare_setup.available);
  };
  useEffect(() => {
    setReturned(readCloudflareReturn());
    void refresh().catch(error => setFeedback({ error: true, text: error.message }));
  }, []);
  async function action(work: () => Promise<unknown>, message: string) {
    setBusy(true); setFeedback(null);
    try { await work(); await refresh(); setFeedback({ error: false, text: message }); }
    catch (error) { setFeedback({ error: true, text: error instanceof Error ? error.message : t('core.hosting.error.update') }); }
    finally { setBusy(false); }
  }
  function save(event: FormEvent<HTMLFormElement>, group?: Group) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    void action(async () => { await request(`${root}/hosting-groups`, t, 'POST', { ...values, ...(group ? { id: group.id, revision: group.revision } : {}) }); if (!group) form.reset(); }, group ? t('core.hosting.saved') : t('core.hosting.created'));
  }
  return <section className="stack" style={{ maxWidth: 760, marginBottom: '1.5rem' }} aria-label={t('core.hosting.title')}>
    <h2>{t('core.hosting.title')}</h2>
    <p>{t('core.hosting.intro_default')}</p>
    <p>{t('core.hosting.intro_shared')}</p>
    {feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    {groups.map(group => {
      const connected = group.connection.status === 'connected';
      return <PublishingCard key={group.id} id={`hosting-${group.id}`} title={group.name}
        actions={group.id !== 'default' && connected ? <ConnectionMenu label="Cloudflare" labels={labels ?? undefined} disabled={busy}
          consequence={t('core.hosting.menu.consequence')}
          items={[{ label: t('core.hosting.menu.renew'), onSelect: () => void action(async () => {
            const result = await request(`${root}/cloudflare`, t, 'POST', { action: 'start', hosting_group_id: group.id });
            window.location.assign(result.authorization_url);
          }, t('core.hosting.opening')) }]}
          onDisconnect={() => void action(() => request(`${root}/cloudflare`, t, 'DELETE', { revision: group.connection.revision, hosting_group_id: group.id }), t('core.hosting.disconnected'))} /> : undefined}
        state={group.id === 'default' ? 'neutral' : !connected ? (group.cloudflare_diagnosis ? cloudflareCardState(group.cloudflare_diagnosis) : 'error') : group.sites_domain ? 'ready' : 'waiting'}
        status={group.id === 'default' ? t('core.hosting.status.default') : !connected ? (group.cloudflare_diagnosis && group.cloudflare_diagnosis.outcome !== 'sign_in_required' ? cloudflareStatus(coreT(labels))[group.cloudflare_diagnosis.outcome] : t('core.hosting.status.connect')) : `${group.connection.cloudflare?.account_name ?? t('core.hosting.status.connected')} · ${group.sites_domain || t('core.hosting.status.no_base')}`}>
        {group.id === 'default' ? <p>{t('core.hosting.default_body')}</p> : <>
          <form onSubmit={event => save(event, group)} className="stack">
            <label className="field">{t('core.hosting.name')}<input name="name" defaultValue={group.name} maxLength={80} required /></label>
            <label className="field">{t('core.hosting.base')}<input name="sites_domain" defaultValue={group.sites_domain ?? ''} placeholder="sites2.example.com" autoCapitalize="none" spellCheck={false} /></label>
            <label className="field">{t('core.hosting.dns')}<select name="dns_mode" defaultValue={group.dns_mode}><option value="automatic">{t('core.hosting.dns.automatic')}</option><option value="external">{t('core.hosting.dns.external')}</option></select></label>
            <button className="btn" disabled={busy}>{t('core.hosting.change')}</button>
          </form>
          <details><summary>{t('core.hosting.setup.summary')}</summary><p>{t('core.hosting.setup.body')}</p></details>
          <PublishingCloudflareConnection labels={labels ?? undefined} groupId={group.id} connection={group.connection} diagnosis={group.cloudflare_diagnosis} choices={group.account_choices} permissions={group.cloudflare_permissions}
            available={setupAvailable} returned={returned?.groupId === group.id ? returned.result : null} disabled={busy} onRefresh={refresh} />
        </>}
      </PublishingCard>;
    })}
    <details><summary>{t('core.hosting.add')}</summary>
      <form onSubmit={event => save(event)} className="stack" style={{ marginTop: '1rem' }}>
        <label className="field">{t('core.hosting.name')}<input name="name" placeholder="Hosting 2" maxLength={80} required /></label>
        <label className="field">{t('core.hosting.base')}<input name="sites_domain" placeholder="sites2.example.com" autoCapitalize="none" spellCheck={false} /></label>
        <label className="field">{t('core.hosting.dns')}<select name="dns_mode"><option value="automatic">{t('core.hosting.dns.automatic')}</option><option value="external">{t('core.hosting.dns.external')}</option></select></label>
        <button className="btn" disabled={busy}>{t('core.hosting.create')}</button>
      </form>
    </details>
  </section>;
}

export function SiteHostingGroup({ siteId, canPublish = true, labels }: {
  siteId: string; canPublish?: boolean;
  /** The words in the person's language (coreLabels(language, 'hosting')); English without them. */
  labels?: Labels | null;
}) {
  const t = useMemo<Translate>(() => clientTranslator(english, labels), [labels]);
  const [data, setData] = useState<{ selected: { id: string; name: string }; groups: Array<{ id: string; name: string }> } | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  // A published site moves through the guided hosting migration instead.
  const [migrationTarget, setMigrationTarget] = useState<string | null>(null);
  const [openMigration, setOpenMigration] = useState(false);
  const url = `/api/sites/${encodeURIComponent(siteId)}/publishing/hosting-group`;
  const migrationUrl = `/api/sites/${encodeURIComponent(siteId)}/publishing/hosting-migration`;
  useEffect(() => { void request(url, t).then(setData).catch(error => { setError(true); setMessage(error.message); }); }, [url]);
  useEffect(() => { void request(migrationUrl, t).then(view => setOpenMigration(!!view.migration && !['completed', 'cancelled'].includes(view.migration.state))).catch(() => {}); }, [migrationUrl]);
  if (openMigration || migrationTarget) return <HostingMigrationCard siteId={siteId} canPublish={canPublish} labels={labels} targetGroupId={migrationTarget ?? undefined} onClose={() => { setMigrationTarget(null); setOpenMigration(false); void request(url, t).then(setData); }} />;
  return <div className="stack">
    {data && data.groups.length > 1 && <form className="stack" onSubmit={async event => {
      event.preventDefault(); const groupId = new FormData(event.currentTarget).get('hosting_group_id'); setBusy(true); setMessage('');
      try { await request(url, t, 'PUT', { hosting_group_id: groupId, previous_group_id: data.selected.id }); setData(await request(url, t)); setError(false); setMessage(t('core.hosting.saved')); }
      catch (error) {
        if (error instanceof Error && (error as Error & { code?: string }).code === 'hosting_migration_required' && typeof groupId === 'string') { setMigrationTarget(groupId); return; }
        setError(true); setMessage(error instanceof Error ? error.message : t('core.hosting.error.save'));
      }
      finally { setBusy(false); }
    }}><label className="field">{t('core.hosting.site.label')}<select name="hosting_group_id" key={data.selected.id} defaultValue={data.selected.id}>{data.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label><button className="btn" disabled={busy}>{t('core.hosting.change')}</button></form>}
    {message && <p role={error ? 'alert' : 'status'}>{message}</p>}
  </div>;
}
