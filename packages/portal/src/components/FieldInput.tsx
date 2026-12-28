import { useContext, useEffect, useId, useState, type ReactNode } from 'react';
import type { BlockPart, BlockType, Breakpoint, FieldDefinition, ImageGuide, InterfaceLanguage, ResponsiveBreakpoints, SiteStyle } from '@typeroll/shared';
import {
  COLOR_TOKENS, TOKEN_SCALES, tokenScale, scaleValue, validColor, ownColorNames, BREAKPOINTS_ABOVE_MOBILE, blockPartRef, instanceStyleParts, partStylesNeedRenderVersion, PART_SCOPE_ROOTS_RENDER_VERSION, resolveBreakpointWidths, responsiveBreakpointsError, styleFitsPart, stylesForTarget,
} from '@typeroll/shared';
import { Monitor } from 'lucide-react';
import RichTextInput from './RichTextInput';
import ContentReferenceInput from './ContentReferenceInput';
import ArrayFieldInput from './ArrayFieldInput';
import IconPicker from './IconPicker';
import LinkFieldInput from './LinkFieldInput';
import MediaPicker from './MediaPicker';
import LogoAnimationNote from './LogoAnimationNote';
import ImageCropPanel, { type BlockFocal } from './ImageCropPanel';
import { loadInternalPages, type InternalPageOption } from './internal-pages';
import { EmbedConsentBannerNote, EmbedIframeHostNote } from './EmbedFieldNotes';
import FormPicker, { useSiteForms } from './FormPicker';
import { CategoryFieldPicker, ContentTypesChecklist } from './ListSourcePickers';

import { EditedBlockDataContext, EditedBlockTypeContext, GlobalBlocksContext, RenderVersionContext, SiteColorsContext, SiteFontsContext, SiteStylesContext } from './editor-context';
import { fontRoleChoices, isFontRoleField } from './font-picker-model';
import { useMediaWords } from './use-media-words';
import { englishContent, useContentLanguage, useContentT, type ContentKey, type ContentT } from './content-i18n';
import englishMessages from '../i18n/catalogs/en/content.json' with { type: 'json' };
import { slotted } from './field-text';
export { EditedBlockDataContext, EditedBlockTypeContext, fieldAvailable, GlobalBlocksContext, RenderVersionContext, SiteColorsContext, SiteFontsContext, SiteStylesContext } from './editor-context';

