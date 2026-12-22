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

/** Format an arbitrary result as MCP tool output. Pretty-print JSON because
 *  Claude renders code blocks well and we want the model to see structured
 *  shapes, not blobby unfolded strings. */
export function ok(data: unknown): ToolResult {
  return {
    content: [
      {
        type: 'text',
        text: typeof data === 'string' ? data : JSON.stringify(data, null, 2),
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
