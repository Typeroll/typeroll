import { logError, logFailure } from './runtime/error-log';

// A tool that fails answers HTTP 200 with the error inside, so the request's
// status says nothing. Both the tools' own errors and those the protocol adds
// (an unknown tool, arguments that do not match) pass through the transport.

interface Message { id?: unknown; method?: string; params?: Record<string, any>; result?: any; error?: { code?: number; message?: string } }
interface Transport { send(message: any, options?: any): Promise<void>; onmessage?: (message: any, extra?: any) => void; onerror?: (error: Error) => void }
type SiteReader = (context: string) => { organizationId: string; siteId: string; version: string } | null;

const name = (value: unknown) => typeof value === 'string' && /^[\w.-]{1,100}$/.test(value) ? value : undefined;

/** What was called: names and the Site, never argument values. */
function callFields(message: Message, readSite: SiteReader): Record<string, unknown> {
  const args = message.params?.arguments && typeof message.params.arguments === 'object' ? message.params.arguments as Record<string, any> : {};
  const inner = args.arguments && typeof args.arguments === 'object' ? args.arguments as Record<string, unknown> : null;
  const tool = name(message.params?.name);
  const called = tool && /^(?:call_\w+_tool|describe_tool)$/.test(tool) ? name(args.name) : undefined;
  const context = typeof args.site_context === 'string' ? args.site_context : typeof inner?.site_context === 'string' ? inner.site_context : null;
  const site = context === null ? null : readSite(context);
  return {
    mcp_method: message.method, tool, ...(called ? { called } : {}),
    arguments: Object.keys(inner ?? args).map(key => name(key) ?? '?').slice(0, 40),
    ...(context === null ? {} : site ? { org_id: site.organizationId, site_id: site.siteId, version_id: site.version } : { site_context: 'refused' }),
  };
}

/** Log every error the connected server sends. Call after `server.connect(transport)`. */
export function logMcpErrors(transport: Transport, readSite: SiteReader): void {
  const calls = new Map<unknown, Message>();
  const receive = transport.onmessage?.bind(transport);
  transport.onmessage = (message: Message, extra) => {
    if (message.method && message.id !== undefined) calls.set(message.id, message);
    receive?.(message, extra);
  };
  const send = transport.send.bind(transport);
  transport.send = (message: Message, options) => {
    const call = message.id === undefined ? undefined : calls.get(message.id);
    if (message.error || message.result?.isError) {
      const text = message.error?.message ?? (message.result?.content as Array<{ type?: string; text?: string }> | undefined)?.find(part => part.type === 'text')?.text;
      logFailure('mcp_call_failed', text, { ...(call ? callFields(call, readSite) : {}), ...(message.error?.code !== undefined ? { code: message.error.code } : {}) });
    }
    if (message.id !== undefined) calls.delete(message.id);
    return send(message, options);
  };
  const failed = transport.onerror?.bind(transport);
  transport.onerror = error => { logError('mcp_transport_error', error); failed?.(error); };
}
