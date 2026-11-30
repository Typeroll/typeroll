import { describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import {
  captureExtensionUrlContext,
  createExtensionNavigation,
  createExtensionUrlRuntime,
  effectiveExtensionScopes,
  isRuntimeCompatible,
  urlAfterExtensionContextConsumption,
  validateExtensionManifest,
  extensionPropsToFields,
  type ExtensionManifest,
  type ExtensionRuntimeSnapshot,
  type ExtensionUrlContextDeclaration,
} from '../extensions';
import {
  buildExtensionRuntimeScript,
  resolveExtensionSiteUrl,
} from '../extensions-runtime';
import { SITE_TEMPLATE_CAPABILITIES } from '../site-template-capabilities';
import quotePilotManifest from '../../../../examples/quote-extension/typeroll-extension.json';

function manifest(): ExtensionManifest {
  return {
    schema_version: 3,
    id: 'se.vendor.quote-generator',
    name: 'Quote Generator',
    version: '1.2.0',
    runtime_compatibility: '>=0.38.0 <1.0.0',
    distribution: 'private',
    developer: {
      name: 'Vendor AB',
      support_url: 'https://vendor.example/support',
      privacy_url: 'https://vendor.example/privacy',
    },
    permissions: [{ scope: 'content:read', reason: 'Reads products.' }],
    frontend: {
      components: [{
        id: 'calculator',
        label: 'Quote calculator',
        render_mode: 'bundled_component',
        props_schema: {
          type: 'object',
          properties: { heading: { type: 'string' } },
        },
        url_context: {
          fragment: [{ name: 't', expose_as: 'customer_token', sensitive: true, consume: true }],
        },
        entry: {
          script_url: 'https://cdn.vendor.example/quote/1.2.0/index.js',
          script_sha256: 'a'.repeat(64),
        },
      }],
    },
    api: {
      base_url: 'https://api.vendor.example/typeroll',
      authentication: 'signed_installation',
      routes: [{ path: '/quotes/*', methods: ['GET', 'POST'] }],
    },
  };
}

it('validates declared app invocations and their sensitive installation scope', () => {
  const value = manifest();
  value.permissions.push({ scope: 'extensions:invoke', reason: 'Invoke an explicitly connected peer.' });
  value.api = { base_url: 'https://app.example.test/v1', authentication: 'none', routes: [] };
  value.invocations = { path: '/invoke', operations: [{ id: 'trigger', label: 'Start a workflow' }] };
  expect(validateExtensionManifest(value).valid).toBe(true);
  for (const path of ['https://evil.test/invoke', '/%2e/invoke', '/a//b', '/../invoke']) {
    expect(validateExtensionManifest({ ...value, invocations: { ...value.invocations, path } }).valid).toBe(false);
  }
  expect(validateExtensionManifest({ ...value, api: undefined }).valid).toBe(false);
  expect(validateExtensionManifest({ ...value, invocations: { path: '/invoke', operations: [value.invocations.operations[0], value.invocations.operations[0]] } }).valid).toBe(false);
  expect(validateExtensionManifest({ ...value, invocations: { path: '/invoke', operations: [] } }).valid).toBe(false);
});

describe('extension manifest', () => {
  it('validates native admin modules without treating declarations as host approval', () => {
    const value = manifest();
    value.admin = { pages: [{ id: 'settings', label: 'Settings', minimum_permission: 'admin', launch_url: 'https://app.example/settings',
      native: { sdk_version: 1, script_url: 'https://app.example/v1/admin.js', script_sha256: 'b'.repeat(64), api_base_url: 'https://app.example/v1' } }] };
    expect(validateExtensionManifest(value).errors).toEqual([]);
    value.admin.pages[0]!.native!.script_sha256 = 'invalid';
    expect(validateExtensionManifest(value).errors.some(error => error.includes('script_sha256'))).toBe(true);
  });

  it('maps labelled enums and nested object arrays into editable fields', () => {
    const fields = extensionPropsToFields({
      type: 'object',
      properties: {
        theme: { type: 'string', enum: ['light', 'dark'], enum_labels: ['Light mode', 'Dark mode'] },
        links: { type: 'array', items: { type: 'object', required: ['url'], properties: { label: { type: 'string' }, url: { type: 'string', format: 'url' } } } },
      },
    });
    expect(fields[0]).toMatchObject({ type: 'select', options: ['light', 'dark'], option_labels: ['Light mode', 'Dark mode'] });
    expect(fields[1]).toMatchObject({ type: 'array', fields: [{ name: 'label', type: 'text' }, { name: 'url', type: 'url', required: true }] });
  });

  it('rejects enum labels that do not correspond to enum values', () => {
    const input = manifest();
    input.config_schema = {
      type: 'object',
      properties: { theme: { type: 'string', enum: ['light', 'dark'], enum_labels: ['Light'] } },
    };
    expect(validateExtensionManifest(input).errors).toContain(
      'config_schema.properties.theme.enum_labels must have the same length as enum',
    );
  });

  it('accepts a compatible immutable component contract', () => {
    const result = validateExtensionManifest(manifest());
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('accepts only preview API methods that are also live methods', () => {
    const input = manifest();
    input.api!.routes[0]!.preview_methods = ['GET'];
    expect(validateExtensionManifest(input)).toMatchObject({ valid: true, errors: [] });

    input.api!.routes[0]!.preview_methods = ['DELETE'];
    expect(validateExtensionManifest(input).errors).toContain(
      'api.routes[0].preview_methods must be a subset of methods',
    );

    input.api!.routes[0]!.preview_methods = [];
    expect(validateExtensionManifest(input).errors).toContain(
      'api.routes[0].preview_methods must not be empty',
    );
  });

  it('keeps the quote pilot fixture conformant with the executable validator', () => {
    expect(validateExtensionManifest(quotePilotManifest)).toMatchObject({ valid: true, errors: [] });
  });

  it('fails closed for private API origins and unknown proxy-era fields', () => {
    const input = manifest();
    input.api!.base_url = 'http://127.0.0.1/internal';
    (input.api!.routes[0] as unknown as Record<string, unknown>).forward_headers = ['Cookie'];
    const result = validateExtensionManifest(input);
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual(expect.arrayContaining([
      'api.base_url must use HTTPS',
      'api.base_url must use a public host',
      'api.routes[0].forward_headers is not supported by schema_version 3',
    ]));
  });

  it('rejects duplicate exposed URL names', () => {
    const input = manifest();
    input.frontend!.components[0]!.url_context!.query = [
      { name: 'quote', expose_as: 'customer_token' },
    ];
    const result = validateExtensionManifest(input);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('frontend.components[0].url_context exposes "customer_token" more than once');
  });

  it('accepts declared form bindings with the least-privilege submit scope', () => {
    const input = manifest();
    input.permissions.push({ scope: 'forms:submit', reason: 'Stores quote leads.' });
    input.frontend!.components[0]!.form_bindings = [
      { id: 'lead', form_id: 'quote-leads' },
    ];

    expect(validateExtensionManifest(input)).toMatchObject({ valid: true, errors: [] });
  });

  it('accepts a page handoff receiver only with the page_handoff:read permission', () => {
    const input = manifest();
    input.frontend!.components[0]!.page_handoff = true;
    expect(validateExtensionManifest(input).errors).toContain('frontend component "calculator" requires the page_handoff:read permission');

    input.permissions.push({ scope: 'page_handoff:read', reason: 'Prefills the quote form from the start page banner.' });
    expect(validateExtensionManifest(input)).toMatchObject({ valid: true, errors: [] });

    (input.frontend!.components[0] as unknown as Record<string, unknown>).page_handoff = 'yes';
    expect(validateExtensionManifest(input).errors).toContain('frontend.components[0].page_handoff must be a boolean');
  });

  it('rejects undeclared, duplicated and unsafe form bindings', () => {
    const input = manifest();
    input.frontend!.components[0]!.form_bindings = [
      { id: 'lead', form_id: 'quote-leads' },
      { id: 'lead', form_id: '../other-site' },
    ];

    expect(validateExtensionManifest(input).errors).toEqual(expect.arrayContaining([
      'frontend component "calculator" has duplicate form binding "lead"',
      'frontend.components[0].form_bindings[1].form_id has an invalid format',
      'frontend component "calculator" requires the forms:submit permission',
    ]));
  });

  it('rejects secret defaults, public secrets and invalid event secret references', () => {
    const input = manifest();
    input.config_schema = {
      type: 'object',
      properties: { signing_secret: { type: 'string', format: 'secret', public: true, default: 'plaintext' } },
    };
    input.events = {
      subscriptions: ['extension.installed'],
      webhook_url: 'https://vendor.example/events',
      secret_config_key: 'missing_secret',
    };
    const result = validateExtensionManifest(input);
    expect(result.errors).toEqual(expect.arrayContaining([
      'config_schema.properties.signing_secret secrets cannot be public',
      'config_schema.properties.signing_secret secrets cannot have defaults',
      'events.secret_config_key must reference a secret config property',
    ]));
  });

  it('rejects undeclared top-level v1 fields', () => {
    const input = { ...manifest(), arbitrary_control_plane_url: 'https://evil.example' };
    expect(validateExtensionManifest(input).errors).toContain('manifest.arbitrary_control_plane_url is not supported by schema_version 3');
  });

  it('evaluates the supported compatibility range', () => {
    // An additive runtime release keeps ranges written for earlier 0.x
    // releases compatible, including the caret form starter apps use.
    expect(isRuntimeCompatible('^0.42.0')).toBe(true);
    expect(isRuntimeCompatible('>=0.38.0 <1.0.0')).toBe(true);
    expect(isRuntimeCompatible('>=0.37.0 <1.0.0', '0.37.0')).toBe(true);
    expect(isRuntimeCompatible('>=0.38.0 <1.0.0', '0.37.0')).toBe(false);
    expect(isRuntimeCompatible('not-a-range', '0.37.0')).toBe(false);
  });
});

describe('published extension runtime URL cleanup', () => {
  async function runRuntime(url: string, declaration?: ExtensionUrlContextDeclaration) {
    const browser = new Window({ url, settings: { disableIframePageLoading: true } });
    const snapshot: ExtensionRuntimeSnapshot = {
      runtime_version: '0.40.0', protocol_version: 3, installations: [],
    };
    if (declaration) {
      snapshot.installations.push({
        installation_id: 'test-installation', extension_id: 'test-extension', version: '1.0.0',
        public_config: {}, components: [{
          id: 'test-component', block_type_id: 'extension/test-component', label: 'Test component',
          render_mode: 'embedded_app', entry: { frame_url: 'https://extension.example/' },
          url_context: declaration,
        }],
      });
      browser.document.body.innerHTML = '<div data-tr-extension-installation="test-installation" data-tr-extension-component="test-component"></div>';
    }
    browser.history.replaceState({ view: 'details' }, '', url);
    const replaceState = vi.spyOn(browser.history, 'replaceState');
    try {
      browser.eval(buildExtensionRuntimeScript(snapshot));
      browser.document.dispatchEvent(new browser.Event('DOMContentLoaded'));
      await browser.happyDOM.waitUntilComplete();
      const captures = declaration ? [captureExtensionUrlContext(declaration, url)] : [];
      expect(browser.location.pathname + browser.location.search + browser.location.hash)
        .toBe(urlAfterExtensionContextConsumption(url, captures));
      return { href: browser.location.href, state: browser.history.state, replacements: replaceState.mock.calls.length };
    } finally {
      await browser.happyDOM.close();
    }
  }

  it.each(['#popcorn-home-delivery', '#caf%C3%A9%20details', '#tab=one%20two'])('preserves an untouched fragment with no mounted extensions: %s', async (hash) => {
    const url = 'https://customer.example/company/' + hash;
    expect(await runRuntime(url)).toEqual({ href: url, state: { view: 'details' }, replacements: 0 });
  });

  it('preserves a heading anchor when a declared fragment input is absent', async () => {
    const url = 'https://customer.example/company/#popcorn-home-delivery';
    expect(await runRuntime(url, { fragment: [{ name: 't', consume: true }] }))
      .toEqual({ href: url, state: { view: 'details' }, replacements: 0 });
  });

  it.each([
    { name: 't', consume: false },
    { name: 't', consume: true, max_length: 1 },
    { name: 't', consume: true, pattern: '^[0-9]+$' },
  ])('preserves exact fragment encoding when the input is not consumed: %j', async (input) => {
    const url = 'https://customer.example/company/#t=one%20two&tab=details';
    expect(await runRuntime(url, { fragment: [input] }))
      .toEqual({ href: url, state: { view: 'details' }, replacements: 0 });
  });

  it('removes a consumed query token while preserving the ordinary heading anchor', async () => {
    const result = await runRuntime('https://customer.example/company/?t=test-token&view=full#popcorn-home-delivery', {
      query: [{ name: 't', consume: true }],
    });
    expect(result).toEqual({
      href: 'https://customer.example/company/?view=full#popcorn-home-delivery',
      state: { view: 'details' }, replacements: 1,
    });
  });

  it('removes a consumed fragment token while retaining the other fragment parameters', async () => {
    const result = await runRuntime('https://customer.example/company/?view=full#t=test-token&tab=terms', {
      fragment: [{ name: 't', consume: true }],
    });
    expect(result).toEqual({
      href: 'https://customer.example/company/?view=full#tab=terms',
      state: { view: 'details' }, replacements: 1,
    });
  });

  it('clears the fragment when its only parameter is consumed', async () => {
    const result = await runRuntime('https://customer.example/company/#t=test-token', {
      fragment: [{ name: 't', consume: true }],
    });
    expect(result.href).toBe('https://customer.example/company/');
    expect(result.replacements).toBe(1);
  });
});

describe('extension URL context', () => {
  it.each(['#popcorn-home-delivery', '#caf%C3%A9%20details', '#tab=one%20two'])('preserves an untouched fragment in URL cleanup: %s', (hash) => {
    expect(urlAfterExtensionContextConsumption('https://customer.example/company/' + hash, []))
      .toBe('/company/' + hash);
  });

  it('preserves a heading anchor when no declared fragment input was captured', () => {
    const url = 'https://customer.example/company/#popcorn-home-delivery';
    const capture = captureExtensionUrlContext({ fragment: [{ name: 't', consume: true }] }, url);
    expect(urlAfterExtensionContextConsumption(url, [capture])).toBe('/company/#popcorn-home-delivery');
  });

  it('preserves a heading anchor while removing a consumed query token', () => {
    const url = 'https://customer.example/company/?t=test-token&view=full#popcorn-home-delivery';
    const capture = captureExtensionUrlContext({ query: [{ name: 't', consume: true }] }, url);
    expect(urlAfterExtensionContextConsumption(url, [capture])).toBe('/company/?view=full#popcorn-home-delivery');
  });

  it('captures only declared inputs and removes consumed representations together', () => {
    const declaration = {
      query: [{ name: 'utm_source' }],
      fragment: [{ name: 't', expose_as: 'customer_token', sensitive: true, consume: true }],
    };
    const url = 'https://customer.example/quote/?utm_source=mail&ignored=secret#t=token-123&tab=terms';
    const capture = captureExtensionUrlContext(declaration, url);
    expect(capture.values).toEqual({ utm_source: 'mail', customer_token: 'token-123' });
    expect(capture.presence.customer_token).toEqual({ source: 'fragment', sensitive: true });
    expect(urlAfterExtensionContextConsumption(url, [capture])).toBe('/quote/?utm_source=mail&ignored=secret#tab=terms');
  });

  it('drops overlong or pattern-invalid values at the transport boundary', () => {
    const capture = captureExtensionUrlContext({
      query: [{ name: 't', max_length: 5, pattern: '^[a-z]+$' }],
    }, 'https://customer.example/?t=abcdef');
    expect(capture.values).toEqual({});
  });

  it('supports the legacy raw-query shape without treating named params as raw values', () => {
    const declaration = { raw_query: { expose_as: 'customer_token', consume: true } };
    const opaque = captureExtensionUrlContext(declaration, 'https://customer.example/quote/?fjEhj54723fhFhhggh');
    const named = captureExtensionUrlContext(declaration, 'https://customer.example/quote/?t=value');
    expect(opaque.values.customer_token).toBe('fjEhj54723fhFhhggh');
    expect(opaque.consumed_raw_query).toBe(true);
    expect(named.values).toEqual({});
  });

  it('captures declared pathname segments without requiring a dynamic Typeroll page route', () => {
    const capture = captureExtensionUrlContext({
      path: [{ name: 'recipient', expose_as: 'customer_token', segment: -1, sensitive: true }],
    }, 'https://customer.example/plan/demo-recipient-token');
    expect(capture.values).toEqual({ customer_token: 'demo-recipient-token' });
  });

  it('consumes a private runtime copy once while preserving navigation state', () => {
    const url = createExtensionUrlRuntime({ customer_token: 'token-123' });
    const navigation = createExtensionNavigation('summary');
    const listener = vi.fn();
    navigation.subscribe(listener);

    expect(url.consume('customer_token')).toBe('token-123');
    navigation.navigate('terms');
    navigation.navigate('approve');

    expect(url.consume('customer_token')).toBeUndefined();
    expect(navigation.current).toBe('approve');
    expect(listener.mock.calls).toEqual([['terms'], ['approve']]);
  });

  it('simulates bound form submissions in previews without a request', async () => {
    const runtime = buildExtensionRuntimeScript({ runtime_version: '0.38.0', protocol_version: 3, installations: [] });
    const source = /function forms\(component,preview\)\{[\s\S]*?\n\}\n/.exec(runtime)?.[0];
    expect(source).toBeTruthy();
    const fetch = vi.fn();
    const forms = new Function('fetch', `${source}; return forms;`)(fetch) as (component: unknown, preview: boolean) => {
      submit(id: string, data: unknown): Promise<unknown>;
    };
    const component = { resolved_form_bindings: { lead: { id: 'lead', form_id: 'leads', submit_url: 'https://forms.example/api/forms/submit', submit_token: null, pow_bits: 0 } } };
    await expect(forms(component, true).submit('lead', { email: 'ada@example.test' })).resolves.toEqual({ v: 1, ok: true, done: true, preview: true });
    await expect(forms(component, true).submit('other', {})).rejects.toThrow('Unknown Extension form binding');
    await expect(forms(component, true).submit('lead', [])).rejects.toThrow('Form data must be an object');
    await expect(forms(component, false).submit('lead', {})).rejects.toThrow('Extension form submissions are not configured');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('ships per-mount memory navigation and embedded navigation messages', () => {
    const runtime = buildExtensionRuntimeScript({
      runtime_version: '0.38.0', protocol_version: 3, installations: [],
    });
    expect(runtime).toContain('function navigation()');
    expect(runtime).toContain('typeroll.extension.navigate');
    expect(runtime).toContain('typeroll.extension.navigation');
    expect(runtime).toContain('typeroll.extension.form.submit');
    expect(runtime).toContain('typeroll.extension.form.result');
    expect(runtime).toContain('typeroll.extension.api.request');
    expect(runtime).toContain('typeroll.extension.api.result');
    expect(runtime).toContain('frame.style.width="100%"');
    expect(runtime).toContain('frame.style.border="0"');
    expect(runtime).toContain('frame.style.display="block"');
    expect(runtime.indexOf('frame.addEventListener("load"')).toBeLessThan(runtime.indexOf('entry.el.replaceChildren(frame)'));
    expect(runtime).toContain('forms:forms(entry.descriptor.component,entry.descriptor.installation.preview===true)');
    expect(runtime).toContain('api:apiClient(entry.descriptor.installation)');
    expect(runtime).toContain('site:siteRuntime()');
    expect(runtime).toContain('storage:storageRuntime(entry)');
    expect(runtime).toContain('window.sessionStorage');
    expect(runtime).toContain('typeroll.extension-preview');
    expect(runtime).toContain('preview:entry.descriptor.installation.preview===true');
    expect(runtime).toContain('X-Typeroll-Extension-Token');
    expect(runtime).toContain('credentials:"omit"');
    expect(runtime).toContain('__TYPEROLL_EXTENSION_PATH_CONTEXT__');
    expect(() => new Function(runtime)).not.toThrow();
  });

  it('keeps site navigation inside the current deploy or preview', () => {
    expect(resolveExtensionSiteUrl(
      'https://moveria.example',
      '/flyttfirmeoffert/?step=2#form',
    )).toBe('https://moveria.example/flyttfirmeoffert/?step=2#form');

    expect(resolveExtensionSiteUrl(
      'https://app.typeroll.com',
      '/flyttfirmeoffert/?step=2#form',
      { base_path: '/preview/moveria-staging', suffix: '?t=signed-preview' },
    )).toBe('https://app.typeroll.com/preview/moveria-staging/flyttfirmeoffert/?step=2&t=signed-preview#form');

    expect(() => resolveExtensionSiteUrl(
      'https://moveria.example',
      'https://attacker.example/',
    )).toThrow('root-relative');
  });

  it('binds opaque-preview storage and navigation to the declared parent shell', () => {
    const runtime = buildExtensionRuntimeScript(
      { runtime_version: '0.39.0', protocol_version: 3, installations: [] },
      {
        site_navigation: { base_path: '/preview/site-one', suffix: '?t=signed' },
        preview_bridge: {
          id: '12345678-1234-1234-1234-123456789abc',
          parent_origin: 'https://app.typeroll.com',
        },
      },
    );
    expect(runtime).toContain('event.source!==parent');
    expect(runtime).toContain('event.origin!==host.preview_bridge.parent_origin');
    expect(runtime).toContain('action:"storage.ready"');
    expect(runtime).toContain('action:"site.navigate"');
    expect(runtime).toContain('Preview bridge handshake timed out');
    expect(runtime).toContain('Extension preview bridge is unavailable; site navigation cannot be completed');
    expect(runtime).toContain('Extension preview bridge is unavailable; preview storage cannot be accessed');
    expect(runtime).toContain('previewBridgeReady=await initializePreviewBridge()');
    expect(runtime).toContain('Promise.resolve(false)');
    expect(runtime).not.toContain('window.name');
    expect(() => new Function(runtime)).not.toThrow();
  });

});

describe('extension scopes', () => {
  it('intersects granted scopes with the current site permission', () => {
    const granted = ['content:read', 'content:write', 'submissions:read'] as const;
    expect(effectiveExtensionScopes(granted, 'read')).toEqual(['content:read']);
    expect(effectiveExtensionScopes(granted, 'write')).toEqual(['content:read', 'content:write']);
    expect(effectiveExtensionScopes(granted, 'admin')).toEqual([...granted]);
  });
});

describe('extension renderer capabilities', () => {
  it('advertises the executable runtime contract', () => {
    expect(SITE_TEMPLATE_CAPABILITIES).toMatchObject({
      template_capabilities_version: '0.58.0',
      supports_responsive_image_framing: true,
      supports_shared_body_heading_scale: true,
      supports_site_responsive_breakpoints: true,
      supports_prose_typography: true,
      supports_breadcrumb_labels: true,
      supports_post_card_action_layout: true,
      supports_extension_blocks: true,
      supports_extension_html_directive: true,
      supports_extension_html_partial_directive: true,
      supports_direct_extension_api: true,
      supports_extension_site_navigation: true,
      supports_extension_storage: true,
      supports_extension_form_bindings: true,
      supports_extension_form_actions: true,
      supports_extension_page_handoff: true,
      supports_extension_contracts: true,
      extension_protocol_version: 3,
      extension_runtime_version: '0.49.0',
      supports_extension_installation_config_api: true,
      supports_indexing_diagnostics: true,
      supports_migration_launch_report: true,
      extension_render_modes: ['bundled_component', 'embedded_app', 'contract_component'],
    });
  });
});


it('accepts bounded provider documentation and rejects unsafe URLs and unknown metadata', () => {
  const documentation = { url: 'https://vendor.example/docs/', agent_instructions: 'Read the guide first.' };
  expect(validateExtensionManifest({ ...quotePilotManifest, documentation }).valid).toBe(true);
  for (const patch of [{ url: 'http://vendor.example/docs/' }, { url: 'https://127.0.0.1/private' }, { agent_instructions: 'x'.repeat(16001) }, { secret: 'not-allowed' }]) {
    expect(validateExtensionManifest({ ...quotePilotManifest, documentation: { ...documentation, ...patch } }).valid).toBe(false);
  }
});

it('requires authenticated private guides to keep their instructions out of public manifests', () => {
  const documentation = { url: 'https://vendor.example/guides/1.0.0', access: 'installation' };
  expect(validateExtensionManifest({ ...quotePilotManifest, documentation }).valid).toBe(true);
  for (const patch of [{ access: 'hidden' }, { agent_instructions: 'Private product instructions' }]) {
    expect(validateExtensionManifest({ ...quotePilotManifest, documentation: { ...documentation, ...patch } }).valid).toBe(false);
  }
});

describe('ordinary form contributions',()=>{
  const candidate=()=>({...manifest(),permissions:[{scope:'forms:actions' as const,reason:'Receive selected completed fields'}],forms:{protocol:1 as const,path:'/forms',actions:[{id:'save-record',label:'Save record',config_fields:[{key:'field_map',label:'Field mapping',type:'json' as const,required:true}]}],option_sources:[{id:'available',label:'Available options'}]}});
  it('requires an approved API, explicit sensitive permission, valid identifiers and bounded contributions',()=>{
    expect(validateExtensionManifest(candidate()).errors).toEqual([]);
    for(const mutate of [
      (v:Record<string,any>)=>{v.permissions=[];},
      (v:Record<string,any>)=>{v.forms.path='https://unapproved.example/forms';},
      (v:Record<string,any>)=>{delete v.api;},
      (v:Record<string,any>)=>{v.forms.actions[0].config_fields[0].key='constructor';},
      (v:Record<string,any>)=>{v.forms.actions.push(v.forms.actions[0]);},
      (v:Record<string,any>)=>{v.forms.actions=Array.from({length:21},(_,i)=>({id:`action-${i}`,label:'Too many'}));},
    ]){const value=structuredClone(candidate());mutate(value);expect(validateExtensionManifest(value).errors.length).toBeGreaterThan(0);}
  });
});
