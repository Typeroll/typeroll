// What the built-in assistant is told before a conversation's first message
// (lib/chat/prompt.ts), and what travels with each message instead.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const notebook = vi.fn();
vi.mock('../../lib/site-records/notebook', () => ({ notebookSummary: (...args: unknown[]) => notebook(...args) }));

import { activePageLine, buildChatSystemPrompt, readSiteGuidance, siteGuidanceSection } from '../../lib/chat/prompt';

describe('the assistant and migrations', () => {
  it('is told to send migrations to the user\'s own agent over MCP', () => {
    const prompt = buildChatSystemPrompt('Example', null);
    expect(prompt).toContain('You do not migrate or import sites');
    expect(prompt).toContain('Claude Code, Codex or another MCP client');
    expect(prompt).toContain('Account → AI connections');
  });

  it('has no server-side AI reconstruction in the WordPress import', () => {
    expect(existsSync(fileURLToPath(new URL('../../lib/wp/ai-reconstruct.ts', import.meta.url)))).toBe(false);
  });
});

describe('what the prompt tells the assistant', () => {
  const prompt = buildChatSystemPrompt('Example', null);

  it('says it cannot publish and that the user publishes from the portal', () => {
    expect(prompt).toContain('You do not publish the site and you cannot.');
    expect(prompt).toContain('the user publishes from the portal');
  });

  it('leaves domains, DNS, members, access and the Organization to a person', () => {
    expect(prompt).toContain('You do not manage domains, DNS, members, access, billing, email sending or the Organization.');
  });

  it('tells it to build with blocks and to redo a write that answered custom_styling_in_text', () => {
    expect(prompt).toContain('## Build with blocks');
    expect(prompt).toContain('Never put a style attribute or a <style> element in a text');
    expect(prompt).toMatch(/`custom_styling_in_text` did exactly that: redo it/);
  });

  it('requires the user\'s approval for a raw HTML block, and says so when the site has turned it off', () => {
    const off = 'This site has turned the raw HTML block off';
    expect(prompt).toContain('approval: { approved_by, reason }');
    expect(prompt).not.toContain(off);
    expect(buildChatSystemPrompt('Example', { allow_html_block: true } as never)).not.toContain(off);
    expect(buildChatSystemPrompt('Example', { allow_html_block: false } as never)).toContain(`${off}: build everything with native or custom blocks.`);
  });

  it('points to the search, describe and call tools for everything without its own schema', () => {
    for (const name of ['search_tools', 'describe_tool', 'call_tool', 'list_skills', 'read_skill']) expect(prompt).toContain(`\`${name}\``);
  });

  it('describes film only on a site that takes it', () => {
    expect(prompt).not.toContain('## Film');
    const film = buildChatSystemPrompt('Example', null, null, { film: true });
    expect(film).toContain('## Film');
    expect(film).toContain('`call_extension_admin`');
  });

  it('names the site and its design values', () => {
    const named = buildChatSystemPrompt('Bageriet', { tagline: 'Fresh daily', colors: { primary: '#111111', accent: '#ff0000' }, fonts: { heading: 'Inter', body: 'Lora' } } as never);
    expect(named).toContain('the website "Bageriet"');
    expect(named).toContain('- Tagline: Fresh daily');
    expect(named).toContain('- Primary color: #111111, accent: #ff0000');
    expect(named).toContain('- Fonts: Inter (heading) / Lora (body)');
  });
});

describe('what changes from one message to the next stays out of the prompt', () => {
  it('has no parameter for the page the person is on, so the prompt is the same for every message', () => {
    // The prompt is built from the site alone: name, settings, guidance and whether it takes film.
    expect(buildChatSystemPrompt.length).toBeLessThanOrEqual(4);
    const prompt = buildChatSystemPrompt('Example', null, { instructions: 'Write in Swedish.' });
    expect(prompt).not.toContain('[The user is on the page');
    expect(prompt).not.toMatch(/current page|active page/i);
    expect(prompt).toBe(buildChatSystemPrompt('Example', null, { instructions: 'Write in Swedish.' }));
  });

  it('puts the page in a line that is sent with the message', () => {
    expect(activePageLine(null)).toBe('');
    expect(activePageLine({ id: 'p1', title: 'About us', slug: 'about' })).toBe('[The user is on the page "About us" (id: p1, address: /about).]');
    expect(activePageLine({ id: 'p1', title: 'About us', slug: '//about/team' })).toContain('address: /about/team)');
  });
});

describe('reading the site\'s guidance', () => {
  beforeEach(() => {
    notebook.mockReset().mockResolvedValue({
      index: [], active_rules: [{ data: { text: 'No exclamation marks', area: 'writing', approved_by: 'Anna' } }], active_rules_truncated: false,
      voice: { markdown: 'Warm.', exists: true, updated_at: null },
    });
  });

  it('takes the instructions and editorial constraints from the settings, and the rules and voice from the notebook', async () => {
    const guidance = await readSiteGuidance({ orgId: 'org', siteId: 'site', permission: 'write' }, { agent_instructions: 'Write in Swedish.', seo_review: { notes: ['Prices include VAT'] } } as never);
    expect(notebook).toHaveBeenCalledWith({ orgId: 'org', siteId: 'site' }, 'write');
    expect(guidance).toEqual({
      instructions: 'Write in Swedish.', editorial_constraints: { notes: ['Prices include VAT'] },
      active_rules: [{ text: 'No exclamation marks', area: 'writing', approved_by: 'Anna' }], active_rules_truncated: false, voice: 'Warm.',
    });
    const prompt = buildChatSystemPrompt('Example', null, guidance);
    for (const expected of ['Write in Swedish.', '- [writing] No exclamation marks (approved by Anna)', 'Warm.', '- Prices include VAT']) expect(prompt).toContain(expected);
  });

  it('leaves out a voice document that does not exist', async () => {
    notebook.mockResolvedValue({ index: [], active_rules: [], active_rules_truncated: false, voice: { markdown: 'A template nobody filled in.', exists: false, updated_at: null } });
    const guidance = await readSiteGuidance({ orgId: 'org', siteId: 'site', permission: 'write' }, null);
    expect(guidance.voice).toBeUndefined();
    expect(siteGuidanceSection(guidance)).toBe('');
  });

  it('still gives the settings\' instructions when the notebook cannot be read', async () => {
    notebook.mockRejectedValue(new Error('unavailable'));
    const guidance = await readSiteGuidance({ orgId: 'org', siteId: 'site', permission: 'write' }, { agent_instructions: 'Write in Swedish.' } as never);
    const section = siteGuidanceSection(guidance);
    expect(section).toContain('Write in Swedish.');
    expect(section).not.toContain('## Active rules');
  });
});
