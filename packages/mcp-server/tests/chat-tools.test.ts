// The tool catalog of the portal's built-in assistant (src/chat-tools.ts):
// what it can never reach, what a person's permission leaves of it, and how a
// call is checked before it becomes a request to the REST API.

import { describe, expect, it } from 'vitest';
import { CHAT_DIRECT_TOOLS, CHAT_TOOLS, chatToolEffect, chatTools, chatToolWrites, type ChatTool } from '../src/chat-tools.js';
import { TyperollClient } from '../src/client.js';
import { ALL_TOOLS, effectFor, TOOL_CAPABILITY } from '../src/server.js';
import { accessTools } from '../src/tools/access.js';
import { appTools } from '../src/tools/apps.js';
import { contentSourceTools } from '../src/tools/content-sources.js';
import { deployTools } from '../src/tools/deploy.js';
import { dnsTools } from '../src/tools/dns.js';
import { domainTools } from '../src/tools/domain.js';
import { emailTools } from '../src/tools/email.js';
import { developerExtensionTools, extensionTools } from '../src/tools/extensions.js';
import { migrationTools } from '../src/tools/migration.js';
import { packageTools } from '../src/tools/packages.js';
import { siteTransferTools } from '../src/tools/site-transfers.js';
import { siteTools } from '../src/tools/sites.js';
import { skillTools } from '../src/tools/skills.js';
import { versionTools } from '../src/tools/versions.js';
import { workflowTools } from '../src/tools/workflows.js';

const catalog = new Set(CHAT_TOOLS.map(tool => tool.name));
const names = (tools: Array<{ name: string }>) => tools.map(tool => tool.name);

interface Call { url: string; method: string; body: unknown; headers: Record<string, string> }

function assistant(access: { permission: 'read' | 'write' | 'admin'; design?: boolean; capabilities?: readonly string[] }, answer: () => Response = () => Response.json({ ok: true })) {
  const calls: Call[] = [];
  const client = new TyperollClient({
    baseUrl: 'https://portal.test', apiKey: 'synthetic',
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined, headers: Object.fromEntries(new Headers(init?.headers)) });
      return answer();
    },
  }).forOrganization('org', 'site', 'main');
  const tools = chatTools({ client, siteId: 'site', ...access });
  const tool = (name: string): ChatTool => {
    const found = tools.find(candidate => candidate.name === name);
    if (!found) throw new Error(`${name} is not offered`);
    return found;
  };
  return { tools, tool, calls };
}

const payload = (result: { content: Array<{ text: string }> }) => JSON.parse(result.content[0]!.text);

