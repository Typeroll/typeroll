// What visitors see of a list: filters they choose from, and a date condition
// that keeps upcoming (or past) records in view without a new publication.
// Build output is complete without JavaScript; LIST_VIEW_RUNTIME keeps it
// current in the browser. See docs-site guides/lists.
import type { FieldDefinition } from './types.js';
import { refIds } from './page-refs.js';
import { interactionText } from './interaction-text.js';
import { isLiveList } from './live-list.js';
import { STYLE_ID_PATTERN, styleClassName } from './site-styles.js';
import { siteTimeZone } from './site-display-settings.js';

export const MAX_VISITOR_FILTERS = 6;
/** Records a dated list keeps ready behind its visible ones, so it refills as dates pass. */
export const MAX_DATED_ITEMS = 200;

export const LIST_FILTER_FIELDS: FieldDefinition[] = [
  { name: 'visitor_filters', type: 'array', label: 'Visitor filters', help: 'Visitors choose which items to see. Use a text, choice, list or reference field; a reference shows the title of the page it points to. Not used with "Items per page".',
    fields: [
      { name: 'field', type: 'text', label: 'Field' },
      { name: 'label', type: 'text', label: 'Label' },
      { name: 'control', type: 'select', label: 'Control', options: ['select', 'buttons'], option_labels: ['Menu', 'Buttons'], default: 'select' },
      { name: 'all_label', type: 'text', label: 'Text for no choice' },
      { name: 'label_visibility', type: 'select', label: 'Label', options: ['visible', 'hidden'], option_labels: ['Shown', 'Hidden (screen readers only)'], default: 'visible', help: 'A hidden label is still read out by screen readers. Name the choice in "Text for no choice" so sighted visitors see what the filter is.' },
      { name: 'order', type: 'select', label: 'Choice order', options: ['alphabetical', 'list'], option_labels: ['Alphabetical', 'List order'], default: 'alphabetical', help: 'List order: pages a reference field points to keep their order in the site (sort order), other values the order the items first show them.' },
    ] },
  { name: 'filter_empty_text', type: 'text', label: 'Text when no item matches the visitor\'s choice' },
  { name: 'filter_button_style_id', type: 'style', label: 'Filter button style', style_target: 'button', help: 'The chosen button is `&[aria-pressed="true"]` in the style\'s advanced CSS.' },
  { name: 'filter_select_style_id', type: 'style', label: 'Filter menu style', style_target: 'container', help: 'Border, padding, radius, background and text of the filter menus (`select`). Replaces their default look.' },
];

export const LIST_DATE_FIELDS: FieldDefinition[] = [
  { name: 'date_condition', type: 'select', label: 'Show by date', options: ['', 'upcoming', 'past'], option_labels: ['All', 'Upcoming', 'Past'], default: '', help: 'Items appear and disappear when their time comes, without publishing again. Without a sort field the list sorts by the start date.' },
  { name: 'date_start_field', type: 'text', label: 'Start date field' },
  { name: 'date_end_field', type: 'text', label: 'End date field (optional)', help: 'With an end date an item is upcoming until it ends, otherwise until it starts. A date without a time lasts the whole day.' },
  { name: 'hide_section_when_empty', type: 'boolean', label: 'Hide the whole section when the list is empty', default: false, help: 'Hides the section the list is in, with its heading and buttons. Outside a section only the list is hidden.' },
];

export interface VisitorFilter {
  field: string; label: string; control: 'select' | 'buttons'; allLabel: string;
  /** Read out by screen readers only. */
  labelHidden?: boolean;
  /** 'list': referenced pages by their sort order, other values by first appearance. */
  order?: 'alphabetical' | 'list';
}
export interface ListView {
  filters: VisitorFilter[];
  condition: '' | 'upcoming' | 'past';
  startField: string;
  endField: string;
  hideSection: boolean;
  /** Updates without a publication, where the site has live files. */
  live: boolean;
  emptyText: string;
  buttonClass: string;
  /** ` class` of the filter menus' style, or ''. */
  selectClass: string;
  timeZone: string;
  now: number;
}

