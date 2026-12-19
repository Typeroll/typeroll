// The Packages page shows the JavaScript a package adds and does not import
// it until the user allows it; the import then sends allow_scripts: true.

import { describe, expect, it, vi } from 'vitest';
import { pasteClipboardText } from '../../components/block-clipboard';
import { importBlockers, importOptions, postWithScriptConsent, scriptLines } from '../../components/package-import-model';
import { inspected } from './package-fixtures';

const withScripts = () => {
  const result = inspected();
  return {
    ...result,
    needs: { ...result.needs, scripts: true },
    plan: { ...result.plan, scripts: [
      { section: 'block_types' as const, id: 'countdown', kind: 'block_type_script' as const, path: '/script', bytes: 1200 },
      { section: 'block_templates' as const, id: 'hero', kind: 'block_field' as const, path: '/blocks/1/data/js', block_type: 'core/embed', bytes: 40 },
    ] },
  };
};

describe('package scripts in the import form', () => {
  it('lists each script the package adds', () => {
    const lines = scriptLines(withScripts().plan);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^Block type countdown: its script/);
    expect(lines[1]).toMatch(/^Block template hero: JavaScript of a core\/embed block/);
    expect(scriptLines(inspected().plan)).toEqual([]);
  });

  it('blocks the import until the scripts are allowed, then sends allow_scripts', () => {
    const result = withScripts();
    expect(importBlockers({ result, isAdmin: true, fontLicenceConfirmed: false })).toContain('Review the package’s JavaScript and allow it first.');
    expect(importBlockers({ result, isAdmin: true, fontLicenceConfirmed: false, scriptsAllowed: true })).toEqual([]);
    expect(importBlockers({ result: inspected(), isAdmin: true, fontLicenceConfirmed: false })).toEqual([]);
    expect(importOptions({ design: 'content', includeFonts: true, allowScripts: true })).toEqual({ design: 'content', allow_scripts: true });
    expect(importOptions({ design: 'content', includeFonts: true })).toEqual({ design: 'content' });
  });
});

describe('asking before JavaScript is inserted or pasted', () => {
  const scripts = [{ section: 'placed_blocks', id: 'blocks', kind: 'block_field', path: '/blocks/0/data/js', block_type: 'core/embed', bytes: 40 }];
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const server = () => vi.fn(async (_url: string, init?: RequestInit) => (JSON.parse(String(init?.body)) as { allow_scripts?: boolean }).allow_scripts === true
    ? reply(200, { message: 'done' })
    : reply(400, { error: 'Review the JavaScript first', code: 'package_scripts_confirmation_required', details: { scripts } }));
  const bodies = (fetchImpl: ReturnType<typeof server>) => fetchImpl.mock.calls.map(call => JSON.parse(String(call[1]?.body)) as unknown);

  it('shows the scripts and sends allow_scripts only after the person allows them', async () => {
    const fetchImpl = server(), confirm = vi.fn(() => true);
    const sent = await postWithScriptConsent('/insert', { target: 'library' }, { fetchImpl: fetchImpl as never, confirm });
    expect(sent.response.status).toBe(200);
    expect(confirm.mock.calls[0]).toEqual([expect.objectContaining({ title: 'Add JavaScript to the site?', items: [expect.stringContaining('JavaScript of a core/embed block')] })]);
    expect(bodies(fetchImpl)).toEqual([{ target: 'library' }, { target: 'library', allow_scripts: true }]);
  });

  it('sends nothing more when the person says no', async () => {
    const fetchImpl = server();
    const sent = await postWithScriptConsent('/insert', { target: 'library' }, { fetchImpl: fetchImpl as never, confirm: () => false });
    expect(sent.response.status).toBe(400);
    expect(bodies(fetchImpl)).toEqual([{ target: 'library' }]);
  });

  it('does not ask for any other refusal', async () => {
    const fetchImpl = vi.fn(async () => reply(403, { error: 'No', code: 'clipboard_permission' })), confirm = vi.fn(() => true);
    await postWithScriptConsent('/insert', {}, { fetchImpl: fetchImpl as never, confirm });
    expect(confirm).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('asks before pasting, and a refused paste fails', async () => {
    const allowed = server();
    await expect(pasteClipboardText('bakery', 'home', 'clip', 'b1', { fetchImpl: allowed as never, confirm: () => true })).resolves.toEqual({ message: 'done' });
    expect(bodies(allowed).at(-1)).toEqual({ clipboard: 'clip', page_id: 'home', after_block_id: 'b1', allow_scripts: true });
    await expect(pasteClipboardText('bakery', 'home', 'clip', null, { fetchImpl: server() as never, confirm: () => false })).rejects.toThrow('Review the JavaScript first');
  });
});
