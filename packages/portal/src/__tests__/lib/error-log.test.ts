import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ts from 'typescript';
import { describeError, fallBack, identifyRequest, logClientError, logError, redactErrorText, withErrorLog, withMethodErrorLog } from '../../lib/runtime/error-log';
import { logMcpErrors } from '../../lib/mcp-error-log';

type Line = Record<string, any>;
let lines: Line[];
const raw: string[] = [];
beforeEach(() => {
  lines = []; raw.length = 0;
  for (const level of ['error', 'warn'] as const) vi.spyOn(console, level).mockImplementation((text: string) => { raw.push(text); lines.push({ level, ...JSON.parse(text) }); });
});
afterEach(() => { vi.restoreAllMocks(); });

const signedIn = { cookie: '__Secure-typeroll.session_token=never-log-me' };
const context = (headers: Record<string, string> = signedIn, routePattern = '/api/v1/sites/[siteId]/pages/[pageId]', params: Record<string, string> = { siteId: 'site-1', pageId: 'page-1' }) =>
  ({ request: new Request('https://portal.test/api/v1/sites/site-1/pages/page-1?secret=hidden', { method: 'PATCH', headers }), routePattern, params });
const wait = (task: Promise<unknown>) => task.then(() => {});

it('logs a refusal with its route, Site, person and reason, and returns it unchanged', async () => {
  const response = await withErrorLog(context(), async () => {
    identifyRequest({ user_id: 'person-1' });
    return Response.json({ error: 'The page was changed by editor@example.test', code: 'stale_page' }, { status: 409 });
  }, wait);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'The page was changed by editor@example.test', code: 'stale_page' });
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({ level: 'warn', event: 'request_failed', status: 409, method: 'PATCH', route: '/api/v1/sites/[siteId]/pages/[pageId]',
    site_id: 'site-1', page_id: 'page-1', user_id: 'person-1', code: 'stale_page', message: 'The page was changed by [email]' });
  expect(raw.join()).not.toMatch(/never-log-me|hidden|example\.test/);
});

it('ties the cause of a 5xx to the request it answered', async () => {
  await withErrorLog(context(), async () => {
    logError('request_error', new TypeError('bucket is undefined'));
    return Response.json({ error: 'Saving failed' }, { status: 500 });
  }, wait);
  expect(lines.map(line => [line.level, line.event])).toEqual([['error', 'request_error'], ['error', 'request_failed']]);
  expect(lines[0]).toMatchObject({ name: 'TypeError', message: 'bucket is undefined', site_id: 'site-1' });
  expect(lines[0]!.request_id).toBe(lines[1]!.request_id);
});

it('logs and rethrows what nothing caught', async () => {
  await expect(withErrorLog(context(), async () => { throw new Error('boom'); }, wait)).rejects.toThrow('boom');
  expect(lines[0]).toMatchObject({ event: 'request_crashed', message: 'boom', route: '/api/v1/sites/[siteId]/pages/[pageId]' });
});

it('logs a page that stops while it is being written', async () => {
  const html = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('<p>')); }, pull(controller) { controller.error(new Error('component failed')); } });
  const response = await withErrorLog(context(), async () => new Response(html, { headers: { 'content-type': 'text/html' } }), wait);
  await expect(response.text()).rejects.toThrow('component failed');
  expect(lines[0]).toMatchObject({ event: 'page_render_failed', message: 'component failed', status: 200, site_id: 'site-1' });
});

it('leaves out scanners and signed-out visitors, and nothing else', async () => {
  const answer = async (status: number, at: ReturnType<typeof context>) => { lines = []; await withErrorLog(at, async () => new Response('No', { status }), wait); return lines.length; };
  expect(await answer(404, context({}, '/404'))).toBe(0);
  expect(await answer(401, context({}))).toBe(0);
  expect(await answer(404, context({}))).toBe(1);
  expect(await answer(404, context(signedIn, '/404'))).toBe(1);
  expect(await answer(401, context({ authorization: 'Bearer expired' }))).toBe(1);
  expect(await answer(401, context({}, '/api/auth/[...all]', { all: 'sign-in/email' }))).toBe(1);
  expect(lines[0]).toMatchObject({ step: 'sign-in' });
  expect(await answer(500, context({}, '/404'))).toBe(1);
  expect(await answer(200, context())).toBe(0);
});

it('does not log a route parameter that may be a secret', async () => {
  await withErrorLog(context(signedIn, '/join/[token]', { token: 'invite-secret', siteId: 'not an id' }), async () => new Response('Gone', { status: 410 }), wait);
  expect(raw.join()).not.toMatch(/invite-secret|not an id/);
  expect(lines[0]).toMatchObject({ route: '/join/[token]', status: 410, message: 'Gone' });
});

it('removes credentials, addresses and query strings from messages', () => {
  const text = redactErrorText('GET https://x.test/a?sig=abc failed for a.b@example.test with Bearer abc.def, typeroll_live_abcdefgh.secret and password=hunter2 {"token":"zzz"}');
  expect(text).toBe('GET https://x.test/a?[redacted] failed for [email] with Bearer [redacted], [credential] and password=[redacted] {"token":"[redacted]"}');
  expect(redactErrorText('x'.repeat(2000))).toHaveLength(500);
  expect(describeError('plain')).toEqual({ message: 'plain' });
});

it('names the step that was skipped and keeps the replacement value', async () => {
  expect(await Promise.reject(new Error('store down')).catch(fallBack('members/list', []))).toEqual([]);
  expect(lines[0]).toMatchObject({ level: 'warn', event: 'step_skipped', step: 'members/list', message: 'store down' });
});