describe('what the catalog leaves out', () => {
  it('has none of the modules that publish, manage domains, DNS, access, email, versions, transfers, packages or migrations', () => {
    const modules: Record<string, Array<{ name: string }>> = {
      access: accessTools, dns: dnsTools, email: emailTools, site_transfers: siteTransferTools,
      versions: versionTools, migration: migrationTools, workflows: workflowTools, packages: packageTools,
      content_sources: contentSourceTools, developer_extensions: developerExtensionTools,
    };
    for (const [module, tools] of Object.entries(modules)) {
      expect(tools.length, module).toBeGreaterThan(0);
      expect(names(tools).filter(name => catalog.has(name)), module).toEqual([]);
    }
  });

  it('takes only named tools from the deploy, sites, apps and extensions modules', () => {
    const taken = (tools: Array<{ name: string }>) => names(tools).filter(name => catalog.has(name)).sort();
    expect(taken(deployTools)).toEqual(['get_deploy_status', 'get_publication_impact', 'get_publication_plan', 'list_deploys']);
    // Of the domain module only what a first publication still needs, which other tools' answers point to.
    expect(taken(domainTools)).toEqual(['read_publishing_readiness']);
    expect(taken(siteTools)).toEqual(['get_site', 'get_site_capabilities']);
    expect(taken(appTools)).toEqual(['list_apps', 'read_app', 'read_app_documentation']);
    // The film flow starts an app's processing job through the app's own admin API; nothing else of an app's installation is reachable.
    expect(taken(extensionTools)).toEqual(['call_extension_admin']);
  });

  it.each([
    // Publishing and what is live.
    'trigger_deploy', 'retry_deploy_verification', 'retry_publication_upload', 'list_published_files',
    'publish_media_file', 'remove_published_media_copies', 'purge_site_media',
    // Domains and DNS.
    'prepare_publishing_domain_change', 'approve_publishing_domain_cutover', 'activate_domain', 'remove_domain',
    'read_site_dns', 'create_site_dns_record', 'update_site_dns_record', 'delete_site_dns_record', 'configure_site_dns',
    // Access, keys and the Organization.
    'share_site', 'update_site_share', 'revoke_site_share', 'revoke_api_key', 'revoke_organization_api_key',
    'invite_site_member', 'update_site_member', 'create_organization_invite', 'update_organization_member_role', 'remove_organization_member',
    'set_organization_ai_key', 'remove_organization_ai_key', 'set_organization_ai_site_access', 'list_organizations', 'list_sites',
    // The site itself, its transfer and its email.
    'create_site', 'update_site', 'archive_site', 'restore_site', 'delete_site', 'promote_demo_site',
    'create_site_transfer', 'accept_site_transfer', 'set_email_settings', 'send_test_email', 'set_organization_email_settings',
    // Versions and branches.
    'create_branch', 'merge_branch', 'delete_branch', 'reset_version',
    // Apps and extensions: installing, updating, activating, permissions.
    'install_extension', 'uninstall_extension', 'set_extension_installation_status', 'activate_extension_release',
    'set_extension_permissions', 'update_extension_installation_config', 'pair_extension_issuer', 'connect_extension',
    'launch_extension_admin_page', 'update_app', 'install_integration', 'update_integration', 'remove_integration',
    'save_extension_version', 'publish_extension_version',
  ])('does not contain %s', name => {
    // A name that no longer exists would make this assertion empty.
    expect(ALL_TOOLS.some(tool => tool.name === name), `${name} is an MCP tool`).toBe(true);
    expect(catalog.has(name)).toBe(false);
  });

  it('holds no tool of the publish or dns capability, whatever module it is in', () => {
    expect(CHAT_TOOLS.filter(tool => ['publish', 'dns'].includes(TOOL_CAPABILITY[tool.name] ?? '')).map(tool => tool.name)).toEqual([]);
  });

  it('holds no tool that acts outside the conversation\'s site, except the bundled skills and guides', () => {
    expect(names(CHAT_TOOLS.filter(tool => tool.noSite)).sort()).toEqual(names(skillTools.filter(tool => tool.noSite)).sort());
  });

  it('offers no migration, inventory, workflow or launch-report tool, and no conversion of HTML into blocks', () => {
    expect(CHAT_TOOLS.length).toBeGreaterThan(100);
    for (const name of catalog) expect(name).not.toMatch(/migrat|inventory|parity|launch|workflow|sitemap|wordpress|wp_/i);
    expect(catalog.has('convert_page_to_blocks')).toBe(false);
  });

  it('names every tool once, in the order of the modules', () => {
    expect(new Set(names(CHAT_TOOLS)).size).toBe(CHAT_TOOLS.length);
    for (const reserved of ['search_tools', 'describe_tool', 'call_tool']) expect(catalog.has(reserved)).toBe(false);
  });
});

