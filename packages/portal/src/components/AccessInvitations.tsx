// Invitations while an external access provider decides access: an owner
// invites people to a group's Sites and revokes pending invitations, without
// leaving Typeroll. The provider keeps the invitations and sends their mail
// (lib/access-provider/invitations.ts). Roles and removals stay with it, so
// the page links there.

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { AccessInvitationRole } from '../lib/access-provider/contract';
import {
  ownGroupText, groupKind, groupsManagedText, accessInvitationsApi, administersOrganization, invitationApiError, invitationDetail, nextRequest, orderRoles, pendingInvitations, revokedOutcome, type InvitationForm, type ListedInvitation, type OwnGroup,
} from './access-invitations-model';
import { DEFAULT_GROUP_WORDS, type AccessGroupWords } from '../lib/access-provider/group-words';
import { ContentTypeChecks, contentTypeLabels, type ContentTypeOption } from './ContentTypeChoice';
import { dangerConfirmation, confirmInPage } from '../lib/confirm-dialog';
import { clientTranslator, type Labels } from '../i18n/client';
import english from '../i18n/catalogs/en/core.json' with { type: 'json' };
import { richLabel } from './rich-label';

interface Props {
  orgId: string;
  organizationName: string;
  /** On a Site's People page: that Site. */
  site?: { id: string; name: string };
  /** The group people are invited to, as Core names it; null for the Organization's default group. */
  group: string | null;
  /** Every Site in the group. */
  reach: { sites: Array<{ id: string; name: string }>; others: number };
  roles: AccessInvitationRole[];
  /** On the People page of a Site that shares its group with others. */
  ownGroup?: OwnGroup | null;
  providerName: string;
  /** What the provider calls an access group; Core's own words without it. */
  groupWords?: AccessGroupWords;
  /** On a Site's People page: what a limited role can be given. */
  contentTypes?: ContentTypeOption[];
  /** Tests start from loaded invitations. */
  initial?: ListedInvitation[];
  /** The form's words in the person's language (coreLabels(language, 'invitations')); English without them. */
  labels?: Labels | null;
}

const NAMED_SITES = 8;
const readJson = async (response: Response) => response.json().catch(() => null) as Promise<Record<string, unknown> | null>;

