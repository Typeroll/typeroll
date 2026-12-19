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

interface Props {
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

async function request<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method, cache: 'no-store',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const code = typeof data.code === 'string' ? data.code : null;
    const details = data.details && typeof data.details === 'object' && !Array.isArray(data.details) ? data.details as Record<string, unknown> : null;
    let message = typeof data.error === 'string' ? data.error : `The request failed (${response.status}).`;
    const retry = response.headers.get('Retry-After');
    if (response.status === 429 && retry && /^\d+$/.test(retry)) message += ` You can try again in ${retry} seconds.`;
    throw new DnsRequestError(message, response.status, code, details);
  }
  return data as T;
}

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

// ── Wording ────────────────────────────────────────────────────────────────

type EditableType = SiteDnsRecordType;
const TYPE_HINTS: Record<EditableType, string> = {
  A: 'A – points a name to an IPv4 address',
  AAAA: 'AAAA – points a name to an IPv6 address',
  CNAME: 'CNAME – points a name to another host',
  MX: 'MX – receives e-mail',
  TXT: 'TXT – verification, SPF, DKIM, DMARC',
  SRV: 'SRV – a service such as SIP',
  CAA: 'CAA – which authorities may issue certificates',
};
const FORM_TYPES: EditableType[] = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA'];
const TTL_CHOICES: Array<{ value: number; label: string }> = [
  { value: 1, label: 'Auto' }, { value: 300, label: '5 minutes' }, { value: 3600, label: '1 hour' }, { value: 86400, label: '1 day' },
];
const PLAN_LABELS: Record<SiteDnsQuota['plan'], string> = { free: 'Free plan', pro: 'Pro plan', business: 'Business plan', enterprise: 'Enterprise plan', unknown: 'Plan unknown' };
const AUDIT_LABELS: Record<string, string> = {
  record_created: 'Added a record', record_updated: 'Changed a record', record_deleted: 'Deleted a record',
  dns_enabled: 'Turned on DNS management', dns_disabled: 'Turned off DNS management',
  rules_updated: 'Changed the protection rules', organization_rules_updated: 'Changed the organization’s protection rules',
};

const isProxiable = (type: string) => (SITE_DNS_PROXIABLE_TYPES as readonly string[]).includes(type);
const ttlText = (ttl: number) => ttl === 1 ? 'Auto' : TTL_CHOICES.find(choice => choice.value === ttl)?.label ?? `${ttl} seconds`;
const dateTime = (value: string | null | undefined) => value ? new Date(value).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '';
const date = (value: string | null | undefined) => value ? new Date(value).toLocaleDateString('en-GB', { dateStyle: 'medium' }) : '';

function isSrv(data: unknown): data is SiteDnsSrvData { return !!data && typeof data === 'object' && 'port' in data; }
function isCaa(data: unknown): data is SiteDnsCaaData { return !!data && typeof data === 'object' && 'tag' in data; }

/** The value of a record in words a person can check. */
function valueText(record: { type?: unknown; content?: unknown; priority?: unknown; data?: unknown }): string {
  const content = typeof record.content === 'string' ? record.content : '';
  if (record.type === 'MX') return typeof record.priority === 'number' ? `Priority ${record.priority} · ${content}` : content;
  if (record.type === 'SRV' && isSrv(record.data)) {
    const data = record.data;
    return `Priority ${data.priority} · weight ${data.weight} · port ${data.port} · ${data.target}`;
  }
  if (record.type === 'CAA' && isCaa(record.data)) return `${record.data.tag} “${record.data.value}”${record.data.flags ? ` · flags ${record.data.flags}` : ''}`;
  return content;
}

/** A logged or previous record in one line: type, name and value. */
function recordSummary(record: Record<string, unknown> | null): string {
  if (!record) return '';
  if (typeof record.type === 'string' && typeof record.name === 'string') return `${record.type} ${record.name} ${valueText(record)}`.trim();
  if ('enabled' in record) {
    const parts = [record.enabled ? 'DNS on' : 'DNS off'];
    if (typeof record.zone === 'string') parts.push(String(record.zone));
    if (record.scope === 'subtree') parts.push('own names only');
    if (typeof record.rules === 'number') parts.push(`${record.rules} protection ${record.rules === 1 ? 'rule' : 'rules'}`);
    return parts.join(' · ');
  }
  return '';
}