export default function FieldInput({
  siteId, field, value, onChange, responsive, activeBp, hasOwn, triState = false, siteWidths, imageGuide, imageControls, blockFocal,
}: {
  /** Where the site shows this image field and how it is cropped there. */
  imageGuide?: ImageGuide | null;
  /** The block's shape and fit settings for this picture, shown beside it. */
  imageControls?: ReactNode;
  /** The block's own focal point for this picture. */
  blockFocal?: BlockFocal;
  siteId?: string;
  siteWidths?: ResponsiveBreakpoints | null;
  field: FieldDefinition;
  value: unknown;
  onChange: (v: unknown) => void;
  responsive?: boolean;
  activeBp?: Breakpoint;
  hasOwn?: boolean;
  triState?: boolean;
}) {
  const t = useContentT();
  // The font roles' names are the media area's words (the Fonts page shows the same ones).
  const fontWords = useMediaWords();
  const fieldId = useId();
  const helpId = `${fieldId}-help`;
  // Help text sits between the label and the control and describes the control.
  const help = field.help ? <p id={helpId} className="field-help" style={fieldHelp}>{field.help}</p> : null;
  const describedBy = field.help ? helpId : undefined;
  const labelOnly = (
    <label htmlFor={fieldId} style={fieldLabel}>
      {field.label}{field.required && <span aria-hidden="true"> *</span>}{!field.required && field.recommended && <span> {t('content.fields.input.recommended')}</span>}
      {responsive && activeBp && (
        <ResponsiveBadge activeBp={activeBp} hasOwn={!!hasOwn} onReset={() => onChange('')} />
      )}
    </label>
  );
  const label = <>{labelOnly}{help}</>;
  const v = (value ?? '') as string;
  const siteStyles = useContext(SiteStylesContext);
  const globalBlocks = useContext(GlobalBlocksContext);
  const editedType = useContext(EditedBlockTypeContext);
  const renderVersion = useContext(RenderVersionContext);
  const siteFonts = useContext(SiteFontsContext);
  // App contract variant: a select of the app's variants, typed by hand when the app does not answer.
  const animatesLogo = editedType?.id === 'template/site_logo' && field.name === 'hover_animation';
  if (field.extension_variants && siteId && editedType?.extension) {
    return <div style={fieldGroup}>{label}<VariantInput id={fieldId} siteId={siteId} installationId={editedType.extension.installation_id}
      componentId={editedType.extension.component_id} value={v} onChange={onChange} describedBy={describedBy} /></div>;
  }
  // One of the site's forms, chosen by name; the stored value is the form's id.
  if (field.options_source === 'forms' && siteId) {
    return <div style={fieldGroup}>{label}<FormPicker id={fieldId} siteId={siteId} value={v} onChange={onChange} required={field.required}
      describedBy={describedBy} selectStyle={selectInput} inputStyle={textInput} /></div>;
  }
  // The Form block's own submit label: empty uses the chosen form's button text, shown as the placeholder.
  if (editedType?.id === 'core/form' && field.name === 'submit_label' && siteId) {
    return <div style={fieldGroup}>{label}<FormSubmitLabelInput id={fieldId} siteId={siteId} label={field.label} value={v} onChange={onChange} describedBy={describedBy} /></div>;
  }
  // A list's category field and extra content types: chosen by name from the site's content types; ids stay stored.
  if ((editedType?.id === 'core/page_list' || editedType?.id === 'core/repeater') && siteId && (field.name === 'category_field' || field.name === 'content_types')) {
    return <ListSourceInput fieldId={fieldId} siteId={siteId} field={field} value={value} onChange={onChange} label={label} help={help} describedBy={describedBy} />;
  }
  switch (field.type) {
    case 'part_styles':
      // Generated for block types with parts; never a free-text value.
      return <PartStylesInput id={fieldId} siteId={siteId} field={field} value={value} onChange={onChange} help={help} describedBy={describedBy}
        type={editedType} styles={siteStyles ?? []} parts={editedType ? stylableParts(editedType, renderVersion) : []} renderVersion={renderVersion} />;
    case 'global_block': {
      const options = globalBlocks?.blocks ?? [];
      const current = options.find(block => block.id === v);
      return (
        <div style={fieldGroup}>
          {label}
          <select id={fieldId} aria-label={field.label} value={v} onChange={(e) => onChange(e.target.value || undefined)} style={selectInput}>
            <option value="">{t('content.fields.input.global_block.choose')}</option>
            {options.map(block => <option key={block.id} value={block.id}>{block.status === 'draft' ? t('content.fields.input.global_block.draft_option', { name: block.name }) : block.name}</option>)}
            {v && !current && <option value={v}>{t('content.fields.shared.missing', { id: v })}</option>}
          </select>
          {current?.status === 'draft' && <p role="alert" style={{ fontSize: '.8rem', color: '#fcd34d', margin: '.25rem 0 0' }}>{t('content.fields.input.global_block.draft_note')}</p>}
          {v && globalBlocks && <a href={`/app/sites/${globalBlocks.siteId}/partials/${encodeURIComponent(v)}`} target="_blank" rel="noopener" style={{ fontSize: '.8rem', color: '#a5b4fc' }}>{t('content.fields.input.global_block.edit')}</a>}
        </div>
      );
    }
    case 'style': {
      // A quote in running text is an element (Paragraph style: Quote), not a style for the whole Text block.
      const options = stylesForTarget(siteStyles ?? [], field.style_target ?? 'text').filter(style => editedType?.id !== 'core/prose' || style.role !== 'quote' || style.id === v);
      const missing = v && !options.some(style => style.id === v);
      const roleDefault = field.style_default_role ? (siteStyles ?? []).find(style => style.role === field.style_default_role) : undefined;
      return (
        <div style={fieldGroup}>
          {label}
          <select id={fieldId} aria-label={field.label} value={v} onChange={(e) => onChange(e.target.value || undefined)} style={selectInput}>
            <option value="">{roleDefault ? t('content.fields.input.style.site_default_named', { name: roleDefault.name }) : t('content.fields.input.style.default_look')}</option>
            {options.map(style => <option key={style.id} value={style.id}>{style.name}</option>)}
            {missing && <option value={v}>{t('content.fields.input.style.missing', { id: v })}</option>}
          </select>
          {siteId && <a href={`/app/sites/${siteId}/styles`} target="_blank" rel="noopener" style={{ fontSize: '.75rem', color: '#a5b4fc' }}>{t('content.fields.input.style.manage')}</a>}
        </div>
      );
    }
    case 'link':
      return <div style={fieldGroup} role="group" aria-labelledby={`${fieldId}-legend`} aria-describedby={describedBy}>
        <span id={`${fieldId}-legend`} style={fieldLabel}>{field.label}{field.required && <span aria-hidden="true"> *</span>}</span>
        {help}
        <LinkFieldInput id={fieldId} siteId={siteId} label={field.label} value={value} onChange={onChange} />
      </div>;
    case 'icon':
      return <div style={fieldGroup}>{label}<IconPicker id={fieldId} label={field.label} value={typeof value === 'string' ? value : ''} onChange={onChange} /></div>;
    case 'image':
    case 'file':
      if (!siteId) break;
      return <div style={fieldGroup}>{label}<MediaPicker id={fieldId} siteId={siteId} theme="dark" kind={field.type === 'file' ? field.media ?? 'any' : 'image'} uploadNote={!animatesLogo} value={typeof value === 'string' ? value : ''} onChange={onChange} />
        {field.type === 'image' && <ImageCropPanel siteId={siteId} guide={imageGuide} controls={imageControls} block={blockFocal} value={typeof value === 'string' ? value : undefined} />}
        {animatesLogo && typeof value === 'string' && value && <LogoAnimationNote siteId={siteId} value={value} />}</div>;
    case 'page_ref':
    case 'page_ref_list':
    case 'content_type_ref':
      return <div style={fieldGroup}>{label}{siteId
        ? <ContentReferenceInput id={fieldId} siteId={siteId} value={value} onChange={onChange} multiple={field.type === 'page_ref_list'} contentType={field.ref_content_type} types={field.type === 'content_type_ref'} />
        : <p>{t('content.fields.input.choose_site')}</p>}</div>;
    case 'richtext':
      return <div style={fieldGroup}>{label}<RichTextInput id={fieldId} label={field.label} required={field.required} value={v} onChange={onChange} /></div>;
    case 'textarea': {
      // The core/html block's `html` field holds whole chunks of markup —
      // give it (and any code-ish field) a near-viewport editing surface
      // instead of a cramped 4-row box. Everything stays resizable.
      const isCode = field.name === 'html' || field.name === 'css' || field.name === 'code';
      const tallStyle: React.CSSProperties = isCode
        ? { ...codeTextareaInput, minHeight: '75vh' }
        : textareaInput;
      return (
        <div style={fieldGroup}>
          {label}
          <textarea id={fieldId} aria-label={field.label} aria-required={field.required || undefined} aria-describedby={describedBy}
            rows={isCode ? 24 : 4}
            value={v}
            placeholder={field.placeholder}
            onChange={(e) => onChange(e.target.value)}
            style={tallStyle}
          />
          {editedType?.id === 'core/embed' && field.name === 'html' && siteId && <EmbedIframeHostNote siteId={siteId} html={v} />}
        </div>
      );
    }
    case 'select': {
      // A font role: name each role's family, and hide display and accent below render version 15.
      const choices = isFontRoleField(field)
        ? fontRoleChoices(field.options ?? [], siteFonts, renderVersion, v, fontWords).map(choice => ({ value: choice.value, label: siteFonts || !field.option_labels ? choice.label : field.option_labels[(field.options ?? []).indexOf(choice.value)] ?? choice.label }))
        : (field.options ?? []).map((opt, index) => ({ value: opt, label: optionLabel(field, opt, index, t) }));
      return (
        <div style={fieldGroup}>
          {label}
          <select id={fieldId} aria-label={field.label} aria-required={field.required || undefined} aria-describedby={describedBy} value={v} onChange={(e) => onChange(triState && !e.target.value ? null : e.target.value)} style={selectInput}>
            {/* An empty required choice says so; without this option the browser shows the first choice as if it were chosen. */}
            {(triState ? !field.required || !v : !field.required && field.default == null) && !choices.some(choice => choice.value === '') && <option value="" disabled={triState && field.required}>{field.editor_group ? t('content.fields.shared.default') : t('content.fields.shared.choose')}</option>}
            {choices.map(choice => (
              <option key={choice.value} value={choice.value}>{choice.label}</option>
            ))}
          </select>
          {editedType?.id === 'core/embed' && field.name === 'consent' && v === 'optional' && siteId && <EmbedConsentBannerNote siteId={siteId} />}
        </div>
      );
    }
    case 'multiselect': {
      const selected = Array.isArray(value) ? value : [];
      return <fieldset style={{ ...fieldGroup, border: 0, padding: 0 }}>
        <legend style={fieldLabel}>{field.label}{field.required ? ' *' : ''}</legend>
        {help}
        {(field.options ?? []).map((option, index) => <label key={option} style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 44 }}>
          <input type="checkbox" checked={selected.includes(option)} onChange={event => onChange(event.target.checked ? [...selected, option] : selected.filter(item => item !== option))} />
          {optionLabel(field, option, index, t)}
        </label>)}
      </fieldset>;
    }
    case 'boolean':
      if (triState) return <fieldset style={{ ...fieldGroup, border: 0, padding: 0 }}>
        <legend style={fieldLabel}>{field.label}{field.required && <span aria-hidden="true"> *</span>}{!field.required && field.recommended && <span> {t('content.fields.input.recommended')}</span>}</legend>
        {[true, false].map(answer => <label key={String(answer)} style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 44 }}>
          <input type="radio" name={fieldId} checked={value === answer} onChange={() => onChange(answer)} />{answer ? t('content.common.yes') : t('content.common.no')}
        </label>)}
        <button type="button" style={smallActionBtn} onClick={() => onChange(null)}>{t('content.fields.input.clear_answer')}</button>
      </fieldset>;
      return (
        <div style={fieldGroup}>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: '.85rem' }}>
            <input id={fieldId} aria-label={field.label} aria-required={field.required || undefined}
              type="checkbox"
              checked={!!value}
              onChange={(e) => onChange(e.target.checked)}
              aria-describedby={describedBy}
            />
            {field.label}
          </label>
          {help}
        </div>
      );
    case 'color':
      return <div style={fieldGroup}>{label}<PaletteField id={fieldId} label={field.label ?? field.name} value={v} onChange={onChange} /></div>;
    case 'number': {
      const scale = tokenScale(field);
      return <div style={fieldGroup}>{label}{scale
        ? <ScaleField id={fieldId} field={field} scale={scale} value={value} onChange={onChange} />
        : <input id={fieldId} aria-label={field.label} aria-required={field.required || undefined} aria-describedby={describedBy}
            type="number" min={field.min} max={field.max} step="any" value={(value as number) ?? ''}
            onChange={e => onChange(e.target.value === '' ? triState ? null : '' : Number(e.target.value))} style={textInput} />}
      </div>;
    }
    case 'list':
    case 'list_simple':
      return (
        <div style={fieldGroup}>
          {label}
          <textarea id={fieldId} aria-label={field.label} aria-required={field.required || undefined}
            rows={5}
            value={Array.isArray(value) ? value.map(String).join('\n') : ''}
            placeholder={field.placeholder ?? t('content.fields.input.list_placeholder')}
            onChange={(e) => onChange(e.target.value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean))}
            style={textareaInput}
          />
        </div>
      );
    case 'array':
      return (
        (field.fields ?? []).some(child => child.name !== field.item_key)
          ? <ArrayFieldInput
            siteId={siteId}
            triState={triState}
            field={field}
            value={Array.isArray(value) ? value : []}
            onChange={onChange}
            label={labelOnly}
            help={help}
            describedBy={describedBy}
          />
          : <JsonFieldInput value={Array.isArray(value) ? value : []} onChange={onChange} label={label} expected="array" />
      );
    case 'object':
      if (field.name === 'responsive_breakpoints') return <BlockWidthsInput value={value} siteWidths={siteWidths} onChange={onChange} />;
      return (
        <ObjectFieldInput
          siteId={siteId}
          triState={triState}
          field={field}
          value={value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}}
          onChange={onChange}
          label={field.fields?.length ? labelOnly : label}
          help={field.fields?.length ? help : null}
        />
      );
    case 'url':
      // A media address (a video file, a sound) picks from the media library; any other address is typed.
      // `label` already carries the help; it is shown once.
      if (field.media && siteId) return <div style={fieldGroup}>{label}<MediaPicker id={fieldId} siteId={siteId} theme="dark" kind={field.media} value={v} onChange={onChange} /></div>;
      return (
        <UrlFieldInput
          id={fieldId}
          describedBy={describedBy}
          siteId={siteId}
          triState={triState}
          field={field}
          value={v}
          onChange={onChange}
          label={label}
        />
      );
    default:
      break;
  }
  return (
    <div style={fieldGroup}>
      {label}
      <input id={fieldId} aria-label={field.label} aria-required={field.required || undefined} aria-describedby={describedBy}
        type={field.type === 'email' ? 'email' : field.type === 'date' ? 'date' : field.type === 'datetime' ? 'datetime-local' : 'text'}
        value={v}
        placeholder={field.placeholder}
        onChange={(e) => onChange(e.target.value)}
        style={textInput}
      />
    </div>
  );
}

