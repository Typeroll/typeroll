// Lists that update without a publication. The published page shows the list
// as of its publication and the browser then reads the newest items from a
// public file (`<live base>/_list-<key>.json`) that the portal writes when a
// record is saved (portal lib/live-lists.ts).
//
// The items arrive as rendered markup, so they look like the published ones.
// They are cleaned again in the browser: a live file may never run script.
import type { Block, FieldDefinition } from './types.js';
import { DYNAMIC_TEMPLATE_LISTS_RENDER_VERSION, resolveRenderVersion } from './render-version.js';
import { liveBaseUrlOf } from './site-field-blocks.js';

export const MAX_LIVE_ITEMS = 100;
export const LIVE_LIST_PREFIX = '_list-';
/** Pages that share a template, header or footer before its lists are dynamic: fewer are simply built again. */
export const SHARED_LIST_MIN_PAGES = 50;

export const LIST_LIVE_FIELD: FieldDefinition = {
  name: 'live_updates', type: 'boolean', label: 'Update without publishing', default: false,
  help: 'Saved records show on the website within about a minute. A record with its own page enters the list when the site is published. Needs a media host, a content type, and a list without pages, groups or a carousel. From render version 38 a list in a page template that many pages use follows each publication by itself, without this.',
};

type Values = Record<string, unknown>;
const isOn = (value: unknown) => value === true || value === 'true';
/**
 * `live_updates` of a list that follows publications, not saves: its file
 * holds published records only. Set by `shareRecordLists`, never by an editor.
 */
const FOLLOWS_PUBLICATION = 'publication';
export const followsPublication = (data: Values): boolean => data.live_updates === FOLLOWS_PUBLICATION;

/** Whether a list's settings let it update without a publication. */
export function isLiveList(data: Values): boolean {
  return (isOn(data.live_updates) || followsPublication(data)) && data.source_type === 'pages' && typeof data.content_type === 'string' && data.content_type !== '' && data.content_type !== 'page'
    && !(typeof data.paginate === 'number' && data.paginate > 0) && !String(data.group_by ?? '').trim()
    && !(data.exclude_current === true && Array.isArray(data.visitor_filters) && data.visitor_filters.length > 0) && data.layout !== 'carousel' && data.layout !== 'marquee';
}

/** Why a list that asks for live updates does not get them, for editors and agents. */
export function liveListProblem(data: Values): string | null {
  if (!isOn(data.live_updates) || isLiveList(data)) return null;
  return 'Update without publishing needs a list of one content type (not ordinary pages) without pagination, groups or a carousel, and not both visitor filters and "Exclude current Page". The list changes at the next publication.';
}

/**
 * The lists of a page template, header or footer that many pages share. Such
 * a page is not built again when a record joins the list: it keeps the items
 * it was built with, and the browser reads the current ones from the list's
 * file. Without this, one news item rebuilds every article that shows "More
 * news". From render version 38 every list that can be live is; before it,
 * only those set to update without a publication.
 *
 * Only a list whose settings are the same on every page qualifies: the portal
 * writes one file for it (live-lists.ts applies this same function).
 */
export function shareRecordLists(blocks: Block[], renderVersion: unknown): Block[] {
  const automatic = resolveRenderVersion(renderVersion) >= DYNAMIC_TEMPLATE_LISTS_RENDER_VERSION;
  const walk = (list: Block[]): Block[] => {
    let changed = false;
    const next = list.map(block => {
      const data = sharedListData(block, automatic);
      const children = block.children?.length ? walk(block.children) : block.children;
      const slots = block.slots?.length ? block.slots.map(walk) : block.slots;
      if (!data && children === block.children && (slots ?? []).every((slot, index) => slot === block.slots![index])) return block;
      changed = true;
      return { ...block, ...(data ? { data } : {}), ...(children ? { children } : {}), ...(slots ? { slots } : {}) };
    });
    return changed ? next : list;
  };
  return walk(blocks);
}

function sharedListData(block: Block, automatic: boolean): Values | null {
  if (block.type !== 'core/repeater' && block.type !== 'core/page_list') return null;
  const data: Values = block.data ?? {};
  if (!isOn(data.live_updates) && !automatic) return null;
  const shared = { ...data, ...(isOn(data.live_updates) ? {} : { live_updates: FOLLOWS_PUBLICATION }), shared_list: true };
  const { empty_state: _text, ...settings } = data;
  // A setting that is read from the page, or differs by route, gives each page its own list.
  if (!isLiveList(block.type === 'core/page_list' ? { source_type: 'pages', ...shared } : shared) || JSON.stringify(settings).includes('{{') || (block as { route_overrides?: unknown }).route_overrides) return null;
  return shared;
}

/** The blocks in a tree that `shareRecordLists` made dynamic. */
export function sharedRecordLists(blocks: Block[]): Block[] {
  return blocks.flatMap(block => [...(block.data?.shared_list === true ? [block] : []), ...sharedRecordLists(block.children ?? []), ...(block.slots ?? []).flatMap(sharedRecordLists)]);
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as Values).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, entry]) => [key, canonical(entry)]));
  return value;
}

