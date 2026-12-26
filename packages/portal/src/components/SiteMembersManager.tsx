import { useEffect, useState } from 'react';
import {
  SITE_CAPABILITIES, SITE_CAPABILITY_DESCRIPTIONS, SITE_CAPABILITY_LABELS, SITE_ROLES, SITE_ROLE_DESCRIPTIONS, SITE_ROLE_LABELS,
  type SiteCapability, type SiteRole,
} from '@typeroll/shared';
import { ContentTypeChoice, contentTypeLabels, type ContentTypeOption } from './ContentTypeChoice';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';

export interface SiteMemberRow {
  user_id: string; email: string; display_name: string | null;
  role: SiteRole; capabilities: SiteCapability[]; content_types: string[] | null; added_at: string; added_by: string; updated_at: string | null;
}
export interface SiteInviteRow {
  id: string; email: string; role: SiteRole; capabilities: SiteCapability[]; content_types: string[] | null;
  state: 'active' | 'used' | 'expired' | 'revoked'; created_by: string; created_at: string; expires_at: string;
  revoked_at: string | null; used_at: string | null;
}
export interface SiteAuditRow {
  id: string; action: string; at: string; via: string;
  actor: { kind: string; id: string; email?: string | null };
  target_email: string | null; reason?: string | null;
  before?: { role: SiteRole; capabilities: SiteCapability[]; content_types?: string[] | null } | null;
  after?: { role: SiteRole; capabilities: SiteCapability[]; content_types?: string[] | null } | null;
  from_group?: string | null; to_group?: string | null;
}

type Props =
  | { mode: 'manager'; siteId: string; siteName: string; members: SiteMemberRow[]; invites: SiteInviteRow[]; audit: SiteAuditRow[]; contentTypes: ContentTypeOption[] }
  | { mode: 'member'; siteId: string; siteName: string; self: { userId: string; role: SiteRole; capabilities: SiteCapability[] }; /** What a limited person may change, in words. */ content?: string | null };

const date = (value: string | null | undefined) => value ? new Date(value).toLocaleDateString('en-GB', { dateStyle: 'medium' }) : '';
const grantText = ({ role, capabilities, content_types: types }: { role: SiteRole; capabilities: SiteCapability[]; content_types?: string[] | null }, options: readonly ContentTypeOption[]) =>
  [types ? `${SITE_ROLE_LABELS[role]} of ${contentTypeLabels(types, options) || 'no content yet'}` : SITE_ROLE_LABELS[role], ...capabilities.map(capability => SITE_CAPABILITY_LABELS[capability])].join(' · ');
const AUDIT_LABELS: Record<string, string> = {
  invite_created: 'Invited', invite_resent: 'Invite sent again', invite_revoked: 'Invite withdrawn', invite_accepted: 'Accepted the invite',
  member_updated: 'Access changed', member_removed: 'Removed', member_left: 'Left the site',
  access_group_moved: 'Moved to another group', content_types_changed: 'Content types changed',
};
const groupText = (id: string | null | undefined) => id ? id : 'the default group';
const actorText = (actor: SiteAuditRow['actor']) =>
  actor.kind === 'platform_admin' ? 'Typeroll support' : actor.kind === 'system' ? 'Typeroll' : actor.kind === 'org_key' ? 'API key' : actor.email ?? actor.id;

