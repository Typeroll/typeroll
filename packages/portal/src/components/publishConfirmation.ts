/**
 * The in-page confirmation before a publication starts. Every Publish control
 * (the Publish menu, the Overview's deploy button and the notice after a
 * save) asks through here, so the question always names where the site is
 * published and what happens, instead of a browser confirm() that iPad and
 * iPhone show as a bare alert.
 *
 * Plain DOM, so it works from any island: a modal <dialog> with a heading,
 * the explanation, Cancel and the confirming button (44 px tall on touch).
 * Escape, Cancel and a tap on the backdrop answer no. Focus returns to the
 * control that opened it.
 */
import type { PublicationTargetsView } from './liveDomainConfirmation';

export interface ConfirmationText {
  title: string;
  /** Paragraphs, in order. */
  body: string[];
  /** Shown as a list after the paragraphs (addresses, unsaved items). */
  items?: string[];
  confirmLabel: string;
  cancelLabel?: string;
  /** A live website: Cancel takes the first focus. */
  live?: boolean;
}

const hostOf = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');

/** What a publication of the saved site does, for its targets as the publishing check reported them. */
export function publicationConfirmation(publication: PublicationTargetsView | null | undefined): ConfirmationText {
  const keepWorking = 'Typeroll builds the site from its saved content, which takes a few minutes. You can keep working meanwhile; edits that are not saved are not included.';
  if (publication?.production && publication.live_domains.length) {
    const live = publication.live_domains.map(hostOf);
    const others = publication.targets.filter(target => !publication.live_domains.includes(target)).map(hostOf);
    return {
      title: `Publish to your live website ${live.join(', ')}?`,
      body: [
        `Visitors of ${live.join(' and ')} see the saved content as soon as the publication finishes.${others.length ? ` It also updates ${others.join(' and ')}.` : ''}`,
        keepWorking,
      ],
      confirmLabel: `Publish to ${live[0]}`,
      live: true,
    };
  }
  const address = publication?.targets[0] ? hostOf(publication.targets[0]) : null;
  if (address && /^preview-site-[a-f0-9]{16}\./.test(address)) {
    return {
      title: 'Build the static preview?',
      body: [
        `${address} will show this saved version. This build replaces the previous static preview at the same address.`,
        keepWorking,
      ],
      confirmLabel: 'Build static preview',
    };
  }
  return {
    title: 'Publish the site?',
    body: [
      address
        ? `The site is published at its test address ${address}. This is not a live website yet: only people who have the address see it.`
        : 'The site is published with its saved content.',
      keepWorking,
    ],
    confirmLabel: 'Publish',
  };
}

/** The question when the server reports edits that are not saved. */
export function unsavedConfirmation(unsaved: Array<{ kind: string; id: string }>): ConfirmationText {
  return {
    title: 'Publish without your unsaved edits?',
    body: ['These edits are not saved, so this publication leaves them out. They stay where they are; save them and publish again to include them.'],
    items: unsaved.map(target => `${target.kind}: ${target.id}`),
    confirmLabel: 'Publish saved content',
  };
}

const STYLE_ID = 'tr-confirm-css';
// margin:auto centres the modal: the portal's reset (`* { margin: 0 }`) removes the UA default.
const CSS = `
.tr-confirm{border:0;padding:0;margin:auto;border-radius:var(--radius-lg,12px);width:min(30rem,calc(100vw - 2rem));max-height:calc(100dvh - 2rem);overflow:auto;
  background:var(--color-surface,#fff);color:var(--color-text,#1c1917);box-shadow:0 24px 64px rgb(0 0 0/.25);overflow-wrap:anywhere}
.tr-confirm__box{padding:1.25rem}
.tr-confirm::backdrop{background:rgb(24 24 27/.45)}
.tr-confirm h2{font-size:1.125rem;line-height:1.35;margin:0 0 .75rem}
.tr-confirm h2:focus{outline:none}
.tr-confirm p{margin:0 0 .75rem}
.tr-confirm ul{margin:0 0 .75rem;padding-inline-start:1.25rem}
.tr-confirm__actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:.5rem;margin-top:1rem}
.tr-confirm__actions .btn{justify-content:center}
@media (pointer:coarse){.tr-confirm__actions .btn{min-height:44px}}
@media (max-width:480px){.tr-confirm__actions{flex-direction:column-reverse}.tr-confirm__actions .btn{width:100%;min-height:44px}}
`;