type Values = Record<string, unknown>;
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const isOn = (value: unknown) => value === true || value === 'true';
const styleClass = (value: unknown) => STYLE_ID_PATTERN.test(text(value)) ? ` ${styleClassName(text(value))}` : '';

/** The list's view settings, or null when it has none. */
export function listView(data: Values, options: { language?: unknown; site?: { time_zone?: unknown; language?: unknown }; now?: Date; paginated?: boolean }): ListView | null {
  const language = options.language;
  const filters = options.paginated || !Array.isArray(data.visitor_filters) ? [] : data.visitor_filters
    .filter((row): row is Values => Boolean(row) && typeof row === 'object' && text((row as Values).field) !== '')
    .slice(0, MAX_VISITOR_FILTERS)
    .map((row): VisitorFilter => ({
      field: text(row.field), label: text(row.label) || text(row.field), control: row.control === 'buttons' ? 'buttons' : 'select', allLabel: text(row.all_label) || interactionText(language, 'all'),
      ...(row.label_visibility === 'hidden' ? { labelHidden: true } : {}),
      ...(row.order === 'list' ? { order: 'list' as const } : {}),
    }));
  const startField = text(data.date_start_field);
  const condition = startField && (data.date_condition === 'upcoming' || data.date_condition === 'past') ? data.date_condition : '';
  const hideSection = isOn(data.hide_section_when_empty);
  const live = isLiveList(data);
  if (!filters.length && !condition && !hideSection && !live) return null;
  return { filters, condition, startField, endField: text(data.date_end_field), hideSection, live, emptyText: text(data.filter_empty_text) || interactionText(language, 'no_matches'), buttonClass: styleClass(data.filter_button_style_id), selectClass: styleClass(data.filter_select_style_id), timeZone: siteTimeZone(options.site), now: (options.now ?? new Date()).getTime() };
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;

/** The instant a wall-clock time happens in a time zone. */
function zonedInstant(year: number, month: number, day: number, hour: number, minute: number, second: number, timeZone: string): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  const offset = (at: number) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(at)).map(part => [part.type, part.value]));
    return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second)) - at;
  };
  // The second pass settles times near a daylight saving change.
  const guess = wall - offset(wall);
  return wall - offset(guess);
}

/**
 * When a stored date or time passes, in milliseconds. A date without a time
 * passes at the end of that day; a time without an offset is the site's own.
 */
export function dateInstant(value: unknown, timeZone: string): number | null {
  const raw = value instanceof Date ? value.toISOString() : text(value);
  const day = DATE.exec(raw);
  if (day) {
    const [year, month, date] = day.slice(1).map(Number) as [number, number, number];
    if (new Date(Date.UTC(year, month - 1, date)).getUTCDate() !== date) return null;
    return zonedInstant(year, month, date + 1, 0, 0, 0, timeZone);
  }
  const local = LOCAL.exec(raw);
  if (local) {
    const [year, month, date, hour, minute, second] = local.slice(1).map(part => Number(part ?? 0)) as [number, number, number, number, number, number];
    return zonedInstant(year, month, date, hour, minute, second, timeZone);
  }
  if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)) return null;
  const at = Date.parse(raw);
  return Number.isFinite(at) ? at : null;
}

const fieldValue = (item: Values, name: string): unknown =>
  item[name] ?? (item.fields && typeof item.fields === 'object' ? (item.fields as Values)[name] : undefined);

/** When the record stops being upcoming; null when it has no usable date. */
export function itemPassesAt(item: Values, view: Pick<ListView, 'startField' | 'endField' | 'timeZone'>): number | null {
  const start = dateInstant(fieldValue(item, view.startField), view.timeZone);
  const end = view.endField ? dateInstant(fieldValue(item, view.endField), view.timeZone) : null;
  // An end before its start is a mistake; the start decides.
  return start !== null && end !== null ? Math.max(start, end) : end ?? start;
}

