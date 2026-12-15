import { z } from 'zod';
import { ok, withErrorBoundary, versionParam, type ToolDef } from './helpers.js';
const fields = {
  label: z.string().optional(), icon: z.string().optional(), applies_to: z.string().optional().describe('Which Pages may use the template: "any" (default), "page" (ordinary pages) or "content_type:<content type id>", such as "content_type:articles". A bare content type id is read as that type.'),
  blocks: z.array(z.any()).optional(), status: z.enum(['draft', 'published']).optional(),
};
export const pageTemplateTools: ToolDef[] = [
  { name: 'get_composition_starter', description: 'Read one native editable starting block tree without saving. Choose a Page template, header/footer or archive, or a Page body for a common marketing page: feature_page, comparison_page (with a comparison table), integration_page, pricing_page (plan table and plan comparison) or use_case_page. Page bodies go into create_page/update_page blocks; replace every [bracketed placeholder] and remove sections you have no real content for. Replace sample navigation and map profile field_list fields before saving with the normal Page/template/partial tools. Existing content is never replaced by this read.', inputSchema: {
    kind: z.enum(['header', 'footer', 'archive', 'custom', 'article', 'blog', 'checklist', 'team', 'events', 'products', 'profile', 'landing', 'feature_page', 'comparison_page', 'integration_page', 'pricing_page', 'use_case_page']),
    content_type: z.string().optional(), title: z.string().optional(), version: versionParam,
  }, handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, 'composition-starters', args))) },
  { name: 'list_page_templates', description: 'List reusable Page templates in the selected version, including inherited templates.', inputSchema: { version: versionParam },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, 'page-templates', { version: args.version }))) },
  { name: 'read_page_template', description: 'Read one reusable Page template and its block tree.', inputSchema: { template_id: z.string(), version: versionParam },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, `page-templates/${encodeURIComponent(args.template_id)}`, { version: args.version }))) },
  { name: 'create_page_template', description: 'Create a reusable template. Give a display name such as "Artikel": the ID is derived from it (lowercase ASCII, å/ä/ö → a/a/o, spaces → hyphens, -2 suffix when taken) and the name becomes the label. Pass id only to choose the ID yourself (1-64 lowercase letters, digits, _ or -). Choose a starter or provide blocks, including template_content_slot for the Page body. Assign the returned template.id to a content type’s template or a Page’s template.', inputSchema: { name: z.string().optional().describe('Display name; also the source of the ID when id is omitted'), id: z.string().optional().describe('Exact template ID; a taken ID returns 409'), ...fields, starter: z.enum(['blog', 'article', 'checklist', 'team', 'events', 'products', 'profile', 'landing', 'custom']).optional(), version: versionParam },
    handler: withErrorBoundary(async (args, { client, siteId }) => { const { version, ...body } = args; return ok(await client.post(siteId, 'page-templates', body, { version })); }) },
  { name: 'update_page_template', description: 'Update a reusable Page template. The change is saved immediately and affects its Pages on the next publication. A version isolates the edit from main.', inputSchema: { template_id: z.string(), patch: z.object(fields), version: versionParam },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.patch(siteId, `page-templates/${encodeURIComponent(args.template_id)}`, args.patch, { version: args.version }))) },
  { name: 'delete_page_template', description: 'Delete an unused Page template. Reassign any Pages or content types using it first.', inputSchema: { template_id: z.string(), version: versionParam },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.del(siteId, `page-templates/${encodeURIComponent(args.template_id)}`, { version: args.version }))) },
];
