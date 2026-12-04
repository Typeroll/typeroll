// The integrations catalog — third-party tags a site owner turns on with an
// ID instead of pasting a vendor's <script> into settings.scripts_head.
//
// This is a security improvement over the status quo, not a relaxation. The
// customer supplies an identifier; the snippet around it is reviewed platform
// code, versioned with the release and fixable centrally when a vendor changes
// their embed. Today the same customer pastes whatever the vendor's docs told
// them to, into a settings textarea nobody reviews.
//
// Lives in `shared` because both sides need it: the portal derives the app's
// config-field schema from this catalog, and the site-template renderer emits
// the snippets at build time.
//
// Each tool is a description in packages/shared/connectors, see ./connectors.ts.
//
// SCOPE: site-wide tags only (head / body end). "Placed" embeds — a Mailchimp
// signup form, a Facebook page feed — are a `core/embed` block with the
// vendor's markup, which needs no catalog entry. A curated block library for
// them is a separate step that needs AppDef.blocks (see the app-runtime
// contract in docs/directory-app-plan.md §1).

import { CONNECTOR_CATALOG } from './connector-catalog.generated.js';
import { connectorTagFields, renderConnectorTag, type Connector, type ConnectorGroup } from './connectors.js';

/**
 * Standard CMP taxonomy. `necessary` tags fire regardless of consent;
 * everything else is held when the site runs in consent-required mode.
 */
export type ConsentCategory = 'necessary' | 'functional' | 'analytics' | 'marketing';

export interface IntegrationField {
  key: string;
  label: string;
  placeholder?: string;
  help?: string;
  /**
   * Anchored at use. Values that don't match are DROPPED rather than
   * embedded — the value lands inside a `<script>` element, so a stray quote
   * would break the page and a crafted one would be an injection. Only an
   * admin can write these, so this guards against a typo becoming a broken
   * site rather than against a hostile author; it's cheap either way.
   */
  pattern: RegExp;
}

/**
 * A capability a native block can ask for, backed by an owner-supplied public
 * client key.
 *
 * Exists because the catalog previously had exactly one output — a site-wide
 * head/body_end tag — so a value could reach `BaseLayout` and nothing else. A
 * block that needed a third-party browser key had no supported path at all,
 * and the only thing that worked was an Extension installation, which couples
 * a capability to a product the owner may not want.
 *
 * The key is NOT projected into block markup. The provider's loader emits it
 * once per page and registers a binder under a capability name; blocks ask the
 * registry for the capability and never see the key. That keeps the key in one
 * reviewed place instead of repeated into every block instance, and it makes
 * the absent-key case fall out for free: no loader, no registration, and the
 * block renders its plain fallback. Which is also why the editor canvas and
 * the preview shell degrade honestly — neither can run a provider script, so
 * neither registers anything.
 */
export interface IntegrationClientCapability {
  /** What a block asks for, e.g. `address_autocomplete`. */
  capability: string;
  /**
   * Emitted once per page when some block on it declared this capability.
   * Receives the same validated field values as `snippet`.
   */
  loader: (v: Record<string, string>) => string;
}

export interface IntegrationProvider {
  id: string;
  name: string;
  /** Grouping in the portal UI. */
  group: ConnectorGroup;
  consent_category: ConsentCategory;
  placement: 'head' | 'body_end';
  fields: IntegrationField[];
  /** Docs URL shown next to the field so the owner can find their ID. */
  docs?: string;
  /**
   * Builds the tag. Receives validated field values keyed by `field.key`.
   * Returning '' means "nothing to emit".
   */
  snippet: (v: Record<string, string>) => string;
  /**
   * Set when this provider backs a block capability rather than a site-wide
   * tag. Such a provider emits nothing unless a block on the page asked for
   * it — an owner who configures a key for one page does not get a third-party
   * script on every other page.
   */
  client?: IntegrationClientCapability;
}

/**
 * The Google Places loader.
 *
 * Vendor specifics live here, in reviewed platform code, rather than in the
 * block — which is the same bargain the rest of this catalog makes. The block
 * asks for `address_autocomplete` and receives structured address parts; it
 * knows nothing about google.maps, and a second provider for this capability
 * would need no change to any block.
 *
 * Language comes from `<html lang>` rather than a field: the site already
 * declares its content language and asking the owner to repeat it is a second
 * place to get it wrong. Country restriction is per-attach, because one page
 * can carry blocks with different restrictions.
 *
 * Never contains a literal "</script" — it is injected inside a script element.
 */
