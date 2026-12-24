import type { FieldDefinition, SharePermission } from './types.js';
import type { SiteCapability } from './site-members.js';
import { isPublicUrlHost } from './network-address.js';
import { validateExtensionRecordTypes, type ExtensionRecordTypeDeclaration } from './extension-record-types.js';

export {
  classifyIpAddress,
  isIpAddressLiteral,
  isLocalHostname,
  isPublicIpAddress,
  isPublicUrlHost,
  type IpAddressClass,
} from './network-address.js';

export const EXTENSION_MANIFEST_SCHEMA_VERSION = 3 as const;
export const EXTENSION_RUNTIME_VERSION = '0.50.0';
export const EXTENSION_HOST_PROTOCOL_VERSION = 3 as const;
/**
 * Block data field in which the page author binds an Extension block instance
 * to a navigation form's defaults key (`context.handoff`). Platform-owned: it
 * is added to the editor schema of components that declare `page_handoff`.
 */
export const EXTENSION_PAGE_HANDOFF_PROP = 'page_handoff_key';

export type ExtensionDistribution = 'private' | 'unlisted' | 'public';
export type ExtensionStatus = 'active' | 'suspended';
export type ExtensionVersionStatus =
  | 'draft'
  | 'review'
  | 'published'
  | 'deprecated'
  | 'revoked';
export type ExtensionInstallationStatus =
  | 'pending'
  | 'enabled'
  | 'disabled'
  | 'revoked'
  | 'uninstalling';
export type ExtensionRenderMode = 'bundled_component' | 'embedded_app' | 'contract_component';

/**
 * App contracts (runtime 0.46.0). A contract component's block instance
 * stores a named variant instead of props; the app decides which variants
 * exist. Without a variant the component renders `standard`.
 */
export const EXTENSION_DEFAULT_VARIANT = 'standard';
export const EXTENSION_VARIANT_PROP = 'variant';
/** Optional approximate height in px, written as the mount's min-height. */
export const EXTENSION_RESERVE_PROP = 'reserve_px';
/** Variant ids the host accepts; anything else renders `standard`. */
export const EXTENSION_VARIANT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const VARIANT_ID = EXTENSION_VARIANT_PATTERN;

/** The variant a mount renders: a stored id when valid, else `standard`. */
export function extensionContractVariant(value: unknown): string {
  return typeof value === 'string' && VARIANT_ID.test(value.trim()) ? value.trim() : EXTENSION_DEFAULT_VARIANT;
}

/** A bounded reserved height, or undefined when none (or an invalid one) is set. */
export function extensionContractReservePx(value: unknown): number | undefined {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof number === 'number' && Number.isInteger(number) && number > 0 && number <= 4000 ? number : undefined;
}

export type ExtensionScope =
  | 'content:read'
  | 'content:write'
  | 'content:owner'
  | 'email:send'
  | 'email:inbound:status'
  | 'forms:read'
  | 'forms:submit'
  | 'forms:write'
  | 'forms:execute'
  | 'forms:actions'
  | 'submissions:read'
  | 'forms:intake:read'
  | 'media:read'
  | 'media:write'
  | 'originals:write'
  | 'deploy:request'
  | 'extension:config:read'
  | 'extensions:invoke'
  | 'page_handoff:read'
  | 'site_fields:read'
  | 'site_fields:write'
  | 'snippets:read'
  | 'snippets:write'
  | 'collection:read'
  | 'collection:write'
  | 'site:handover'
  | 'site:notebook:read'
  | 'site:notebook:write'
  | 'site:records:read'
  | 'site:records:write'
  | 'site:records:sensitive:read'
  | 'site:records:shared:read';

export interface ExtensionScopeDefinition {
  scope: ExtensionScope;
  minimum_permission: SharePermission;
  sensitive: boolean;
  description: string;
}

export const EXTENSION_SCOPE_REGISTRY: Readonly<Record<ExtensionScope, ExtensionScopeDefinition>> = {
  'content:read': { scope: 'content:read', minimum_permission: 'read', sensitive: false, description: 'Read site content.' },
  'content:owner': { scope: 'content:owner', minimum_permission: 'admin', sensitive: true, description: 'Read and change explicitly owner-writable Page fields after the provider authenticates the owner.' },
  'email:inbound:status': { scope: 'email:inbound:status', minimum_permission: 'admin', sensitive: true, description: 'Read metadata and forwarding status for incoming mail routes explicitly bound to this installation. Does not grant access to messages or attachments.' },
  'email:send': { scope: 'email:send', minimum_permission: 'admin', sensitive: true, description: 'Send transactional email through the site connector.' },
  'content:write': { scope: 'content:write', minimum_permission: 'write', sensitive: true, description: 'Change site content.' },
  'forms:actions': { scope: 'forms:actions', minimum_permission: 'admin', sensitive: true, description: 'Receive explicitly mapped completed form answers and supply live field options.' },
  'forms:read': { scope: 'forms:read', minimum_permission: 'read', sensitive: false, description: 'Read form definitions.' },
  'forms:submit': { scope: 'forms:submit', minimum_permission: 'read', sensitive: false, description: 'Submit to explicitly bound forms.' },
  'forms:execute': { scope: 'forms:execute', minimum_permission: 'admin', sensitive: true, description: 'Run configured actions on forms bound to this installation.' },
  'forms:write': { scope: 'forms:write', minimum_permission: 'admin', sensitive: true, description: 'Create and change forms.' },
  'forms:intake:read': { scope: 'forms:intake:read', minimum_permission: 'admin', sensitive: true, description: 'Read private questionnaire responses bound to this installation.' },
  'submissions:read': { scope: 'submissions:read', minimum_permission: 'admin', sensitive: true, description: 'Read submitted form data.' },
  'media:read': { scope: 'media:read', minimum_permission: 'read', sensitive: false, description: 'Read media metadata.' },
  'media:write': { scope: 'media:write', minimum_permission: 'write', sensitive: true, description: 'Upload and change media.' },
  'originals:write': { scope: 'originals:write', minimum_permission: 'write', sensitive: true, description: 'Store large original files (video, audio, pictures, PDF; up to 5 GiB each) in the Organization\'s own storage, and read and delete the ones this app stored. They are never published.' },
  'deploy:request': { scope: 'deploy:request', minimum_permission: 'admin', sensitive: true, description: 'Request a site deployment.' },
  'extension:config:read': { scope: 'extension:config:read', minimum_permission: 'admin', sensitive: true, description: 'Read this installation configuration.' },
  'extensions:invoke': { scope: 'extensions:invoke', minimum_permission: 'admin', sensitive: true, description: 'Discover and invoke explicitly declared operations of enabled apps on this same Site. Each receiver controls its configured caller and purpose.' },
  'site_fields:read': { scope: 'site_fields:read', minimum_permission: 'read', sensitive: false, description: 'Read the site fields: settings page definitions and their values.' },
  'site_fields:write': { scope: 'site_fields:write', minimum_permission: 'admin', sensitive: true, description: 'Define settings pages and change any site field value, including administrator-only ones.' },
  'snippets:read': { scope: 'snippets:read', minimum_permission: 'read', sensitive: false, description: 'Read the site\'s live snippets.' },
  'snippets:write': { scope: 'snippets:write', minimum_permission: 'write', sensitive: true, description: 'Create, change and delete live snippets; a change shows on the live site within a minute, without a publication.' },
  'collection:read': { scope: 'collection:read', minimum_permission: 'read', sensitive: false, description: 'List and read the entries of the organization collection the site belongs to.' },
  'collection:write': { scope: 'collection:write', minimum_permission: 'write', sensitive: true, description: 'Add ready-made entries to the organization collection, and change or remove the entries this app added.' },
  'site:handover': { scope: 'site:handover', minimum_permission: 'admin', sensitive: true, description: 'Read the site settings and hand the site over to a client: write its handover (checklist, start page and structure lock) and nothing else in the settings.' },
  'site:notebook:read': { scope: 'site:notebook:read', minimum_permission: 'read', sensitive: false, description: 'Read the Site notebook: its brief, voice, SEO strategy, content plan, rules, decisions, questions, sources, Page notes and log.' },
  'site:notebook:write': { scope: 'site:notebook:write', minimum_permission: 'write', sensitive: true, description: 'Change the Site notebook as an editor does: write its documents and add or change its entries.' },
  'site:records:read': { scope: 'site:records:read', minimum_permission: 'read', sensitive: false, description: 'Read this app\'s own Site records, without the fields its record types mark sensitive unless their sensitive_read allows it.' },
  'site:records:write': { scope: 'site:records:write', minimum_permission: 'write', sensitive: true, description: 'Add and change this app\'s own Site records.' },
  'site:records:sensitive:read': { scope: 'site:records:sensitive:read', minimum_permission: 'admin', sensitive: true, description: 'Read the sensitive fields (personal data) of this app\'s own Site records.' },
  'site:records:shared:read': { scope: 'site:records:shared:read', minimum_permission: 'read', sensitive: false, description: 'Read the record types other apps on this Site declare shareable, without their sensitive fields.' },
  'page_handoff:read': { scope: 'page_handoff:read', minimum_permission: 'read', sensitive: true, description: 'In the visitor\'s browser, receive the values typed into a navigation form that sent the visitor to the component\'s page, when the page author binds that form to the component.' },
};

