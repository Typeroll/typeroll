// Forms 2.0 field-block family (`form/*`). Steps in a funnel are ordinary
// Block[] trees; these blocks are the input leaves. Everything renders as
// NATIVE HTML elements styled via the shared --form-* tokens — no JS
// widgets where the platform can do without (the slider's value readout
// is handled by the forms runtime; the help block is a plain <details>).
//
// Conventions every input block follows:
//   - `name` is the wire name (input name= / submission key).
//   - input id = `ff-{name}` and the label points at it.
//   - `required` renders as data-required="{{required}}" — HTML's bare
//     `required` attribute can't be conditionally emitted by the template
//     engine (presence = true, so required="false" would still block).
//     The forms runtime promotes data-required to the real property; the
//     server validates regardless, so the no-JS path stays correct.
//   - a required text field, text area or select also carries
//     aria-required="true" (`aria_required`, derived in render-blocks.ts), so
//     its static markup says so before the runtime runs. Not the native
//     attribute: hidden steps stay in the one <form>, and only the runtime
//     keeps their required controls out of validation.
//   - every field carries an empty error slot the runtime/server fills:
//     <p class="form-field-error" data-error-for="{name}" hidden></p>
//
// See docs/plans/forms-funnels.md.

import type { BlockPart } from './block-parts.js';
import type { BlockType, FieldDefinition } from './types.js';

const ISO_EPOCH = '1970-01-01T00:00:00.000Z';

// Block parts (docs/plans/block-parts.md): the elements of a field a site
// styles with its style library instead of CSS against this markup. The root
// (`.form-field`) is not a part; it takes `style_id`. Focus outlines stay the platform's: no style
// property sets an outline. The error message and the invalid border read
// --form-error-color; a style chosen for the error part replaces the
// message's colour, and an input style that sets a border also replaces the
// invalid border colour (part styles outrank the block's state rules).

/** The field's label (text inputs, select, slider). */
const LABEL_PART: BlockPart = { name: 'label', label: 'Label', selector: 'label', target: 'text' };
/** A group's question. */
const LEGEND_PART: BlockPart = { name: 'label', label: 'Label', selector: 'legend', target: 'text' };
/** The input box, on --form-field-bg (the surface colour by default). */
const INPUT_PART: BlockPart = { name: 'input', label: 'Input', selector: '.form-input', target: 'container', color: 'text', background: 'surface' };
const HELP_PART: BlockPart = { name: 'help', label: 'Help text', selector: '.form-field-help', target: 'text', color: 'text_light' };
const ERROR_PART: BlockPart = { name: 'error', label: 'Error message', selector: '.form-field-error', target: 'text' };
/** One answer of a radio or checkbox group: the row, its mark and its text. */
const CHOICE_PARTS: BlockPart[] = [
  { name: 'choice', label: 'Choice row', selector: '.form-choice', target: 'container' },
  { name: 'choice_mark', label: 'Choice mark', selector: '.form-choice > input', target: 'container', decorative: true },
  { name: 'choice_label', label: 'Choice text', selector: '.form-choice > span', target: 'text' },
];
const TEXT_FIELD_PARTS: BlockPart[] = [LABEL_PART, INPUT_PART, HELP_PART, ERROR_PART];

/** Shared styles emitted once per bundle via the form/text block. */
const FIELD_BASE_CSS = `
.form-field { display: flex; flex-direction: column; gap: 0.35rem; margin: 0 0 1.1rem; min-width: 0; }
.form-field > label { font-weight: 600; font-size: 0.95rem; color: var(--form-label-color, var(--color-text, inherit)); }
.form-field-help { margin: 0; font-size: 0.85rem; color: var(--color-text-light, #6b7280); }
.form-field-error { margin: 0; font-size: 0.85rem; font-weight: 600; color: var(--form-error-color, #b3261e); }
.form-input {
  font: inherit; color: inherit; width: 100%; min-width: 0; max-width: 100%; box-sizing: border-box;
  background: var(--form-field-bg, var(--color-surface, #fff));
  border: var(--form-field-border, 1px solid rgba(0,0,0,0.18));
  border-radius: var(--form-field-radius, 0.5rem);
  padding: var(--form-field-pad, 0.65rem 0.85rem);
}
.form-input:focus-visible { outline: 2px solid var(--form-focus-color, var(--color-primary, #1a1a2e)); outline-offset: 1px; }
.form-input[type="date"] { -webkit-appearance: none; appearance: none; min-inline-size: 0; inline-size: 100%; }
.form-input[type="date"]::-webkit-date-and-time-value { min-width: 0; text-align: start; }
/* The invalid state wins over any style chosen for the input (part styles reach (2,1,0)). */
.form-field[data-invalid] .form-input:not(#\\#):not(#\\#):not(#\\#) { border-color: var(--form-error-color, #b3261e); }
`.trim();

