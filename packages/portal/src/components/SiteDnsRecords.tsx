// Site DNS records: the records of the zone that holds the site's website
// domain, for organization owners and administrators (`manage`) and site
// members with the `dns` capability (`edit`). Same rules as
// /api/sites/{siteId}/dns (lib/publishing/site-dns); these islands only show
// what the service decides. Adding and changing a record are pages of their own
// (SiteDnsRecordPage): settings/dns/new and settings/dns/{recordId}.

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Lock } from 'lucide-react';
import { askInPage, confirmInPage, dangerConfirmation } from '../lib/confirm-dialog';
import {
  SITE_DNS_PROXIABLE_TYPES,
  type SiteDnsAccessLevel, type SiteDnsAuditView, type SiteDnsCaaData, type SiteDnsProtectionRule, type SiteDnsQuota,
  type SiteDnsRecord, type SiteDnsRecordType, type SiteDnsScope, type SiteDnsSrvData, type SiteDnsStatus,
} from '@typeroll/shared';
import { coreT, ENGLISH, localeOf, rich, type CoreKey, type CoreT, type Labels } from './publishing-text';

interface Props {
  /** The page's own words in the person's interface language; English when left out. */
  labels?: Labels;
  siteId: string;
  siteName: string;
  level: SiteDnsAccessLevel;
  /** Organization owners and administrators: enabling DNS and protection rules. */
  canConfigure: boolean;
}

interface RecordList { records: SiteDnsRecord[]; quota: SiteDnsQuota; zone: string; scope: SiteDnsScope; scope_host: string | null }
interface AccessPerson { user_id: string; email: string | null; display_name: string | null; level: 'manage' | 'edit'; source: 'organization_role' | 'site_member'; role: string; since: string | null }
/** A record as the service logs it and returns as `previous`: `name` is the full name. */
type PreviousRecord = Record<string, unknown> & { type?: string; name?: string; content?: string | null };

class DnsRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code: string | null, readonly details: Record<string, unknown> | null) {
    super(message);
    this.name = 'DnsRequestError';
  }
}

async function request<T>(t: CoreT, url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method, cache: 'no-store',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const code = typeof data.code === 'string' ? data.code : null;
    const details = data.details && typeof data.details === 'object' && !Array.isArray(data.details) ? data.details as Record<string, unknown> : null;
    let message = typeof data.error === 'string' ? data.error : t('core.dns.request_failed', { status: response.status });
    const retry = response.headers.get('Retry-After');
    if (response.status === 429 && retry && /^\d+$/.test(retry)) message += ` ${t('core.dns.retry_after', { seconds: retry })}`;
    throw new DnsRequestError(message, response.status, code, details);
  }
  return data as T;
}

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

// ── Wording ────────────────────────────────────────────────────────────────

type EditableType = SiteDnsRecordType;
const FORM_TYPES: EditableType[] = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA'];
const TTL_CHOICES: Array<{ value: number; label: CoreKey }> = [
  { value: 1, label: 'core.dns.ttl.auto' }, { value: 300, label: 'core.dns.ttl.five_minutes' }, { value: 3600, label: 'core.dns.ttl.one_hour' }, { value: 86400, label: 'core.dns.ttl.one_day' },
];
const AUDIT_LABELS: Record<string, CoreKey> = {
  record_created: 'core.dns.audit.record_created', record_updated: 'core.dns.audit.record_updated', record_deleted: 'core.dns.audit.record_deleted',
  dns_enabled: 'core.dns.audit.dns_enabled', dns_disabled: 'core.dns.audit.dns_disabled',
  rules_updated: 'core.dns.audit.rules_updated', organization_rules_updated: 'core.dns.audit.organization_rules_updated',
};

const isProxiable = (type: string) => (SITE_DNS_PROXIABLE_TYPES as readonly string[]).includes(type);
const ttlText = (ttl: number, t: CoreT) => {
  const choice = TTL_CHOICES.find(item => item.value === ttl);
  return choice ? t(choice.label) : t('core.dns.ttl.seconds', { seconds: ttl });
};
/** Dates read in the person's language; English keeps the day-month-year form it always had. */
const dateTime = (value: string | null | undefined, locale = 'en-GB') => value ? new Date(value).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) : '';
const date = (value: string | null | undefined, locale = 'en-GB') => value ? new Date(value).toLocaleDateString(locale, { dateStyle: 'medium' }) : '';

function isSrv(data: unknown): data is SiteDnsSrvData { return !!data && typeof data === 'object' && 'port' in data; }
function isCaa(data: unknown): data is SiteDnsCaaData { return !!data && typeof data === 'object' && 'tag' in data; }

/** The value of a record in words a person can check. */
function valueText(record: { type?: unknown; content?: unknown; priority?: unknown; data?: unknown }, t: CoreT): string {
  const content = typeof record.content === 'string' ? record.content : '';
  if (record.type === 'MX') return typeof record.priority === 'number' ? t('core.dns.value.mx', { priority: record.priority, content }) : content;
  if (record.type === 'SRV' && isSrv(record.data)) {
    const data = record.data;
    return t('core.dns.value.srv', { priority: data.priority, weight: data.weight, port: data.port, target: data.target });
  }
  if (record.type === 'CAA' && isCaa(record.data)) return `${record.data.tag} “${record.data.value}”${record.data.flags ? ` · ${t('core.dns.value.caa_flags', { flags: record.data.flags })}` : ''}`;
  return content;
}

/** A logged or previous record in one line: type, name and value. */
function recordSummary(record: Record<string, unknown> | null, t: CoreT): string {
  if (!record) return '';
  if (typeof record.type === 'string' && typeof record.name === 'string') return `${record.type} ${record.name} ${valueText(record, t)}`.trim();
  if ('enabled' in record) {
    const parts = [record.enabled ? t('core.dns.summary.on') : t('core.dns.summary.off')];
    if (typeof record.zone === 'string') parts.push(String(record.zone));
    if (record.scope === 'subtree') parts.push(t('core.dns.summary.own_names'));
    if (typeof record.rules === 'number') parts.push(t('core.dns.summary.rules', { count: record.rules }));
    return parts.join(' · ');
  }
  return '';
}

function relativeName(name: string, zone: string): string {
  const lower = name.toLowerCase().replace(/\.$/, '');
  if (lower === zone.toLowerCase()) return '@';
  return lower.endsWith(`.${zone.toLowerCase()}`) ? name.slice(0, name.length - zone.length - 1) : name;
}

