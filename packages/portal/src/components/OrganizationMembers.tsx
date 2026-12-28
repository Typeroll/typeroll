// The organization's members and invites. Owners and administrators see
// every member with a role select and remove, and invite people with a role
// (Editor by default). Everyone else sees their own role. The logic lives in
// members-model.ts; the API refuses what the person may not do.

import { useEffect, useId, useState } from 'react';
import { ASSIGNABLE_ROLES, ORGANIZATION_ROLES, type MemberRole } from '@typeroll/shared';
import {
  INVITES_API, initialInviteDraft, inviteBody, inviteProblems, memberName, membersApi,
  roleOptions, shortDate as modelShortDate, sortMembers,
  type CreatedInvite, type InviteDraft, type InviteSummary, type OrganizationMember,
} from './members-model';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';
import { OrgLabels, rich, useOrgWords, type Labels, type OrgKey, type OrgTranslator } from './org-i18n';

interface Props {
  orgId: string;
  organizationName?: string;
  currentUserId: string;
  /** The signed-in person's role, when known. */
  currentRole?: MemberRole;
  /** Owners and administrators manage members and invites. */
  canManage: boolean;
  /** Tests start from loaded members and invites. */
  initial?: { members: OrganizationMember[]; invites?: InviteSummary[] };
  labels?: Labels;
}

const readJson = async (response: Response) => response.json().catch(() => null) as Promise<Record<string, unknown> | null>;
const thrown = (caught: unknown, fallback: string) => caught instanceof Error ? caught.message : fallback;

/** What was being done when a members or invite request failed: `org.members.<action>_failed` and `…_failed_status`. */
type Action = 'leaving' | 'loading' | 'role' | 'removing' | 'invite' | 'revoking';
const failed = (t: OrgTranslator, action: Action) => t(`org.members.${action}_failed` as OrgKey);

/** A readable error from a members or invite response, in the person's language (memberApiError in members-model.ts). */
function apiError(t: OrgTranslator, body: unknown, status: number, action: Action): string {
  const record = body && typeof body === 'object' ? body as Record<string, unknown> : {};
  if (record.code === 'last_owner') return t('org.members.last_owner');
  if (typeof record.error === 'string' && record.error) return record.error;
  if (status === 403 || status === 404) return t('org.members.managers_only');
  return t(`org.members.${action}_failed_status` as OrgKey, { status });
}

/** The words of this page: roles, their descriptions and dates in the person's language. */
function useMemberWords() {
  const { t, language } = useOrgWords();
  return {
    t,
    roleLabel: (role: MemberRole) => t(`org.role.${role}` as OrgKey),
    roleDescription: (role: MemberRole) => t(`org.role.${role}_description` as OrgKey),
    shortDate: (value: string | null | undefined) => modelShortDate(value, language === 'en' ? undefined : language),
  };
}

export default function OrganizationMembers({ labels, ...props }: Props) {
  return <OrgLabels.Provider value={labels ?? null}><Members {...props} /></OrgLabels.Provider>;
}

function Members({ orgId, organizationName, currentUserId, currentRole, canManage, initial }: Omit<Props, 'labels'>) {
  const { t, roleLabel, roleDescription } = useMemberWords();
  if (!canManage) {
    return (
      <section className="card stack" style={{ maxWidth: 720 }}>
        <h2 style={{ margin: 0 }}>{t('org.members.your_role')}</h2>
        {currentRole
          ? <p style={{ margin: 0 }}>{rich(t('org.members.own_role_in', { organization: organizationName ?? t('org.members.this_organization') }), { role: <strong>{roleLabel(currentRole)}</strong> })} <span className="muted">{roleDescription(currentRole)}</span></p>
          : <p className="muted" style={{ margin: 0 }}>{t('org.members.role_unknown')}</p>}
        <p className="muted text-sm" style={{ margin: 0 }}>{t('org.members.managers_manage')}</p>
        {currentRole && <LeaveOrganization orgId={orgId} organizationName={organizationName} currentUserId={currentUserId} />}
        <RoleGuide />
        <style dangerouslySetInnerHTML={{ __html: MEMBERS_CSS }} />
      </section>
    );
  }
  return (
    <div className="stack" style={{ maxWidth: 880 }}>
      <MemberList orgId={orgId} currentUserId={currentUserId} currentRole={currentRole} initial={initial?.members} />
      <Invites initial={initial?.invites} skipLoad={Boolean(initial)} />
      <section className="card stack"><h2 style={{ margin: 0 }}>{t('org.members.roles')}</h2><RoleGuide /></section>
      {currentRole && <section className="card stack"><h2 style={{ margin: 0 }}>{t('org.members.leave')}</h2><LeaveOrganization orgId={orgId} organizationName={organizationName} currentUserId={currentUserId} /></section>}
      <style dangerouslySetInnerHTML={{ __html: MEMBERS_CSS }} />
    </div>
  );
}

