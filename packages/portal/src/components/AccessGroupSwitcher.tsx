import { useEffect, useRef, useState } from 'react';
import { titled, type AccessGroupWords } from '../lib/access-provider/group-words';
import './OrganizationSwitcher.css';

export interface AccessGroupChoice { id: string; name: string }

/** Where choosing a group goes: the portal selects it and opens its dashboard (pages/app/switch.ts). */
export function accessGroupHref(orgId: string, groupId: string): string {
  return `/app/switch?organization_id=${encodeURIComponent(orgId)}&group_id=${encodeURIComponent(groupId)}`;
}

/**
 * The access group a person stands in, between the Organization and the Site, and a menu of their other groups
 * in the Organization. Shown with one group too, so the level is always visible; then there is nothing to open.
 * Each choice is a plain link, so it works before the page's scripts have loaded.
 */
export default function AccessGroupSwitcher({ orgId, groups, currentId, words, translated, translatedPlural }: {
  orgId: string; groups: AccessGroupChoice[]; currentId: string; words: AccessGroupWords;
  /** The level's name in the person's interface language, when the portal has a word for it; else the provider's word. */
  translated?: string;
  /** The same for the menu's heading (the plural). */
  translatedPlural?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const current = groups.find(group => group.id === currentId);
  const label = translated ?? titled(words.singular);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') { setOpen(false); trigger.current?.focus(); }
    }
    function onFocus(event: FocusEvent) {
      if (ref.current && event.target instanceof Node && !ref.current.contains(event.target)) setOpen(false);
    }
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocus);
    ref.current?.querySelector<HTMLElement>('[aria-current="true"]')?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', onFocus);
    };
  }, [open]);

  function moveFocus(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('.organization-switcher__item') ?? [])];
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLElement);
    items[event.key === 'ArrowDown' ? (index + 1) % items.length : (index - 1 + items.length) % items.length]?.focus();
  }

  if (groups.length < 2) {
    return <div className="organization-switcher" data-access-group-switcher>
      <div className="organization-switcher__trigger organization-switcher__trigger--static">
        <span className="organization-switcher__label">{label}</span>
        <span className="organization-switcher__current">
          <span className="organization-switcher__name" data-access-group-current>{current?.name ?? currentId}</span>
        </span>
      </div>
    </div>;
  }

  return <div className="organization-switcher" ref={ref} data-access-group-switcher>
    <button type="button" ref={trigger} className="organization-switcher__trigger" aria-haspopup="true" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <span className="organization-switcher__label">{label}</span>
      <span className="organization-switcher__current">
        <span className="organization-switcher__name" data-access-group-current>{current?.name ?? currentId}</span>
        <svg className="organization-switcher__chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2.5 4.5L6 8l3.5-3.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    </button>
    {open && <div className="organization-switcher__menu" onKeyDown={moveFocus}>
      <div className="organization-switcher__menu-label" id="access-group-switcher-menu-label">{translatedPlural ?? titled(words.plural)}</div>
      <nav aria-labelledby="access-group-switcher-menu-label">
        {groups.map(group => <a
          key={group.id}
          href={accessGroupHref(orgId, group.id)}
          aria-current={group.id === currentId ? 'true' : undefined}
          className={`organization-switcher__item${group.id === currentId ? ' organization-switcher__item--active' : ''}`}
        >
          <span className="organization-switcher__item-name">{group.name}</span>
          {group.id === currentId && <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
            <path d="M3 7.5l2.8 2.8L11 5" stroke="currentColor" strokeWidth="1.75" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </svg>}
        </a>)}
      </nav>
    </div>}
  </div>;
}
