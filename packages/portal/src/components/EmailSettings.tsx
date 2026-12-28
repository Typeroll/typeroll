// Per-site email connector config (admin only). Fully data-driven: the form
// fields are rendered from the provider schemas returned by the API, so adding
// a provider (Resend, SES, …) server-side surfaces here with no UI changes.
//
// Secrets are write-only: a stored secret shows as a mask sentinel and is only
// overwritten when the admin retypes it.

import { useEffect, useMemo, useState } from 'react';
import { clientTranslator, type ClientTranslator, type Labels } from '../i18n/client';
import english from '../i18n/catalogs/en/core.json' with { type: 'json' };
import { richLabel } from './rich-label';

type Translate = ClientTranslator<keyof typeof english>;

const ENGLISH: Readonly<Record<string, string>> = english;
/**
 * A provider field's label in the person's language. The API describes the fields in English; the catalog has
 * the built-in providers' labels by provider and field (`core.email_settings.field.<provider>.<field>`). A field
 * the catalog does not know, or whose English changed, reads as the API wrote it.
 */
export function providerFieldLabel(t: Translate, provider: string | undefined, field: { key: string; label: string }): string {
  const key = `core.email_settings.field.${provider}.${field.key}`;
  return ENGLISH[key] === field.label ? t(key as keyof typeof english) : field.label;
}
/** The help under a provider field, the same way. A help with a list in it ("One of 25, 465.") keeps the list. */
export function providerFieldHelp(t: Translate, provider: string | undefined, field: { key: string; help?: string }): string | undefined {
  const key = `core.email_settings.field_help.${provider}.${field.key}`, source = ENGLISH[key];
  if (!field.help || !source) return field.help;
  if (source === field.help) return t(key as keyof typeof english);
  const [before, after] = source.split('{ports}');
  if (after === undefined || !field.help.startsWith(before!) || !field.help.endsWith(after) || field.help.length <= before!.length + after.length) return field.help;
  return t(key as keyof typeof english, { ports: field.help.slice(before!.length, field.help.length - after.length) });
}

const MASK = '••••••••';

type FieldType = 'text' | 'number' | 'boolean' | 'password';
interface ProviderField {
  key: string;
  label: string;
  type: FieldType;
  secret?: boolean;
  required?: boolean;
  placeholder?: string;
  default?: string | number | boolean;
  help?: string;
}
interface ProviderDescriptor { type: string; label: string; fields: ProviderField[] }
interface MaskedConnector {
  type: string;
  from: string;
  reply_to: string;
  config: Record<string, unknown>;
}

interface PreparedConnector extends MaskedConnector { secrets: Array<{ key: string; label: string; required: boolean }> }

type Values = Record<string, string | number | boolean>;

function defaultsFor(p: ProviderDescriptor): Values {
  const v: Values = {};
  for (const f of p.fields) {
    if (f.secret) v[f.key] = '';
    else v[f.key] = (f.default ?? (f.type === 'boolean' ? false : f.type === 'number' ? 0 : '')) as never;
  }
  return v;
}

function valuesFromConnector(p: ProviderDescriptor, c: MaskedConnector): Values {
  const v: Values = {};
  for (const f of p.fields) {
    if (f.secret) {
      const stored = c.config[f.key] as { set?: boolean } | undefined;
      v[f.key] = stored?.set ? MASK : '';
    } else {
      const raw = c.config[f.key];
      v[f.key] = (raw ?? f.default ?? (f.type === 'boolean' ? false : f.type === 'number' ? 0 : '')) as never;
    }
  }
  return v;
}