const PLACES_LOADER = String.raw`<script>(function(){
var W=window;if(W.TyperollClientCapabilities&&W.TyperollClientCapabilities.address_autocomplete)return;
W.TyperollClientCapabilities=W.TyperollClientCapabilities||{};
// The replacement field must look like the field it replaces. Blocks describe
// their field with the --tr-field-* custom properties (the field contract in
// docs/plans/field-presentation-contract.md); these rules map them onto the
// element through the styling Google supports for PlaceAutocompleteElement:
// properties on the host, ::part(input) and the prediction parts, and the
// input-icon slot. Its shadow root is closed, so nothing else reaches inside.
// The placeholder has no supported selector (::part(input)::placeholder does
// not apply); it is the browser default, which matches a plain field once
// color-scheme follows the page instead of Google's "light dark".
var STYLE='gmp-place-autocomplete[data-typeroll-field]{display:block;box-sizing:border-box;width:100%;'+
  'min-height:var(--tr-field-min-height,44px);'+
  'height:max(var(--tr-field-min-height,44px),calc(1lh + 2 * var(--tr-field-padding-y,10px) + 2 * var(--tr-field-border-width,1px)));'+
  'border:var(--tr-field-border-width,1px) solid var(--tr-field-border-color,#bbc1c9);border-radius:var(--tr-field-radius,6px);'+
  'background-color:var(--tr-field-background,#fff);color:var(--tr-field-color,#20242a);color-scheme:inherit;font:inherit}'+
  'gmp-place-autocomplete[data-typeroll-field]::part(input){padding:0 var(--tr-field-padding-x,12px) 0 0;font:inherit;color:inherit;background-color:transparent}'+
  'gmp-place-autocomplete[data-typeroll-field]::part(prediction-list),gmp-place-autocomplete[data-typeroll-field]::part(prediction-item),'+
  'gmp-place-autocomplete[data-typeroll-field]::part(prediction-item-main-text),gmp-place-autocomplete[data-typeroll-field]::part(prediction-item-secondary-text)'+
  '{font-family:var(--tr-field-font-family,inherit)}'+
  'gmp-place-autocomplete[data-typeroll-field]>[slot="input-icon"]{display:block;width:var(--tr-field-icon-size,1.25em);height:var(--tr-field-icon-size,1.25em);color:var(--tr-field-icon-color,currentColor)}';
function addStyle(){
  if(document.querySelector('style[data-typeroll-places]'))return;
  var style=document.createElement('style');style.setAttribute('data-typeroll-places','');style.textContent=STYLE;
  document.head.appendChild(style);
}
// The Maps API inserts Roboto and Google Sans stylesheets with
// document.head.insertBefore when the element is first created; it has no
// option to leave them out. The field uses the block's own font (above), so
// those two exact requests are dropped and nothing else is touched. A site
// whose own font is Roboto loads it through the css2 API, which this does
// not match.
var GOOGLE_FONTS=/^https?:\/\/fonts\.googleapis\.com\/css\?family=(?:Roboto|Google\+Sans)/;
(function(head){
  var insert=head.insertBefore;
  head.insertBefore=function(node,ref){
    if(node&&node.nodeName==='LINK'&&GOOGLE_FONTS.test(node.getAttribute('href')||''))return node;
    return insert.call(this,node,ref);
  };
})(document.head);
var PARTS={street_number:'street_number',route:'street',postal_code:'postal_code',locality:'locality',postal_town:'locality',country:'country'};
function components(place){
  var out={};
  (place&&place.address_components||[]).forEach(function(part){
    (part.types||[]).forEach(function(type){
      var name=PARTS[type];
      // A locality and a postal_town can both be present; the first wins so a
      // postal town never silently replaces a real locality.
      if(name&&out[name]===undefined)out[name]=name==='country'?(part.short_name||part.long_name):part.long_name;
    });
  });
  if(place&&place.formatted_address)out.formatted=place.formatted_address;
  return out;
}
function modern(input,options,onSelect){
  // PlaceAutocompleteElement is the only Places entry point available to
  // Google accounts created on or after 2025-03-01. Legacy Autocomplete throws
  // for them, so preferring this is what keeps the capability working for a
  // NEW customer rather than only for one with an existing project.
  var Element=W.google.maps.places.PlaceAutocompleteElement;
  if(typeof Element!=='function')return false;
  var country=String(options&&options.country||'').toLowerCase();
  var element=new Element(/^[a-z]{2}$/.test(country)?{includedRegionCodes:[country]}:{});
  // The element is its own input. The block's own field stays in the DOM as
  // the value carrier, so the form, its name, its required flag and the
  // handoff all behave exactly as they do with no provider at all.
  addStyle();
  element.setAttribute('data-typeroll-field','');
  // Our own magnifier in the supported slot, so it takes the field's colour.
  // Google's icon has a fixed grey fill.
  var icon=document.createElementNS('http://www.w3.org/2000/svg','svg');
  icon.setAttribute('slot','input-icon');icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('aria-hidden','true');icon.setAttribute('focusable','false');
  icon.setAttribute('fill','none');icon.setAttribute('stroke','currentColor');icon.setAttribute('stroke-width','2');icon.setAttribute('stroke-linecap','round');icon.setAttribute('stroke-linejoin','round');
  icon.innerHTML='<circle cx="11" cy="11" r="8"/><path d="m21 21-4.34-4.34"/>';
  element.appendChild(icon);
  // The element replaces the visible input, so anything the author set on the
  // field has to travel with it. A placeholder that silently disappears the
  // moment address suggestions are switched on is a presentation regression
  // caused by enabling a capability, which is the worst kind to trace: the
  // field looks wrong and nothing about the provider is obviously involved.
  // Set both, because the element is a custom element in some builds and a
  // plain wrapper in others.
  if(input.placeholder){try{element.placeholder=input.placeholder;}catch(e){}
    try{element.setAttribute('placeholder',input.placeholder);}catch(e){}}
  input.style.display='none';
  input.parentNode.insertBefore(element,input.nextSibling);
  // The suggestion rows set Google Sans on an inner list; a part rule can
  // only replace it with a value, so the field's resolved family is passed
  // down. The family is not responsive, so reading it once is enough.
  try{element.style.setProperty('--tr-field-font-family',getComputedStyle(element).fontFamily);}catch(e){}
  element.addEventListener('gmp-select',function(event){
    var place=event&&event.placePrediction&&event.placePrediction.toPlace&&event.placePrediction.toPlace();
    if(!place){try{onSelect({});}catch(e){}return;}
    place.fetchFields({fields:['addressComponents','formattedAddress']}).then(function(){
      var parts=components({address_components:(place.addressComponents||[]).map(function(part){
        return {types:part.types,long_name:part.longText,short_name:part.shortText};
      }),formatted_address:place.formattedAddress});
      input.value=parts.formatted||input.value;
      try{onSelect(parts);}catch(e){}
    }).catch(function(){});
  });
  return true;
}
function legacy(input,options,onSelect){
  // Still the path for an existing Google customer whose project predates the
  // cutoff. Not reachable for a new one — it is a fallback, not the default.
  if(typeof W.google.maps.places.Autocomplete!=='function')return false;
  var config={types:['geocode'],fields:['address_components','formatted_address']};
  var country=String(options&&options.country||'').toLowerCase();
  if(/^[a-z]{2}$/.test(country))config.componentRestrictions={country:country};
  var widget=new W.google.maps.places.Autocomplete(input,config);
  widget.addListener('place_changed',function(){
    try{onSelect(components(widget.getPlace()));}catch(e){}
  });
  // The widget submits on Enter otherwise, which would navigate before the
  // visitor has picked a suggestion.
  input.addEventListener('keydown',function(event){
    if(event.key==='Enter'&&document.querySelector('.pac-container:not([style*="display: none"])'))event.preventDefault();
  });
  return true;
}
function ready(){
  W.TyperollClientCapabilities.address_autocomplete={
    attach:function(input,options,onSelect){
      if(!W.google||!W.google.maps||!W.google.maps.places)return false;
      // Modern first, legacy second. A provider offering neither registers
      // nothing, which is the same honest fallback as an absent key.
      try{if(modern(input,options,onSelect))return true;}catch(e){}
      try{return legacy(input,options,onSelect);}catch(e){return false;}
    }
  };
  document.dispatchEvent(new CustomEvent('typeroll:capability',{detail:{name:'address_autocomplete'}}));
}
W.__typerollPlacesReady=ready;
var lang=(document.documentElement.getAttribute('lang')||'').slice(0,5);
var el=document.createElement('script');
el.async=true;
el.src='https://maps.googleapis.com/maps/api/js?key=__KEY__&libraries=places&v=quarterly&loading=async&callback=__typerollPlacesReady'+(/^[A-Za-z-]{2,5}$/.test(lang)?'&language='+encodeURIComponent(lang):'');
// A blocked or failed load leaves the capability unregistered, which is
// exactly the no-key state: every field stays a plain input.
el.onerror=function(){};
document.head.appendChild(el);
})();</` + `script>`;

