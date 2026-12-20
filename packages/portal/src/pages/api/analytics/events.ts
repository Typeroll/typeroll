// Public, first-party Analytics event intake. Published sites receive a
// site-bound HMAC token at build time. The endpoint accepts only events that
// match an enabled Analytics event rule; arbitrary event names, fields,
// destinations, and personal data never reach storage.

import { fallBack } from '../../../lib/runtime/error-log';
import { analyticsEventRules } from "../../../lib/apps/analytics-event-policy";
import type { APIRoute } from "astro";
import { paths, siteTransferFrozen } from "@typeroll/shared";
import { closeFormWriteFence, openFormWriteFence } from "../../../lib/forms/write-fence";
import { siteForToken } from "../../../lib/site-transfer/forwarding";
import type { AnalyticsEvent, Site, SiteApps } from "@typeroll/shared";
import { getStore } from "../../../lib/datastore";
import {
  cleanupExpiredAnalyticsEvents,
  verifyAnalyticsEventToken,
} from "../../../lib/apps/analytics-events";
import { clientIp, rateLimit } from "../../../lib/rate-limit";
import { BodyTooLargeError, readBoundedBody } from "../../../lib/forms/request-body";

const MAX_BODY_BYTES = 8 * 1024;
const MAX_VALUE_LENGTH = 1024;
const RETENTION_DAYS = 90;
const EVENT_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

export const OPTIONS: APIRoute = () =>
  new Response(null, { status: 204, headers: corsHeaders });

function response(status: number): Response {
  return new Response(null, { status, headers: corsHeaders });
}

function allowedOrigin(request: Request, site: Site & { id: string }, previousHosts: string[] = []): boolean {
  const raw = request.headers.get("origin");
  if (!raw) return false;
  let host: string;
  try {
    const origin = new URL(raw);
    if (
      origin.protocol !== "https:" &&
      origin.hostname !== "localhost" &&
      origin.hostname !== "127.0.0.1"
    )
      return false;
    host = origin.hostname.toLowerCase();
  } catch {
    return false;
  }
  const exact = new Set(
    [site.domain, site.domain_alias, site.hosting_config?.fallback_subdomain, ...previousHosts]
      .filter((value): value is string => Boolean(value))
      .map((value) => value.toLowerCase()),
  );
  if (exact.has(host)) return true;
  const project = site.hosting_config?.pages_project?.toLowerCase();
  if (
    project &&
    (host === `${project}.pages.dev` || host.endsWith(`.${project}.pages.dev`))
  )
    return true;
  const base = (process.env.SITES_BASE_DOMAIN ?? "")
    .replace(/^https?:\/\//, "")
    .replace(/\/$/, "")
    .toLowerCase();
  const label = (site.slug ?? site.id).toLowerCase();
  if (base && host === `${label}.${base}`) return true;
  return (
    process.env.NODE_ENV !== "production" &&
    (host === "localhost" || host === "127.0.0.1")
  );
}

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) return response(413);

  let socketAddress: string | undefined;
  try { socketAddress = clientAddress; } catch { socketAddress = undefined; }
  const ip = clientIp(request.headers, socketAddress);
  const ipLimit = await rateLimit(`analytics-events-ip:${ip}`, 120, 60_000);
  if (!ipLimit.allowed) return response(429);

  // Content-Length is optional (chunked bodies), so bound the bytes read.
  let raw = "";
  try {
    raw = new TextDecoder().decode(await readBoundedBody(request, MAX_BODY_BYTES));
  } catch (error) {
    if (error instanceof BodyTooLargeError) return response(413);
    return response(400);
  }
  if (!raw) return response(400);
  let body: {
    token?: string;
    event?: {
      name?: string;
      funnel_id?: string;
      destination?: string;
      path?: string;
      attribution?: Record<string, unknown>;
    };
  };
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    return response(400);
  }

  const verified = verifyAnalyticsEventToken(body.token ?? "");
  if (!verified) return response(403);

  const store = getStore();
  // After a site transfer the token names where the site was; the source's
  // pages keep sending from its hosts until the target publishes
  // (lib/site-transfer/forwarding.ts).
  const located = await siteForToken<Site>(verified.orgId, verified.siteId);
  if (!located) return response(403);
  if (siteTransferFrozen(located.site)) return response(503);
  const token = { ...verified, orgId: located.orgId, siteId: located.siteId };
  const site = located.site;
  const appsDoc = await store.getDoc<SiteApps>(paths.apps(token.orgId, token.siteId));
  if (!allowedOrigin(request, site, located.previousHosts)) return response(403);
  if (!appsDoc?.apps?.analytics?.enabled) return response(404);
  const rules = analyticsEventRules(appsDoc.apps.analytics.config?.event_rules ?? []);
  const event = body.event;
  if (!rules || !event || !event.name || !EVENT_RE.test(event.name)) return response(400);
  const rule = rules.find(candidate => candidate.id === event.funnel_id && candidate.name === event.name && candidate.destination === event.destination);
  if (!rule) return response(400);
  if (
    typeof event.path !== "string" ||
    !event.path.startsWith("/") ||
    event.path.length > 500
  )
    return response(400);
  if (rule.page_paths?.length && !rule.page_paths.includes(event.path))
    return response(400);

  const allowedParameters = new Map(
    rule.parameters.map((parameter) => [
      parameter.name,
      parameter.max_length ?? 255,
    ]),
  );
  const attribution: Record<string, string> = {};
  if (
    event.attribution &&
    typeof event.attribution === "object" &&
    !Array.isArray(event.attribution)
  ) {
    for (const [key, value] of Object.entries(event.attribution)) {
      const limit = allowedParameters.get(key);
      if (
        !limit ||
        typeof value !== "string" ||
        !value ||
        value.length > Math.min(limit, MAX_VALUE_LENGTH)
      )
        continue;
      if (/[\u0000-\u001f\u007f]/.test(value)) continue;
      attribution[key] = value;
    }
  }

  const siteLimit = await rateLimit(
    `analytics-events-site:${token.orgId}:${token.siteId}`,
    2_000,
    60_000,
    { scope: `organizations/${token.orgId}/sites/${token.siteId}` },
  );
  if (!siteLimit.allowed) return response(429);
  const cleanupLimit = await rateLimit(
    `analytics-events-cleanup:${token.orgId}:${token.siteId}`,
    1,
    60 * 60_000,
    { scope: `organizations/${token.orgId}/sites/${token.siteId}` },
  );
  if (cleanupLimit.allowed)
    await cleanupExpiredAnalyticsEvents(store, token.orgId, token.siteId);
  const now = new Date();
  const stored: Omit<AnalyticsEvent, "id"> = {
    name: event.name,
    funnel_id: rule.id,
    destination: event.destination!,
    path: event.path,
    attribution,
    created_at: now.toISOString(),
    expires_at: new Date(
      now.getTime() + RETENTION_DAYS * 86_400_000,
    ).toISOString(),
  };
  // Under a write fence, so a transfer that froze the site after the check above either waits for this write or refuses it.
  const fence = await openFormWriteFence(token.orgId, token.siteId).catch(fallBack('events/POST/openFormWriteFence', null));
  if (!fence || !fence.open) return response(503);
  try { await store.addDoc(paths.analyticsEvents(token.orgId, token.siteId), stored); }
  finally { await closeFormWriteFence(fence.path); }
  return response(202);
};