export interface ExtensionPermissionRequest {
  scope: ExtensionScope;
  reason: string;
  /**
   * Contract manifests only: the app works without this scope. It is never
   * granted on install; a site administrator turns it on later.
   */
  optional?: boolean;
}

export interface ExtensionJsonSchemaProperty {
  type?: 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array';
  enum?: Array<string | number | boolean>;
  /** Display labels corresponding 1:1 with `enum`. Values remain stable. */
  enum_labels?: string[];
  format?: 'secret' | 'url' | 'email';
  title?: string;
  description?: string;
  default?: unknown;
  public?: boolean;
  properties?: Record<string, ExtensionJsonSchemaProperty>;
  required?: string[];
  items?: ExtensionJsonSchemaProperty;
}

export interface ExtensionObjectSchema {
  type: 'object';
  properties?: Record<string, ExtensionJsonSchemaProperty>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface ExtensionUrlInput {
  name: string;
  /** Zero-based pathname segment for path inputs; negative indexes count from the end. */
  segment?: number;
  expose_as?: string;
  sensitive?: boolean;
  consume?: boolean;
  max_length?: number;
  pattern?: string;
}

export interface ExtensionRawQueryInput extends Omit<ExtensionUrlInput, 'name'> {
  name?: string;
}

export interface ExtensionUrlContextDeclaration {
  query?: ExtensionUrlInput[];
  fragment?: ExtensionUrlInput[];
  path?: ExtensionUrlInput[];
  raw_query?: ExtensionRawQueryInput;
}

export interface ExtensionBundledEntry {
  script_url: string;
  script_sha256: string;
  style_url?: string;
  style_sha256?: string;
}

export interface ExtensionEmbeddedEntry {
  frame_url: string;
  frame_origin?: string;
  sandbox?: Array<'allow-forms' | 'allow-modals' | 'allow-popups' | 'allow-downloads'>;
}

/**
 * A stable ES module on the contract address that always exports the current
 * release's `mount`. Without it the component is static: nothing loads in the
 * browser and the default markup written at build is the whole component.
 */
export interface ExtensionContractEntry {
  module_url?: string;
}

/** A server-side call Core makes to the app, relative to `api.base_url`. */
export interface ExtensionComponentCall {
  path: string;
}

export interface ExtensionFormBinding {
  /** Stable component-local name used by context.forms.submit(). */
  id: string;
  /** Existing Forms module document on the installation's site. */
  form_id: string;
}

export interface ExtensionFrontendComponent {
  id: string;
  label: string;
  category?: string;
  icon?: string;
  description?: string;
  render_mode: ExtensionRenderMode;
  props_schema?: ExtensionObjectSchema;
  url_context?: ExtensionUrlContextDeclaration;
  form_bindings?: ExtensionFormBinding[];
  /**
   * Runtime 0.43.0+: the component can receive the page handoff of a native
   * navigation form through `context.handoff`. Requires the
   * `page_handoff:read` permission. Each block instance still has to be bound
   * to a navigation form's defaults key by the page author.
   */
  page_handoff?: boolean;
  entry: ExtensionBundledEntry | ExtensionEmbeddedEntry | ExtensionContractEntry;
  /** Contract components: `POST {api.base_url}{path}` lists the variants (`component_variants`). */
  variants?: ExtensionComponentCall;
  /** Contract components: `POST {api.base_url}{path}` returns each mount's default markup at build (`default_markup`). */
  default_markup?: ExtensionComponentCall;
  unavailable_message?: string;
}

export interface ExtensionAdminPage {
  id: string;
  label: string;
  icon?: string;
  launch_url: string;
  minimum_permission: SharePermission;
  /** Direct DOM integration requires separate host-operator approval. */
  native?: {
    sdk_version: 1;
    script_url: string;
    script_sha256: string;
    api_base_url: string;
  };
}

export type ExtensionApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ExtensionApiRoute {
  path: string;
  methods: ExtensionApiMethod[];
  /**
   * Exact subset of methods that may be called from an isolated preview.
   * Omitted means the route is unavailable in preview. Providers must enforce
   * the preview_routes claim in the short-lived installation proof too.
   */
  preview_methods?: ExtensionApiMethod[];
}

export interface ExtensionApi {
  /** Provider-owned API origin. Typeroll never proxies requests to it. */
  base_url: string;
  /** Client-side contract only; the provider must enforce authorization. */
  routes: ExtensionApiRoute[];
  /**
   * signed_installation adds a short-lived issuer JWT to direct browser
   * requests. none leaves authentication entirely to the provider.
   */
  authentication?: 'signed_installation' | 'none';
}

export type ExtensionLifecycleEvent =
  | 'extension.installed'
  | 'extension.updated'
  | 'extension.disabled'
  | 'extension.uninstalled'
  | 'extension.credential_rotated';

export interface ExtensionFormContribution {
  id: string;
  label: string;
  description?: string;
  config_fields?: Array<{ key: string; label: string; type: 'text' | 'number' | 'boolean' | 'json'; required?: boolean; help?: string }>;
}
export interface ExtensionFormContract {
  protocol: 1;
  path: string;
  actions: ExtensionFormContribution[];
  option_sources?: ExtensionFormContribution[];
}

/**
 * The files an app may have Core write beside a site's live files, by
 * extension, with the content type they are served with. Core sets the type,
 * never the app. Nothing here is rendered as a page or run as a script by a
 * browser; formats that can hold either (HTML, SVG, XML, JavaScript) stay out.
 */
export const EXTENSION_LIVE_FILE_TYPES: Readonly<Record<string, string>> = {
  ics: 'text/calendar; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  vcf: 'text/vcard; charset=utf-8',
};
export const EXTENSION_LIVE_FILES_FORMAT = 'saved_records_v1';
export const EXTENSION_CONTENT_SYNC_FORMAT = 'content_sync_v1';

/** A field of one of the app's own record types that holds the id of a content type of the site. */
export interface ExtensionContentTypeSetting { record_type: string; field: string }

/** Files Core writes for the site whenever something they show is saved. The app never sees a visitor. */
export interface ExtensionLiveFiles {
  input_format: typeof EXTENSION_LIVE_FILES_FORMAT;
  /** Relative path below `api.base_url`. */
  path: string;
  /** The kinds of file it returns: keys of EXTENSION_LIVE_FILE_TYPES. */
  extensions: string[];
  /** The app's own record types that are its settings. */
  record_types: string[];
  content_types_from: ExtensionContentTypeSetting[];
}

/**
 * Items from an outside source, fetched when an editor asks. The app answers
 * with what the source says; Core makes new records drafts, shows changes as
 * proposals and never touches what an editor made or changed.
 */
export interface ExtensionContentSync {
  input_format: typeof EXTENSION_CONTENT_SYNC_FORMAT;
  path: string;
  /** The editor's button, for example "Fetch matches". */
  action_label: string;
  /** The source by name, for example "the league". */
  source_name?: string;
  record_types: string[];
  content_types_from: ExtensionContentTypeSetting[];
  /** Secret `config_schema` properties the call needs, decrypted for that call only. */
  secrets?: string[];
}

export interface ExtensionManifest {
  /** Provider-authored reference material, not user authorization. */
  documentation?: { url: string; access?: 'public' | 'installation'; agent_instructions?: string };
  schema_version: typeof EXTENSION_MANIFEST_SCHEMA_VERSION;
  id: string;
  name: string;
  version: string;
  runtime_compatibility: string;
  /**
   * App contract version (trusted developers only). Installations follow the
   * newest published release of their contract; moving to another contract is
   * the only explicit activation.
   */
  contract?: number;
  /** Explicit releases form an upgrade boundary until a site administrator selects one. */
  activation_policy?: 'automatic' | 'explicit';
  distribution: ExtensionDistribution;
  developer: {
    name: string;
    support_url: string;
    privacy_url: string;
  };
  permissions: ExtensionPermissionRequest[];
  auth?: {
    /** Provider endpoint used for an explicit self-host issuer pairing. */
    pairing_url?: string;
    /**
     * Provider endpoint that receives the installation's service credential
     * from Typeroll, server to server, when the Extension is installed or
     * reconnected. The request carries a host-signed `credential_provisioning`
     * assertion bound to the credential's SHA-256; the provider answers
     * `{ bound: true }` once it has verified and stored it.
     */
    provisioning_url?: string;
  };
  config_schema?: ExtensionObjectSchema;
  frontend?: { components: ExtensionFrontendComponent[] };
  admin?: { pages: ExtensionAdminPage[] };
  api?: ExtensionApi;
  /** Server-to-server operations, never an admin delegation or browser token. */
  invocations?: { path: string; operations: Array<{ id: string; label: string }> };
  /**
   * Opt-in: this app computes published data during a build, from the frozen
   * accepted content of the version being published.
   *
   * Opt-in because it puts a provider on the publication's critical path. An
   * app that only renders in the browser must not be able to fail a build.
   *
   * `sources` is declared up front rather than discovered from the response so
   * two apps claiming the same source collide at install time, where someone
   * can act on it, instead of mid-publication.
   */
  forms?: ExtensionFormContract;
  build_derivation?: {
    input_format: 'frozen_publication_v1';
    /** Relative path below `api.base_url`. Core POSTs the frozen input here. */
    path: string;
    /** Derived source ids this app produces, e.g. `directory.profiles`. */
    sources: string[];
    /** When true, a failure fails the publication and the live site keeps serving. */
    required?: boolean;
    /**
     * Record types of this app's own namespace (`record_types`) whose records
     * the derivation reads: they arrive in its input as `records`, without
     * sensitive fields unless the type lists them as `publishable`.
     */
    record_types?: string[];
  };
  /**
   * Site records this app stores in Core, in its own namespace (its id):
   * working data about the Site that is never published, with a generic list
   * and form in the portal and the generic record tools for agents.
   */
  record_types?: ExtensionRecordTypeDeclaration[];
  live_files?: ExtensionLiveFiles;
  content_sync?: ExtensionContentSync;
  events?: {
    subscriptions: ExtensionLifecycleEvent[];
    webhook_url?: string;
    secret_config_key?: string;
  };
  data_handling?: {
    personal_data: boolean;
    data_location?: string;
    retention_url?: string;
  };
}

export interface Extension {
  id: string;
  developer_org_id: string;
  name: string;
  distribution: ExtensionDistribution;
  status: ExtensionStatus;
  allowed_org_ids?: string[];
  allowed_site_ids?: string[];
  client_id: string;
  client_secret_hash?: string;
  trusted_origins: string[];
  created_at: string;
  updated_at: string;
}

/**
 * Root record at `extension_ids/{extension_id}`: the developer organization
 * that holds an Extension id across the whole host. Extension tokens carry the
 * id as their audience, so another organization must not register it.
 */
export interface ExtensionIdReservation {
  id: string;
  extension_id: string;
  developer_org_id: string;
  created_at: string;
}

export interface ExtensionVersion {
  id: string;
  extension_id: string;
  version: string;
  schema_version: number;
  manifest: ExtensionManifest;
  manifest_sha256: string;
  status: ExtensionVersionStatus;
  compatibility: string;
  published_at?: string;
  deprecated_at?: string;
  revoked_at?: string;
  revocation_reason?: string;
  created_at: string;
  created_by: string;
}

export interface ExtensionInstallation {
  id: string;
  extension_id: string;
  developer_org_id: string;
  /** Release selected when the timeless connection was first approved. */
  initial_version?: string;
  /** Current control-plane release pointer; runtime resolution is authoritative. */
  version: string;
  /** App contract the installation is bound to; absent for apps without a contract. */
  contract?: number;
  release_policy?: 'automatic';
  owner_org_id: string;
  site_id: string;
  status: ExtensionInstallationStatus;
  granted_scopes: ExtensionScope[];
  /**
   * Site capabilities (publish, dns, forms) the person who granted the scopes
   * held, recorded while an external access provider decides access; the
   * installation never uses more. Absent for grants under built-in access and
   * for installations granted before a provider was bound: their permission
   * decides, as before.
   */
  capabilities?: SiteCapability[];
  public_config: Record<string, unknown>;
  private_config?: Record<string, unknown>;
  secret_config_enc?: Record<string, string>;
  installed_by: string;
  installed_at: string;
  updated_at: string;
  disabled_at?: string;
  /** When the app was uninstalled (status `revoked`): its Site records are read-only for 30 days from then, then deleted. */
  revoked_at?: string;
  /** When the uninstalled app's Site records were deleted. */
  records_deleted_at?: string;
  last_health_at?: string;
  last_health_status?: 'healthy' | 'degraded' | 'unavailable';
  previous_version?: string;
  /**
   * How the last delivery of a credential to `auth.provisioning_url` ended.
   * A failure keeps only its kind and the HTTP status, never what the
   * provider wrote.
   */
  last_provisioning?: ExtensionProvisioningOutcome;
}

/** Why a credential could not be delivered to the provider, in general terms. */
export type ExtensionProvisioningFailureCode =
  | 'provider_refused'
  | 'provider_error'
  | 'provider_unconfirmed'
  | 'provider_unreachable'
  | 'provider_redirected'
  | 'address_not_public'
  | 'signing_failed'
  | 'unexpected';

export interface ExtensionProvisioningOutcome {
  status: 'connected' | 'failed';
  at: string;
  code?: ExtensionProvisioningFailureCode;
  http_status?: number;
}

export interface InstallationCredential {
  id: string;
  installation_id: string;
  prefix: string;
  secret_hash: string;
  scopes: ExtensionScope[];
  created_at: string;
  expires_at?: string;
  grace_until?: string;
  revoked_at?: string;
  last_used_at?: string;
}

export interface ExtensionLaunchGrant {
  id: string;
  code_hash: string;
  extension_id: string;
  installation_id: string;
  owner_org_id: string;
  site_id: string;
  user_id: string;
  permission: SharePermission;
  scopes: ExtensionScope[];
  audience: string;
  issued_at: string;
  expires_at: string;
  used_at?: string;
}

export interface ExtensionAuditEvent {
  id: string;
  extension_id: string;
  installation_id?: string;
  site_id?: string;
  action: string;
  actor_id?: string;
  created_at: string;
  metadata?: Record<string, string | number | boolean | null>;
}

export interface ExtensionEventDelivery {
  id: string;
  event_id: string;
  installation_id: string;
  event_type: ExtensionLifecycleEvent;
  attempt: number;
  status: 'pending' | 'delivered' | 'retrying' | 'failed';
  response_class?: string;
  next_attempt_at?: string;
  created_at: string;
  updated_at: string;
}

export interface TrustedExtensionIssuer {
  id: string;
  extension_id: string;
  issuer: string;
  jwks_uri: string;
  jwks_fingerprint: string;
  status: 'pending' | 'trusted' | 'revoked';
  nonce_hash?: string;
  paired_at?: string;
  created_at: string;
}

export interface ExtensionCatalogEntry {
  id: string;
  extension_id: string;
  developer_org_id: string;
  version: string;
  name: string;
  developer_name: string;
  description?: string;
  icon?: string;
  support_url: string;
  privacy_url: string;
  permissions: ExtensionPermissionRequest[];
  data_handling?: ExtensionManifest['data_handling'];
  manifest_sha256: string;
  status: 'in_review' | 'published' | 'rejected' | 'withdrawn';
  submitted_at: string;
  reviewed_at?: string;
  reviewed_by?: string;
  review_note?: string;
}

export interface PublicExtensionComponent extends ExtensionFrontendComponent {
  block_type_id: string;
  local_script_url?: string;
  local_style_url?: string;
  resolved_form_bindings?: Record<string, PublicExtensionFormBinding>;
}

export interface PublicExtensionFormBinding extends ExtensionFormBinding {
  submit_url: string;
  submit_token: string | null;
  pow_bits: number;
}

export interface PublicExtensionInstallation {
  installation_id: string;
  extension_id: string;
  version: string;
  /** Contract apps: components load from their stable `entry.module_url`. */
  contract?: number;
  /** True only for request-time isolated previews, never deployed snapshots. */
  preview?: true;
  public_config: Record<string, unknown>;
  api?: {
    base_url: string;
    routes: ExtensionApiRoute[];
    authentication: 'signed_installation' | 'none';
    token_url?: string;
    /** Preview-only five-minute proof embedded in an opaque-origin preview.
     *  Never persisted in a deploy snapshot. */
    preview_token?: string;
  };
  components: PublicExtensionComponent[];
}

export interface ExtensionRuntimeSnapshot {
  runtime_version: string;
  protocol_version: number;
  installations: PublicExtensionInstallation[];
}

/** Request-local host information. It is supplied by preview rendering and
 * is never persisted in a deployed Extension snapshot. */
export interface ExtensionRuntimeHostConfig {
  analytics?: { endpoint: string; token: string; requires_consent: boolean };
  site_navigation?: {
    /** Prefix that keeps a root-relative site path inside the preview. */
    base_path: string;
    /** Authentication/mode query string carried to the next preview page. */
    suffix?: string;
  };
  /** Parent shell that owns private, tab-scoped storage for an opaque preview. */
  preview_bridge?: {
    id: string;
    parent_origin: string;
  };
}

export interface ExtensionUrlCapture {
  values: Record<string, string>;
  consumed_query: string[];
  consumed_fragment: string[];
  consumed_raw_query: boolean;
  presence: Record<string, { source: 'query' | 'fragment' | 'path' | 'raw_query'; sensitive: boolean }>;
}

const PERMISSION_RANK: Record<SharePermission, number> = { read: 0, write: 1, admin: 2 };

export function effectiveExtensionScopes(
  granted: readonly ExtensionScope[],
  permission: SharePermission,
): ExtensionScope[] {
  return granted.filter((scope) => {
    const def = EXTENSION_SCOPE_REGISTRY[scope];
    return Boolean(def && PERMISSION_RANK[permission] >= PERMISSION_RANK[def.minimum_permission]);
  });
}

export interface ExtensionManifestValidationResult {
  valid: boolean;
  errors: string[];
  manifest?: ExtensionManifest;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asRecord(value: unknown, path: string, errors: string[]): Record<string, unknown> {
  if (!isRecord(value)) {
    errors.push(`${path} must be an object`);
    return {};
  }
  return value;
}

function requireString(value: unknown, path: string, errors: string[]): string {
  if (typeof value !== 'string' || !value.trim()) {
    errors.push(`${path} must be a non-empty string`);
    return '';
  }
  return value.trim();
}

function rejectUnknown(record: Record<string, unknown>, allowed: readonly string[], path: string, errors: string[]): void {
  const known = new Set(allowed);
  for (const key of Object.keys(record)) if (!known.has(key)) errors.push(`${path}.${key} is not supported by schema_version ${EXTENSION_MANIFEST_SCHEMA_VERSION}`);
}

function validatePublicHttps(value: unknown, path: string, errors: string[]): string {
  const raw = requireString(value, path, errors);
  if (!raw) return raw;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') errors.push(`${path} must use HTTPS`);
    if (url.username || url.password) errors.push(`${path} must not contain credentials`);
    if (!isPublicUrlHost(url.hostname)) errors.push(`${path} must use a public host`);
  } catch {
    errors.push(`${path} must be an absolute URL`);
  }
  return raw;
}

function validateDigest(value: unknown, path: string, errors: string[]): string {
  const digest = requireString(value, path, errors);
  if (digest && !/^(?:[a-f0-9]{64}|sha256-[A-Za-z0-9_-]{43})$/i.test(digest)) {
    errors.push(`${path} must be a SHA-256 hex or SRI digest`);
  }
  return digest;
}

function parseSemver(value: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/.exec(value);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function compareSemver(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i += 1) {
    if (a[i]! !== b[i]!) return a[i]! - b[i]!;
  }
  return 0;
}

export function isRuntimeCompatible(range: string, runtime = EXTENSION_RUNTIME_VERSION): boolean {
  const current = parseSemver(runtime);
  if (!current) return false;
  const clauses = range.trim().split(/\s+/).filter(Boolean);
  if (!clauses.length) return false;
  return clauses.every((clause) => {
    const match = /^(>=|<=|>|<|=|\^|~)?(\d+\.\d+\.\d+)$/.exec(clause);
    if (!match) return false;
    const target = parseSemver(match[2]!);
    if (!target) return false;
    const cmp = compareSemver(current, target);
    switch (match[1] ?? '=') {
      case '>=': return cmp >= 0;
      case '<=': return cmp <= 0;
      case '>': return cmp > 0;
      case '<': return cmp < 0;
      case '^': return current[0] === target[0] && cmp >= 0;
      case '~': return current[0] === target[0] && current[1] === target[1] && cmp >= 0;
      default: return cmp === 0;
    }
  });
}

function validateUrlInputs(
  declaration: ExtensionUrlContextDeclaration | undefined,
  path: string,
  errors: string[],
): void {
  if (!declaration) return;
  const exposed = new Set<string>();
  for (const source of ['query', 'fragment', 'path'] as const) {
    const inputs = declaration[source] ?? [];
    if (!Array.isArray(inputs)) {
      errors.push(`${path}.${source} must be an array`);
      continue;
    }
    inputs.forEach((input, index) => {
      if (!isRecord(input)) {
        errors.push(`${path}.${source}[${index}] must be an object`);
        return;
      }
      const name = requireString(input.name, `${path}.${source}[${index}].name`, errors);
      const exposeAs = typeof input.expose_as === 'string' ? input.expose_as : name;
      if (name && !/^[A-Za-z0-9_.-]{1,80}$/.test(name)) errors.push(`${path}.${source}[${index}].name has an invalid format`);
      if (!/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(exposeAs)) errors.push(`${path}.${source}[${index}].expose_as has an invalid format`);
      if (exposed.has(exposeAs)) errors.push(`${path} exposes "${exposeAs}" more than once`);
      exposed.add(exposeAs);
      if (input.max_length !== undefined && (!Number.isInteger(input.max_length) || Number(input.max_length) < 1 || Number(input.max_length) > 8192)) {
        errors.push(`${path}.${source}[${index}].max_length must be between 1 and 8192`);
      }
      if (source === 'path' && (!Number.isInteger(input.segment) || Number(input.segment) < -64 || Number(input.segment) > 63)) {
        errors.push(`${path}.${source}[${index}].segment must be an integer between -64 and 63`);
      }
      if (input.pattern !== undefined) {
        if (String(input.pattern).length > 512) errors.push(`${path}.${source}[${index}].pattern is too long`);
        try { new RegExp(String(input.pattern)); } catch { errors.push(`${path}.${source}[${index}].pattern must be a valid regular expression`); }
      }
    });
  }
  if (declaration.raw_query !== undefined) {
    if (!isRecord(declaration.raw_query)) {
      errors.push(`${path}.raw_query must be an object`);
    } else {
      const exposeAs = typeof declaration.raw_query.expose_as === 'string'
        ? declaration.raw_query.expose_as
        : 'raw_query';
      if (!/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(exposeAs)) errors.push(`${path}.raw_query.expose_as has an invalid format`);
      if (exposed.has(exposeAs)) errors.push(`${path} exposes "${exposeAs}" more than once`);
      if (declaration.raw_query.max_length !== undefined && (!Number.isInteger(declaration.raw_query.max_length) || Number(declaration.raw_query.max_length) < 1 || Number(declaration.raw_query.max_length) > 8192)) {
        errors.push(`${path}.raw_query.max_length must be between 1 and 8192`);
      }
      if (declaration.raw_query.pattern !== undefined) {
        if (String(declaration.raw_query.pattern).length > 512) errors.push(`${path}.raw_query.pattern is too long`);
        try { new RegExp(String(declaration.raw_query.pattern)); } catch { errors.push(`${path}.raw_query.pattern must be a valid regular expression`); }
      }
    }
  }
}

function validateConfigSchema(schemaInput: unknown, path: string, errors: string[]): Set<string> {
  const secretKeys = new Set<string>();
  if (schemaInput === undefined) return secretKeys;
  const schema = asRecord(schemaInput, path, errors);
  if (schema.type !== 'object') errors.push(`${path}.type must be object`);
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') {
    errors.push(`${path}.additionalProperties must be a boolean`);
  }
  const properties = schema.properties === undefined
    ? {}
    : asRecord(schema.properties, `${path}.properties`, errors);
  const required = Array.isArray(schema.required) ? schema.required : [];
  if (schema.required !== undefined && !Array.isArray(schema.required)) errors.push(`${path}.required must be an array`);
  for (const key of required) {
    if (typeof key !== 'string' || !(key in properties)) errors.push(`${path}.required contains unknown property "${String(key)}"`);
  }
  for (const [key, propertyInput] of Object.entries(properties)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(key)) errors.push(`${path}.properties.${key} has an invalid name`);
    const property = asRecord(propertyInput, `${path}.properties.${key}`, errors);
    const allowedTypes = ['string', 'number', 'integer', 'boolean', 'object', 'array'];
    if (property.type !== undefined && !allowedTypes.includes(String(property.type))) {
      errors.push(`${path}.properties.${key}.type is unsupported`);
    }
    if (property.format === 'secret') {
      secretKeys.add(key);
      if (property.type !== undefined && property.type !== 'string') errors.push(`${path}.properties.${key} secrets must be strings`);
      if (property.public === true) errors.push(`${path}.properties.${key} secrets cannot be public`);
      if (property.default !== undefined) errors.push(`${path}.properties.${key} secrets cannot have defaults`);
    }
    if (property.public !== undefined && typeof property.public !== 'boolean') {
      errors.push(`${path}.properties.${key}.public must be a boolean`);
    }
    if (property.enum_labels !== undefined) {
      if (!Array.isArray(property.enum_labels) || property.enum_labels.some((label) => typeof label !== 'string')) {
        errors.push(`${path}.properties.${key}.enum_labels must be an array of strings`);
      } else if (!Array.isArray(property.enum) || property.enum_labels.length !== property.enum.length) {
        errors.push(`${path}.properties.${key}.enum_labels must have the same length as enum`);
      }
    }
    if (property.required !== undefined && (!Array.isArray(property.required) || property.required.some((name) => typeof name !== 'string'))) {
      errors.push(`${path}.properties.${key}.required must be an array of strings`);
    }
  }
  return secretKeys;
}

