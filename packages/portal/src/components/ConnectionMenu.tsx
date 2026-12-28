import { useEffect, useId, useRef, useState } from 'react';
import { Ellipsis } from 'lucide-react';
import './ConnectionMenu.css';
import { coreT, type Labels } from './publishing-text';

/**
 * The quiet "…" menu of a connected account. Disconnecting is kept here, away from the card's main action,
 * and always asks first, saying what stops working.
 */
export default function ConnectionMenu({ label, consequence, disabled, busy, onDisconnect, items = [], labels }: {
  /** The menu's own words in the person's interface language; English when left out. */
  labels?: Labels;
  /** Provider name, such as GitHub. */
  label: string;
  /** What stops working after a disconnect, as one or two sentences. */
  consequence: string;
  disabled?: boolean; busy?: boolean; onDisconnect: () => void;
  /** Extra menu entries shown before Disconnect. */
  items?: Array<{ label: string; onSelect: () => void }>;
}) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  const t = coreT(labels);
  useEffect(() => {
    if (!open && !confirming) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !root.current?.contains(event.target as Node)) { setOpen(false); setConfirming(false); }
    };
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close); };
  }, [open, confirming]);
  return <div className="connection-menu" ref={root}>
    <button type="button" className="connection-menu__toggle" aria-label={t('core.connection_menu.more_options', { label })} aria-haspopup="menu" aria-expanded={open}
      aria-controls={`${id}-menu`} disabled={disabled} onClick={() => { setOpen(value => !value); setConfirming(false); }}>
      <Ellipsis size={20} aria-hidden="true" />
    </button>
    {open && <div className="connection-menu__popover" role="menu" id={`${id}-menu`}>
      {items.map(item => <button key={item.label} type="button" role="menuitem" onClick={() => { setOpen(false); item.onSelect(); }}>{item.label}</button>)}
      <button type="button" role="menuitem" className="connection-menu__danger" onClick={() => { setOpen(false); setConfirming(true); }}>{t('core.connection_menu.disconnect_item', { label })}</button>
    </div>}
    {confirming && <div className="connection-menu__popover connection-menu__confirm" role="alertdialog" aria-labelledby={`${id}-title`} aria-describedby={`${id}-text`}>
      <p id={`${id}-title`}><strong>{t('core.connection_menu.disconnect_question', { label })}</strong></p>
      <p id={`${id}-text`}>{consequence}</p>
      <div className="connection-menu__buttons">
        <button type="button" className="btn connection-menu__disconnect" disabled={disabled || busy} onClick={() => { setConfirming(false); onDisconnect(); }}>{busy ? t('core.connection_menu.disconnecting') : t('core.connection_menu.disconnect')}</button>
        <button type="button" className="btn btn--secondary" onClick={() => setConfirming(false)}>{t('core.common.cancel')}</button>
      </div>
    </div>}
  </div>;
}
