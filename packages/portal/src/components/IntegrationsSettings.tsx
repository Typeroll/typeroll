// Every third-party tool of a site in one place (admin only). The list comes
// from descriptions, so a new tool appears here without a change.

import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import { clientTranslator, type ClientTranslator, type Labels } from '../i18n/client';
import { builtInText, idKey } from '../i18n/built-in';
import { FORM_CONVERSION_KEYS } from '@typeroll/shared';
import ConversionStatus from './ConversionStatus';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';

type Use = 'pages' | 'forms' | 'blocks';
interface ToolField { key: string; label: string; secret: boolean; placeholder?: string; help?: string; used_for: Use[]; value?: string; set: boolean }
interface Tool {
  id: string; name: string; group: string; description?: string; docs?: string; source: 'bundled' | 'shared' | 'organization';
  does: Use[]; configured: boolean; on_site: boolean | null; in_forms: boolean | null; forms: Array<{ id: string; name: string }>; fields: ToolField[];
}
interface ConversionField { key: string; label: string; type: string; secret?: boolean; options?: string[]; help?: string; placeholder?: string; default?: unknown }

const GROUPS = ['analytics', 'advertising', 'marketing', 'sales', 'support', 'content', 'other'];
type T = ClientTranslator;
/** A tool's group in words; a group the portal does not know keeps its own name. */
/** A bundled tool's description, field label or field help in the person's language; an installed tool's as its file wrote it (i18n/built-in.ts). */
const toolText = <Text extends string | undefined>(t: T, tool: Pick<Tool, 'id'>, part: string, text: Text) => builtInText(english, t, `site.integrations.tool.${idKey(tool.id)}.${part}`, text);
/** A form-conversion setting's label or help, the same way. */
const conversionText = <Text extends string | undefined>(t: T, key: string, part: 'label' | 'help', text: Text) => builtInText(english, t, `site.integrations.conversion.${key}.${part}`, text);
const groupName = (t: T, group: string) => GROUPS.includes(group) ? t(`site.integrations.group.${group}`) : group;
/** Where a tool is used ("on pages and in forms"); other languages join the places their own way. */
const placesText = (t: T, labels: Labels | undefined, uses: Use[]) => {
  const places = uses.map((use) => t(`site.integrations.place.${use}`));
  return !labels || labels.language === 'en' ? places.join(' and ') : new Intl.ListFormat(labels.language, { type: 'conjunction' }).format(places);
};
/** A translated sentence with elements in place of its {name} markers. */
function rich(text: string, parts: Record<string, ReactNode>): ReactNode[] {
  return text.split(/(\{\w+\})/).map((piece, index) => {
    const name = /^\{(\w+)\}$/.exec(piece)?.[1];
    return name && name in parts ? <Fragment key={index}>{parts[name]}</Fragment> : piece;
  });
}

async function call(t: T, url: string, method: string, body?: unknown) {
  const response = await fetch(url, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? t('site.integrations.request_failed_status', { status: response.status }));
  return data;
}