function relativeName(name: string, zone: string): string {
  const lower = name.toLowerCase().replace(/\.$/, '');
  if (lower === zone.toLowerCase()) return '@';
  return lower.endsWith(`.${zone.toLowerCase()}`) ? name.slice(0, name.length - zone.length - 1) : name;
}

export function ruleText(rule: SiteDnsProtectionRule): string {
  const parts = [rule.name === '@' ? '@ (the domain itself)' : rule.name];
  parts.push(rule.types?.length ? rule.types.join(', ') : 'all types');
  if (rule.content_prefix) parts.push(`value starting with “${rule.content_prefix}”`);
  if (rule.record_id) parts.push('one pinned record');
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

function RecordForm({ form: initial, zone, scopeHost, level, cancelHref, onSaved, endpoint }: {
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
  const ttlChoices = TTL_CHOICES.some(choice => String(choice.value) === values.ttl) ? TTL_CHOICES : [...TTL_CHOICES, { value: Number(values.ttl), label: ttlText(Number(values.ttl)) }];

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true); setError(null); setFieldErrors({}); setConflict(null);
    const body = bodyOf(values, editing);
    try {
      const result = editing && form.record
        ? await request<{ record: SiteDnsRecord | null; previous: PreviousRecord | null }>(`${endpoint}/records/${encodeURIComponent(form.record.id)}`, 'PATCH', { record_version: form.record.version, ...body })
        : await request<{ record: SiteDnsRecord | null; previous: PreviousRecord | null }>(`${endpoint}/records`, 'POST', body);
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
    ? `This site manages ${scopeHost} and the names below it, for example ${relativeName(scopeHost, zone)} or mail.${relativeName(scopeHost, zone)}.`
    : 'Use @ for the domain itself, or a name such as mail or www.';

  return (
    <form className="stack" onSubmit={submit} noValidate data-dns-record-form>
      {form.restored && <p className="dns-note text-sm" role="status">The form holds the previous value. Check it, then save to restore it.</p>}
      {conflict && (
        <div ref={conflictRef} tabIndex={-1} className="dns-alert" role="alert" data-dns-conflict>
          <p><strong>Someone changed this record after you opened it.</strong> Your change was not saved.</p>
          <p className="text-sm">Current value: <span className="dns-mono">{conflict.type} {conflict.name} {valueText(conflict)}</span></p>
          <p className="text-sm">Save again to replace it with the values below, or use the current value.</p>
          <div><button type="button" className="btn btn--secondary btn--sm" onClick={() => { setForm(state => ({ ...state, record: conflict, values: formFrom(conflict, zone) })); setConflict(null); }}>Use the current value</button></div>
        </div>
      )}
      <div className="field">
        <label htmlFor={id('type')}>Type</label>
        <select {...fieldProps('type')} value={values.type} disabled={editing || busy} autoFocus={!editing}
          onChange={event => set('type', event.target.value as EditableType)}>
          {types.map(type => <option key={type} value={type}>{TYPE_HINTS[type]}</option>)}
        </select>
        {editing && <p className="muted text-sm">A record keeps its type. To change the type, delete it and add a new one.</p>}
        {fieldError('type')}
      </div>
      <div className="field">
        <label htmlFor={id('name')}>Name</label>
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
          <label htmlFor={id('priority')}>Priority</label>
          <input {...fieldProps('priority')} type="number" inputMode="numeric" min={0} max={65535} value={values.priority} disabled={busy} onChange={event => set('priority', event.target.value)} />
          <p className="muted text-sm">Lower numbers are tried first. Your e-mail provider tells you which to use.</p>
          {fieldError('priority')}
        </div>
      )}
      {values.type === 'SRV' ? (
        <fieldset className="dns-fieldset">
          <legend>Service details</legend>
          <div className="dns-grid">
            {([['srvPriority', 'Priority'], ['srvWeight', 'Weight'], ['srvPort', 'Port']] as const).map(([field, label]) => (
              <div className="field" key={field}>
                <label htmlFor={id(field)}>{label}</label>
                <input {...fieldProps(field)} type="number" inputMode="numeric" min={0} max={65535} value={values[field]} disabled={busy} onChange={event => set(field, event.target.value)} />
                {fieldError(field)}
              </div>
            ))}
          </div>
          <div className="field">
            <label htmlFor={id('srvTarget')}>Target host</label>
            <input {...fieldProps('srvTarget')} type="text" value={values.srvTarget} placeholder="sip.example.net" autoComplete="off" spellCheck={false} disabled={busy} onChange={event => set('srvTarget', event.target.value)} />
            {fieldError('srvTarget')}
          </div>
          <p className="muted text-sm">The name starts with the service and protocol, for example _sip._tcp.</p>
        </fieldset>
      ) : values.type === 'CAA' ? (
        <fieldset className="dns-fieldset">
          <legend>Certificate authority</legend>
          <div className="dns-grid">
            <div className="field">
              <label htmlFor={id('caaTag')}>Tag</label>
              <select {...fieldProps('caaTag')} value={values.caaTag} disabled={busy} onChange={event => set('caaTag', event.target.value as SiteDnsCaaData['tag'])}>
                <option value="issue">issue – may issue certificates</option>
                <option value="issuewild">issuewild – may issue wildcard certificates</option>
                <option value="iodef">iodef – where to report problems</option>
              </select>
              {fieldError('caaTag')}
            </div>
            <div className="field">
              <label htmlFor={id('caaFlags')}>Flags</label>
              <input {...fieldProps('caaFlags')} type="number" inputMode="numeric" min={0} max={255} value={values.caaFlags} disabled={busy} onChange={event => set('caaFlags', event.target.value)} />
              {fieldError('caaFlags')}
            </div>
          </div>
          <div className="field">
            <label htmlFor={id('caaValue')}>Value</label>
            <input {...fieldProps('caaValue')} type="text" value={values.caaValue} placeholder="letsencrypt.org" autoComplete="off" spellCheck={false} disabled={busy} onChange={event => set('caaValue', event.target.value)} />
            {fieldError('caaValue')}
          </div>
        </fieldset>
      ) : (
        <div className="field">
          <label htmlFor={id('content')}>{values.type === 'A' ? 'IPv4 address' : values.type === 'AAAA' ? 'IPv6 address' : values.type === 'TXT' ? 'Text' : values.type === 'MX' ? 'Mail server' : 'Target host'}</label>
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
        <p className="muted text-sm">How long other servers may remember the answer. Auto suits most records{proxiable && values.proxied ? '; proxied records always use Auto' : ''}.</p>
        {fieldError('ttl')}
      </div>
      {proxiable && (
        <div className="field">
          <label className="dns-check" htmlFor={id('proxied')}>
            <input {...fieldProps('proxied')} type="checkbox" checked={values.proxied} disabled={busy} onChange={event => set('proxied', event.target.checked)} />
            Proxy through Cloudflare
          </label>
          <p className="muted text-sm">On for websites: Cloudflare answers for the server and hides its address. Off (DNS only) for mail servers and other services.</p>
          {fieldError('proxied')}
        </div>
      )}
      <div className="field">
        <label htmlFor={id('comment')}>Note (optional)</label>
        <input {...fieldProps('comment')} type="text" value={values.comment} maxLength={100} autoComplete="off" disabled={busy} onChange={event => set('comment', event.target.value)} />
        <p className="muted text-sm">For example who asked for the record and why.</p>
        {fieldError('comment')}
      </div>
      {error && <p className="dns-alert" role="alert">{error}</p>}
      <div className="form-page__actions">
        <button type="submit" className="btn" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save record' : 'Add record'}</button>
        <a className="btn btn--secondary" href={cancelHref}>Cancel</a>
      </div>
    </form>
  );
}

/**
 * The page that adds a record (no `recordId`) or changes one. `?restore=1`
 * fills the form with the previous value from the list's Restore; saving it is
 * still the person's own step.
 */
export function SiteDnsRecordPage({ siteId, level, recordId }: { siteId: string; level: SiteDnsAccessLevel; recordId?: string }) {
  const endpoint = `/api/sites/${encodeURIComponent(siteId)}/dns`;
  const back = recordsPage(siteId);
  const [form, setForm] = useState<{ form: FormState; zone: string; scopeHost: string | null } | null>(null);
  const [problem, setProblem] = useState<{ text: string; retry?: boolean } | null>(null);
  const load = useCallback(async () => {
    setProblem(null);
    try {
      const status = await request<SiteDnsStatus>(endpoint);
      if (status.state !== 'available') { setProblem({ text: [status.message, status.action].filter(Boolean).join(' ') || 'DNS records are not managed here.' }); return; }
      const list = await request<RecordList>(`${endpoint}/records`);
      const wanted = new URLSearchParams(window.location.search).get('restore') === '1' ? handedOver<UndoBanner>(restoreKey(siteId), true) : null;
      const open = (next: FormState) => setForm({ form: next, zone: list.zone, scopeHost: list.scope_host });
      if (!recordId) {
        const previous = wanted?.restore === 'add' ? wanted.previous : null;
        open({ mode: 'add', record: null, values: previous ? formFrom(previous, list.zone) : { ...EMPTY_FORM }, restored: !!previous });
        return;
      }
      const record = list.records.find(item => item.id === recordId);
      if (!record) { setProblem({ text: 'This record does not exist any more.' }); return; }
      if (!record.editable) { setProblem({ text: record.protection?.reason ?? 'This record cannot be changed here.' }); return; }
      const restore = wanted?.restore === 'edit' && wanted.record?.id === record.id ? wanted : null;
      // A restore replaces the version it was offered for: a later change by someone else is a conflict, not overwritten.
      open({ mode: 'edit', record: restore?.record ?? record, values: formFrom(restore?.previous ?? record, list.zone), restored: !!restore });
    } catch (error) { setProblem({ text: errorText(error), retry: true }); }
  }, [endpoint, recordId, siteId]);
  useEffect(() => { void load(); }, [load]);

  function saved(result: { record: SiteDnsRecord | null; previous: PreviousRecord | null }, submitted: FormState) {
    handedOver(restoreKey(siteId));
    const message: Saved = submitted.mode === 'edit' && result.previous && result.record
      ? { undo: { text: 'Record saved.', previous: result.previous, restore: 'edit', record: result.record } }
      : { notice: result.record ? `Added ${result.record.type} record ${result.record.name}.` : 'Saved.' };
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
            {problem.retry && <button type="button" className="btn" onClick={() => void load()}>Try again</button>}
            <a className="btn btn--secondary" href={back}>Back to DNS records</a>
          </div>
        </div>
      ) : form
        ? <RecordForm form={form.form} zone={form.zone} scopeHost={form.scopeHost} level={level} endpoint={endpoint} cancelHref={back} onSaved={saved} />
        : <p className="muted" role="status">Loading…</p>}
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

const GROUPS: Array<{ id: Group; title: string; empty: string; note?: string }> = [
  { id: 'yours', title: 'Your records', empty: 'No records of your own yet.' },
  { id: 'typeroll', title: 'Managed by Typeroll', empty: 'None.', note: 'Typeroll publishes the site through these records or depends on them. They cannot be changed here.' },
  { id: 'organization', title: 'Protected by your organization', empty: 'None.', note: 'Your organization protects these records. Ask an owner or administrator of the organization to change them.' },
];

function RecordRow({ record, canChange, canPin, busy, editHref, onDelete, onPin }: {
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
        <span className="dns-mono">{valueText(record)}</span>
        {record.comment && <div className="muted text-sm">{record.comment}</div>}
        {record.protection && (
          <div className="dns-record__reason text-sm">
            {locked && <Lock size={14} aria-hidden="true" />}
            <span>{locked ? <span className="dns-visually-hidden">Locked: </span> : null}{record.protection.reason}</span>
          </div>
        )}
      </div>
      <div className="dns-record__meta text-sm">
        <span><span className="dns-record__label">TTL </span>{ttlText(record.ttl)}</span>
        {record.proxiable && <span className={`dns-badge ${record.proxied ? 'dns-badge--proxied' : 'dns-badge--plain'}`}>{record.proxied ? 'Proxied' : 'DNS only'}</span>}
      </div>
      {(canChange || canPin) && (
        <div className="dns-record__actions">
          {canChange && <a className="btn btn--secondary btn--sm" href={editHref} aria-label={`Edit ${record.type} ${record.name}`}>Edit</a>}
          {canChange && <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={onDelete} aria-label={`Delete ${record.type} ${record.name}`}>Delete</button>}
          {canPin && <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={onPin} aria-label={`Pin ${record.type} ${record.name}`}>Pin</button>}
        </div>
      )}
    </li>
  );
}

function QuotaMeter({ quota, zone }: { quota: SiteDnsQuota; zone: string }) {
  const percent = quota.limit ? Math.min(100, Math.round((quota.used / quota.limit) * 100)) : 0;
  const warning = quota.level === 'warning'
    ? 'The domain is close to its record limit. Remove records you no longer use before adding many more.'
    : quota.level === 'critical'
      ? `The domain is almost at its record limit. The last ${quota.reserve} records are kept for the records your website needs.`
      : quota.level === 'full'
        ? 'The domain has reached its record limit. Delete records you no longer use, or ask your organization to upgrade the zone’s plan.'
        : null;
  return (
    <div className={`dns-quota dns-quota--${quota.level}`} data-dns-quota={quota.level}>
      <p className="dns-quota__count">
        {quota.limit === null ? `${quota.used} ${quota.used === 1 ? 'record' : 'records'}` : `${quota.used} of ${quota.limit} records used`}
      </p>
      {quota.limit !== null && (
        <div className="dns-quota__bar" role="meter" aria-label={`Records used in ${zone}`} aria-valuemin={0} aria-valuemax={quota.limit} aria-valuenow={quota.used}>
          <span style={{ width: `${percent}%` }} />
        </div>
      )}
      {warning && <p className="dns-quota__warning text-sm">{warning}</p>}
    </div>
  );
}

// ── Organization settings ──────────────────────────────────────────────────

export function RuleForm({ busy, onAdd }: { busy: boolean; onAdd: (rule: { name: string; types?: SiteDnsRecordType[]; content_prefix?: string; reason: string }) => void }) {
  const [name, setName] = useState('');
  const [types, setTypes] = useState<SiteDnsRecordType[]>([]);
  const [prefix, setPrefix] = useState('');
  const [reason, setReason] = useState('Managed by your organization.');
  return (
    <form className="stack dns-rule-form" onSubmit={event => {
      event.preventDefault();
      onAdd({ name: name.trim() || '@', ...(types.length ? { types } : {}), ...(prefix.trim() ? { content_prefix: prefix.trim() } : {}), reason: reason.trim() });
      setName(''); setTypes([]); setPrefix('');
    }}>
      <h4 className="dns-subheading">Add a rule</h4>
      <div className="field">
        <label htmlFor="dns-rule-name">Name</label>
        <input id="dns-rule-name" type="text" value={name} placeholder="@, mail or *._domainkey" autoComplete="off" spellCheck={false} disabled={busy} onChange={event => setName(event.target.value)} />
        <p className="muted text-sm">@ is the domain itself; *.name covers every name below name.</p>
      </div>
      <fieldset className="dns-fieldset">
        <legend className="text-sm">Types (none chosen: every type)</legend>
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
        <label htmlFor="dns-rule-prefix">Value starts with (optional)</label>
        <input id="dns-rule-prefix" type="text" value={prefix} placeholder="v=spf1" autoComplete="off" spellCheck={false} disabled={busy} onChange={event => setPrefix(event.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="dns-rule-reason">Reason people see</label>
        <input id="dns-rule-reason" type="text" required maxLength={200} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} />
      </div>
      <div><button type="submit" className="btn btn--secondary" disabled={busy || !reason.trim()}>Add rule</button></div>
    </form>
  );
}

function OrganizationPanel({ status, busy, people, peopleError, onSettings, onTurnOff }: {
  status: SiteDnsStatus; busy: boolean; people: AccessPerson[] | null; peopleError: string | null;
  onSettings: (body: Record<string, unknown>, done: string) => void; onTurnOff: () => void;
}) {
  const zone = status.zone?.name ?? null;
  return (
    <section className="card stack" aria-labelledby="dns-org-heading" data-dns-organization-settings>
      <h2 id="dns-org-heading" className="dns-heading">Organization settings</h2>
      <p className="muted text-sm">Only owners and administrators of the organization see and change these settings.</p>

      <div className="stack-sm">
        <h3 className="dns-subheading">What this site manages</h3>
        <p className="text-sm" data-dns-scope>
          {status.scope === 'subtree' && status.scope_host
            ? <>Other sites use {zone ?? 'this domain'} too, so this site manages <strong>{status.scope_host}</strong> and the names below it.</>
            : zone ? <>The whole domain <strong>{zone}</strong>.</> : 'The domain of the site’s website address.'}
        </p>
      </div>

      <div className="stack-sm">
        <h3 className="dns-subheading">Protection rules for this site</h3>
        <p className="muted text-sm">Matching records are read-only for people with DNS access to this site. You can still change them.</p>
        {status.rules.length === 0 ? <p className="muted text-sm">No rules yet.</p> : (
          <ul className="dns-list" data-dns-rules>
            {status.rules.map(rule => (
              <li key={rule.id} className="dns-list__row">
                <div>
                  <strong className="dns-mono">{ruleText(rule)}</strong>
                  <div className="muted text-sm">{rule.reason}</div>
                </div>
                <button type="button" className="btn btn--secondary btn--sm" disabled={busy} aria-label={`Remove rule ${rule.name}`}
                  onClick={() => onSettings({ revision: status.settings_revision, rules: status.rules.filter(item => item.id !== rule.id) }, 'Rule removed.')}>Remove</button>
              </li>
            ))}
          </ul>
        )}
        <div>
          <button type="button" className="btn btn--secondary" disabled={busy}
            onClick={() => onSettings({ revision: status.settings_revision, apply_preset: 'email' }, 'E-mail records are protected.')}>
            Protect e-mail records (MX, SPF, DKIM, DMARC)
          </button>
        </div>
        <RuleForm busy={busy} onAdd={rule => onSettings({ revision: status.settings_revision, rules: [...status.rules, rule] }, 'Rule added.')} />
      </div>

      <div className="stack-sm">
        <h3 className="dns-subheading">Rules for every site of the organization</h3>
        {status.organization_rules.length === 0 ? <p className="muted text-sm">None.</p> : (
          <ul className="dns-list" data-dns-organization-rules>
            {status.organization_rules.map(rule => (
              <li key={rule.id} className="dns-list__row">
                <div>
                  <strong className="dns-mono">{ruleText(rule)}</strong>
                  <div className="muted text-sm">{rule.reason}</div>
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="muted text-sm">These apply to all of the organization’s sites. Change them under <a href="/app/settings/dns">Account → Site DNS</a>.</p>
      </div>

      <div className="stack-sm">
        <h3 className="dns-subheading">Who has DNS access</h3>
        {peopleError ? <p className="dns-error">{peopleError}</p> : people === null ? <p className="muted text-sm">Loading…</p> : people.length === 0 ? <p className="muted text-sm">Nobody.</p> : (
          <ul className="dns-list" data-dns-access>
            {people.map(person => (
              <li key={`${person.source}-${person.user_id}`} className="dns-list__row">
                <div>
                  <strong>{person.display_name ?? person.email ?? person.user_id}</strong>
                  {person.display_name && person.email && <div className="muted text-sm">{person.email}</div>}
                </div>
                <div className="muted text-sm">
                  {person.source === 'organization_role' ? `Organization ${person.role} · all records` : 'Site member · records except CAA'}
                  {person.since && <> · since {date(person.since)}</>}
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="muted text-sm">Give a site member DNS access under Settings → Access → People.</p>
      </div>

      <div className="stack-sm">
        <h3 className="dns-subheading">Turn off</h3>
        <p className="muted text-sm">People stop managing this domain’s records here. The records stay in Cloudflare as they are.</p>
        <div><button type="button" className="btn btn--secondary" disabled={busy} onClick={onTurnOff}>Turn off DNS management</button></div>
      </div>
    </section>
  );
}

// ── Change log ─────────────────────────────────────────────────────────────

function ChangeLog({ entries, error }: { entries: SiteDnsAuditView[] | null; error: string | null }) {
  return (
    <section className="card stack" aria-labelledby="dns-log-heading" data-dns-log>
      <h2 id="dns-log-heading" className="dns-heading">Change log</h2>
      <p className="muted text-sm">Every change and refused attempt, newest first. Kept for two years.</p>
      {error ? <p className="dns-error">{error}</p> : entries === null ? <p className="muted text-sm">Loading…</p> : entries.length === 0 ? <p className="muted text-sm">No changes yet.</p> : (
        <ol className="dns-list">
          {entries.map(entry => {
            const before = recordSummary(entry.before);
            const after = recordSummary(entry.after);
            return (
              <li key={entry.id} className="dns-log__entry" data-dns-log-entry={entry.action}>
                <div className="dns-log__head">
                  <strong>{AUDIT_LABELS[entry.action] ?? entry.action}</strong>
                  <span className={`dns-badge dns-badge--${entry.result}`}>
                    {entry.result === 'applied' ? 'Applied' : entry.result === 'refused' ? 'Refused' : 'Failed'}{entry.code ? ` · ${entry.code}` : ''}
                  </span>
                </div>
                <div className="muted text-sm">
                  {dateTime(entry.at)} · {entry.actor.kind === 'platform_admin' ? 'Typeroll support' : entry.actor.email ?? entry.actor.id}
                  {entry.via === 'api' ? ' · via API' : ''}
                </div>
                {(before || after) && (
                  <div className="dns-mono text-sm dns-log__change">
                    {before && <span>{before}</span>}
                    {before && after && <span aria-label="changed to"> → </span>}
                    {after && <span>{after}</span>}
                  </div>
                )}
                {entry.reason && <div className="muted text-sm">Reason: {entry.reason}</div>}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────

export default function SiteDnsRecords({ siteId, siteName, level, canConfigure }: Props) {
  const endpoint = `/api/sites/${encodeURIComponent(siteId)}/dns`;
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
    try { setList(await request<RecordList>(`${endpoint}/records`)); setListError(null); } catch (error) { setListError(errorText(error)); }
  }, [endpoint]);
  const loadAudit = useCallback(async () => {
    try { setAudit((await request<{ entries: SiteDnsAuditView[] }>(`${endpoint}/audit`)).entries); setAuditError(null); } catch (error) { setAuditError(errorText(error)); }
  }, [endpoint]);
  const loadPeople = useCallback(async () => {
    try { setPeople((await request<{ people: AccessPerson[] }>(`${endpoint}/access`)).people); setPeopleError(null); } catch (error) { setPeopleError(errorText(error)); }
  }, [endpoint]);
  const loadStatus = useCallback(async () => {
    try { setStatus(await request<SiteDnsStatus>(endpoint)); setStatusError(null); } catch (error) { setStatusError(errorText(error)); }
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
      ...dangerConfirmation('Delete this record?', 'Services that rely on this record stop working once it is gone. You can restore it afterwards from the previous value.', 'Delete record'),
      items: [`Type: ${record.type}`, `Name: ${record.fqdn}`, `Value: ${valueText(record)}`],
    });
    if (!answer) return;
    setDeletingId(record.id); setNotice(null); setAlert(null); setUndo(null);
    try {
      const result = await request<{ record: null; previous: PreviousRecord | null }>(`${endpoint}/records/${encodeURIComponent(record.id)}?record_version=${encodeURIComponent(record.version)}`, 'DELETE');
      if (result.previous) setUndo({ text: 'Record deleted.', previous: result.previous, restore: 'add', record: null });
      else setNotice('Record deleted.');
      refreshAfterChange();
    } catch (error) {
      if (error instanceof DnsRequestError && error.code === 'dns_record_version_conflict') {
        const current = error.details?.current as SiteDnsRecord | undefined;
        setAlert(<>
          <strong>Someone changed this record after you loaded it, so it was not deleted.</strong>
          {current && <> Current value: <span className="dns-mono">{current.type} {current.name} {valueText(current)}</span>.</>}
          {' '}Check the list and try again.
        </>);
        refreshAfterChange();
      } else {
        setAlert(<>The record was not deleted. {errorText(error)}</>);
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
      const next = await request<SiteDnsStatus>(`${endpoint}/settings`, 'PUT', body);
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
      title: `Pin ${record.type} ${record.fqdn}?`,
      body: ['People with DNS access to this site can no longer change or delete it. Owners and administrators of the organization still can.'],
      confirmLabel: 'Pin record',
      field: { label: 'Reason people see', required: true, maxLength: 200, value: 'Managed by your organization.' },
    });
    if (!answer) return;
    await saveSettings({ revision: status.settings_revision, rules: [...status.rules, { name: record.name, record_id: record.id, reason: answer.text }] }, `${record.type} ${record.name} is pinned.`);
    showAnswer();
  }

  async function turnOff() {
    if (!status) return;
    if (!await confirmInPage(dangerConfirmation('Turn off DNS management?',
      `Nobody can manage the records of ${status.zone?.name ?? 'this domain'} from this site any more. The records themselves stay in Cloudflare and keep working.`, 'Turn off'))) return;
    await saveSettings({ revision: status.settings_revision, enabled: false }, 'DNS management is turned off for this site.');
    showAnswer();
  }

  const banners = (
    <div ref={bannersRef} tabIndex={-1} className="dns-banners" aria-live="polite" data-dns-banners>
      {notice && <p className="dns-notice" role="status">{notice}</p>}
      {undo && (
        <div className="dns-notice dns-undo" role="status" data-dns-undo>
          <span>{undo.text} Previous value: <span className="dns-mono">{recordSummary(undo.previous)}</span></span>
          <a className="btn btn--secondary btn--sm" href={restoreHref!} onClick={() => handOver(restoreKey(siteId), undo)}>Restore</a>
        </div>
      )}
      {alert && <div className="dns-alert" role="alert">{alert}</div>}
    </div>
  );

  if (statusError) {
    return <div className="card stack" data-site-dns><p className="dns-alert" role="alert">{statusError}</p><div><button type="button" className="btn btn--secondary" onClick={() => void loadStatus()}>Try again</button></div></div>;
  }
  if (!status) return <div className="card" data-site-dns><p className="muted">Loading DNS records…</p></div>;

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
              {status.zone ? PLAN_LABELS[status.zone.plan] : 'No domain connected'}
              {status.scope === 'subtree' && status.scope_host ? <> · this site manages {status.scope_host} and the names below it</> : null}
            </p>
          </div>
          {available && canChange && <a className="btn" href={`${recordsPage(siteId)}/new`}>Add record</a>}
        </div>
        {available && quota && <QuotaMeter quota={quota} zone={status.zone?.name ?? zone} />}
        {available && level === 'view' && <p className="muted text-sm">You can view these records. People with DNS access to this site change them.</p>}
      </section>

      {banners}

      {!available && (
        <section className="card stack dns-unavailable" aria-labelledby="dns-unavailable-heading" data-dns-unavailable>
          <h2 id="dns-unavailable-heading" className="dns-heading">DNS records are not managed here</h2>
          <p>{status.message}</p>
          {status.action && <p className="muted">{status.action}</p>}
          {canConfigure && status.state === 'dns_not_enabled' && status.zone && (
            <div className="stack-sm" data-dns-enable>
              <p className="text-sm">
                Turning it on connects <strong>{status.zone.name}</strong> to this site.{' '}
                {status.scope === 'subtree' && status.scope_host
                  ? <>Other sites use this domain too, so this site manages <strong>{status.scope_host}</strong> and the names below it.</>
                  : <>People with DNS access to this site can then manage every record of the domain, except the ones Typeroll and your organization protect.</>}
              </p>
              <div>
                <button type="button" className="btn" disabled={settingsBusy}
                  onClick={() => void saveSettings({ revision: status.settings_revision, enabled: true, ...(status.scope ? { scope: status.scope } : {}) }, 'DNS management is turned on.')}>
                  Turn on DNS management
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {available && (listError ? (
        <div className="card stack"><p className="dns-alert" role="alert">{listError}</p><div><button type="button" className="btn btn--secondary" onClick={() => void loadRecords()}>Try again</button></div></div>
      ) : !list ? <div className="card"><p className="muted">Loading records…</p></div> : GROUPS.map(group => {
        const records = grouped[group.id];
        if (group.id !== 'yours' && records.length === 0) return null;
        return (
          <section key={group.id} className="card stack" aria-labelledby={`dns-group-${group.id}`} data-dns-group={group.id}>
            <h2 id={`dns-group-${group.id}`} className="dns-heading">{group.title} <span className="muted text-sm">({records.length})</span></h2>
            {group.note && <p className="muted text-sm">{group.note}</p>}
            {records.length === 0 ? <p className="muted text-sm">{group.empty}{canChange ? ' Choose Add record to add one.' : ''}</p> : (
              <ul className="dns-records">
                {records.map(record => (
                  <RecordRow key={record.id} record={record}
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
        <OrganizationPanel status={status} busy={settingsBusy} people={people} peopleError={peopleError}
          onSettings={(body, done) => void saveSettings(body, done)} onTurnOff={() => void turnOff()} />
      )}

      {status.state !== 'dns_feature_disabled' && <ChangeLog entries={audit} error={auditError} />}
    </div>
  );
}
