// Two-way switcher between HTML and Blocks mode for a single page.
//
// Typeroll converts neither way. Blocks → HTML removes the block tree (the
// route has no block-to-HTML serializer); HTML → blocks starts with no blocks
// and keeps the HTML on the page, unused, so switching back brings it back.
// Both directions save a revision first. Because content can disappear from
// the page, the switch always asks in the page first (confirmInPage) and says
// what happens: what is removed, where the copy is, and that the live site
// keeps the old content until the next publication.
//
// Lives in its own component so both editors can mount it without
// duplicating the API call + confirmation logic.

import { useRef, useState } from 'react';
import { ArrowLeftRight, AlertTriangle } from 'lucide-react';
import { confirmInPage, type ConfirmationText } from './publishConfirmation';

interface Props {
  siteId: string;
  pageId: string;
  currentMode: 'html' | 'blocks';
  /** Blocks on the page now (Blocks mode). Unknown means the question assumes there are some. */
  blockCount?: number;
  /** The page has HTML now (HTML mode). Unknown means the question assumes it has. */
  hasHtml?: boolean;
  /** The editor has edits that are not saved; `beforeSwitch` saves them. */
  hasUnsaved?: boolean;
  /** Runs after the person confirms and before the switch; false stops it (for example, a failed save). */
  beforeSwitch?: () => Promise<boolean>;
}

const historyCopy = 'Typeroll saves a copy of the page in History first.';
const liveKeeps = (what: string) => `The live website keeps showing ${what} until the next publication.`;

/** The in-page question before switching a page's content mode. */
export function modeSwitchConfirmation(to: 'html' | 'blocks', { blockCount, hasHtml, hasUnsaved = false, savesFirst = false }: Pick<Props, 'blockCount' | 'hasHtml' | 'hasUnsaved'> & { savesFirst?: boolean } = {}): ConfirmationText {
  const unsaved = !hasUnsaved ? []
    : savesFirst ? ['Your unsaved edits are saved first, so the copy in History includes them.']
    : ['Edits that are not saved are not in that copy: save them first to keep them.'];
  if (to === 'html') {
    if (blockCount === 0) return {
      title: 'Switch this page to HTML mode?',
      body: ['The page has no blocks, so nothing is removed. From now on you write the page body as HTML.', ...unsaved, historyCopy],
      confirmLabel: 'Switch to HTML mode',
    };
    const blocks = blockCount === undefined ? 'The page’s blocks are' : `The page’s ${blockCount} ${blockCount === 1 ? 'block is' : 'blocks are'}`;
    return {
      title: 'Remove the blocks and switch to HTML mode?',
      body: [
        `${blocks} removed from the page. Typeroll does not turn blocks into HTML: you write the page body as HTML yourself.`,
        ...unsaved,
        `${historyCopy} To get the blocks back, restore that copy from the History tab.`,
        liveKeeps('the blocks'),
      ],
      confirmLabel: 'Remove blocks and switch',
      live: true,
    };
  }
  if (hasHtml === false) return {
    title: 'Switch this page to blocks?',
    body: ['The page has no HTML, so nothing is removed. From now on you build the page with blocks.', ...unsaved, historyCopy],
    confirmLabel: 'Switch to blocks',
  };
  return {
    title: 'Stop showing this page’s HTML and switch to blocks?',
    body: [
      'The page starts with no blocks, and its HTML no longer shows on the page. Typeroll does not turn HTML into blocks.',
      ...unsaved,
      `The HTML is not deleted: it stays with the page, and switching back to HTML mode brings it back. ${historyCopy}`,
      liveKeeps('the HTML'),
    ],
    confirmLabel: 'Switch to blocks',
    live: true,
  };
}

export default function ContentModeSwitcher({ siteId, pageId, currentMode, blockCount, hasHtml, hasUnsaved, beforeSwitch }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const to = currentMode === 'html' ? 'blocks' : 'html';

  async function switchMode() {
    if (!(await confirmInPage(modeSwitchConfirmation(to, { blockCount, hasHtml, hasUnsaved, savesFirst: !!beforeSwitch }), button.current))) return;
    setBusy(true);
    setError(null);
    try {
      if (beforeSwitch && !(await beforeSwitch())) throw new Error('The page was not switched: its edits could not be saved. Save them and try again.');
      const res = await fetch(`/api/sites/${siteId}/pages/${pageId}/mode`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ to }),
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
        This page uses <strong>{currentMode === 'blocks' ? 'Blocks' : 'HTML'}</strong> mode.
        {currentMode === 'blocks'
          ? ' Block mode is the default — you edit in a structured tree view.'
          : ' HTML mode lets you write raw markup. Switch to blocks for a structured editor.'}
      </p>
      <div style={warningBox}>
        <AlertTriangle size={14} aria-hidden="true" style={{ flex: 'none' }} />
        <span style={{ fontSize: '.8rem' }}>
          {currentMode === 'html'
            ? 'Typeroll does not convert HTML into blocks. Switching starts an empty block page; the HTML stays in the page history and comes back if you switch back.'
            : 'Typeroll does not convert blocks into HTML. Switching removes the blocks from the page; a copy stays in the page history.'}
        </span>
      </div>
      <button ref={button} type="button" onClick={switchMode} disabled={busy} style={currentMode === 'html' ? primaryBtn : dangerBtn}>
        {busy ? 'Switching…' : currentMode === 'html' ? 'Switch to blocks…' : 'Switch to HTML mode…'}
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
const dangerBtn: React.CSSProperties = {
  minHeight: 44, padding: '.4rem .75rem', background: 'transparent', color: '#f87171',
  border: '1px solid #ef4444', borderRadius: 6, cursor: 'pointer', fontSize: '.85rem',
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