/** Parts an instance may style at the site's render version; every one when no editor sets the version. */
export function stylableParts(type: Pick<BlockType, 'parts'>, renderVersion: number | null): BlockPart[] {
  return renderVersion === null ? (type.parts ?? []).filter(part => !part.style_field) : instanceStyleParts(type, renderVersion);
}

/**
 * The `part_styles` value after choosing `styleId` for `part` (empty: the
 * site default). Only parts the instance may style are kept, and an empty
 * map becomes undefined so the field is removed from the block data.
 */
export function setPartStyle(current: unknown, part: string, styleId: string, parts: readonly string[]): Record<string, string> | undefined {
  const next: Record<string, string> = {};
  if (current && typeof current === 'object' && !Array.isArray(current)) {
    for (const name of parts) {
      const id = (current as Record<string, unknown>)[name];
      if (typeof id === 'string' && id) next[name] = id;
    }
  }
  if (styleId && parts.includes(part)) next[part] = styleId;
  else delete next[part];
  return Object.keys(next).length ? next : undefined;
}

/** One style picker per part of the block that an instance may style (`part_styles`). */
function PartStylesInput({ id, siteId, field, value, onChange, help, describedBy, type, styles, parts, renderVersion }: {
  id: string;
  siteId?: string;
  field: FieldDefinition;
  value: unknown;
  onChange: (value: unknown) => void;
  help: React.ReactNode;
  describedBy?: string;
  type: Pick<BlockType, 'id' | 'parts'> | null;
  styles: readonly SiteStyle[];
  parts: readonly BlockPart[];
  renderVersion?: number | null;
}) {
  const t = useContentT();
  if (!type || !parts.length) return null;
  const current = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const names = parts.map(part => part.name);
  // Part styles of Breadcrumbs, Page author, Site logo and Page featured image match nothing below render version 37.
  const unscoped = typeof renderVersion === 'number' && partStylesNeedRenderVersion(type.id, renderVersion);
  return (
    <fieldset style={{ ...fieldGroup, border: 0, padding: 0, margin: '0 0 0.75rem' }} aria-describedby={describedBy}>
      <legend style={{ ...fieldLabel, padding: 0 }}>{field.label}</legend>
      {help}
      {unscoped && <p role="note" style={{ fontSize: '.75rem', color: '#fbbf24', margin: '0 0 6px' }}>
        {t('content.fields.input.part_styles.version_note', { from: PART_SCOPE_ROOTS_RENDER_VERSION, current: renderVersion ?? '' })}{' '}
        {slotted(t('content.fields.input.part_styles.upgrade'), { link: siteId ? <a href={`/app/sites/${encodeURIComponent(siteId)}/settings?section=advanced`} target="_blank" rel="noopener" style={{ color: '#a5b4fc' }}>{t('content.fields.input.part_styles.upgrade_link')}</a> : t('content.fields.input.part_styles.upgrade_link') })}
      </p>}
      {parts.map(part => {
        const controlId = `${id}-${part.name}`;
        const options = stylesForTarget(styles, part.target);
        const stored = current[part.name];
        const selected = typeof stored === 'string' ? stored : '';
        const missing = selected && !options.some(style => style.id === selected);
        const ref = blockPartRef(type.id, part.name);
        const siteWide = styles.find(style => style.parts?.includes(ref) && styleFitsPart(style, part));
        return (
          <div key={part.name} style={{ marginBottom: 6 }}>
            <label htmlFor={controlId} style={fieldLabel}>{part.label}</label>
            <select id={controlId} value={selected} onChange={(e) => onChange(setPartStyle(current, part.name, e.target.value, names))} style={selectInput}>
              <option value="">{siteWide ? t('content.fields.input.style.site_default_named', { name: siteWide.name }) : t('content.fields.input.style.site_default')}</option>
              {options.map(style => <option key={style.id} value={style.id}>{style.name}</option>)}
              {missing && <option value={selected}>{t('content.fields.input.style.missing', { id: selected })}</option>}
            </select>
          </div>
        );
      })}
      {siteId && <a href={`/app/sites/${siteId}/styles`} target="_blank" rel="noopener" style={{ fontSize: '.75rem', color: '#a5b4fc' }}>{t('content.fields.input.style.manage')}</a>}
    </fieldset>
  );
}