// Google browser keys are `AIza` plus 35 chars from a URL-safe alphabet.
const GOOGLE_BROWSER_KEY = /^AIza[A-Za-z0-9_-]{35}$/;

/** A tool's tag as a provider: the description supplies everything. */
function tagProvider(connector: Connector): IntegrationProvider {
  return {
    id: connector.id,
    name: connector.name,
    group: connector.group,
    consent_category: connector.tag!.consent,
    placement: connector.tag!.placement,
    ...(connector.docs ? { docs: connector.docs } : {}),
    fields: connectorTagFields(connector).map((field) => ({
      key: field.key, label: field.label, pattern: new RegExp(field.pattern),
      ...(field.placeholder ? { placeholder: field.placeholder } : {}), ...(field.help ? { help: field.help } : {}),
    })),
    snippet: (values) => renderConnectorTag(connector, Object.fromEntries(
      Object.entries(values).map(([key, value]) => [integrationConfigKey(connector.id, key), value]))),
  };
}

// Built in code because it backs a block rather than adding a tag.
const GOOGLE_PLACES: IntegrationProvider = {
  id: 'google_places',
  name: 'Google Places',
  group: 'content',
  // Address suggestions are part of the form the visitor chose to fill in,
  // not measurement or advertising. `functional` is the honest category, and
  // it still routes through the site's existing consent gate.
  consent_category: 'functional',
  placement: 'head',
  docs: 'https://developers.google.com/maps/documentation/javascript/get-api-key',
  fields: [{
    key: 'browser_key',
    label: 'Browser API key',
    placeholder: 'AIza…',
    help: 'A browser key, restricted by HTTP referrer in the Google Cloud console. It ships to every visitor by design — restrict it there, not here.',
    pattern: GOOGLE_BROWSER_KEY,
  }],
  // Nothing site-wide. A key configured for one page must not put a
  // third-party script on every other page of the site.
  snippet: () => '',
  client: {
    capability: 'address_autocomplete',
    loader: (v) => PLACES_LOADER.replace('__KEY__', v.browser_key),
  },
};