/** What `live_files` and `content_sync` share: a signed call that sends the app's settings and the records of the content types they name. */
function validateRecordCall(manifest: Record<string, unknown>, name: 'live_files' | 'content_sync', format: string, own: string[], scopes: ExtensionScope[], errors: string[]): Record<string, unknown> {
  const call = asRecord(manifest[name], name, errors);
  rejectUnknown(call, ['input_format', 'path', 'record_types', 'content_types_from', ...own], name, errors);
  if (call.input_format !== format) errors.push(`${name}.input_format must be ${format}`);
  if (typeof call.path !== 'string' || !/^\/[a-zA-Z0-9_/-]+$/.test(call.path) || call.path.includes('//')) errors.push(`${name}.path must be an unencoded relative API path`);
  const declared = new Map((Array.isArray(manifest.record_types) ? manifest.record_types : []).filter(isRecord).map(entry => [entry.type, entry]));
  const types = call.record_types;
  if (!Array.isArray(types) || !types.length || new Set(types).size !== types.length) errors.push(`${name}.record_types must list unique record types`);
  else for (const type of types) if (!declared.has(type)) errors.push(`${name}.record_types names ${String(type)}, which record_types does not declare`);
  const from = call.content_types_from;
  if (!Array.isArray(from) || !from.length || from.length > 20) errors.push(`${name}.content_types_from must list 1–20 settings`);
  else from.forEach((entry, index) => {
    const at = `${name}.content_types_from[${index}]`, setting = asRecord(entry, at, errors);
    rejectUnknown(setting, ['record_type', 'field'], at, errors);
    if (!Array.isArray(types) || !types.includes(setting.record_type)) { errors.push(`${at}.record_type must be one of ${name}.record_types`); return; }
    const schema = declared.get(setting.record_type)?.schema, properties = isRecord(schema) && isRecord(schema.properties) ? schema.properties : {};
    const field = typeof setting.field === 'string' && Object.hasOwn(properties, setting.field) ? properties[setting.field] : undefined;
    if (!isRecord(field) || field.type !== 'string') errors.push(`${at}.field must be a text field of that record type`);
  });
  if (!isRecord(manifest.api) || !manifest.api.base_url || (manifest.api.authentication ?? 'signed_installation') !== 'signed_installation') errors.push(`${name} requires a signed installation API`);
  for (const scope of scopes) if (!Array.isArray(manifest.permissions) || !manifest.permissions.some(permission => isRecord(permission) && permission.scope === scope)) errors.push(`${name} requires ${scope} permission`);
  return call;
}