/**
 * The records a dated list renders. Upcoming lists leave out what has passed;
 * past lists keep upcoming records, hidden until they pass. Records without a
 * date are in neither. Other lists are returned unchanged.
 */
export function datedItems<T extends Values>(items: T[], view: ListView | null, limit: number | undefined, sorted: boolean, paginated = false): T[] {
  if (!view?.condition) return limit && limit > 0 ? items.slice(0, limit) : items;
  let dated = items.flatMap(item => {
    const passes = itemPassesAt(item, view);
    return passes !== null && (view.condition === 'past' ? !paginated || passes <= view.now : passes > view.now) ? [{ item, passes, start: dateInstant(fieldValue(item, view.startField), view.timeZone) ?? passes }] : [];
  });
  if (!sorted) dated.sort((a, b) => view.condition === 'past' ? b.start - a.start : a.start - b.start);
  if (paginated) return dated.map(entry => entry.item);
  // A past list keeps its newest records, with those about to pass ahead of them.
  if (view.condition === 'past' && dated.length > MAX_DATED_ITEMS) {
    const keep = new Set([...dated].sort((a, b) => Math.abs(a.passes - view.now) - Math.abs(b.passes - view.now)).slice(0, MAX_DATED_ITEMS));
    dated = dated.filter(entry => keep.has(entry));
  }
  return dated.slice(0, MAX_DATED_ITEMS).map(entry => entry.item);
}

/** Positions of the records that show at build time. */
export function initiallyShown(items: Values[], view: ListView, limit: number | undefined): Set<number> {
  const shown = new Set<number>();
  items.forEach((item, index) => {
    if (limit && limit > 0 && view.condition && shown.size >= limit) return;
    if (view.condition) {
      const passes = itemPassesAt(item, view);
      if (passes === null || (view.condition === 'upcoming') !== (passes > view.now)) return;
    }
    shown.add(index);
  });
  return shown;
}

export interface FilterChoice {
  value: string; label: string;
  /** The referenced page's sort order, for a filter in list order. */
  rank?: number;
}
export type PageLookup = (config: { ids: string[] }) => Values[];

/**
 * The choices every record has in every filter: [record][filter]. A field
 * that points to pages shows their titles; pages that are not public leave no
 * choice, because their id would mean nothing to a visitor.
 */
export function listChoices(items: Values[], filters: VisitorFilter[], pages?: PageLookup): FilterChoice[][][] {
  const columns = filters.map(({ field }) => {
    const expanded = (item: Values) => { const id = item[`${field}_id`], page = fieldValue(item, field); return typeof id === 'string' && page && typeof page === 'object' && !Array.isArray(page) ? [id] : null; };
    const rows = items.map(item => {
      const raw = fieldValue(item, field);
      return expanded(item) ?? (Array.isArray(raw) ? raw : [raw]).filter(entry => entry !== null && entry !== undefined && entry !== '' && typeof entry !== 'object').map(String);
    });
    const ids = refIds([...new Set(rows.flat())]);
    const found = new Map((ids.length && pages ? pages({ ids }) : []).map(page => [String(page.id), page]));
    const references = found.size > 0 || items.some(item => expanded(item) !== null);
    return rows.map(row => [...new Map(row.flatMap((value): Array<[string, FilterChoice]> => {
      const page = found.get(value);
      if (page) {
        const token = text(page.slug) || value;
        const rank = typeof page.sort_order === 'number' && Number.isFinite(page.sort_order) ? { rank: page.sort_order } : {};
        return [[token, { value: token, label: text(page.title) || value, ...rank }]];
      }
      return references ? [] : [[value, { value, label: value }]];
    })).values()]);
  });
  return items.map((_item, index) => columns.map(column => column[index]!));
}