export function ruleText(rule: SiteDnsProtectionRule, t: CoreT = ENGLISH): string {
  const parts = [rule.name === '@' ? t('core.dns.rule.apex') : rule.name];
  parts.push(rule.types?.length ? rule.types.join(', ') : t('core.dns.rule.all_types'));
  if (rule.content_prefix) parts.push(t('core.dns.rule.prefix', { prefix: rule.content_prefix }));
  if (rule.record_id) parts.push(t('core.dns.rule.pinned'));
  return parts.join(' · ');
}

// ── The record form ────────────────────────────────────────────────────────

interface FormValues {
  type: EditableType; name: string; content: string; priority: string;
  srvPriority: string; srvWeight: string; srvPort: string; srvTarget: string;
  caaFlags: string; caaTag: SiteDnsCaaData['tag']; caaValue: string;
  ttl: string; proxied: boolean; comment: string;
}

const EMPTY_FORM: FormValues = {
  type: 'A', name: '', content: '', priority: '10', srvPriority: '10', srvWeight: '5', srvPort: '', srvTarget: '',
  caaFlags: '0', caaTag: 'issue', caaValue: '', ttl: '1', proxied: false, comment: '',
};

function formFrom(record: { type?: unknown; name?: unknown; content?: unknown; priority?: unknown; data?: unknown; ttl?: unknown; proxied?: unknown; comment?: unknown }, zone: string): FormValues {
  const type = (FORM_TYPES as string[]).includes(String(record.type)) ? record.type as EditableType : 'A';
  const values: FormValues = {
    ...EMPTY_FORM, type,
    name: typeof record.name === 'string' ? relativeName(record.name, zone) : '',
    content: typeof record.content === 'string' ? record.content : '',
    ttl: typeof record.ttl === 'number' ? String(record.ttl) : '1',
    proxied: record.proxied === true,
    comment: typeof record.comment === 'string' ? record.comment : '',
  };
  if (typeof record.priority === 'number') values.priority = String(record.priority);
  if (isSrv(record.data)) Object.assign(values, { srvPriority: String(record.data.priority), srvWeight: String(record.data.weight), srvPort: String(record.data.port), srvTarget: record.data.target });
  if (isCaa(record.data)) Object.assign(values, { caaFlags: String(record.data.flags), caaTag: record.data.tag, caaValue: record.data.value });
  return values;
}

const numberOrUndefined = (value: string) => value.trim() === '' ? undefined : Number(value);

function bodyOf(values: FormValues, editing: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = { type: values.type, name: values.name.trim() || '@', ttl: Number(values.ttl) };
  switch (values.type) {
    case 'MX': body.content = values.content.trim(); body.priority = numberOrUndefined(values.priority); break;
    case 'SRV': body.data = { priority: numberOrUndefined(values.srvPriority), weight: numberOrUndefined(values.srvWeight), port: numberOrUndefined(values.srvPort), target: values.srvTarget.trim() }; break;
    case 'CAA': body.data = { flags: numberOrUndefined(values.caaFlags) ?? 0, tag: values.caaTag, value: values.caaValue.trim() }; break;
    default: body.content = values.type === 'TXT' ? values.content : values.content.trim();
  }
  if (isProxiable(values.type)) body.proxied = values.proxied;
  const comment = values.comment.trim();
  if (comment) body.comment = comment; else if (editing) body.comment = null;
  return body;
}

/** The field a refusal names (`details.field`), as the form's input. */
const FIELD_INPUT: Record<string, string> = {
  type: 'type', name: 'name', content: 'content', priority: 'priority', ttl: 'ttl', proxied: 'proxied', comment: 'comment',
  'data.priority': 'srvPriority', 'data.weight': 'srvWeight', 'data.port': 'srvPort', 'data.target': 'srvTarget',
  'data.flags': 'caaFlags', 'data.tag': 'caaTag', 'data.value': 'caaValue',
};

interface FormState {
  mode: 'add' | 'edit';
  /** The record being changed (edit), with the version the change sends back. */
  record: SiteDnsRecord | null;
  values: FormValues;
  /** Pre-filled from a previous value; never submitted on its own. */
  restored?: boolean;
}

// ── Between the list and the form ──────────────────────────────────────────

interface UndoBanner { text: string; previous: PreviousRecord; restore: 'add' | 'edit'; record: SiteDnsRecord | null }
/** What the list says after a form is saved. */
interface Saved { notice?: string; undo?: UndoBanner }

const recordsPage = (siteId: string) => `/app/sites/${encodeURIComponent(siteId)}/settings/dns`;
const savedKey = (siteId: string) => `typeroll-dns-saved:${siteId}`;
const restoreKey = (siteId: string) => `typeroll-dns-restore:${siteId}`;

/** Values for the page that opens next, in this tab only. Without storage the page opens without them. */
function handOver(key: string, value: unknown): void {
  try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* Storage is off. */ }
}
function handedOver<T>(key: string, keep = false): T | null {
  try {
    const stored = sessionStorage.getItem(key);
    if (!keep) sessionStorage.removeItem(key);
    return stored ? JSON.parse(stored) as T : null;
  } catch { return null; }
}

