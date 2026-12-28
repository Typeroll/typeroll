/**
 * The portal's one confirmation: a question in the page instead of a browser
 * confirm() or prompt(), which iPad and iPhone show as a bare alert and
 * sandboxed frames answer with no at once.
 *
 * A dialog confirms one exact effect: a title, the explanation, Cancel and a
 * button that names the action. It may carry one piece of evidence, either a
 * text field (a reason, a typed name) or a checkbox about the same effect.
 * Anything with more to fill in is a page or a form in the page.
 *
 * Plain DOM, so it works from any island, page script or app admin: a modal
 * <dialog> whose buttons are 44 px tall on touch. Escape, Cancel and a tap on
 * the backdrop answer no. Focus returns to the control that opened it.
 *
 * The dialog's own two texts (Cancel, and that a required field is empty)
 * follow the page's language (`<html lang>`, the person's interface language
 * in the portal). The caller writes everything else, and may name its own
 * `cancelLabel`.
 */

export interface ConfirmationText {
  title: string;
  /** Paragraphs, in order. */
  body: string[];
  /** Shown as a list after the paragraphs (addresses, unsaved items). */
  items?: string[];
  /** Names the action: "Delete branch", not "OK". */
  confirmLabel: string;
  cancelLabel?: string;
  /** Changes what visitors of a live website see: Cancel takes the first focus. */
  live?: boolean;
  /** Deletes, revokes or stops something: the button is red and Cancel takes the first focus. */
  danger?: boolean;
}

export interface ConfirmationField {
  label: string;
  required?: boolean;
  maxLength?: number;
  /** What the field holds when the dialog opens. */
  value?: string;
  help?: string;
}

export interface ConfirmationQuestion extends ConfirmationText {
  /** One text field: the evidence for this effect. */
  field?: ConfirmationField;
  /** One yes/no choice about the same effect. Off unless `checked`. */
  checkbox?: { label: string; checked?: boolean };
}

export interface ConfirmationAnswer {
  /** The field's text, trimmed. Empty without a field. */
  text: string;
  checked: boolean;
}

/** Title and text of a confirmation that deletes, revokes or stops something. */
export const dangerConfirmation = (title: string, body: string | string[], confirmLabel: string): ConfirmationText =>
  ({ title, body: typeof body === 'string' ? [body] : body, confirmLabel, danger: true });

/** The question when a page with unsaved changes is about to be left. */
export const LEAVE_WITHOUT_SAVING: ConfirmationText = {
  title: 'Leave without saving your changes?',
  body: ['The changes you made on this page are lost.'],
  confirmLabel: 'Leave without saving',
  cancelLabel: 'Stay on this page',
  danger: true,
};

/**
 * The same question in the other interface languages: `core.common.leave.*` of the portal's catalogs, which a
 * test keeps the same. Plain-DOM callers that no page hands a translator ask with leaveWithoutSaving().
 */
export const LEAVE_WORDS: Readonly<Record<string, { title: string; body: string; confirm: string; stay: string }>> = {
  en: { title: LEAVE_WITHOUT_SAVING.title, body: 'The changes you made on this page are lost.', confirm: 'Leave without saving', stay: 'Stay on this page' },
  sv: { title: 'Lämna utan att spara dina ändringar?', body: 'Ändringarna du har gjort på den här sidan går förlorade.', confirm: 'Lämna utan att spara', stay: 'Stanna kvar på sidan' },
  es: { title: '¿Salir sin guardar los cambios?', body: 'Los cambios que ha hecho en esta página se perderán.', confirm: 'Salir sin guardar', stay: 'Permanecer en esta página' },
  de: { title: 'Ohne Speichern der Änderungen verlassen?', body: 'Die Änderungen, die Sie auf dieser Seite vorgenommen haben, gehen verloren.', confirm: 'Ohne Speichern verlassen', stay: 'Auf dieser Seite bleiben' },
  fr: { title: 'Quitter sans enregistrer vos modifications ?', body: 'Les modifications apportées à cette page seront perdues.', confirm: 'Quitter sans enregistrer', stay: 'Rester sur cette page' },
  nl: { title: 'Weggaan zonder je wijzigingen op te slaan?', body: 'De wijzigingen die je op deze pagina hebt aangebracht, gaan verloren.', confirm: 'Weggaan zonder opslaan', stay: 'Op deze pagina blijven' },
};

/** LEAVE_WITHOUT_SAVING in the page's language (`<html lang>`); English for a page that names none. */
export function leaveWithoutSaving(): ConfirmationText {
  const language = pageLanguage();
  const words = Object.hasOwn(LEAVE_WORDS, language) ? LEAVE_WORDS[language]! : LEAVE_WORDS.en!;
  return language === 'en' || words === LEAVE_WORDS.en ? LEAVE_WITHOUT_SAVING : { title: words.title, body: [words.body], confirmLabel: words.confirm, cancelLabel: words.stay, danger: true };
}

const pageLanguage = (): string => (typeof document === 'undefined' ? '' : document.documentElement?.lang ?? '').toLowerCase().split('-')[0] ?? '';