function inputBlock(args: {
  id: string;
  name: string;
  label: string;
  inputType: string;
  icon: string;
  extraSchema?: BlockType['schema'];
  extraAttrs?: string;
}): BlockType {
  return {
    id: args.id,
    name: args.name,
    label: args.label,
    icon: args.icon,
    category: 'content',
    container: false,
    parts: TEXT_FIELD_PARTS,
    schema: [
      { name: 'name', type: 'text', label: 'Field name (wire name)', required: true },
      { name: 'label', type: 'text', label: 'Label', required: true },
      { name: 'placeholder', type: 'text', label: 'Placeholder' },
      { name: 'help', type: 'text', label: 'Help text' },
      { name: 'required', type: 'boolean', label: 'Required', default: false },
      ...(args.extraSchema ?? []),
    ],
    template: `<div data-block="${args.name}" class="form-field" data-field="{{name}}">
  <label for="ff-{{name}}">{{label}}</label>
  <input class="form-input" id="ff-{{name}}" name="{{name}}" type="${args.inputType}" placeholder="{{placeholder}}" data-required="{{required}}"{{#aria_required}} aria-required="true"{{/aria_required}}${args.extraAttrs ?? ''} />
  <p class="form-field-help">{{help}}</p>
  <p class="form-field-error" data-error-for="{{name}}" hidden></p>
</div>`,
    styles: '',
    origin: 'core',
    created_at: ISO_EPOCH,
  };
}

const formText: BlockType = {
  ...inputBlock({ id: 'form/text', name: 'form_text', label: 'Text field', inputType: 'text', icon: 'type' }),
  // Base CSS rides on the most common block so it ships once per bundle.
  styles: FIELD_BASE_CSS,
};
const formEmail = inputBlock({ id: 'form/email', name: 'form_email', label: 'Email field', inputType: 'email', icon: 'mail', extraAttrs: ' autocomplete="email" inputmode="email"' });
const formPhone = inputBlock({ id: 'form/phone', name: 'form_phone', label: 'Phone field', inputType: 'tel', icon: 'phone', extraAttrs: ' autocomplete="tel" inputmode="tel"' });
const formUrl = inputBlock({ id: 'form/url', name: 'form_url', label: 'URL field', inputType: 'url', icon: 'link' });
const formNumber = inputBlock({
  id: 'form/number', name: 'form_number', label: 'Number field', inputType: 'number', icon: 'plus',
  extraSchema: [
    { name: 'min', type: 'number', label: 'Min' },
    { name: 'max', type: 'number', label: 'Max' },
  ],
  extraAttrs: ' min="{{min}}" max="{{max}}"',
});

const formTextarea: BlockType = {
  id: 'form/textarea',
  name: 'form_textarea',
  label: 'Text area',
  icon: 'file-text',
  category: 'content',
  container: false,
  parts: TEXT_FIELD_PARTS,
  schema: [
    { name: 'name', type: 'text', label: 'Field name (wire name)', required: true },
    { name: 'label', type: 'text', label: 'Label', required: true },
    { name: 'placeholder', type: 'text', label: 'Placeholder' },
    { name: 'help', type: 'text', label: 'Help text' },
    { name: 'required', type: 'boolean', label: 'Required', default: false },
    { name: 'rows', type: 'number', label: 'Rows', default: 4 },
  ],
  template: `<div data-block="form_textarea" class="form-field" data-field="{{name}}">
  <label for="ff-{{name}}">{{label}}</label>
  <textarea class="form-input" id="ff-{{name}}" name="{{name}}" rows="{{rows}}" placeholder="{{placeholder}}" data-required="{{required}}"{{#aria_required}} aria-required="true"{{/aria_required}}></textarea>
  <p class="form-field-help">{{help}}</p>
  <p class="form-field-error" data-error-for="{{name}}" hidden></p>
</div>`,
  // field-sizing is progressive enhancement (autosize where supported)
  styles: `[data-block="form_textarea"] textarea { resize: vertical; field-sizing: content; min-height: 5.5rem; }`,
  origin: 'core',
  created_at: ISO_EPOCH,
};