/** `labels`: the page's words in the person's interface language (labelsFor(language, 'site.integrations.', 'site.conversions.', 'site.common.')); English when left out. */
export default function IntegrationsSettings({ siteId, labels }: { siteId: string; labels?: Labels }) {
  const t = useMemo(() => clientTranslator(english, labels), [labels]);
  const base = `/api/sites/${siteId}/integrations`;
  const [tools, setTools] = useState<Tool[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [canInstall, setCanInstall] = useState(false);
  const [state, setState] = useState<'loading' | 'ready' | string>('loading');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // Kept here: a card moves to another section when its tool is connected.
  const [messages, setMessages] = useState<Record<string, Message | null>>({});

  async function load() {
    try {
      const data = await call(t, base, 'GET');
      setTools(data.integrations); setEnabled(data.enabled); setCanInstall(data.can_install); setState('ready');
    } catch (error) { setState((error as Error).message); }
  }
  useEffect(() => { void load(); }, [siteId]);

  const shown = useMemo(() => {
    const text = query.trim().toLowerCase();
    return tools.filter((tool) => !text || `${tool.name} ${groupName(t, tool.group)} ${toolText(t, tool, 'description', tool.description) ?? ''}`.toLowerCase().includes(text));
  }, [tools, query, t]);

  if (state === 'loading') return <p className="muted">{t('site.integrations.loading')}</p>;
  if (state !== 'ready') return <p role="alert">{state}</p>;

  const connected = shown.filter((tool) => tool.configured);
  const groups = GROUPS.map((group) => ({ group, tools: shown.filter((tool) => !tool.configured && tool.group === group) })).filter((entry) => entry.tools.length);
  const card = (tool: Tool) => <ToolCard key={tool.id} t={t} labels={labels} tool={tool} siteId={siteId} off={!enabled} open={open === tool.id} canRemove={canInstall && tool.source === 'organization'}
    message={messages[tool.id]} setMessage={(message) => setMessages((old) => ({ ...old, [tool.id]: message }))}
    onToggle={() => setOpen(open === tool.id ? null : tool.id)} onChanged={load} />;

  return (
    <div className="stack" style={{ gap: '1.25rem' }}>
      {!enabled && tools.some((tool) => tool.configured) && (
        <div className="card row" role="status" style={{ alignItems: 'center', justifyContent: 'space-between', gap: '1rem' }}>
          <span>{t('site.integrations.turned_off')}</span>
          <button type="button" className="btn btn--primary" onClick={() => void call(t, `/api/sites/${siteId}/apps/integrations`, 'PUT', { enabled: true }).then(load, (error: Error) => setState(error.message))}>{t('site.integrations.turn_on')}</button>
        </div>
      )}
      <label className="field"><span>{t('site.common.search')}</span>
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('site.integrations.search_placeholder')} />
      </label>
      {connected.length > 0 && <section className="stack" style={{ gap: '0.6rem' }}><h2 style={{ fontSize: '1.05rem', margin: 0 }}>{t('site.integrations.connected')}</h2>{connected.map(card)}</section>}
      {groups.map((entry) => (
        <section key={entry.group} className="stack" style={{ gap: '0.6rem' }}><h2 style={{ fontSize: '1.05rem', margin: 0 }}>{groupName(t, entry.group)}</h2>{entry.tools.map(card)}</section>
      ))}
      {!shown.length && <p className="muted">{t('site.integrations.no_match', { query })}</p>}
      <Conversions siteId={siteId} enabled={enabled} t={t} labels={labels} />
      {canInstall && (adding
        ? <AddTool t={t} onClose={() => setAdding(false)} onAdded={async (id) => { setAdding(false); setQuery(''); await load(); setOpen(id); }} />
        : <div><button type="button" className="btn" onClick={() => setAdding(true)}>{t('site.integrations.add_another')}</button></div>)}
    </div>
  );
}

interface Message { text: string; error?: boolean }

