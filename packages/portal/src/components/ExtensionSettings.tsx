import { useEffect, useRef, useState } from 'react';
import {
  Blocks,
  Check,
  CheckCircle2,
  ChevronDown,
  Code2,
  Copy,
  ExternalLink,
  KeyRound,
  Link2,
  PackagePlus,
  Settings2,
  ShieldCheck,
  TriangleAlert,
  Wrench,
} from 'lucide-react';
import type { ExtensionObjectSchema } from '@typeroll/shared';
import AppConfigFields from './AppConfigFields';
import { configFields, configPatch, configValues, type ConfigValues } from './app-config-model';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';

interface Installation {
  id: string;
  extension_id: string;
  developer_org_id: string;
  version: string;
  initial_version?: string;
  current_version?: string;
  automatically_updated?: boolean;
  pending_activation_version?: string;
  pending_activation_manifest?: {
    permissions: Array<{ scope: string; reason: string }>;
    config_schema?: ExtensionObjectSchema;
  };
  release_resolution?: 'resolved' | 'no_compatible_release';
  status: string;
  granted_scopes: string[];
  /** Masked: a stored key is never sent. */
  config?: Record<string, unknown>;
  version_status?: string;
  components?: Array<{ id: string; label: string; block_type_id: string }>;
  issuer_trust?: { status: 'pending' | 'trusted' | 'revoked'; paired_at?: string } | null;
  /** Every permission of the current release with its grant (lib/extensions/installation-review.ts). */
  requested_permissions?: ReviewedPermission[];
  connection?: { status: 'connected' | 'reconnect_needed' | 'failed' | 'not_connected' | 'manual'; detail?: string; missing_scopes?: string[] };
  manifest?: {
    name: string;
    developer: { name: string };
    permissions: Array<{ scope: string; reason: string; optional?: boolean }>;
    auth?: { pairing_url?: string; provisioning_url?: string };
    data_handling?: { personal_data: boolean; data_location?: string };
  };
}

interface ReviewedPermission {
  scope: string;
  description: string;
  reason: string;
  optional: boolean;
  sensitive: boolean;
  granted: boolean;
  requested: boolean;
}

interface ProvisioningAnswer {
  status?: 'connected' | 'failed' | 'not_required';
  error?: string;
  detail?: string;
}

interface CatalogEntry {
  extension_id: string;
  developer_org_id: string;
  version: string;
  name: string;
  developer_name: string;
  description?: string;
  permissions: Array<{ scope: string; reason: string; optional?: boolean }>;
  data_handling?: { personal_data: boolean; data_location?: string };
}

interface Feedback {
  kind: 'success' | 'error';
  message: string;
  /** The installation whose connection can be tried again from the message. */
  retryConnect?: string;
}

/** The permissions of an installation, also for an answer from before they were reviewed by the server. */
function reviewedPermissions(item: Installation): ReviewedPermission[] {
  return item.requested_permissions ?? item.granted_scopes.map((scope) => ({
    scope, description: '', reason: item.manifest?.permissions.find((candidate) => candidate.scope === scope)?.reason ?? '',
    optional: false, sensitive: false, granted: true, requested: true,
  }));
}

/** What went wrong with a delivery, in the server's general words. */
function provisioningProblem(answer: ProvisioningAnswer | undefined, fallback: string): string {
  return (answer?.detail ?? answer?.error ?? fallback).replace(/\.$/, '');
}

function extensionName(item: Installation): string {
  return item.manifest?.name ?? item.extension_id;
}

function formatPairedAt(value?: string): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { dateStyle: 'medium' });
}