/** Save all widths together so autosave never persists a half-edited map. */
function BlockWidthsInput({ value, siteWidths, onChange }: { value: unknown; siteWidths?: ResponsiveBreakpoints | null; onChange: (value: unknown) => void }) {
  const t = useContentT();
  const language = useContentLanguage();
  // English names a width by its id, as before; another language by the breakpoint's name without its default width.
  const named = (key: Breakpoint): string => breakpointName(key, t, language);
  const initial = () => Object.fromEntries(BREAKPOINTS_ABOVE_MOBILE.map(key => [key, String(resolveBreakpointWidths(value ?? siteWidths)[key])]));
  const [draft, setDraft] = useState(initial);
  useEffect(() => setDraft(initial()), [JSON.stringify(value), JSON.stringify(siteWidths)]);
  const next = Object.fromEntries(BREAKPOINTS_ABOVE_MOBILE.map(key => [key, Number(draft[key])]));
  const error = responsiveBreakpointsError(next);
  return <details style={fieldGroup}>
    <summary>{value ? t('content.fields.input.widths.summary_custom') : t('content.fields.input.widths.summary_default')}</summary>
    <p>{t('content.fields.input.widths.help')}</p>
    {BREAKPOINTS_ABOVE_MOBILE.map(key => <label key={key} style={fieldLabel}>
      {t('content.fields.input.widths.starts_at', { breakpoint: named(key) })}
      <input aria-label={t('content.fields.input.widths.starts_at_aria', { breakpoint: named(key) })} type="number" min={320} max={2560} step={1}
        value={draft[key]} style={textInput} onChange={event => setDraft(current => ({ ...current, [key]: event.target.value }))} />
    </label>)}
    {error && <p role="alert">{t('content.fields.input.widths.error')}</p>}
    <button type="button" disabled={!!error} onClick={() => onChange(next)}>{t('content.fields.input.widths.apply')}</button>
    <button type="button" onClick={() => onChange(null)}>{t('content.fields.input.widths.use_site')}</button>
  </details>;
}