/** Markup that also depends on the page it is on cannot come from a file that many pages share. */
export function dependsOnPage(template: unknown): boolean {
  return /\{\{[^}]*\bpage\b/.test(typeof template === 'string' ? template : JSON.stringify(template ?? ''));
}

/** A stable name for what a list shows: its settings, item template and page language. Not a secret. */
export function liveListKey(data: Values, template: unknown, language: unknown): string {
  // The same list has one file, whether or not many pages share it.
  const { shared_list: _shared, ...settings } = data;
  return textHash(JSON.stringify(canonical([settings, template ?? null, String(language ?? '')])));
}

/**
 * Tells a page whether it already shows what the file holds. Left out: what
 * only the clock changes, and the block names that only the build adds.
 */
export function liveListHash(items: string[], choices: LiveListFile['choices']): string {
  return textHash(JSON.stringify([items.map(item => item.replace(/^(\s*<[^>]*?)\shidden(?:="")?(?=[\s>])/, '$1').replace(/ data-source-block-(?:id|type)="[^"]*"/g, '')), choices]));
}

function textHash(text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (b >>> 0).toString(16).padStart(8, '0') + (a >>> 0).toString(16).padStart(8, '0');
}

export interface LiveListFile {
  format: 1;
  key: string;
  updated_at: string;
  /** Of the publication whose design and pages the items are from. A page from a later publication does not use the file. */
  published_at?: string;
  /** Of the items as rendered, before they were cleaned. */
  hash: string;
  items: string[];
  /** Per visitor filter, the choices of these items as [value, label]. */
  choices: Array<Array<[string, string]>>;
}

export interface RenderedLiveList {
  key: string; hash: string; items: string[]; choices: LiveListFile['choices'];
  /** The id of the record behind each item, in the same order; '' for an item without one. */
  ids: string[];
  /** Whether each item shows when the page opens, or only later: a date list hides past items and those beyond its limit. */
  shown: boolean[];
  /** The list's settings, after a block's own defaults. */
  list_settings: Values;
  /** The list changes with publications, not with saves (shareRecordLists). */
  follows_publication: boolean;
}

/** The address of a list's live file, or null where the site has no live files. */
export function liveListAddress(base: unknown, key: string): string | null {
  const url = liveBaseUrlOf(base);
  return url ? `${url}/${LIVE_LIST_PREFIX}${key}.json` : null;
}

/** Plain ES5. Cleans one item's markup: no script, no handlers, no foreign documents, safe addresses only. */
export const LIVE_LIST_SANITIZE_SOURCE = String.raw`function (html) {
  var TAGS = ' a abbr address article aside b blockquote br button caption code dd del details div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img ins label li mark ol p picture s section small source span strong sub summary sup table tbody td tfoot th thead time tr u ul svg g path circle ellipse rect line polyline polygon ';
  var DROP = ' script style template noscript iframe frame frameset object embed applet math link meta base form input select textarea option video audio canvas foreignobject use animate set title head ';
  var ATTRS = ' id class role hidden title lang dir datetime alt width height loading decoding sizes media type target rel colspan rowspan scope open viewbox fill stroke stroke-width stroke-linecap stroke-linejoin fill-rule clip-rule opacity transform d cx cy r rx ry x y x1 y1 x2 y2 points xmlns focusable ';
  var doc = new DOMParser().parseFromString('<!DOCTYPE html><html><head></head><body>' + String(html) + '</body></html>', 'text/html');
  function url(value, image) {
    var v = String(value).replace(/^[\u0000- ]+|[\u0000- ]+$/g, '');
    if (!v || /[\u0000- \u007f\\]/.test(v)) return '';
    var scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(v);
    if (!scheme) return v.indexOf('//') === 0 ? '' : v;
    var name = scheme[1].toLowerCase();
    return name === 'http' || name === 'https' || (!image && (name === 'mailto' || name === 'tel')) ? v : '';
  }
  function srcset(value) {
    var parts = String(value).split(/,\s+/), out = [];
    for (var i = 0; i < parts.length; i++) {
      var match = /^\s*(\S+)(\s+\d+(?:\.\d+)?[wx])?\s*$/.exec(parts[i]), safe = match && url(match[1], true);
      if (safe) out.push(safe + (match[2] || ''));
    }
    return out.join(', ');
  }
  function walk(node, depth) {
    var child = node.firstChild;
    while (child) {
      var next = child.nextSibling;
      if (child.nodeType !== 1) { if (child.nodeType !== 3) node.removeChild(child); child = next; continue; }
      var name = String(child.localName).toLowerCase();
      if (depth > 60 || DROP.indexOf(' ' + name + ' ') >= 0) { node.removeChild(child); child = next; continue; }
      if (TAGS.indexOf(' ' + name + ' ') < 0) {
        next = child.firstChild || next;
        while (child.firstChild) node.insertBefore(child.firstChild, child);
        node.removeChild(child); child = next; continue;
      }
      var attrs = [], i;
      for (i = 0; i < child.attributes.length; i++) attrs.push(child.attributes[i].name);
      for (i = 0; i < attrs.length; i++) {
        var attr = attrs[i], key = attr.toLowerCase(), value = child.getAttribute(attr), keep = null;
        if (key === 'href') keep = name === 'a' ? url(value, false) : '';
        else if (key === 'src') keep = name === 'img' ? url(value, true) : '';
        else if (key === 'srcset') keep = name === 'img' || name === 'source' ? srcset(value) : '';
        else if (key === 'style') keep = /url\s*\(|expression|@import|\\/i.test(value) ? '' : value;
        else if (key === 'type' && name === 'button') keep = 'button';
        else if (key === 'target') keep = value === '_blank' || value === '_self' ? value : '';
        else if (/^aria-[a-z]+$/.test(key)) keep = value;
        else if (/^data-[a-z0-9-]+$/.test(key) && key.indexOf('data-tr-extension') !== 0 && key !== 'data-tr-form') keep = value;
        else if (ATTRS.indexOf(' ' + key + ' ') >= 0) keep = value;
        if (keep === null || (keep === '' && (key === 'href' || key === 'src' || key === 'srcset' || key === 'style' || key === 'target'))) child.removeAttribute(attr);
        else if (keep !== value) child.setAttribute(attr, keep);
      }
      if (name === 'a' && child.getAttribute('target') === '_blank' && !/(^|\s)noopener(\s|$)/.test(child.getAttribute('rel') || '')) child.setAttribute('rel', 'noopener');
      walk(child, depth + 1);
      child = next;
    }
  }
  walk(doc.body, 0);
  return doc.body;
}`;

/**
 * Replaces the items of live lists with those in their files. The published
 * items stay when the file is missing, unreadable or already shown.
 */
export const LIVE_LIST_RUNTIME = String.raw`(function () {
  var sanitize = ${LIVE_LIST_SANITIZE_SOURCE};
  function each(nodes, run) { for (var i = 0; i < nodes.length; i++) run(nodes[i], i); }
  function strings(value) { return value instanceof Array && value.every(function (entry) { return typeof entry === 'string'; }); }
  function valid(file, key) {
    return file && file.format === 1 && file.key === key && typeof file.hash === 'string' && strings(file.items) && file.items.length <= ${MAX_LIVE_ITEMS}
      && file.choices instanceof Array && file.choices.every(function (list) { return list instanceof Array && list.every(function (choice) { return strings(choice) && choice.length === 2; }); });
  }
  function choices(root, lists) {
    each(lists, function (list, index) {
      var select = root.querySelector('select[data-tr-filter="' + index + '"]'), button = root.querySelector('button[data-tr-filter="' + index + '"]');
      var first = select ? select.options[0] : button, parent = select || (button && button.parentNode);
      if (!first || !parent) return;
      var chosen = select ? select.value : '';
      while (parent.lastChild && parent.lastChild !== first) parent.removeChild(parent.lastChild);
      each(list, function (choice) {
        var node = first.cloneNode(false);
        node.textContent = choice[1];
        if (select) { node.value = choice[0]; node.removeAttribute('selected'); }
        else { node.setAttribute('data-value', choice[0]); node.setAttribute('aria-pressed', 'false'); }
        parent.appendChild(node);
      });
      if (select) select.value = chosen;
    });
  }
  function apply(root, file) {
    if (root.getAttribute('data-tr-live-hash') === file.hash) return;
    // A file from before this page's publication, not rewritten yet or still in a cache, must not replace newer content.
    var since = Date.parse(root.getAttribute('data-tr-live-since') || '');
    if (since && !(Date.parse(file.published_at || '') >= since)) return;
    var list = root.querySelector('[data-block="repeater"]');
    if (!list || list.parentNode !== root) return;
    var fragment = document.createDocumentFragment(), omit = root.getAttribute('data-tr-live-omit'), most = Number(root.getAttribute('data-tr-live-most')) || 0, count = 0;
    each(file.items, function (html) {
      if (most && count >= most) return;
      var body = sanitize(html), first = body.firstElementChild;
      if (omit && first && first.getAttribute('data-tr-item') === omit) return;
      count++;
      while (body.firstChild) fragment.appendChild(document.adoptNode(body.firstChild));
    });
    list.textContent = '';
    list.appendChild(fragment);
    choices(root, file.choices);
    root.setAttribute('data-tr-live-hash', file.hash);
    document.dispatchEvent(new CustomEvent('typeroll:list-updated'));
  }
  function load() {
    var groups = Object.create(null);
    each(document.querySelectorAll('[data-tr-live]'), function (root) { var src = root.getAttribute('data-tr-live'); (groups[src] = groups[src] || []).push(root); });
    Object.keys(groups).forEach(function (src) {
      var key = (/_list-([0-9a-f]{16})\.json$/.exec(src) || [])[1];
      fetch(src, { credentials: 'omit', cache: 'no-cache' }).then(function (response) {
        if (!response.ok) throw new Error('unavailable');
        return response.json();
      }).then(function (file) {
        if (valid(file, key)) each(groups[src], function (root) { try { apply(root, file); } catch (error) { /* the published items stay */ } });
      })['catch'](function () { /* the published items stay */ });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load); else load();
})();`;
