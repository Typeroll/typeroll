import { useEffect, useRef, useState } from 'react';
import type { OrganizationChoice } from '../lib/organization-session';
import './OrganizationSwitcher.css';
import { clientTranslator, type Labels } from '../i18n/client';
import english from '../i18n/catalogs/en/core.json' with { type: 'json' };

// Shown once on the page the switch lands on, so the change never goes unnoticed.
const SWITCHED_KEY = 'typeroll:organization-switched';

/**
 * The active organization and a menu of the others. Unlike a native select,
 * nothing changes until a person picks an organization in the open menu:
 * arrow keys on a closed control, or a stray scroll, cannot switch it.
 */
export default function OrganizationSwitcher({ organizations, currentOrgId, managed = false, label = 'Organization', text }: {
  /** The level's name in the person's interface language; English when left out. */
  label?: string;
  /** The other words of the switcher (`core.switcher.org.`, `nav.join_organization`); English when left out. */
  text?: Labels;
  /** An external access provider decides access: Organizations are not created here. */
  managed?: boolean;
  organizations: OrganizationChoice[]; currentOrgId?: string;
}) {
  const t = clientTranslator<keyof typeof english>(english, text);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [error, setError] = useState('');
  const [switched, setSwitched] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const current = organizations.find((org) => org.id === currentOrgId);
  const currentName = current?.name ?? currentOrgId ?? t('core.switcher.org.choose');
  // A session's organization missing from the membership list is still shown, as the active choice.
  const choices: Array<Pick<OrganizationChoice, 'id' | 'name'>> = current || !currentOrgId ? organizations : [{ id: currentOrgId, name: currentOrgId }, ...organizations];

  useEffect(() => {
    setHydrated(true);
    try {
      const name = sessionStorage.getItem(SWITCHED_KEY);
      if (name) {
        sessionStorage.removeItem(SWITCHED_KEY);
        if (name === current?.name) setSwitched(name);
      }
    } catch { /* Storage can be unavailable; the switch itself worked. */ }
  }, []);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') { setOpen(false); trigger.current?.focus(); }
    }
    // Tabbing out closes the menu too, so it never covers what has focus.
    function onFocus(event: FocusEvent) {
      if (ref.current && event.target instanceof Node && !ref.current.contains(event.target)) setOpen(false);
    }
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocus);
    // Start keyboard users on the active organization.
    ref.current?.querySelector<HTMLButtonElement>('[role="option"][aria-selected="true"]')?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', onFocus);
    };
  }, [open]);

  function moveFocus(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role="option"], .organization-switcher__add') ?? [])];
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'ArrowDown' ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
    items[next]?.focus();
  }

  async function switchTo(org: Pick<OrganizationChoice, 'id' | 'name'>) {
    if (org.id === currentOrgId) { setOpen(false); return; }
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/orgs/switch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orgId: org.id }),
      });
      if (!response.ok) throw new Error(t('core.switcher.org.switch_failed_reload'));
      try { sessionStorage.setItem(SWITCHED_KEY, org.name); } catch { /* See above. */ }
      window.location.href = '/app';
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('core.switcher.org.switch_failed'));
      setBusy(false);
      setOpen(false);
      // The focused option is gone with the menu; return focus to the button once it is enabled again.
      window.setTimeout(() => trigger.current?.focus(), 0);
    }
  }

  return <div className="organization-switcher" ref={ref}>
    <button
      type="button"
      ref={trigger}
      className="organization-switcher__trigger"
      aria-haspopup="listbox"
      aria-expanded={open}
      disabled={busy || !hydrated}
      onClick={() => setOpen((value) => !value)}
    >
      <span className="organization-switcher__label">{label}</span>
      <span className="organization-switcher__current">
        <span className="organization-switcher__name">{busy ? t('core.switcher.org.switching') : currentName}</span>
        <svg className="organization-switcher__chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2.5 4.5L6 8l3.5-3.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    </button>
    {open && <div className="organization-switcher__menu" onKeyDown={moveFocus}>
      <div className="organization-switcher__menu-label" id="organization-switcher-menu-label">{t('core.switcher.org.organizations')}</div>
      <div role="listbox" aria-labelledby="organization-switcher-menu-label">
        {choices.map((org) => <button
          key={org.id}
          type="button"
          role="option"
          aria-selected={org.id === currentOrgId}
          className={`organization-switcher__item${org.id === currentOrgId ? ' organization-switcher__item--active' : ''}`}
          onClick={() => void switchTo(org)}
        >
          <span className="organization-switcher__item-name">{org.name}</span>
          {org.id === currentOrgId && <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
            <path d="M3 7.5l2.8 2.8L11 5" stroke="currentColor" strokeWidth="1.75" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </svg>}
        </button>)}
      </div>
      <a href="/onboarding?add=1" className="organization-switcher__add">
        <span className="organization-switcher__add-icon" aria-hidden="true">+</span>
        {managed ? t('nav.join_organization') : t('core.switcher.org.create_or_join')}
      </a>
    </div>}
    {switched && <p role="status" className="organization-switcher__notice">{t('core.switcher.org.switched', { name: switched })}</p>}
    {error && <p role="alert" className="organization-switcher__error">{error}</p>}
  </div>;
}
