import { useEffect, useMemo, useState } from 'react';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import { clientTranslator, type ClientTranslator, type Labels } from '../i18n/client';
import {
  SITE_CAPABILITIES, SITE_ROLES,
  type SiteCapability, type SiteRole,
} from '@typeroll/shared';
import { ContentTypeChoice, contentTypeLabels, type ContentTypeOption } from './ContentTypeChoice';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';
import { SharedLabels } from '../i18n/model-words';
import { siteCapabilityDescription, siteCapabilityName, siteRoleDescription, siteRoleName, useRoleWords, type RolesT } from '../i18n/roles';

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

/** The component's words in the person's interface language (labelsFor(language, 'site.people.', 'site.common.', 'core.content_choice.', 'core.common.')); English when left out. */
interface Worded { labels?: Labels }
type Props =
  | ({ mode: 'manager'; siteId: string; siteName: string; members: SiteMemberRow[]; invites: SiteInviteRow[]; audit: SiteAuditRow[]; contentTypes: ContentTypeOption[] } & Worded)
  | ({ mode: 'member'; siteId: string; siteName: string; self: { userId: string; role: SiteRole; capabilities: SiteCapability[] }; /** What a limited person may change, in words. */ content?: string | null } & Worded);

type T = ClientTranslator;
/** Dates in the person's language; British English without labels, as before. */
const dateIn = (labels?: Labels) => {
  const locale = !labels || labels.language === 'en' ? 'en-GB' : labels.language;
  return (value: string | null | undefined) => value ? new Date(value).toLocaleDateString(locale, { dateStyle: 'medium' }) : '';
};
const grantText = (t: T, r: RolesT, { role, capabilities, content_types: types }: { role: SiteRole; capabilities: SiteCapability[]; content_types?: string[] | null }, options: readonly ContentTypeOption[]) =>
  [types ? t('site.people.role_of', { role: siteRoleName(role, r), content: contentTypeLabels(types, options) || t('site.people.no_content_yet') }) : siteRoleName(role, r), ...capabilities.map(capability => siteCapabilityName(capability, r))].join(' · ');
const AUDIT_ACTIONS = new Set(['invite_created', 'invite_resent', 'invite_revoked', 'invite_accepted', 'member_updated', 'member_removed', 'member_left', 'access_group_moved', 'content_types_changed']);
const auditLabel = (t: T, action: string) => AUDIT_ACTIONS.has(action) ? t(`site.people.audit.${action}`) : action;
const groupText = (t: T, id: string | null | undefined) => id ? id : t('site.people.default_group');
const actorText = (t: T, actor: SiteAuditRow['actor']) =>
  actor.kind === 'platform_admin' ? t('site.people.actor_support') : actor.kind === 'system' ? 'Typeroll' : actor.kind === 'org_key' ? t('site.people.actor_api_key') : actor.email ?? actor.id;

