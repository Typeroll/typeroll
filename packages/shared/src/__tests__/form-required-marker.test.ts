// @vitest-environment happy-dom
/**
 * A form can mark its required fields with an asterisk after the label
 * (`required_marker`, off by default, every render version). Forms without
 * it render exactly as before.
 */
import { describe, it, expect } from 'vitest';
import { buildCoreBlockRegistry, renderFormHtml, REQUIRED_MARKER_CSS } from '../index.js';
import type { Block, Form } from '../types.js';

const registry = buildCoreBlockRegistry();
const embed = { submit_url: '/s', submit_token: 't' };
const choices = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }];
const blocks: Block[] = [
  { id: 'b1', type: 'form/text', data: { name: 'name', label: 'Namn', required: true } },
  { id: 'b2', type: 'form/email', data: { name: 'email', label: 'E-post' } },
  { id: 'b3', type: 'form/select', data: { name: 'area', label: 'Område', required: true, choices } },
  { id: 'b4', type: 'form/radio_group', data: { name: 'size', label: 'Storlek', required: true, choices } },
  { id: 'b5', type: 'form/checkbox_group', data: { name: 'topics', label: 'Ämnen', required: true, choices } },
  { id: 'b6', type: 'form/checkbox_group', data: { name: 'extra', label: 'Extra', choices } },
  { id: 'b7', type: 'form/boolean', data: { name: 'ok', label: 'Okej?', required: true } },
  { id: 'b8', type: 'form/consent', data: { name: 'consent', text: '<p>Jag godkänner</p>' } },
  { id: 'b9', type: 'form/textarea', data: { name: 'msg', label: 'Meddelande' } },
];
const form = (extra: Partial<Form> = {}) => ({ id: 'f1', steps: [{ id: 's1', blocks }], ...extra }) as unknown as Form;

describe('required field marker', () => {
  it('renders forms without it byte for byte as before', () => {
    for (const renderVersion of [5, 16, 25, 30]) {
      const html = renderFormHtml(form(), embed, { registry, renderVersion });
      expect(html).not.toContain('data-required-marker');
      expect(renderFormHtml(form({ required_marker: false }), embed, { registry, renderVersion })).toBe(html);
    }
  });

  it('marks the form and ships the marker styles, layered from render version 14', () => {
    const html = renderFormHtml(form({ required_marker: true }), embed, { registry, renderVersion: 25 });
    expect(html).toContain('data-tr-context-params="[]" data-required-marker="true">');
    expect(html).toContain(`<style data-form-required-marker>@layer typeroll.platform{\n${REQUIRED_MARKER_CSS}\n}</style><form`);
    expect(renderFormHtml(form({ required_marker: true }), embed, { registry, renderVersion: 5 })).toContain(`<style data-form-required-marker>${REQUIRED_MARKER_CSS}</style>`);
  });

  it('selects the label or question of exactly the required fields, and hides the asterisk from screen readers', () => {
    document.body.innerHTML = renderFormHtml(form({ required_marker: true }), embed, { registry, renderVersion: 30 });
    const selectors = REQUIRED_MARKER_CSS.slice(0, REQUIRED_MARKER_CSS.indexOf('{')).split(',\n').map((s) => s.trim().replace(/::after$/, ''));
    const marked = selectors.flatMap((selector) => [...document.querySelectorAll(selector)]).map((el) => el.textContent?.trim());
    expect(marked.sort()).toEqual(['Namn', 'Okej?', 'Område', 'Storlek', 'Ämnen'].sort());
    expect(REQUIRED_MARKER_CSS).toContain('content: "\\00a0*" / "";');
  });
});