function ToolCard({ t, labels, tool, siteId, off, open, canRemove, onToggle, onChanged, message, setMessage }: { t: T; labels?: Labels; tool: Tool; siteId: string; off: boolean; open: boolean; canRemove: boolean; onToggle: () => void; onChanged: () => Promise<void>; message?: Message | null; setMessage: (message: Message | null) => void }) {
  const url = `/api/sites/${siteId}/integrations/${tool.id}`;
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => { setValues({}); }, [tool]);

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true); setMessage(null);
    try { await action(); await onChanged(); setMessage({ text: done }); }
    catch (error) { setMessage({ text: (error as Error).message, error: true }); }
    finally { setBusy(false); }
  }
  const publishes = tool.does.includes('pages') || tool.does.includes('blocks');
  // Only what the changed values are for: a key for forms needs no publication.
  const changed = new Set(tool.fields.filter((field) => field.key in values).flatMap((field) => field.used_for));
  const saved = [t('site.integrations.saved'), ...(changed.has('pages') || changed.has('blocks') ? [t('site.integrations.saved_publish_pages')] : []),
    ...(changed.has('forms') ? [t('site.integrations.saved_add_to_form')] : [])].join(' ');

  return (
    <div className="card stack" data-integration={tool.id} style={{ gap: '0.75rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem' }}>
        <div>
          <h3 style={{ fontSize: '1rem', margin: 0 }}>
            {tool.name}{' '}
            {tool.on_site && <span className="badge badge--on" style={{ fontSize: '.7rem' }}>{t('site.integrations.badge_on_pages')}</span>}{' '}
            {tool.in_forms && <span className="badge badge--on" style={{ fontSize: '.7rem' }}>{t('site.integrations.badge_ready_forms')}</span>}{' '}
            {tool.configured && !off && !tool.on_site && !tool.in_forms && <span className="badge badge--off" style={{ fontSize: '.7rem' }}>{t('site.integrations.badge_not_complete')}</span>}
          </h3>
          <p className="muted text-sm" style={{ margin: '0.25rem 0 0' }}>
            {tool.description ? `${toolText(t, tool, 'description', tool.description)} ` : ''}{t('site.integrations.used', { places: placesText(t, labels, tool.does) })}
            {tool.source === 'organization' ? ` ${t('site.integrations.added_by_org')}` : ''}
          </p>
        </div>
        <button type="button" className={tool.configured ? 'btn btn--ghost' : 'btn'} aria-expanded={open} onClick={onToggle}>{open ? t('site.common.close') : tool.configured ? t('site.common.edit') : t('site.integrations.connect')}</button>
      </div>
      {open && (
        <form className="stack" style={{ gap: '0.6rem', borderTop: '1px solid var(--border, #e5e7eb)', paddingTop: '0.75rem' }}
          onSubmit={(e) => { e.preventDefault(); void run(() => call(t, url, 'PUT', { values }), saved); }}>
          {tool.fields.map((field) => (
            <label key={field.key} className="field"><span>{toolText(t, tool, `field.${field.key}`, field.label)}{tool.does.length > 1 ? ` (${field.used_for.map((use) => t(`site.integrations.use.${use}`).toLowerCase()).join(', ')})` : ''}</span>
              <input type={field.secret ? 'password' : 'text'} autoComplete="off" disabled={busy}
                placeholder={field.secret && field.set ? t('site.integrations.secret_saved_placeholder') : field.placeholder}
                value={values[field.key] ?? field.value ?? ''} onChange={(e) => setValues((old) => ({ ...old, [field.key]: e.target.value }))} />
              {field.help && <span className="text-sm muted">{toolText(t, tool, `help.${field.key}`, field.help)}</span>}
            </label>
          ))}
          {tool.docs && <p className="text-sm" style={{ margin: 0 }}><a href={tool.docs} target="_blank" rel="noreferrer">{t('site.integrations.where_find')}</a></p>}
          {tool.forms.length > 0 && <p className="text-sm muted" style={{ margin: 0 }}>{rich(t('site.integrations.used_by'), { forms: tool.forms.map((form, i) => <span key={form.id}>{i ? ', ' : ''}<a href={`/app/sites/${siteId}/forms/${form.id}`}>{form.name}</a></span>) })}</p>}
          <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
            <button type="submit" className="btn btn--primary" disabled={busy || !Object.keys(values).length}>{busy ? t('site.common.saving') : t('site.common.save')}</button>
            {tool.configured && <button type="button" className="btn btn--ghost" disabled={busy} onClick={async () => {
              if (!tool.forms.length || await confirmInPage(dangerConfirmation(t('site.integrations.disconnect_title', { tool: tool.name }), t('site.integrations.disconnect_body', { count: tool.forms.length, tool: tool.name }), t('site.integrations.disconnect')))) void run(() => call(t, url, 'DELETE'), t(publishes ? 'site.integrations.disconnected_publish' : 'site.integrations.disconnected'));
            }}>{t('site.integrations.disconnect')}</button>}
            {canRemove && <button type="button" className="btn btn--ghost" disabled={busy} onClick={async () => {
              if (await confirmInPage(dangerConfirmation(t('site.integrations.remove_title', { tool: tool.name }), t('site.integrations.remove_body'), t('site.integrations.remove_named', { tool: tool.name })))) void run(() => call(t, `/api/orgs/integrations/${tool.id}`, 'DELETE'), t('site.integrations.removed'));
            }}>{t('site.integrations.remove_tool')}</button>}
          </div>
        </form>
      )}
      {message && <p role={message.error ? 'alert' : 'status'} className="text-sm" style={{ margin: 0, color: message.error ? 'var(--danger, #dc2626)' : 'var(--success, #16a34a)' }}>{message.text}</p>}
    </div>
  );
}