const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Attributes of one rendered record. */
export function listItemAttributes(item: Values, index: number, view: ListView, choices: FilterChoice[][], shown: boolean): Record<string, string> {
  const attrs: Record<string, string> = { 'data-tr-item': text(item.id) || String(index) };
  const passes = view.condition ? itemPassesAt(item, view) : null;
  if (passes !== null) attrs['data-tr-passes'] = String(passes);
  choices.forEach((list, filter) => { attrs[`data-tr-f${filter}`] = JSON.stringify(list.map(choice => choice.value)); });
  if (!shown) attrs.hidden = '';
  return attrs;
}

/**
 * One filter's choices over all records: alphabetical, or in list order
 * (pages with a sort order first, by it; the rest as the records first show
 * them). Array sort is stable, so equal ranks keep reading order.
 */
export function filterOptions(choices: FilterChoice[][][], index: number, language: unknown, order: VisitorFilter['order'] = 'alphabetical'): FilterChoice[] {
  const unique = [...new Map(choices.flatMap(item => item[index] ?? []).map(choice => [choice.value, choice])).values()];
  const rank = (choice: FilterChoice) => choice.rank ?? Number.MAX_VALUE;
  if (order === 'list') return unique.sort((a, b) => rank(a) - rank(b));
  const collator = new Intl.Collator(typeof language === 'string' && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*$/.test(language) ? language : undefined, { numeric: true });
  return unique.sort((a, b) => collator.compare(a.label, b.label));
}

/** Visually hidden, still read out: no stylesheet rule, so pages without a hidden label keep their CSS. */
const HIDDEN_LABEL = ' style="position:absolute;inline-size:1px;block-size:1px;margin:-1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0"';

/** The controls of every filter. A filter with fewer than two offers nothing to choose. */
function filterControls(view: ListView, choices: FilterChoice[][][], id: string, language: unknown, live = false): string {
  const controls = view.filters.map((filter, index) => {
    const options = filterOptions(choices, index, language, filter.order);
    const hidden = filter.labelHidden ? HIDDEN_LABEL : '';
    // A live list may get its choices later.
    if (options.length < 2 && !live) return '';
    const all: FilterChoice = { value: '', label: filter.allLabel };
    if (filter.control === 'buttons') {
      return `<div class="tr-list-filter" role="group" aria-labelledby="${id}-f${index}"><span class="tr-list-filter-label" id="${id}-f${index}"${hidden}>${escape(filter.label)}</span><span class="tr-list-filter-buttons">${[all, ...options]
        .map(option => `<button type="button" class="tr-list-filter-button${view.buttonClass}" data-tr-filter="${index}" data-value="${escape(option.value)}" aria-pressed="${option.value === ''}">${escape(option.label)}</button>`).join('')}</span></div>`;
    }
    const select = view.selectClass ? ` class="${view.selectClass.trim()}"` : '';
    return `<label class="tr-list-filter"><span class="tr-list-filter-label"${hidden}>${escape(filter.label)}</span><select${select} data-tr-filter="${index}" autocomplete="off">${[all, ...options]
      .map(option => `<option value="${escape(option.value)}">${escape(option.label)}</option>`).join('')}</select></label>`;
  }).join('');
  // Controls need JavaScript; the list is complete without it.
  return controls ? `<div class="tr-list-filters" hidden>${controls}</div>` : '';
}