describe('the tools offered with their own schema', () => {
  it('are all in the catalog, each once', () => {
    expect(CHAT_DIRECT_TOOLS.filter(name => !catalog.has(name))).toEqual([]);
    expect(new Set(CHAT_DIRECT_TOOLS).size).toBe(CHAT_DIRECT_TOOLS.length);
  });

  it('are followed by search_tools, describe_tool and call_tool, for every permission', () => {
    for (const access of [{ permission: 'read' }, { permission: 'write' }, { permission: 'write', design: true }, { permission: 'admin', design: true }] as const) {
      expect(names(assistant(access).tools).slice(-3), JSON.stringify(access)).toEqual(['search_tools', 'describe_tool', 'call_tool']);
    }
    expect(names(assistant({ permission: 'write' }).tools)).toEqual([...CHAT_DIRECT_TOOLS, 'search_tools', 'describe_tool', 'call_tool']);
  });

  it('leave out what a read-only permission does not cover', () => {
    const offered = names(assistant({ permission: 'read' }).tools).slice(0, -3);
    expect(offered).toEqual(CHAT_DIRECT_TOOLS.filter(name => effectFor(name) === 'read'));
    for (const name of ['create_page', 'update_page', 'add_block', 'update_block', 'commit_working_copy', 'update_menu', 'update_site_fields']) expect(offered).not.toContain(name);
  });

  it('describe their arguments as a closed JSON Schema object', () => {
    for (const tool of assistant({ permission: 'admin', design: true }).tools) {
      expect(tool.parameters.type, tool.name).toBe('object');
      expect(tool.parameters.additionalProperties, tool.name).toBe(false);
      expect(typeof tool.parameters.properties, tool.name).toBe('object');
      expect(tool.description.length, tool.name).toBeGreaterThan(10);
      // What the model provider is sent must survive serialization.
      expect(JSON.parse(JSON.stringify(tool.parameters))).toEqual(tool.parameters);
    }
  });

  it('build the catalog a conversation is offered without a client', () => {
    // host.ts lists every tool once, before any person or site is known.
    const all = chatTools({ client: null as never, siteId: '', permission: 'admin', design: true });
    expect(names(all)).toEqual([...CHAT_DIRECT_TOOLS, 'search_tools', 'describe_tool', 'call_tool']);
  });
});

describe('what a person\'s permission leaves of the catalog', () => {
  const adminTools = CHAT_TOOLS.filter(tool => effectFor(tool.name) === 'admin').map(tool => tool.name);

  it('has admin tools to leave out', () => {
    for (const name of ['update_site_settings', 'set_site_fonts', 'define_site_fields', 'replace_media', 'set_form_spam_protection']) expect(adminTools).toContain(name);
  });

  it('hides every admin tool from a person who may write, in search, description and call', async () => {
    const { tool, calls } = assistant({ permission: 'write' });
    const listed: string[] = [];
    for (let offset = 0; offset !== -1;) {
      const page = payload(await tool('search_tools').invoke({ query: '', offset, limit: 12 }));
      listed.push(...page.tools.map((found: { name: string }) => found.name));
      offset = page.next_offset ?? -1;
    }
    expect(listed.length).toBe(CHAT_TOOLS.length - adminTools.length);
    expect(listed.filter(name => adminTools.includes(name))).toEqual([]);
    for (const name of adminTools) {
      expect((await tool('describe_tool').invoke({ name })).isError, name).toBe(true);
      const refused = await tool('call_tool').invoke({ name, arguments: {} });
      expect(refused.isError, name).toBe(true);
      expect(refused.content[0]!.text).toContain('Unknown tool');
    }
    expect(calls).toEqual([]);
  });

  it('gives a builder the design tools and nothing else of the admin tools', async () => {
    const design = ['update_site_settings', 'set_site_handover', 'set_site_fonts', 'upload_font', 'define_site_fields'];
    const { tool, calls } = assistant({ permission: 'write', design: true });
    for (const name of adminTools) {
      expect((await tool('describe_tool').invoke({ name })).isError === true, name).toBe(!design.includes(name));
    }
    const changed = await tool('call_tool').invoke({ name: 'update_site_settings', arguments: { tagline: 'Fresh daily' } });
    expect(changed.isError).toBeFalsy();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'PATCH', body: { tagline: 'Fresh daily' } });
    expect(calls[0]!.url).toContain('/api/v1/sites/site/settings');
  });

  it('gives a read-only person nothing that writes', async () => {
    const { tool, calls } = assistant({ permission: 'read' });
    for (const name of ['update_block', 'create_page', 'delete_page', 'update_site_settings', 'call_extension_admin']) {
      expect((await tool('call_tool').invoke({ name, arguments: {} })).isError, name).toBe(true);
    }
    expect(calls).toEqual([]);
  });

  it('gives a site administrator the whole catalog', async () => {
    const { tool } = assistant({ permission: 'admin', design: true });
    const all = payload(await tool('search_tools').invoke({ query: '', limit: 1 }));
    expect(all.total).toBe(CHAT_TOOLS.length);
  });
});