function choicesBlock(args: {
  id: string; name: string; label: string; icon: string;
  markup: 'select' | 'radio' | 'checkbox';
  template: string; styles?: string;
}): BlockType {
  return {
    id: args.id,
    name: args.name,
    label: args.label,
    icon: args.icon,
    category: 'content',
    container: false,
    parts: args.markup === 'select' ? TEXT_FIELD_PARTS : [LEGEND_PART, ...CHOICE_PARTS, HELP_PART, ERROR_PART],
    schema: [
      { name: 'name', type: 'text', label: 'Field name (wire name)', required: true },
      { name: 'label', type: 'text', label: 'Label', required: true },
      { name: 'help', type: 'text', label: 'Help text' },
      { name: 'required', type: 'boolean', label: 'Required', default: false },
      {
        name: 'choices', type: 'choices', label: 'Choices', choices_markup: args.markup,
        fields: [
          { name: 'value', type: 'text', label: 'Value' },
          { name: 'label', type: 'text', label: 'Label' },
        ],
      },
    ],
    template: args.template,
    styles: args.styles ?? '',
    origin: 'core',
    created_at: ISO_EPOCH,
  };
}

const formSelectBase = choicesBlock({
  id: 'form/select', name: 'form_select', label: 'Select', icon: 'chevron-down', markup: 'select',
  template: `<div data-block="form_select" class="form-field" data-field="{{name}}">
  <label for="ff-{{name}}">{{label}}</label>
  <select class="form-input" id="ff-{{name}}" name="{{name}}" data-required="{{required}}"{{#aria_required}} aria-required="true"{{/aria_required}}>{{{choices_options_html}}}</select>
  <p class="form-field-help">{{help}}</p>
  <p class="form-field-error" data-error-for="{{name}}" hidden></p>
</div>`,
});
/**
 * Render version 30: the first, unselectable answer shows `placeholder`
 * (renderChoicesHtml). Before, it was always empty, also when a form created
 * from a `fields` list stored a placeholder on the select.
 */
const formSelect: BlockType = {
  ...formSelectBase,
  schema: [
    ...formSelectBase.schema.slice(0, 2),
    { name: 'placeholder', type: 'text', label: 'Placeholder', help: 'Shown until an answer is chosen, such as "Choose…". It cannot be chosen and sends nothing.', min_render_version: 30 },
    ...formSelectBase.schema.slice(2),
  ],
};

const GROUP_CSS = `
.form-choice { display: flex; align-items: center; gap: 0.5rem; padding: 0.25rem 0; }
.form-choice input { width: 1.05rem; height: 1.05rem; accent-color: var(--form-accent-color, var(--color-primary, #1a1a2e)); }
`.trim();

/**
 * Render version 16: a group's answers can sit in a row and wrap (precedent
 * navigation_links.direction). The help and error lines keep their own row.
 */
const DIRECTION_FIELD: FieldDefinition = { name: 'direction', type: 'select', label: 'Answers', options: ['column', 'row'], option_labels: ['One per line', 'Side by side'], default: 'column', min_render_version: 16 };
const groupDirectionCss = (name: string) => `[data-block="${name}"][data-direction="row"] { flex-flow: row wrap; column-gap: 1.25rem; }
[data-block="${name}"][data-direction="row"] > :is(.form-field-help, .form-field-error) { flex-basis: 100%; }`;
function withDirection(block: BlockType): BlockType {
  return {
    ...block,
    schema: [...block.schema, DIRECTION_FIELD],
    render_versions: [{
      from: 16,
      template: block.template!.replace(' data-field="{{name}}"', ' data-field="{{name}}" data-direction="{{direction}}"'),
      styles: `${block.styles}\n${groupDirectionCss(block.name)}`,
    }],
  };
}

