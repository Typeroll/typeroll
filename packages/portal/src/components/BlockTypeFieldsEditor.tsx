// Fields tab of the block type builder: a visual editor for `schema`. Fields
// can be added, reordered (drag or Move up/down), nested inside groups
// (array and object fields, up to MAX_FIELD_DEPTH levels) and configured
// with label, help, required, default, options, item label and item limits.

import { useId, useState } from 'react';
import { BLOCK_TYPE_FIELD_TYPES, MAX_FIELD_DEPTH, type FieldDefinition, type FieldType } from '@typeroll/shared';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, GripVertical, Plus, Trash2 } from 'lucide-react';
import { moveArrayItem } from '../lib/array-field-ops';
import { suggestFieldName } from '../lib/block-type-builder';
import { confirmInPage } from '../lib/confirm-dialog';
import { englishContent, useContentT, type ContentKey, type ContentT } from './content-i18n';
import { listDndAccessibility } from './dnd-accessibility';
import { dangerQuestion } from './template-rich-text';

/** The field types that have a name of their own in the builder (content.block_types.field_type.<type>). */
const NAMED_FIELD_TYPES: readonly string[] = ['text', 'textarea', 'richtext', 'image', 'icon', 'link', 'url', 'email', 'number', 'boolean', 'select',
  'multiselect', 'color', 'date', 'datetime', 'array', 'object', 'style', 'page_ref', 'page_ref_list', 'file', 'list', 'list_simple',
  'block_type_ref', 'content_type_ref', 'global_block', 'choices', 'part_styles'];

/** What the builder calls a field type; a type without a name of its own reads as its id. */
export function fieldTypeLabel(type: FieldType, t: ContentT = englishContent): string {
  return NAMED_FIELD_TYPES.includes(type) ? t(`content.block_types.field_type.${type}` as ContentKey) : type;
}
const COMMON_TYPES: FieldType[] = ['text', 'textarea', 'richtext', 'image', 'icon', 'link', 'select', 'boolean', 'number', 'array', 'object'];
const ORDERED_TYPES: FieldType[] = [...COMMON_TYPES, ...BLOCK_TYPE_FIELD_TYPES.filter(type => !COMMON_TYPES.includes(type))];

let fieldKeySeed = 0;
const nextFieldKey = () => `field-${++fieldKeySeed}`;

export default function BlockTypeFieldsEditor({ fields, onChange, depth = 1, title, problemsAt }: {
  fields: FieldDefinition[];
  onChange: (fields: FieldDefinition[]) => void;
  depth?: number;
  title?: string;
  /** Validator messages for a JSON pointer below this list, e.g. `/0/name`. */
  problemsAt?: (pointer: string) => string[];
}) {
  const t = useContentT();
  const [keys, setKeys] = useState<string[]>(() => fields.map(nextFieldKey));
  const [open, setOpen] = useState<Set<string>>(new Set());
  if (keys.length !== fields.length) {
    // Fields changed from outside (JSON tab, starter): realign the keys.
    const next = fields.map((_, index) => keys[index] ?? nextFieldKey());
    setKeys(next.slice(0, fields.length));
  }
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const update = (index: number, field: FieldDefinition) => onChange(fields.map((current, i) => i === index ? field : current));
  const move = (from: number, to: number) => {
    if (to < 0 || to >= fields.length) return;
    setKeys(moveArrayItem(keys, from, to));
    onChange(moveArrayItem(fields, from, to));
  };
  const remove = async (index: number) => {
    const key = keys[index];
    if (!await confirmInPage(dangerQuestion(t, t('content.block_types.fields.remove_title', { label: fields[index]!.label }), t('content.block_types.fields.remove_body'), t('content.block_types.fields.remove_confirm')))) return;
    setKeys(keys.filter(current => current !== key));
    onChange(fields.filter((_, i) => i !== index));
  };
  const add = () => {
    const key = nextFieldKey();
    const name = suggestFieldName('field', fields.map(field => field.name));
    setKeys([...keys, key]);
    setOpen(current => new Set(current).add(key));
    onChange([...fields, { name, type: 'text', label: t('content.block_types.fields.new_field') }]);
  };
  const onDragEnd = (event: DragEndEvent) => {
    const from = keys.indexOf(String(event.active.id));
    const to = event.over ? keys.indexOf(String(event.over.id)) : -1;
    if (from >= 0 && to >= 0) move(from, to);
  };

  const dndAccessibility = listDndAccessibility(id => fields[keys.indexOf(id)]?.label ?? '', t);

  return (
    <div className="bb-subfields-root">
      {fields.length === 0 && <p className="bb-help">{t('content.block_types.fields.empty')}</p>}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd} accessibility={dndAccessibility}>
        <SortableContext items={keys} strategy={verticalListSortingStrategy}>
          <ol className="bb-fields" aria-label={title ?? t('content.block_types.tab.fields')}>
            {fields.map((field, index) => (
              <FieldCard key={keys[index] ?? index} id={keys[index] ?? String(index)} field={field} siblings={fields} depth={depth}
                expanded={open.has(keys[index] ?? '')} first={index === 0} last={index === fields.length - 1}
                problems={problemsAt?.(`/${index}`) ?? []}
                childProblems={problemsAt ? (pointer: string) => problemsAt(`/${index}/fields${pointer}`) : undefined}
                onToggle={() => setOpen(current => { const next = new Set(current); const key = keys[index]!; if (next.has(key)) next.delete(key); else next.add(key); return next; })}
                onChange={next => update(index, next)} onUp={() => move(index, index - 1)} onDown={() => move(index, index + 1)} onRemove={() => void remove(index)} />
            ))}
          </ol>
        </SortableContext>
      </DndContext>
      <button type="button" className="bb-btn bb-btn--small" style={{ marginTop: 8 }} onClick={add}><Plus size={14} aria-hidden="true" /> {depth > 1 ? t('content.block_types.fields.add_to_group') : t('content.block_types.fields.add')}</button>
    </div>
  );
}