function LeaveOrganization({ orgId, organizationName, currentUserId }: { orgId: string; organizationName?: string; currentUserId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { t } = useMemberWords();
  const name = organizationName ?? t('org.members.this_organization');
  async function leave() {
    if (!await confirmInPage(dangerConfirmation(t('org.members.leave_title', { organization: name }), t('org.members.leave_text'), t('org.members.leave_organization')))) return;
    setBusy(true); setError(null);
    try {
      const response = await fetch(`${membersApi(orgId)}/${encodeURIComponent(currentUserId)}`, { method: 'DELETE' });
      if (!response.ok) { setError(apiError(t, await readJson(response), response.status, 'leaving')); setBusy(false); return; }
      window.location.assign('/app');
    } catch (caught) { setError(thrown(caught, failed(t, 'leaving'))); setBusy(false); }
  }
  return (
    <div className="stack">
      {error && <p className="mb-error" role="alert">{error}</p>}
      <div><button type="button" className="btn btn--secondary" disabled={busy} onClick={() => void leave()}>{busy ? t('org.members.leaving') : t('org.members.leave_organization')}</button></div>
    </div>
  );
}

/** The active organization API keys this person created; they outlive their membership. */
async function keysCreatedBy(member: OrganizationMember): Promise<string[]> {
  try {
    const response = await fetch('/api/orgs/api-keys', { headers: { accept: 'application/json' } });
    const body = await readJson(response);
    const keys = response.ok && Array.isArray(body?.keys) ? body!.keys as Array<{ name: string; created_by?: string; revoked_at?: string }> : [];
    return keys.filter(key => !key.revoked_at && [member.id, member.email].includes(key.created_by ?? '')).map(key => key.name);
  } catch { return []; }
}

/**
 * The active API keys the API reports for a member it removed or whose role no longer manages keys
 * (lib/members.ts): organization and site keys they created, which keep working.
 */
function keysKeptNotice(t: OrgTranslator, value: unknown): string {
  const keys = Array.isArray(value) ? value as Array<{ name?: unknown; site_id?: unknown }> : [];
  const names = keys.filter(key => typeof key?.name === 'string').map(key => typeof key.site_id === 'string' ? t('org.members.key_of_site', { name: String(key.name), site: key.site_id }) : t('org.members.key_of_organization', { name: String(key.name) }));
  return names.length ? ` ${t('org.members.keys_kept', { keys: names.join(', ') })}` : '';
}

function RoleGuide() {
  const { roleLabel, roleDescription } = useMemberWords();
  return (
    <dl className="mb-roles">
      {ORGANIZATION_ROLES.map(role => <div key={role}><dt>{roleLabel(role)}</dt><dd>{roleDescription(role)}</dd></div>)}
    </dl>
  );
}

function MemberList({ orgId, currentUserId, currentRole, initial }: { orgId: string; currentUserId: string; currentRole?: MemberRole; initial?: OrganizationMember[] }) {
  const { t, roleLabel } = useMemberWords();
  const api = membersApi(orgId);
  const [members, setMembers] = useState<OrganizationMember[] | null>(initial ?? null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (initial) return;
    let live = true;
    fetch(api, { headers: { accept: 'application/json' } }).then(async response => {
      const body = await readJson(response);
      if (!live) return;
      if (!response.ok || !Array.isArray(body?.members)) { setError(apiError(t, body, response.status, 'loading')); setMembers([]); return; }
      setMembers(body!.members as OrganizationMember[]);
    }, caught => { if (live) { setError(thrown(caught, failed(t, 'loading'))); setMembers([]); } });
    return () => { live = false; };
  }, [api]);

  async function changeRole(member: OrganizationMember, role: MemberRole) {
    if (role === member.role) return;
    if (member.id === currentUserId && !await confirmInPage(dangerConfirmation(t('org.members.own_role_title', { role: roleLabel(role) }), t('org.members.own_role_text'), t('org.members.own_role_confirm')))) return;
    setBusy(member.id); setError(null); setNotice(null);
    try {
      const response = await fetch(`${api}/${encodeURIComponent(member.id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role }) });
      const body = await readJson(response);
      if (!response.ok || !body?.member) { setError(apiError(t, body, response.status, 'role')); return; }
      const updated = body.member as OrganizationMember;
      setMembers(list => (list ?? []).map(item => item.id === updated.id ? { ...item, ...updated } : item));
      setNotice(`${t('org.members.role_changed', { name: memberName(member), role: roleLabel(updated.role) })}${keysKeptNotice(t, (body.member as { active_api_keys?: unknown }).active_api_keys)}`);
    } catch (caught) { setError(thrown(caught, failed(t, 'role'))); }
    finally { setBusy(null); }
  }

  async function remove(member: OrganizationMember) {
    const keys = await keysCreatedBy(member);
    const effect = keys.length ? t('org.members.remove_text_keys', { keys: keys.join(', ') }) : t('org.members.remove_text');
    if (!await confirmInPage(dangerConfirmation(t('org.members.remove_title', { name: memberName(member) }), effect, t('org.members.remove_confirm')))) return;
    setBusy(member.id); setError(null); setNotice(null);
    try {
      const response = await fetch(`${api}/${encodeURIComponent(member.id)}`, { method: 'DELETE' });
      const body = await readJson(response);
      if (!response.ok) { setError(apiError(t, body, response.status, 'removing')); return; }
      setMembers(list => (list ?? []).filter(item => item.id !== member.id));
      setNotice(`${t('org.members.removed', { name: memberName(member) })}${keysKeptNotice(t, body?.active_api_keys)}`);
    } catch (caught) { setError(thrown(caught, failed(t, 'removing'))); }
    finally { setBusy(null); }
  }

  return (
    <section className="card stack" aria-labelledby="members-title">
      <h2 id="members-title" style={{ margin: 0 }}>{t('org.members.title')} {members && <span className="muted">({members.length})</span>}</h2>
      {error && <p className="mb-error" role="alert">{error}</p>}
      {notice && <p className="mb-notice" role="status">{notice}</p>}
      {!members ? <p className="muted" role="status">{t('org.members.loading')}</p>
        : !members.length ? <p className="muted" style={{ margin: 0 }}>{t('org.members.none')}</p>
        : <ul className="mb-list">{sortMembers(members).map(member => (
          <MemberRow key={member.id} member={member} actorRole={currentRole} self={member.id === currentUserId} busy={busy === member.id} disabled={busy !== null}
            onRole={role => void changeRole(member, role)} onRemove={() => void remove(member)} />
        ))}</ul>}
    </section>
  );
}

function MemberRow({ member, actorRole, self, busy, disabled, onRole, onRemove }: { member: OrganizationMember; actorRole?: MemberRole; self: boolean; busy: boolean; disabled: boolean; onRole: (role: MemberRole) => void; onRemove: () => void }) {
  const id = useId();
  const { t, roleLabel, roleDescription, shortDate } = useMemberWords();
  const name = memberName(member);
  return (
    <li className="mb-row">
      <div className="mb-row__who">
        <strong>{name}</strong>{self && <span className="mb-you">{t('org.members.you')}</span>}
        {member.display_name && <span className="muted text-sm">{member.email}</span>}
        {member.joined_at && <span className="muted text-sm">{t('org.members.joined', { date: shortDate(member.joined_at) })}</span>}
      </div>
      <div className="mb-row__role">
        <label htmlFor={id} className="mb-sr">{t('org.members.role_for', { name })}</label>
        <select id={id} value={member.role} disabled={disabled} onChange={event => onRole(event.target.value as MemberRole)}>
          {roleOptions(member.role, actorRole).map(role => <option key={role} value={role}>{roleLabel(role)}</option>)}
        </select>
        <span className="muted text-sm">{busy ? t('org.common.saving') : roleDescription(member.role)}</span>
      </div>
      {!self && <button type="button" className="btn btn--secondary" disabled={disabled} onClick={onRemove} aria-label={t('org.members.remove_name', { name })}>{t('org.common.remove')}</button>}
    </li>
  );
}

function Invites({ initial, skipLoad }: { initial?: InviteSummary[]; skipLoad: boolean }) {
  const id = useId();
  const [draft, setDraft] = useState<InviteDraft>(initialInviteDraft);
  const [invites, setInvites] = useState<InviteSummary[] | null>(initial ?? (skipLoad ? [] : null));
  const [created, setCreated] = useState<CreatedInvite | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const { t, roleLabel, roleDescription, shortDate } = useMemberWords();
  // The model finds what is wrong with the draft; the page says it in the person's language.
  const problems = Object.fromEntries(Object.keys(inviteProblems(draft)).map(field => [field, t(`org.members.problem_${field}` as OrgKey)])) as Partial<Record<keyof InviteDraft, string>>;

  async function loadInvites() {
    try {
      const response = await fetch(INVITES_API, { headers: { accept: 'application/json' } });
      const body = await readJson(response);
      setInvites(response.ok && Array.isArray(body?.invites) ? body!.invites as InviteSummary[] : []);
    } catch { setInvites([]); }
  }
  useEffect(() => { if (!skipLoad) void loadInvites(); }, []);

  async function create() {
    setBusy(true); setError(null); setCreated(null); setCopied(false);
    try {
      const response = await fetch(`${INVITES_API}/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(inviteBody(draft)) });
      const body = await readJson(response);
      if (!response.ok || typeof body?.inviteUrl !== 'string') { setError(apiError(t, body, response.status, 'invite')); return; }
      setCreated({ ...(body as unknown as CreatedInvite), role: (body.role as MemberRole | undefined) ?? draft.role });
      setDraft(current => ({ ...current, email: '' }));
      void loadInvites();
    } catch (caught) { setError(thrown(caught, failed(t, 'invite'))); }
    finally { setBusy(false); }
  }

  async function revoke(invite: InviteSummary) {
    if (!await confirmInPage(dangerConfirmation(t('org.members.revoke_invite_title'), t('org.members.revoke_invite_text'), t('org.members.revoke_invite_confirm')))) return;
    setError(null);
    try {
      const response = await fetch(`${INVITES_API}/${encodeURIComponent(invite.id)}`, { method: 'DELETE' });
      const body = await readJson(response);
      if (!response.ok) { setError(apiError(t, body, response.status, 'revoking')); return; }
      setInvites(list => (list ?? []).map(item => item.id === invite.id ? { ...item, state: 'revoked' } : item));
    } catch (caught) { setError(thrown(caught, failed(t, 'revoking'))); }
  }

  async function copy() {
    if (!created) return;
    try { await navigator.clipboard.writeText(created.inviteUrl); setCopied(true); } catch { setCopied(false); }
  }

  return (
    <section className="card stack" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} style={{ margin: 0 }}>{t('org.members.invite_people')}</h2>
      <p className="muted text-sm" style={{ margin: 0 }}>{t('org.members.invite_help')}</p>
      <form className="stack" onSubmit={event => { event.preventDefault(); if (!Object.keys(problems).length) void create(); }}>
        <fieldset className="mb-fieldset">
          <legend>{t('org.members.role')}</legend>
          {ASSIGNABLE_ROLES.map(role => (
            <label key={role} className="mb-radio">
              <input type="radio" name={`${id}-role`} value={role} checked={draft.role === role} onChange={() => setDraft(current => ({ ...current, role }))} />
              <span><strong>{roleLabel(role)}</strong> <span className="muted text-sm">{roleDescription(role)}</span></span>
            </label>
          ))}
        </fieldset>
        <div className="mb-fields">
          <label>{t('org.members.only_for_email')} <span className="muted">{t('org.common.optional')}</span>
            <input type="email" value={draft.email} onChange={event => setDraft(current => ({ ...current, email: event.target.value }))} placeholder="name@example.com" aria-invalid={Boolean(problems.email)} />
            {problems.email && <span className="mb-error">{problems.email}</span>}
          </label>
          <label>{t('org.members.valid_days')}
            <input type="number" min={1} max={30} value={draft.ttlDays} onChange={event => setDraft(current => ({ ...current, ttlDays: Number(event.target.value) }))} aria-invalid={Boolean(problems.ttlDays)} />
            {problems.ttlDays && <span className="mb-error">{problems.ttlDays}</span>}
          </label>
          <label>{t('org.members.max_uses')}
            <input type="number" min={1} max={50} value={draft.maxUses} onChange={event => setDraft(current => ({ ...current, maxUses: Number(event.target.value) }))} aria-invalid={Boolean(problems.maxUses)} />
            {problems.maxUses && <span className="mb-error">{problems.maxUses}</span>}
          </label>
        </div>
        <div><button type="submit" className="btn" disabled={busy || Object.keys(problems).length > 0}>{busy ? t('org.common.creating') : t('org.members.create_invite')}</button></div>
      </form>
      {error && <p className="mb-error" role="alert">{error}</p>}
      {created && <div className="mb-notice stack" role="status">
        <p style={{ margin: 0 }}>{created.email ? t('org.members.invite_created_email', { role: created.role ? roleLabel(created.role) : t('org.members.a_member'), address: created.email, date: shortDate(created.expiresAt) }) : t('org.members.invite_created', { role: created.role ? roleLabel(created.role) : t('org.members.a_member'), date: shortDate(created.expiresAt) })}</p>
        <div className="mb-link"><input readOnly value={created.inviteUrl} aria-label={t('org.members.invite_link')} onFocus={event => event.currentTarget.select()} /><button type="button" className="btn btn--secondary" onClick={() => void copy()}>{copied ? t('org.common.copied') : t('org.common.copy')}</button></div>
      </div>}
      {invites && invites.length > 0 && <>
        <h3 style={{ margin: 0, fontSize: '1rem' }}>{t('org.members.invites')}</h3>
        <ul className="mb-list">{invites.map(invite => (
          <li key={invite.id} className="mb-row">
            <div className="mb-row__who">
              <strong>{roleLabel(invite.role)}</strong>
              <span className="muted text-sm">{invite.email ? t('org.members.invite_for', { address: invite.email }) : t('org.members.invite_anyone')} · {t('org.members.invite_used', { used: invite.used_count, max: invite.max_uses })} · {t('org.members.invite_until', { date: shortDate(invite.expires_at) })}</span>
            </div>
            <span className="mb-state">{t(`org.members.invite_state_${invite.state}` as OrgKey)}</span>
            {invite.state === 'active' && <button type="button" className="btn btn--secondary" onClick={() => void revoke(invite)}>{t('org.common.revoke')}</button>}
          </li>
        ))}</ul>
      </>}
    </section>
  );
}