function RecordForm({ form: initial, zone, scopeHost, level, cancelHref, onSaved, endpoint, t }: {
  t: CoreT;
  form: FormState; zone: string; scopeHost: string | null; level: SiteDnsAccessLevel;
  cancelHref: string; onSaved: (result: { record: SiteDnsRecord | null; previous: PreviousRecord | null }, form: FormState) => void;
  endpoint: string;
}) {
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [conflict, setConflict] = useState<SiteDnsRecord | null>(null);
  const conflictRef = useRef<HTMLDivElement>(null);
  // The save button is below the fold on a phone: bring the conflict into view.
  useEffect(() => { if (conflict) conflictRef.current?.focus(); }, [conflict]);
  const prefix = useId().replace(/:/g, '');
  const id = (field: string) => `${prefix}-${field}`;
  const values = form.values;
  const set = <K extends keyof FormValues>(key: K, value: FormValues[K]) => setForm(current => ({ ...current, values: { ...current.values, [key]: value } }));
  const editing = form.mode === 'edit';
  const types = FORM_TYPES.filter(type => type !== 'CAA' || level === 'manage' || values.type === 'CAA');
  const proxiable = isProxiable(values.type);
  const ttlChoices = [...TTL_CHOICES.map(choice => ({ value: choice.value, label: t(choice.label) })),
    ...(TTL_CHOICES.some(choice => String(choice.value) === values.ttl) ? [] : [{ value: Number(values.ttl), label: ttlText(Number(values.ttl), t) }])];

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true); setError(null); setFieldErrors({}); setConflict(null);
    const body = bodyOf(values, editing);
    try {
      const result = editing && form.record
        ? await request<{ record: SiteDnsRecord | null; previous: PreviousRecord | null }>(t, `${endpoint}/records/${encodeURIComponent(form.record.id)}`, 'PATCH', { record_version: form.record.version, ...body })
        : await request<{ record: SiteDnsRecord | null; previous: PreviousRecord | null }>(t, `${endpoint}/records`, 'POST', body);
      onSaved(result, form);
    } catch (caught) {
      setBusy(false);
      if (caught instanceof DnsRequestError && caught.code === 'dns_record_version_conflict' && caught.details?.current && typeof caught.details.current === 'object') {
        const current = caught.details.current as SiteDnsRecord;
        setConflict(current);
        // The next save is a deliberate replacement of what is there now.
        setForm(state => ({ ...state, record: current }));
        return;
      }
      const field = caught instanceof DnsRequestError && typeof caught.details?.field === 'string' ? FIELD_INPUT[caught.details.field] : undefined;
      if (field) {
        setFieldErrors({ [field]: errorText(caught) });
        requestAnimationFrame(() => document.getElementById(id(field))?.focus());
      } else {
        setError(errorText(caught));
      }
    }
  }

  const fieldProps = (field: string) => ({
    id: id(field),
    'aria-invalid': fieldErrors[field] ? true : undefined,
    'aria-describedby': fieldErrors[field] ? id(`${field}-error`) : undefined,
  });
  const fieldError = (field: string) => fieldErrors[field] ? <p id={id(`${field}-error`)} className="dns-error">{fieldErrors[field]}</p> : null;
  const nameHint = scopeHost && scopeHost !== zone
    ? t('core.dns.form.name_hint_scope', { host: scopeHost, example: relativeName(scopeHost, zone) })
    : t('core.dns.form.name_hint');

  return (
    <form className="stack" onSubmit={submit} noValidate data-dns-record-form>
      {form.restored && <p className="dns-note text-sm" role="status">{t('core.dns.form.restored')}</p>}
      {conflict && (
        <div ref={conflictRef} tabIndex={-1} className="dns-alert" role="alert" data-dns-conflict>
          <p><strong>{t('core.dns.form.conflict')}</strong> {t('core.dns.form.not_saved')}</p>
          <p className="text-sm">{rich(t('core.dns.current_value'), { value: <span className="dns-mono">{conflict.type} {conflict.name} {valueText(conflict, t)}</span> })}</p>
          <p className="text-sm">{t('core.dns.form.conflict_help')}</p>
          <div><button type="button" className="btn btn--secondary btn--sm" onClick={() => { setForm(state => ({ ...state, record: conflict, values: formFrom(conflict, zone) })); setConflict(null); }}>{t('core.dns.form.use_current')}</button></div>
        </div>
      )}
      <div className="field">
        <label htmlFor={id('type')}>{t('core.dns.form.type')}</label>
        <select {...fieldProps('type')} value={values.type} disabled={editing || busy} autoFocus={!editing}
          onChange={event => set('type', event.target.value as EditableType)}>
          {types.map(type => <option key={type} value={type}>{t(`core.dns.type.${type}`)}</option>)}
        </select>
        {editing && <p className="muted text-sm">{t('core.dns.form.keeps_type')}</p>}
        {fieldError('type')}
      </div>
      <div className="field">
        <label htmlFor={id('name')}>{t('core.dns.form.name')}</label>
        <div className="dns-name-input">
          <input {...fieldProps('name')} type="text" value={values.name} placeholder="@" autoComplete="off" spellCheck={false} disabled={busy} autoFocus={editing}
            onChange={event => set('name', event.target.value)} />
          <span className="dns-name-input__suffix" aria-hidden="true">.{zone}</span>
        </div>
        <p className="muted text-sm">{nameHint}</p>
        {fieldError('name')}
      </div>

      {values.type === 'MX' && (
        <div className="field">
          <label htmlFor={id('priority')}>{t('core.dns.form.priority')}</label>
          <input {...fieldProps('priority')} type="number" inputMode="numeric" min={0} max={65535} value={values.priority} disabled={busy} onChange={event => set('priority', event.target.value)} />
          <p className="muted text-sm">{t('core.dns.form.priority_help')}</p>
          {fieldError('priority')}
        </div>
      )}
      {values.type === 'SRV' ? (
        <fieldset className="dns-fieldset">
          <legend>{t('core.dns.form.service')}</legend>
          <div className="dns-grid">
            {([['srvPriority', 'core.dns.form.priority'], ['srvWeight', 'core.dns.form.weight'], ['srvPort', 'core.dns.form.port']] as const).map(([field, label]) => (
              <div className="field" key={field}>
                <label htmlFor={id(field)}>{t(label)}</label>
                <input {...fieldProps(field)} type="number" inputMode="numeric" min={0} max={65535} value={values[field]} disabled={busy} onChange={event => set(field, event.target.value)} />
                {fieldError(field)}
              </div>
            ))}
          </div>
          <div className="field">
            <label htmlFor={id('srvTarget')}>{t('core.dns.form.target')}</label>
            <input {...fieldProps('srvTarget')} type="text" value={values.srvTarget} placeholder="sip.example.net" autoComplete="off" spellCheck={false} disabled={busy} onChange={event => set('srvTarget', event.target.value)} />
            {fieldError('srvTarget')}
          </div>
          <p className="muted text-sm">{t('core.dns.form.srv_help')}</p>
        </fieldset>
      ) : values.type === 'CAA' ? (
        <fieldset className="dns-fieldset">
          <legend>{t('core.dns.form.ca')}</legend>
          <div className="dns-grid">
            <div className="field">
              <label htmlFor={id('caaTag')}>{t('core.dns.form.tag')}</label>
              <select {...fieldProps('caaTag')} value={values.caaTag} disabled={busy} onChange={event => set('caaTag', event.target.value as SiteDnsCaaData['tag'])}>
                <option value="issue">{t('core.dns.form.tag.issue')}</option>
                <option value="issuewild">{t('core.dns.form.tag.issuewild')}</option>
                <option value="iodef">{t('core.dns.form.tag.iodef')}</option>
              </select>
              {fieldError('caaTag')}
            </div>
            <div className="field">
              <label htmlFor={id('caaFlags')}>{t('core.dns.form.flags')}</label>
              <input {...fieldProps('caaFlags')} type="number" inputMode="numeric" min={0} max={255} value={values.caaFlags} disabled={busy} onChange={event => set('caaFlags', event.target.value)} />
              {fieldError('caaFlags')}
            </div>
          </div>
          <div className="field">
            <label htmlFor={id('caaValue')}>{t('core.dns.form.value')}</label>
            <input {...fieldProps('caaValue')} type="text" value={values.caaValue} placeholder="letsencrypt.org" autoComplete="off" spellCheck={false} disabled={busy} onChange={event => set('caaValue', event.target.value)} />
            {fieldError('caaValue')}
          </div>
        </fieldset>
      ) : (
        <div className="field">
          <label htmlFor={id('content')}>{t(values.type === 'A' ? 'core.dns.form.ipv4' : values.type === 'AAAA' ? 'core.dns.form.ipv6' : values.type === 'TXT' ? 'core.dns.form.text' : values.type === 'MX' ? 'core.dns.form.mail_server' : 'core.dns.form.target')}</label>
          {values.type === 'TXT'
            ? <textarea {...fieldProps('content')} rows={3} value={values.content} placeholder="v=spf1 include:_spf.example.net ~all" spellCheck={false} disabled={busy} onChange={event => set('content', event.target.value)} />
            : <input {...fieldProps('content')} type="text" value={values.content} autoComplete="off" spellCheck={false} disabled={busy}
                placeholder={values.type === 'A' ? '203.0.113.10' : values.type === 'AAAA' ? '2001:db8::10' : values.type === 'MX' ? 'mx1.example.net' : 'target.example.net'}
                onChange={event => set('content', event.target.value)} />}
          {fieldError('content')}
        </div>
      )}

      <div className="field">
        <label htmlFor={id('ttl')}>TTL</label>
        <select {...fieldProps('ttl')} value={proxiable && values.proxied ? '1' : values.ttl} disabled={busy || (proxiable && values.proxied)} onChange={event => set('ttl', event.target.value)}>
          {ttlChoices.map(choice => <option key={choice.value} value={String(choice.value)}>{choice.label}</option>)}
        </select>
        <p className="muted text-sm">{proxiable && values.proxied ? t('core.dns.form.ttl_help_proxied') : t('core.dns.form.ttl_help')}</p>
        {fieldError('ttl')}
      </div>
      {proxiable && (
        <div className="field">
          <label className="dns-check" htmlFor={id('proxied')}>
            <input {...fieldProps('proxied')} type="checkbox" checked={values.proxied} disabled={busy} onChange={event => set('proxied', event.target.checked)} />
            {t('core.dns.form.proxy')}
          </label>
          <p className="muted text-sm">{t('core.dns.form.proxy_help')}</p>
          {fieldError('proxied')}
        </div>
      )}
      <div className="field">
        <label htmlFor={id('comment')}>{t('core.dns.form.note')}</label>
        <input {...fieldProps('comment')} type="text" value={values.comment} maxLength={100} autoComplete="off" disabled={busy} onChange={event => set('comment', event.target.value)} />
        <p className="muted text-sm">{t('core.dns.form.note_help')}</p>
        {fieldError('comment')}
      </div>
      {error && <p className="dns-alert" role="alert">{error}</p>}
      <div className="form-page__actions">
        <button type="submit" className="btn" disabled={busy}>{busy ? t('core.common.saving') : editing ? t('core.dns.form.save_record') : t('core.dns.add_record')}</button>
        <a className="btn btn--secondary" href={cancelHref}>{t('core.common.cancel')}</a>
      </div>
    </form>
  );
}