/**
 * The dialog's own words per interface language: `core.common.cancel` and `core.common.field_required` of the
 * portal's catalogs, which a test keeps the same. They are here so the dialog stays plain DOM without a catalog.
 */
export const CONFIRM_WORDS: Readonly<Record<string, { cancel: string; required: string }>> = {
  en: { cancel: 'Cancel', required: '{label} is required.' },
  sv: { cancel: 'Avbryt', required: '{label} måste fyllas i.' },
  es: { cancel: 'Cancelar', required: '{label} es obligatorio.' },
  de: { cancel: 'Abbrechen', required: '{label} ist erforderlich.' },
  fr: { cancel: 'Annuler', required: '{label} est obligatoire.' },
  nl: { cancel: 'Annuleren', required: '{label} is verplicht.' },
};

/** The words for the page's language; English for a page that names none, or one the portal does not offer. */
function pageWords(): { cancel: string; required: string } {
  const language = (typeof document === 'undefined' ? '' : document.documentElement.lang).toLowerCase().split('-')[0] ?? '';
  return (Object.hasOwn(CONFIRM_WORDS, language) ? CONFIRM_WORDS[language] : undefined) ?? CONFIRM_WORDS.en!;
}

const STYLE_ID = 'tr-confirm-css';
// margin:auto centres the modal: the portal's reset (`* { margin: 0 }`) removes the UA default.
// The text scrolls and the buttons stay in view, also above a phone's open keyboard.
const CSS = `
.tr-confirm{border:0;padding:0;margin:auto;border-radius:var(--radius-lg,12px);width:min(30rem,calc(100vw - 2rem));max-width:none;max-height:calc(100dvh - 2rem);overflow:hidden;
  background:var(--color-surface,#fff);color:var(--color-text,#1c1917);box-shadow:0 24px 64px rgb(0 0 0/.25);overflow-wrap:anywhere;font-size:1rem;text-align:start}
.tr-confirm__box{display:flex;flex-direction:column;max-height:calc(100dvh - 2rem)}
.tr-confirm__text{overflow:auto;padding:1.25rem 1.25rem .25rem}
.tr-confirm::backdrop{background:rgb(24 24 27/.45)}
.tr-confirm h2{font-size:1.125rem;line-height:1.35;margin:0 0 .75rem}
.tr-confirm p{margin:0 0 .75rem}
.tr-confirm ul{margin:0 0 .75rem;padding-inline-start:1.25rem}
.tr-confirm__field{display:grid;gap:.35rem;margin:0 0 .75rem}
.tr-confirm__field label{font-weight:600;font-size:.875rem}
.tr-confirm__field input{box-sizing:border-box;width:100%;min-height:44px;padding:.5rem .75rem;font:inherit;color:inherit;background:var(--color-surface,#fff);border:1px solid var(--color-border,#d6d3d1);border-radius:var(--radius-md,8px)}
.tr-confirm__field input[aria-invalid="true"]{border-color:var(--color-danger,#dc2626);box-shadow:0 0 0 1px var(--color-danger,#dc2626)}
.tr-confirm__field p{margin:0;font-size:.875rem;color:var(--color-text-muted,#57534e)}
.tr-confirm__field p.tr-confirm__error{color:var(--color-danger,#dc2626)}
.tr-confirm__check{display:flex;align-items:center;gap:.6rem;min-height:44px;margin:0 0 .75rem;cursor:pointer}
.tr-confirm__check input{flex:none;width:1.25rem;height:1.25rem;margin:0}
.tr-confirm__actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:.5rem;padding:1rem 1.25rem 1.25rem}
.tr-confirm__actions .btn{justify-content:center}
@media (pointer:coarse){.tr-confirm__actions .btn{min-height:44px}}
@media (max-width:480px){.tr-confirm__actions{flex-direction:column-reverse;padding-top:.75rem}.tr-confirm__actions .btn{width:100%;min-height:44px}}
`;

let sequence = 0;

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

/** What had focus, or the control just clicked: Safari does not focus a button on click. */
function askingControl(): HTMLElement | null {
  const active = document.activeElement as HTMLElement | null;
  if (active && active !== document.body) return active;
  const target = typeof window.event?.target === 'object' ? window.event?.target : null;
  return target instanceof Element ? target.closest<HTMLElement>('button, a[href], input, select, [tabindex]') : null;
}

/**
 * Ask in the page. Resolves the answer when the person confirms, else null.
 * Focus returns to `returnFocus` (the control that asked), else to what had
 * it before: the control may have lost focus while it was disabled for a check.
 */