/** The element around a list with view settings. */
export function wrapListView(inner: string, view: ListView, input: { id: string; limit?: number; choices: FilterChoice[][][]; shown: number; language?: unknown; emptyHtml?: string; liveUrl?: string | null; liveHash?: string; liveOmit?: string; liveMost?: number; liveSince?: string; unsearched?: boolean }): string {
  const attrs = [
    ` data-tr-list="${escape(input.id)}"`,
    view.filters.length ? ` data-tr-filters="${escape(JSON.stringify(view.filters.map(filter => filter.field)))}"` : '',
    view.condition ? ` data-tr-when="${view.condition}"` : '',
    view.condition && input.limit && input.limit > 0 ? ` data-tr-limit="${input.limit}"` : '',
    input.liveUrl ? ` data-tr-live="${escape(input.liveUrl)}" data-tr-live-hash="${escape(input.liveHash ?? '')}"` : '',
    input.liveUrl && input.liveOmit ? ` data-tr-live-omit="${escape(input.liveOmit)}"${input.liveMost ? ` data-tr-live-most="${input.liveMost}"` : ''}` : '',
    input.liveUrl && input.liveSince ? ` data-tr-live-since="${escape(input.liveSince)}"` : '',
    // The text belongs to other pages and changes without this one: site search must not find this page by it.
    input.unsearched ? ' data-pagefind-ignore' : '',
    view.hideSection ? ` data-tr-hide-section="${input.shown === 0}"` : '',
    view.hideSection && input.shown === 0 ? ' hidden' : '',
  ].join('');
  const controls = filterControls(view, input.choices, input.id, input.language, Boolean(input.liveUrl));
  const status = controls ? `<p class="tr-list-no-matches" role="status"><span hidden>${escape(view.emptyText)}</span></p>` : '';
  const empty = input.emptyHtml ? `<div class="tr-list-empty"${input.shown ? ' hidden' : ''}>${input.emptyHtml}</div>` : '';
  return `<div class="tr-list-view"${attrs}>${controls}${inner}${empty}${status}</div>`;
}

const EMPTY_LIST = /\sdata-tr-hide-section="true"/;

/**
 * Hides a rendered section whose list asks for it and is empty. The list's own
 * mark is taken, so only the closest section follows it; a section with
 * several lists hides only when every list that asks is empty.
 */