export default function AccessInvitations({ orgId, organizationName, site, group, reach, roles, ownGroup, providerName, groupWords = DEFAULT_GROUP_WORDS, contentTypes = [], initial, labels }: Props) {
  const t = useMemo(() => clientTranslator<keyof typeof english>(english, labels), [labels]);
  // English keeps the reader's own date format, as before.
  const locale = labels && labels.language !== 'en' ? labels.language : undefined;
  const ownText = ownGroupText(groupWords, t);
  const id = useId();
  const api = accessInvitationsApi(orgId);
  const offered = orderRoles(roles, Boolean(site));
  const [form, setForm] = useState<InvitationForm>({ email: '', roleId: offered[0]?.id ?? '', contentTypes: [] });
  const [invitations, setInvitations] = useState<ListedInvitation[] | null>(initial ?? null);
  const [truncated, setTruncated] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // The form is in the page before it can send anything; until then it takes no input.
  const [ready, setReady] = useState(false);
  const request = useRef<{ form: InvitationForm; requestId: string } | null>(null);
  const role = offered.find(entry => entry.id === form.roleId);

  /** The list as the provider has it now, or null when it cannot be read. */
  async function load(): Promise<ListedInvitation[] | null> {
    try {
      const response = await fetch(`${api}${site ? `?site_id=${encodeURIComponent(site.id)}` : ''}`, { headers: { accept: 'application/json' } });
      const body = await readJson(response);
      if (!response.ok || !Array.isArray(body?.invitations)) {
        setListError(invitationApiError(body, t('core.invitations.error.list')));
        return null;
      }
      const list = body.invitations as ListedInvitation[];
      setInvitations(list); setTruncated(body.truncated === true); setListError(null);
      return list;
    } catch {
      setListError(t('core.invitations.error.list'));
      return null;
    }
  }
  useEffect(() => { setReady(true); if (!initial) void load(); }, []);

  async function invite() {
    const submitted = { email: form.email.trim().toLowerCase(), roleId: form.roleId, contentTypes: role?.content_limited ? form.contentTypes : [] };
    if (role?.content_limited && !submitted.contentTypes.length) { setNotice(null); setError(t('core.invitations.error.choose_type')); return; }
    request.current = nextRequest(request.current, submitted, () => crypto.randomUUID());
    setBusy('invite'); setError(null); setNotice(null);
    try {
      const response = await fetch(api, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: submitted.email, role_id: submitted.roleId, request_id: request.current.requestId, group_id: group, ...(site ? { site_id: site.id } : {}), ...(role?.content_limited ? { content_types: submitted.contentTypes } : {}) }),
      });
      const body = await readJson(response);
      const invitation = body?.invitation as ListedInvitation | undefined;
      if (!response.ok || !invitation) { setError(invitationApiError(body, t('core.invitations.error.uncertain_sent'))); return; }
      request.current = null;
      setForm(current => ({ ...current, email: '', contentTypes: [] }));
      setInvitations(list => [invitation, ...(list ?? []).filter(entry => entry.id !== invitation.id)]);
      setNotice(invitation.email_status === 'failed' ? null : t('core.invitations.invited', { address: invitation.email }));
      if (invitation.email_status === 'failed') setError(t('core.invitations.error.mail_failed', { address: invitation.email }));
    } catch {
      setError(t('core.invitations.error.uncertain_sent'));
    } finally { setBusy(null); }
  }

  async function revoke(invitation: ListedInvitation) {
    if (!await confirmInPage(dangerConfirmation(t('core.invitations.confirm.title', { address: invitation.email }), t('core.invitations.confirm.body'), t('core.invitations.confirm.button')))) return;
    setBusy(invitation.id); setError(null); setNotice(null);
    let refusal = t('core.invitations.error.uncertain_revoked');
    try {
      const response = await fetch(`${api}/revoke`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ invitation_id: invitation.id, revision: invitation.revision, ...(site ? { site_id: site.id } : {}) }),
      });
      const body = await readJson(response);
      const revoked = body?.invitation as ListedInvitation | undefined;
      if (response.ok && revoked) {
        setInvitations(list => (list ?? []).map(entry => entry.id === revoked.id ? revoked : entry));
        setNotice(t('core.invitations.revoked', { address: invitation.email }));
        return;
      }
      refusal = invitationApiError(body, refusal);
    } catch { /* The answer was lost: the list says what happened. */ }
    finally { setBusy(null); }
    // Refused, or not known: an earlier try may have revoked it, or the person may have accepted meanwhile.
    const list = await load();
    const outcome = list ? revokedOutcome(list.find(entry => entry.id === invitation.id), t) : null;
    if (outcome) setNotice(outcome); else setError(refusal);
  }

  const pending = pendingInvitations(invitations ?? []);
  const named = reach.sites.slice(0, NAMED_SITES);
  const more = reach.sites.length - named.length + reach.others;
  const total = reach.sites.length + reach.others;
  const onlyThisSite = Boolean(site) && total === 1;

  return (
    <section className="card stack access-invitations" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{t('core.invitations.title')}</h2>
      <form className="stack" onSubmit={event => { event.preventDefault(); if (!busy) void invite(); }}>
        <div className="field access-invitations__field">
          <label htmlFor={`${id}-email`}>{t('core.common.email')}</label>
          <input id={`${id}-email`} type="email" disabled={!ready} required maxLength={254} autoComplete="off" value={form.email} onChange={event => setForm(current => ({ ...current, email: event.target.value }))} placeholder="name@example.com" />
        </div>
        <fieldset className="access-invitations__roles" disabled={!ready}>
          <legend>{t('core.invitations.role')}</legend>
          {offered.map(entry => (
            <label key={entry.id}>
              <input type="radio" name={`${id}-role`} value={entry.id} checked={form.roleId === entry.id} onChange={() => setForm(current => ({ ...current, roleId: entry.id }))} />
              <span>
                <span className="access-invitations__name"><strong>{entry.name}</strong>{!entry.internal && <span className="access-invitations__tag">{t('core.invitations.outside')}</span>}</span>
                {entry.description && <span className="muted text-sm access-invitations__line">{entry.description}</span>}
                {administersOrganization(entry, group) && <span className="text-sm access-invitations__line">{t('core.invitations.administers', { organization: organizationName })}</span>}
              </span>
            </label>
          ))}
        </fieldset>
        {role?.content_limited && <ContentTypeChecks options={contentTypes} value={form.contentTypes} onChange={next => setForm(current => ({ ...current, contentTypes: next }))}
          idPrefix={id} legend={t('core.invitations.may_change_on', { site: site?.name ?? t('core.invitations.this_site') })} disabled={!ready} />}
        <div className="access-invitations__reach text-sm" data-invitation-reach>
          {role && administersOrganization(role, group) ? <p>{t('core.invitations.reach.organization', { organization: organizationName })}</p>
            : onlyThisSite ? <p>{richLabel(t('core.invitations.reach.only_site'), { site: site!.name })}</p>
            : total === 0 ? <p>{t('core.invitations.reach.none')}</p>
            : <>
              <p>{site ? richLabel(t(`core.invitations.reach.shared.${groupKind(groupWords)}`), { site: site.name, group: groupWords.singular })
                : t('core.invitations.reach.listed')}</p>
              <ul>{named.map(entry => <li key={entry.id}>{entry.name}</li>)}{more > 0 && <li>{t('core.invitations.reach.more', { count: more })}</li>}</ul>
              {role?.content_limited && <p>{t('core.invitations.reach.limited_elsewhere')}</p>}
              {ownGroup && <p className="access-invitations__own">{ownText[0]}{ownGroup.href ? <a href={ownGroup.href}>{ownText[1]}</a> : ownText[1]}{ownText[2]}{!ownGroup.href && ` ${groupsManagedText(groupWords, providerName, t)}`}</p>}
            </>}
        </div>
        <div><button type="submit" className="btn" disabled={!ready || busy !== null}>{busy === 'invite' ? t('core.invitations.sending') : t('core.invitations.send')}</button></div>
      </form>
      {error && <p className="access-invitations__error" role="alert">{error}</p>}
      {notice && <p className="access-invitations__notice" role="status">{notice}</p>}
      <h3>{t('core.invitations.pending_title')} {pending.length > 0 && <span className="muted">({pending.length})</span>}</h3>
      {listError ? <p className="muted" role="status">{listError}</p>
        : !invitations ? <p className="muted" role="status">{t('core.invitations.loading')}</p>
        : pending.length === 0 ? <p className="muted">{t('core.invitations.none')}</p>
        : <ul className="access-invitations__list">{pending.map(invitation => (
          <li key={invitation.id}>
            <div>
              <strong>{invitation.email}</strong>
              <span className="text-sm">{roles.find(entry => entry.id === invitation.role_id)?.name ?? t('core.invitations.role_unknown')}{invitation.content_types && ` · ${contentTypeLabels(invitation.content_types, contentTypes) || t('core.invitations.no_types')}`}</span>
              <span className="muted text-sm">{invitationDetail(invitation, locale, t)}</span>
            </div>
            <button type="button" className="btn btn--secondary" disabled={busy !== null} onClick={() => void revoke(invitation)} aria-label={t('core.invitations.revoke_label', { address: invitation.email })}>{busy === invitation.id ? t('core.invitations.revoking') : t('core.invitations.revoke')}</button>
          </li>
        ))}</ul>}
      {truncated && <p className="muted text-sm">{t('core.invitations.more_in_provider', { provider: providerName })}</p>}
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
    </section>
  );
}

