// The Form block's form choice in the inspector: the site's forms by name,
// with links to create or edit one under Forms. The stored value stays the
// form's id, so a block written through the API or MCP (create_form) reads
// the same; an id that matches no form is kept and flagged, never dropped.
import { useEffect, useState } from 'react';
import { useContentT } from './content-i18n';
import { slotted } from './field-text';

export interface SiteFormOption { id: string; name: string; submit_text?: string }

const cache = new Map<string, { at: number; request: Promise<SiteFormOption[]> }>();

/**
 * The site's forms, read once per site and reused while younger than
 * `maxAgeMs`. A failed read is forgotten, so the next caller tries again.
 */
export function loadSiteForms(siteId: string, maxAgeMs = Number.POSITIVE_INFINITY): Promise<SiteFormOption[]> {
  const cached = cache.get(siteId);
  if (cached && Date.now() - cached.at < maxAgeMs) return cached.request;
  const request = fetch(`/api/sites/${encodeURIComponent(siteId)}/forms`, { credentials: 'same-origin' })
    .then(response => response.ok ? response.json() : Promise.reject(new Error('Forms lookup failed')))
    .then((payload: { forms?: unknown }) => (Array.isArray(payload.forms) ? payload.forms : [])
      .filter((form): form is SiteFormOption => !!form && typeof form === 'object' && typeof (form as SiteFormOption).id === 'string')
      .map(form => ({ id: form.id, name: typeof form.name === 'string' && form.name.trim() ? form.name : form.id, ...(typeof form.submit_text === 'string' && form.submit_text.trim() ? { submit_text: form.submit_text } : {}) })))
    .catch((error: unknown) => {
      if (cache.get(siteId)?.request === request) cache.delete(siteId);
      throw error;
    });
  cache.set(siteId, { at: Date.now(), request });
  return request;
}

/** Forget the cached forms (tests). */
export function clearSiteFormsCache(): void { cache.clear(); }

/** A form created or renamed in another tab shows when the editor tab gets focus again. */
const REFRESH_ON_FOCUS_AFTER_MS = 1000;

/** The site's forms; null while loading, `failed` when they could not be read. */
export function useSiteForms(siteId: string | undefined): { forms: SiteFormOption[] | null; failed: boolean } {
  const [state, setState] = useState<{ forms: SiteFormOption[] | null; failed: boolean }>({ forms: null, failed: false });
  useEffect(() => {
    if (!siteId) return;
    let live = true;
    const load = (maxAgeMs?: number) => loadSiteForms(siteId, maxAgeMs)
      .then(forms => { if (live) setState({ forms, failed: false }); })
      .catch(() => { if (live) setState(previous => previous.forms ? previous : { forms: null, failed: true }); });
    void load();
    const refresh = () => { void load(REFRESH_ON_FOCUS_AFTER_MS); };
    window.addEventListener('focus', refresh);
    return () => { live = false; window.removeEventListener('focus', refresh); };
  }, [siteId]);
  return state;
}

/** Where the site's forms are managed; `create` opens the new-form panel. */
export function formsManagerHref(siteId: string, create = false): string {
  return `/app/sites/${encodeURIComponent(siteId)}/forms${create ? '?new=1' : ''}`;
}

/** Option labels: the form's name, with its id when two forms share a name. */
export function formOptionLabels(forms: readonly SiteFormOption[]): Map<string, string> {
  const counts = new Map<string, number>();
  for (const form of forms) counts.set(form.name, (counts.get(form.name) ?? 0) + 1);
  return new Map(forms.map(form => [form.id, (counts.get(form.name) ?? 0) > 1 ? `${form.name} (${form.id})` : form.name]));
}

const note: React.CSSProperties = { fontSize: '.78rem', lineHeight: 1.45, margin: '.35rem 0 0', color: 'var(--color-text-muted)' };
const warning: React.CSSProperties = { ...note, color: '#fcd34d' };
const links: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: '.25rem 1rem', marginTop: '.35rem', fontSize: '.8rem' };
const link: React.CSSProperties = { color: '#a5b4fc' };

export default function FormPicker({ id, siteId, value, onChange, required, describedBy, selectStyle, inputStyle }: {
  id: string;
  siteId: string;
  value: string;
  onChange: (value: unknown) => void;
  required?: boolean;
  describedBy?: string;
  selectStyle: React.CSSProperties;
  inputStyle: React.CSSProperties;
}) {
  const t = useContentT();
  const { forms, failed } = useSiteForms(siteId);
  const createLink = <a href={formsManagerHref(siteId, true)} target="_blank" rel="noopener" style={link} data-form-picker-link="create">{t('content.fields.form.create')}</a>;
  if (failed) {
    // Without the list the id can still be typed, as before.
    return <>
      <input id={id} type="text" value={value} aria-required={required || undefined} aria-describedby={describedBy} onChange={(e) => onChange(e.target.value)} style={inputStyle} />
      <p role="status" style={note} data-form-picker-note="unavailable">{slotted(t('content.fields.form.unavailable'), { link: <a href={formsManagerHref(siteId)} target="_blank" rel="noopener" style={link}>{t('content.fields.form.forms_link')}</a> })}</p>
    </>;
  }
  const labels = formOptionLabels(forms ?? []);
  const current = forms?.find(form => form.id === value);
  const notFound = !!forms && !!value && !current;
  return <>
    <select id={id} value={value} aria-required={required || undefined} aria-describedby={describedBy} aria-invalid={notFound || undefined}
      onChange={(e) => onChange(e.target.value)} style={selectStyle} data-form-picker="">
      <option value="">{forms === null ? t('content.fields.form.loading') : forms.length ? t('content.fields.form.choose') : t('content.fields.form.none')}</option>
      {(forms ?? []).map(form => <option key={form.id} value={form.id}>{labels.get(form.id)}</option>)}
      {value && !current && <option value={value}>{forms === null ? value : t('content.fields.form.not_found_option', { id: value })}</option>}
    </select>
    {notFound && <p role="alert" style={warning} data-form-picker-note="not-found">
      {t('content.fields.form.not_found', { id: value })}
    </p>}
    {forms !== null && forms.length === 0 && !value && <p style={note} data-form-picker-note="empty">{t('content.fields.form.empty')}</p>}
    {current?.submit_text && <p style={note} data-form-picker-note="submit-text">{t('content.fields.form.submit_text', { text: current.submit_text })}</p>}
    <div style={links}>
      {createLink}
      {current && <a href={`${formsManagerHref(siteId)}/${encodeURIComponent(current.id)}`} target="_blank" rel="noopener" style={link} data-form-picker-link="edit">{t('content.fields.form.edit')}</a>}
    </div>
  </>;
}