export function validateExtensionManifest(input: unknown): ExtensionManifestValidationResult {
  const errors: string[] = [];
  const manifest = asRecord(input, 'manifest', errors);
  rejectUnknown(manifest, [
    'schema_version', 'id', 'name', 'version', 'runtime_compatibility', 'distribution',
    'developer', 'permissions', 'auth', 'config_schema', 'frontend', 'admin',
    'api', 'events', 'data_handling', 'documentation', 'activation_policy', 'build_derivation', 'forms', 'contract', 'invocations', 'record_types', 'live_files', 'content_sync',
  ], 'manifest', errors);
  // App contracts: who may publish one is a host decision (trusted developers), checked by the registry.
  const contract = manifest.contract !== undefined;
  if (contract && (!Number.isSafeInteger(manifest.contract) || (manifest.contract as number) < 1)) errors.push('contract must be an integer of at least 1');
  if (contract && !(isRecord(manifest.api) && typeof manifest.api.base_url === 'string')) errors.push('contract requires api.base_url, the contract\'s stable address');
  if (manifest.schema_version !== EXTENSION_MANIFEST_SCHEMA_VERSION) {
    errors.push(`schema_version must be ${EXTENSION_MANIFEST_SCHEMA_VERSION}`);
  }
  if (manifest.activation_policy !== undefined && !['automatic', 'explicit'].includes(String(manifest.activation_policy))) {
    errors.push('activation_policy must be automatic or explicit');
  }
  if (manifest.invocations !== undefined) {
    const invocations = asRecord(manifest.invocations, 'invocations', errors);
    rejectUnknown(invocations, ['path', 'operations'], 'invocations', errors);
    if (typeof invocations.path !== 'string' || !/^\/[a-zA-Z0-9_/-]+$/.test(invocations.path) || invocations.path.includes('//')) errors.push('invocations.path must be an unencoded relative API path');
    if (!isRecord(manifest.api) || !manifest.api.base_url) errors.push('invocations requires api.base_url');
    const operations = invocations.operations;
    if (!Array.isArray(operations) || !operations.length || operations.length > 20) errors.push('invocations.operations must declare 1–20 operations');
    else {
      const ids = new Set<string>();
      for (const raw of operations) {
        const operation = asRecord(raw, 'invocation operation', errors);
        rejectUnknown(operation, ['id', 'label'], 'invocation operation', errors);
        if (typeof operation.id !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(operation.id) || ids.has(operation.id)) errors.push('Invocation operation ids must be valid and unique');
        ids.add(String(operation.id)); requireString(operation.label, 'invocation operation label', errors);
      }
    }
  }
  if (manifest.forms !== undefined) {
    const forms = asRecord(manifest.forms, 'forms', errors);
    rejectUnknown(forms, ['protocol', 'path', 'actions', 'option_sources'], 'forms', errors);
    if (!Array.isArray(forms.actions)) errors.push('forms.actions must be an array');
    if (forms.protocol !== 1) errors.push('forms.protocol must be 1');
    if (typeof forms.path !== 'string' || !/^\/[a-zA-Z0-9_/-]+$/.test(forms.path) || forms.path.includes('//')) errors.push('forms.path must be a relative API path');
    if (!isRecord(manifest.api) || !manifest.api.base_url || manifest.api.authentication === 'browser_key') errors.push('forms requires a signed installation API');
    if (!Array.isArray(manifest.permissions) || !manifest.permissions.some(p => isRecord(p) && p.scope === 'forms:actions')) errors.push('forms requires forms:actions permission');
    for (const kind of ['actions', 'option_sources']) {
      const list = forms[kind] ?? [];
      if (!Array.isArray(list) || list.length > 20) { errors.push(`forms.${kind} must be an array of up to 20 contributions`); continue; }
      const ids = new Set<string>();
      for (const raw of list) {
        const def = asRecord(raw, `forms.${kind}`, errors);
        rejectUnknown(def, ['id', 'label', 'description', 'config_fields'], `forms.${kind}`, errors);
        const id = requireString(def.id, 'form contribution id', errors);
        if (!/^[a-z][a-z0-9_-]{0,63}$/.test(id) || ids.has(id)) errors.push('Form contribution ids must be valid and unique');
        ids.add(id); requireString(def.label, 'form contribution label', errors);
        if (def.description !== undefined && (typeof def.description !== 'string' || def.description.length > 1000)) errors.push('Invalid form contribution description');
        const fields = def.config_fields ?? [];
        if (!Array.isArray(fields) || fields.length > 30) { errors.push('Invalid form contribution config fields'); continue; }
        const names = new Set<string>();
        for (const rawField of fields) {
          const field = asRecord(rawField, 'form config field', errors);
          rejectUnknown(field, ['key','label','type','required','help'], 'form config field', errors);
          const key = requireString(field.key, 'form config key', errors);
          if (!/^[a-z][a-z0-9_]{0,63}$/.test(key) || ['constructor','prototype'].includes(key) || names.has(key)) errors.push('Invalid or duplicate form config key');
          names.add(key); requireString(field.label, 'form config label', errors);
          if (!['text','number','boolean','json'].includes(String(field.type))) errors.push('Invalid form config type');
          if (field.required !== undefined && typeof field.required !== 'boolean') errors.push('Form config required must be boolean');
          if (field.help !== undefined && (typeof field.help !== 'string' || field.help.length > 1000)) errors.push('Invalid form config help');
        }
      }
    }
  }
  if (manifest.build_derivation !== undefined) {
    const derivation = asRecord(manifest.build_derivation, 'build_derivation', errors);
    rejectUnknown(derivation, ['input_format', 'path', 'sources', 'required', 'record_types'], 'build_derivation', errors);
    if (derivation.record_types !== undefined) {
      const declared = new Set(Array.isArray(manifest.record_types) ? manifest.record_types.map(entry => isRecord(entry) ? entry.type : undefined) : []);
      if (!Array.isArray(derivation.record_types) || derivation.record_types.length < 1 || new Set(derivation.record_types).size !== derivation.record_types.length) {
        errors.push('build_derivation.record_types must list unique record types');
      } else {
        for (const type of derivation.record_types) if (typeof type !== 'string' || !declared.has(type)) errors.push(`build_derivation.record_types names ${String(type)}, which record_types does not declare`);
      }
    }
    if (derivation.input_format !== 'frozen_publication_v1') errors.push('build_derivation.input_format must be frozen_publication_v1');
    if (typeof derivation.path !== 'string' || !/^\/[a-zA-Z0-9_/-]+$/.test(derivation.path) || derivation.path.includes('//'))
      errors.push('build_derivation.path must be an unencoded relative API path');
    if (!Array.isArray(derivation.sources) || derivation.sources.length < 1 || derivation.sources.length > 64 ||
        derivation.sources.some(source => typeof source !== 'string' || !/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/.test(source) ||
          ['page', 'site', 'item', 'content_type', 'pagination', 'facet', 'backlinks', 'constructor', 'prototype'].includes(source.split('.')[0])) ||
        new Set(derivation.sources).size !== derivation.sources.length)
      errors.push('build_derivation.sources must contain 1–64 unique non-reserved source ids');
    if (derivation.required !== undefined && typeof derivation.required !== 'boolean') errors.push('build_derivation.required must be boolean');
    if (!isRecord(manifest.api) || !manifest.api.base_url || manifest.api.authentication === 'browser_key')
      errors.push('build_derivation requires a signed installation API');
    if (!Array.isArray(manifest.permissions) || !manifest.permissions.some(permission => isRecord(permission) && permission.scope === 'content:read'))
      errors.push('build_derivation requires content:read permission');
  }
  const id = requireString(manifest.id, 'id', errors);
  if (id && !/^[a-z0-9]+(?:[.-][a-z0-9][a-z0-9-]*){2,}$/.test(id)) {
    errors.push('id must be a lowercase namespaced identifier');
  }
  requireString(manifest.name, 'name', errors);
  errors.push(...validateExtensionRecordTypes(id, manifest.record_types));
  const version = requireString(manifest.version, 'version', errors);
  if (version && !parseSemver(version)) errors.push('version must be valid SemVer');
  const compatibility = requireString(manifest.runtime_compatibility, 'runtime_compatibility', errors);
  if (compatibility && !isRuntimeCompatible(compatibility)) {
    errors.push(`runtime_compatibility does not include ${EXTENSION_RUNTIME_VERSION}`);
  }
  if (!['private', 'unlisted', 'public'].includes(String(manifest.distribution))) {
    errors.push('distribution must be private, unlisted, or public');
  }

  if (manifest.documentation !== undefined) {
    const documentation = asRecord(manifest.documentation, 'documentation', errors);
    rejectUnknown(documentation, ['url', 'access', 'agent_instructions'], 'documentation', errors);
    if (documentation.access !== undefined && !['public', 'installation'].includes(String(documentation.access))) errors.push('documentation.access is invalid');
    if (documentation.access === 'installation' && documentation.agent_instructions !== undefined) errors.push('Private documentation must not contain inline instructions');
    validatePublicHttps(documentation.url, 'documentation.url', errors);
    if (documentation.agent_instructions !== undefined && (typeof documentation.agent_instructions !== 'string' || documentation.agent_instructions.length > 16000)) errors.push('documentation.agent_instructions must be text of at most 16000 characters');
  }
  const developer = asRecord(manifest.developer, 'developer', errors);
  requireString(developer.name, 'developer.name', errors);
  validatePublicHttps(developer.support_url, 'developer.support_url', errors);
  validatePublicHttps(developer.privacy_url, 'developer.privacy_url', errors);

  const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  if (!Array.isArray(manifest.permissions)) errors.push('permissions must be an array');
  const requestedScopes = new Set<string>();
  permissions.forEach((entry, index) => {
    const permission = asRecord(entry, `permissions[${index}]`, errors);
    const scope = requireString(permission.scope, `permissions[${index}].scope`, errors);
    if (permission.optional !== undefined && typeof permission.optional !== 'boolean') errors.push(`permissions[${index}].optional must be a boolean`);
    if (permission.optional === true && !contract) errors.push(`permissions[${index}].optional requires a contract`);
    if (!(scope in EXTENSION_SCOPE_REGISTRY)) errors.push(`permissions[${index}].scope is unknown`);
    if (requestedScopes.has(scope)) errors.push(`permissions contains duplicate scope "${scope}"`);
    requestedScopes.add(scope);
    requireString(permission.reason, `permissions[${index}].reason`, errors);
  });

  const secretConfigKeys = validateConfigSchema(manifest.config_schema, 'config_schema', errors);
  if (manifest.live_files !== undefined) {
    const files = validateRecordCall(manifest, 'live_files', EXTENSION_LIVE_FILES_FORMAT, ['extensions'], ['content:read'], errors);
    if (!Array.isArray(files.extensions) || !files.extensions.length || new Set(files.extensions).size !== files.extensions.length ||
        files.extensions.some(extension => typeof extension !== 'string' || !Object.hasOwn(EXTENSION_LIVE_FILE_TYPES, extension)))
      errors.push(`live_files.extensions must list file types among ${Object.keys(EXTENSION_LIVE_FILE_TYPES).join(', ')}`);
  }
  if (manifest.content_sync !== undefined) {
    const sync = validateRecordCall(manifest, 'content_sync', EXTENSION_CONTENT_SYNC_FORMAT, ['action_label', 'source_name', 'secrets'], ['content:read', 'content:write'], errors);
    if (typeof sync.action_label !== 'string' || !sync.action_label.trim() || sync.action_label.length > 40) errors.push('content_sync.action_label must be 1–40 characters, for example "Fetch matches"');
    if (sync.source_name !== undefined && (typeof sync.source_name !== 'string' || !sync.source_name.trim() || sync.source_name.length > 60)) errors.push('content_sync.source_name must be 1–60 characters');
    if (sync.secrets !== undefined && (!Array.isArray(sync.secrets) || new Set(sync.secrets).size !== sync.secrets.length || sync.secrets.some(key => !secretConfigKeys.has(String(key)))))
      errors.push('content_sync.secrets must name unique secret config_schema properties');
  }

  const componentIds = new Set<string>();
  const components = isRecord(manifest.frontend) && Array.isArray(manifest.frontend.components)
    ? manifest.frontend.components
    : [];
  if (manifest.frontend !== undefined && (!isRecord(manifest.frontend) || !Array.isArray(manifest.frontend.components))) {
    errors.push('frontend.components must be an array');
  }
  components.forEach((entry, index) => {
    const component = asRecord(entry, `frontend.components[${index}]`, errors);
    const componentId = requireString(component.id, `frontend.components[${index}].id`, errors);
    if (componentId && !/^[a-z][a-z0-9-]{0,62}$/.test(componentId)) errors.push(`frontend.components[${index}].id has an invalid format`);
    if (componentIds.has(componentId)) errors.push(`frontend component id "${componentId}" is duplicated`);
    componentIds.add(componentId);
    requireString(component.label, `frontend.components[${index}].label`, errors);
    const mode = component.render_mode;
    if (mode !== 'bundled_component' && mode !== 'embedded_app' && mode !== 'contract_component') errors.push(`frontend.components[${index}].render_mode is invalid`);
    if (mode === 'contract_component' && !contract) errors.push(`frontend.components[${index}].render_mode contract_component requires a contract`);
    for (const call of ['variants', 'default_markup'] as const) {
      if (component[call] === undefined) continue;
      if (mode !== 'contract_component') { errors.push(`frontend.components[${index}].${call} requires render_mode contract_component`); continue; }
      const declared = asRecord(component[call], `frontend.components[${index}].${call}`, errors);
      rejectUnknown(declared, ['path'], `frontend.components[${index}].${call}`, errors);
      if (typeof declared.path !== 'string' || !/^\/[a-zA-Z0-9_/-]+$/.test(declared.path) || declared.path.includes('//'))
        errors.push(`frontend.components[${index}].${call}.path must be an unencoded relative API path`);
    }
    // Settings live in the app and the markup names a variant, so a contract component has no props.
    if (mode === 'contract_component' && component.props_schema !== undefined) errors.push(`frontend.components[${index}].props_schema is not supported by contract components; use variants`);
    if (mode === 'contract_component' && component.page_handoff !== undefined) errors.push(`frontend.components[${index}].page_handoff is not supported by contract components`);
    validateUrlInputs(component.url_context as ExtensionUrlContextDeclaration | undefined, `frontend.components[${index}].url_context`, errors);
    const formBindings = component.form_bindings === undefined
      ? []
      : Array.isArray(component.form_bindings)
        ? component.form_bindings
        : [];
    if (component.form_bindings !== undefined && !Array.isArray(component.form_bindings)) {
      errors.push(`frontend.components[${index}].form_bindings must be an array`);
    }
    const bindingIds = new Set<string>();
    formBindings.forEach((bindingInput, bindingIndex) => {
      const binding = asRecord(
        bindingInput,
        `frontend.components[${index}].form_bindings[${bindingIndex}]`,
        errors,
      );
      rejectUnknown(
        binding,
        ['id', 'form_id'],
        `frontend.components[${index}].form_bindings[${bindingIndex}]`,
        errors,
      );
      const bindingId = requireString(
        binding.id,
        `frontend.components[${index}].form_bindings[${bindingIndex}].id`,
        errors,
      );
      const formId = requireString(
        binding.form_id,
        `frontend.components[${index}].form_bindings[${bindingIndex}].form_id`,
        errors,
      );
      if (bindingId && !/^[a-z][a-z0-9_-]{0,62}$/.test(bindingId)) {
        errors.push(`frontend.components[${index}].form_bindings[${bindingIndex}].id has an invalid format`);
      }
      if (formId && !/^[a-z][a-z0-9_-]{0,62}$/.test(formId)) {
        errors.push(`frontend.components[${index}].form_bindings[${bindingIndex}].form_id has an invalid format`);
      }
      if (bindingIds.has(bindingId)) {
        errors.push(`frontend component "${componentId}" has duplicate form binding "${bindingId}"`);
      }
      bindingIds.add(bindingId);
    });
    if (formBindings.length > 0 && !requestedScopes.has('forms:submit')) {
      errors.push(`frontend component "${componentId}" requires the forms:submit permission`);
    }
    if (component.page_handoff !== undefined && typeof component.page_handoff !== 'boolean') {
      errors.push(`frontend.components[${index}].page_handoff must be a boolean`);
    }
    if (component.page_handoff === true && !requestedScopes.has('page_handoff:read')) {
      errors.push(`frontend component "${componentId}" requires the page_handoff:read permission`);
    }
    const entryData = asRecord(component.entry, `frontend.components[${index}].entry`, errors);
    if (mode === 'bundled_component') {
      validatePublicHttps(entryData.script_url, `frontend.components[${index}].entry.script_url`, errors);
      validateDigest(entryData.script_sha256, `frontend.components[${index}].entry.script_sha256`, errors);
      if (entryData.style_url !== undefined) {
        validatePublicHttps(entryData.style_url, `frontend.components[${index}].entry.style_url`, errors);
        validateDigest(entryData.style_sha256, `frontend.components[${index}].entry.style_sha256`, errors);
      }
    } else if (mode === 'contract_component') {
      // No digest: the module is the contract's stable address and serves the current release.
      // Without module_url the component is static: its default markup is the whole component.
      rejectUnknown(entryData, ['module_url'], `frontend.components[${index}].entry`, errors);
      if (entryData.module_url !== undefined) validatePublicHttps(entryData.module_url, `frontend.components[${index}].entry.module_url`, errors);
    } else if (mode === 'embedded_app') {
      const frameUrl = validatePublicHttps(entryData.frame_url, `frontend.components[${index}].entry.frame_url`, errors);
      if (frameUrl && entryData.frame_origin) {
        try {
          if (new URL(frameUrl).origin !== String(entryData.frame_origin)) errors.push(`frontend.components[${index}].entry.frame_origin must match frame_url`);
        } catch { /* frame_url error already reported */ }
      }
    }
  });

  const pageIds = new Set<string>();
  const pages = isRecord(manifest.admin) && Array.isArray(manifest.admin.pages) ? manifest.admin.pages : [];
  if (manifest.admin !== undefined && (!isRecord(manifest.admin) || !Array.isArray(manifest.admin.pages))) errors.push('admin.pages must be an array');
  pages.forEach((entry, index) => {
    const page = asRecord(entry, `admin.pages[${index}]`, errors);
    const pageId = requireString(page.id, `admin.pages[${index}].id`, errors);
    if (pageIds.has(pageId)) errors.push(`admin page id "${pageId}" is duplicated`);
    pageIds.add(pageId);
    requireString(page.label, `admin.pages[${index}].label`, errors);
    validatePublicHttps(page.launch_url, `admin.pages[${index}].launch_url`, errors);
    if (page.native !== undefined) {
      const native = asRecord(page.native, `admin.pages[${index}].native`, errors);
      rejectUnknown(native, ['sdk_version', 'script_url', 'script_sha256', 'api_base_url'], `admin.pages[${index}].native`, errors);
      if (native.sdk_version !== 1) errors.push(`admin.pages[${index}].native.sdk_version must be 1`);
      validatePublicHttps(native.script_url, `admin.pages[${index}].native.script_url`, errors);
      validatePublicHttps(native.api_base_url, `admin.pages[${index}].native.api_base_url`, errors);
      if (typeof native.script_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(native.script_sha256)) errors.push(`admin.pages[${index}].native.script_sha256 must be a SHA-256 digest`);
    }
    if (!['read', 'write', 'admin'].includes(String(page.minimum_permission))) errors.push(`admin.pages[${index}].minimum_permission is invalid`);
  });

  if (manifest.api !== undefined) {
    const api = asRecord(manifest.api, 'api', errors);
    rejectUnknown(api, ['base_url', 'routes', 'authentication'], 'api', errors);
    validatePublicHttps(api.base_url, 'api.base_url', errors);
    if (api.authentication !== undefined && !['signed_installation', 'none'].includes(String(api.authentication))) {
      errors.push('api.authentication must be signed_installation or none');
    }
    const routes = Array.isArray(api.routes) ? api.routes : [];
    if (!Array.isArray(api.routes)) errors.push('api.routes must be an array');
    routes.forEach((entry, index) => {
      const route = asRecord(entry, `api.routes[${index}]`, errors);
      rejectUnknown(route, ['path', 'methods', 'preview_methods'], `api.routes[${index}]`, errors);
      const routePath = requireString(route.path, `api.routes[${index}].path`, errors);
      if (!routePath.startsWith('/') || routePath.includes('..') || (routePath.includes('*') && !routePath.endsWith('/*'))) {
        errors.push(`api.routes[${index}].path must be an absolute path with an optional trailing wildcard`);
      }
      const methods = Array.isArray(route.methods) ? route.methods : [];
      if (!methods.length || methods.some((method) => !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(String(method)))) {
        errors.push(`api.routes[${index}].methods contains an unsupported method`);
      }
      const previewMethods = route.preview_methods === undefined
        ? []
        : Array.isArray(route.preview_methods)
          ? route.preview_methods
          : [];
      if (route.preview_methods !== undefined && !Array.isArray(route.preview_methods)) {
        errors.push(`api.routes[${index}].preview_methods must be an array`);
      } else if (route.preview_methods !== undefined && previewMethods.length === 0) {
        errors.push(`api.routes[${index}].preview_methods must not be empty`);
      } else if (previewMethods.some((method) => !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(String(method)))) {
        errors.push(`api.routes[${index}].preview_methods contains an unsupported method`);
      } else if (previewMethods.some((method) => !methods.includes(method))) {
        errors.push(`api.routes[${index}].preview_methods must be a subset of methods`);
      }
    });
  }

  if (manifest.auth !== undefined) {
    const auth = asRecord(manifest.auth, 'auth', errors);
    if (auth.pairing_url !== undefined) validatePublicHttps(auth.pairing_url, 'auth.pairing_url', errors);
    if (auth.provisioning_url !== undefined) validatePublicHttps(auth.provisioning_url, 'auth.provisioning_url', errors);
  }

  if (manifest.events !== undefined) {
    const events = asRecord(manifest.events, 'events', errors);
    const subscriptions = Array.isArray(events.subscriptions) ? events.subscriptions : [];
    const allowedEvents: ExtensionLifecycleEvent[] = [
      'extension.installed', 'extension.updated', 'extension.disabled',
      'extension.uninstalled', 'extension.credential_rotated',
    ];
    if (!Array.isArray(events.subscriptions)) errors.push('events.subscriptions must be an array');
    if (subscriptions.some((event) => !allowedEvents.includes(event as ExtensionLifecycleEvent))) {
      errors.push('events.subscriptions contains an unsupported event');
    }
    if (events.webhook_url !== undefined) validatePublicHttps(events.webhook_url, 'events.webhook_url', errors);
    if (events.secret_config_key !== undefined && !secretConfigKeys.has(String(events.secret_config_key))) {
      errors.push('events.secret_config_key must reference a secret config property');
    }
    if (subscriptions.length && !events.webhook_url) errors.push('events.webhook_url is required when subscriptions are declared');
  }

  return errors.length
    ? { valid: false, errors }
    : { valid: true, errors: [], manifest: input as ExtensionManifest };
}