function ObjectFieldInput({
  siteId, field, value, onChange, label, help, triState,
}: {
  siteId?: string;
  field: FieldDefinition;
  value: Record<string, unknown>;
  onChange: (value: unknown) => void;
  label: React.ReactNode;
  help?: React.ReactNode;
  triState?: boolean;
}) {
  if (!field.fields?.length) {
    return <JsonFieldInput value={value} onChange={onChange} label={label} expected="object" />;
  }
  return (
    <fieldset style={{ ...fieldGroup, border: '1px solid #2a2a30', borderRadius: 6, padding: 10 }}>
      <legend style={{ padding: '0 4px' }}>{label}</legend>
      {help}
      {(field.fields ?? []).map((child) => (
        <FieldInput
          key={child.name}
          siteId={siteId}
          triState={triState}
          field={child}
          value={value[child.name]}
          onChange={(next) => onChange({ ...value, [child.name]: next })}
        />
      ))}
    </fieldset>
  );
}

function JsonFieldInput({
  value, onChange, label, expected,
}: {
  value: unknown;
  onChange: (value: unknown) => void;
  label: React.ReactNode;
  triState?: boolean;
  expected: 'array' | 'object';
}) {
  const t = useContentT();
  const serialized = JSON.stringify(value, null, 2);
  const [draft, setDraft] = useState(serialized);
  const [error, setError] = useState('');
  useEffect(() => setDraft(serialized), [serialized]);

  const commit = () => {
    try {
      const parsed: unknown = JSON.parse(draft);
      const valid = expected === 'array'
        ? Array.isArray(parsed)
        : Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
      if (!valid) throw new Error(t(expected === 'array' ? 'content.fields.input.json.expected_array' : 'content.fields.input.json.expected_object'));
      setError('');
      onChange(parsed);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t(expected === 'array' ? 'content.fields.input.json.invalid_array' : 'content.fields.input.json.invalid_object'));
    }
  };

  return (
    <div style={fieldGroup}>
      {label}
      <textarea
        rows={8}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        spellCheck={false}
        style={codeTextareaInput}
      />
      {error && <span role="alert" style={{ color: '#fca5a5', fontSize: '.75rem' }}>{error}</span>}
    </div>
  );
}