function AddTool({ t, onClose, onAdded }: { t: T; onClose: () => void; onAdded: (id: string) => Promise<void> }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function add() {
    setBusy(true); setError('');
    let description: unknown;
    try { description = JSON.parse(text); } catch { setError(t('site.integrations.invalid_json')); setBusy(false); return; }
    try { const data = await call(t, '/api/orgs/integrations', 'POST', { description }); await onAdded(data.connector.id); }
    catch (e) { setError((e as Error).message); setBusy(false); }
  }
  return (
    <div className="card stack" style={{ gap: '0.75rem' }}>
      <h2 style={{ fontSize: '1.05rem', margin: 0 }}>{t('site.integrations.add_another')}</h2>
      <p className="muted text-sm" style={{ margin: 0 }}>
        {t('site.integrations.add_help')}{' '}
        <a href="https://typeroll.com/docs/apps/integration-descriptions/" target="_blank" rel="noreferrer">{t('site.integrations.how_to_write')}</a>
      </p>
      <label className="field"><span>{t('site.integrations.description_file')}</span><textarea rows={12} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} style={{ fontFamily: 'var(--font-mono, monospace)' }} /></label>
      {error && <p role="alert" className="text-sm" style={{ margin: 0, color: 'var(--danger, #dc2626)' }}>{error}</p>}
      <div className="row" style={{ gap: '0.5rem' }}>
        <button type="button" className="btn btn--primary" disabled={busy || !text.trim()} onClick={() => void add()}>{busy ? t('site.integrations.adding') : t('site.integrations.add_tool')}</button>
        <button type="button" className="btn btn--ghost" onClick={onClose}>{t('site.common.cancel')}</button>
      </div>
    </div>
  );
}

/** Form conversions: not a tool of its own, it reports through Meta, GA4 and Tag Manager. */
function Conversions({ siteId, enabled, t, labels }: { siteId: string; enabled: boolean; t: T; labels?: Labels }) {
  const url = `/api/sites/${siteId}/apps/integrations`;
  const [fields, setFields] = useState<ConversionField[]>([]);
  const [saved, setSaved] = useState<Record<string, unknown>>({});
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  useEffect(() => {
    const keys = new Set<string>(Object.values(FORM_CONVERSION_KEYS));
    call(t, url, 'GET').then((data) => { setFields(data.fields.filter((f: ConversionField) => keys.has(f.key))); setSaved(data.state.config); }, () => undefined);
  }, [siteId]);
  if (!enabled || !fields.length) return null;
  async function save() {
    setMessage(null);
    try { const data = await call(t, url, 'PUT', { enabled: true, config: values }); setSaved(data.state.config); setValues({}); setMessage({ text: t('site.integrations.conversions_saved') }); }
    catch (error) { setMessage({ text: (error as Error).message, error: true }); }
  }
  return (
    <details className="card">
      <summary style={{ fontWeight: 600 }}>{t('site.integrations.conversions')}</summary>
      <div className="stack" style={{ gap: '0.6rem', marginTop: '0.75rem' }}>
        {fields.map((field) => {
          const stored = saved[field.key];
          const current = values[field.key] ?? (field.secret ? '' : stored);
          const set = (value: unknown) => setValues((old) => ({ ...old, [field.key]: value }));
          return (
            <label key={field.key} className="field"><span>{conversionText(t, field.key, 'label', field.label)}</span>
              {field.type === 'boolean' ? <input type="checkbox" checked={current === true} onChange={(e) => set(e.target.checked)} />
                : field.type === 'select' ? <select value={String(current || field.default || '')} onChange={(e) => set(e.target.value)}>{(field.options ?? []).map((option) => <option key={option} value={option}>{option}</option>)}</select>
                : <input type={field.secret ? 'password' : 'text'} autoComplete="off" value={String(current ?? '')} onChange={(e) => set(e.target.value)}
                    placeholder={field.secret && (stored as { set?: boolean } | undefined)?.set ? t('site.integrations.secret_saved_placeholder') : field.placeholder} />}
              {field.help && <span className="text-sm muted">{conversionText(t, field.key, 'help', field.help)}</span>}
            </label>
          );
        })}
        <div><button type="button" className="btn" disabled={!Object.keys(values).length} onClick={() => void save()}>{t('site.common.save')}</button></div>
        {message && <p role={message.error ? 'alert' : 'status'} className="text-sm" style={{ margin: 0 }}>{message.text}</p>}
        <ConversionStatus siteId={siteId} labels={labels} />
      </div>
    </details>
  );
}