function FieldCard({ id, field, siblings, depth, expanded, first, last, problems, childProblems, onToggle, onChange, onUp, onDown, onRemove }: {
  id: string; field: FieldDefinition; siblings: FieldDefinition[]; depth: number; expanded: boolean; first: boolean; last: boolean;
  problems: string[]; childProblems?: (pointer: string) => string[];
  onToggle: () => void; onChange: (field: FieldDefinition) => void; onUp: () => void; onDown: () => void; onRemove: () => void;
}) {
  const t = useContentT();
  const sortable = useSortable({ id });
  const uid = useId();
  const [nameTouched, setNameTouched] = useState(false);
  const set = (patch: Partial<FieldDefinition>) => {
    const next = { ...field, ...patch } as Record<string, unknown>;
    for (const [key, value] of Object.entries(patch)) if (value === undefined || (value === '' && key !== 'name' && key !== 'label')) delete next[key];
    onChange(next as unknown as FieldDefinition);
  };
  const setLabel = (label: string) => {
    // A new field's name follows its label until the name is edited.
    const auto = !nameTouched && /^field(_\d+)?$/.test(field.name);
    set({ label, ...(auto && label.trim() ? { name: suggestFieldName(label, siblings.filter(other => other !== field).map(other => other.name)) } : {}) });
  };
  const setType = (type: FieldType) => {
    const next: Partial<FieldDefinition> = { type, default: undefined };
    if ((type === 'select' || type === 'multiselect') && !field.options?.length) next.options = ['option_1', 'option_2'];
    if (type !== 'select' && type !== 'multiselect') { next.options = undefined; next.option_labels = undefined; }
    if (type === 'array' || type === 'object') { if (!field.fields?.length) next.fields = [{ name: 'title', type: 'text', label: t('content.common.title') }]; }
    else next.fields = undefined;
    if (type !== 'array') { next.item_label = undefined; next.min_items = undefined; next.max_items = undefined; }
    set(next);
  };
  const style: React.CSSProperties = { transform: CSS.Transform.toString(sortable.transform), transition: sortable.transition, opacity: sortable.isDragging ? 0.6 : 1 };
  const isGroup = field.type === 'array' || field.type === 'object';
  // Generated from the type's parts and kept in step on save: it cannot be edited or removed here.
  const automatic = field.type === 'part_styles';
  return (
    <li ref={sortable.setNodeRef} style={style} className="bb-fieldcard">
      <div className="bb-fieldcard__head">
        <button type="button" className="bb-iconbtn bb-handle" aria-label={t('content.block_types.fields.drag_field', { label: field.label })} title={t('content.block_types.fields.drag')} {...sortable.attributes} {...sortable.listeners}><GripVertical size={14} aria-hidden="true" /></button>
        <button type="button" className="bb-fieldcard__toggle" aria-expanded={expanded} onClick={onToggle}>
          {expanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
          <span className="bb-fieldcard__text">
            <span>{field.label || field.name}</span>
            <span className="bb-fieldcard__meta">{field.name} · {fieldTypeLabel(field.type, t)}{field.required ? ` · ${t('content.common.required')}` : ''}</span>
          </span>
        </button>
        <button type="button" className="bb-iconbtn" aria-label={t('content.block_types.fields.move_up', { label: field.label })} title={t('content.common.move_up')} disabled={first} onClick={onUp}><ArrowUp size={14} aria-hidden="true" /></button>
        <button type="button" className="bb-iconbtn" aria-label={t('content.block_types.fields.move_down', { label: field.label })} title={t('content.common.move_down')} disabled={last} onClick={onDown}><ArrowDown size={14} aria-hidden="true" /></button>
        {!automatic && <button type="button" className="bb-iconbtn" aria-label={t('content.block_types.fields.remove', { label: field.label })} title={t('content.common.remove')} onClick={onRemove}><Trash2 size={14} aria-hidden="true" /></button>}
      </div>
      {problems.length > 0 && <ul className="bb-problems" style={{ margin: '0 .5rem .5rem' }}>{problems.map((message, i) => <li key={i} className="is-error">{message}</li>)}</ul>}
      {expanded && automatic && (
        <div className="bb-fieldcard__body">
          <p className="bb-help" style={{ margin: 0 }}>{t('content.block_types.fields.automatic')}</p>
        </div>
      )}
      {expanded && !automatic && (
        <div className="bb-fieldcard__body">
          <div className="bb-grid" style={{ paddingBottom: 0 }}>
            <label className="bb-field"><span>{t('content.common.label')}</span><input value={field.label} onChange={e => setLabel(e.target.value)} /></label>
            <label className="bb-field"><span>{t('content.common.name')}</span><input value={field.name} spellCheck={false} onChange={e => { setNameTouched(true); set({ name: e.target.value }); }} aria-describedby={`${uid}-name`} />
              <small id={`${uid}-name`}>{t('content.block_types.fields.name_help')}</small></label>
            <label className="bb-field"><span>{t('content.common.type')}</span>
              <select value={field.type} onChange={e => setType(e.target.value as FieldType)}>
                {ORDERED_TYPES.filter(type => depth < MAX_FIELD_DEPTH || (type !== 'array' && type !== 'object') || type === field.type)
                  .map(type => <option key={type} value={type}>{fieldTypeLabel(type, t)}</option>)}
              </select></label>
            <label className="bb-field"><span>{t('content.block_types.fields.editor_group')}</span>
              <select value={field.editor_group ?? 'content'} onChange={e => set({ editor_group: e.target.value === 'content' ? undefined : e.target.value as FieldDefinition['editor_group'] })}>
                <option value="content">{t('content.block_types.fields.group_content')}</option><option value="appearance">{t('content.block_types.fields.group_appearance')}</option><option value="advanced">{t('content.block_types.fields.group_advanced')}</option>
              </select></label>
          </div>
          <label className="bb-field"><span>{t('content.block_types.fields.help_text')}</span><input value={field.help ?? ''} placeholder={t('content.block_types.fields.help_placeholder')} onChange={e => set({ help: e.target.value })} /></label>
          <label className="bb-check"><input type="checkbox" checked={!!field.required} onChange={e => set({ required: e.target.checked || undefined })} /> {t('content.block_types.fields.required')}</label>
          {!isGroup && <DefaultInput field={field} onChange={value => set({ default: value })} />}
          {(field.type === 'text' || field.type === 'textarea' || field.type === 'url' || field.type === 'email') && (
            <label className="bb-field"><span>{t('content.block_types.fields.placeholder')}</span><input value={field.placeholder ?? ''} onChange={e => set({ placeholder: e.target.value })} /></label>
          )}
          {field.type === 'number' && <div className="bb-grid" style={{ paddingBottom: 0 }}>
            <label className="bb-field"><span>{t('content.block_types.fields.lowest')}</span><input type="number" value={field.min ?? ''} onChange={e => set({ min: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>
            <label className="bb-field"><span>{t('content.block_types.fields.highest')}</span><input type="number" value={field.max ?? ''} onChange={e => set({ max: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>
          </div>}
          {(field.type === 'select' || field.type === 'multiselect') && <OptionsEditor field={field} onChange={(options, labels) => set({ options, option_labels: labels })} />}
          {field.type === 'array' && <div className="bb-grid" style={{ paddingBottom: 0 }}>
            <label className="bb-field"><span>{t('content.block_types.fields.item_title')}</span>
              <select value={field.item_label ?? ''} onChange={e => set({ item_label: e.target.value || undefined })}>
                <option value="">{t('content.block_types.fields.first_text_field')}</option>
                {(field.fields ?? []).map(sub => <option key={sub.name} value={sub.name}>{sub.label}</option>)}
              </select><small>{t('content.block_types.fields.item_title_help')}</small></label>
            <label className="bb-field"><span>{t('content.block_types.fields.fewest_items')}</span><input type="number" min={0} max={500} value={field.min_items ?? ''} onChange={e => set({ min_items: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>
            <label className="bb-field"><span>{t('content.block_types.fields.most_items')}</span><input type="number" min={0} max={500} value={field.max_items ?? ''} onChange={e => set({ max_items: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>
          </div>}
          {isGroup && <div className="bb-subfields">
            <h4>{field.type === 'array' ? t('content.block_types.fields.of_each_item') : t('content.block_types.fields.in_group')}</h4>
            <BlockTypeFieldsEditor fields={field.fields ?? []} depth={depth + 1} title={t('content.block_types.fields.of_field', { label: field.label })} problemsAt={childProblems}
              onChange={fields => {
                const patch: Partial<FieldDefinition> = { fields };
                if (field.item_label && !fields.some(sub => sub.name === field.item_label)) patch.item_label = undefined;
                set(patch);
              }} />
          </div>}
        </div>
      )}
    </li>
  );
}

function DefaultInput({ field, onChange }: { field: FieldDefinition; onChange: (value: unknown) => void }) {
  const t = useContentT();
  const label = t('content.block_types.fields.default');
  const value = field.default;
  if (field.type === 'boolean') {
    return <label className="bb-field"><span>{label}</span>
      <select value={value === true ? 'yes' : value === false ? 'no' : ''} onChange={e => onChange(e.target.value === '' ? undefined : e.target.value === 'yes')}>
        <option value="">{t('content.common.none')}</option><option value="yes">{t('content.common.yes')}</option><option value="no">{t('content.common.no')}</option>
      </select></label>;
  }
  if (field.type === 'select') {
    return <label className="bb-field"><span>{label}</span>
      <select value={typeof value === 'string' ? value : ''} onChange={e => onChange(e.target.value || undefined)}>
        <option value="">{t('content.common.none')}</option>
        {(field.options ?? []).map((option, index) => <option key={option} value={option}>{field.option_labels?.[index] ?? option}</option>)}
      </select></label>;
  }
  if (field.type === 'number') {
    return <label className="bb-field"><span>{label}</span><input type="number" value={typeof value === 'number' ? value : ''} onChange={e => onChange(e.target.value === '' ? undefined : Number(e.target.value))} /></label>;
  }
  if (['text', 'textarea', 'richtext', 'icon', 'url', 'email', 'color', 'date', 'image'].includes(field.type)) {
    return <label className="bb-field"><span>{label}</span><input value={typeof value === 'string' ? value : ''} onChange={e => onChange(e.target.value || undefined)}
      placeholder={field.type === 'icon' ? t('content.block_types.fields.default_icon_placeholder') : t('content.block_types.fields.default_placeholder')} /></label>;
  }
  return null;
}

function OptionsEditor({ field, onChange }: { field: FieldDefinition; onChange: (options: string[], labels: string[] | undefined) => void }) {
  const t = useContentT();
  const options = field.options ?? [];
  const labels = options.map((_, index) => field.option_labels?.[index] ?? '');
  const write = (nextOptions: string[], nextLabels: string[]) => onChange(nextOptions, nextLabels.some(Boolean) ? nextOptions.map((option, index) => nextLabels[index] || option) : undefined);
  return (
    <fieldset className="bb-options" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <legend className="bb-field" style={{ padding: 0 }}><span>{t('content.block_types.fields.options')}</span></legend>
      <p className="bb-help" style={{ margin: 0 }}>{t('content.block_types.fields.options_help')}</p>
      {options.map((option, index) => (
        <div key={index} className="bb-options__row">
          <input aria-label={t('content.block_types.fields.option_value', { number: index + 1 })} value={option} spellCheck={false} onChange={e => write(options.map((o, i) => i === index ? e.target.value : o), labels)} />
          <input aria-label={t('content.block_types.fields.option_label', { number: index + 1 })} value={labels[index]} placeholder={option} onChange={e => write(options, labels.map((l, i) => i === index ? e.target.value : l))} />
          <button type="button" className="bb-iconbtn" aria-label={t('content.block_types.fields.option_up', { number: index + 1 })} disabled={index === 0} onClick={() => write(moveArrayItem(options, index, index - 1), moveArrayItem(labels, index, index - 1))}><ArrowUp size={14} aria-hidden="true" /></button>
          <button type="button" className="bb-iconbtn" aria-label={t('content.block_types.fields.option_down', { number: index + 1 })} disabled={index === options.length - 1} onClick={() => write(moveArrayItem(options, index, index + 1), moveArrayItem(labels, index, index + 1))}><ArrowDown size={14} aria-hidden="true" /></button>
          <button type="button" className="bb-iconbtn" aria-label={t('content.block_types.fields.option_remove', { number: index + 1 })} disabled={options.length <= 1} onClick={() => write(options.filter((_, i) => i !== index), labels.filter((_, i) => i !== index))}><Trash2 size={14} aria-hidden="true" /></button>
        </div>
      ))}
      <button type="button" className="bb-btn bb-btn--small" style={{ justifySelf: 'start' }} onClick={() => write([...options, `option_${options.length + 1}`], [...labels, ''])}><Plus size={14} aria-hidden="true" /> {t('content.block_types.fields.add_option')}</button>
    </fieldset>
  );
}