/** Providers shipped with this release: the bundled descriptions with a tag, and the block capabilities. */
export const INTEGRATION_PROVIDERS: readonly IntegrationProvider[] = [
  ...CONNECTOR_CATALOG.filter((connector) => connector.tag).map(tagProvider),
  GOOGLE_PLACES,
];

export interface ClientCapabilityScripts {
  /** Loaders that fire regardless of consent. */
  tags: string;
  /** Loaders whose category requires consent; the caller routes these through the site's gate. */
  consentTags: string;
  /** Capability names actually backed by a configured key — for tests and the portal's status UI. */
  emitted: string[];
}

/**
 * Loaders for the capabilities a page actually asked for.
 *
 * `requested` comes from the blocks on the page, so a configured key ships
 * only where something needs it. A capability with no configured provider, or
 * a key that fails its pattern, emits nothing at all — the block's fallback is
 * the same code path as a site that never configured the key, so there is no
 * separate half-working state to reason about.
 */
export function renderClientCapabilityScripts(
  config: Record<string, unknown> | undefined,
  requested: Iterable<string>,
): ClientCapabilityScripts {
  const wanted = new Set(requested);
  const tags: string[] = [];
  const consentTags: string[] = [];
  const emitted: string[] = [];
  if (!config || wanted.size === 0) return { tags: '', consentTags: '', emitted };

  for (const provider of INTEGRATION_PROVIDERS) {
    if (!provider.client || !wanted.has(provider.client.capability)) continue;
    const values: Record<string, string> = {};
    let complete = true;
    for (const field of provider.fields) {
      const raw = config[integrationConfigKey(provider.id, field.key)];
      const value = typeof raw === 'string' ? raw.trim() : '';
      if (!value || !field.pattern.test(value)) { complete = false; break; }
      values[field.key] = value;
    }
    if (!complete) continue;
    const tag = provider.client.loader(values);
    if (!tag) continue;
    (provider.consent_category === 'necessary' ? tags : consentTags).push(tag);
    emitted.push(provider.client.capability);
  }
  return { tags: tags.join('\n'), consentTags: consentTags.join('\n'), emitted };
}