/**
 * The page that adds a record (no `recordId`) or changes one. `?restore=1`
 * fills the form with the previous value from the list's Restore; saving it is
 * still the person's own step.
 */
export function SiteDnsRecordPage({ siteId, level, recordId, labels }: { siteId: string; level: SiteDnsAccessLevel; recordId?: string; labels?: Labels }) {
  const t = coreT(labels);
  const endpoint = `/api/sites/${encodeURIComponent(siteId)}/dns`;
  const back = recordsPage(siteId);
  const [form, setForm] = useState<{ form: FormState; zone: string; scopeHost: string | null } | null>(null);
  const [problem, setProblem] = useState<{ text: string; retry?: boolean } | null>(null);
  const load = useCallback(async () => {
    setProblem(null);
    try {
      const status = await request<SiteDnsStatus>(t, endpoint);
      if (status.state !== 'available') { setProblem({ text: [status.message, status.action].filter(Boolean).join(' ') || t('core.dns.not_managed') }); return; }
      const list = await request<RecordList>(t, `${endpoint}/records`);
      const wanted = new URLSearchParams(window.location.search).get('restore') === '1' ? handedOver<UndoBanner>(restoreKey(siteId), true) : null;
      const open = (next: FormState) => setForm({ form: next, zone: list.zone, scopeHost: list.scope_host });
      if (!recordId) {
        const previous = wanted?.restore === 'add' ? wanted.previous : null;
        open({ mode: 'add', record: null, values: previous ? formFrom(previous, list.zone) : { ...EMPTY_FORM }, restored: !!previous });
        return;
      }
      const record = list.records.find(item => item.id === recordId);
      if (!record) { setProblem({ text: t('core.dns.page.gone') }); return; }
      if (!record.editable) { setProblem({ text: record.protection?.reason ?? t('core.dns.page.not_editable') }); return; }
      const restore = wanted?.restore === 'edit' && wanted.record?.id === record.id ? wanted : null;
      // A restore replaces the version it was offered for: a later change by someone else is a conflict, not overwritten.
      open({ mode: 'edit', record: restore?.record ?? record, values: formFrom(restore?.previous ?? record, list.zone), restored: !!restore });
    } catch (error) { setProblem({ text: errorText(error), retry: true }); }
  }, [endpoint, recordId, siteId]);
  useEffect(() => { void load(); }, [load]);

  function saved(result: { record: SiteDnsRecord | null; previous: PreviousRecord | null }, submitted: FormState) {
    handedOver(restoreKey(siteId));
    const message: Saved = submitted.mode === 'edit' && result.previous && result.record
      ? { undo: { text: t('core.dns.page.record_saved'), previous: result.previous, restore: 'edit', record: result.record } }
      : { notice: result.record ? t('core.dns.page.added', { type: result.record.type, name: result.record.name }) : t('core.dns.page.saved') };
    handOver(savedKey(siteId), message);
    // Replaces the form: Back does not return to a form that is done.
    window.location.replace(back);
  }

  return (
    <div className="card site-dns form-page" data-dns-record-page>
      {problem ? (
        <div className="stack">
          <p className="dns-alert" role="alert">{problem.text}</p>
          <div className="form-page__actions">
            {problem.retry && <button type="button" className="btn" onClick={() => void load()}>{t('core.common.try_again')}</button>}
            <a className="btn btn--secondary" href={back}>{t('core.dns.page.back')}</a>
          </div>
        </div>
      ) : form
        ? <RecordForm form={form.form} zone={form.zone} scopeHost={form.scopeHost} level={level} endpoint={endpoint} cancelHref={back} onSaved={saved} t={t} />
        : <p className="muted" role="status">{t('core.common.loading')}</p>}
    </div>
  );
}

