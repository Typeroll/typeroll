import { useEffect, useMemo, useState } from 'react';
import { announceSaved } from './saved-notice';
import type { BlockType, BreakpointWidths, SiteColors, SiteStyle, StyleBorder, StyleBreakpoint, StyleProps, StyleShadow, StyleSurfaceColors, StyleTarget } from '@typeroll/shared';
import {
  BUTTON_SURFACE_COLORS_RENDER_VERSION,
  COLOR_TOKENS,
  STYLE_BREAKPOINTS,
  STYLE_ELEMENT_ROLES,
  STYLE_SHADOWS,
  STYLE_TARGETS,
  blockPartIndex,
  breakpointPreviewWidth,
  buttonSurfaceColors,
  buttonSurfaceWarnings,
  isButtonStyle,
  ownColorNames,
  siteStyleLibraryErrors,
  siteStylesCss,
  styleContrastReport,
  surfaceToneOf,
  validateSiteStyle,
} from '@typeroll/shared';
import { describeFontValue, effectiveRoleFamilies, fontRoleChoices, previewFontStack, type SiteFonts } from './font-picker-model';
import { useSandboxFontHead, useSiteFontFiles } from './font-preview';
import { loadFontPreview } from './FontPicker';
import { fontSampleText, type SiteFontFile } from '@typeroll/shared';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';
import { englishMediaWords, inSentence, type MediaKey, type MediaTranslator } from '../lib/media/media-words';
import { useMediaWords, withNodes } from './use-media-words';
import type { Labels } from '../i18n/client';

/** A block part a style can apply to site-wide (`SiteStyle.parts`). */
export interface BlockPartChoice {
  /** `<block type id>.<part name>`, e.g. `core/rich_heading.link`. */
  ref: string;
  blockLabel: string;
  partLabel: string;
  target: StyleTarget;
}

/** Every block part of the site's block types, sorted by block label (parts keep their declared order). */
export function blockPartChoices(registry: ReadonlyMap<string, BlockType>, language?: string): BlockPartChoice[] {
  return [...blockPartIndex(registry)]
    .map(([ref, { type, part }]) => ({ ref, blockLabel: type.label || type.id, partLabel: part.label, target: part.target }))
    .sort((a, b) => a.blockLabel.localeCompare(b.blockLabel, language));
}

/** The style's `parts` after checking or unchecking `ref`; undefined when none is left. */
export function togglePart(parts: readonly string[] | undefined, ref: string, on: boolean): string[] | undefined {
  const next = on ? [...new Set([...(parts ?? []), ref])] : (parts ?? []).filter(item => item !== ref);
  return next.length ? next : undefined;
}

/**
 * Why the draft's block parts cannot be saved, as the server would say it:
 * a part of a kind the style does not target, a part the site does not have,
 * or a part another style already applies to.
 */
export function draftPartErrors(draft: SiteStyle, styles: readonly SiteStyle[], choices: readonly BlockPartChoice[], isNew: boolean, t: MediaTranslator = englishMediaWords): string[] {
  const errors: string[] = [];
  const byRef = new Map(choices.map(choice => [choice.ref, choice]));
  for (const ref of draft.parts ?? []) {
    const choice = byRef.get(ref);
    if (!choice) errors.push(t('media.styles.parts.error_unknown', { ref }));
    else if (!draft.targets.includes(choice.target)) errors.push(t('media.styles.parts.error_target', { block: choice.blockLabel, part: choice.partLabel, kind: inSentence(targetLabel(choice.target, t), t), target: targetLabel(choice.target, t) }));
  }
  if (draft.id && draft.parts?.length) {
    const library = isNew ? [...styles, draft] : styles.map(style => style.id === draft.id ? draft : style);
    errors.push(...siteStyleLibraryErrors(library).filter(error => error.includes('block part') && error.includes(`"${draft.id}"`)));
  }
  return errors;
}

interface Props {
  siteId: string;
  initialStyles: SiteStyle[];
  colors: SiteColors;
  breakpoints: BreakpointWidths;
  /** The site's render version: it decides the automatic on_* colours. */
  renderVersion: number;
  /** Theme tokens, content well and site base CSS, as the site renders them. */
  baseCss: string;
  canEdit: boolean;
  /** Block parts of the site's block types (blockPartChoices). */
  blockParts?: BlockPartChoice[];
  /** The site's font roles, so font choices name the family and the preview uses it. */
  fonts?: SiteFonts;
  /** The site's language, for font samples. */
  language?: string;
  /** The page's words in the person's language (labelsFor(language, 'media.')); English without them. */
  labels?: Labels | null;
}

type Tab = 'base' | StyleBreakpoint;
const targetLabel = (target: StyleTarget, t: MediaTranslator) => t(`media.styles.target.${target}`);
const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const SAMPLE_IMAGE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160"><rect width="320" height="160" fill="#cbd5e1"/><circle cx="90" cy="70" r="28" fill="#94a3b8"/><path d="M0 160 120 80l80 50 50-30 70 60z" fill="#64748b"/></svg>')}`;
const isElementRole = (style: SiteStyle) => (STYLE_ELEMENT_ROLES as readonly string[]).includes(style.role ?? '');
const slugify = (name: string) => name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/^(\d)/, 's-$1').slice(0, 48) || 'style';

