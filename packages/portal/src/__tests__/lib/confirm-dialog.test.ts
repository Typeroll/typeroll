// @vitest-environment happy-dom
// The portal's one confirmation: what it may hold, how it answers and where focus goes.
import { afterEach, describe, expect, it } from 'vitest';
import { askInPage, confirmInPage, dangerConfirmation } from '../../lib/confirm-dialog';
import { openQuestion } from '../helpers/confirm-dialog';

const buttons = () => [...openQuestion()!.querySelectorAll('button')];
const input = () => openQuestion()!.querySelector<HTMLInputElement>('input')!;
const reason = { title: 'Revoke 1.2.0?', body: ['Sites can no longer install it.'], confirmLabel: 'Revoke version', danger: true, field: { label: 'Reason', required: true, maxLength: 200 } };

function opener(): HTMLButtonElement {
  const button = document.createElement('button');
  document.body.append(button);
  button.focus();
  return button;
}

afterEach(() => { document.body.innerHTML = ''; });

describe('confirmInPage', () => {
  it('names the action, starts a deletion on Cancel and returns focus', async () => {
    const control = opener();
    const answer = confirmInPage(dangerConfirmation('Delete the branch “Spring”?', 'All its content is removed.', 'Delete branch'));
    expect(buttons().map(button => button.textContent)).toEqual(['Cancel', 'Delete branch']);
    expect(buttons()[1]!.className).toContain('btn--danger');
    expect(document.activeElement).toBe(buttons()[0]);
    buttons()[0]!.click();
    await expect(answer).resolves.toBe(false);
    expect(openQuestion()).toBeNull();
    expect(document.activeElement).toBe(control);
  });

  it('starts an ordinary question on the action and answers yes once', async () => {
    const answer = confirmInPage({ title: 'Pin it?', body: ['Nobody else can change it.'], confirmLabel: 'Pin' }, opener());
    expect(document.activeElement).toBe(buttons()[1]);
    buttons()[1]!.click();
    await expect(answer).resolves.toBe(true);
    expect(document.activeElement?.tagName).toBe('BUTTON');
  });

  it('answers no when the browser closes the dialog by itself', async () => {
    const answer = confirmInPage({ title: 'Pin it?', body: [], confirmLabel: 'Pin' });
    openQuestion()!.dispatchEvent(new Event('close'));
    await expect(answer).resolves.toBe(false);
  });

  it('keeps focus on the page when the control that asked is gone', async () => {
    const main = document.createElement('main');
    document.body.append(main);
    const control = opener();
    const answer = confirmInPage(dangerConfirmation('Delete it?', 'Gone.', 'Delete'));
    control.remove();
    buttons()[1]!.click();
    await answer;
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(document.activeElement).toBe(main);
  });

  it('keeps the page’s own shortcuts away from what is typed in the dialog', async () => {
    let heard = 0;
    const listen = () => { heard += 1; };
    document.addEventListener('keydown', listen);
    const answer = confirmInPage({ title: 'Pin it?', body: [], confirmLabel: 'Pin' });
    buttons()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    expect(heard).toBe(0);
    document.removeEventListener('keydown', listen);
    buttons()[0]!.click();
    await answer;
  });
});

describe('askInPage with one text field', () => {
  it('requires the text, explains it at the field and sends it trimmed', async () => {
    const answer = askInPage(reason);
    expect(input().maxLength).toBe(200);
    expect(openQuestion()!.querySelector('label')!.htmlFor).toBe(input().id);
    buttons()[1]!.click();
    const error = openQuestion()!.querySelector<HTMLElement>('[role="alert"]')!;
    expect(error.textContent).toBe('Reason is required.');
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(input().getAttribute('aria-describedby')).toContain(error.id);
    expect(document.activeElement).toBe(input());
    input().value = '  Security issue ';
    input().dispatchEvent(new Event('input', { bubbles: true }));
    expect(error.hidden).toBe(true);
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await expect(answer).resolves.toEqual({ text: 'Security issue', checked: false });
  });

  it('keeps typed text when the backdrop is tapped, and Escape still cancels', async () => {
    const answer = askInPage(reason);
    input().value = 'Half a reason';
    openQuestion()!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(openQuestion()).not.toBeNull();
    openQuestion()!.dispatchEvent(new Event('cancel', { cancelable: true }));
    await expect(answer).resolves.toBeNull();
  });
});

describe('askInPage with one checkbox', () => {
  const question = { ...dangerConfirmation('Delete the form?', 'Its submissions are kept.', 'Delete form'), checkbox: { label: 'Also delete its submissions' } };
  it('is off until the person turns it on', async () => {
    let answer = askInPage(question);
    expect(openQuestion()!.querySelector('label')!.textContent).toBe('Also delete its submissions');
    expect(input().checked).toBe(false);
    buttons()[1]!.click();
    await expect(answer).resolves.toEqual({ text: '', checked: false });
    answer = askInPage(question);
    input().checked = true;
    buttons()[1]!.click();
    await expect(answer).resolves.toEqual({ text: '', checked: true });
  });
});
