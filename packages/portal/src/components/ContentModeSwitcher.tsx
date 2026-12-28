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
import { englishContent, useContentT, type ContentT } from './content-i18n';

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


/** The in-page question before switching an HTML page to blocks. */
export function modeSwitchConfirmation({ hasHtml, hasUnsaved = false, savesFirst = false }: Pick<Props, 'hasHtml' | 'hasUnsaved'> & { savesFirst?: boolean } = {}, t: ContentT = englishContent): ConfirmationText {
  const historyCopy = t('content.editor.mode.history_copy'), oneWay = t('content.editor.mode.one_way');
  const unsaved = !hasUnsaved ? []
    : savesFirst ? [t('content.editor.mode.unsaved_saved_first')]
    : [t('content.editor.mode.unsaved_not_in_copy')];
  if (hasHtml === false) return {
    title: t('content.editor.mode.no_html_title'),
    body: [t('content.editor.mode.no_html_body'), ...unsaved, historyCopy, oneWay],
    confirmLabel: t('content.editor.mode.confirm'),
    cancelLabel: t('content.common.cancel'),
  };
  return {
    title: t('content.editor.mode.html_title'),
    body: [
      t('content.editor.mode.html_body_start'),
      ...unsaved,
      `${t('content.editor.mode.html_body_kept')} ${historyCopy} ${oneWay}`,
      t('content.editor.mode.html_body_live'),
    ],
    confirmLabel: t('content.editor.mode.confirm'),
    cancelLabel: t('content.common.cancel'),
    live: true,
  };
}

export default function ContentModeSwitcher({ siteId, pageId, hasHtml, hasUnsaved, beforeSwitch }: Props) {
  const t = useContentT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);

  async function switchMode() {
    if (!(await confirmInPage(modeSwitchConfirmation({ hasHtml, hasUnsaved, savesFirst: !!beforeSwitch }, t), button.current))) return;
    setBusy(true);
    setError(null);
    try {
      if (beforeSwitch && !(await beforeSwitch())) throw new Error(t('content.editor.mode.not_switched'));
      const res = await fetch(`/api/sites/${siteId}/pages/${pageId}/mode`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ to: 'blocks' }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(j.error ?? t('content.editor.mode.switch_failed', { status: res.status }));
      }
      window.location.reload();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const intro = t('content.editor.mode.intro', { html: '\u0001' }).split('\u0001');
  return (
    <div style={shell} className="content-mode-switcher">
      <div style={header}>
        <ArrowLeftRight size={14} aria-hidden="true" />
        <strong style={{ fontSize: '.85rem' }}>{t('content.editor.mode.heading')}</strong>
      </div>
      <p style={muted}>
        {intro[0]}<strong>HTML</strong>{intro[1]}
      </p>
      <div style={warningBox}>
        <AlertTriangle size={14} aria-hidden="true" style={{ flex: 'none' }} />
        <span style={{ fontSize: '.8rem' }}>
          {t('content.editor.mode.warning')}
        </span>
      </div>
      <button ref={button} type="button" onClick={switchMode} disabled={busy} style={primaryBtn}>
        {t(busy ? 'content.editor.mode.switching' : 'content.editor.mode.switch')}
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