const MEMBERS_CSS = `
.mb-roles { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: .3rem 1rem; margin: 0; font-size: .9rem; }
.mb-roles > div { display: contents; }
.mb-roles dt { font-weight: 600; }
.mb-roles dd { margin: 0; color: var(--color-text-muted); }
.mb-list { list-style: none; margin: 0; padding: 0; border: 1px solid var(--color-border); border-radius: var(--radius-md); }
.mb-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 16rem) auto; gap: .5rem 1rem; align-items: center; padding: .6rem .75rem; }
.mb-row + .mb-row { border-top: 1px solid var(--color-border); }
.mb-row__who, .mb-row__role { display: grid; gap: .15rem; min-width: 0; overflow-wrap: anywhere; }
.mb-row__role select, .mb-fields input, .mb-link input { width: 100%; min-height: 2.5rem; padding: .5rem .75rem; border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface); }
.mb-you, .mb-state { display: inline-block; justify-self: start; padding: 0 .45rem; border-radius: 999px; border: 1px solid var(--color-border); font-size: .72rem; font-weight: 600; line-height: 1.6; color: var(--color-text-muted); }
.mb-you { margin-left: .4rem; }
.mb-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.mb-error { color: var(--color-danger); font-size: .875rem; margin: 0; }
.mb-notice { margin: 0; padding: .6rem .85rem; border-radius: var(--radius-md); border: 1px solid var(--color-success); background: color-mix(in srgb, var(--color-success) 8%, var(--color-surface)); }
.mb-fieldset { border: 1px solid var(--color-border); border-radius: var(--radius-md); padding: .75rem 1rem; display: grid; gap: .5rem; margin: 0; min-width: 0; }
.mb-fieldset legend { font-weight: 600; padding: 0 .35rem; }
.mb-radio { display: flex !important; align-items: flex-start; gap: .5rem; cursor: pointer; font-weight: 400; }
.mb-radio input { width: auto; margin-top: 4px; flex-shrink: 0; }
.mb-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: .75rem; }
.mb-fields label { display: grid; gap: .25rem; }
.mb-link { display: flex; gap: .5rem; }
.mb-link input { flex: 1; min-width: 0; }
@media (max-width: 640px) {
  .mb-row { grid-template-columns: minmax(0, 1fr); }
  .mb-roles { grid-template-columns: minmax(0, 1fr); }
  .mb-roles dd { margin-bottom: .35rem; }
}
`;