async function call(url: string, method: string, body?: unknown) {
  const res = await fetch(url, { method, headers: body === undefined ? undefined : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : `Request failed (${res.status})`);
  return data;
}

function CapabilityChecks({ value, onChange, disabled, idPrefix }: { value: SiteCapability[]; onChange: (next: SiteCapability[]) => void; disabled?: boolean; idPrefix: string }) {
  return (
    <fieldset className="site-people__caps" disabled={disabled}>
      <legend className="text-sm">Also allow</legend>
      {SITE_CAPABILITIES.map(capability => (
        <label key={capability} className="site-people__check" htmlFor={`${idPrefix}-${capability}`} title={SITE_CAPABILITY_DESCRIPTIONS[capability]}>
          <input id={`${idPrefix}-${capability}`} type="checkbox" checked={value.includes(capability)}
            onChange={event => onChange(event.target.checked ? [...value, capability] : value.filter(item => item !== capability))} />
          {SITE_CAPABILITY_LABELS[capability]}
        </label>
      ))}
    </fieldset>
  );
}

function RoleSelect({ value, onChange, disabled, id, label }: { value: SiteRole; onChange: (role: SiteRole) => void; disabled?: boolean; id: string; label?: string }) {
  return (
    <select id={id} aria-label={label} value={value} disabled={disabled} onChange={event => onChange(event.target.value as SiteRole)}>
      {SITE_ROLES.map(role => <option key={role} value={role}>{SITE_ROLE_LABELS[role]}</option>)}
    </select>
  );
}

function MemberRow({ siteId, member, contentTypes, onChanged, onRemoved }: { siteId: string; member: SiteMemberRow; contentTypes: ContentTypeOption[]; onChanged: (member: SiteMemberRow) => void; onRemoved: () => void }) {
  const [role, setRole] = useState(member.role);
  const [capabilities, setCapabilities] = useState(member.capabilities);
  const [content, setContent] = useState(member.content_types);
  // Only an editor can be limited to some content types.
  const chosen = role === 'editor' ? content : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = role !== member.role || [...capabilities].sort().join() !== [...member.capabilities].sort().join()
    || JSON.stringify(chosen && [...chosen].sort()) !== JSON.stringify(member.content_types && [...member.content_types].sort());
  const url = `/api/sites/${encodeURIComponent(siteId)}/members/${encodeURIComponent(member.user_id)}`;
  async function save() {
    if (chosen && !chosen.length) { setError('Choose at least one content type.'); return; }
    setBusy(true); setError(null);
    try { onChanged((await call(url, 'PATCH', { role, capabilities, content_types: chosen })).member as SiteMemberRow); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!await confirmInPage(dangerConfirmation(`Remove ${member.email} from this site?`, 'Their access ends at once.', 'Remove person'))) return;
    setBusy(true); setError(null);
    try { await call(url, 'DELETE'); onRemoved(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); setBusy(false); }
  }
  const idPrefix = `member-${member.user_id}`;
  return (
    <li className="site-people__row" data-site-member={member.email}>
      <div>
        <strong>{member.display_name ?? member.email}</strong>
        {member.display_name && <div className="muted text-sm">{member.email}</div>}
        <div className="muted text-sm">Added {date(member.added_at)}</div>
      </div>
      <div className="site-people__controls">
        <RoleSelect id={`${idPrefix}-role`} label={`Role for ${member.email}`} value={role} onChange={setRole} disabled={busy} />
        {role === 'editor' && <ContentTypeChoice idPrefix={`${idPrefix}-content`} options={contentTypes} value={content} onChange={setContent} disabled={busy} />}
        <CapabilityChecks idPrefix={idPrefix} value={capabilities} onChange={setCapabilities} disabled={busy} />
        <div className="site-people__actions">
          <button type="button" className="btn" disabled={busy || !dirty} onClick={save}>Save</button>
          <button type="button" className="btn btn--secondary" disabled={busy} onClick={remove}>Remove</button>
        </div>
        {error && <p role="alert" className="site-people__error">{error}</p>}
      </div>
    </li>
  );
}

function Manager({ siteId, siteName, members: initialMembers, invites: initialInvites, audit, contentTypes }: Extract<Props, { mode: 'manager' }>) {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const [members, setMembers] = useState(initialMembers);
  const [invites, setInvites] = useState(initialInvites);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<SiteRole>('editor');
  const [capabilities, setCapabilities] = useState<SiteCapability[]>([]);
  const [content, setContent] = useState<string[] | null>(null);
  const chosen = role === 'editor' ? content : null;
  const [sendEmail, setSendEmail] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ email: string; url: string; mail: string } | null>(null);
  const base = `/api/sites/${encodeURIComponent(siteId)}/members`;

  async function invite(event: React.FormEvent) {
    event.preventDefault();
    if (chosen && !chosen.length) { setError('Choose at least one content type.'); return; }
    setBusy(true); setError(null); setCreated(null);
    try {
      const data = await call(`${base}/invites`, 'POST', { email, role, capabilities, content_types: chosen, send_email: sendEmail });
      const row = data.invite as SiteInviteRow;
      setInvites(current => [row, ...current]);
      setCreated({ email: row.email, url: String(data.invite_url), mail: String(data.mail) });
      setEmail(''); setCapabilities([]); setContent(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  async function inviteAction(id: string, action: 'resend' | 'revoke') {
    setError(null);
    try {
      const data = action === 'resend' ? await call(`${base}/invites/${encodeURIComponent(id)}/resend`, 'POST') : await call(`${base}/invites/${encodeURIComponent(id)}`, 'DELETE');
      const row = (data.invite ?? data) as SiteInviteRow;
      setInvites(current => current.map(item => item.id === id ? row : item));
      if (action === 'resend') setCreated({ email: row.email, url: String(data.invite_url), mail: String(data.mail) });
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  const pending = invites.filter(item => item.state === 'active');
  const mailNote = (mail: string) => mail === 'sent' ? 'We emailed the invitation.' : mail === 'not_sent' ? 'No email was sent.' : 'The email could not be sent from here.';

  return (
    <div className="stack" data-site-members-manager>
      <form className="card stack" onSubmit={invite} aria-labelledby="site-invite-heading">
        <h2 id="site-invite-heading" style={{ fontSize: '1.125rem', margin: 0 }}>Invite someone to {siteName}</h2>
        <p className="muted text-sm" style={{ margin: 0 }}>They get access to this site only. They do not join the organization and see none of its other sites, members, billing or settings.</p>
        <div className="field">
          <label htmlFor="site-invite-email">Email address</label>
          <input id="site-invite-email" type="email" required value={email} onChange={event => setEmail(event.target.value)} disabled={busy || !hydrated} autoComplete="off" />
        </div>
        <div className="field">
          <label htmlFor="site-invite-role">Role</label>
          <RoleSelect id="site-invite-role" value={role} onChange={setRole} disabled={busy || !hydrated} />
          <p className="muted text-sm">{SITE_ROLE_DESCRIPTIONS[role]}</p>
        </div>
        {role === 'editor' && <ContentTypeChoice idPrefix="site-invite-content" options={contentTypes} value={content} onChange={setContent} disabled={busy || !hydrated} />}
        <CapabilityChecks idPrefix="site-invite" value={capabilities} onChange={setCapabilities} disabled={busy || !hydrated} />
        <label className="site-people__check" htmlFor="site-invite-send">
          <input id="site-invite-send" type="checkbox" checked={sendEmail} onChange={event => setSendEmail(event.target.checked)} disabled={busy || !hydrated} />
          Email the invitation
        </label>
        {error && <p role="alert" className="site-people__error">{error}</p>}
        {created && (
          <div role="status" className="site-people__created">
            <p style={{ margin: 0 }}>Invitation for {created.email} is ready. {mailNote(created.mail)} The link works once, for that address only.</p>
            <input aria-label="Invitation link" readOnly value={created.url} onFocus={event => event.currentTarget.select()} data-site-invite-url />
          </div>
        )}
        <div><button type="submit" className="btn" disabled={busy || !hydrated}>{busy ? 'Inviting…' : 'Invite'}</button></div>
      </form>

      <section className="card stack" aria-labelledby="site-members-heading">
        <h2 id="site-members-heading" style={{ fontSize: '1.125rem', margin: 0 }}>People with access</h2>
        {members.length === 0 ? <p className="muted text-sm" style={{ margin: 0 }}>Nobody has been invited to this site yet. Members of the organization reach it already.</p> : (
          <ul className="site-people__list">
            {members.map(member => (
              <MemberRow key={member.user_id} siteId={siteId} member={member} contentTypes={contentTypes}
                onChanged={next => setMembers(current => current.map(item => item.user_id === next.user_id ? next : item))}
                onRemoved={() => setMembers(current => current.filter(item => item.user_id !== member.user_id))} />
            ))}
          </ul>
        )}
      </section>

      <section className="card stack" aria-labelledby="site-invites-heading">
        <h2 id="site-invites-heading" style={{ fontSize: '1.125rem', margin: 0 }}>Invitations</h2>
        {invites.length === 0 ? <p className="muted text-sm" style={{ margin: 0 }}>No invitations.</p> : (
          <ul className="site-people__list">
            {invites.map(item => (
              <li key={item.id} className="site-people__row" data-site-invite={item.email}>
                <div>
                  <strong>{item.email}</strong>
                  <div className="muted text-sm">{grantText(item, contentTypes)}</div>
                  <div className="muted text-sm">
                    {item.state === 'active' ? `Expires ${date(item.expires_at)}` : item.state === 'used' ? `Accepted ${date(item.used_at)}` : item.state === 'revoked' ? `Withdrawn ${date(item.revoked_at)}` : `Expired ${date(item.expires_at)}`}
                  </div>
                </div>
                {item.state === 'active' && (
                  <div className="site-people__actions">
                    <button type="button" className="btn btn--secondary" onClick={() => inviteAction(item.id, 'resend')}>Send again</button>
                    <button type="button" className="btn btn--secondary" onClick={() => inviteAction(item.id, 'revoke')}>Withdraw</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {pending.length > 0 && <p className="muted text-sm" style={{ margin: 0 }}>{pending.length} waiting for an answer.</p>}
      </section>

      <section className="card stack" aria-labelledby="site-audit-heading">
        <h2 id="site-audit-heading" style={{ fontSize: '1.125rem', margin: 0 }}>Access history</h2>
        <p className="muted text-sm" style={{ margin: 0 }}>Who invited, changed and removed whom. Kept for two years.</p>
        {audit.length === 0 ? <p className="muted text-sm" style={{ margin: 0 }}>Nothing yet.</p> : (
          <ul className="site-people__audit">
            {audit.map(entry => (
              <li key={entry.id}>
                <span className="muted text-sm">{date(entry.at)}</span>{' '}
                <strong>{AUDIT_LABELS[entry.action] ?? entry.action}</strong>
                {entry.target_email && <> · {entry.target_email}</>}
                {entry.after && <> · {grantText(entry.after, contentTypes)}</>}
                {entry.action === 'access_group_moved' && <> · from {groupText(entry.from_group)} to {groupText(entry.to_group)}</>}
                <span className="muted text-sm"> by {actorText(entry.actor)}</span>
                {entry.reason && <div className="muted text-sm">Reason: {entry.reason}</div>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function OwnAccess({ siteId, siteName, self, content }: Extract<Props, { mode: 'member' }>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function leave() {
    if (!await confirmInPage(dangerConfirmation(`Leave ${siteName}?`, 'You need a new invitation to come back.', 'Leave site'))) return;
    setBusy(true); setError(null);
    try {
      await call(`/api/sites/${encodeURIComponent(siteId)}/members/${encodeURIComponent(self.userId)}`, 'DELETE');
      window.location.href = '/app';
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); setBusy(false); }
  }
  return (
    <section className="card stack" aria-labelledby="own-access-heading" data-own-site-access>
      <h2 id="own-access-heading" style={{ fontSize: '1.125rem', margin: 0 }}>Your access</h2>
      <p style={{ margin: 0 }}><strong>{SITE_ROLE_LABELS[self.role]}</strong> — {content ?? SITE_ROLE_DESCRIPTIONS[self.role]}</p>
      {self.capabilities.length > 0 && (
        <ul style={{ margin: 0 }}>
          {self.capabilities.map(capability => <li key={capability}>{SITE_CAPABILITY_LABELS[capability]}: {SITE_CAPABILITY_DESCRIPTIONS[capability]}</li>)}
        </ul>
      )}
      <p className="muted text-sm" style={{ margin: 0 }}>You were invited to this site only. The organization that owns it decides who has access; ask them to change your role.</p>
      {error && <p role="alert" className="site-people__error">{error}</p>}
      <div><button type="button" className="btn btn--secondary" disabled={busy} onClick={leave}>Leave this site</button></div>
    </section>
  );
}

export default function SiteMembersManager(props: Props) {
  return props.mode === 'manager' ? <Manager {...props} /> : <OwnAccess {...props} />;
}
