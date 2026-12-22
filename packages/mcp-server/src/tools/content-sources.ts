// Records that apps fetch from sources outside the site, and the files apps
// have on it. An editor decides about the records, so these need write
// access and not administrator rights; asking an app to write its files again
// is for administrators.

import { z } from 'zod';
import { ok, withErrorBoundary, type ToolDef } from './helpers.js';

const source = z.string().min(1).describe('The source: `id` from list_content_sources.');
const path = (id: string, action = '') => `content-sources/${encodeURIComponent(id)}${action}`;
const VIEW = 'Answers with the same `content_source` object as read_content_source, with `results` for this request.';

export const contentSourceTools: ToolDef[] = [
  {
    name: 'list_content_sources',
    description: 'List the sources outside the site that its apps can fetch records from, such as a league\'s fixtures: `id`, the editor\'s `action_label` ("Fetch matches"), `source_name`, the content types it fills and whether this connection may use it (`can_edit`, `why_not`). Asks nobody and changes nothing. Read permission is enough.',
    inputSchema: {},
    handler: withErrorBoundary(async (_args, { client, siteId }) => ok(await client.get(siteId, 'content-sources'))),
  },
  {
    name: 'read_content_source',
    description: 'Read what waits for a decision about records from one source, without asking the source again. `drafts`: new records that no visitor sees yet. `proposals`: `changed` (the source says something else than the record; each field has yours and theirs, and `stays: true` where an editor changed it here, which then stays), `question` (the app thinks a record an editor made is the same as an item of the source), `new` (not added yet) and `removed` (deleted here, asked about once). `your_changes`: records whose only differences are the editor\'s own. `keep_mine` and `declined`: what the editor said no to. `note` is what the app says about a record. `message` says it in plain sentences. Show the editor the proposals before accepting any.',
    inputSchema: { source_id: source },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, path(args.source_id)))),
  },
  {
    name: 'fetch_content_source',
    description: `Ask the source now. New records are added as drafts and changes become proposals; nothing visitors see changes, records an editor made are not touched, and nothing is ever deleted or hidden. Can take up to a minute the first time. Proposals can be accepted for a day. ${VIEW}`,
    inputSchema: { source_id: source },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, path(args.source_id, '/fetch'), {}))),
  },
  {
    name: 'accept_content_proposals',
    description: 'Use chosen proposals of the last fetch, after the editor has decided. `use`: change the record, add it as a draft, or for a question use the source\'s data for the editor\'s record. `keep`: questions answered "keep mine". `separate`: questions answered "these are two different ones", which adds the source\'s as a draft of its own. `decline`: turned down; it comes back only when the source says something else. `decline_records`: new drafts to take away in the same way, unless someone has changed them. `ask_again`: source_ids from `keep_mine` or `declined` to forget the answer about. '
      + 'A change of a record that visitors see can be public at once: the results\' `visibility` says so. A record that was changed after the fetch, or has unsaved changes, is not written and its result is `failed` with the reason; fetch again and look at what still differs. A record is not added while one it points to is missing. At most 50 in one call. ' + VIEW,
    inputSchema: {
      source_id: source,
      use: z.array(z.string()).max(50).optional().describe('Proposal ids to use.'),
      keep: z.array(z.string()).max(50).optional().describe('Ids of `question` proposals to answer "keep mine".'),
      separate: z.array(z.string()).max(50).optional().describe('Ids of `question` proposals to answer "these are two different ones".'),
      decline: z.array(z.string()).max(50).optional().describe('Proposal ids to turn down (not questions).'),
      decline_records: z.array(z.string()).max(50).optional().describe('record_id of new drafts to take away.'),
      ask_again: z.array(z.string()).max(50).optional().describe('source_ids from keep_mine or declined.'),
    },
    handler: withErrorBoundary(async ({ source_id, ...body }, { client, siteId }) => ok(await client.post(siteId, path(source_id, '/accept'), body))),
  },
  {
    name: 'show_content_records',
    description: `Make chosen drafts from the source visible, as saving them with the status Visible does. In a list that updates at once that is public immediately, so it needs the editor's decision like a publication does; elsewhere they show when the site is published. Each result says what visitors see (\`visibility\`), or why a record was not shown. A record whose required reference is a draft is refused with \`needs_records\` and \`needs\`: ask the editor, then send both. \`warnings\` name what visitors will miss. At most 50 in one call. ${VIEW}`,
    inputSchema: { source_id: source, record_ids: z.array(z.string()).min(1).max(50).describe('record_id of the drafts to show.') },
    handler: withErrorBoundary(async ({ source_id, ...body }, { client, siteId }) => ok(await client.post(siteId, path(source_id, '/show'), body))),
  },
  {
    name: 'read_app_files',
    description: 'Read the files an app has on the site, such as a calendar people subscribe to: each file\'s public `address`, what it holds, the app\'s warnings, and `state` (current, updating, failed or unavailable) with the problem and what to do. The files follow every save by themselves. Read permission is enough.',
    inputSchema: { installation_id: z.string().min(1).describe('The app: installation_id from list_site_record_types (app), or list_extension_installations.') },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.get(siteId, `extensions/${encodeURIComponent(args.installation_id)}/live-files`))),
  },
  {
    name: 'rewrite_app_files',
    description: 'Ask an app for its files again and write them, also when nothing it shows has changed, for example after its developer fixed something. Changes no content and publishes nothing. The answer usually says `updating`: read_app_files gives the outcome a few seconds later. Admin permission required.',
    inputSchema: { installation_id: z.string().min(1) },
    handler: withErrorBoundary(async (args, { client, siteId }) => ok(await client.post(siteId, `extensions/${encodeURIComponent(args.installation_id)}/live-files`, {}))),
  },
];