describe('calling a tool', () => {
  it('sends a direct call to the site\'s REST API, for the conversation\'s organization, site and version', async () => {
    const { tool, calls } = assistant({ permission: 'write' });
    const result = await tool('read_page').invoke({ page_id: 'home' });
    expect(result.isError).toBeFalsy();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe('GET');
    expect(calls[0]!.url).toContain('https://portal.test/api/v1/sites/site/pages/home');
    expect(calls[0]!.url).toContain('version=main');
    expect(calls[0]!.headers['typeroll-organization']).toBe('org');
    expect(calls[0]!.headers.authorization).toBe('Bearer synthetic');
  });

  it('runs a catalog tool through call_tool with the same request', async () => {
    const { tool, calls } = assistant({ permission: 'write' });
    const result = await tool('call_tool').invoke({ name: 'create_redirect', arguments: { from_path: '/old', to_path: '/new' } });
    expect(result.isError).toBeFalsy();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url).toContain('/api/v1/sites/site/redirects');
  });

  it.each(['trigger_deploy', 'publish_media_file', 'share_site', 'create_branch', 'install_extension', 'list_sites', 'call_tool', 'search_tools', '__proto__', 'constructor', ''])(
    'refuses %j through call_tool, also for a site administrator', async name => {
      const { tool, calls } = assistant({ permission: 'admin', design: true, capabilities: ['publish', 'dns', 'forms'] });
      const refused = await tool('call_tool').invoke({ name, arguments: {} });
      expect(refused.isError).toBe(true);
      expect(refused.content[0]!.text).toContain('Unknown tool');
      expect(calls).toEqual([]);
    });

  it('answers unknown or invalid arguments of a direct tool with an error and sends nothing', async () => {
    const { tool, calls } = assistant({ permission: 'write' });
    const cases: Array<[string, unknown]> = [
      ['read_page', { page_id: 'home', surprise: true }],
      ['read_page', {}],
      ['read_page', { page_id: 7 }],
      ['read_page', undefined],
      ['read_page', null],
      ['call_tool', { arguments: {} }],
      ['search_tools', { limit: 500 }],
    ];
    for (const [name, args] of cases) {
      const result = await tool(name).invoke(args as never);
      expect(result.isError, `${name} ${JSON.stringify(args)}`).toBe(true);
      expect(result.content[0]!.text, name).toContain('Invalid arguments');
    }
    expect(calls).toEqual([]);
  });

  it('answers unknown or invalid arguments of a tool run through call_tool with an error and sends nothing', async () => {
    const { tool, calls } = assistant({ permission: 'write' });
    for (const args of [{ page_id: 'home', surprise: true }, {}, { page_id: 7 }]) {
      const result = await tool('call_tool').invoke({ name: 'read_page', arguments: args });
      expect(result.isError, JSON.stringify(args)).toBe(true);
    }
    // set_page_mode switches to blocks only and has no argument that converts an HTML body.
    expect((await tool('call_tool').invoke({ name: 'set_page_mode', arguments: { page_id: 'home', to: 'blocks', convert: true } })).isError).toBe(true);
    expect((await tool('call_tool').invoke({ name: 'set_page_mode', arguments: { page_id: 'home', to: 'html' } })).isError).toBe(true);
    expect(calls).toEqual([]);
  });

  it('answers a refusal of the REST API as an error result, not a throw', async () => {
    const { tool } = assistant({ permission: 'write' }, () => Response.json({ error: 'This token has read-only access to this site' }, { status: 403 }));
    for (const result of [await tool('read_page').invoke({ page_id: 'home' }), await tool('call_tool').invoke({ name: 'create_redirect', arguments: { from_path: '/old', to_path: '/new' } })]) {
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain('read-only access');
    }
  });
});