// ── Records ────────────────────────────────────────────────────────────────

type Group = 'yours' | 'typeroll' | 'organization';
function groupOf(record: SiteDnsRecord): Group {
  const kind = record.protection?.kind;
  if (!kind) return 'yours';
  if (kind === 'typeroll' || kind === 'unsupported') return 'typeroll';
  if (kind === 'organization') return 'organization';
  return record.editable ? 'yours' : 'organization';
}

const GROUPS: Array<{ id: Group; title: CoreKey; empty: CoreKey; note?: CoreKey }> = [
  { id: 'yours', title: 'core.dns.group.yours', empty: 'core.dns.group.yours_empty' },
  { id: 'typeroll', title: 'core.dns.group.typeroll', empty: 'core.dns.none', note: 'core.dns.group.typeroll_note' },
  { id: 'organization', title: 'core.dns.group.organization', empty: 'core.dns.none', note: 'core.dns.group.organization_note' },
];

function RecordRow({ record, canChange, canPin, busy, editHref, onDelete, onPin, t }: {
  t: CoreT;
  record: SiteDnsRecord; canChange: boolean; canPin: boolean; busy: boolean;
  editHref: string; onDelete: () => void; onPin: () => void;
}) {
  const locked = !record.editable && record.protection;
  return (
    <li className={`dns-record${locked ? ' dns-record--locked' : ''}`} data-dns-record={record.id} data-dns-record-type={record.type}>
      <div className="dns-record__type"><span className="dns-badge">{record.type}</span></div>
      <div className="dns-record__name">
        <strong>{record.name}</strong>
        {record.name !== record.fqdn && <div className="muted text-sm">{record.fqdn}</div>}
      </div>
      <div className="dns-record__value">
        <span className="dns-mono">{valueText(record, t)}</span>
        {record.comment && <div className="muted text-sm">{record.comment}</div>}
        {record.protection && (
          <div className="dns-record__reason text-sm">
            {locked && <Lock size={14} aria-hidden="true" />}
            <span>{locked ? <span className="dns-visually-hidden">{t('core.dns.row.locked')} </span> : null}{record.protection.reason}</span>
          </div>
        )}
      </div>
      <div className="dns-record__meta text-sm">
        <span><span className="dns-record__label">TTL </span>{ttlText(record.ttl, t)}</span>
        {record.proxiable && <span className={`dns-badge ${record.proxied ? 'dns-badge--proxied' : 'dns-badge--plain'}`}>{record.proxied ? t('core.dns.row.proxied') : t('core.dns.row.dns_only')}</span>}
      </div>
      {(canChange || canPin) && (
        <div className="dns-record__actions">
          {canChange && <a className="btn btn--secondary btn--sm" href={editHref} aria-label={t('core.dns.row.edit_aria', { type: record.type, name: record.name })}>{t('core.common.edit')}</a>}
          {canChange && <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={onDelete} aria-label={t('core.dns.row.delete_aria', { type: record.type, name: record.name })}>{t('core.common.delete')}</button>}
          {canPin && <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={onPin} aria-label={t('core.dns.row.pin_aria', { type: record.type, name: record.name })}>{t('core.dns.row.pin')}</button>}
        </div>
      )}
    </li>
  );
}

function QuotaMeter({ quota, zone, t }: { quota: SiteDnsQuota; zone: string; t: CoreT }) {
  const percent = quota.limit ? Math.min(100, Math.round((quota.used / quota.limit) * 100)) : 0;
  const warning = quota.level === 'warning'
    ? t('core.dns.quota.warning')
    : quota.level === 'critical'
      ? t('core.dns.quota.critical', { reserve: quota.reserve })
      : quota.level === 'full'
        ? t('core.dns.quota.full')
        : null;
  return (
    <div className={`dns-quota dns-quota--${quota.level}`} data-dns-quota={quota.level}>
      <p className="dns-quota__count">
        {quota.limit === null ? t('core.dns.quota.count', { count: quota.used }) : t('core.dns.quota.used', { used: quota.used, limit: quota.limit })}
      </p>
      {quota.limit !== null && (
        <div className="dns-quota__bar" role="meter" aria-label={t('core.dns.quota.aria', { zone })} aria-valuemin={0} aria-valuemax={quota.limit} aria-valuenow={quota.used}>
          <span style={{ width: `${percent}%` }} />
        </div>
      )}
      {warning && <p className="dns-quota__warning text-sm">{warning}</p>}
    </div>
  );
}

// ── Organization settings ──────────────────────────────────────────────────