function VariantInput({ id, siteId, installationId, componentId, value, onChange, describedBy }: {
  id: string; siteId: string; installationId: string; componentId: string; value: string; onChange: (value: unknown) => void; describedBy?: string;
}) {
  const t = useContentT();
  const [variants, setVariants] = useState<Array<{ id: string; label: string }> | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    fetch(`/api/sites/${encodeURIComponent(siteId)}/extensions/${encodeURIComponent(installationId)}/variants?component_id=${encodeURIComponent(componentId)}`)
      .then((response) => response.ok ? response.json() : Promise.reject(new Error('Variants unavailable')))
      .then((payload) => { if (active) setVariants(Array.isArray(payload.variants) ? payload.variants : []); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [siteId, installationId, componentId]);
  const current = value || 'standard';
  if (failed || !variants) {
    return <>
      <input id={id} type="text" value={value} placeholder="standard" aria-describedby={describedBy} onChange={(e) => onChange(e.target.value)} style={textInput} />
      {failed && <p className="field-help" style={fieldHelp}>{t('content.fields.input.variant.unavailable')}</p>}
    </>;
  }
  const options = variants.some((variant) => variant.id === current) ? variants : [...variants, { id: current, label: t('content.fields.input.variant.not_listed', { id: current }) }];
  return <select id={id} value={current} aria-describedby={describedBy} onChange={(e) => onChange(e.target.value)} style={selectInput}>
    {options.map((variant) => <option key={variant.id} value={variant.id}>{variant.label}</option>)}
  </select>;
}

function ListSourceInput({ fieldId, siteId, field, value, onChange, label, help, describedBy }: {
  fieldId: string; siteId: string; field: FieldDefinition; value: unknown; onChange: (value: unknown) => void;
  label: React.ReactNode; help: React.ReactNode; describedBy?: string;
}) {
  const data = useContext(EditedBlockDataContext);
  const contentType = typeof data?.content_type === 'string' ? data.content_type : '';
  if (field.name === 'content_types') {
    return <ContentTypesChecklist id={fieldId} siteId={siteId} label={field.label ?? field.name} help={help} value={value} onChange={onChange} contentType={contentType}
      textareaStyle={textareaInput} legendStyle={fieldLabel} groupStyle={fieldGroup} />;
  }
  return <div style={fieldGroup}>{label}<CategoryFieldPicker id={fieldId} siteId={siteId} label={field.label ?? field.name} value={typeof value === 'string' ? value : ''}
    onChange={onChange} describedBy={describedBy} selectStyle={selectInput} inputStyle={textInput} contentType={contentType} /></div>;
}

function FormSubmitLabelInput({ id, siteId, label, value, onChange, describedBy }: {
  id: string; siteId: string; label: string; value: string; onChange: (value: unknown) => void; describedBy?: string;
}) {
  const formId = useContext(EditedBlockDataContext)?.form_id;
  const { forms } = useSiteForms(typeof formId === 'string' && formId ? siteId : undefined);
  const placeholder = forms?.find(form => form.id === formId)?.submit_text;
  return <input id={id} type="text" aria-label={label} aria-describedby={describedBy} value={value} placeholder={placeholder}
    onChange={(e) => onChange(e.target.value)} style={textInput} />;
}

function UrlFieldInput({
  id, describedBy, siteId, field, value, onChange, label, triState,
}: {
  id: string;
  describedBy?: string;
  siteId?: string;
  field: FieldDefinition;
  value: string;
  onChange: (value: unknown) => void;
  label: React.ReactNode;
  triState?: boolean;
}) {
  const t = useContentT();
  const [pages, setPages] = useState<InternalPageOption[]>([]);
  useEffect(() => {
    if (!siteId) return;
    let active = true;
    loadInternalPages(siteId)
      .then((options) => { if (active) setPages(options); })
      .catch(() => { if (active) setPages([]); });
    return () => { active = false; };
  }, [siteId]);

  return (
    <div style={fieldGroup}>
      {label}
      <input id={id} type="text" inputMode="url" aria-required={field.required || undefined} aria-describedby={describedBy} value={value} placeholder={field.placeholder} onChange={(e) => onChange(e.target.value)} style={textInput} />
      {siteId && pages.length > 0 && (
        <select
          aria-label={t('content.fields.input.url.choose_internal_aria', { label: field.label })}
          value={pages.some((page) => page.url === value) ? value : ''}
          onChange={(e) => { if (e.target.value) onChange(e.target.value); }}
          style={{ ...selectInput, marginTop: 6 }}
        >
          <option value="">{t('content.fields.input.url.choose_internal')}</option>
          {pages.map((page) => <option key={page.id} value={page.url}>{page.title} ({page.url})</option>)}
        </select>
      )}
    </div>
  );
}

// ─── Responsive field badge ─────────────────────────────────────────────

// Shows which breakpoint a responsive field is currently being edited at,
// whether the shown value is inherited from a smaller breakpoint, and (when
// this breakpoint has its own value) a button to clear the override back to
// inheritance.
function ResponsiveBadge({
  activeBp, hasOwn, onReset,
}: {
  activeBp: Breakpoint;
  hasOwn: boolean;
  onReset: () => void;
}) {
  const t = useContentT();
  const label = t(BREAKPOINT_LABEL_KEYS[activeBp]);
  return (
    <span style={respBadge} title={t('content.fields.input.responsive.title', { breakpoint: label })}>
      <Monitor size={10} style={{ opacity: 0.7 }} />
      <span>{hasOwn ? label : t('content.fields.input.responsive.inherited', { breakpoint: label })}</span>
      {hasOwn && (
        <button type="button" onClick={onReset} style={respReset} title={t('content.fields.input.responsive.reset')} aria-label={t('content.fields.input.responsive.reset_aria', { breakpoint: label })}>
          ✕
        </button>
      )}
    </span>
  );
}

/** The breakpoints' names (shared BREAKPOINTS[…].label) in the person's language. */
export const BREAKPOINT_LABEL_KEYS = {
  mobile: 'content.fields.breakpoint.mobile', tablet: 'content.fields.breakpoint.tablet', laptop: 'content.fields.breakpoint.laptop',
  desktop: 'content.fields.breakpoint.desktop', wide: 'content.fields.breakpoint.wide',
} as const satisfies Record<Breakpoint, ContentKey>;

/** A breakpoint inside a sentence: its id in English, as before; in another language its name without the default width. */
export function breakpointName(key: Breakpoint, t: ContentT, language: InterfaceLanguage): string {
  return language === 'en' ? key : t(BREAKPOINT_LABEL_KEYS[key]).replace(/\s*\([^)]*\)$/, '');
}