describe('whether a call changes the site', () => {
  it('is never true of search_tools and describe_tool', () => {
    expect(chatToolEffect('search_tools', { query: 'update_block' })).toBe('read');
    expect(chatToolEffect('describe_tool', { name: 'update_block' })).toBe('read');
  });

  it('is the effect of the tool a call_tool call runs', () => {
    expect(chatToolEffect('call_tool', { name: 'update_block' })).toBe('write');
    expect(chatToolEffect('call_tool', { name: 'read_page' })).toBe('read');
    expect(chatToolEffect('call_tool', { name: 'update_site_settings' })).toBe('admin');
    expect(chatToolEffect('update_block')).toBe('write');
    expect(chatToolEffect('read_page', { page_id: 'home' })).toBe('read');
  });

  it('counts call_extension_admin as a change, directly and through call_tool', () => {
    expect(chatToolEffect('call_extension_admin')).toBe(effectFor('call_extension_admin'));
    expect(chatToolEffect('call_tool', { name: 'call_extension_admin' })).toBe(effectFor('call_extension_admin'));
    expect(effectFor('call_extension_admin')).not.toBe('read');
  });

  it('does not take a tool that reads for a change because it needs an administrator', () => {
    for (const name of ['list_apps', 'read_app']) {
      expect(effectFor(name), name).toBe('admin');
      expect(chatToolWrites(name), name).toBe(false);
      expect(chatToolWrites('call_tool', { name, arguments: {} }), name).toBe(false);
    }
    // Every tool of the catalog that only reads by its name is not a change, whatever permission it needs.
    for (const tool of CHAT_TOOLS.filter(candidate => /^(list|read|get|search)_/.test(candidate.name))) expect(chatToolWrites(tool.name), tool.name).toBe(false);
    for (const tool of CHAT_TOOLS.filter(candidate => effectFor(candidate.name) === 'read')) expect(chatToolWrites(tool.name), tool.name).toBe(false);
  });

  it('takes writes and administration for changes, directly and through call_tool', () => {
    for (const name of ['update_block', 'create_page', 'delete_page', 'update_site_settings', 'set_site_fonts', 'call_extension_admin', 'commit_working_copy']) {
      expect(chatToolWrites(name), name).toBe(true);
      expect(chatToolWrites('call_tool', { name, arguments: {} }), name).toBe(true);
    }
    expect(chatToolWrites('search_tools', { query: 'update_block' })).toBe(false);
    expect(chatToolWrites('describe_tool', { name: 'update_block' })).toBe(false);
    expect(chatToolWrites('call_tool', { name: 'read_page' })).toBe(false);
  });
});

describe('a tool described to the assistant', () => {
  it('comes with how to run it when it has no schema of its own in the conversation', async () => {
    const tools = chatTools({ client: null as never, siteId: 's', permission: 'admin', design: true });
    const describeTool = tools.find(tool => tool.name === 'describe_tool')!;
    const text = async (name: string) => (await describeTool.invoke({ name })).content.map(part => part.text).join('\n');
    expect(await text('update_site_settings')).toContain('Run it with call_tool: { "name": "update_site_settings"');
    expect(await text('create_page')).not.toContain('Run it with call_tool');
    expect(await text('no_such_tool')).not.toContain('Run it with call_tool');
  });

  it('lets create_page be told to save, which it always does', () => {
    const create = chatTools({ client: null as never, siteId: 's', permission: 'admin', design: true }).find(tool => tool.name === 'create_page')!;
    expect((create.parameters as { properties: Record<string, unknown> }).properties).toHaveProperty('save');
  });
});