const formRadioGroup = choicesBlock({
  id: 'form/radio_group', name: 'form_radio_group', label: 'Radio group', icon: 'circle-check', markup: 'radio',
  template: `<fieldset data-block="form_radio_group" class="form-field" data-field="{{name}}">
  <legend>{{label}}</legend>
  {{{choices_options_html}}}
  <p class="form-field-help">{{help}}</p>
  <p class="form-field-error" data-error-for="{{name}}" hidden></p>
</fieldset>`,
  styles: `[data-block="form_radio_group"] { border: 0; padding: 0; margin: 0 0 1.1rem; }
[data-block="form_radio_group"] legend { font-weight: 600; font-size: 0.95rem; padding: 0 0 0.35rem; }
${GROUP_CSS}`,
});
const formRadioGroupV16 = withDirection(formRadioGroup);

const formCheckboxGroup = choicesBlock({
  id: 'form/checkbox_group', name: 'form_checkbox_group', label: 'Checkbox group', icon: 'check', markup: 'checkbox',
  template: `<fieldset data-block="form_checkbox_group" class="form-field" data-field="{{name}}">
  <legend>{{label}}</legend>
  {{{choices_options_html}}}
  <p class="form-field-help">{{help}}</p>
  <p class="form-field-error" data-error-for="{{name}}" hidden></p>
</fieldset>`,
  styles: `[data-block="form_checkbox_group"] { border: 0; padding: 0; margin: 0 0 1.1rem; }
[data-block="form_checkbox_group"] legend { font-weight: 600; font-size: 0.95rem; padding: 0 0 0.35rem; }`,
});
const formCheckboxGroupV16 = withDirection(formCheckboxGroup);