export function getIntegrationProvider(id: string): IntegrationProvider | undefined {
  return INTEGRATION_PROVIDERS.find((p) => p.id === id);
}

/** Where the build finds the installed descriptions a site uses. */
export const INSTALLED_CONNECTORS_KEY = '_connectors';

/** Flat config key for a provider field: `meta_pixel__pixel_id`. */
export function integrationConfigKey(providerId: string, fieldKey: string): string {
  return `${providerId}__${fieldKey}`;
}

export interface IntegrationTags {
  /** Tags that fire on every load — the `necessary` category. */
  head: string;
  bodyEnd: string;
  /**
   * Tags whose category requires consent. Kept separate so the CALLER can
   * route them through the platform's existing consent gate
   * (`wrapConsentScripts` + the CookieConsent runtime) rather than this
   * module inventing a second one. When a site has no cookie banner enabled,
   * the caller emits them directly — the site owner declared no consent
   * requirement, and that's their call to make, not ours.
   */
  headConsent: string;
  bodyEndConsent: string;
  /** Provider ids actually emitted — for tests and the portal's status UI. */
  emitted: string[];
}

/**
 * Turn stored app config into the tags for one page.
 *
 * A provider is on when every one of its fields has a value that matches its
 * pattern. A value that fails validation drops the whole provider rather than
 * emitting a half-built snippet: these are `<script>` bodies, and a broken one
 * is worse than a missing one.
 */
export function renderIntegrationTags(
  config: Record<string, unknown> | undefined,
): IntegrationTags {
  const head: string[] = [];
  const bodyEnd: string[] = [];
  const headConsent: string[] = [];
  const bodyEndConsent: string[] = [];
  const emitted: string[] = [];
  const empty = { head: '', bodyEnd: '', headConsent: '', bodyEndConsent: '', emitted };
  if (!config) return empty;

  // Descriptions the organization installed travel with the site's own values.
  const installed = Array.isArray(config[INSTALLED_CONNECTORS_KEY]) ? config[INSTALLED_CONNECTORS_KEY] as Connector[] : [];
  for (const provider of [...INTEGRATION_PROVIDERS, ...installed.filter((c) => c?.tag && !getIntegrationProvider(c.id)).map(tagProvider)]) {
    const values: Record<string, string> = {};
    let complete = true;
    for (const field of provider.fields) {
      const raw = config[integrationConfigKey(provider.id, field.key)];
      const value = typeof raw === 'string' ? raw.trim() : '';
      if (!value || !field.pattern.test(value)) { complete = false; break; }
      values[field.key] = value;
    }
    if (!complete) continue;

    const tag = provider.snippet(values);
    if (!tag) continue;
    const needsConsent = provider.consent_category !== 'necessary';
    const bucket = provider.placement === 'head'
      ? (needsConsent ? headConsent : head)
      : (needsConsent ? bodyEndConsent : bodyEnd);
    bucket.push(tag);
    emitted.push(provider.id);
  }

  return {
    head: head.join('\n'),
    bodyEnd: bodyEnd.join('\n'),
    headConsent: headConsent.join('\n'),
    bodyEndConsent: bodyEndConsent.join('\n'),
    emitted,
  };
}