export function askInPage(question: ConfirmationQuestion, returnFocus?: HTMLElement | null): Promise<ConfirmationAnswer | null> {
  if (typeof document === 'undefined') return Promise.resolve(null);
  if (!document.getElementById(STYLE_ID)) {
    const style = make('style');
    style.id = STYLE_ID; style.textContent = CSS;
    document.head.append(style);
  }
  const words = pageWords();
  const id = `tr-confirm-${++sequence}`;
  const dialog = make('dialog', 'tr-confirm');
  dialog.setAttribute('aria-labelledby', `${id}-title`);
  dialog.setAttribute('aria-describedby', `${id}-body`);
  dialog.dataset.confirmation = '';
  if (question.danger) dialog.dataset.danger = '';
  const title = make('h2', '', question.title);
  title.id = `${id}-title`;
  const body = make('div');
  body.id = `${id}-body`;
  for (const paragraph of question.body) body.append(make('p', '', paragraph));
  if (question.items?.length) {
    const list = make('ul');
    for (const entry of question.items) list.append(make('li', '', entry));
    body.append(list);
  }
  const text = make('div', 'tr-confirm__text');
  text.append(title, body);

  const { field, checkbox } = question;
  let input: HTMLInputElement | null = null;
  let error: HTMLElement | null = null;
  if (field) {
    const wrap = make('div', 'tr-confirm__field');
    const label = make('label', '', field.label);
    input = make('input');
    input.type = 'text'; input.id = `${id}-field`; input.value = field.value ?? ''; input.autocomplete = 'off';
    if (field.maxLength) input.maxLength = field.maxLength;
    if (field.required) input.setAttribute('aria-required', 'true');
    label.htmlFor = input.id;
    wrap.append(label, input);
    const described: string[] = [];
    if (field.help) { const help = make('p', '', field.help); help.id = `${id}-help`; described.push(help.id); wrap.append(help); }
    error = make('p', 'tr-confirm__error');
    error.id = `${id}-error`; error.hidden = true; error.setAttribute('role', 'alert');
    described.push(error.id);
    input.setAttribute('aria-describedby', described.join(' '));
    wrap.append(error);
    text.append(wrap);
  }
  let check: HTMLInputElement | null = null;
  if (checkbox) {
    const label = make('label', 'tr-confirm__check');
    check = make('input');
    check.type = 'checkbox'; check.checked = checkbox.checked === true;
    label.append(check, make('span', '', checkbox.label));
    text.append(label);
  }

  const actions = make('div', 'tr-confirm__actions');
  const cancel = make('button', 'btn btn--secondary', question.cancelLabel ?? words.cancel);
  cancel.type = 'button';
  const accept = make('button', question.danger ? 'btn btn--danger' : 'btn', question.confirmLabel);
  accept.type = 'button';
  actions.append(cancel, accept);
  // The box fills the dialog, so a click on the dialog element itself is a click on its backdrop.
  const box = make('div', 'tr-confirm__box');
  box.append(text, actions);
  dialog.append(box);

  const opener = returnFocus ?? askingControl();
  return new Promise<ConfirmationAnswer | null>(resolve => {
    let done = false;
    const settle = (answer: ConfirmationAnswer | null) => {
      if (done) return;
      done = true;
      if (dialog.open && typeof dialog.close === 'function') dialog.close();
      dialog.remove();
      if (opener?.isConnected) opener.focus?.();
      resolve(answer);
      // The control may be disabled (busy) or re-rendered by the answer: try
      // again once React has updated, and never leave focus on the page body.
      setTimeout(() => {
        // Nothing to do when focus has a place, or another question has opened.
        if (document.activeElement && document.activeElement !== document.body) return;
        if (opener?.isConnected && !(opener as HTMLButtonElement).disabled) { opener.focus?.(); return; }
        const main = document.querySelector<HTMLElement>('main') ?? document.body;
        if (main !== document.body && !main.hasAttribute('tabindex')) main.tabIndex = -1;
        main.focus?.({ preventScroll: true });
      }, 0);
    };
    const submit = () => {
      const value = input?.value.trim() ?? '';
      if (field?.required && !value) {
        error!.textContent = words.required.replace('{label}', () => field.label);
        error!.hidden = false;
        input!.setAttribute('aria-invalid', 'true');
        input!.focus();
        return;
      }
      settle({ text: value, checked: check?.checked === true });
    };
    cancel.addEventListener('click', () => settle(null));
    accept.addEventListener('click', submit);
    input?.addEventListener('input', () => { error!.hidden = true; input!.removeAttribute('aria-invalid'); });
    dialog.addEventListener('keydown', event => {
      // The page's own shortcuts (Escape closes a menu, Delete removes a block) do not run behind the question.
      event.stopPropagation();
      if (event.key === 'Enter' && event.target === input && !event.isComposing) { event.preventDefault(); submit(); }
    });
    dialog.addEventListener('cancel', event => { event.preventDefault(); settle(null); });
    // A browser may close a modal without a cancelable event (Escape pressed twice).
    dialog.addEventListener('close', () => settle(null));
    // A tap outside the box lands on the dialog element itself: its backdrop. It never throws typed text away.
    dialog.addEventListener('click', event => { if (event.target === dialog && (input?.value ?? '') === (field?.value ?? '')) settle(null); });
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') {
      try { dialog.showModal(); } catch { dialog.setAttribute('open', ''); }
    } else dialog.setAttribute('open', '');
    (question.danger || question.live ? cancel : input ?? accept).focus();
  });
}

/** Ask a yes/no question in the page. Resolves true only when the person confirms. */
export async function confirmInPage(text: ConfirmationText, returnFocus?: HTMLElement | null): Promise<boolean> {
  return await askInPage(text, returnFocus) !== null;
}
