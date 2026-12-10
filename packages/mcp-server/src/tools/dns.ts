// DNS records of the zone that holds a site's own website domain, without a
// Cloudflare login. Wraps /api/v1/sites/{id}/dns/* and
// /api/v1/organization/dns; the routes enforce every rule (who may change
// records, protected records, scope, quota, versions, rate limits), the
// same as the portal.

import { z } from 'zod';
import { ok, withErrorBoundary, type ToolDef } from './helpers.js';

const RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'SRV', 'CAA'] as const;

const recordFields = {
  type: z.enum(RECORD_TYPES),
  name: z.string().describe('Relative to the domain (`@` for the domain itself, `mail`, `_dmarc`, `_sip._tcp`) or a full name inside it.'),
  content: z.string().optional().describe('A/AAAA: the address; CNAME/MX: the target host; TXT: the text. Not used by SRV and CAA.'),
  priority: z.number().int().min(0).max(65535).optional().describe('MX only.'),
  data: z.object({
    priority: z.number().int().optional(), weight: z.number().int().optional(), port: z.number().int().optional(), target: z.string().optional(),
    flags: z.number().int().optional(), tag: z.enum(['issue', 'issuewild', 'iodef']).optional(), value: z.string().optional(),
  }).optional().describe('SRV: priority, weight, port, target. CAA: flags, tag, value.'),
  ttl: z.number().int().optional().describe('1 for automatic (default), or 60–86400 seconds. Proxied records are always automatic.'),
  proxied: z.boolean().optional().describe('A, AAAA and CNAME only: route traffic through Cloudflare.'),
  comment: z.string().max(100).nullable().optional(),
};

const RULE = z.object({
  id: z.string().optional(),
  name: z.string().describe('`@`, a name such as `mail`, or `*.name` for every name below it (`*._domainkey`).'),
  types: z.array(z.enum(RECORD_TYPES)).optional(),
  content_prefix: z.string().optional().describe('Case-insensitive prefix of the value, e.g. `v=spf1`.'),
  record_id: z.string().optional().describe('Pin one record by id instead.'),
  reason: z.string().describe('Shown to people on the protected record.'),
});

export const dnsTools: ToolDef[] = [
  {
    name: 'read_site_dns',
    description: 'DNS of the selected site: state (available, dns_not_enabled, dns_external, dns_zone_pending, dns_partial_zone, dns_access_not_granted, dns_binding_stale, …) with a plain message and the action to take, the zone name and plan, the record quota (used, limit, level ok/warning/critical/full, reserve kept for Typeroll), the caller\'s access (view, edit, manage) and the protection rules. Organization owners and administrators, and site members with the dns capability. Read this before changing records.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client, siteId }) => ok(await client.get(siteId, 'dns'))),
  },
  {
    name: 'list_site_dns_records',
    description: 'Records of the site\'s zone the site reaches, with each record\'s protection (typeroll: Typeroll publishes the site through it; organization: protected by an organization rule; unsupported: a type not edited here; admin_only: CAA) and whether you may change it (editable). Pass each record\'s version back as record_version to update or delete it. Also returns the zone quota.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client, siteId }) => ok(await client.get(siteId, 'dns/records'))),
  },
  {
    name: 'create_site_dns_record',
    description: 'Add a DNS record to the site\'s domain: A, AAAA, CNAME, TXT, MX, SRV or CAA (CAA: organization owners and administrators only). Typical uses: MX/SPF/DKIM/DMARC for e-mail, verification TXT records, subdomains for other services. Records on the website, its www counterpart, redirect and media hosts, and certificate validation names are Typeroll\'s and refused (dns_record_protected), as are names outside the site\'s scope. Changes need a person\'s connection; API keys read only. Returns the record.',
    inputSchema: recordFields,
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, 'dns/records', args))),
  },
  {
    name: 'update_site_dns_record',
    description: 'Change a DNS record. Send the record_version list_site_dns_records returned (each record\'s version); if someone changed the record since, the change is refused with dns_record_version_conflict and the current record. The type stays the same. Returns the record and the previous value (offer it to the user as an undo).',
    inputSchema: { record_id: z.string(), record_version: z.string().describe('The record\'s version from list_site_dns_records (not a site version).'), ...recordFields },
    handler: withErrorBoundary(async ({ record_id, record_version, ...body }, { client, siteId }) => ok(await client.patch(siteId, `dns/records/${encodeURIComponent(String(record_id))}`, { record_version, ...body }))),
  },
  {
    name: 'delete_site_dns_record',
    description: 'Delete a DNS record. Send the record_version list_site_dns_records returned (each record\'s version). Confirm with the user first and show the value; the response returns the previous value so it can be added again.',
    inputSchema: { record_id: z.string(), record_version: z.string().describe('The record\'s version from list_site_dns_records (not a site version).') },
    handler: withErrorBoundary(async ({ record_id, record_version }, { client, siteId }) => ok(await client.del(siteId, `dns/records/${encodeURIComponent(String(record_id))}`, { record_version: String(record_version) }))),
  },
  {
    name: 'read_site_dns_audit',
    description: 'The site\'s DNS log, newest first: who changed which record, before and after, and refused or failed attempts. Organization owners and administrators see everything; others see applied changes and their own attempts.',
    inputSchema: { limit: z.number().int().min(1).max(500).optional() },
    handler: withErrorBoundary(async ({ limit }, { client, siteId }) => ok(await client.get(siteId, 'dns/audit', { limit: limit as number | undefined }))),
  },
  {
    name: 'configure_site_dns',
    description: 'Organization owners and administrators: turn DNS management on (enabled: true binds the zone holding the website host; scope zone, or subtree when other sites of the organization use the same domain) or off, and set the site\'s protection rules. apply_preset: "email" adds rules protecting MX, SPF, DKIM and DMARC. Send the settings_revision from read_site_dns as revision.',
    inputSchema: {
      revision: z.string().optional(), enabled: z.boolean().optional(), scope: z.enum(['zone', 'subtree']).optional(),
      rules: z.array(RULE).optional(), apply_preset: z.enum(['email']).optional(),
    },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.put(siteId, 'dns/settings', args))),
  },
  {
    name: 'list_organization_site_dns', noSite: true,
    description: 'Organization owners and administrators: every site\'s DNS (enabled, zone, scope, last seen state and quota, last change, people with DNS access) and the organization\'s default protection rules.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client }) => ok(await client.rootGet('organization/dns'))),
  },
  {
    name: 'set_organization_dns_protection', noSite: true,
    description: 'Organization owners and administrators: the default protection rules for every site\'s DNS records. apply_preset: "email" adds MX, SPF, DKIM and DMARC rules. Send the protection revision from list_organization_site_dns.',
    inputSchema: { revision: z.string().optional(), rules: z.array(RULE).optional(), apply_preset: z.enum(['email']).optional() },
    handler: withErrorBoundary(async (args, { client }) => ok(await client.rootPut('organization/dns', args))),
  },
];