/** A palette colour that is a dark surface, to preview a button style on (render version 37); a near-black band without one. */
export function darkPreviewSurface(colors: SiteColors, renderVersion: number): string {
  const token = (['secondary', 'text', 'primary', 'accent'] as const).find(name => surfaceToneOf(name, colors, renderVersion) === 'dark');
  return token ? `var(--color-${token})` : '#111827';
}

/** The preview's sample, worded in the person's language: it is shown in the portal only. */
function sampleMarkup(style: SiteStyle, darkSurface: string | undefined, t: MediaTranslator): string {
  const cls = `s-${style.id}`;
  const say = (key: Parameters<MediaTranslator>[0]) => escapeHtml(t(key));
  const withLink = (link: string) => say('media.styles.sample.text_with_link').replace('{link}', link);
  switch (style.role) {
    case 'body': return `<p>${say('media.styles.sample.body')}</p>`;
    case 'link': return `<p>${withLink(`<a href="#">${say('media.styles.sample.link')}</a>`)}</p>`;
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': return `<${style.role}>${say('media.styles.sample.heading')}</${style.role}><p>${say('media.styles.sample.after_heading')}</p>`;
  }
  const target = style.targets[0] ?? 'text';
  if (target === 'heading') return `<h2 class="${cls}">${say('media.styles.sample.heading_style')}</h2>`;
  if (target === 'list') return `<ul class="${cls}"><li>${say('media.styles.sample.first_item')}</li><li>${say('media.styles.sample.second_item')}</li></ul>`;
  if (target === 'button') return `<p><a class="${cls}" href="#">${say('media.styles.sample.button')}</a></p>${darkSurface ? `<div data-surface="dark" style="background:${darkSurface};padding:12px 16px;margin-top:12px"><a class="${cls}" href="#">${say('media.styles.sample.button_dark')}</a></div>` : ''}`;
  if (target === 'link') return `<p>${withLink(`<a class="${cls}" href="#">${say('media.styles.sample.link_style')}</a>`)}</p>`;
  if (target === 'image') return `<p><img class="${cls}" src="${SAMPLE_IMAGE}" alt="${say('media.styles.sample.image_alt')}" width="320" height="160"></p>`;
  if (target === 'container') return `<section class="${cls}"><h2>${say('media.styles.sample.section_heading')}</h2><p>${say('media.styles.sample.section_content')}</p></section>`;
  return `<p class="${cls}">${say('media.styles.sample.text')}</p>`;
}

function emptyStyle(): SiteStyle {
  return { id: '', name: '', targets: ['text'], base: {} };
}