export default function ExtensionSettings({ siteId }: { siteId: string }) {
  const [items, setItems] = useState<Installation[]>([]);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [credential, setCredential] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** What the app asks for before it can be installed, once the server has said so. */
  const [asked, setAsked] = useState<ExtensionObjectSchema | null>(null);
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  const [selectedCatalog, setSelectedCatalog] = useState<CatalogEntry | null>(null);
  const [copied, setCopied] = useState('');
  /** Approving, enabling and connecting are for the organization that owns the site. */
  const [isOwner, setIsOwner] = useState(true);
  const notice = useRef<HTMLDivElement>(null);
  const [announced, setAnnounced] = useState(0);

  async function load() {
    const response = await fetch(`/api/sites/${siteId}/extensions`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? 'Failed to load extensions');
    setItems(data.extensions ?? []);
    setIsOwner(data.is_owner !== false);
  }

  // The control that started a permission or connection change can be gone afterwards: the answer takes the focus.
  useEffect(() => { if (announced) notice.current?.focus(); }, [announced]);
  function announce(next: Feedback) {
    setFeedback(next);
    setAnnounced((count) => count + 1);
  }

  useEffect(() => {
    load().catch((error) => setFeedback({ kind: 'error', message: error.message }));
  }, [siteId]);

  useEffect(() => {
    fetch('/api/extensions/catalog').then(async (response) => {
      const data = await response.json();
      if (response.ok) setCatalog(data.extensions ?? []);
    }).catch(() => undefined);
  }, []);

  function beginAction() {
    setBusy(true);
    setFeedback(null);
  }

  async function install(event: React.FormEvent<HTMLFormElement>, config: Record<string, unknown>) {
    event.preventDefault();
    beginAction();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const scopes = String(form.get('scopes') ?? '').split(/[\s,]+/).filter(Boolean);
    const response = await fetch(`/api/sites/${siteId}/extensions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        developer_org_id: form.get('developer_org_id'),
        extension_id: form.get('extension_id'),
        version: form.get('version'),
        granted_scopes: scopes,
        config,
      }),
    });
    const data = await response.json();
    setBusy(false);
    if (!response.ok) {
      if (data.code === 'extension_config_invalid' && data.config_schema) setAsked(data.config_schema);
      setFeedback({ kind: 'error', message: data.error ?? 'Installation failed' });
      return;
    }
    setAsked(null);
    formElement.reset();
    setSelectedCatalog(null);
    const provisioning = data.installation?.credential_provisioning as ProvisioningAnswer | undefined;
    const withheld = (data.warnings as Array<{ code: string; scopes?: string[] }> | undefined)?.find((warning) => warning.code === 'optional_scopes_not_granted')?.scopes ?? [];
    const later = withheld.length ? ` Optional permissions (${withheld.join(', ')}) are not part of the installation; approve them below when you want them.` : '';
    setFeedback(provisioning?.status === 'failed'
      ? { kind: 'error', message: `Extension installed, but connecting it to the provider failed: ${provisioningProblem(provisioning, 'unknown error')}. Use "Reconnect" once the cause is fixed.${later}`, retryConnect: data.installation?.id }
      : { kind: 'success', message: `${provisioning?.status === 'connected' ? 'Extension installed and connected to its provider.' : 'Extension installed. You can now add its frontend blocks to your pages.'}${later}` });
    await load();
  }

  async function setStatus(item: Installation, status: 'enabled' | 'disabled') {
    beginAction();
    const response = await fetch(`/api/sites/${siteId}/extensions/${item.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    const data = await response.json();
    setBusy(false);
    if (!response.ok) return setFeedback({ kind: 'error', message: data.error ?? 'Update failed' });
    setFeedback({ kind: 'success', message: `${extensionName(item)} ${status === 'enabled' ? 'enabled' : 'disabled'}.` });
    await load();
  }

  async function activate(item: Installation, form: HTMLFormElement, config: Record<string, unknown>) {
    beginAction();
    try {
      const values = new FormData(form);
      const response = await fetch(`/api/sites/${siteId}/extensions/${item.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: item.pending_activation_version, config, granted_scopes: values.getAll('scope') }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? 'Activation failed');
      await load();
      setFeedback({ kind: 'success', message: `${extensionName(item)} updated for this site. Check its connection and settings before publishing updated pages.` });
    } catch (error) {
      setFeedback({ kind: 'error', message: error instanceof Error ? error.message : 'Activation failed' });
    } finally { setBusy(false); }
  }

  async function rotate(item: Installation) {
    if (!await confirmInPage(dangerConfirmation('Rotate this installation credential?', 'The previous credential gets a five-minute grace period.', 'Rotate credential'))) return;
    beginAction();
    setCredential(null);
    const response = await fetch(`/api/sites/${siteId}/extensions/${item.id}/rotate-credential`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grace_seconds: 300 }),
    });
    const data = await response.json();
    setBusy(false);
    if (!response.ok) return setFeedback({ kind: 'error', message: data.error ?? 'Rotation failed' });
    setCredential(data.credential);
    setFeedback({ kind: 'success', message: `A new credential was created for ${extensionName(item)}.` });
  }

  async function connectProvider(item: Installation) {
    beginAction();
    try {
      const response = await fetch(`/api/sites/${siteId}/extensions/${item.id}/connect`, { method: 'POST' });
      const data = await response.json().catch(() => ({}));
      // A refused delivery is recorded on the installation, so the card is read again either way.
      await load().catch(() => undefined);
      announce(response.ok
        ? { kind: 'success', message: `${extensionName(item)} is connected. Typeroll delivered a new credential to the provider; the previous one stops working in five minutes.` }
        : { kind: 'error', message: `Connecting ${extensionName(item)} to its provider failed: ${provisioningProblem(data.provisioning, data.error ?? 'unknown error')}.`, ...(data.provisioning ? { retryConnect: item.id } : {}) });
    } catch {
      announce({ kind: 'error', message: `Connecting ${extensionName(item)} to its provider failed: Typeroll could not be reached.`, retryConnect: item.id });
    } finally { setBusy(false); }
  }

  /** One action for the administrator: save the grant, then deliver a credential that carries it. */
  async function approvePermission(item: Installation, permission: ReviewedPermission) {
    beginAction();
    try {
      const response = await fetch(`/api/sites/${siteId}/extensions/${item.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ granted_scopes: [...new Set([...item.granted_scopes, permission.scope])], reconnect: true }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return announce({ kind: 'error', message: data.error ?? `Approving ${permission.scope} failed. Nothing was changed.` });
      const provisioning = data.credential_provisioning as ProvisioningAnswer | undefined;
      await load().catch(() => undefined);
      const name = extensionName(item);
      announce(provisioning?.status === 'failed'
        ? { kind: 'error', message: `${permission.scope} is approved for ${name}, but reconnecting the app failed: ${provisioningProblem(provisioning, 'unknown error')}. The app cannot use the permission until it is reconnected.`, retryConnect: item.id }
        : provisioning?.status === 'not_required'
          ? { kind: 'success', message: `${permission.scope} is approved for ${name}. This app is not connected automatically: rotate its credential and give the new one to the provider before the app can use the permission.` }
          : { kind: 'success', message: `${permission.scope} is approved for ${name}, and the app is reconnected with it.` });
    } catch {
      announce({ kind: 'error', message: `Approving ${permission.scope} failed: Typeroll could not be reached.` });
    } finally { setBusy(false); }
  }

  async function revokePermission(item: Installation, permission: ReviewedPermission) {
    const name = extensionName(item);
    if (!await confirmInPage(dangerConfirmation(`Revoke ${permission.scope} from ${name}?`, 'The app loses this permission at once. What it does with it stops working until the permission is approved again.', 'Revoke permission'))) return;
    beginAction();
    try {
      const response = await fetch(`/api/sites/${siteId}/extensions/${item.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ granted_scopes: item.granted_scopes.filter((scope) => scope !== permission.scope) }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return announce({ kind: 'error', message: data.error ?? `Revoking ${permission.scope} failed. Nothing was changed.` });
      await load().catch(() => undefined);
      announce({ kind: 'success', message: `${permission.scope} is revoked from ${name}.` });
    } catch {
      announce({ kind: 'error', message: `Revoking ${permission.scope} failed: Typeroll could not be reached.` });
    } finally { setBusy(false); }
  }

  async function pairIssuer(item: Installation) {
    beginAction();
    const response = await fetch(`/api/sites/${siteId}/extensions/${item.id}/pair`, { method: 'POST' });
    const data = await response.json();
    setBusy(false);
    if (!response.ok) return setFeedback({ kind: 'error', message: data.error ?? 'Secure connection failed' });
    setFeedback({ kind: 'success', message: `${extensionName(item)} now trusts this Typeroll instance.` });
    await load();
  }

  async function uninstall(item: Installation) {
    if (!await confirmInPage(dangerConfirmation(`Uninstall ${extensionName(item)}?`, 'Existing page blocks will remain as unavailable placeholders.', 'Uninstall'))) return;
    beginAction();
    const response = await fetch(`/api/sites/${siteId}/extensions/${item.id}`, { method: 'DELETE' });
    const data = await response.json();
    setBusy(false);
    if (!response.ok) return setFeedback({ kind: 'error', message: data.error ?? 'Uninstall failed' });
    setFeedback({ kind: 'success', message: `${extensionName(item)} uninstalled.` });
    await load();
  }

  async function copy(value: string, key: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      window.setTimeout(() => setCopied((current) => current === key ? '' : current), 1800);
    } catch {
      setFeedback({ kind: 'error', message: 'Could not copy automatically. Select and copy the value manually.' });
    }
  }

  return <div className="extensions">
    <div className="extensions__intro">
      <div className="extensions__intro-icon"><Blocks size={24} aria-hidden="true" /></div>
      <div>
        <h2>Connect services and custom applications</h2>
        <p>Extensions can add interactive blocks to your public site and secure tools to Typeroll admin. The application backend remains hosted and operated by its developer; premium Typeroll Apps are operated only by Typeroll.</p>
      </div>
    </div>

    <div aria-live="polite" aria-atomic="true">
      {feedback && <div ref={notice} tabIndex={-1} className={`extensions__notice extensions__notice--${feedback.kind}`}>
        {feedback.kind === 'success' ? <CheckCircle2 size={19} aria-hidden="true" /> : <TriangleAlert size={19} aria-hidden="true" />}
        <span>{feedback.message}</span>
        {feedback.retryConnect && items.some((item) => item.id === feedback.retryConnect) && <button type="button" className="btn btn--secondary btn--sm" disabled={busy || !isOwner}
          onClick={() => { const item = items.find((candidate) => candidate.id === feedback.retryConnect); if (item) void connectProvider(item); }}>Retry</button>}
        <button type="button" className="extensions__notice-dismiss" aria-label="Dismiss message" onClick={() => setFeedback(null)}>×</button>
      </div>}
    </div>

    {credential && <div className="extensions__credential">
      <KeyRound size={21} aria-hidden="true" />
      <div>
        <strong>Copy the new credential now</strong>
        <p>It is shown only once. Store it in the extension provider's secret manager.</p>
        <div className="extensions__code-row">
          <code>{credential}</code>
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => copy(credential, 'credential')}>
            {copied === 'credential' ? <Check size={15} /> : <Copy size={15} />}
            {copied === 'credential' ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>
    </div>}

    {catalog.length > 0 && <section className="extensions__section">
      <div className="extensions__section-heading">
        <div><span className="extensions__eyebrow">Reviewed for this Typeroll instance</span><h2>Extension catalog</h2></div>
      </div>
      <div className="extensions__catalog">
        {catalog.map((entry) => <article className="extensions__catalog-card" key={`${entry.developer_org_id}:${entry.extension_id}`}>
          <div className="extensions__app-icon">{entry.name.slice(0, 1).toUpperCase()}</div>
          <div className="extensions__catalog-copy">
            <h3>{entry.name}</h3>
            <p className="extensions__meta">By {entry.developer_name} · Version {entry.version}</p>
            {entry.description && <p>{entry.description}</p>}
          </div>
          <button type="button" className="btn btn--secondary" onClick={() => setSelectedCatalog(entry)}>Review and install</button>
        </article>)}
      </div>
    </section>}

    {selectedCatalog && <section className="extensions__install-card">
      <div className="extensions__install-heading">
        <div className="extensions__app-icon extensions__app-icon--large">{selectedCatalog.name.slice(0, 1).toUpperCase()}</div>
        <div><span className="extensions__eyebrow">Review installation</span><h2>Install {selectedCatalog.name}</h2><p>Check what the extension can access before adding it to this site.</p></div>
      </div>
      <InstallForm entry={selectedCatalog} asked={asked} busy={busy} onSubmit={install} onCancel={() => setSelectedCatalog(null)} />
    </section>}

    {!selectedCatalog && <details className="extensions__manual" open={catalog.length === 0 && items.length === 0}>
      <summary>
        <span className="extensions__summary-icon"><PackagePlus size={20} aria-hidden="true" /></span>
        <span><strong>Install a private or unlisted extension</strong><small>Use identifiers supplied by the extension developer.</small></span>
        <ChevronDown className="extensions__chevron" size={19} aria-hidden="true" />
      </summary>
      <div className="extensions__manual-body">
        <div className="extensions__manual-intro">
          <ShieldCheck size={20} aria-hidden="true" />
          <p>Private extensions must already be registered on this Typeroll instance or explicitly allowlisted for this site. Ask the developer for the three identifiers and the exact permissions below.</p>
        </div>
        <InstallForm asked={asked} busy={busy} onSubmit={install} />
      </div>
    </details>}

    <section className="extensions__section">
      <div className="extensions__section-heading">
        <div><span className="extensions__eyebrow">This site</span><h2>Installed extensions</h2></div>
        <span className="extensions__count">{items.length}</span>
      </div>
      <div className="extensions__installed">
        {items.map((item) => <InstalledExtension
          key={item.id}
          item={item}
          siteId={siteId}
          busy={busy}
          isOwner={isOwner}
          copied={copied}
          onCopy={copy}
          onApprove={approvePermission}
          onRevoke={revokePermission}
          onPair={pairIssuer}
          onSetStatus={setStatus}
          onActivate={activate} onRotate={rotate} onConnect={connectProvider}
          onUninstall={uninstall}
        />)}
        {!items.length && <div className="extensions__empty">
          <Blocks size={28} aria-hidden="true" />
          <h3>No extensions installed yet</h3>
          {/* The catalog is named only when it lists something to choose. */}
          <p>{catalog.length > 0 ? 'Choose one from the catalog or install a private extension above.' : 'Install a private extension above.'}</p>
        </div>}
      </div>
    </section>
    <style dangerouslySetInnerHTML={{ __html: styles }} />
  </div>;
}

function InstallForm({ entry, asked, busy, onSubmit, onCancel }: {
  entry?: CatalogEntry;
  asked: ExtensionObjectSchema | null;
  busy: boolean;
  onSubmit: (event: React.FormEvent<HTMLFormElement>, config: Record<string, unknown>) => void;
  onCancel?: () => void;
}) {
  const config = useConfig(asked ?? undefined);
  return <form key={entry?.extension_id ?? 'manual'} onSubmit={event => config.submit(event, onSubmit)} className="extensions__form">
    <div className="extensions__form-step">
      <span>1</span>
      <div><strong>Identify the extension</strong><small>These values must match a registered, immutable version.</small></div>
    </div>
    <div className="extensions__form-grid">
      <label className="field">
        <span>Developer organization</span>
        <input name="developer_org_id" required defaultValue={entry?.developer_org_id} readOnly={Boolean(entry)} placeholder="vendor-organization" autoComplete="off" />
        <small>The developer's Typeroll organization ID.</small>
      </label>
      <label className="field">
        <span>Extension ID</span>
        <input name="extension_id" required defaultValue={entry?.extension_id} readOnly={Boolean(entry)} placeholder="se.vendor.quote-generator" autoComplete="off" />
        <small>A namespaced ID supplied by the developer.</small>
      </label>
      <label className="field extensions__version-field">
        <span>Version</span>
        <input name="version" required defaultValue={entry?.version} readOnly={Boolean(entry)} placeholder="1.0.0" autoComplete="off" />
        <small>The starting release. Compatible published releases are selected automatically after installation.</small>
      </label>
    </div>

    <div className="extensions__form-step">
      <span>2</span>
      <div><strong>Approve permissions</strong><small>Only grant scopes the extension needs for this site.</small></div>
    </div>
    {entry?.permissions.length ? <div className="extensions__permissions-review">
      {entry.permissions.map((permission) => <div key={permission.scope}>
        <ShieldCheck size={17} aria-hidden="true" />
        <div><code>{permission.scope}</code>{permission.optional && <span className="extensions__tag">Optional</span>}<p>{permission.reason}</p>
          {permission.optional && <p>Not part of the installation. You approve it afterwards, under the installed extension, when you want what it adds.</p>}</div>
      </div>)}
      {entry.data_handling?.personal_data && <div className="extensions__data-note">
        <TriangleAlert size={17} aria-hidden="true" />
        <p>This provider declares external personal-data processing{entry.data_handling.data_location ? ` in ${entry.data_handling.data_location}` : ''}.</p>
      </div>}
    </div> : <label className="field">
      <span>Granted scopes</span>
      <input name="scopes" placeholder="content:read forms:write" autoComplete="off" />
      <small>Separate scopes with spaces or commas. Leave blank only when the extension requests none.</small>
    </label>}
    {entry && <input type="hidden" name="scopes" value={entry.permissions.filter((permission) => !permission.optional).map((permission) => permission.scope).join(' ')} />}

    <div className="extensions__form-step">
      <span>3</span>
      <div><strong>Settings</strong><small>{asked ? 'The app cannot start without these. Keys are encrypted and never shown again.' : 'If the app needs something to start, you are asked for it here. The rest is on its own page after the installation.'}</small></div>
    </div>
    {asked && <ConfigSection config={config} />}
    <div className="extensions__form-actions">
      <button className="btn" disabled={busy}>{busy ? 'Installing…' : 'Install extension'}</button>
      {onCancel && <button type="button" className="btn btn--secondary" onClick={onCancel}>Cancel</button>}
    </div>
  </form>;
}

/** The generated settings fields of one form, and what they send. */
function useConfig(schema: ExtensionObjectSchema | undefined, stored: Record<string, unknown> = {}) {
  const fields = configFields(schema, stored), before = configValues(fields, stored);
  const [changed, setChanged] = useState<ConfigValues>({}), [errors, setErrors] = useState<Record<string, string>>({});
  return {
    fields, values: { ...before, ...changed }, errors,
    change: (name: string, value: string | boolean) => { setChanged(current => ({ ...current, [name]: value })); setErrors(({ [name]: _gone, ...rest }) => rest); },
    submit(event: React.FormEvent<HTMLFormElement>, send: (event: React.FormEvent<HTMLFormElement>, config: Record<string, unknown>) => void) {
      event.preventDefault();
      const patch = configPatch(fields, { ...before, ...changed }, before);
      setErrors(patch.errors);
      if (!Object.keys(patch.errors).length) send(event, patch.config);
    },
  };
}
const ConfigSection = ({ config }: { config: ReturnType<typeof useConfig> }) => config.fields.length ? <div className="records-form"><AppConfigFields fields={config.fields} values={config.values} errors={config.errors} onChange={config.change} /></div> : null;

function PermissionRow({ permission, children }: { permission: ReviewedPermission; children?: React.ReactNode }) {
  return <li className="extensions__permission-row">
    <div className="extensions__permission-copy">
      <p className="extensions__permission-title">
        <code>{permission.scope}</code>
        {permission.requested && <span className="extensions__tag">{permission.optional ? 'Optional' : 'Required'}</span>}
        {permission.sensitive && <span className="extensions__tag extensions__tag--sensitive">Sensitive</span>}
      </p>
      {permission.description && <p>{permission.description}</p>}
      <p className="extensions__permission-reason">{permission.requested
        ? <><strong>Why the app asks:</strong> {permission.reason || 'No reason supplied.'}</>
        : 'The current release does not ask for this permission any more.'}</p>
    </div>
    {children}
  </li>;
}

function InstalledExtension({ item, siteId, busy, isOwner, copied, onCopy, onApprove, onRevoke, onPair, onSetStatus, onActivate, onRotate, onConnect, onUninstall }: {
  item: Installation;
  siteId: string;
  busy: boolean;
  isOwner: boolean;
  copied: string;
  onCopy: (value: string, key: string) => void;
  onApprove: (item: Installation, permission: ReviewedPermission) => void;
  onRevoke: (item: Installation, permission: ReviewedPermission) => void;
  onPair: (item: Installation) => void;
  onSetStatus: (item: Installation, status: 'enabled' | 'disabled') => void;
  onActivate: (item: Installation, form: HTMLFormElement, config: Record<string, unknown>) => void;
  onRotate: (item: Installation) => void;
  onConnect: (item: Installation) => void;
  onUninstall: (item: Installation) => void;
}) {
  const paired = item.issuer_trust?.status === 'trusted';
  const pairedAt = formatPairedAt(item.issuer_trust?.paired_at);
  const available = item.release_resolution !== 'no_compatible_release';
  const active = item.status === 'enabled' && available;
  const currentVersion = item.current_version ?? item.version;
  const pending = useConfig(item.pending_activation_manifest?.config_schema, item.config);
  const name = extensionName(item);
  const permissions = reviewedPermissions(item);
  const waiting = permissions.filter((permission) => permission.requested && !permission.granted);
  const granted = permissions.filter((permission) => permission.granted);
  // What Typeroll knows about the provider's credential; `manual` apps are connected by hand and not judged.
  const connection = item.connection?.status ?? 'manual';
  const disconnected = active && (connection === 'failed' || connection === 'not_connected');
  const stale = active && connection === 'reconnect_needed';
  const missing = item.connection?.missing_scopes ?? [];
  const status = !available ? { tone: 'danger', label: 'Unavailable' } : !active ? { tone: 'inactive', label: 'Disabled' }
    : disconnected ? { tone: 'danger', label: 'Not connected' } : stale ? { tone: 'warning', label: 'Reconnect needed' } : { tone: 'active', label: 'Active' };

  return <article className="extensions__installed-card">
    <header className="extensions__installed-header">
      <div className="extensions__app-title">
        <div className="extensions__app-icon extensions__app-icon--large">{extensionName(item).slice(0, 1).toUpperCase()}</div>
        <div>
          <h3>{extensionName(item)}</h3>
          <p>{item.manifest?.developer.name || 'Unknown developer'} · Current release {currentVersion}</p>
        </div>
      </div>
      <span className={`extensions__status extensions__status--${status.tone}`}>
        <span />{status.label}
      </span>
    </header>

    {(disconnected || stale) && <div className={`extensions__connection extensions__connection--${disconnected ? 'danger' : 'warning'}`} role="group" aria-label={`Connection of ${name}`}>
      <div><TriangleAlert size={21} aria-hidden="true" /><div>
        <strong>{disconnected ? `${name} is not connected to its provider` : `${name} must be reconnected`}</strong>
        <p>{disconnected
          ? `${item.connection?.detail ?? 'The provider holds no working credential for this installation.'} The app cannot reach this site until it is connected.`
          : `${missing.length ? `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} approved, but the app was last connected without ${missing.length === 1 ? 'it' : 'them'} and cannot use ${missing.length === 1 ? 'it' : 'them'} yet.` : 'The app was last connected before its permissions changed.'}${item.connection?.detail ? ` The last attempt failed: ${item.connection.detail}` : ''}`}</p>
        {!isOwner && <p>Only the organization that owns this site can reconnect it.</p>}
      </div></div>
      {isOwner && <button type="button" className="btn" disabled={busy} onClick={() => onConnect(item)} aria-label={`Reconnect ${name}`}>Reconnect</button>}
    </div>}

    {item.version_status === 'deprecated' && <div className="extensions__inline-warning"><TriangleAlert size={18} />The current release is deprecated. Typeroll will select its compatible replacement automatically when one is published.</div>}
    {!available && <div className="extensions__inline-error"><TriangleAlert size={18} />No compatible published release is currently available. This Extension is omitted, but it does not block the rest of the site from being built.</div>}

    {item.pending_activation_version && <details className="extensions__details">
      <summary><TriangleAlert size={17} /> Review update to {item.pending_activation_version} <ChevronDown size={17} /></summary>
      <form className="extensions__details-body" onSubmit={(event) => pending.submit(event, (submitted, config) => { submitted.preventDefault(); onActivate(item, submitted.currentTarget, config); })}>
        <p>This release requires activation for this site. Other sites keep their current release. Activation changes the app backend immediately; publish separately to update static pages.</p>
        <p>Review the app's migration instructions and prepare its connection before activating.</p>
        {(item.pending_activation_manifest?.permissions ?? []).map(permission => <label className="extensions__permission" key={permission.scope}>
          <input type="checkbox" name="scope" value={permission.scope} defaultChecked={item.granted_scopes.includes(permission.scope)} />
          <span><strong>{permission.scope}</strong><small>{permission.reason}</small></span>
        </label>)}
        <ConfigSection config={pending} />
        <button className="btn" disabled={busy || item.status === 'revoked'}>Activate for this site</button>
      </form>
    </details>}

    {waiting.length > 0 && item.status !== 'revoked' && <section className="extensions__requests" aria-labelledby={`extension-requests-${item.id}`}>
      <div className="extensions__subheading"><ShieldCheck size={18} aria-hidden="true" /><div>
        <h4 id={`extension-requests-${item.id}`}>Permissions waiting for approval</h4>
        <p>The current release of {name} asks for more than this site has approved. {waiting.some((permission) => !permission.optional)
          ? 'A required permission is missing, so parts of the app may not work until it is approved.'
          : 'The app works without an optional permission; approving it turns on what the app describes below.'}</p>
      </div></div>
      <ul className="extensions__permission-list">
        {waiting.map((permission) => <PermissionRow key={permission.scope} permission={permission}>
          {isOwner && <button type="button" className="btn" disabled={busy} aria-label={`Approve ${permission.scope} for ${name}`} onClick={() => onApprove(item, permission)}>Approve</button>}
        </PermissionRow>)}
      </ul>
      <p className="extensions__muted">{isOwner
        ? `Approving saves the permission and reconnects ${name} so it can use it.${waiting.some((permission) => permission.sensitive) ? ' A sensitive permission can change the site or reach private data: approve it only for an app you trust.' : ''}`
        : 'Only the organization that owns this site can approve permissions.'}</p>
    </section>}

    {item.status !== 'revoked' && <p className="extensions__open"><a className={disconnected ? 'btn btn--secondary' : 'btn'} href={`/app/sites/${siteId}/settings/extensions/${encodeURIComponent(item.id)}`}>Open {name}{disconnected ? ' settings' : ''}</a></p>}

    <div className="extensions__setup">
      <div className="extensions__setup-card">
        <span className="extensions__setup-number">1</span>
        <div className="extensions__setup-icon"><Blocks size={20} /></div>
        <div><strong>Add it to a page</strong><p>Use the visual editor, or paste the component tag in HTML mode.</p></div>
      </div>
      <div className={`extensions__setup-card ${paired || !item.manifest?.auth?.pairing_url ? 'extensions__setup-card--done' : ''}`}>
        <span className="extensions__setup-number">2</span>
        <div className="extensions__setup-icon"><Link2 size={20} /></div>
        <div><strong>{paired ? 'Secure connection ready' : item.manifest?.auth?.pairing_url ? 'Connect the provider' : 'No pairing required'}</strong><p>{paired ? `This Typeroll instance is trusted${pairedAt ? ` since ${pairedAt}` : ''}.` : item.manifest?.auth?.pairing_url ? 'Allow the provider to verify signed requests from this Typeroll instance.' : 'This extension does not require issuer pairing.'}</p></div>
      </div>
    </div>

    {item.components?.length ? <section className="extensions__components">
      <div className="extensions__subheading"><Code2 size={18} /><div><h4>Use on your site</h4><p>Each component is available in both editing modes.</p></div></div>
      <div className="extensions__component-list">
        {item.components.map((component) => {
          const snippet = `<x-extension block="${component.block_type_id}" />`;
          const copyKey = `${item.id}:${component.id}`;
          return <div className="extensions__component" key={component.id}>
            <div className="extensions__component-name"><strong>{component.label}</strong><code>{component.block_type_id}</code></div>
            <div className="extensions__use-options">
              <div><span className="extensions__option-label"><Blocks size={15} /> Visual editor</span><p>Open a page, choose <strong>Add block</strong>, then select <strong>{component.label}</strong>.</p><a href={`/app/sites/${siteId}`}>Open pages <ExternalLink size={13} /></a></div>
              <div><span className="extensions__option-label"><Code2 size={15} /> HTML mode</span><p>Paste this component tag where the application should appear.</p><div className="extensions__code-row"><code>{snippet}</code><button type="button" className="btn btn--secondary btn--sm" onClick={() => onCopy(snippet, copyKey)}>{copied === copyKey ? <Check size={14} /> : <Copy size={14} />}{copied === copyKey ? 'Copied' : 'Copy'}</button></div></div>
            </div>
          </div>;
        })}
      </div>
    </section> : <div className="extensions__no-components"><Settings2 size={18} /><p>This extension adds admin functionality but no frontend blocks.</p></div>}

    {item.manifest?.auth?.pairing_url && !paired && <div className="extensions__pairing">
      <div><ShieldCheck size={21} /><div><strong>Complete the secure connection</strong><p>This one-time handshake sends this Typeroll instance's public signing identity to the extension provider. No customer data or private keys are shared.</p></div></div>
      <button type="button" className="btn" disabled={busy || item.status === 'revoked'} onClick={() => onPair(item)}>Trust this Typeroll instance</button>
    </div>}

    <details className="extensions__details">
      <summary><Wrench size={17} /> Permissions and management <ChevronDown size={17} /></summary>
      <div className="extensions__details-body">
        <section>
          <h4>Permissions</h4>
          {granted.length ? <ul className="extensions__permission-list">{granted.map((permission) => <PermissionRow key={permission.scope} permission={permission}>
            {(permission.optional || !permission.requested) && <button type="button" className="btn btn--secondary" disabled={busy || item.status === 'revoked'} aria-label={`Revoke ${permission.scope} from ${name}`} onClick={() => onRevoke(item, permission)}>Revoke</button>}
          </PermissionRow>)}</ul> : <p className="extensions__muted">No Typeroll permissions granted.</p>}
        </section>
        {item.manifest?.data_handling?.personal_data && <div className="extensions__data-warning"><TriangleAlert size={18} /><p><strong>External personal-data processing</strong><br />The provider declares that personal data is processed outside Typeroll{item.manifest.data_handling.data_location ? ` in ${item.manifest.data_handling.data_location}` : ''}.</p></div>}
        <section>
          <h4>Technical details</h4>
          <dl className="extensions__technical">
            <div><dt>Installation ID</dt><dd><code>{item.id}</code></dd></div>
            <div><dt>Extension ID</dt><dd><code>{item.extension_id}</code></dd></div>
            <div><dt>Developer organization</dt><dd><code>{item.developer_org_id}</code></dd></div>
            <div><dt>Initial release</dt><dd><code>{item.initial_version ?? item.version}</code></dd></div>
            <div><dt>Current release</dt><dd><code>{item.current_version ?? 'Unavailable'}</code></dd></div>
            <div><dt>Release policy</dt><dd>Automatic within approved permissions</dd></div>
          </dl>
        </section>
        <div className="extensions__management-actions">
          {item.status === 'enabled' ? <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => onSetStatus(item, 'disabled')}>Disable extension</button> : item.status === 'disabled' ? <button type="button" className="btn" disabled={busy} onClick={() => onSetStatus(item, 'enabled')}>Enable extension</button> : null}
          {item.manifest?.auth?.provisioning_url
            ? <button type="button" className="btn btn--secondary" disabled={busy || !isOwner || item.status !== 'enabled'} onClick={() => onConnect(item)}>Reconnect provider</button>
            : <button type="button" className="btn btn--secondary" disabled={busy || item.status === 'revoked'} onClick={() => onRotate(item)}>Rotate credential</button>}
          <a className="btn btn--secondary" href={`/api/sites/${siteId}/extensions/${item.id}/diagnostics`} target="_blank" rel="noreferrer">Open diagnostics <ExternalLink size={14} /></a>
        </div>
        <div className="extensions__danger-zone">
          <div><strong>Uninstall extension</strong><p>Existing page blocks remain as unavailable placeholders.</p></div>
          <button type="button" className="btn btn--danger" disabled={busy || item.status === 'revoked'} onClick={() => onUninstall(item)}>Uninstall</button>
        </div>
      </div>
    </details>
  </article>;
}

const styles = `
  .extensions { display: grid; gap: 1.5rem; max-width: 1040px; }
  .extensions h2, .extensions h3, .extensions h4 { margin: 0; }
  .extensions p { margin: 0; }
  .extensions__intro { display: flex; align-items: flex-start; gap: 1rem; padding: 1.25rem 1.5rem; border: 1px solid #dbe3f0; border-radius: var(--radius-lg); background: linear-gradient(135deg, #f8fafc, #fff); }
  .extensions__intro-icon { display: grid; place-items: center; flex: 0 0 46px; height: 46px; color: #1d4ed8; background: #dbeafe; border-radius: .75rem; }
  .extensions__intro h2 { font-size: 1.15rem; margin-bottom: .3rem; }
  .extensions__intro p { max-width: 760px; color: var(--color-text-muted); }
  .extensions__notice, .extensions__credential { display: flex; align-items: flex-start; gap: .75rem; padding: .9rem 1rem; border-radius: var(--radius-md); border: 1px solid; }
  .extensions__notice--success { color: #166534; border-color: #bbf7d0; background: #f0fdf4; }
  .extensions__notice--error { color: #991b1b; border-color: #fecaca; background: #fef2f2; }
  .extensions__notice > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .extensions__notice:focus { outline: none; }
  .extensions__notice:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
  .extensions__notice > .btn { flex: 0 0 auto; }
  .extensions__notice-dismiss { margin-left: auto; border: 0; background: transparent; color: inherit; font-size: 1.3rem; line-height: 1; cursor: pointer; }
  .extensions__credential { color: #854d0e; border-color: #fde68a; background: #fffbeb; }
  .extensions__credential > div { flex: 1; min-width: 0; }
  .extensions__credential p { margin: .15rem 0 .65rem; color: #a16207; font-size: .875rem; }
  .extensions__section { display: grid; gap: .8rem; }
  .extensions__section-heading { display: flex; align-items: end; justify-content: space-between; gap: 1rem; }
  .extensions__section-heading h2 { font-size: 1.25rem; }
  .extensions__eyebrow { display: block; margin-bottom: .2rem; color: #64748b; font-size: .72rem; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
  .extensions__count { display: grid; place-items: center; min-width: 2rem; height: 2rem; padding: 0 .5rem; color: #475569; background: #e2e8f0; border-radius: 999px; font-size: .85rem; font-weight: 700; }
  .extensions__catalog { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: .75rem; }
  .extensions__catalog-card { display: grid; grid-template-columns: auto 1fr; gap: 1rem; padding: 1.25rem; border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); box-shadow: var(--shadow-sm); }
  .extensions__catalog-card .btn { grid-column: 1 / -1; justify-content: center; }
  .extensions__catalog-copy { display: grid; gap: .35rem; align-content: start; }
  .extensions__catalog-copy h3 { font-size: 1rem; }
  .extensions__catalog-copy > p:not(.extensions__meta) { color: #57534e; font-size: .9rem; }
  .extensions__meta { color: var(--color-text-muted); font-size: .8rem; }
  .extensions__app-icon { display: grid; place-items: center; width: 40px; height: 40px; color: #fff; background: linear-gradient(135deg, #0f172a, #334155); border-radius: .65rem; font-weight: 700; }
  .extensions__app-icon--large { width: 48px; height: 48px; border-radius: .8rem; font-size: 1.05rem; }
  .extensions__install-card, .extensions__manual { border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); box-shadow: var(--shadow-sm); overflow: hidden; }
  .extensions__install-card { padding: 1.5rem; }
  .extensions__install-heading { display: flex; gap: 1rem; align-items: flex-start; padding-bottom: 1.25rem; border-bottom: 1px solid var(--color-border); }
  .extensions__install-heading h2 { margin: .12rem 0 .3rem; font-size: 1.25rem; }
  .extensions__install-heading p { color: var(--color-text-muted); }
  .extensions__manual > summary { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: .85rem; padding: 1.1rem 1.25rem; cursor: pointer; list-style: none; }
  .extensions__manual > summary::-webkit-details-marker, .extensions__details > summary::-webkit-details-marker { display: none; }
  .extensions__summary-icon { display: grid; place-items: center; width: 38px; height: 38px; color: #475569; background: #f1f5f9; border-radius: .6rem; }
  .extensions__manual summary span:nth-child(2) { display: grid; gap: .1rem; }
  .extensions__manual summary small { color: var(--color-text-muted); font-size: .82rem; font-weight: 400; }
  .extensions__chevron { color: #78716c; transition: transform .15s ease; }
  .extensions__manual[open] > summary .extensions__chevron, .extensions__details[open] > summary > svg:last-child { transform: rotate(180deg); }
  .extensions__manual-body { padding: 1.25rem 1.5rem 1.5rem; border-top: 1px solid var(--color-border); background: #fcfcfb; }
  .extensions__manual-intro { display: flex; gap: .7rem; align-items: flex-start; max-width: 780px; margin-bottom: 1.5rem; padding: .85rem 1rem; color: #334155; background: #f1f5f9; border-radius: var(--radius-md); font-size: .88rem; }
  .extensions__manual-intro svg { flex: 0 0 auto; color: #2563eb; }
  .extensions__form { display: grid; gap: 1rem; max-width: 820px; margin-top: 1.4rem; }
  .extensions__form-step { display: flex; align-items: center; gap: .7rem; margin-top: .35rem; }
  .extensions__form-step > span { display: grid; place-items: center; flex: 0 0 28px; height: 28px; color: #fff; background: #334155; border-radius: 999px; font-size: .8rem; font-weight: 700; }
  .extensions__form-step > div { display: grid; gap: .08rem; }
  .extensions__form-step small, .extensions__form .field > small { color: var(--color-text-muted); font-size: .78rem; font-weight: 400; }
  .extensions__form-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr) 8rem; gap: .75rem; }
  .extensions__form .field { gap: .35rem; }
  .extensions__form .field > span { font-size: .85rem; font-weight: 600; }
  .extensions__form .field input, .extensions__form .field textarea { width: 100%; padding: .65rem .75rem; border: 1px solid #d6d3d1; border-radius: var(--radius-md); background: #fff; outline: none; }
  .extensions__form .field input:focus, .extensions__form .field textarea:focus { border-color: #64748b; box-shadow: 0 0 0 3px #e2e8f0; }
  .extensions__form .field input[readonly] { color: #475569; background: #f8fafc; }
  .extensions__form textarea { font-family: var(--font-mono); font-size: .82rem; line-height: 1.55; resize: vertical; }
  .extensions__form-actions { display: flex; gap: .6rem; padding-top: .35rem; }
  .extensions__permissions-review { display: grid; gap: .55rem; }
  .extensions__permissions-review > div:not(.extensions__data-note) { display: flex; gap: .7rem; padding: .75rem .85rem; border: 1px solid #dbeafe; border-radius: var(--radius-md); background: #f8fbff; }
  .extensions__permissions-review svg { flex: 0 0 auto; color: #2563eb; margin-top: .1rem; }
  .extensions__permissions-review code { font-weight: 700; }
  .extensions__permissions-review p { color: #64748b; font-size: .82rem; margin-top: .12rem; }
  .extensions__data-note { display: flex; gap: .6rem; color: #854d0e; font-size: .85rem; }
  .extensions__data-note svg { color: #d97706; }
  .extensions__installed { display: grid; gap: 1rem; }
  .extensions__installed-card { border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: var(--color-surface); box-shadow: var(--shadow-sm); overflow: hidden; }
  .extensions__installed-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; padding: 1.35rem 1.5rem; }
  .extensions__app-title { display: flex; align-items: center; gap: .85rem; }
  .extensions__app-title h3 { font-size: 1.08rem; }
  .extensions__app-title p { margin-top: .22rem; color: var(--color-text-muted); font-size: .82rem; }
  .extensions__status { display: inline-flex; align-items: center; gap: .42rem; padding: .3rem .65rem; border-radius: 999px; font-size: .78rem; font-weight: 650; white-space: nowrap; }
  .extensions__status > span { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
  .extensions__status--active { color: #15803d; background: #dcfce7; }
  .extensions__status--inactive { color: #57534e; background: #f5f5f4; }
  .extensions__status--danger { color: #b91c1c; background: #fee2e2; }
  .extensions__status--warning { color: #854d0e; background: #fef3c7; }
  .extensions__connection { display: flex; justify-content: space-between; align-items: center; gap: 1rem; margin: 0 1.5rem 1.25rem; padding: 1rem; border: 1px solid; border-radius: var(--radius-md); }
  .extensions__connection > div { display: flex; gap: .7rem; align-items: flex-start; min-width: 0; }
  .extensions__connection svg { flex: 0 0 auto; }
  .extensions__connection strong { font-size: .88rem; }
  .extensions__connection p { max-width: 620px; margin-top: .18rem; font-size: .8rem; overflow-wrap: anywhere; }
  .extensions__connection .btn { flex: 0 0 auto; }
  .extensions__connection--danger { color: #991b1b; border-color: #fecaca; background: #fef2f2; }
  .extensions__connection--warning { color: #854d0e; border-color: #fde68a; background: #fffbeb; }
  .extensions__requests { margin: 0 1.5rem 1.25rem; padding: 1.1rem; border: 1px solid #bfdbfe; border-radius: var(--radius-md); background: #f8fbff; }
  .extensions__requests > .extensions__muted { margin-top: .8rem; }
  .extensions__permission-list { display: grid; gap: .6rem; margin: 0; padding: 0; list-style: none; }
  .extensions__permission-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; padding: .8rem .9rem; border: 1px solid #e2e8f0; border-radius: var(--radius-md); background: #fff; }
  .extensions__permission-copy { display: grid; gap: .25rem; min-width: 0; color: #475569; font-size: .82rem; overflow-wrap: anywhere; }
  .extensions__permission-title { display: flex; flex-wrap: wrap; align-items: center; gap: .4rem; }
  .extensions__permission-title code { color: #0f172a; font-size: .8rem; font-weight: 700; }
  .extensions__permission-reason { color: #64748b; }
  .extensions__permission-row .btn { flex: 0 0 auto; }
  .extensions__tag { display: inline-flex; align-items: center; padding: .1rem .45rem; color: #475569; background: #f1f5f9; border-radius: 999px; font-size: .7rem; font-weight: 650; }
  .extensions__tag--sensitive { color: #854d0e; background: #fef3c7; }
  .extensions__permissions-review .extensions__tag { margin-left: .4rem; }
  .extensions__inline-warning, .extensions__inline-error { display: flex; gap: .55rem; align-items: center; padding: .75rem 1.5rem; font-size: .85rem; border-top: 1px solid; border-bottom: 1px solid; }
  .extensions__inline-warning { color: #854d0e; border-color: #fde68a; background: #fffbeb; }
  .extensions__inline-error { color: #991b1b; border-color: #fecaca; background: #fef2f2; }
  .extensions .extensions__open { padding: 1rem clamp(1rem, 3vw, 1.5rem); }
  .extensions__setup { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .75rem; padding: 0 1.5rem 1.25rem; }
  .extensions__setup-card { position: relative; display: grid; grid-template-columns: auto 1fr; gap: .7rem; min-height: 92px; padding: .9rem 1rem; border: 1px solid #e7e5e4; border-radius: var(--radius-md); background: #fafaf9; }
  .extensions__setup-card--done { border-color: #bbf7d0; background: #f0fdf4; }
  .extensions__setup-number { position: absolute; top: -.45rem; left: -.45rem; display: grid; place-items: center; width: 22px; height: 22px; color: #fff; background: #475569; border: 2px solid #fff; border-radius: 50%; font-size: .7rem; font-weight: 700; }
  .extensions__setup-card--done .extensions__setup-number { background: #16a34a; }
  .extensions__setup-icon { color: #475569; margin-top: .05rem; }
  .extensions__setup-card--done .extensions__setup-icon { color: #16a34a; }
  .extensions__setup-card strong { font-size: .88rem; }
  .extensions__setup-card p { margin-top: .15rem; color: #78716c; font-size: .8rem; line-height: 1.4; }
  .extensions__components { margin: 0 1.5rem 1.25rem; padding: 1.1rem; border: 1px solid #e2e8f0; border-radius: var(--radius-md); background: #f8fafc; }
  .extensions__subheading { display: flex; align-items: flex-start; gap: .6rem; margin-bottom: .8rem; }
  .extensions__subheading svg { color: #475569; margin-top: .05rem; }
  .extensions__subheading h4 { font-size: .9rem; }
  .extensions__subheading p { color: #64748b; font-size: .78rem; }
  .extensions__component-list { display: grid; gap: .75rem; }
  .extensions__component { padding: .9rem; border: 1px solid #e2e8f0; border-radius: var(--radius-md); background: #fff; }
  .extensions__component-name { display: flex; justify-content: space-between; gap: 1rem; padding-bottom: .7rem; border-bottom: 1px solid #f1f5f9; }
  .extensions__component-name code { color: #64748b; font-size: .72rem; overflow-wrap: anywhere; }
  .extensions__use-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; padding-top: .75rem; }
  .extensions__use-options > div + div { padding-left: 1rem; border-left: 1px solid #e2e8f0; }
  .extensions__option-label { display: flex; align-items: center; gap: .35rem; color: #334155; font-size: .78rem; font-weight: 700; }
  .extensions__use-options p { margin: .25rem 0 .55rem; color: #64748b; font-size: .78rem; }
  .extensions__use-options a { display: inline-flex; align-items: center; gap: .25rem; color: #1d4ed8; font-size: .78rem; font-weight: 600; }
  .extensions__code-row { display: flex; align-items: center; gap: .5rem; min-width: 0; }
  .extensions__code-row > code { flex: 1; min-width: 0; padding: .45rem .55rem; color: #334155; background: #f1f5f9; border-radius: .35rem; font-size: .72rem; overflow-wrap: anywhere; }
  .extensions__code-row .btn { flex: 0 0 auto; }
  .extensions__no-components { display: flex; gap: .55rem; margin: 0 1.5rem 1.25rem; padding: .85rem 1rem; color: #64748b; background: #f8fafc; border-radius: var(--radius-md); font-size: .85rem; }
  .extensions__pairing { display: flex; justify-content: space-between; align-items: center; gap: 1rem; margin: 0 1.5rem 1.25rem; padding: 1rem; border: 1px solid #bfdbfe; border-radius: var(--radius-md); background: #eff6ff; }
  .extensions__pairing > div { display: flex; gap: .7rem; align-items: flex-start; }
  .extensions__pairing svg { flex: 0 0 auto; color: #2563eb; }
  .extensions__pairing strong { color: #1e3a8a; font-size: .88rem; }
  .extensions__pairing p { max-width: 620px; margin-top: .18rem; color: #1e40af; font-size: .78rem; }
  .extensions__pairing .btn { flex: 0 0 auto; }
  .extensions__details { border-top: 1px solid var(--color-border); background: #fcfcfb; }
  .extensions__details > summary { display: flex; align-items: center; gap: .5rem; padding: .85rem 1.5rem; color: #57534e; cursor: pointer; list-style: none; font-size: .82rem; font-weight: 600; }
  .extensions__details > summary > svg:last-child { margin-left: auto; transition: transform .15s ease; }
  .extensions__details-body { display: grid; gap: 1.15rem; padding: .35rem 1.5rem 1.5rem; }
  .extensions__permission { display:flex;align-items:flex-start;gap:.75rem;min-height:44px;cursor:pointer; }
  .extensions__permission input[type="checkbox"] { width:1.1rem;height:1.1rem;flex:none;margin:.2rem 0 0;padding:0; }
  .extensions__permission > span { display:grid;gap:.25rem;min-width:0;overflow-wrap:anywhere; }
  .extensions__permission small { color:var(--color-text-muted);font-size:.8rem; }
  .extensions__details-body h4 { margin-bottom: .55rem; font-size: .85rem; }
  .extensions__muted { color: #78716c; font-size: .8rem; }
  .extensions__data-warning { display: flex; gap: .6rem; padding: .8rem; color: #854d0e; border: 1px solid #fde68a; border-radius: var(--radius-md); background: #fffbeb; font-size: .82rem; }
  .extensions__technical { display: grid; gap: .35rem; }
  .extensions__technical > div { display: grid; grid-template-columns: 145px 1fr; gap: .75rem; }
  .extensions__technical dt { color: #78716c; font-size: .78rem; }
  .extensions__technical dd { margin: 0; min-width: 0; font-size: .78rem; overflow-wrap: anywhere; }
  .extensions__management-actions { display: flex; flex-wrap: wrap; gap: .5rem; }
  .extensions__danger-zone { display: flex; justify-content: space-between; align-items: center; gap: 1rem; padding-top: 1rem; border-top: 1px solid #fecaca; }
  .extensions__danger-zone strong { color: #991b1b; font-size: .85rem; }
  .extensions__danger-zone p { color: #78716c; font-size: .78rem; }
  .extensions__empty { display: grid; justify-items: center; gap: .4rem; padding: 2.5rem 1rem; color: #78716c; border: 1px dashed #d6d3d1; border-radius: var(--radius-lg); text-align: center; }
  .extensions__empty h3 { color: #44403c; font-size: 1rem; }
  .extensions__empty p { font-size: .85rem; }
  @media (max-width: 760px) {
    .extensions__form-grid, .extensions__setup, .extensions__use-options { grid-template-columns: 1fr; }
    .extensions__use-options > div + div { padding: .8rem 0 0; border-left: 0; border-top: 1px solid #e2e8f0; }
    .extensions__installed-header, .extensions__pairing, .extensions__danger-zone, .extensions__connection, .extensions__permission-row { align-items: stretch; flex-direction: column; }
    .extensions__connection .btn, .extensions__permission-row .btn { justify-content: center; }
    .extensions__installed-header { display: flex; }
    .extensions__status { align-self: flex-start; }
    .extensions__component-name { flex-direction: column; gap: .2rem; }
    .extensions__technical > div { grid-template-columns: 1fr; gap: .05rem; }
  }
  @media (max-width: 480px) {
    .extensions__intro { padding: 1rem; }
    .extensions__intro-icon { display: none; }
    .extensions__manual-body, .extensions__install-card, .extensions__installed-header, .extensions__details-body { padding-left: 1rem; padding-right: 1rem; }
    .extensions__setup { padding-left: 1rem; padding-right: 1rem; }
    .extensions__components, .extensions__pairing, .extensions__no-components, .extensions__connection, .extensions__requests { margin-left: 1rem; margin-right: 1rem; }
    .extensions__notice { flex-wrap: wrap; }
    .extensions__notice > span { flex-basis: calc(100% - 5rem); }
    .extensions__app-title { align-items: flex-start; }
    .extensions__code-row { align-items: stretch; flex-direction: column; }
    .extensions__code-row .btn { justify-content: center; }
  }
`;
