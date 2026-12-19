// The portal's in-page confirmation (lib/confirm-dialog.ts) in component tests.

/** The open question, or null. */
export const openQuestion = (): HTMLDialogElement | null => document.querySelector<HTMLDialogElement>('dialog[data-confirmation]');

/** Answer the open question: Cancel, or the button that names the action. Fails when nothing is asked. */
export function answerQuestion(yes: boolean, evidence: { text?: string; checked?: boolean } = {}): void {
  const dialog = openQuestion();
  if (!dialog) throw new Error('No confirmation is open.');
  if (evidence.text !== undefined) dialog.querySelector<HTMLInputElement>('input[type="text"]')!.value = evidence.text;
  if (evidence.checked !== undefined) dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked = evidence.checked;
  const [cancel, accept] = dialog.querySelectorAll('button');
  (yes ? accept! : cancel!).click();
}
