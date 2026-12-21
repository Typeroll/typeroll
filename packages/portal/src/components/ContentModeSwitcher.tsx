// Switches an existing (imported) HTML page to blocks.
//
// Whole-page HTML is closed for new pages, so the switch goes one way only:
// nothing switches a page to HTML. Typeroll does not convert HTML into
// blocks: the page starts with no blocks and keeps its HTML, unused, and the
// revision saved first holds it too. Because content disappears from the
// page, the switch always asks in the page first (confirmInPage) and says what
// happens: what is removed, where the copy is, and that the live site keeps
// the old content until the next publication.

import { useRef, useState } from 'react';
import { ArrowLeftRight, AlertTriangle } from 'lucide-react';
import { confirmInPage, type ConfirmationText } from '../lib/confirm-dialog';

interface Props {
  siteId: string;
  pageId: string;
  /** The page has HTML now. Unknown means the question assumes it has. */
  hasHtml?: boolean;
  /** The editor has edits that are not saved; `beforeSwitch` saves them. */
  hasUnsaved?: boolean;
  /** Runs after the person confirms and before the switch; false stops it (for example, a failed save). */
  beforeSwitch?: () => Promise<boolean>;
}

const historyCopy = 'Typeroll saves a copy of the page in History first.';
const oneWay = 'Pages cannot be switched back to HTML mode.';

/** The in-page question before switching an HTML page to blocks. */
export function modeSwitchConfirmation({ hasHtml, hasUnsaved = false, savesFirst = false }: Pick<Props, 'hasHtml' | 'hasUnsaved'> & { savesFirst?: boolean } = {}): ConfirmationText {
  const unsaved = !hasUnsaved ? []
    : savesFirst ? ['Your unsaved edits are saved first, so the copy in History includes them.']
    : ['Edits that are not saved are not in that copy: save them first to keep them.'];
  if (hasHtml === false) return {
    title: 'Switch this page to blocks?',
    body: ['The page has no HTML, so nothing is removed. From now on you build the page with blocks.', ...unsaved, historyCopy, oneWay],
    confirmLabel: 'Switch to blocks',
  };
  return {
    title: 'Stop showing this page’s HTML and switch to blocks?',
    body: [
      'The page starts with no blocks, and its HTML no longer shows on the page. Typeroll does not turn HTML into blocks.',
      ...unsaved,
      `The HTML is not deleted: it stays in the page’s History. ${historyCopy} ${oneWay}`,
      'The live website keeps showing the HTML until the next publication.',
    ],
    confirmLabel: 'Switch to blocks',
    live: true,
  };
}

export default function ContentModeSwitcher({ siteId, pageId, hasHtml, hasUnsaved, beforeSwitch }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);

  async function switchMode() {
    if (!(await confirmInPage(modeSwitchConfirmation({ hasHtml, hasUnsaved, savesFirst: !!beforeSwitch }), button.current))) return;
    setBusy(true);
    setError(null);
    try {
      if (beforeSwitch && !(await beforeSwitch())) throw new Error('The page was not switched: its edits could not be saved. Save them and try again.');
      const res = await fetch(`/api/sites/${siteId}/pages/${pageId}/mode`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ to: 'blocks' }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(j.error ?? `Switch failed (${res.status})`);
      }
      window.location.reload();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div style={shell} className="content-mode-switcher">
      <div style={header}>
        <ArrowLeftRight size={14} aria-hidden="true" />
        <strong style={{ fontSize: '.85rem' }}>Content mode</strong>
      </div>
      <p style={muted}>
        This page uses <strong>HTML</strong> mode, kept from an import. New pages are built with blocks; switch to blocks for the structured editor and the page template.
      </p>
      <div style={warningBox}>
        <AlertTriangle size={14} aria-hidden="true" style={{ flex: 'none' }} />
        <span style={{ fontSize: '.8rem' }}>
          Typeroll does not convert HTML into blocks. Switching starts an empty block page; the HTML stays in the page history. Pages cannot be switched back to HTML mode.
        </span>
      </div>
      <button ref={button} type="button" onClick={switchMode} disabled={busy} style={primaryBtn}>
        {busy ? 'Switching…' : 'Switch to blocks…'}
      </button>
      {error && <p role="alert" style={errorMsg}>{error}</p>}
    </div>
  );
}

const shell: React.CSSProperties = {
  padding: '0.75rem',
  border: '1px solid var(--color-border, #2a2a30)',
  borderRadius: 8,
  marginTop: '0.5rem',
};
const header: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6,
};
const muted: React.CSSProperties = {
  fontSize: '.85rem', color: 'var(--color-text-muted, #a1a1aa)', margin: '0 0 .75rem',
};
const primaryBtn: React.CSSProperties = {
  minHeight: 44, padding: '.4rem .75rem', background: '#6366f1', color: '#fff',
  border: 'none', borderRadius: 6, cursor: 'pointer', fontSize: '.85rem',
};
const warningBox: React.CSSProperties = {
  display: 'flex', alignItems: 'flex-start', gap: 8,
  padding: '.4rem .6rem', marginBottom: 8,
  background: '#3b2410', color: '#fbbf24',
  border: '1px solid #92400e', borderRadius: 6,
};
const errorMsg: React.CSSProperties = {
  marginTop: 8, color: '#f87171', fontSize: '.85rem',
};