// Words for option values a field definition does not label itself.
const OPTION_WORDS: Record<string, string> = {
  xs: 'extra small', sm: 'small', md: 'medium', lg: 'large', xl: 'extra large', '2xl': '2× extra large', '3xl': '3× extra large',
  auto: 'automatic', asc: 'ascending', desc: 'descending', bg: 'background', inherit: 'inherit from container', nowrap: 'no wrapping',
  url: 'URL', html: 'HTML', css: 'CSS', svg: 'SVG', pdf: 'PDF',
};
/** The whole-value words that read in the person's language; parts of a longer value stay as written. */
const OPTION_WORD_KEYS = {
  xs: 'content.fields.option.word_xs', sm: 'content.fields.option.word_sm', md: 'content.fields.option.word_md', lg: 'content.fields.option.word_lg', xl: 'content.fields.option.word_xl',
  '2xl': 'content.fields.option.word_2xl', '3xl': 'content.fields.option.word_3xl', auto: 'content.fields.option.word_auto', asc: 'content.fields.option.word_asc', desc: 'content.fields.option.word_desc',
  bg: 'content.fields.option.word_bg', inherit: 'content.fields.option.word_inherit', nowrap: 'content.fields.option.word_nowrap',
} as const;
const FONT_WEIGHT_KEYS = {
  100: 'content.fields.option.weight_100', 200: 'content.fields.option.weight_200', 300: 'content.fields.option.weight_300', 400: 'content.fields.option.weight_400', 500: 'content.fields.option.weight_500',
  600: 'content.fields.option.weight_600', 700: 'content.fields.option.weight_700', 800: 'content.fields.option.weight_800', 900: 'content.fields.option.weight_900',
} as const;

/**
 * The option values the built-in block types leave unlabelled ("narrow",
 * "space-between", "date_published"), worded in each language as
 * `content.fields.option.value_<value>`. The English entry is what the value
 * reads as anyway. A Site's own option with the same value reads the same.
 */
const OPTION_VALUE_KEY_PREFIX = 'content.fields.option.value_';
function optionValueKey(value: string): ContentKey | null {
  if (value !== value.toLowerCase()) return null;
  const key = `${OPTION_VALUE_KEY_PREFIX}${value.replace(/[-_ ]+/g, '_')}`;
  return Object.hasOwn(englishMessages, key) ? key as ContentKey : null;
}

/**
 * A readable name for a stored option value that has no label of its own:
 * "two-columns" becomes "Two columns", "h2" "Heading 2", "sm" "Small". Values
 * with digits or symbols (16:9, 768, 1px, video/mp4) read best as written.
 */
export function humanizeOptionValue(value: string, fieldName = '', t: ContentT = englishContent): string {
  if (value === '') return t('content.fields.shared.default');
  const weight = /weight/.test(fieldName) ? FONT_WEIGHT_KEYS[value as unknown as keyof typeof FONT_WEIGHT_KEYS] : undefined;
  if (weight) return `${t(weight)} (${value})`;
  const heading = /^h([1-6])$/i.exec(value);
  if (heading) return t('content.fields.shared.heading', { level: heading[1]! });
  const wordKey = OPTION_WORD_KEYS[value.toLowerCase() as keyof typeof OPTION_WORD_KEYS];
  if (wordKey) return t(wordKey);
  const word = OPTION_WORDS[value.toLowerCase()];
  if (word) return word.charAt(0).toUpperCase() + word.slice(1);
  if (!/^[a-z][a-z0-9]*(?:[-_ ][a-z0-9]+)*$/i.test(value)) return value;
  const valueKey = optionValueKey(value);
  if (valueKey) return t(valueKey);
  const text = value.split(/[-_ ]+/).map(part => OPTION_WORDS[part.toLowerCase()] ?? part).join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The label of a select option: the field's own `option_labels` win, else a readable form of the value. */
export function optionLabel(field: Pick<FieldDefinition, 'name' | 'options' | 'option_labels'>, value: string, index = field.options?.indexOf(value) ?? -1, t: ContentT = englishContent): string {
  return (index >= 0 ? field.option_labels?.[index] : undefined) || humanizeOptionValue(value, field.name, t);
}

export const fieldGroup: React.CSSProperties = { marginBottom: '0.75rem' };
const fieldHelp: React.CSSProperties = { margin: '0 0 6px', fontSize: '.78rem', lineHeight: 1.45, color: 'var(--color-text-muted)' };
export const fieldLabel: React.CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6,
  fontSize: '.75rem', opacity: 0.7, marginBottom: 4,
};
const respBadge: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 4,
  fontSize: '.65rem', color: '#a5b4fc', background: 'rgba(99,102,241,0.12)',
  border: '1px solid rgba(99,102,241,0.3)', borderRadius: 4, padding: '1px 5px',
  whiteSpace: 'nowrap',
};
const respReset: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', background: 'none', border: 'none',
  color: '#a5b4fc', cursor: 'pointer', padding: 0, fontSize: '.7rem', lineHeight: 1,
};
export const textInput: React.CSSProperties = {
  width: '100%', padding: '0.4rem 0.6rem', background: '#1f1f23', color: '#fafafa',
  border: '1px solid #2a2a30', borderRadius: 6, fontSize: '.85rem', boxSizing: 'border-box',
};
/** Prose (descriptions, lists) in the inspector's own font. */
export const textareaInput: React.CSSProperties = {
  ...textInput, fontFamily: 'inherit', lineHeight: 1.5, resize: 'vertical', minHeight: '5.5rem',
};
/** Markup, CSS and JSON keep a monospace font. */
const codeTextareaInput: React.CSSProperties = { ...textareaInput, fontFamily: 'ui-monospace, "SF Mono", Consolas, monospace' };
const selectInput: React.CSSProperties = textInput;
const smallActionBtn: React.CSSProperties = {
  padding: '0.3rem 0.55rem', fontSize: '.75rem', cursor: 'pointer',
  background: '#1f1f23', color: '#d4d4d8', border: '1px solid #3f3f46', borderRadius: 5,
};