export default function EmailSettings({ siteId, organization = false, labels }: {
  siteId?: string; organization?: boolean;
  /** The form's words in the person's language (coreLabels(language, 'email_settings')); English without them. */
  labels?: Labels | null;
}) {
  const t = useMemo<Translate>(() => clientTranslator(english, labels), [labels]);
  const endpoint = organization ? '/api/orgs/email' : `/api/sites/${siteId}/integrations/email`;
  const [source, setSource] = useState<'site' | 'organization'>('site');
  const [organizationAvailable, setOrganizationAvailable] = useState(false);
  const [organizationFrom, setOrganizationFrom] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [dailyLimit, setDailyLimit] = useState(10);
  const [intervalMinutes, setIntervalMinutes] = useState(15);
  const [revision, setRevision] = useState('');
  const [sites, setSites] = useState<Array<{ id: string; name: string }>>([]);
  const [allowedSites, setAllowedSites] = useState<string[]>([]);
  const [ownSmtpRequired, setOwnSmtpRequired] = useState(false);
  const [providers, setProviders] = useState<ProviderDescriptor[]>([]);
  const [type, setType] = useState<string>('');
  const [from, setFrom] = useState('');
  const [replyTo, setReplyTo] = useState('');
  const [values, setValues] = useState<Values>({});

  const [cryptoOk, setCryptoOk] = useState(true);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Settings saved without their secrets, waiting for a person to enter them here. */
  const [prepared, setPrepared] = useState<PreparedConnector | null>(null);
  const [testTo, setTestTo] = useState('');
  const [testing, setTesting] = useState(false);

  const provider = useMemo(() => providers.find((p) => p.type === type), [providers, type]);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(endpoint);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? t('core.email_settings.error.load_status', { status: res.status }));
        const provs: ProviderDescriptor[] = data.providers ?? [];
        setProviders(provs);
        setCryptoOk(Boolean(data.crypto_configured));
        setOwnSmtpRequired(data.own_smtp_required === true);
        setSource(data.source === 'organization' ? 'organization' : 'site');
        setOrganizationAvailable(data.organization_email?.available === true);
        setOrganizationFrom(data.organization_email?.from ?? null);
        setConnected(Boolean(data.email));
        setDailyLimit(data.bulk_email?.daily_limit ?? 10);
        setIntervalMinutes(data.bulk_email?.minimum_interval_minutes ?? 15);
        setRevision(data.revision ?? ''); setSites(data.sites ?? []); setAllowedSites(data.allowed_site_ids ?? []);
        const email: MaskedConnector | null = organization ? data.email : 'site_email' in data ? data.site_email : data.email;
        const waiting: PreparedConnector | null = organization ? null : data.prepared_email ?? null;
        const waitingProvider = waiting && provs.find((p) => p.type === waiting.type);
        const initial = email && provs.find((p) => p.type === email.type);
        if (waiting && waitingProvider) {
          setPrepared(waiting);
          setSource('site');
          setType(waiting.type);
          setFrom(waiting.from);
          setReplyTo(waiting.reply_to);
          setValues(valuesFromConnector(waitingProvider, waiting));
        } else if (email && initial) {
          setType(email.type);
          setFrom(email.from);
          setReplyTo(email.reply_to);
          setValues(valuesFromConnector(initial, email));
        } else if (provs[0]) {
          setType(provs[0].type);
          setValues(defaultsFor(provs[0]));
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : t('core.email_settings.error.load'));
      } finally {
        setLoading(false);
      }
    })();
  }, [endpoint, organization]);

  function changeProvider(newType: string) {
    setType(newType);
    const p = providers.find((x) => x.type === newType);
    setValues(p ? defaultsFor(p) : {});
  }

  function setField(key: string, v: string | number | boolean) {
    setValues((prev) => ({ ...prev, [key]: v }));
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setMsg(null);
    try {
      const res = await fetch(endpoint, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(organization ? { type, from, reply_to: replyTo, config: values, allowed_site_ids: allowedSites, expected_revision: revision }
          : source === 'organization' ? { source, bulk_email: { daily_limit: dailyLimit, minimum_interval_minutes: intervalMinutes } }
          : { source, type, from, reply_to: replyTo, config: values, bulk_email: { daily_limit: dailyLimit, minimum_interval_minutes: intervalMinutes } }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? t('core.email_settings.error.save_status', { status: res.status }));
      setMsg(t('core.email_settings.saved'));
      setPrepared(data.prepared_email ?? null);
      setConnected(Boolean(data.email));
      if (data.revision) setRevision(data.revision);
      // Reflect now-stored secrets back as masked.
      const saved = organization ? data.email : 'site_email' in data ? data.site_email : source === 'site' ? data.email : null;
      if (provider && saved) setValues(valuesFromConnector(provider, saved));
    } catch (e) {
      setError(e instanceof Error ? e.message : t('core.email_settings.error.save'));
    } finally {
      setSaving(false);
    }
  }

  async function discardPrepared() {
    setSaving(true); setError(null); setMsg(null);
    try {
      const res = await fetch(endpoint, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ discard_prepared: true }) });
      const data = await res.json(); if (!res.ok) throw new Error(data.error ?? t('core.email_settings.error.discard'));
      const current: MaskedConnector | null = data.site_email ?? null;
      const target = providers.find((p) => p.type === current?.type) ?? providers[0];
      setPrepared(null);
      setSource(data.source === 'organization' ? 'organization' : 'site');
      setType(target?.type ?? ''); setFrom(current?.from ?? ''); setReplyTo(current?.reply_to ?? '');
      setValues(target ? current ? valuesFromConnector(target, current) : defaultsFor(target) : {});
      setMsg(t('core.email_settings.discarded'));
    } catch (error) { setError(error instanceof Error ? error.message : t('core.email_settings.error.discard')); }
    finally { setSaving(false); }
  }

  async function savePolicyOrAccess() {
    setSaving(true); setError(null); setMsg(null);
    try {
      const res = await fetch(endpoint, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(organization
        ? { allowed_site_ids: allowedSites, expected_revision: revision }
        : { bulk_email: { daily_limit: dailyLimit, minimum_interval_minutes: intervalMinutes } }) });
      const data = await res.json(); if (!res.ok) throw new Error(data.error ?? t('core.email_settings.error.save'));
      if (data.revision) setRevision(data.revision);
      setMsg(organization ? t('core.email_settings.access_saved') : t('core.email_settings.limits_saved'));
    } catch (error) { setError(error instanceof Error ? error.message : t('core.email_settings.error.save')); }
    finally { setSaving(false); }
  }

  async function disconnect() {
    setSaving(true); setError(null); setMsg(null);
    try {
      const res = await fetch(endpoint, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, ...(organization ? { body: JSON.stringify({ expected_revision: revision }) } : {}) });
      const data = await res.json(); if (!res.ok) throw new Error(data.error ?? t('core.email_settings.error.disconnect'));
      if (data.revision) setRevision(data.revision);
      if (organization) setAllowedSites([]);
      setConnected(false);
      if (organization || source === 'site') { setFrom(''); setReplyTo(''); setValues(provider ? defaultsFor(provider) : {}); }
      setMsg(organization ? t('core.email_settings.disconnected_org') : t('core.email_settings.disconnected_site'));
    } catch (error) { setError(error instanceof Error ? error.message : t('core.email_settings.error.disconnect')); }
    finally { setSaving(false); }
  }

  async function sendTest() {
    setTesting(true);
    setError(null);
    setMsg(null);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: testTo }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? t('core.email_settings.error.test_status', { status: res.status }));
      setMsg(t('core.email_settings.test_sent', { address: testTo }));
    } catch (e) {
      setError(e instanceof Error ? e.message : t('core.email_settings.error.test'));
    } finally {
      setTesting(false);
    }
  }

  if (loading) return <p className="muted">{t('core.common.loading')}</p>;

  return (
    <form onSubmit={save} className="stack">
      {ownSmtpRequired && <p role="note">{t('core.email_settings.trial_note')}</p>}
      {!cryptoOk && (
        <div className="card" style={{ borderColor: 'var(--danger, #b91c1c)' }}>
          <p className="text-sm">{richLabel(t('core.email_settings.no_key'))}</p>
        </div>
      )}
      {error && <p role="alert" style={{ color: 'var(--danger, #b91c1c)' }}>{error}</p>}
      {msg && <p role="status" style={{ color: 'var(--success, #15803d)' }}>{msg}</p>}
      {prepared && <section className="card stack" aria-labelledby="prepared-email">
        <h2 id="prepared-email" style={{ fontSize: '1rem' }}>{t('core.email_settings.prepared.title')}</h2>
        <p>{richLabel(t(prepared.type === 'smtp' ? 'core.email_settings.prepared.body_smtp' : 'core.email_settings.prepared.body'), {
          secrets: prepared.secrets.map((secret) => providerFieldLabel(t, prepared.type, secret)).map((label) => (labels?.language === 'de' ? label : label.toLocaleLowerCase(labels?.language))).reduce((first, last) => first ? t('core.email_settings.list_and', { first, last }) : last, ''),
          host: String(prepared.config.host ?? ''),
        })} {connected ? t('core.email_settings.prepared.keeps_sending') : t('core.email_settings.prepared.nothing_sent')}</p>
        <div><button type="button" className="btn btn--secondary" disabled={saving} onClick={discardPrepared}>{t('core.email_settings.prepared.remove')}</button></div>
      </section>}
      <p>{connected ? t('core.email_settings.connected') : t('core.email_settings.not_connected')}</p>

      {!organization && <div className="card stack">
        <label className="field"><span>{t('core.email_settings.account')}</span><select value={source} onChange={event => setSource(event.target.value as 'site' | 'organization')}>
          <option value="site">{t('core.email_settings.own')}</option><option value="organization" disabled={!organizationAvailable}>{organizationAvailable ? t('core.email_settings.org') : t('core.email_settings.org_unavailable')}</option>
        </select></label>
        {source === 'organization' && <p>{organizationAvailable ? t('core.email_settings.shared_sender', { from: String(organizationFrom) }) : t('core.email_settings.not_allowed')}</p>}
      </div>}

      {(organization || source === 'site') && <div className="card stack">
        <label className="field"><span>{t('core.email_settings.provider')}</span>
          <select value={type} onChange={(e) => changeProvider(e.target.value)}>
            {providers.map((p) => <option key={p.type} value={p.type}>{p.label}</option>)}
          </select>
        </label>
        <label className="field"><span>{t('core.email_settings.from')}</span>
          <input value={from} onChange={(e) => setFrom(e.target.value)} placeholder="Acme &lt;hello@acme.com&gt;" required />
        </label>
        <label className="field"><span>{t('core.email_settings.reply_to')}</span>
          <input value={replyTo} onChange={(e) => setReplyTo(e.target.value)} placeholder="support@acme.com" />
        </label>

        {provider?.fields.map((f) => <Field key={f.key} field={f} provider={provider.type} value={values[f.key]} onChange={(v) => setField(f.key, v)} t={t} />)}

        <div className="row"><button type="submit" className="btn btn-primary" disabled={saving || !cryptoOk}>{saving ? t('core.common.saving') : t('core.email_settings.save_connector')}</button></div>
      </div>}
      {!organization && source === 'organization' && <button type="submit" className="btn btn-primary" disabled={saving || !organizationAvailable}>{t('core.email_settings.use_org')}</button>}

      {organization ? <section className="card stack" aria-labelledby="email-site-access">
        <h2 id="email-site-access">{t('core.email_settings.access.title')}</h2>
        <p>{t('core.email_settings.access.help')}</p>
        {sites.map(site => <label className="row" key={site.id}><input type="checkbox" checked={allowedSites.includes(site.id)} onChange={event => setAllowedSites(previous => event.target.checked ? [...new Set([...previous, site.id])] : previous.filter(id => id !== site.id))} />{site.name}</label>)}
        <div><button type="button" className="btn" disabled={saving} onClick={savePolicyOrAccess}>{t('core.email_settings.access.save')}</button></div>
      </section> : <section className="card stack" aria-labelledby="campaign-sending-limits">
        <h2 id="campaign-sending-limits">{t('core.email_settings.limits.title')}</h2>
        <label className="field"><span>{t('core.email_settings.limits.per_day')}</span><input type="number" min={0} max={10000} step={1} value={dailyLimit} onChange={event => setDailyLimit(Number(event.target.value))} /></label>
        <label className="field"><span>{t('core.email_settings.limits.interval')}</span><input type="number" min={1} max={1440} step={1} value={intervalMinutes} onChange={event => setIntervalMinutes(Number(event.target.value))} /></label>
        <p>{t('core.email_settings.limits.help')}</p>
        <div><button type="button" className="btn" disabled={saving} onClick={savePolicyOrAccess}>{t('core.email_settings.limits.save')}</button></div>
      </section>}

      <div className="card stack">
        <h2 style={{ fontSize: '1rem' }}>{t('core.email_settings.test.title')}</h2>
        <div className="row email-test-row" style={{ gap: '0.5rem', alignItems: 'stretch' }}>
          <input style={{ flex: 1, minWidth: 0 }} value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="you@example.com" />
          <button type="button" className="btn" onClick={sendTest} disabled={testing || !testTo.trim() || !connected}>{testing ? t('core.email_settings.test.sending') : t('core.email_settings.test.send')}</button>
        </div>
        <p className="text-sm muted">{t('core.email_settings.test.help')}</p>
      </div>
      <div><button type="button" className="btn" disabled={saving} onClick={disconnect}>{organization ? t('core.email_settings.disconnect_org') : t('core.email_settings.disconnect_site')}</button></div>
    </form>
  );
}

function Field({ field, provider, value, onChange, t }: { field: ProviderField; provider: string; value: string | number | boolean | undefined; onChange: (v: string | number | boolean) => void; t: Translate }) {
  const saved = field.secret && value === MASK;
  const label = providerFieldLabel(t, provider, field), help = providerFieldHelp(t, provider, field);
  if (field.type === 'boolean') {
    return (
      <label className="row text-sm" style={{ gap: '0.4rem', alignItems: 'center' }}>
        <input type="checkbox" checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} />
        {label}
      </label>
    );
  }
  return (
    <label className="field">
      <span>{field.secret && saved ? t('core.email_settings.saved_secret', { label }) : label}</span>
      <input
        type={field.secret ? 'password' : field.type === 'number' ? 'number' : 'text'}
        value={value == null ? '' : String(value)}
        placeholder={field.placeholder}
        autoComplete={field.secret ? 'off' : undefined}
        onFocus={(e) => { if (field.secret && e.target.value === MASK) onChange(''); }}
        onChange={(e) => onChange(field.type === 'number' ? Number(e.target.value) : e.target.value)}
      />
      {help && <span className="text-sm muted">{help}</span>}
    </label>
  );
}