async function call(t: T, url: string, method: string, body?: unknown) {
  const res = await fetch(url, { method, headers: body === undefined ? undefined : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : t('site.people.request_failed_status', { status: res.status }));
  return data;
}

function CapabilityChecks({ value, onChange, disabled, idPrefix, t }: { value: SiteCapability[]; onChange: (next: SiteCapability[]) => void; disabled?: boolean; idPrefix: string; t: T }) {
  const r = useRoleWords();
  return (
    <fieldset className="site-people__caps" disabled={disabled}>
      <legend className="text-sm">{t('site.people.also_allow')}</legend>
      {SITE_CAPABILITIES.map(capability => (
        <label key={capability} className="site-people__check" htmlFor={`${idPrefix}-${capability}`} title={siteCapabilityDescription(capability, r)}>
          <input id={`${idPrefix}-${capability}`} type="checkbox" checked={value.includes(capability)}
            onChange={event => onChange(event.target.checked ? [...value, capability] : value.filter(item => item !== capability))} />
          {siteCapabilityName(capability, r)}
        </label>
      ))}
    </fieldset>
  );
}

function RoleSelect({ value, onChange, disabled, id, label }: { value: SiteRole; onChange: (role: SiteRole) => void; disabled?: boolean; id: string; label?: string }) {
  const r = useRoleWords();
  return (
    <select id={id} aria-label={label} value={value} disabled={disabled} onChange={event => onChange(event.target.value as SiteRole)}>
      {SITE_ROLES.map(role => <option key={role} value={role}>{siteRoleName(role, r)}</option>)}
    </select>
  );
}

function MemberRow({ siteId, member, contentTypes, onChanged, onRemoved, t, date, labels }: { siteId: string; member: SiteMemberRow; contentTypes: ContentTypeOption[]; onChanged: (member: SiteMemberRow) => void; onRemoved: () => void; t: T; date: ReturnType<typeof dateIn>; labels?: Labels }) {
  const r = useRoleWords();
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
    if (chosen && !chosen.length) { setError(t('site.people.choose_content_type')); return; }
    setBusy(true); setError(null);
    try { onChanged((await call(t, url, 'PATCH', { role, capabilities, content_types: chosen })).member as SiteMemberRow); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!await confirmInPage(dangerConfirmation(t('site.people.remove_confirm_title', { address: member.email }), t('site.people.remove_confirm_body'), t('site.people.remove_person')))) return;
    setBusy(true); setError(null);
    try { await call(t, url, 'DELETE'); onRemoved(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); setBusy(false); }
  }
  const idPrefix = `member-${member.user_id}`;
  return (
    <li className="site-people__row" data-site-member={member.email}>
      <div>
        <strong>{member.display_name ?? member.email}</strong>
        {member.display_name && <div className="muted text-sm">{member.email}</div>}
        <div className="muted text-sm">{t('site.people.added', { date: date(member.added_at) })}</div>
      </div>
      <div className="site-people__controls">
        <RoleSelect id={`${idPrefix}-role`} label={t('site.people.role_for', { address: member.email })} value={role} onChange={setRole} disabled={busy} />
        {role === 'editor' && <ContentTypeChoice idPrefix={`${idPrefix}-content`} options={contentTypes} value={content} onChange={setContent} disabled={busy} labels={labels} />}
        <CapabilityChecks idPrefix={idPrefix} value={capabilities} onChange={setCapabilities} disabled={busy} t={t} />
        <div className="site-people__actions">
          <button type="button" className="btn" disabled={busy || !dirty} onClick={save}>{t('site.common.save')}</button>
          <button type="button" className="btn btn--secondary" disabled={busy} onClick={remove}>{t('site.common.remove')}</button>
        </div>
        {error && <p role="alert" className="site-people__error">{error}</p>}
      </div>
    </li>
  );
}