let sequence = 0;

/**
 * Ask in the page. Resolves true only when the person confirms. Focus returns
 * to `returnFocus` (the control that asked), else to what had it before: the
 * control may have lost focus while it was disabled for a check.
 */
export function confirmInPage(text: ConfirmationText, returnFocus?: HTMLElement | null): Promise<boolean> {
  if (typeof document === 'undefined') return Promise.resolve(false);
  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement('style');
    style.id = STYLE_ID; style.textContent = CSS;
    document.head.append(style);
  }
  const id = `tr-confirm-${++sequence}`;
  const dialog = document.createElement('dialog');
  dialog.className = 'tr-confirm';
  dialog.setAttribute('aria-labelledby', `${id}-title`);
  dialog.setAttribute('aria-describedby', `${id}-body`);
  dialog.dataset.publishConfirmation = '';
  const title = document.createElement('h2');
  title.id = `${id}-title`; title.textContent = text.title; title.tabIndex = -1;
  const body = document.createElement('div');
  body.id = `${id}-body`;
  for (const paragraph of text.body) { const p = document.createElement('p'); p.textContent = paragraph; body.append(p); }
  if (text.items?.length) {
    const list = document.createElement('ul');
    for (const entry of text.items) { const li = document.createElement('li'); li.textContent = entry; list.append(li); }
    body.append(list);
  }
  const actions = document.createElement('div');
  actions.className = 'tr-confirm__actions';
  const cancel = document.createElement('button');
  cancel.type = 'button'; cancel.className = 'btn btn--secondary'; cancel.textContent = text.cancelLabel ?? 'Cancel';
  const accept = document.createElement('button');
  accept.type = 'button'; accept.className = 'btn'; accept.textContent = text.confirmLabel;
  actions.append(cancel, accept);
  // The box carries the padding, so a click on the dialog element itself is a click on its backdrop.
  const box = document.createElement('div');
  box.className = 'tr-confirm__box';
  box.append(title, body, actions);
  dialog.append(box);

  const opener = returnFocus ?? document.activeElement as HTMLElement | null;
  return new Promise<boolean>(resolve => {
    let done = false;
    const settle = (value: boolean) => {
      if (done) return;
      done = true;
      if (dialog.open && typeof dialog.close === 'function') dialog.close();
      dialog.remove();
      if (opener?.isConnected) opener.focus?.();
      resolve(value);
      // The control may be disabled (busy) or re-rendered by the answer: try
      // again once React has updated, and never leave focus on the page body.
      setTimeout(() => {
        if (document.activeElement && document.activeElement !== document.body) return;
        if (opener?.isConnected && !(opener as HTMLButtonElement).disabled) { opener.focus?.(); return; }
        const main = document.querySelector<HTMLElement>('main') ?? document.body;
        if (main !== document.body && !main.hasAttribute('tabindex')) main.tabIndex = -1;
        main.focus?.();
      }, 0);
    };
    cancel.addEventListener('click', () => settle(false));
    accept.addEventListener('click', () => settle(true));
    dialog.addEventListener('cancel', event => { event.preventDefault(); settle(false); });
    // A tap outside the box lands on the dialog element itself: its backdrop.
    dialog.addEventListener('click', event => { if (event.target === dialog) settle(false); });
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') {
      try { dialog.showModal(); } catch { dialog.setAttribute('open', ''); }
    } else dialog.setAttribute('open', '');
    (text.live ? cancel : accept).focus();
  });
}
