// The integrations app — one app for every third-party tool.
//
// Why one app: the per-site state is a single AppState doc with a flat config
// map, and the config-form / encryption / masking / build-projection machinery
// is already schema-driven (apps/config.ts). Each tool is a description
// (packages/shared/connectors, or one an organization installed), so a new
// tool needs no change here.

import {
  connectorFormFields,
  connectorTagFields,
  connectorValue,
  CONNECTOR_CATALOG,
  FORM_CONVERSION_KEYS,
  INSTALLED_CONNECTORS_KEY,
  INTEGRATION_PROVIDERS,
  integrationConfigKey,
  getIntegrationProvider,
  renderConnectorTag,
  type Connector,
} from '@typeroll/shared';
import { boundHostsKey } from '../connectors/connection';
import { SECRET_MASK } from '../secret-crypto';
import type { AppConfigField, AppDef } from './types';

/** Providers built in code (block capabilities), which have no description. */
const CODE_PROVIDERS = INTEGRATION_PROVIDERS.filter((provider) => !CONNECTOR_CATALOG.some((connector) => connector.id === provider.id));

/** Every tool's values as flat config fields (`meta_pixel__pixel_id`, …). */
function toolFields(connectors: readonly Connector[]): AppConfigField[] {
  return [...connectors.map((c) => ({ id: c.id, name: c.name, docs: c.docs, fields: c.connection })),
    ...CODE_PROVIDERS.map((p) => ({ id: p.id, name: p.name, docs: p.docs, fields: p.fields.map((f) => ({ ...f, secret: false })) }))]
    .flatMap((tool) => tool.fields.map((f): AppConfigField => ({
      key: integrationConfigKey(tool.id, f.key),
      // Disambiguate in a flat form: "Meta Pixel (Facebook) — Pixel ID".
      label: `${tool.name} — ${f.label}`,
      type: f.secret ? 'password' : 'text',
      placeholder: f.placeholder,
      // Values of a tag ship to every visitor by design; only form secrets are encrypted.
      secret: Boolean(f.secret),
      help: f.help ?? tool.docs,
    })));
}

/** Values that reach the page. */
const tagKeys = (connectors: readonly Connector[]) => [
  ...connectors.flatMap((c) => connectorTagFields(c).map((f) => integrationConfigKey(c.id, f.key))),
  ...CODE_PROVIDERS.flatMap((p) => p.fields.map((f) => integrationConfigKey(p.id, f.key))),
];

/** Refuse a new value that does not fit, and bind new secrets to the hosts they may go to. */
function finalizeTools(connectors: readonly Connector[], config: Record<string, unknown>, incoming: Record<string, unknown>, existing: Record<string, unknown>): string | undefined {
  for (const connector of connectors) {
    for (const field of connector.connection) {
      const key = integrationConfigKey(connector.id, field.key);
      const raw = incoming[key];
      if (typeof raw !== 'string' || !raw.trim() || raw === SECRET_MASK || raw === existing[key]) continue;
      if (field.secret && connectorValue(field, raw) === undefined) return `${connector.name}: that is not a valid ${field.label}${field.help ? `. ${field.help}` : ''}`;
    }
    const secrets = connectorFormFields(connector).filter((field) => field.secret).map((field) => integrationConfigKey(connector.id, field.key));
    if (!secrets.length) continue;
    const bound = boundHostsKey(connector.id);
    if (secrets.some((key) => typeof incoming[key] === 'string' && incoming[key] !== '' && incoming[key] !== SECRET_MASK)) {
      // A kept secret of the same tool must not follow along to a new host.
      if (Array.isArray(existing[bound]) && !connector.form_action!.hosts.every((host) => (existing[bound] as unknown[]).includes(host))) {
        for (const key of secrets) if (typeof incoming[key] !== 'string' || incoming[key] === SECRET_MASK) delete config[`${key}_enc`];
      }
      config[bound] = [...connector.form_action!.hosts];
    } else if (secrets.some((key) => config[`${key}_enc`] !== undefined) && existing[bound] !== undefined) config[bound] = existing[bound];
  }
  return undefined;
}

// A provider is "on" when its fields are filled — there's no separate
// per-provider toggle. One field instead of two per provider keeps a
// 20-provider form readable, and "clear the ID to turn it off" is
// unambiguous.
//
// There is also no consent switch here. The platform already has one
// (`SiteSettings.cookie_consent`, with a banner and a script-activation
// runtime that predates this app), so integration tags simply route through
// it: anything outside the `necessary` category is held by the SAME gate that
// holds `cookie_consent.scripts_optional`. A second consent mechanism owned
// by this app would be a second thing to get wrong.