/** The theme colours' names (shared COLOR_TOKENS) in the person's language. A colour the Site named itself is shown as written. */
const COLOR_TOKEN_KEYS: Readonly<Record<string, ContentKey>> = {
  primary: 'content.fields.color.primary', secondary: 'content.fields.color.secondary', accent: 'content.fields.color.accent', background: 'content.fields.color.background',
  surface: 'content.fields.color.surface', surface_hover: 'content.fields.color.surface_hover', text: 'content.fields.color.text', text_light: 'content.fields.color.text_light',
  on_primary: 'content.fields.color.on_primary', on_secondary: 'content.fields.color.on_secondary', on_accent: 'content.fields.color.on_accent',
};
/** A theme colour's name in the language of `t`; a token without words reads as written. */
export const colorTokenName = (token: string, t: ContentT): string => Object.hasOwn(COLOR_TOKEN_KEYS, token) ? t(COLOR_TOKEN_KEYS[token]!) : token.replaceAll('_', ' ');

function PaletteField({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (value: unknown) => void }) {
  const t = useContentT();
  const [custom, setCustom] = useState(false);
  useEffect(() => { if (value === undefined || value === null || value === '') setCustom(false); }, [value]);
  // The site's own colours (render version 23) are chosen by name like the theme colours; a name it does not have stays an error.
  const own = [...ownColorNames(useContext(SiteColorsContext), useContext(RenderVersionContext) ?? 0)].sort();
  const named = (COLOR_TOKENS as readonly string[]).includes(value) || own.includes(value) || !value;
  const isCustom = custom || !named;
  return <>
    <select id={id} aria-label={label} value={isCustom ? '__custom' : value} style={selectInput} onChange={event => {
      const next = event.target.value;
      setCustom(next === '__custom');
      if (next !== '__custom') onChange(next || undefined);
    }}>
      <option value="">{t('content.fields.shared.default')}</option>
      <optgroup label={t('content.fields.input.palette.site')}>{COLOR_TOKENS.map(token => <option key={token} value={token}>{colorTokenName(token, t)}</option>)}</optgroup>
      {own.length > 0 && <optgroup label={t('content.fields.input.palette.own')}>{own.map(name => <option key={name} value={name}>{name.replaceAll('_', ' ')}</option>)}</optgroup>}
      <option value="__custom">{t('content.fields.input.palette.custom')}</option>
    </select>
    {isCustom && <>
      <input aria-label={t('content.fields.input.palette.custom_aria', { label })} type="text" value={value} placeholder="#ffffff or color-mix(in srgb, var(--color-surface) 92%, var(--color-primary))" style={textInput} onChange={event => onChange(event.target.value)} />
      <p style={fieldHelp}>{t('content.fields.input.palette.exception')}</p>
      {value && !validColor(value) && <p role="alert">{t('content.fields.input.palette.unknown')}</p>}
    </>}
  </>;
}
function ScaleField({ id, field, scale, value, onChange }: { id: string; field: FieldDefinition; scale: keyof typeof TOKEN_SCALES; value: unknown; onChange: (value: unknown) => void }) {
  const t = useContentT();
  const [custom, setCustom] = useState(false);
  useEffect(() => { if (value === undefined || value === null || value === '') setCustom(false); }, [value]);
  const isCustom = custom || (value !== undefined && value !== null && value !== '' && !scaleValue(scale, value));
  return <>
    <select id={id} aria-label={field.label} style={selectInput} value={isCustom ? '__custom' : String(value ?? '')} onChange={event => {
      const next = event.target.value; setCustom(next === '__custom'); if (next !== '__custom') onChange(next || undefined);
    }}>
      <option value="">{t('content.fields.shared.default')}</option>
      {Object.keys(TOKEN_SCALES[scale]).map(step => <option key={step} value={step}>{humanizeOptionValue(step, '', t)}</option>)}
      <option value="__custom">{t(scale === 'leading' ? 'content.fields.input.scale.custom_line_height' : field.label.includes('(em)') ? 'content.fields.input.scale.custom_em' : 'content.fields.input.scale.custom_pixels')}</option>
    </select>
    {isCustom && <>
      <input aria-label={t('content.fields.input.scale.custom_aria', { label: field.label })} type="number" min={field.min} max={field.max} step="any" value={typeof value === 'number' ? value : ''} style={textInput} onChange={event => onChange(event.target.value === '' ? undefined : Number(event.target.value))} />
      <p style={fieldHelp}>{t('content.fields.input.scale.exception')}</p>
    </>}
  </>;
}