export default function StyleLibrary({ siteId, initialStyles, colors, breakpoints, renderVersion, baseCss, canEdit, blockParts = [], fonts, language, labels }: Props) {
  const t = useMediaWords(labels);
  const fontFiles = useSiteFontFiles(fonts ? siteId : undefined);
  const fontHead = useSandboxFontHead(siteId, fonts, fontFiles);
  const [styles, setStyles] = useState(initialStyles);
  const [selected, setSelected] = useState<string | null>(initialStyles[0]?.id ?? null);
  const [draft, setDraft] = useState<SiteStyle | null>(initialStyles[0] ? structuredClone(initialStyles[0]) : null);
  const [isNew, setIsNew] = useState(false);
  const [tab, setTab] = useState<Tab>('base');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [notes, setNotes] = useState<string[]>([]);

  const select = (style: SiteStyle) => { setSelected(style.id); setDraft(structuredClone(style)); setIsNew(false); setErrors([]); setMessage(''); };
  const startNew = () => { setSelected(null); setDraft(emptyStyle()); setIsNew(true); setTab('base'); setErrors([]); setMessage(''); };

  const [liveErrors, liveWarnings] = useMemo(() => {
    if (!draft) return [[], []];
    // A style may name a colour of the site's own palette from render version 23.
    const { style, errors: shape } = validateSiteStyle(draft, { colorNames: ownColorNames(colors as unknown as Record<string, unknown>, renderVersion) });
    if (!style) return [shape, []];
    const report = styleContrastReport(style, colors, { renderVersion });
    return [[...draftPartErrors(style, styles, blockParts, isNew, t), ...report.errors], [...report.warnings, ...buttonSurfaceWarnings(style, colors, renderVersion)]];
  }, [draft, colors, renderVersion, styles, blockParts, isNew, t]);

  const previewDoc = useMemo(() => {
    if (!draft?.id) return '';
    const css = siteStylesCss([draft], { breakpoints, colors, renderVersion });
    const dark = renderVersion >= BUTTON_SURFACE_COLORS_RENDER_VERSION && isButtonStyle(draft) ? darkPreviewSurface(colors, renderVersion) : undefined;
    return `<!doctype html><html><head><meta name="viewport" content="width=device-width">${fontHead}<style>${baseCss}</style><style>${css}</style><style>body{margin:0;padding:16px}</style></head><body><main class="page-content">${sampleMarkup(draft, dark, t)}</main></body></html>`;
  }, [draft, baseCss, breakpoints, colors, renderVersion, fontHead, t]);

  const previewWidth = tab === 'base' ? 390 : breakpointPreviewWidth(tab, breakpoints);
  const props: StyleProps = draft ? (tab === 'base' ? draft.base : draft.at?.[tab] ?? {}) : {};
  const inherited: StyleProps = draft ? STYLE_BREAKPOINTS.slice(0, tab === 'base' ? 0 : STYLE_BREAKPOINTS.indexOf(tab))
    .reduce((acc, bp) => ({ ...acc, ...(draft.at?.[bp] ?? {}) }), { ...draft.base }) : {};

  function setProp<K extends keyof StyleProps>(key: K, value: StyleProps[K] | undefined) {
    if (!draft) return;
    const next = structuredClone(draft);
    const layer: StyleProps = tab === 'base' ? next.base : (next.at ??= {})[tab] ??= {};
    if (value === undefined || value === '' as never) delete layer[key]; else layer[key] = value;
    if (tab !== 'base' && next.at && !Object.keys(next.at[tab] ?? {}).length) delete next.at[tab];
    setDraft(next);
  }

  async function save() {
    if (!draft) return;
    setBusy(true); setErrors([]); setNotes([]); setMessage('');
    const body = JSON.parse(JSON.stringify({ ...draft, updated_at: undefined }));
    const response = await fetch(isNew ? `/api/sites/${siteId}/styles` : `/api/sites/${siteId}/styles/${encodeURIComponent(draft.id)}`, {
      method: isNew ? 'POST' : 'PATCH',
      headers: { 'content-type': 'application/json' },
      // PATCH merges per property; send explicit nulls for removed ones.
      body: JSON.stringify(isNew ? body : withRemovals(styles.find(s => s.id === draft.id), body)),
    });
    const result = await response.json().catch(() => ({}));
    setBusy(false);
    if (!response.ok) { setErrors(result.errors ?? [result.error ?? t('media.styles.save_failed')]); return; }
    const saved = result.style as SiteStyle;
    setStyles(current => isNew ? [...current, saved] : current.map(s => s.id === saved.id ? saved : s));
    setSelected(saved.id); setDraft(structuredClone(saved)); setIsNew(false);
    setMessage(t('media.styles.saved'));
    setNotes(result.warnings ?? []);
    announceSaved();
  }

  async function remove() {
    if (!draft || isNew || !await confirmInPage(dangerConfirmation(t('media.styles.delete_title', { name: draft.name }), t('media.styles.delete_body'), t('media.styles.delete_confirm')))) return;
    setBusy(true);
    const response = await fetch(`/api/sites/${siteId}/styles/${encodeURIComponent(draft.id)}`, { method: 'DELETE' });
    setBusy(false);
    if (!response.ok) { setErrors([t('media.styles.delete_failed')]); return; }
    announceSaved({ action: 'deleted' });
    const rest = styles.filter(s => s.id !== draft.id);
    setStyles(rest);
    rest[0] ? select(rest[0]) : (setDraft(null), setSelected(null));
  }

  async function addStandard() {
    setBusy(true); setErrors([]); setNotes([]);
    const response = await fetch(`/api/sites/${siteId}/styles/standard`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const result = await response.json().catch(() => ({}));
    setBusy(false);
    if (!response.ok) { setErrors(result.errors ?? [result.error ?? t('media.styles.standard_failed')]); return; }
    setStyles(result.styles);
    if (result.added.length) announceSaved();
    if (!draft && result.styles[0]) select(result.styles[0]);
    const adjusted = result.adjusted?.length ? ` ${t('media.styles.standard_adjusted', { count: result.adjusted.length })}` : '';
    setMessage((result.added.length ? t('media.styles.standard_added', { count: result.added.length }) : t('media.styles.standard_all_here')) + adjusted);
    setNotes(result.warnings ?? []);
  }

  const groups: [string, SiteStyle[]][] = [
    [t('media.styles.group.site_wide'), styles.filter(isElementRole)],
    [t('media.styles.group.per_block'), styles.filter(s => !isElementRole(s))],
  ];

  return (
    <div className="stack" style={{ gap: '1rem' }}>
    {errors.length > 0 && <ul role="alert" className="card" style={{ margin: 0, paddingLeft: '2rem', color: 'var(--color-danger)' }}>{errors.map(e => <li key={e}>{e}</li>)}</ul>}
    {/* One live region: the result and its notes are announced together. */}
    {(message || notes.length > 0) && <div role="status" className="stack" style={{ gap: '0.5rem' }}>
      {message && <p className="card" style={{ margin: 0, color: 'var(--color-success)' }}>{message}</p>}
      {notes.length > 0 && <ul className="card" style={{ margin: 0, paddingLeft: '2rem' }}>{notes.map(note => <li key={note}>{note}</li>)}</ul>}
    </div>}
    <style>{`.style-library{display:grid;grid-template-columns:minmax(220px,280px) minmax(0,1fr);gap:1.5rem;align-items:start}@media (max-width:900px){.style-library{grid-template-columns:minmax(0,1fr)}}`}</style>
    <div className="style-library">
      <aside className="card stack" style={{ gap: '.75rem' }}>
        {canEdit && <div className="row" style={{ gap: '.5rem', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn--sm" onClick={startNew}>{t('media.styles.new')}</button>
          <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={addStandard}>{t('media.styles.add_standard')}</button>
        </div>}
        {groups.map(([title, items]) => (
          <div key={title} className="stack" style={{ gap: '.25rem' }}>
            <p className="muted text-sm" style={{ margin: 0 }}>{title}</p>
            {!items.length && <p className="text-sm" style={{ margin: 0 }}>{t('media.styles.none_yet')}</p>}
            {items.map(style => (
              <button key={style.id} type="button" onClick={() => select(style)} aria-current={selected === style.id || undefined}
                style={{ display: 'block', width: '100%', textAlign: 'left', padding: '.4rem .5rem', borderRadius: 6, border: '1px solid var(--color-border)', background: selected === style.id ? 'var(--color-bg)' : 'var(--color-surface)', cursor: 'pointer', color: 'var(--color-text)' }}>
                <strong style={{ display: 'block', fontSize: '.875rem' }}>{style.name}</strong>
                <span className="muted text-sm">{style.role ? t('media.styles.standard_role', { role: style.role }) : style.targets.map(target => targetLabel(target, t)).join(', ')}</span>
              </button>
            ))}
          </div>
        ))}
      </aside>

      {draft ? (
        <section className="card stack">
          <div className="row" style={{ gap: '1rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div className="field" style={{ flex: '1 1 200px' }}>
              <label htmlFor="style-name">{t('media.styles.name')}</label>
              <input id="style-name" value={draft.name} disabled={!canEdit} onChange={e => setDraft({ ...draft, name: e.target.value, ...(isNew ? { id: slugify(e.target.value) } : {}) })} />
            </div>
            <div className="field" style={{ flex: '0 1 200px' }}>
              <label htmlFor="style-id">{t('media.styles.class')}</label>
              <input id="style-id" value={draft.id} disabled={!isNew || !canEdit} onChange={e => setDraft({ ...draft, id: e.target.value })} style={{ fontFamily: 'var(--font-mono)' }} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="style-description">{t('media.styles.when_to_use')}</label>
            <input id="style-description" value={draft.description ?? ''} disabled={!canEdit} onChange={e => setDraft({ ...draft, description: e.target.value || undefined })} />
          </div>
          {!isElementRole(draft) && (
            <fieldset className="row" style={{ gap: '1rem', flexWrap: 'wrap', border: 0, padding: 0 }}>
              <legend className="text-sm" style={{ fontWeight: 500, marginBottom: '.25rem' }}>{t('media.styles.can_be_chosen_for')}</legend>
              {STYLE_TARGETS.map(target => (
                <label key={target} className="text-sm" style={{ display: 'flex', gap: '.35rem', alignItems: 'center' }}>
                  <input type="checkbox" disabled={!canEdit} checked={draft.targets.includes(target)} onChange={e => setDraft({ ...draft, targets: e.target.checked ? [...draft.targets, target] : draft.targets.filter(other => other !== target) })} />
                  {targetLabel(target, t)}
                </label>
              ))}
            </fieldset>
          )}

          {!isElementRole(draft) && (
            <PartsPicker t={t} draft={draft} styles={styles} choices={blockParts} disabled={!canEdit} onChange={parts => setDraft({ ...draft, parts })} />
          )}

          <div role="tablist" aria-label={t('media.styles.screen_size')} className="row" style={{ gap: '.25rem', flexWrap: 'wrap' }}>
            {(['base', ...STYLE_BREAKPOINTS] as Tab[]).map(key => (
              <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
                className={tab === key ? 'btn btn--sm' : 'btn btn--secondary btn--sm'}>
                {t(`media.styles.screen.${key}`)}{key !== 'base' && draft.at?.[key] ? ' •' : ''}
              </button>
            ))}
          </div>
          <p className="muted text-sm" style={{ margin: 0 }}>
            {tab === 'base' ? t('media.styles.base_help') : t('media.styles.override_help', { width: breakpoints[tab] })}
          </p>

          <PropsEditor t={t} props={props} inherited={inherited} disabled={!canEdit} onChange={setProp} fontContext={{ siteId, fonts, language, renderVersion, files: fontFiles }} />

          {isButtonStyle(draft) && (
            <DarkSurfaceFields t={t} draft={draft} colors={colors} renderVersion={renderVersion} disabled={!canEdit} onChange={on_dark => setDraft({ ...draft, on_dark })} />
          )}

          {liveErrors.length > 0 && <ul role="alert" style={{ margin: 0, color: 'var(--color-danger)' }}>{liveErrors.map(e => <li key={e}>{e}</li>)}</ul>}
          {liveWarnings.length > 0 && <ul role="status" style={{ margin: 0 }}>{liveWarnings.map(w => <li key={w}>{w}</li>)}</ul>}

          <div>
            <p className="muted text-sm" style={{ margin: '0 0 .25rem' }}>{t('media.styles.preview_at', { width: previewWidth })}</p>
            <div style={{ overflowX: 'auto', border: '1px solid var(--color-border)', borderRadius: 8, background: '#fff' }}>
              {/* A new frame for each document, so edits add no steps to the browser history. */}
              {previewDoc && <iframe key={previewDoc} title={t('media.styles.preview_title')} sandbox="" srcDoc={previewDoc} style={{ width: previewWidth, height: 220, border: 0, display: 'block' }} />}
            </div>
          </div>

          <details>
            <summary className="text-sm">{t('media.styles.advanced_css')}</summary>
            <p className="muted text-sm">{withNodes(t('media.styles.advanced_help'), { selector: <code key="selector">&amp;</code>, example: <code key="example">&amp;::before {'{'} content: "—" {'}'}</code> })}</p>
            <textarea rows={5} value={draft.css ?? ''} disabled={!canEdit} onChange={e => setDraft({ ...draft, css: e.target.value || undefined })} style={{ width: '100%', fontFamily: 'var(--font-mono)' }} />
          </details>

          {canEdit && <div className="row" style={{ gap: '.5rem' }}>
            <button type="button" className="btn" disabled={busy || liveErrors.length > 0 || !draft.id || !draft.name.trim()} onClick={save}>{isNew ? t('media.styles.create') : t('media.styles.save')}</button>
            {!isNew && <button type="button" className="btn btn--danger" disabled={busy} onClick={remove}>{t('media.delete')}</button>}
          </div>}
        </section>
      ) : (
        <section className="card"><p style={{ margin: 0 }}>{t('media.styles.choose_or_create')}</p></section>
      )}
    </div>
    </div>
  );
}

/** For PATCH: explicit nulls for properties and breakpoints that were removed. */
function withRemovals(before: SiteStyle | undefined, after: SiteStyle): Record<string, unknown> {
  const layer = (old: StyleProps | undefined, next: StyleProps | undefined) => ({
    ...Object.fromEntries(Object.keys(old ?? {}).filter(k => !(k in (next ?? {}))).map(k => [k, null])),
    ...(next ?? {}),
  });
  const at: Record<string, unknown> = {};
  for (const bp of STYLE_BREAKPOINTS) {
    if (after.at?.[bp]) at[bp] = layer(before?.at?.[bp], after.at[bp]);
    else if (before?.at?.[bp]) at[bp] = null;
  }
  return {
    name: after.name, targets: after.targets, description: after.description ?? null, css: after.css ?? null,
    base: layer(before?.base, after.base), at, hover: after.hover ?? null, visited: after.visited ?? null, parts: after.parts ?? null,
    on_dark: after.on_dark ? layer(before?.on_dark as StyleProps | undefined, after.on_dark as StyleProps) : null,
  };
}

/** The style's `on_dark` after setting one colour; undefined when none is left. */
export function setSurfaceColor(set: StyleSurfaceColors | undefined, key: keyof StyleSurfaceColors, value: string | undefined): StyleSurfaceColors | undefined {
  const next: StyleSurfaceColors = { ...set };
  if (value === undefined || value === '') delete next[key]; else next[key] = value;
  return Object.keys(next).length ? next : undefined;
}

const SURFACE_FIELDS: Array<keyof StyleSurfaceColors> = ['background', 'color', 'hover_background', 'hover_color'];

/**
 * A button style's colours on dark surfaces (render version 37). An empty
 * field uses the derived colour, shown as its placeholder; derived colours
 * always reach 4.5:1.
 */
function DarkSurfaceFields({ draft, colors, renderVersion, disabled, onChange, t }: {
  draft: SiteStyle; colors: SiteColors; renderVersion: number; disabled: boolean; t: MediaTranslator;
  onChange: (value: StyleSurfaceColors | undefined) => void;
}) {
  const derived = buttonSurfaceColors({ ...draft, on_dark: undefined }, colors, renderVersion);
  return (
    <fieldset className="stack" style={{ gap: '.5rem', border: 0, padding: 0, margin: 0 }} aria-describedby="style-on-dark-help">
      <legend className="text-sm" style={{ fontWeight: 500, marginBottom: '.25rem' }}>{t('media.styles.on_dark.legend')}</legend>
      <p id="style-on-dark-help" className="muted text-sm" style={{ margin: 0 }}>
        {t('media.styles.on_dark.help')}
        {renderVersion < BUTTON_SURFACE_COLORS_RENDER_VERSION && ` ${t('media.styles.on_dark.version_note', { from: BUTTON_SURFACE_COLORS_RENDER_VERSION, current: renderVersion })}`}
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: '.75rem' }}>
        {SURFACE_FIELDS.map(key => (
          <ColorField t={t} key={key} label={t(`media.styles.on_dark.${key}`)} value={draft.on_dark?.[key]} emptyLabel={derived ? t('media.styles.automatic_value', { value: colorValue(String(derived[key]), t) }) : t('media.fonts.automatic')} disabled={disabled}
            onChange={value => onChange(setSurfaceColor(draft.on_dark, key, value))} />
        ))}
      </div>
    </fieldset>
  );
}

interface FontContext { siteId: string; fonts?: SiteFonts; language?: string; renderVersion: number; files: SiteFontFile[] | null }

const STYLE_FONT_OPTIONS = ['heading', 'body', 'display', 'accent', 'mono', 'inherit'];

/** The style's font choice, each role labelled with the site's family, and a sample in the chosen role's font. */
function FontRoleField({ value, inherited, disabled, onChange, context, t }: {
  value?: StyleProps['font']; inherited?: StyleProps['font']; disabled: boolean; onChange: (value: StyleProps['font'] | undefined) => void; context?: FontContext; t: MediaTranslator;
}) {
  const choices = fontRoleChoices(STYLE_FONT_OPTIONS, context?.fonts, context?.renderVersion ?? null, value, t);
  const role = value ?? inherited;
  const families = context?.fonts ? effectiveRoleFamilies(context.fonts, context.renderVersion) : null;
  const family = role && role !== 'inherit' && families ? families[role] : undefined;
  useEffect(() => {
    if (context) loadFontPreview(family, { siteId: context.siteId, uploads: context.files, services: context.fonts?.services });
  }, [context, family]);
  const inheritedLabel = inherited ? choices.find(choice => choice.value === inherited)?.label ?? inherited : null;
  return (
    <div className="field">
      <label>{t('media.styles.prop.font')}</label>
      <select aria-label={t('media.styles.prop.font')} value={value ?? ''} disabled={disabled} onChange={e => onChange((e.target.value || undefined) as StyleProps['font'])}>
        <option value="">{inheritedLabel ? t('media.styles.inherit_value', { value: inheritedLabel }) : t('media.fonts.default')}</option>
        {choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
      </select>
      {family && (
        <span className="text-sm" style={{ fontFamily: role === 'mono' ? `${previewFontStack(family)}, ui-monospace, monospace` : previewFontStack(family, describeFontValue(family, context?.files, context?.fonts?.services).category), overflowWrap: 'anywhere' }}>
          {fontSampleText(context?.language).heading}
        </span>
      )}
    </div>
  );
}

function PropsEditor({ props, inherited, disabled, onChange, fontContext, t }: {
  props: StyleProps; inherited: StyleProps; disabled: boolean; t: MediaTranslator;
  onChange: <K extends keyof StyleProps>(key: K, value: StyleProps[K] | undefined) => void;
  fontContext?: FontContext;
}) {
  const eg = (example: string) => t('media.styles.eg', { example });
  const text = (key: 'size' | 'line_height' | 'letter_spacing' | 'space_before' | 'space_after' | 'padding' | 'max_width' | 'radius' | 'gap', label: string, hint: string) => (
    <div className="field">
      <label>{label}</label>
      <input aria-label={label} value={(props[key] as string) ?? ''} placeholder={(inherited[key] as string) ?? hint} disabled={disabled} onChange={e => onChange(key, e.target.value || undefined)} />
    </div>
  );
  const select = <K extends 'transform' | 'align' | 'decoration' | 'shadow'>(key: K, label: string, options: string[]) => (
    <div className="field">
      <label>{label}</label>
      <select aria-label={label} value={(props[key] as string) ?? ''} disabled={disabled} onChange={e => onChange(key, (e.target.value || undefined) as StyleProps[K])}>
        <option value="">{inherited[key] ? t('media.styles.inherit_value', { value: optionName(String(inherited[key]), t) }) : t('media.fonts.default')}</option>
        {options.map(o => <option key={o} value={o}>{optionName(o, t)}</option>)}
      </select>
    </div>
  );
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: '.75rem' }}>
      <FontRoleField t={t} value={props.font} inherited={inherited.font} disabled={disabled} onChange={value => onChange('font', value)} context={fontContext} />
      {text('size', t('media.styles.prop.size'), eg('1.125rem'))}
      <div className="field">
        <label>{t('media.fonts.weight')}</label>
        <select aria-label={t('media.fonts.weight')} value={props.weight ?? ''} disabled={disabled} onChange={e => onChange('weight', e.target.value ? Number(e.target.value) : undefined)}>
          <option value="">{inherited.weight ? t('media.styles.inherit_value', { value: inherited.weight }) : t('media.fonts.default')}</option>
          {[300, 400, 500, 600, 700, 800, 900].map(w => <option key={w} value={w}>{w}</option>)}
        </select>
      </div>
      {text('line_height', t('media.styles.prop.line_height'), eg('1.5'))}
      {text('letter_spacing', t('media.styles.prop.letter_spacing'), eg('0.08em'))}
      {select('transform', t('media.styles.prop.case'), ['none', 'uppercase', 'lowercase', 'capitalize'])}
      <ColorField t={t} label={t('media.styles.prop.text_colour')} value={props.color} inherited={inherited.color} disabled={disabled} onChange={v => onChange('color', v)} />
      <ColorField t={t} label={t('media.styles.prop.background')} value={props.background} inherited={inherited.background} disabled={disabled} onChange={v => onChange('background', v)} />
      {select('align', t('media.styles.prop.alignment'), ['left', 'center', 'right', 'start', 'end', 'justify'])}
      {select('decoration', t('media.styles.prop.underline'), ['none', 'underline'])}
      {text('space_before', t('media.styles.prop.space_before'), eg('1rem'))}
      {text('space_after', t('media.styles.prop.space_after'), eg('0.75rem'))}
      {text('padding', t('media.styles.prop.padding'), eg('1rem 1.5rem'))}
      {text('max_width', t('media.styles.prop.max_width'), eg('40rem'))}
      {text('radius', t('media.styles.prop.radius'), eg('0.5rem'))}
      <BorderFields t={t} value={props.border} inherited={inherited.border} disabled={disabled} onChange={value => onChange('border', value)} />
      {text('gap', t('media.styles.prop.gap'), t('media.styles.eg_or', { first: '1rem', second: '1rem 2rem' }))}
      {select('shadow', t('media.styles.prop.shadow'), Object.keys(STYLE_SHADOWS) as StyleShadow[])}
      <div className="field">
        <label>{t('media.styles.prop.opacity')}</label>
        <input aria-label={t('media.styles.prop.opacity')} type="number" min={0} max={1} step={0.05} value={props.opacity ?? ''} placeholder={inherited.opacity !== undefined ? String(inherited.opacity) : t('media.styles.prop.opacity_hint')} disabled={disabled}
          onChange={e => onChange('opacity', e.target.value === '' ? undefined : Number(e.target.value))} />
      </div>
      <div className="field">
        <label>{t('media.fonts.italic')}</label>
        <select aria-label={t('media.fonts.italic')} value={props.italic === undefined ? '' : String(props.italic)} disabled={disabled} onChange={e => onChange('italic', e.target.value === '' ? undefined : e.target.value === 'true')}>
          <option value="">{t('media.fonts.default')}</option><option value="true">{t('media.fonts.italic')}</option><option value="false">{t('media.fonts.upright')}</option>
        </select>
      </div>
    </div>
  );
}

/** One border property changed; no property left means no border. */
export function setBorderPart<K extends keyof StyleBorder>(border: StyleBorder | undefined, key: K, next: StyleBorder[K] | undefined): StyleBorder | undefined {
  const out: StyleBorder = { ...border, [key]: next };
  if (next === undefined || next === '') delete out[key];
  return Object.keys(out).length ? out : undefined;
}

/**
 * A style's border: width, line, colour and sides. Any one of them sets the
 * border (the others default to 1px, solid, the text colour, all sides);
 * clearing all four removes it. A transparent border keeps a button's size
 * the same as one with a visible border.
 */
function BorderFields({ value, inherited, disabled, onChange, t }: {
  value?: StyleBorder; inherited?: StyleBorder; disabled: boolean; t: MediaTranslator;
  onChange: (value: StyleBorder | undefined) => void;
}) {
  const set = <K extends keyof StyleBorder>(key: K, next: StyleBorder[K] | undefined) => onChange(setBorderPart(value, key, next));
  const inheritedText = (key: keyof StyleBorder) => inherited?.[key] ? t('media.styles.inherit_value', { value: optionName(String(inherited[key]), t) }) : t('media.fonts.default');
  return <>
    <div className="field">
      <label>{t('media.styles.prop.border_width')}</label>
      <input aria-label={t('media.styles.prop.border_width')} value={value?.width ?? ''} placeholder={inherited?.width ?? t('media.styles.eg', { example: '1px' })} disabled={disabled} onChange={e => set('width', e.target.value || undefined)} />
    </div>
    <div className="field">
      <label>{t('media.styles.prop.border_line')}</label>
      <select aria-label={t('media.styles.prop.border_line')} value={value?.style ?? ''} disabled={disabled} onChange={e => set('style', (e.target.value || undefined) as StyleBorder['style'])}>
        <option value="">{inheritedText('style')}</option>
        {(['solid', 'dashed', 'dotted', 'none'] as const).map(o => <option key={o} value={o}>{optionName(o, t)}</option>)}
      </select>
    </div>
    <ColorField t={t} label={t('media.styles.prop.border_colour')} value={value?.color} inherited={inherited?.color} disabled={disabled} onChange={v => set('color', v)} />
    <div className="field">
      <label>{t('media.styles.prop.border_sides')}</label>
      <select aria-label={t('media.styles.prop.border_sides')} value={value?.sides ?? ''} disabled={disabled} onChange={e => set('sides', (e.target.value || undefined) as StyleBorder['sides'])}>
        <option value="">{inheritedText('sides')}</option>
        {(['all', 'top', 'right', 'bottom', 'left', 'block', 'inline'] as const).map(o => <option key={o} value={o}>{optionName(o, t)}</option>)}
      </select>
    </div>
  </>;
}

/** The theme colours' names (shared COLOR_TOKENS) in the person's language; a token without words reads as written. */
const COLOR_KEYS: Readonly<Record<string, MediaKey>> = {
  primary: 'media.styles.color.primary', secondary: 'media.styles.color.secondary', accent: 'media.styles.color.accent', background: 'media.styles.color.background',
  surface: 'media.styles.color.surface', surface_hover: 'media.styles.color.surface_hover', text: 'media.styles.color.text', text_light: 'media.styles.color.text_light',
  on_primary: 'media.styles.color.on_primary', on_secondary: 'media.styles.color.on_secondary', on_accent: 'media.styles.color.on_accent',
};
export const colorName = (token: string, t: MediaTranslator): string => Object.hasOwn(COLOR_KEYS, token) ? t(COLOR_KEYS[token]!) : token.replace('_', ' ');
/** A colour as a value inside a sentence ("Inherits (…)"): English keeps the token as written, as before; a hex colour reads as it is. */
export const colorValue = (value: string, t: MediaTranslator): string => {
  if (!Object.hasOwn(COLOR_KEYS, value)) return value;
  const name = colorName(value, t);
  return name === englishMediaWords(COLOR_KEYS[value]!) ? value : name;
};

/** The CSS keywords a style chooses between (case, alignment, underline, shadow) in the person's language; English shows the keyword. */
const OPTION_KEYS: Readonly<Record<string, MediaKey>> = {
  none: 'media.styles.option.none', uppercase: 'media.styles.option.uppercase', lowercase: 'media.styles.option.lowercase', capitalize: 'media.styles.option.capitalize',
  left: 'media.styles.option.left', center: 'media.styles.option.center', right: 'media.styles.option.right', start: 'media.styles.option.start', end: 'media.styles.option.end',
  justify: 'media.styles.option.justify', underline: 'media.styles.option.underline', solid: 'media.styles.option.solid', dashed: 'media.styles.option.dashed', dotted: 'media.styles.option.dotted', sm: 'media.styles.option.sm', md: 'media.styles.option.md', lg: 'media.styles.option.lg',
  all: 'media.styles.option.all', top: 'media.styles.option.top', bottom: 'media.styles.option.bottom', block: 'media.styles.option.block', inline: 'media.styles.option.inline',
};
export const optionName = (value: string, t: MediaTranslator): string => Object.hasOwn(OPTION_KEYS, value) ? t(OPTION_KEYS[value]!) : value;

function ColorField({ label, value, inherited, emptyLabel, disabled, onChange, t }: { t: MediaTranslator; label: string; value?: string; inherited?: string; emptyLabel?: string; disabled: boolean; onChange: (v: string | undefined) => void }) {
  const isToken = !value || (COLOR_TOKENS as readonly string[]).includes(value);
  return (
    <div className="field">
      <label>{label}</label>
      <select aria-label={label} value={isToken ? value ?? '' : 'custom'} disabled={disabled} onChange={e => onChange(e.target.value === 'custom' ? '#000000' : e.target.value || undefined)}>
        <option value="">{emptyLabel ?? (inherited ? t('media.styles.inherit_value', { value: colorValue(inherited, t) }) : t('media.fonts.default'))}</option>
        {COLOR_TOKENS.map(token => <option key={token} value={token}>{colorName(token, t)}</option>)}
        <option value="custom">{t('media.styles.custom')}</option>
      </select>
      {!isToken && <input value={value} disabled={disabled} onChange={e => onChange(e.target.value)} aria-label={t('media.styles.value_of', { label })} style={{ marginTop: '.25rem', fontFamily: 'var(--font-mono)' }} />}
    </div>
  );
}

/**
 * Block parts the style applies to on every block of that type, grouped by
 * block. Only parts of a kind the style targets are offered; a stored part
 * that no longer fits stays listed so it can be unchecked.
 */
function PartsPicker({ draft, styles, choices, disabled, onChange, t }: {
  draft: SiteStyle; styles: readonly SiteStyle[]; choices: readonly BlockPartChoice[]; disabled: boolean; t: MediaTranslator;
  onChange: (parts: string[] | undefined) => void;
}) {
  const selected = draft.parts ?? [];
  const fitting = choices.filter(choice => draft.targets.includes(choice.target) || selected.includes(choice.ref));
  const known = new Set(choices.map(choice => choice.ref));
  const unknown = selected.filter(ref => !known.has(ref));
  const groups = new Map<string, BlockPartChoice[]>();
  for (const choice of fitting) {
    const typeId = choice.ref.slice(0, choice.ref.lastIndexOf('.'));
    groups.set(typeId, [...(groups.get(typeId) ?? []), choice]);
  }
  const owners = new Map<string, string>();
  for (const style of styles) if (style.id !== draft.id) for (const ref of style.parts ?? []) owners.set(ref, style.name);
  const checkbox = (ref: string, label: React.ReactNode) => (
    <label key={ref} className="text-sm" style={{ display: 'flex', gap: '.35rem', alignItems: 'center', minHeight: 32 }}>
      <input type="checkbox" disabled={disabled} checked={selected.includes(ref)} onChange={e => onChange(togglePart(draft.parts, ref, e.target.checked))} />
      {label}
    </label>
  );
  return (
    <fieldset className="stack" style={{ gap: '.5rem', border: 0, padding: 0, margin: 0 }} aria-describedby="style-parts-help">
      <legend className="text-sm" style={{ fontWeight: 500, marginBottom: '.25rem' }}>{t('media.styles.parts.legend')}</legend>
      <p id="style-parts-help" className="muted text-sm" style={{ margin: 0 }}>
        {t('media.styles.parts.help')}
      </p>
      {!groups.size && !unknown.length && <p className="text-sm" style={{ margin: 0 }}>
        {draft.targets.length ? t('media.styles.parts.none_for', { targets: draft.targets.map(target => inSentence(targetLabel(target, t), t)).join(', ') }) : t('media.styles.parts.choose_first')}
      </p>}
      {(groups.size > 0 || unknown.length > 0) && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '.5rem 1rem' }}>
        {[...groups].map(([typeId, items]) => (
          <fieldset key={typeId} style={{ border: '1px solid var(--color-border)', borderRadius: 6, padding: '.35rem .6rem', margin: 0, minWidth: 0 }}>
            <legend className="text-sm" style={{ fontWeight: 500, padding: '0 .25rem' }}>{items[0]!.blockLabel}</legend>
            {items.map(choice => checkbox(choice.ref, <span>
              {choice.partLabel}
              {!draft.targets.includes(choice.target) && <span style={{ color: 'var(--color-danger)' }}> {t('media.styles.parts.takes', { kind: inSentence(targetLabel(choice.target, t), t) })}</span>}
              {owners.has(choice.ref) && <span className="muted"> · {t('media.styles.parts.site_wide', { name: owners.get(choice.ref) ?? '' })}</span>}
            </span>))}
          </fieldset>
        ))}
        {unknown.length > 0 && (
          <fieldset style={{ border: '1px solid var(--color-border)', borderRadius: 6, padding: '.35rem .6rem', margin: 0, minWidth: 0 }}>
            <legend className="text-sm" style={{ fontWeight: 500, padding: '0 .25rem' }}>{t('media.styles.parts.not_on_site')}</legend>
            {unknown.map(ref => checkbox(ref, <span style={{ fontFamily: 'var(--font-mono)' }}>{ref}</span>))}
          </fieldset>
        )}
      </div>}
    </fieldset>
  );
}