function Manager({ siteId, siteName, members: initialMembers, invites: initialInvites, audit, contentTypes, labels }: Extract<Props, { mode: 'manager' }>) {
  const r = useRoleWords();
  const t = useMemo(() => clientTranslator(english, labels), [labels]);
  const date = useMemo(() => dateIn(labels), [labels]);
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
    if (chosen && !chosen.length) { setError(t('site.people.choose_content_type')); return; }
    setBusy(true); setError(null); setCreated(null);
    try {
      const data = await call(t, `${base}/invites`, 'POST', { email, role, capabilities, content_types: chosen, send_email: sendEmail });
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
      const data = action === 'resend' ? await call(t, `${base}/invites/${encodeURIComponent(id)}/resend`, 'POST') : await call(t, `${base}/invites/${encodeURIComponent(id)}`, 'DELETE');
      const row = (data.invite ?? data) as SiteInviteRow;
      setInvites(current => current.map(item => item.id === id ? row : item));
      if (action === 'resend') setCreated({ email: row.email, url: String(data.invite_url), mail: String(data.mail) });
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  const pending = invites.filter(item => item.state === 'active');
  const mailNote = (mail: string) => t(mail === 'sent' ? 'site.people.mail_sent' : mail === 'not_sent' ? 'site.people.mail_not_sent' : 'site.people.mail_failed');

  return (
    <div className="stack" data-site-members-manager>
      <form className="card stack" onSubmit={invite} aria-labelledby="site-invite-heading">
        <h2 id="site-invite-heading" style={{ fontSize: '1.125rem', margin: 0 }}>{t('site.people.invite_heading', { site: siteName })}</h2>
        <p className="muted text-sm" style={{ margin: 0 }}>{t('site.people.invite_help')}</p>
        <div className="field">
          <label htmlFor="site-invite-email">{t('site.people.email_address')}</label>
          <input id="site-invite-email" type="email" required value={email} onChange={event => setEmail(event.target.value)} disabled={busy || !hydrated} autoComplete="off" />
        </div>
        <div className="field">
          <label htmlFor="site-invite-role">{t('site.common.role')}</label>
          <RoleSelect id="site-invite-role" value={role} onChange={setRole} disabled={busy || !hydrated} />
          <p className="muted text-sm">{siteRoleDescription(role, r)}</p>
        </div>
        {role === 'editor' && <ContentTypeChoice idPrefix="site-invite-content" options={contentTypes} value={content} onChange={setContent} disabled={busy || !hydrated} labels={labels} />}
        <CapabilityChecks idPrefix="site-invite" value={capabilities} onChange={setCapabilities} disabled={busy || !hydrated} t={t} />
        <label className="site-people__check" htmlFor="site-invite-send">
          <input id="site-invite-send" type="checkbox" checked={sendEmail} onChange={event => setSendEmail(event.target.checked)} disabled={busy || !hydrated} />
          {t('site.people.email_invitation')}
        </label>
        {error && <p role="alert" className="site-people__error">{error}</p>}
        {created && (
          <div role="status" className="site-people__created">
            <p style={{ margin: 0 }}>{t('site.people.invitation_ready', { address: created.email, mail: mailNote(created.mail) })}</p>
            <input aria-label={t('site.people.invitation_link')} readOnly value={created.url} onFocus={event => event.currentTarget.select()} data-site-invite-url />
          </div>
        )}
        <div><button type="submit" className="btn" disabled={busy || !hydrated}>{busy ? t('site.people.inviting') : t('site.people.invite')}</button></div>
      </form>

      <section className="card stack" aria-labelledby="site-members-heading">
        <h2 id="site-members-heading" style={{ fontSize: '1.125rem', margin: 0 }}>{t('site.people.with_access')}</h2>
        {members.length === 0 ? <p className="muted text-sm" style={{ margin: 0 }}>{t('site.people.nobody_invited')}</p> : (
          <ul className="site-people__list">
            {members.map(member => (
              <MemberRow key={member.user_id} siteId={siteId} member={member} contentTypes={contentTypes} t={t} date={date} labels={labels}
                onChanged={next => setMembers(current => current.map(item => item.user_id === next.user_id ? next : item))}
                onRemoved={() => setMembers(current => current.filter(item => item.user_id !== member.user_id))} />
            ))}
          </ul>
        )}
      </section>

      <section className="card stack" aria-labelledby="site-invites-heading">
        <h2 id="site-invites-heading" style={{ fontSize: '1.125rem', margin: 0 }}>{t('site.people.invitations')}</h2>
        {invites.length === 0 ? <p className="muted text-sm" style={{ margin: 0 }}>{t('site.people.no_invitations')}</p> : (
          <ul className="site-people__list">
            {invites.map(item => (
              <li key={item.id} className="site-people__row" data-site-invite={item.email}>
                <div>
                  <strong>{item.email}</strong>
                  <div className="muted text-sm">{grantText(t, r, item, contentTypes)}</div>
                  <div className="muted text-sm">
                    {item.state === 'active' ? t('site.people.expires', { date: date(item.expires_at) }) : item.state === 'used' ? t('site.people.accepted', { date: date(item.used_at) }) : item.state === 'revoked' ? t('site.people.withdrawn', { date: date(item.revoked_at) }) : t('site.people.expired', { date: date(item.expires_at) })}
                  </div>
                </div>
                {item.state === 'active' && (
                  <div className="site-people__actions">
                    <button type="button" className="btn btn--secondary" onClick={() => inviteAction(item.id, 'resend')}>{t('site.people.send_again')}</button>
                    <button type="button" className="btn btn--secondary" onClick={() => inviteAction(item.id, 'revoke')}>{t('site.people.withdraw')}</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {pending.length > 0 && <p className="muted text-sm" style={{ margin: 0 }}>{t('site.people.waiting', { count: pending.length })}</p>}
      </section>

      <section className="card stack" aria-labelledby="site-audit-heading">
        <h2 id="site-audit-heading" style={{ fontSize: '1.125rem', margin: 0 }}>{t('site.people.history')}</h2>
        <p className="muted text-sm" style={{ margin: 0 }}>{t('site.people.history_help')}</p>
        {audit.length === 0 ? <p className="muted text-sm" style={{ margin: 0 }}>{t('site.people.nothing_yet')}</p> : (
          <ul className="site-people__audit">
            {audit.map(entry => (
              <li key={entry.id}>
                <span className="muted text-sm">{date(entry.at)}</span>{' '}
                <strong>{auditLabel(t, entry.action)}</strong>
                {entry.target_email && <> · {entry.target_email}</>}
                {entry.after && <> · {grantText(t, r, entry.after, contentTypes)}</>}
                {entry.action === 'access_group_moved' && <> · {t('site.people.audit_moved', { from: groupText(t, entry.from_group), to: groupText(t, entry.to_group) })}</>}
                <span className="muted text-sm"> {t('site.people.audit_by', { actor: actorText(t, entry.actor) })}</span>
                {entry.reason && <div className="muted text-sm">{t('site.people.audit_reason', { reason: entry.reason })}</div>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function OwnAccess({ siteId, siteName, self, content, labels }: Extract<Props, { mode: 'member' }>) {
  const r = useRoleWords();
  const t = useMemo(() => clientTranslator(english, labels), [labels]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function leave() {
    if (!await confirmInPage(dangerConfirmation(t('site.people.leave_confirm_title', { site: siteName }), t('site.people.leave_confirm_body'), t('site.people.leave_site')))) return;
    setBusy(true); setError(null);
    try {
      await call(t, `/api/sites/${encodeURIComponent(siteId)}/members/${encodeURIComponent(self.userId)}`, 'DELETE');
      window.location.href = '/app';
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); setBusy(false); }
  }
  return (
    <section className="card stack" aria-labelledby="own-access-heading" data-own-site-access>
      <h2 id="own-access-heading" style={{ fontSize: '1.125rem', margin: 0 }}>{t('site.people.your_access')}</h2>
      <p style={{ margin: 0 }}><strong>{siteRoleName(self.role, r)}</strong> — {content ?? siteRoleDescription(self.role, r)}</p>
      {self.capabilities.length > 0 && (
        <ul style={{ margin: 0 }}>
          {self.capabilities.map(capability => <li key={capability}>{siteCapabilityName(capability, r)}: {siteCapabilityDescription(capability, r)}</li>)}
        </ul>
      )}
      <p className="muted text-sm" style={{ margin: 0 }}>{t('site.people.invited_only')}</p>
      {error && <p role="alert" className="site-people__error">{error}</p>}
      <div><button type="button" className="btn btn--secondary" disabled={busy} onClick={leave}>{t('site.people.leave_this_site')}</button></div>
    </section>
  );
}

export default function SiteMembersManager(props: Props) {
  return <SharedLabels.Provider value={props.labels ?? null}>{props.mode === 'manager' ? <Manager {...props} /> : <OwnAccess {...props} />}</SharedLabels.Provider>;
}