// Form conversions (shared/form-conversions.ts). The browser side needs only
// the provider IDs above plus the mode and the email notice, which are public.
// The Conversions API token is a secret: encrypted at rest, masked on read,
// never projected into a build. The test code and the email-matching switch
// are read server-side only, but neither is sensitive.
const conversionFields: AppConfigField[] = [
  {
    key: FORM_CONVERSION_KEYS.mode,
    label: 'Form conversions',
    type: 'select',
    options: ['auto', 'on', 'off'],
    default: 'auto',
    help: 'After a successful form submission, send one conversion event through Meta Pixel, GA4 and Google Tag Manager, after cookie consent. "auto" turns it on from render version 20.',
  },
  {
    key: FORM_CONVERSION_KEYS.capiToken,
    label: 'Meta Conversions API — access token',
    type: 'password',
    secret: true,
    help: 'Optional. Also sends each form conversion from the server, with the same event id, so Meta counts it once. Create the token in Events Manager → Settings → Conversions API.',
  },
  {
    key: FORM_CONVERSION_KEYS.capiTestCode,
    label: 'Meta Conversions API — test event code',
    type: 'text',
    placeholder: 'TEST12345',
    help: 'Used only by "Send a test conversion". Copy it from Events Manager → Test events.',
  },
  {
    key: FORM_CONVERSION_KEYS.capiEmailMatching,
    label: 'Meta Conversions API — match by email',
    type: 'boolean',
    default: false,
    help: 'Off by default. When on, the server also sends a SHA-256 hash of the email address, also for visitors who did not accept cookies. Needs a notice below, shown on the forms.',
  },
  {
    key: FORM_CONVERSION_KEYS.capiEmailNotice,
    label: 'Meta Conversions API — notice on forms',
    type: 'text',
    help: 'Shown above the submit button of forms with an email field while email matching is on, for example "We share a coded version of your email address with Meta to measure our ads."',
  },
];

function validateConversions(config: Record<string, unknown>): string | undefined {
  const mode = config[FORM_CONVERSION_KEYS.mode];
  if (mode !== undefined && mode !== 'auto' && mode !== 'on' && mode !== 'off')
    return 'Form conversions is "auto", "on" or "off".';
  if (config[FORM_CONVERSION_KEYS.capiEmailMatching] === true) {
    const notice = config[FORM_CONVERSION_KEYS.capiEmailNotice];
    if (typeof notice !== 'string' || notice.trim().length < 20)
      return 'Matching by email needs a notice of at least 20 characters to show on the forms.';
    if (!config[`${FORM_CONVERSION_KEYS.capiToken}_enc`])
      return 'Matching by email needs a Conversions API access token.';
  }
  const code = config[FORM_CONVERSION_KEYS.capiTestCode];
  if (code !== undefined && (typeof code !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(code)))
    return 'The test event code is letters and digits, as Events Manager shows it.';
  return undefined;
}

export function integrationsAppFor(connectors: readonly Connector[]): AppDef {
  return {
    id: 'integrations',
    name: 'Integrations',
    description:
      'Connect analytics, advertising pixels, support widgets and newsletter tools by pasting an ID or a key instead of a script. ' +
      'Covers Google Analytics, GTM, Meta, LinkedIn, TikTok, Hotjar, Clarity, Intercom, Mailchimp and more.',
    category: 'marketing',
    affects_build: true,
    fields: [...toolFields(connectors), ...conversionFields],
    validateConfig: validateConversions,
    finalizeConfig: (config, incoming, existing) => finalizeTools(connectors, config, incoming, existing),
    // Only what a tag needs reaches the page. Of the conversion fields only
    // the mode and the email notice do; no secret ever does.
    public_keys: [
      ...tagKeys(connectors),
      FORM_CONVERSION_KEYS.mode,
      FORM_CONVERSION_KEYS.capiEmailMatching,
      FORM_CONVERSION_KEYS.capiEmailNotice,
    ],
    // The renderer knows the bundled tools; an installed one travels along.
    publicConfig: (config) => {
      const used = connectors.filter((c) => c.tag && !getIntegrationProvider(c.id) && renderConnectorTag(c, config) !== '');
      return used.length ? { [INSTALLED_CONNECTORS_KEY]: used.map((c) => ({
        schema: c.schema, id: c.id, name: c.name, group: c.group, connection: connectorTagFields(c), tag: c.tag,
      })) } : {};
    },
  };
}

export const integrationsApp: AppDef = integrationsAppFor(CONNECTOR_CATALOG);