const formToggle: BlockType = {
  id: 'form/toggle',
  name: 'form_toggle',
  label: 'Toggle',
  icon: 'check',
  category: 'content',
  container: false,
  // The switch's on/off colours are --form-toggle-off and --form-accent-color;
  // a track style with a background replaces both (the knob still moves).
  parts: [
    { name: 'choice', label: 'Toggle row', selector: '.form-toggle', target: 'container' },
    { name: 'track', label: 'Switch', selector: '.form-toggle-track', target: 'container', decorative: true },
    { name: 'label', label: 'Label', selector: '.form-toggle > span:last-child', target: 'text' },
    HELP_PART,
    ERROR_PART,
  ],
  schema: [
    { name: 'name', type: 'text', label: 'Field name (wire name)', required: true },
    { name: 'label', type: 'text', label: 'Label', required: true },
    { name: 'help', type: 'text', label: 'Help text' },
  ],
  // A checkbox styled as a switch — pure CSS, no JS.
  template: `<div data-block="form_toggle" class="form-field form-field--inline" data-field="{{name}}">
  <label class="form-toggle">
    <input type="checkbox" id="ff-{{name}}" name="{{name}}" value="yes" />
    <span class="form-toggle-track" aria-hidden="true"></span>
    <span>{{label}}</span>
  </label>
  <p class="form-field-help">{{help}}</p>
  <p class="form-field-error" data-error-for="{{name}}" hidden></p>
</div>`,
  styles: `
[data-block="form_toggle"] .form-toggle { display: inline-flex; align-items: center; gap: 0.6rem; cursor: pointer; }
[data-block="form_toggle"] input { position: absolute; opacity: 0; width: 1px; height: 1px; }
[data-block="form_toggle"] .form-toggle-track {
  flex: 0 0 auto; width: 2.4rem; height: 1.35rem; border-radius: 999px;
  background: var(--form-toggle-off, rgba(0,0,0,0.25)); position: relative; transition: background .15s ease;
}
[data-block="form_toggle"] .form-toggle-track::after {
  content: ""; position: absolute; top: 0.15rem; left: 0.15rem; width: 1.05rem; height: 1.05rem;
  border-radius: 50%; background: #fff; transition: transform .15s ease;
}
[data-block="form_toggle"] input:checked + .form-toggle-track { background: var(--form-accent-color, var(--color-primary, #1a1a2e)); }
[data-block="form_toggle"] input:checked + .form-toggle-track::after { transform: translateX(1.05rem); }
[data-block="form_toggle"] input:focus-visible + .form-toggle-track { outline: 2px solid var(--form-focus-color, var(--color-primary, #1a1a2e)); outline-offset: 2px; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

const formSlider: BlockType = {
  id: 'form/slider',
  name: 'form_slider',
  label: 'Slider',
  icon: 'minus',
  category: 'content',
  container: false,
  parts: [
    LABEL_PART,
    { name: 'value', label: 'Value', selector: '.form-slider-value', target: 'text' },
    HELP_PART,
    ERROR_PART,
  ],
  schema: [
    { name: 'name', type: 'text', label: 'Field name (wire name)', required: true },
    { name: 'label', type: 'text', label: 'Label', required: true },
    { name: 'min', type: 'number', label: 'Min', default: 0 },
    { name: 'max', type: 'number', label: 'Max', default: 100 },
    { name: 'step', type: 'number', label: 'Step', default: 1 },
    { name: 'unit', type: 'text', label: 'Unit suffix (e.g. "kr")' },
    { name: 'help', type: 'text', label: 'Help text' },
  ],
  // The forms runtime mirrors the value into .form-slider-value (no-JS
  // fallback: the native control still works, the readout stays empty).
  template: `<div data-block="form_slider" class="form-field" data-field="{{name}}" data-unit="{{unit}}">
  <label for="ff-{{name}}">{{label}} <output class="form-slider-value" for="ff-{{name}}"></output></label>
  <input type="range" id="ff-{{name}}" name="{{name}}" min="{{min}}" max="{{max}}" step="{{step}}" />
  <p class="form-field-help">{{help}}</p>
  <p class="form-field-error" data-error-for="{{name}}" hidden></p>
</div>`,
  styles: `
[data-block="form_slider"] input[type="range"] { width: 100%; accent-color: var(--form-accent-color, var(--color-primary, #1a1a2e)); }
[data-block="form_slider"] .form-slider-value { font-weight: 700; margin-left: 0.4rem; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

const formDate = inputBlock({ id: 'form/date', name: 'form_date', label: 'Date field', inputType: 'date', icon: 'calendar' });
/** A time of day (HH:MM), as the Forms manager's "time" field type. New in Core 0.3.96, so it renders the same on every render version. */
const formTime = inputBlock({ id: 'form/time', name: 'form_time', label: 'Time field', inputType: 'time', icon: 'clock' });

const formHeading: BlockType = {
  id: 'form/heading',
  name: 'form_heading',
  label: 'Form section heading',
  icon: 'heading',
  category: 'content',
  container: false,
  parts: [
    { name: 'heading', label: 'Heading', selector: 'h3', target: 'heading' },
    { name: 'description', label: 'Intro line', selector: 'p', target: 'text', color: 'text_light' },
  ],
  schema: [
    { name: 'text', type: 'text', label: 'Heading', required: true },
    { name: 'description', type: 'text', label: 'Intro line' },
  ],
  template: `<div data-block="form_heading" class="form-section-heading">
  <h3>{{text}}</h3>
  <p>{{description}}</p>
</div>`,
  // Render version 16: the heading and intro line carry classes.
  render_versions: [{ from: 16, template: `<div data-block="form_heading" class="form-section-heading">
  <h3 class="form-section-title">{{text}}</h3>
  <p class="form-section-description">{{description}}</p>
</div>` }],
  styles: `
[data-block="form_heading"] h3 { margin: 1.4rem 0 0.2rem; font-size: 1.15rem; }
[data-block="form_heading"] p { margin: 0 0 0.8rem; color: var(--color-text-light, #6b7280); }
[data-block="form_heading"] p:empty { display: none; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

const formHelp: BlockType = {
  id: 'form/help',
  name: 'form_help',
  label: 'Expandable help',
  icon: 'circle-help',
  category: 'content',
  container: false,
  parts: [
    { name: 'summary', label: 'Question', selector: 'summary', target: 'text' },
    { name: 'body', label: 'Help content', selector: '.form-help-body', target: 'text' },
    { name: 'link', label: 'Links', selector: '.form-help-body a', target: 'link' },
  ],
  schema: [
    { name: 'summary', type: 'text', label: 'Question / summary', required: true },
    { name: 'body', type: 'richtext', label: 'Help content' },
  ],
  // Native <details> — zero JS.
  template: `<details data-block="form_help" class="form-help">
  <summary>{{summary}}</summary>
  <div class="form-help-body">{{{body}}}</div>
</details>`,
  styles: `
[data-block="form_help"] { margin: 0 0 1.1rem; border: var(--form-field-border, 1px solid rgba(0,0,0,0.18)); border-radius: var(--form-field-radius, 0.5rem); padding: 0.6rem 0.85rem; }
[data-block="form_help"] summary { cursor: pointer; font-weight: 600; font-size: 0.95rem; }
[data-block="form_help"] .form-help-body { padding-top: 0.5rem; font-size: 0.9rem; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

const formConsent: BlockType = {
  id: 'form/consent',
  name: 'form_consent',
  label: 'Consent checkbox',
  icon: 'shield-check',
  category: 'content',
  container: false,
  parts: [
    { name: 'choice', label: 'Checkbox row', selector: '.form-choice', target: 'container' },
    { name: 'choice_mark', label: 'Checkbox', selector: '.form-choice > input', target: 'container', decorative: true },
    { name: 'text', label: 'Consent text', selector: '.form-consent-text', target: 'text' },
    { name: 'link', label: 'Links', selector: '.form-consent-text a', target: 'link' },
    ERROR_PART,
  ],
  schema: [
    { name: 'name', type: 'text', label: 'Field name (wire name)', required: true, default: 'consent' },
    { name: 'text', type: 'richtext', label: 'Consent text (may contain links)', required: true },
  ],
  template: `<div data-block="form_consent" class="form-field form-field--inline" data-field="{{name}}">
  <label class="form-choice">
    <input type="checkbox" id="ff-{{name}}" name="{{name}}" value="yes" data-required="true" />
    <span class="form-consent-text">{{{text}}}</span>
  </label>
  <p class="form-field-error" data-error-for="{{name}}" hidden></p>
</div>`,
  styles: `
[data-block="form_consent"] .form-choice { align-items: flex-start; }
[data-block="form_consent"] input { margin-top: 0.2rem; width: 1.05rem; height: 1.05rem; accent-color: var(--form-accent-color, var(--color-primary, #1a1a2e)); }
[data-block="form_consent"] .form-consent-text { font-size: 0.9rem; }
[data-block="form_consent"] .form-consent-text p { margin: 0; }
`.trim(),
  origin: 'core',
  created_at: ISO_EPOCH,
};

const formHidden: BlockType = {
  id: 'form/hidden',
  name: 'form_hidden',
  label: 'Hidden field',
  icon: 'eye',
  category: 'content',
  container: false,
  schema: [
    { name: 'name', type: 'text', label: 'Field name (wire name)', required: true, help: 'A utm_* name (utm_source, utm_campaign, …) is filled from the same parameter in the page address.' },
    { name: 'value', type: 'text', label: 'Value', help: 'Sent as is, or for a utm_* field when the page address has no such parameter.' },
  ],
  template: `<input data-block="form_hidden" type="hidden" name="{{name}}" value="{{value}}" />`,
  styles: '',
  origin: 'core',
  created_at: ISO_EPOCH,
};

/** form/boolean's visitor-facing texts: field, editor label, English default (also the formMessage key's English text). */
export const BOOLEAN_LABELS = [
  ['yes_label', 'Yes answer', 'Yes', 'yes'],
  ['no_label', 'No answer', 'No', 'no'],
  ['clear_label', 'Clear answer button', 'Clear answer', 'clear_answer'],
] as const;

const formBoolean: BlockType = {
  id: 'form/boolean', name: 'form_boolean', label: 'Yes / No answer', icon: 'circle-check', category: 'content', container: false,
  parts: [
    LEGEND_PART,
    { name: 'choice', label: 'Answer row', selector: 'label', target: 'container' },
    { name: 'choice_mark', label: 'Answer mark', selector: 'label > input', target: 'container', decorative: true },
    { name: 'clear_button', label: 'Clear answer button', selector: 'button', target: 'button' },
    { name: 'choice_label', label: 'Answer text', selector: '.form-boolean-text', target: 'text', min_render_version: 16 },
    HELP_PART,
    ERROR_PART,
  ],
  schema: [
    { name: 'name', type: 'text', label: 'Field name', required: true },
    { name: 'label', type: 'text', label: 'Question', required: true },
    { name: 'required', type: 'boolean', label: 'Required', default: false },
    { name: 'help', type: 'text', label: 'Help text' },
    // Render version 16. Left at the English default, a form speaks the
    // site's language (formMessage, see render-form.ts).
    ...BOOLEAN_LABELS.map(([name, label, text]): FieldDefinition => ({ name, type: 'text', label, default: text, min_render_version: 16 })),
  ],
  template: `<fieldset data-block="form_boolean" class="form-field" data-field="{{name}}">
    <legend>{{label}}</legend>
    <label><input type="radio" name="{{name}}" value="true" data-required="{{required}}" /> Yes</label>
    <label><input type="radio" name="{{name}}" value="false" data-required="{{required}}" /> No</label>
    <button type="button" data-clear-answer="{{name}}">Clear answer</button>
    <p class="form-field-help">{{help}}</p><p class="form-field-error" data-error-for="{{name}}" hidden></p>
  </fieldset>`,
  styles: `[data-block="form_boolean"]{border:0;padding:0}[data-block="form_boolean"] legend{font-weight:600}[data-block="form_boolean"] label{display:flex;gap:.65rem;align-items:center;min-height:44px}[data-block="form_boolean"] button{font:inherit;min-height:44px;align-self:start}`,
  // Render version 16: the answers and the button carry classes and their
  // texts come from the block (localized by the form, see render-form.ts).
  render_versions: [{ from: 16, template: `<fieldset data-block="form_boolean" class="form-field" data-field="{{name}}">
    <legend>{{label}}</legend>
    <label class="form-boolean-choice"><input type="radio" name="{{name}}" value="true" data-required="{{required}}" /> <span class="form-boolean-text">{{yes_label}}</span></label>
    <label class="form-boolean-choice"><input type="radio" name="{{name}}" value="false" data-required="{{required}}" /> <span class="form-boolean-text">{{no_label}}</span></label>
    <button type="button" class="form-boolean-clear" data-clear-answer="{{name}}">{{clear_label}}</button>
    <p class="form-field-help">{{help}}</p><p class="form-field-error" data-error-for="{{name}}" hidden></p>
  </fieldset>` }],
  origin: 'core', created_at: ISO_EPOCH,
};

/**
 * Render version 16: a field takes the full row, half, a third or two thirds
 * of it, so short fields (first and last name) sit side by side. Fields that
 * share a row wrap below each other where the form is too narrow for them,
 * and a field alone in its row fills it. The layout rules are the form
 * shell's (formShellCss in render-form.ts).
 */
const WIDTH_FIELD: FieldDefinition = {
  name: 'width', type: 'select', label: 'Width', options: ['full', 'half', 'third', 'two-thirds'],
  option_labels: ['Full row', 'Half', 'One third', 'Two thirds'], default: 'full', min_render_version: 16,
  help: 'Fields next to each other share a row when it fits; on narrow screens each takes the full row.',
};
function withWidth(block: BlockType): BlockType {
  if (!block.template?.includes('class="form-field')) return block;
  const v16 = blockV16Template(block);
  return {
    ...block,
    schema: [...block.schema, WIDTH_FIELD],
    render_versions: [
      ...(block.render_versions ?? []).filter(entry => entry.from !== 16),
      { ...(block.render_versions ?? []).find(entry => entry.from === 16), from: 16, template: v16.replace(' data-field="{{name}}"', ' data-field="{{name}}" data-width="{{width}}"') },
    ],
  };
}
function blockV16Template(block: BlockType): string {
  return block.render_versions?.find(entry => entry.from === 16)?.template ?? block.template!;
}

export const FORM_BLOCK_TYPES: BlockType[] = [
  formText,
  formEmail,
  formPhone,
  formUrl,
  formNumber,
  formTextarea,
  formSelect,
  formRadioGroupV16,
  formBoolean,
  formCheckboxGroupV16,
  formToggle,
  formSlider,
  formDate,
  formTime,
  formHeading,
  formHelp,
  formConsent,
  formHidden,
]
  // The root (the field's flex column, the help box) takes a named style the
  // way core/container does: parts never reach the root.
  .map((block): BlockType => block.template?.includes('class="form-field') || block.id === 'form/help'
    ? { ...block, schema: [...block.schema, { name: 'style_id', type: 'style', label: block.id === 'form/help' ? 'Help box style' : 'Field style', style_target: 'container', editor_group: 'content' }] }
    : block)
  .map((block): BlockType => block.schema.some(field => field.name === 'name') && block.id !== 'form/hidden'
    ? { ...block, schema: [...block.schema, { name: 'required_message', type: 'text', label: 'Required field message', help: 'Optional. Uses the site language default when empty.' }] }
    : block)
  .map(withWidth);



/** Complete transitive field stylesheet for forms referenced by core/form. */
export const FORM_BLOCKS_CSS = FORM_BLOCK_TYPES
  .filter((blockType) => !!blockType.styles)
  .map((blockType) => `/* ${blockType.id} */\n${blockType.styles}`)
  .join('\n\n');

/**
 * Render version 29 (formShellCss): field outlines and an unchecked toggle
 * reach 3:1 against the field and the page (WCAG 1.4.11). Before, the
 * outline was 18% black (1.5:1 on white) and the toggle a 25% black track
 * with a white knob (1.8:1). The outline is now 85% of the text colour,
 * which keeps 3:1 wherever the text itself reaches 4.5:1 (form-controls test);
 * an unchecked toggle is a ring with a smaller knob in the text colour, and a
 * checked one stays filled with a white knob, so the state shows by shape.
 * A site's own --form-field-border and --form-toggle-off still apply.
 */
export const FORM_CONTROLS_CSS_V29 = `
.form-input { border: var(--form-field-border, 1px solid color-mix(in srgb, currentColor 85%, transparent)); }
[data-block="form_toggle"] input:not(:checked) + .form-toggle-track { background: var(--form-toggle-off, transparent); box-shadow: inset 0 0 0 2px currentColor; }
[data-block="form_toggle"] input:not(:checked) + .form-toggle-track::after { background: currentColor; transform: scale(0.7); }
`.trim();

/**
 * Render version 31 (formShellCss): a select (form/select) is as tall as the
 * text fields beside it. Safari, on iPhone too, draws a select with a border
 * or background in its own compact style that ignores the field's padding
 * (about 23px tall next to 48px text fields), and Chromium draws it a few
 * pixels shorter. The select now drops the browser's own drawing, so the
 * field's padding, border and radius apply as on a text field, and gets a
 * chevron in the text colour. In forced colours (Windows contrast themes)
 * the browser's own select is kept, as it always shows its arrow.
 */
export const FORM_SELECT_CSS_V31 = `
select.form-input {
  -webkit-appearance: none; appearance: none;
  padding-inline-end: 2.5rem;
  background-image: linear-gradient(45deg, transparent 50%, currentColor 50%), linear-gradient(135deg, currentColor 50%, transparent 50%);
  background-position: calc(100% - 1.3rem) 50%, calc(100% - 1rem) 50%;
  background-size: 0.3rem 0.3rem;
  background-repeat: no-repeat;
}
@media (forced-colors: active) { select.form-input { -webkit-appearance: auto; appearance: auto; background-image: none; padding-inline-end: 0.85rem; } }
`.trim();

/**
 * Render version 31 (formShellCss): a consent checkbox is 24px with a row at
 * least 44px tall, and the whole row (box and text) toggles it, so it is easy
 * to hit on a phone. Before, the box was about 17px. A field that validation
 * focuses (the first one left empty or invalid) stops 3.5rem below the top of
 * the window, or below a sticky header (which sets scroll-padding-top), so its
 * label stays in view instead of being cut off at the top edge. A time field
 * (form/time) fills its row on iPhone, as a date field does.
 */
export const FORM_FIELD_TOUCH_CSS_V31 = `
.form-field :is(input, select, textarea) { scroll-margin-top: 3.5rem; }
.form-input[type="time"] { -webkit-appearance: none; appearance: none; min-inline-size: 0; inline-size: 100%; }
.form-input[type="time"]::-webkit-date-and-time-value { min-width: 0; text-align: start; }
[data-block="form_consent"] .form-choice { box-sizing: border-box; min-height: 2.75rem; padding-block: 0.625rem; gap: 0.75rem; }
[data-block="form_consent"] .form-choice > input { flex: none; width: 1.5rem; height: 1.5rem; margin: 0; }
`.trim();