export function sectionOfEmptyList(html: string): { html: string; attrs: Record<string, string> } {
  if (!/\sdata-tr-hide-section="/.test(html)) return { html, attrs: {} };
  const empty = EMPTY_LIST.test(html) && !/\sdata-tr-hide-section="false"/.test(html);
  return { html: html.replace(/\sdata-tr-hide-section="(true|false)"/g, ' data-tr-section="$1"'), attrs: { 'data-tr-list-section': '', ...(empty ? { hidden: '' } : {}) } };
}

/** Whether a list's settings need the list runtime. */
export function usesListView(data: Values): boolean {
  return listView(data, { paginated: typeof data.paginate === 'number' && data.paginate > 0 }) !== null;
}

export const LIST_VIEW_CSS = `
[data-tr-list][hidden], [data-tr-list] [data-tr-item][hidden], [data-tr-list] .tr-repeater-group[hidden], .tr-list-filters[hidden], .tr-list-empty[hidden], [data-tr-list-section][hidden] { display:none !important; }
.tr-list-filters { display:flex; flex-wrap:wrap; gap:1rem 1.5rem; align-items:end; margin-block-end:1.5rem; }
.tr-list-filter { display:flex; flex-direction:column; gap:.375rem; min-inline-size:min(100%, 14rem); }
.tr-list-filter-label { font-size:.875rem; font-weight:600; }
.tr-list-filter select { font:inherit; color:inherit; background-color:var(--color-bg, #fff); border:1px solid currentColor; border-radius:var(--radius-sm, .375rem); padding:.5rem .75rem; min-block-size:2.75rem; inline-size:100%; }
.tr-list-filter-buttons { display:flex; flex-wrap:wrap; gap:.5rem; }
.tr-list-filter-button { cursor:pointer; min-block-size:2.5rem; }
.tr-list-filter-button:not([class*=" "]) { font:inherit; color:inherit; background:transparent; border:1px solid currentColor; border-radius:999px; padding:.375rem .875rem; }
.tr-list-filter-button:not([class*=" "])[aria-pressed="true"] { background:var(--color-primary, #1f2937); border-color:var(--color-primary, #1f2937); color:var(--color-on-primary, #fff); }
.tr-list-filter :is(select, button):focus-visible { outline:2px solid currentColor; outline-offset:2px; }
.tr-list-no-matches { margin:0; }
`.trim();

/**
 * Keeps lists current in the browser. Each list is worked out on its own:
 * date condition, then the limit, then the visitor's choices. A choice is in
 * the page address (?field=value), so it can be linked to. Site code may set a
 * choice with the document event `typeroll:list-filter`
 * ({ field, value, list? }) and follow a list with `typeroll:list-change`.
 * Plain ES5.
 */
export const LIST_VIEW_RUNTIME = String.raw`(function () {
  var lists = [], timer = 0;
  function each(nodes, run) { for (var i = 0; i < nodes.length; i++) run(nodes[i], i); }
  function own(root, selector) {
    var out = [];
    each(root.querySelectorAll(selector), function (node) { if (node.closest('[data-tr-list]') === root) out.push(node); });
    return out;
  }
  function read(node, name) { try { var value = JSON.parse(node.getAttribute(name) || '[]'); return value instanceof Array ? value : []; } catch (error) { return []; } }
  function values(state, filter) {
    var out = Object.create(null);
    each(state.controls, function (control) {
      if (Number(control.getAttribute('data-tr-filter')) !== filter) return;
      if (control.tagName === 'SELECT') each(control.options, function (option) { if (option.value) out[option.value] = 1; });
      else if (control.getAttribute('data-value')) out[control.getAttribute('data-value')] = 1;
    });
    return out;
  }
  function update(state) {
    var root = state.root, now = Date.now(), when = root.getAttribute('data-tr-when'), limit = Number(root.getAttribute('data-tr-limit')) || 0;
    var current = Object.create(null), count = 0, visible = Object.create(null), shown = 0;
    each(state.items, function (item) {
      var passes = Number(item.getAttribute('data-tr-passes')), id = item.getAttribute('data-tr-item');
      var timely = !when || (item.hasAttribute('data-tr-passes') && (when === 'upcoming' ? passes > now : passes <= now));
      if (timely && !current[id]) { if (!limit || count < limit) { current[id] = 1; count++; } }
      var match = timely && !!current[id];
      for (var i = 0; match && i < state.chosen.length; i++) if (state.chosen[i] && read(item, 'data-tr-f' + i).indexOf(state.chosen[i]) < 0) match = false;
      item.hidden = !match;
      if (match && !visible[id]) { visible[id] = 1; shown++; }
    });
    each(own(root, '.tr-repeater-group'), function (group) { group.hidden = !group.querySelector('[data-tr-item]:not([hidden])'); });
    each(own(root, '.tr-carousel-dots'), function (dots) {
      var buttons = dots.children, track = dots.closest('[data-layout="carousel"]');
      var items = track ? track.querySelectorAll('.tr-carousel-track > [data-tr-item]') : [];
      if (buttons.length === items.length) each(buttons, function (button, index) { button.hidden = items[index].hidden; });
    });
    each(own(root, '.tr-list-empty'), function (empty) { empty.hidden = count > 0; });
    var none = own(root, '.tr-list-no-matches > span')[0];
    if (none) none.hidden = shown > 0 || !state.chosen.some(function (value) { return value; });
    each(state.controls, function (control) {
      var chosen = state.chosen[Number(control.getAttribute('data-tr-filter'))] || '';
      if (control.tagName === 'SELECT') control.value = chosen;
      else control.setAttribute('aria-pressed', String(control.getAttribute('data-value') === chosen));
    });
    if (root.hasAttribute('data-tr-section') || root.hasAttribute('data-tr-hide-section')) {
      var name = root.hasAttribute('data-tr-section') ? 'data-tr-section' : 'data-tr-hide-section', section = root.closest('[data-tr-list-section]');
      root.setAttribute(name, String(!count));
      root.hidden = !count;
      if (section) {
        var empty = true;
        each(section.querySelectorAll('[data-tr-section]'), function (list) { if (list.closest('[data-tr-list-section]') === section && list.getAttribute('data-tr-section') === 'false') empty = false; });
        section.hidden = empty;
      }
    }
    root.dispatchEvent(new CustomEvent('typeroll:list-change', { bubbles: true, detail: { list: root.getAttribute('data-tr-list'), choices: choices(state), visible: shown } }));
  }
  function choices(state) { var out = {}; each(state.fields, function (field, i) { if (state.chosen[i]) out[field] = state.chosen[i]; }); return out; }
  function remember(state) {
    try {
      var url = new URL(location.href);
      each(state.fields, function (field, i) { if (state.chosen[i]) url.searchParams.set(field, state.chosen[i]); else url.searchParams.delete(field); });
      history.replaceState(history.state, '', url);
    } catch (error) { /* a framed preview has no address to keep */ }
  }
  function choose(state, filter, value) {
    if (value && !values(state, filter)[value]) value = '';
    state.chosen[filter] = value;
    update(state); remember(state); schedule();
  }
  function schedule() {
    clearTimeout(timer);
    var now = Date.now(), next = 0;
    each(lists, function (state) { if (state.root.getAttribute('data-tr-when')) each(state.items, function (item) {
      var passes = Number(item.getAttribute('data-tr-passes'));
      if (passes > now && (!next || passes < next)) next = passes;
    }); });
    if (next) timer = setTimeout(refresh, Math.min(next - now + 500, 2000000000));
  }
  function refresh() { each(lists, update); schedule(); }
  function readChoices(state) {
    // The page sanitizer drops an empty value, and the choice would then read as its own text.
    each(state.controls, function (control) { if (control.tagName === 'SELECT' && control.options[0]) control.options[0].value = ''; });
    each(state.fields, function (field, i) {
      var value = state.chosen[i] || '';
      if (!value) try { value = new URL(location.href).searchParams.get(field) || ''; } catch (error) { /* no address */ }
      state.chosen[i] = value && values(state, i)[value] ? value : '';
    });
  }
  function start(root) {
    if (root.__trList) { root.__trList.items = own(root, '[data-tr-item]'); root.__trList.controls = own(root, '[data-tr-filter]'); readChoices(root.__trList); update(root.__trList); return; }
    var state = root.__trList = { root: root, items: own(root, '[data-tr-item]'), fields: read(root, 'data-tr-filters'), chosen: [], controls: own(root, '[data-tr-filter]') };
    readChoices(state);
    root.addEventListener('change', function (event) { if (event.target.matches && event.target.matches('select[data-tr-filter]') && event.target.closest('[data-tr-list]') === root) choose(state, Number(event.target.getAttribute('data-tr-filter')), event.target.value); });
    root.addEventListener('click', function (event) {
      var button = event.target.closest && event.target.closest('button[data-tr-filter]');
      if (button && button.closest('[data-tr-list]') === root) choose(state, Number(button.getAttribute('data-tr-filter')), button.getAttribute('data-value') || '');
    });
    each(own(root, '.tr-list-filters'), function (filters) { filters.hidden = false; });
    lists.push(state);
    update(state);
  }
  document.addEventListener('typeroll:list-filter', function (event) {
    var detail = event.detail || {};
    each(lists, function (state) {
      if (detail.list && state.root.getAttribute('data-tr-list') !== detail.list) return;
      var filter = state.fields.indexOf(detail.field);
      if (filter >= 0) choose(state, filter, String(detail.value || ''));
    });
  });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') refresh(); });
  function init() { each(document.querySelectorAll('[data-tr-list]'), start); schedule(); }
  document.addEventListener('typeroll:list-updated', init);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();`;