const CSS = `
.managed-people .access-invitations { margin-top: 1rem; }
.access-invitations h2 { font-size: 1.125rem; margin: 0; }
.access-invitations h3 { font-size: 1rem; margin: 1.5rem 0 0; }
.access-invitations__field { max-width: 26rem; }
.access-invitations__reach p { margin: 0; }
.access-invitations__roles { display: grid; gap: .6rem; margin-inline: 0; padding: .75rem 1rem; min-width: 0; border: 1px solid var(--color-border); border-radius: var(--radius-md); }
.access-invitations__roles legend { font-weight: 600; padding: 0 .35rem; }
.access-invitations__roles label { display: flex; align-items: flex-start; gap: .5rem; cursor: pointer; font-weight: 400; }
.access-invitations__roles input { width: auto; margin-top: 4px; flex-shrink: 0; }
.access-invitations__line { display: block; }
.access-invitations__name { display: flex; flex-wrap: wrap; align-items: center; gap: 0 .4rem; }
.access-invitations__tag { display: inline-block; padding: 0 .45rem; border: 1px solid var(--color-border); border-radius: 999px; font-size: .72rem; font-weight: 600; line-height: 1.6; color: var(--color-text-muted); }
.access-invitations__reach ul { margin: .25rem 0 0; padding-inline-start: 1.1rem; overflow-wrap: anywhere; }
.access-invitations__reach .access-invitations__own { margin-top: .5rem; }
.access-invitations__own a { text-decoration: underline; }
.access-invitations__error { color: var(--color-danger); }
.access-invitations__notice { padding: .6rem .85rem; border: 1px solid var(--color-success); border-radius: var(--radius-md); overflow-wrap: anywhere; }
.access-invitations .access-invitations__list { list-style: none; margin: .75rem 0 0; padding: 0; }
.access-invitations__list > li { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: .5rem 1rem; padding: .75rem 0; border-top: 1px solid var(--color-border); }
.access-invitations__list > li:first-child { border-top: 0; padding-top: 0; }
.access-invitations__list > li > div { display: grid; min-width: 0; flex: 1 1 14rem; overflow-wrap: anywhere; }
`;
