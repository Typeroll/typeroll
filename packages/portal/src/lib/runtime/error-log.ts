import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

// One structured line per error, wherever it happens (docs/error-logging.md).
//
// A line says what failed, where and for which Site, with the reason. It never
// holds request bodies, argument values, raw addresses, email addresses or
// credentials: ids come from known route parameters, and every message passes
// through redactErrorText.

type Fields = Record<string, unknown>;
interface RequestRecord { id: string; fields: Fields; identity: Fields }
const requests = new AsyncLocalStorage<RequestRecord>();

const MESSAGE_LIMIT = 500;
const BODY_LIMIT = 4096;

/** Text that may enter the log: no query strings, email addresses or credentials. */
export function redactErrorText(text: string, limit = MESSAGE_LIMIT): string {
  return text.slice(0, limit * 4)
    .replace(/(https?:\/\/[^\s?"'`]+)\?[^\s"'`]*/g, '$1?[redacted]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [redacted]')
    .replace(/\b(?:typeroll_live_|trm1_|tri_|trc_|tre_|sk-|ghp_|ghs_|github_pat_|eyJ)[A-Za-z0-9._~+/=-]{6,}/g, '[credential]')
    .replace(/\b(password|passwd|secret|token|api[_-]?key|authorization|cookie)(["']?\s*[:=]\s*["']?)[^\s"',;&}]+/gi, '$1$2[redacted]')
    .replace(/[^\s@<>"'`(),;:=]+@[^\s@<>"'`(),;:=]+\.[^\s@<>"'`(),;:=]+/g, '[email]')
    .slice(0, limit);
}

/** What an error says about itself, without secrets. */
export function describeError(error: unknown): Fields {
  const value = error as { name?: unknown; message?: unknown; code?: unknown; status?: unknown; stack?: unknown; cause?: unknown; constructor?: { name?: unknown } } | null | undefined;
  if (!value || typeof value !== 'object') return { message: redactErrorText(String(error)) };
  const name = value.name === 'Error' && typeof value.constructor?.name === 'string' ? value.constructor.name : value.name;
  const cause = value.cause as { message?: unknown } | undefined;
  return {
    name: typeof name === 'string' ? name : 'unknown',
    message: redactErrorText(typeof value.message === 'string' ? value.message : 'no message'),
    ...(typeof value.code === 'string' || typeof value.code === 'number' ? { code: value.code } : {}),
    ...(typeof value.status === 'number' ? { error_status: value.status } : {}),
    ...(typeof cause?.message === 'string' ? { cause: redactErrorText(cause.message) } : {}),
    ...(typeof value.stack === 'string' ? { stack: redactErrorText(value.stack.split('\n').filter(line => /^\s+at /.test(line)).slice(0, 6).join('\n'), 1000) } : {}),
  };
}

function write(level: 'error' | 'warn', event: string, fields: Fields): void {
  const request = requests.getStore();
  try {
    console[level](JSON.stringify({ event, ...(request ? { request_id: request.id, ...request.fields, ...request.identity } : {}), ...fields }));
  } catch { console[level](JSON.stringify({ event, message: 'The error could not be written' })); }
}

/** An error that changes what the caller gets, or that stops background work. */
export function logError(event: string, error: unknown, fields: Fields = {}): void {
  write('error', event, { ...fields, ...describeError(error) });
}

/** An error the work goes on without, or that a later attempt repeats. */
export function logWarning(event: string, error: unknown, fields: Fields = {}): void {
  write('warn', event, { ...fields, ...describeError(error) });
}

/** A failure recorded as a result instead of thrown; `warn` for one that describes the caller's situation, not a fault. */
export function logFailure(event: string, message: string | null | undefined, fields: Fields = {}, level: 'error' | 'warn' = 'error'): void {
  write(level, event, { ...fields, message: redactErrorText(message || 'no message') });
}

/** An error a browser reports (pages/api/client-errors.ts). Every value is untrusted: known fields only, checked and cut. */
export function logClientError(report: Fields): void {
  const text = (value: unknown, limit: number) => typeof value === 'string' && value ? redactErrorText(value, limit) : undefined;
  const number = (value: unknown) => Number.isSafeInteger(value) ? value : undefined;
  const matching = (value: unknown, pattern: RegExp) => typeof value === 'string' && pattern.test(value) ? value : undefined;
  write('error', 'browser_error', {
    kind: matching(report.kind, /^(?:error|rejection|resource)$/) ?? 'unknown',
    page: matching(report.route, /^\/[\w./[\]-]{0,200}$/), site_id: matching(report.site_id, /^[\w.-]{1,128}$/),
    name: text(report.name, 80), message: text(report.message, MESSAGE_LIMIT) ?? 'no message',
    source: text(report.source, 200), line: number(report.line), column: number(report.column), stack: text(report.stack, 1500),
  });
}

/** Why a step was left out. `step` is `file/function/call`. */
export function logSkipped(step: string, error: unknown): void {
  logWarning('step_skipped', error, { step });
}

/** For `.catch()`: the work goes on without this step, and the log says why it failed. */
export function ignoreError(step: string): (error: unknown) => undefined {
  return error => { logSkipped(step, error); return undefined; };
}

/** For `.catch()`: the work goes on with `value`, and the log says why the real one is missing. */
export function fallBack<T>(step: string, value: T): (error: unknown) => T {
  return error => { logSkipped(step, error); return value; };
}

/** Who the request acts as, once that is known. Ids only. */
/** The request being served, as an object that lives exactly as long as it; undefined outside a request. */
export function currentRequestScope(): object | undefined {
  return requests.getStore();
}

export function identifyRequest(identity: { user_id?: string; key?: string }): void {
  const request = requests.getStore();
  if (request) Object.assign(request.identity, identity);
}

// Route parameters that name a thing. Others (`token`, `slug`, `linkId`, …) may be secrets or free text.
const ROUTE_IDS: Record<string, string> = {
  orgId: 'org_id', org: 'org_id', siteId: 'site_id', pageId: 'page_id', deployId: 'job_id', jobId: 'job_id', mediaId: 'media_id', formId: 'form_id',
  submissionId: 'submission_id', contentType: 'content_type', recordId: 'record_id', entryId: 'entry_id', menuId: 'menu_id', templateId: 'template_id',
  snippetId: 'snippet_id', styleId: 'style_id', typeId: 'type_id', taxonomyId: 'taxonomy_id', termId: 'term_id', fontId: 'font_id', redirectId: 'redirect_id',
  appId: 'app_id', toolId: 'tool_id', extensionId: 'extension_id', installationId: 'installation_id', workflowId: 'workflow_id', transferId: 'transfer_id',
  versionId: 'version_id', messageId: 'message_id', queueId: 'queue_id', receiptId: 'receipt_id', agentId: 'agent_id', provider: 'provider', action: 'action',
};

export interface LoggedRequest { request: Request; routePattern?: string; params?: Record<string, string | undefined> }

function requestFields({ request, routePattern, params = {} }: LoggedRequest): Fields {
  const fields: Fields = { method: request.method, route: routePattern ?? 'unknown' };
  for (const [name, field] of Object.entries(ROUTE_IDS)) {
    const value = params[name];
    if (value && /^[\w.-]{1,128}$/.test(value)) fields[field] = value;
  }
  // The sign-in routes share one file; their first path segment names the step.
  if (routePattern?.startsWith('/api/auth/[')) fields.step = /^[a-z-]{1,40}/.exec(params.all ?? '')?.[0];
  const client = request.headers.get('user-agent');
  if (client) fields.client = redactErrorText(client, 120);
  return fields;
}

const hasCredential = (request: Request) => request.headers.has('authorization') || /(?:^|[;.\s])session_token=|(?:^|;\s*)typeroll_session=/.test(request.headers.get('cookie') ?? '');

/** Scanners and signed-out visitors: an unknown address, or a request without any credential where one is needed. */
function expectedRefusal(context: LoggedRequest, status: number): boolean {
  if (hasCredential(context.request)) return false;
  if (status === 404) return !context.routePattern || context.routePattern === '/404';
  return status === 401 && !context.routePattern?.startsWith('/api/auth/');
}

async function readStart(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (text.length < BODY_LIMIT) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } finally { void reader.cancel().catch(() => {}); }
  return text.slice(0, BODY_LIMIT);
}

/** The reason a refusal gives its caller: `error`, `code` and `field` of a JSON answer, or a short text. */
async function responseReason(response: Response): Promise<Fields> {
  const type = response.headers.get('content-type') ?? '';
  if (!response.body || !/json|text\/plain/i.test(type)) return {};
  const text = await readStart(response);
  try {
    const body = JSON.parse(text) as Record<string, any>;
    const error = body.error ?? body.message;
    const message = typeof error === 'string' ? error : typeof error?.message === 'string' ? error.message : undefined;
    const description = typeof body.error_description === 'string' ? body.error_description : undefined;
    const code = body.code ?? error?.code;
    return { ...(message ? { message: redactErrorText(description ? `${message}: ${description}` : message) } : {}),
      ...(typeof code === 'string' || typeof code === 'number' ? { code } : {}), ...(typeof body.field === 'string' ? { field: body.field } : {}) };
  } catch { return text ? { message: redactErrorText(text) } : {}; }
}

/** A page that stops while it is being written already answered 200; only its stream knows. */
function watchPage(response: Response): Response {
  if (!response.body || !/^\s*text\/html\b/i.test(response.headers.get('content-type') ?? '')) return response;
  const request = requests.getStore();
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await reader.read();
        if (done) controller.close(); else controller.enqueue(value);
      } catch (error) {
        const log = () => logError('page_render_failed', error, { status: response.status });
        if (request) requests.run(request, log); else log();
        controller.error(error);
      }
    },
    cancel: reason => reader.cancel(reason),
  });
  return new Response(body, response);
}

/**
 * Logs every answer of 400 and up, and everything thrown on the way to one.
 * `after` keeps the reading of the reason alive without delaying the answer.
 */
export async function withErrorLog(context: LoggedRequest, work: () => Promise<Response>, after: (task: Promise<unknown>) => void | Promise<void>): Promise<Response> {
  // Read now: rendering another page in place of this one changes the context.
  const seen: LoggedRequest = { request: context.request, routePattern: context.routePattern, params: { ...context.params } };
  return requests.run({ id: randomUUID(), fields: requestFields(seen), identity: {} }, async () => {
    let response: Response;
    try { response = await work(); }
    catch (error) { logError('request_crashed', error); throw error; }
    if (response.status < 400) return watchPage(response);
    if (expectedRefusal(seen, response.status)) return response;
    const status = response.status;
    let reason: Promise<Fields>;
    try { reason = responseReason(response.clone()); } catch { reason = Promise.resolve({}); }
    await after(reason.catch(() => ({})).then(fields => write(status >= 500 ? 'error' : 'warn', 'request_failed', { status, ...fields })));
    return response;
  });
}

/** Every method of an internal API logs what it throws, then throws it on. */
export function withMethodErrorLog<T extends object>(api: T, event: string): T {
  return new Proxy(api, {
    get(target, name) {
      const value = Reflect.get(target, name, target);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const failed = (error: unknown): never => { logError(event, error, { operation: String(name) }); throw error; };
        try {
          const result = value.apply(target, args);
          return result instanceof Promise ? result.catch(failed) : result;
        } catch (error) { return failed(error); }
      };
    },
  });
}