it('logs what an internal API throws, synchronously or not', async () => {
  const api = withMethodErrorLog({ read: async () => { throw new Error('denied'); }, fine: () => 7 }, 'operator_api_failed');
  expect(api.fine()).toBe(7);
  await expect(api.read()).rejects.toThrow('denied');
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({ event: 'operator_api_failed', operation: 'read' });
});

it('accepts only known, checked fields from a browser', () => {
  logClientError({ kind: 'error', message: 'x is not a function', route: '/app/sites/[siteId]/pages', site_id: 'site 1', line: 12, column: 'a', password: 'hunter2', stack: 'at f (https://p.test/a.js?v=1)' });
  expect(lines[0]).toMatchObject({ event: 'browser_error', kind: 'error', page: '/app/sites/[siteId]/pages', line: 12, message: 'x is not a function' });
  expect(lines[0]).not.toHaveProperty('site_id');
  expect(raw.join()).not.toMatch(/hunter2|v=1/);
});

it('logs an assistant tool error that HTTP reports as 200, with argument names only', async () => {
  const sent: unknown[] = [];
  const transport: Parameters<typeof logMcpErrors>[0] = { send: async message => { sent.push(message); }, onmessage: () => {} };
  logMcpErrors(transport, value => value === 'good' ? { organizationId: 'org-1', siteId: 'site-1', version: 'main' } : null);
  const call = (id: number, site_context: string) => transport.onmessage!({ jsonrpc: '2.0', id, method: 'tools/call',
    params: { name: 'call_write_tool', arguments: { site_context, name: 'update_page', arguments: { title: 'Private title' } } } });
  const failed = (id: number) => ({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: 'Missing, expired or miscopied site_context.' }] } });
  call(1, 'good'); await transport.send(failed(1));
  call(2, 'mangled'); await transport.send(failed(2));
  call(3, 'good'); await transport.send({ jsonrpc: '2.0', id: 3, result: { content: [] } });
  call(4, 'good'); await transport.send({ jsonrpc: '2.0', id: 4, error: { code: -32602, message: 'Unknown tool' } });
  expect(sent).toHaveLength(4);
  expect(lines).toHaveLength(3);
  expect(lines[0]).toMatchObject({ event: 'mcp_call_failed', tool: 'call_write_tool', called: 'update_page', arguments: ['title'], org_id: 'org-1', site_id: 'site-1', message: 'Missing, expired or miscopied site_context.' });
  expect(lines[1]).toMatchObject({ site_context: 'refused' });
  expect(lines[2]).toMatchObject({ code: -32602, message: 'Unknown tool' });
  expect(raw.join()).not.toMatch(/Private title|mangled/);
});

// ── Guards over the source ────────────────────────────────────────────────

const root = path.resolve(import.meta.dirname, '../..');
function sources(dir: string, pattern: RegExp): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
    ? entry.name === '__tests__' ? [] : sources(path.join(dir, entry.name), pattern) : pattern.test(entry.name) ? [path.join(dir, entry.name)] : []);
}

it('every catch that answers with a server error logs or throws its cause', () => {
  const silent: string[] = [];
  let checked = 0;
  for (const file of [...sources(path.join(root, 'lib'), /\.ts$/), ...sources(path.join(root, 'pages'), /\.ts$/), path.join(root, 'middleware.ts')]) {
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (ts.isCatchClause(node)) {
        const text = node.block.getText(source);
        if (/\b50[0-4]\b/.test(text)) {
          checked++;
          if (!/console\.(error|warn)\(|\blog[A-Z]\w*\(|\bthrow\b/.test(text)) silent.push(`${path.relative(root, file)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  expect(checked).toBeGreaterThan(50);
  // The provider's answer is returned to the sender, which logs it (email/delivery.ts).
  expect(silent.filter(place => !place.startsWith('lib/email/providers/smtp.ts'))).toEqual([]);
});

it('no browser module reaches the server log, which needs Node', () => {
  const resolve = (from: string, specifier: string) => !specifier.startsWith('.') ? null
    : ['', '.ts', '.tsx', '/index.ts'].map(end => path.resolve(path.dirname(from), specifier) + end).find(file => fs.existsSync(file) && fs.statSync(file).isFile()) ?? null;
  const imports = (file: string, text: string) => {
    const found: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node)) {
        const clause = node.importClause, names = clause?.namedBindings;
        const typesOnly = clause?.isTypeOnly || (clause && !clause.name && names && ts.isNamedImports(names) && names.elements.length > 0 && names.elements.every(element => element.isTypeOnly));
        if (!typesOnly) found.push((node.moduleSpecifier as ts.StringLiteral).text);
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && !node.isTypeOnly) found.push((node.moduleSpecifier as ts.StringLiteral).text);
      else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteral(node.arguments[0]!)) found.push(node.arguments[0].text);
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
    return found.flatMap(specifier => resolve(file, specifier) ?? []);
  };
  const reached = new Set<string>(), queue: string[] = [];
  const add = (file: string | null) => { if (file && !reached.has(file)) { reached.add(file); queue.push(file); } };
  for (const file of sources(root, /\.astro$/)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const script of text.matchAll(/<script(?![^>]*is:inline)[^>]*>([\s\S]*?)<\/script>/g)) imports(file, script[1]!).forEach(add);
    for (const island of text.matchAll(/<([A-Z]\w*)[^>]*client:/g)) {
      const specifier = new RegExp(`import ${island[1]} from '([^']+)'`).exec(text)?.[1];
      if (specifier) add(resolve(file, specifier));
    }
  }
  while (queue.length) { const file = queue.shift()!; if (/\.tsx?$/.test(file)) imports(file, fs.readFileSync(file, 'utf8')).forEach(add); }
  expect(reached.size).toBeGreaterThan(100);
  expect([...reached].map(file => path.relative(root, file))).not.toContain('lib/runtime/error-log.ts');
});