function readInputValue(
  input: ExtensionUrlInput | ExtensionRawQueryInput,
  value: string | null,
): string | null {
  if (value === null) return null;
  const maxLength = input.max_length ?? 4096;
  if (value.length > maxLength) return null;
  if (input.pattern) {
    try {
      if (!new RegExp(input.pattern).test(value)) return null;
    } catch {
      return null;
    }
  }
  return value;
}

function fragmentParams(url: URL): URLSearchParams {
  const raw = url.hash.replace(/^#/, '');
  return new URLSearchParams(raw);
}

export function captureExtensionUrlContext(
  declaration: ExtensionUrlContextDeclaration | undefined,
  urlInput: string | URL,
  pathValues: Record<string, string> = {},
): ExtensionUrlCapture {
  const url = typeof urlInput === 'string' ? new URL(urlInput, 'https://typeroll.invalid') : new URL(urlInput.toString());
  const values: Record<string, string> = {};
  const presence: ExtensionUrlCapture['presence'] = {};
  const consumedQuery: string[] = [];
  const consumedFragment: string[] = [];
  const fragments = fragmentParams(url);

  const capture = (source: 'query' | 'fragment' | 'path', input: ExtensionUrlInput, raw: string | null) => {
    const value = readInputValue(input, raw);
    if (value === null) return;
    const exposed = input.expose_as ?? input.name;
    values[exposed] = value;
    presence[exposed] = { source, sensitive: input.sensitive === true };
    if (input.consume) {
      if (source === 'query') consumedQuery.push(input.name);
      if (source === 'fragment') consumedFragment.push(input.name);
    }
  };

  for (const input of declaration?.query ?? []) capture('query', input, url.searchParams.get(input.name));
  for (const input of declaration?.fragment ?? []) capture('fragment', input, fragments.get(input.name));
  const segments = url.pathname.split('/').filter(Boolean).map((segment) => {
    try { return decodeURIComponent(segment); } catch { return ''; }
  });
  for (const input of declaration?.path ?? []) {
    const index = input.segment === undefined ? undefined : input.segment < 0 ? segments.length + input.segment : input.segment;
    capture('path', input, pathValues[input.name] ?? (index === undefined ? null : segments[index] ?? null));
  }

  let consumedRawQuery = false;
  if (declaration?.raw_query) {
    const raw = url.search.startsWith('?') ? url.search.slice(1) : url.search;
    let decodedRaw: string | null = null;
    if (raw && !raw.includes('=')) {
      try { decodedRaw = decodeURIComponent(raw); } catch { decodedRaw = null; }
    }
    const value = readInputValue(declaration.raw_query, decodedRaw);
    if (value !== null) {
      const exposed = declaration.raw_query.expose_as ?? declaration.raw_query.name ?? 'raw_query';
      values[exposed] = value;
      presence[exposed] = { source: 'raw_query', sensitive: declaration.raw_query.sensitive === true };
      consumedRawQuery = declaration.raw_query.consume === true;
    }
  }

  return {
    values,
    presence,
    consumed_query: consumedQuery,
    consumed_fragment: consumedFragment,
    consumed_raw_query: consumedRawQuery,
  };
}

export function urlAfterExtensionContextConsumption(urlInput: string | URL, captures: ExtensionUrlCapture[]): string {
  const url = typeof urlInput === 'string' ? new URL(urlInput, 'https://typeroll.invalid') : new URL(urlInput.toString());
  const fragments = fragmentParams(url);
  let clearRawQuery = false;
  let fragmentChanged = false;
  for (const capture of captures) {
    for (const name of capture.consumed_query) url.searchParams.delete(name);
    for (const name of capture.consumed_fragment) {
      if (fragments.has(name)) {
        fragments.delete(name);
        fragmentChanged = true;
      }
    }
    clearRawQuery ||= capture.consumed_raw_query;
  }
  if (clearRawQuery) url.search = '';
  if (fragmentChanged) {
    const fragment = fragments.toString();
    url.hash = fragment ? `#${fragment}` : '';
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

export function createExtensionUrlRuntime(values: Record<string, string>) {
  const available = new Map(Object.entries(values));
  return {
    get(name: string): string | undefined {
      return available.get(name);
    },
    consume(name: string): string | undefined {
      const value = available.get(name);
      available.delete(name);
      return value;
    },
    has(name: string): boolean {
      return available.has(name);
    },
  };
}

export function createExtensionNavigation(initial = 'root') {
  let current = initial;
  const listeners = new Set<(view: string) => void>();
  return {
    get current(): string { return current; },
    navigate(view: string): void {
      if (typeof view !== 'string' || !view.trim() || view === current) return;
      current = view;
      for (const listener of listeners) listener(current);
    },
    subscribe(listener: (view: string) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function extensionPropsToFields(schema: ExtensionObjectSchema | undefined): FieldDefinition[] {
  const required = new Set(schema?.required ?? []);
  const fieldFor = (name: string, property: ExtensionJsonSchemaProperty, isRequired = false): FieldDefinition => {
    let type: FieldDefinition['type'] = 'text';
    if (property.type === 'boolean') type = 'boolean';
    else if (property.type === 'number' || property.type === 'integer') type = 'number';
    else if (property.format === 'url') type = 'url';
    else if (property.format === 'email') type = 'email';
    else if (property.enum?.length) type = 'select';
    else if (property.type === 'array') {
      type = property.items?.type === 'object' ? 'array' : 'list_simple';
    } else if (property.type === 'object') type = 'object';
    return {
      name,
      type,
      label: property.title ?? name.replace(/[_-]+/g, ' ').replace(/^./, (char) => char.toUpperCase()),
      required: isRequired,
      default: property.default,
      options: property.enum?.map(String),
      option_labels: property.enum_labels,
      fields: property.type === 'object'
        ? Object.entries(property.properties ?? {}).map(([childName, child]) => fieldFor(childName, child, property.required?.includes(childName)))
        : property.type === 'array' && property.items?.type === 'object'
          ? Object.entries(property.items.properties ?? {}).map(([childName, child]) => fieldFor(childName, child, property.items?.required?.includes(childName)))
          : undefined,
    };
  };
  return Object.entries(schema?.properties ?? {}).map(([name, property]) =>
    fieldFor(name, property, required.has(name)));
}
