// Shared helpers for tool handlers.

import { z } from 'zod';
import { ApiError, type TyperollClient } from '../client.js';

export interface ToolDeps {
  client: TyperollClient;
  /** The siteId every tool will operate against. Resolved once at server
   *  startup from `TYPEROLL_SITE_ID` env var (if present) or by calling
   *  `GET /v1/sites` and picking the single result. */
  siteId: string;
}

export type ToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
};

/**
 * Said beside a `visibility` that waits for a site's first publication. The
 * answer of a write knows that the site was never published but not whether
 * it can be: publishing readiness reads the organization's connections, the
 * build engine and the site's saved content, too much for every write. The
 * answer therefore names the tool that checks it.
 */
export const FIRST_PUBLICATION_SETUP = {
  checked: false,
  tool: 'read_publishing_readiness',
  message: 'This site has never been published, and this answer did not check whether it can be. Call read_publishing_readiness once: `ready` says whether publishing is set up, `required` lists what is missing (code, message, settings_url). Editing and previews work without it.',
} as const;

const VISIBILITY_KEYS = ['visibility', 'results', 'pages', 'pages_by_id'] as const;

/** Whether an answer holds a visibility that waits for the site's first publication. */
export function waitsForFirstPublication(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== 'object' || depth > 4) return false;
  if (Array.isArray(value)) return value.some(item => waitsForFirstPublication(item, depth + 1));
  const record = value as Record<string, unknown>;
  const site = record.site as { published_at?: unknown; publishing_now?: unknown } | null | undefined;
  if (record.state === 'waiting' && site && typeof site === 'object' && site.published_at === null && site.publishing_now !== true) return true;
  // pages_by_id is a map of pages; every other key holds a visibility or a list of rows.
  return VISIBILITY_KEYS.some(key => key === 'pages_by_id' && record[key] && typeof record[key] === 'object'
    ? Object.values(record[key] as object).some(item => waitsForFirstPublication(item, depth + 1))
    : waitsForFirstPublication(record[key], depth + 1));
}

/** Format an arbitrary result as MCP tool output. Pretty-print JSON because
 *  Claude renders code blocks well and we want the model to see structured
 *  shapes, not blobby unfolded strings. */
export function ok(data: unknown): ToolResult {
  const answer = data && typeof data === 'object' && !Array.isArray(data) && !('publishing_setup' in data) && waitsForFirstPublication(data)
    ? { ...data, publishing_setup: FIRST_PUBLICATION_SETUP } : data;
  return {
    content: [
      {
        type: 'text',
        text: typeof answer === 'string' ? answer : JSON.stringify(answer, null, 2),
      },
    ],
  };
}

/** Turn an API error into a structured tool error. Preserves the status
 *  code so the agent can decide between "retry" and "give up". */
export function fail(err: unknown): ToolResult {
  if (err instanceof ApiError) {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              error: err.message,
              status: err.status,
              body: err.body,
            },
            null,
            2,
          ),
        },
      ],
      isError: true,
    };
  }
  return {
    content: [
      { type: 'text', text: `Unexpected error: ${err instanceof Error ? err.message : String(err)}` },
    ],
    isError: true,
  };
}

/** Tool definition shape consumed by index.ts when registering. */
export interface ToolDef<Input extends z.ZodRawShape | undefined = Record<string, z.ZodType<any>> | undefined> {
  name: string;
  description: string;
  inputSchema?: Input;
  /** When true the tool operates without a site context — in multi-site
   *  (hosted) mode the server does NOT inject/validate a `site_id` arg for
   *  it. Used by the skill-discovery tools, which are pure local file reads
   *  that don't touch the REST API or any particular site. */
  noSite?: boolean;
  handler: (
    args: Input extends z.ZodRawShape ? (string extends keyof Input ? Record<string, any> : z.output<z.ZodObject<Input>>) : Record<string, never>,
    deps: ToolDeps,
  ) => Promise<ToolResult>;
}

/** Convenience to wrap a handler so all API errors become structured tool
 *  errors instead of throwing — Claude Code displays the result more
 *  usefully when isError is set. */
export function withErrorBoundary<T extends z.ZodRawShape | undefined>(
  handler: ToolDef<T>['handler'],
): ToolDef<T>['handler'] {
  return async (args, deps) => {
    try {
      return await handler(args, deps);
    } catch (err) {
      return fail(err);
    }
  };
}

/**
 * Incident 2026-12-21: an editor's change waited unsaved in a draft. When an
 * editor asks for a change, the agent saves it and passes on what visitors see now:
 * some records are public as soon as they are saved, everything else waits for a
 * publication, and only the answer of the write (`visibility`) knows which.
 */
export const SAVE_WHEN_ASKED = ' When an editor asked for this change, save it in the same call (save:true) and tell them what visitors see, from `visibility.message` in the answer; leave it unsaved only when they want to review a draft first. An unsaved write answers with the warning working_copy_unsaved (what is unsaved and how to save it).';

/** The same for tools without a save flag (block tools): commit_working_copy saves. */
export const COMMIT_WHEN_ASKED = ' The edit lands in the unsaved draft and the answer carries the warning working_copy_unsaved. When an editor asked for the change, call commit_working_copy for the page or partial once your edits are done, and tell them what visitors see, from `visibility.message` in its answer.';

/** The `save` flag of a draft-writing tool. */
export const SAVE_PARAM_DESCRIPTION = 'SAVE (commit) the draft in the same call. Use it when the editor asked for the change; `visibility` in the answer says what visitors see then. Without it the change stays in the unsaved draft (warning working_copy_unsaved) until commit_working_copy.';

/** Shared zod fragment for the optional `version` parameter. */
/**
 * MCP writes Page field values with the same authority as an editor in the
 * portal. Only a value the listed business set itself needs a stated reason.
 */
export const writeAuthority = {
  override_reason: z.string().max(500).optional().describe('Why a value the listed business set itself (through its edit link) is being replaced. Required only for those values, as in the portal; the write otherwise returns 409 naming the field.'),
};

export const versionParam = z
  .string()
  .optional()
  .describe('Branch id to target. Omit for main. An id that does not name a version of this Site is refused with 404 — it is never answered about main instead.');