export function RuleForm({ busy, onAdd, labels }: { busy: boolean; onAdd: (rule: { name: string; types?: SiteDnsRecordType[]; content_prefix?: string; reason: string }) => void; labels?: Labels }) {
  const t = coreT(labels);
  const [name, setName] = useState('');
  const [types, setTypes] = useState<SiteDnsRecordType[]>([]);
  const [prefix, setPrefix] = useState('');
  const [reason, setReason] = useState(() => t('core.dns.rule_form.default_reason'));
  return (
    <form className="stack dns-rule-form" onSubmit={event => {
      event.preventDefault();
      onAdd({ name: name.trim() || '@', ...(types.length ? { types } : {}), ...(prefix.trim() ? { content_prefix: prefix.trim() } : {}), reason: reason.trim() });
      setName(''); setTypes([]); setPrefix('');
    }}>
      <h4 className="dns-subheading">{t('core.dns.rule_form.heading')}</h4>
      <div className="field">
        <label htmlFor="dns-rule-name">{t('core.dns.form.name')}</label>
        <input id="dns-rule-name" type="text" value={name} placeholder={t('core.dns.rule_form.name_placeholder')} autoComplete="off" spellCheck={false} disabled={busy} onChange={event => setName(event.target.value)} />
        <p className="muted text-sm">{t('core.dns.rule_form.name_help')}</p>
      </div>
      <fieldset className="dns-fieldset">
        <legend className="text-sm">{t('core.dns.rule_form.types')}</legend>
        <div className="dns-type-checks">
          {FORM_TYPES.map(type => (
            <label key={type} className="dns-check" htmlFor={`dns-rule-type-${type}`}>
              <input id={`dns-rule-type-${type}`} type="checkbox" checked={types.includes(type)} disabled={busy}
                onChange={event => setTypes(current => event.target.checked ? [...current, type] : current.filter(item => item !== type))} />
              {type}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="field">
        <label htmlFor="dns-rule-prefix">{t('core.dns.rule_form.prefix')}</label>
        <input id="dns-rule-prefix" type="text" value={prefix} placeholder="v=spf1" autoComplete="off" spellCheck={false} disabled={busy} onChange={event => setPrefix(event.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="dns-rule-reason">{t('core.dns.rule_form.reason')}</label>
        <input id="dns-rule-reason" type="text" required maxLength={200} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} />
      </div>
      <div><button type="submit" className="btn btn--secondary" disabled={busy || !reason.trim()}>{t('core.dns.rule_form.add')}</button></div>
    </form>
  );
}

function OrganizationPanel({ status, busy, people, peopleError, onSettings, onTurnOff, labels }: {
  labels?: Labels;
  status: SiteDnsStatus; busy: boolean; people: AccessPerson[] | null; peopleError: string | null;
  onSettings: (body: Record<string, unknown>, done: string) => void; onTurnOff: () => void;
}) {
  const zone = status.zone?.name ?? null;
  const t = coreT(labels);
  return (
    <section className="card stack" aria-labelledby="dns-org-heading" data-dns-organization-settings>
      <h2 id="dns-org-heading" className="dns-heading">{t('core.dns.org.heading')}</h2>
      <p className="muted text-sm">{t('core.dns.org.only')}</p>

      <div className="stack-sm">
        <h3 className="dns-subheading">{t('core.dns.org.manages')}</h3>
        <p className="text-sm" data-dns-scope>
          {status.scope === 'subtree' && status.scope_host
            ? rich(t('core.dns.org.scope_subtree', { zone: zone ?? t('core.dns.this_domain') }), { host: <strong>{status.scope_host}</strong> })
            : zone ? rich(t('core.dns.org.scope_zone'), { zone: <strong>{zone}</strong> }) : t('core.dns.org.scope_default')}
        </p>
      </div>

      <div className="stack-sm">
        <h3 className="dns-subheading">{t('core.dns.org.rules_heading')}</h3>
        <p className="muted text-sm">{t('core.dns.org.rules_help')}</p>
        {status.rules.length === 0 ? <p className="muted text-sm">{t('core.dns.org.no_rules')}</p> : (
          <ul className="dns-list" data-dns-rules>
            {status.rules.map(rule => (
              <li key={rule.id} className="dns-list__row">
                <div>
                  <strong className="dns-mono">{ruleText(rule, t)}</strong>
                  <div className="muted text-sm">{rule.reason}</div>
                </div>
                <button type="button" className="btn btn--secondary btn--sm" disabled={busy} aria-label={t('core.dns.org.remove_rule_aria', { name: rule.name })}
                  onClick={() => onSettings({ revision: status.settings_revision, rules: status.rules.filter(item => item.id !== rule.id) }, t('core.dns.org.rule_removed'))}>{t('core.common.remove')}</button>
              </li>
            ))}
          </ul>
        )}
        <div>
          <button type="button" className="btn btn--secondary" disabled={busy}
            onClick={() => onSettings({ revision: status.settings_revision, apply_preset: 'email' }, t('core.dns.org.email_protected'))}>
            {t('core.dns.org.protect_email')}
          </button>
        </div>
        <RuleForm busy={busy} labels={labels} onAdd={rule => onSettings({ revision: status.settings_revision, rules: [...status.rules, rule] }, t('core.dns.org.rule_added'))} />
      </div>

      <div className="stack-sm">
        <h3 className="dns-subheading">{t('core.dns.org.all_heading')}</h3>
        {status.organization_rules.length === 0 ? <p className="muted text-sm">{t('core.dns.none')}</p> : (
          <ul className="dns-list" data-dns-organization-rules>
            {status.organization_rules.map(rule => (
              <li key={rule.id} className="dns-list__row">
                <div>
                  <strong className="dns-mono">{ruleText(rule, t)}</strong>
                  <div className="muted text-sm">{rule.reason}</div>
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="muted text-sm">{rich(t('core.dns.org.all_help'), { link: <a href="/app/settings/dns">{t('core.dns.org.all_link')}</a> })}</p>
      </div>

      <div className="stack-sm">
        <h3 className="dns-subheading">{t('core.dns.org.who')}</h3>
        {peopleError ? <p className="dns-error">{peopleError}</p> : people === null ? <p className="muted text-sm">{t('core.common.loading')}</p> : people.length === 0 ? <p className="muted text-sm">{t('core.dns.org.nobody')}</p> : (
          <ul className="dns-list" data-dns-access>
            {people.map(person => (
              <li key={`${person.source}-${person.user_id}`} className="dns-list__row">
                <div>
                  <strong>{person.display_name ?? person.email ?? person.user_id}</strong>
                  {person.display_name && person.email && <div className="muted text-sm">{person.email}</div>}
                </div>
                <div className="muted text-sm">
                  {person.source === 'organization_role' ? t('core.dns.org.person_org', { role: person.role }) : t('core.dns.org.person_site')}
                  {person.since && <> · {t('core.dns.org.since', { date: date(person.since, localeOf(labels, 'en-GB')) })}</>}
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="muted text-sm">{t('core.dns.org.give_access')}</p>
      </div>

      <div className="stack-sm">
        <h3 className="dns-subheading">{t('core.dns.org.turn_off_heading')}</h3>
        <p className="muted text-sm">{t('core.dns.org.turn_off_help')}</p>
        <div><button type="button" className="btn btn--secondary" disabled={busy} onClick={onTurnOff}>{t('core.dns.org.turn_off')}</button></div>
      </div>
    </section>
  );
}

// ── Change log ─────────────────────────────────────────────────────────────

function ChangeLog({ entries, error, labels }: { entries: SiteDnsAuditView[] | null; error: string | null; labels?: Labels }) {
  const t = coreT(labels);
  return (
    <section className="card stack" aria-labelledby="dns-log-heading" data-dns-log>
      <h2 id="dns-log-heading" className="dns-heading">{t('core.dns.log.heading')}</h2>
      <p className="muted text-sm">{t('core.dns.log.help')}</p>
      {error ? <p className="dns-error">{error}</p> : entries === null ? <p className="muted text-sm">{t('core.common.loading')}</p> : entries.length === 0 ? <p className="muted text-sm">{t('core.dns.log.empty')}</p> : (
        <ol className="dns-list">
          {entries.map(entry => {
            const before = recordSummary(entry.before, t);
            const after = recordSummary(entry.after, t);
            return (
              <li key={entry.id} className="dns-log__entry" data-dns-log-entry={entry.action}>
                <div className="dns-log__head">
                  <strong>{AUDIT_LABELS[entry.action] ? t(AUDIT_LABELS[entry.action]) : entry.action}</strong>
                  <span className={`dns-badge dns-badge--${entry.result}`}>
                    {t(entry.result === 'applied' ? 'core.dns.log.applied' : entry.result === 'refused' ? 'core.dns.log.refused' : 'core.dns.log.failed')}{entry.code ? ` · ${entry.code}` : ''}
                  </span>
                </div>
                <div className="muted text-sm">
                  {dateTime(entry.at, localeOf(labels, 'en-GB'))} · {entry.actor.kind === 'platform_admin' ? t('core.dns.log.support') : entry.actor.email ?? entry.actor.id}
                  {entry.via === 'api' ? ` · ${t('core.dns.log.via_api')}` : ''}
                </div>
                {(before || after) && (
                  <div className="dns-mono text-sm dns-log__change">
                    {before && <span>{before}</span>}
                    {before && after && <span aria-label={t('core.dns.log.changed_to')}> → </span>}
                    {after && <span>{after}</span>}
                  </div>
                )}
                {entry.reason && <div className="muted text-sm">{t('core.dns.log.reason', { reason: entry.reason })}</div>}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────

export default function SiteDnsRecords({ siteId, siteName, level, canConfigure, labels }: Props) {
  const endpoint = `/api/sites/${encodeURIComponent(siteId)}/dns`;
  const t = coreT(labels);
  const cancelLabel = t('core.common.cancel');
  const [status, setStatus] = useState<SiteDnsStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [list, setList] = useState<RecordList | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [audit, setAudit] = useState<SiteDnsAuditView[] | null>(null);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [people, setPeople] = useState<AccessPerson[] | null>(null);
  const [peopleError, setPeopleError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [alert, setAlert] = useState<ReactNode | null>(null);
  const [undo, setUndo] = useState<UndoBanner | null>(null);
  // The answer is shown above the records: after an action on a row it takes focus, so it is seen and read out.
  const bannersRef = useRef<HTMLDivElement>(null);
  const showAnswer = () => requestAnimationFrame(() => bannersRef.current?.focus());
  useEffect(() => {
    const saved = handedOver<Saved>(savedKey(siteId));
    if (saved?.notice) setNotice(saved.notice);
    if (saved?.undo) setUndo(saved.undo);
  }, [siteId]);

  const canChange = level === 'edit' || level === 'manage';

  const loadRecords = useCallback(async () => {
    try { setList(await request<RecordList>(t, `${endpoint}/records`)); setListError(null); } catch (error) { setListError(errorText(error)); }
  }, [endpoint]);
  const loadAudit = useCallback(async () => {
    try { setAudit((await request<{ entries: SiteDnsAuditView[] }>(t, `${endpoint}/audit`)).entries); setAuditError(null); } catch (error) { setAuditError(errorText(error)); }
  }, [endpoint]);
  const loadPeople = useCallback(async () => {
    try { setPeople((await request<{ people: AccessPerson[] }>(t, `${endpoint}/access`)).people); setPeopleError(null); } catch (error) { setPeopleError(errorText(error)); }
  }, [endpoint]);
  const loadStatus = useCallback(async () => {
    try { setStatus(await request<SiteDnsStatus>(t, endpoint)); setStatusError(null); } catch (error) { setStatusError(errorText(error)); }
  }, [endpoint]);

  useEffect(() => { void loadStatus(); }, [loadStatus]);
  const state = status?.state ?? null;
  const enabled = status?.enabled ?? false;
  useEffect(() => {
    if (!state) return;
    if (state === 'available') void loadRecords(); else setList(null);
    if (state !== 'dns_feature_disabled') void loadAudit();
    if (canConfigure && enabled) void loadPeople();
  }, [state, enabled, canConfigure, loadRecords, loadAudit, loadPeople]);

  const refreshAfterChange = useCallback(() => { void loadRecords(); void loadAudit(); void loadStatus(); }, [loadRecords, loadAudit, loadStatus]);

  const zone = list?.zone ?? status?.zone?.name ?? '';
  const quota = list?.quota ?? status?.quota ?? null;

  async function deleteRecord(record: SiteDnsRecord) {
    const answer = await confirmInPage({
      ...dangerConfirmation(t('core.dns.delete_title'), t('core.dns.delete_body'), t('core.dns.delete_confirm')), cancelLabel,
      items: [t('core.dns.item_type', { type: record.type }), t('core.dns.item_name', { name: record.fqdn }), t('core.dns.item_value', { value: valueText(record, t) })],
    });
    if (!answer) return;
    setDeletingId(record.id); setNotice(null); setAlert(null); setUndo(null);
    try {
      const result = await request<{ record: null; previous: PreviousRecord | null }>(t, `${endpoint}/records/${encodeURIComponent(record.id)}?record_version=${encodeURIComponent(record.version)}`, 'DELETE');
      if (result.previous) setUndo({ text: t('core.dns.record_deleted'), previous: result.previous, restore: 'add', record: null });
      else setNotice(t('core.dns.record_deleted'));
      refreshAfterChange();
    } catch (error) {
      if (error instanceof DnsRequestError && error.code === 'dns_record_version_conflict') {
        const current = error.details?.current as SiteDnsRecord | undefined;
        setAlert(<>
          <strong>{t('core.dns.delete_conflict')}</strong>
          {current && <> {rich(t('core.dns.current_value_sentence'), { value: <span className="dns-mono">{current.type} {current.name} {valueText(current, t)}</span> })}</>}
          {' '}{t('core.dns.check_list')}
        </>);
        refreshAfterChange();
      } else {
        setAlert(<>{t('core.dns.not_deleted', { error: errorText(error) })}</>);
      }
    } finally {
      setDeletingId(null);
      showAnswer();
    }
  }

  const restoreHref = undo && `${recordsPage(siteId)}/${undo.restore === 'edit' && undo.record ? encodeURIComponent(undo.record.id) : 'new'}?restore=1`;

  async function saveSettings(body: Record<string, unknown>, done: string) {
    setSettingsBusy(true); setNotice(null); setAlert(null);
    try {
      const next = await request<SiteDnsStatus>(t, `${endpoint}/settings`, 'PUT', body);
      setStatus(next);
      setNotice(done);
      if (next.state === 'available') void loadRecords();
      void loadAudit();
      return true;
    } catch (error) {
      setAlert(errorText(error));
      if (error instanceof DnsRequestError && error.code === 'dns_settings_revision_conflict') void loadStatus();
      return false;
    } finally {
      setSettingsBusy(false);
    }
  }

  async function pin(record: SiteDnsRecord) {
    if (!status) return;
    const answer = await askInPage({
      title: t('core.dns.pin_title', { type: record.type, name: record.fqdn }),
      body: [t('core.dns.pin_body')],
      confirmLabel: t('core.dns.pin_confirm'), cancelLabel,
      field: { label: t('core.dns.rule_form.reason'), required: true, maxLength: 200, value: t('core.dns.rule_form.default_reason') },
    });
    if (!answer) return;
    await saveSettings({ revision: status.settings_revision, rules: [...status.rules, { name: record.name, record_id: record.id, reason: answer.text }] }, t('core.dns.pinned', { type: record.type, name: record.name }));
    showAnswer();
  }

  async function turnOff() {
    if (!status) return;
    if (!await confirmInPage({ ...dangerConfirmation(t('core.dns.off_title'),
      t('core.dns.off_body', { zone: status.zone?.name ?? t('core.dns.this_domain') }), t('core.dns.off_confirm')), cancelLabel })) return;
    await saveSettings({ revision: status.settings_revision, enabled: false }, t('core.dns.off_done'));
    showAnswer();
  }

  const banners = (
    <div ref={bannersRef} tabIndex={-1} className="dns-banners" aria-live="polite" data-dns-banners>
      {notice && <p className="dns-notice" role="status">{notice}</p>}
      {undo && (
        <div className="dns-notice dns-undo" role="status" data-dns-undo>
          <span>{undo.text} {rich(t('core.dns.previous_value'), { value: <span className="dns-mono">{recordSummary(undo.previous, t)}</span> })}</span>
          <a className="btn btn--secondary btn--sm" href={restoreHref!} onClick={() => handOver(restoreKey(siteId), undo)}>{t('core.dns.restore')}</a>
        </div>
      )}
      {alert && <div className="dns-alert" role="alert">{alert}</div>}
    </div>
  );

  if (statusError) {
    return <div className="card stack" data-site-dns><p className="dns-alert" role="alert">{statusError}</p><div><button type="button" className="btn btn--secondary" onClick={() => void loadStatus()}>{t('core.common.try_again')}</button></div></div>;
  }
  if (!status) return <div className="card" data-site-dns><p className="muted">{t('core.dns.loading_dns')}</p></div>;

  const available = status.state === 'available';
  const grouped = (list?.records ?? []).reduce<Record<Group, SiteDnsRecord[]>>((groups, record) => {
    groups[groupOf(record)].push(record);
    return groups;
  }, { yours: [], typeroll: [], organization: [] });

  return (
    <div className="stack site-dns" data-site-dns data-dns-state={status.state}>
      <section className="card stack" aria-labelledby="dns-domain-heading">
        <div className="dns-header">
          <div className="dns-header__domain">
            <h2 id="dns-domain-heading" className="dns-heading">{status.zone?.name ?? status.website_host ?? siteName}</h2>
            <p className="muted text-sm">
              {status.zone ? t(`core.dns.plan.${status.zone.plan}`) : t('core.dns.no_domain')}
              {status.scope === 'subtree' && status.scope_host ? <> · {t('core.dns.scope_note', { host: status.scope_host })}</> : null}
            </p>
          </div>
          {available && canChange && <a className="btn" href={`${recordsPage(siteId)}/new`}>{t('core.dns.add_record')}</a>}
        </div>
        {available && quota && <QuotaMeter quota={quota} zone={status.zone?.name ?? zone} t={t} />}
        {available && level === 'view' && <p className="muted text-sm">{t('core.dns.view_only')}</p>}
      </section>

      {banners}

      {!available && (
        <section className="card stack dns-unavailable" aria-labelledby="dns-unavailable-heading" data-dns-unavailable>
          <h2 id="dns-unavailable-heading" className="dns-heading">{t('core.dns.unavailable_heading')}</h2>
          <p>{status.message}</p>
          {status.action && <p className="muted">{status.action}</p>}
          {canConfigure && status.state === 'dns_not_enabled' && status.zone && (
            <div className="stack-sm" data-dns-enable>
              <p className="text-sm">
                {rich(t('core.dns.turning_on'), { zone: <strong>{status.zone.name}</strong> })}{' '}
                {status.scope === 'subtree' && status.scope_host
                  ? rich(t('core.dns.on_subtree'), { host: <strong>{status.scope_host}</strong> })
                  : t('core.dns.on_all')}
              </p>
              <div>
                <button type="button" className="btn" disabled={settingsBusy}
                  onClick={() => void saveSettings({ revision: status.settings_revision, enabled: true, ...(status.scope ? { scope: status.scope } : {}) }, t('core.dns.on_done'))}>
                  {t('core.dns.turn_on')}
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {available && (listError ? (
        <div className="card stack"><p className="dns-alert" role="alert">{listError}</p><div><button type="button" className="btn btn--secondary" onClick={() => void loadRecords()}>{t('core.common.try_again')}</button></div></div>
      ) : !list ? <div className="card"><p className="muted">{t('core.dns.loading_records')}</p></div> : GROUPS.map(group => {
        const records = grouped[group.id];
        if (group.id !== 'yours' && records.length === 0) return null;
        return (
          <section key={group.id} className="card stack" aria-labelledby={`dns-group-${group.id}`} data-dns-group={group.id}>
            <h2 id={`dns-group-${group.id}`} className="dns-heading">{t(group.title)} <span className="muted text-sm">({records.length})</span></h2>
            {group.note && <p className="muted text-sm">{t(group.note)}</p>}
            {records.length === 0 ? <p className="muted text-sm">{t(group.empty)}{canChange ? ` ${t('core.dns.choose_add')}` : ''}</p> : (
              <ul className="dns-records">
                {records.map(record => (
                  <RecordRow key={record.id} record={record} t={t}
                    canChange={canChange && record.editable}
                    canPin={canConfigure && group.id !== 'typeroll' && record.protection?.kind !== 'organization'}
                    busy={settingsBusy || deletingId !== null}
                    editHref={`${recordsPage(siteId)}/${encodeURIComponent(record.id)}`}
                    onDelete={() => void deleteRecord(record)}
                    onPin={() => void pin(record)} />
                ))}
              </ul>
            )}
          </section>
        );
      }))}

      {canConfigure && status.enabled && (
        <OrganizationPanel status={status} busy={settingsBusy} people={people} peopleError={peopleError} labels={labels}
          onSettings={(body, done) => void saveSettings(body, done)} onTurnOff={() => void turnOff()} />
      )}

      {status.state !== 'dns_feature_disabled' && <ChangeLog entries={audit} error={auditError} labels={labels} />}
    </div>
  );
}
