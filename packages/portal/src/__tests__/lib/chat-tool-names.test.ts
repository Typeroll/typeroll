// The name of every step the assistant can take, in each interface language
// (the `chat.tool.<name>` messages): the tools of its catalog, and its own.

import { describe, expect, it } from 'vitest';
import { INTERFACE_LANGUAGES } from '@typeroll/shared';
import { CHAT_TOOLS } from '@typeroll/mcp-server/chat-tools';
import { PORTAL_CATALOGS } from '../../i18n';
import { chatTranslator, readableToolName, toolLabel } from '../../i18n/chat';
import { ASSISTANT_TOOLS } from '../../lib/chat/assistant-tools';

/** The catalog's tools, the assistant's own, and the three that find and call the rest. */
const names = [...new Set([...CHAT_TOOLS.map(tool => tool.name), ...ASSISTANT_TOOLS.map(tool => tool.name), 'search_tools', 'describe_tool', 'call_tool'])];

describe('the name of a step', () => {
  it('exists for every tool the assistant can use', () => {
    expect(names.length).toBeGreaterThan(200);
    expect(names.filter(name => !(`chat.tool.${name}` in PORTAL_CATALOGS.en))).toEqual([]);
  });

  it('is translated in every language', () => {
    for (const language of INTERFACE_LANGUAGES.filter(code => code !== 'en')) {
      const missing = names.filter(name => !PORTAL_CATALOGS[language][`chat.tool.${name}`]);
      expect(missing, language).toEqual([]);
      // A name that reads as the English one was most likely never translated.
      const same = names.filter(name => PORTAL_CATALOGS[language][`chat.tool.${name}`] === PORTAL_CATALOGS.en[`chat.tool.${name}`]);
      expect(same, language).toEqual([]);
    }
  });

  it('is in English what the chat said before it had a name: the tool\'s name as a sentence', () => {
    for (const name of names) expect(PORTAL_CATALOGS.en[`chat.tool.${name}`], name).toBe(readableToolName(name));
  });

  it('reads in Swedish in the chat', () => {
    const t = chatTranslator({ language: 'sv', messages: PORTAL_CATALOGS.sv });
    expect(toolLabel(t, 'restore_page_revision')).toBe('Återställ en tidigare version av sidan');
    expect(toolLabel(t, 'list_form_submissions')).toBe('Lista svar');
    expect(toolLabel(t, 'upload_media_inline')).toBe('Ladda upp fil till mediebiblioteket');
    expect(toolLabel(t, 'merge_branch')).toBe('Slå ihop grenen');
    // A tool of an app has no name of its own.
    expect(toolLabel(t, 'acme_sync_stock')).toBe('Acme sync stock');
  });
});
