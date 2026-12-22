// A site with a media host of its own that moves to another Organization with its domain. Cloudflare serves such a
// host only from storage in the zone's own account, so images, live lists, live texts and app files must be in the
// receiver's storage before the switch, stay the same in both while either may answer, and lose nothing that is
// saved meanwhile. `visit` answers as Cloudflare would: from the bucket the active zone's R2 domain belongs to.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CORE_BLOCK_TYPES, paths, type LiveListFile } from '@typeroll/shared';
import { projectStaticPublication } from '../../../../../scripts/lib/static-publication.mjs';
import { A, B, NS_A, NS_B, worldRuntime, type World } from '../helpers/hosting-world';
import {
  DAY, MEDIA, MEDIA_HOST, NEW_BUCKET, OLD_BUCKET, SITE, SOURCE, TARGET, accepted, action, activate, armed, begin, domain, drain, end, finish, handOver, prepare, prepareMedia, propose, proven, publicFiles, sourceSite, status, store, stored, visit,
} from '../helpers/site-move';

vi.mock('../../lib/publishing/cloudflare-oauth', async () => ({ cloudflareClient: (await import('../helpers/site-move')).cloudflareClientFor }));

beforeEach(begin);
afterEach(end);

async function saveSnippet(org: string, text: string, id = 'lunch') {
  const snippets = await import('../../lib/snippet-write');
  return snippets.saveSnippet({ orgId: org, siteId: SITE }, { name: 'Lunch', kind: 'html', content: `<p>${text}</p>` }, { id, mode: 'replace', permission: 'write', updatedBy: 'editor@example.test' });
}
async function saveAppFile(org: string, body: string, name = 'calendar-main.ics') {
  const { liveFilesTarget, publishAppFile } = await import('../../lib/publishing/live-files');
  const target = await liveFilesTarget(org, SITE);
  expect(target.available).toBe(true);
  return publishAppFile(org, target as never, name, body);
}
const text = (w: World, account: string, bucket: string, key: string) => { const found = w.bucket(account, bucket).get(`${MEDIA}/${key}`); return found ? new TextDecoder().decode(found.body) : null; };
const migration = async (id: string) => (await (await import('../../lib/publishing/hosting-migration')).readHostingMigration(SOURCE, SITE, id))!;
const NEW_ROUTE = `/accounts/${B}/r2/buckets/${NEW_BUCKET}/domains/custom`;

/** A published page with a list of events that updates without a publication. */
async function liveList() {
  const s = await store();
  const block = { id: 'list', type: 'core/repeater', data: { source_type: 'pages', content_type: 'event', live_updates: true, date_condition: 'upcoming', date_start_field: 'starts' }, children: [{ id: 'h', type: 'core/heading', data: { text: '{{item.title}}', level: 'h3' } }] };
  const type = { name: 'event', label_singular: 'Event', label_plural: 'Events', route_template: '', created_at: '2026-01-01T00:00:00Z', fields: [{ name: 'starts', type: 'datetime', label: 'Starts' }] };
  await s.setDoc(paths.settings(SOURCE, SITE), { site_name: 'Shop', language: 'en', render_version: 40 });
  await s.setDoc(`${paths.contentTypes(SOURCE, SITE)}/event`, type);
  await s.setDoc(paths.page(SOURCE, SITE, 'start'), { title: 'Start', slug: '', status: 'published', content_type: 'page', content_mode: 'blocks', blocks: [block] });
  await s.setDoc(paths.page(SOURCE, SITE, 'one'), { title: 'One', slug: 'one', status: 'published', content_type: 'event', content_mode: 'blocks', blocks: [], own_page: false, fields: { starts: '2099-05-01T18:00' } });
  const { saveSnapshot } = await import('../../lib/publishing/publication-snapshot');
  const frozen = projectStaticPublication({ site: { id: SITE, name: 'Shop', domain: 'example.com' }, settings: await s.getDoc<any>(paths.settings(SOURCE, SITE)), pages: await s.listDocs<any>(paths.pages(SOURCE, SITE)), partials: [], menus: [], media: [], blockTypes: [], pageTemplates: [], redirects: [],
    contentTypes: [{ id: 'event', ...type }], forms: [], extensions: [], liveBaseUrl: `https://${MEDIA_HOST}/live` } as never, { siteUrl: 'https://example.com', coreCommit: 'f'.repeat(40), publishedAt: '2026-12-03T10:00:00Z', noindex: false, coreBlockTypes: CORE_BLOCK_TYPES } as never);
  const reference = await saveSnapshot({ orgId: SOURCE, siteId: SITE, jobId: 'job-1' }, frozen);
  const target = `${paths.site(SOURCE, SITE)}/publishing_targets/main`, current = (await s.getDoc<any>(target))!;
  await s.updateDoc(target, { last_publication: { ...current.last_publication, ...reference, snapshot_job_id: 'job-1' } });
  await (await import('../../lib/live-lists')).refreshLiveListsAfterPublication(SOURCE, SITE, 'main');
}
async function saveEvent(org: string, title: string) {
  const { vstore } = await import('../../lib/version-store');
  await vstore.writePage(org, SITE, 'main', 'one', { title }, { actor: 'portal', actorId: 'u1' });
}
async function listed(w: World): Promise<string> {
  const name = [...w.bucket(A, OLD_BUCKET).keys(), ...w.bucket(B, NEW_BUCKET).keys()].find(key => key.includes('/live/_list-'))!.slice(MEDIA.length + 1);
  return (JSON.parse(await visit(w, name)) as LiveListFile).items.join('').replace(/<[^>]+>/g, '').trim();
}
/** The receiver's first publication, as the runner records it. */
async function publishAtReceiver(at = Date.now() + 60_000) {
  const s = await store(), finished = new Date(at).toISOString();
  await s.setDoc(paths.deploy(TARGET, SITE, 'd1'), { status: 'succeeded', environment: 'production', started_at: finished, finished_at: finished });
  await s.setDoc(`${paths.site(TARGET, SITE)}/publishing_targets/main`, { last_publication: { publication_id: 'pub-2' } });
  await (await import('../../lib/live-lists')).refreshLiveListsAfterPublication(TARGET, SITE, 'main');
}

describe('an apex domain with a media host of its own', () => {
  it('keeps images, live texts, live lists and app files answering before, during and after, also for what is saved meanwhile', async () => {
    const w = await prepare();
    await prepareMedia(w);
    await liveList();
    await saveSnippet(SOURCE, 'soup');
    expect(await visit(w, 'v3/hero.webp')).toBe('IMAGE');
    expect(await visit(w, 'live/lunch.json')).toContain('soup');
    expect(await listed(w)).toBe('One');

    const created = await propose();
    const id = created.json.transfer.id;
    const check = (await status(id, 'tadmin', TARGET, '?hosting_group_id=default')).json.check;
    expect(check).toMatchObject({ ready: true, mode: 'zone_moves', modes: { zone_moves: true, dns_switch: false }, media_hosts: { hosts: [MEDIA_HOST], move: true } });
    await action(id, 'accept', 'tadmin', TARGET, { confirm_digest: created.json.transfer.digest, hosting_group_id: 'default' });
    expect((await drain(id)).state).toBe('ready');
    // Every file with its headers, and nothing of another site.
    expect(publicFiles(w, B)).toEqual(publicFiles(w, A));
    expect(w.bucket(B, NEW_BUCKET).get(`${MEDIA}/files/report.pdf`)).toMatchObject({ type: 'application/pdf', disposition: 'attachment; filename="report.pdf"' });
    expect(w.bucket(B, NEW_BUCKET).get(`${MEDIA}/live/calendar-main.ics`)).toMatchObject({ type: 'text/calendar; charset=utf-8', cache: 'public, max-age=60' });
    expect([...w.bucket(B, NEW_BUCKET).keys()].every(key => key.startsWith(`${MEDIA}/`))).toBe(true);
    // Nothing is connected to the receiver's storage before the approval.
    expect(w.calls.filter(item => item.startsWith(`POST ${NEW_ROUTE}`))).toEqual([]);

    // Saved after the copy: visitors read it from the sender, and the receiver has it too.
    await saveSnippet(SOURCE, 'fish');
    await saveEvent(SOURCE, 'Two');
    expect(await saveAppFile(SOURCE, 'BEGIN:VCALENDAR 2')).toBeNull();
    expect(await visit(w, 'live/lunch.json')).toContain('fish');
    expect(await listed(w)).toBe('Two');
    for (const key of ['live/lunch.json', 'live/calendar-main.ics']) expect(text(w, B, NEW_BUCKET, key)).toBe(text(w, A, OLD_BUCKET, key));
    expect(text(w, B, NEW_BUCKET, 'live/lunch.json')).toContain('fish');

    await domain(id, 'tadmin', TARGET, { action: 'create_zone' });
    let view = (await domain(id, 'tadmin', TARGET, { action: 'review_dns' })).json;
    const plan = view.migration.zone.plan;
    // Cloudflare makes the media host's record when the storage is connected; it is neither copied nor left to a person.
    expect(plan.items.find((item: any) => item.record.name === MEDIA_HOST)).toMatchObject({ action: 'skip', reason: expect.stringContaining('media host') });
    expect(plan.manual.map((item: any) => item.item).join()).not.toContain(MEDIA_HOST);
    view = (await domain(id, 'tadmin', TARGET, { action: 'apply_dns', plan_digest: plan.digest, acknowledge_manual_items: true })).json;
    expect(w.rulesets['zone-b/http_request_transform'].rules.map(rule => rule.expression)).toEqual([`http.host eq "${MEDIA_HOST}"`]);
    expect(view.migration.activation_gap.find((item: any) => item.code === 'validate_media_domain')).toMatchObject({ hosts: [MEDIA_HOST], message: expect.stringContaining('shared media host in another domain') });
    expect(await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true })).toMatchObject({ status: 409, json: { code: 'activation_gap_acceptance_required' } });
    expect((await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_activation_gap: true })).json.migration.state).toBe('armed');
    expect(w.mediaDomains.get(`${B}/${NEW_BUCKET}/${MEDIA_HOST}`)).toMatchObject({ zoneId: 'zone-b' });
    // Still the sender's, connected as before.
    expect(await visit(w, 'v3/hero.webp')).toBe('IMAGE');
    expect(w.mediaDomains.has(`${A}/${OLD_BUCKET}/${MEDIA_HOST}`)).toBe(true);

    activate(w);
    // The receiver's storage answers from the first moment, with what was saved a moment ago.
    expect(await visit(w, 'v3/hero.webp')).toBe('IMAGE');
    expect(await visit(w, 'live/lunch.json')).toContain('fish');
    await saveSnippet(SOURCE, 'stew');
    expect(await visit(w, 'live/lunch.json')).toContain('stew');
    await domain(id, 'owner', SOURCE, { action: 'expect_activation' });
    expect((await drain(id)).state).toBe('proven');
    expect((await migration(id)).proof!.items.filter((item: any) => item.id === 'live_files' || item.id.startsWith('media:'))).toEqual([
      expect.objectContaining({ id: 'live_files', ok: true }), expect.objectContaining({ id: `media:${MEDIA_HOST}`, ok: true })]);
    // The proof leaves nothing behind.
    expect(publicFiles(w, B).filter(key => key.includes('move-check'))).toEqual([]);

    await saveSnippet(SOURCE, 'pasta');
    await handOver(id);
    expect((await finish(id)).body.status).toBe('completed');
    const s = await store();
    const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    expect(await s.getDoc<any>(siteDomainConfigPath(TARGET, SITE))).toMatchObject({ active: { website_host: 'example.com', media_host: MEDIA_HOST, media_path_prefix: '' } });
    expect((await s.getDoc<any>(`${paths.org(TARGET)}/domain_host_claims/${MEDIA_HOST}`)).holders).toEqual([expect.objectContaining({ site_id: SITE, confirmed: true })]);
    expect(await visit(w, 'live/lunch.json')).toContain('pasta');

    // The receiver's saves reach visitors although it has not published yet, in the design of the sender's publication.
    expect((await saveSnippet(TARGET, 'curry')).live).toMatchObject({ published: true, url: `https://${MEDIA_HOST}/live/lunch.json` });
    await saveEvent(TARGET, 'Three');
    expect(await saveAppFile(TARGET, 'BEGIN:VCALENDAR 3')).toBeNull();
    expect(await visit(w, 'live/lunch.json')).toContain('curry');
    expect(await listed(w)).toBe('Three');
    expect(await visit(w, 'live/calendar-main.ics')).toBe('BEGIN:VCALENDAR 3');
    // The sender's storage is no longer written.
    expect(text(w, A, OLD_BUCKET, 'live/lunch.json')).toContain('pasta');

    // Cleanup: the sender's files stay until the receiver's publication answers, and until its storage is proven to serve them.
    const { runSiteTransferUpkeep, siteTransferCleanupRuntime } = await import('../../lib/site-transfer/upkeep');
    const { observeWebsiteHost } = await import('../../lib/publishing/serving-host');
    vi.spyOn(siteTransferCleanupRuntime, 'serving').mockImplementation((host, publication) => observeWebsiteHost(host, publication, worldRuntime(w).servingFetch));
    const now = Date.now();
    await runSiteTransferUpkeep(id, { now: now + 30_000 });
    expect(publicFiles(w, A)).toContain('v3/hero.webp');
    await publishAtReceiver();
    expect(await s.getDoc(`${paths.site(TARGET, SITE)}/live_files/moved`)).toBeNull();
    w.served = 'pub-2';
    w.mediaPending = true;
    let transfer = await runSiteTransferUpkeep(id, { now: now + 180_000 });
    const item = () => transfer.cleanup!.items.find(entry => entry.kind === 'public_media')!;
    expect(item()).toMatchObject({ status: 'pending', message: expect.stringContaining('The public files are kept') });
    expect(w.mediaDomains.has(`${A}/${OLD_BUCKET}/${MEDIA_HOST}`)).toBe(true);
    w.mediaPending = false;
    transfer = await runSiteTransferUpkeep(id, { now: now + 8 * 3_600_000 });
    // First the sender's storage lets go of the address; its files go only when it answers without it.
    expect(w.mediaDomains.has(`${A}/${OLD_BUCKET}/${MEDIA_HOST}`)).toBe(false);
    expect(publicFiles(w, A)).toContain('v3/hero.webp');
    transfer = await runSiteTransferUpkeep(id, { now: now + 16 * 3_600_000 });
    expect(item().status).toBe('removed');
    expect(publicFiles(w, A)).toEqual([]);
    expect(w.bucket(A, OLD_BUCKET).has('media/othersite1/v3/theirs.webp')).toBe(true);
    expect(await visit(w, 'v3/hero.webp')).toBe('IMAGE');
    expect(await visit(w, 'live/lunch.json')).toContain('curry');
  }, 60_000);

  it('brings over what only the sender\'s storage got, tells the editor, and removes what was removed', async () => {
    const w = await prepare();
    await prepareMedia(w);
    await saveSnippet(SOURCE, 'soup');
    await saveSnippet(SOURCE, 'closed', 'notice');
    const id = await accepted();
    w.storageFails = call => call.includes(`${B}/${NEW_BUCKET}`) && !call.startsWith('LIST');
    // The save itself is kept; the editor reads that the live file is not everywhere yet.
    expect((await saveSnippet(SOURCE, 'fish')).live).toMatchObject({ published: false, code: 'write_failed' });
    const { deleteSnippet } = await import('../../lib/snippet-write');
    await deleteSnippet({ orgId: SOURCE, siteId: SITE }, 'notice', { permission: 'write' });
    expect(text(w, A, OLD_BUCKET, 'live/lunch.json')).toContain('fish');
    expect(text(w, B, NEW_BUCKET, 'live/lunch.json')).toContain('soup');
    expect(text(w, B, NEW_BUCKET, 'live/notice.json')).not.toBeNull();
    // It is not approved while the storage is away…
    await domain(id, 'tadmin', TARGET, { action: 'create_zone' });
    const plan = (await domain(id, 'tadmin', TARGET, { action: 'review_dns' })).json.migration.zone.plan;
    await domain(id, 'tadmin', TARGET, { action: 'apply_dns', plan_digest: plan.digest, acknowledge_manual_items: true });
    const approval = () => domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_activation_gap: true }).catch(() => ({ status: 503, json: null }));
    expect((await approval()).status).toBeGreaterThanOrEqual(500);
    expect((await migration(id)).state).toBe('ready');
    // …and the approval brings the receiver's storage level first.
    w.storageFails = null;
    expect((await approval()).json.migration.state).toBe('armed');
    expect(text(w, B, NEW_BUCKET, 'live/lunch.json')).toContain('fish');
    expect(text(w, B, NEW_BUCKET, 'live/notice.json')).toBeNull();
  });

  it('never leaves an older version on top of one saved while the file was copied', async () => {
    const w = await prepare();
    const { put } = await prepareMedia(w);
    let raced = false;
    w.storageFails = call => {
      // Between reading the sender's file and writing the receiver's, a save goes to both.
      if (!raced && call === `PUT ${B}/${NEW_BUCKET}/${MEDIA}/live/calendar-main.ics`) { raced = true; put('live/calendar-main.ics', 'BEGIN:VCALENDAR newer', { type: 'text/calendar; charset=utf-8' }); }
      return false;
    };
    const id = await accepted();
    expect(raced).toBe(true);
    expect(text(w, B, NEW_BUCKET, 'live/calendar-main.ics')).toBe('BEGIN:VCALENDAR newer');
    // The same while the two storages are compared later on.
    const { syncLiveFiles } = await import('../../lib/publishing/media-host-move');
    put('live/calendar-main.ics', 'BEGIN:VCALENDAR 4');
    raced = false;
    expect((await syncLiveFiles((await migration(id)).media!)).copied).toEqual([`${MEDIA}/live/calendar-main.ics`]);
    expect(raced).toBe(true);
    expect(text(w, B, NEW_BUCKET, 'live/calendar-main.ics')).toBe('BEGIN:VCALENDAR newer');
  });

  it('does not count a file as copied when something else arrived', async () => {
    const w = await prepare();
    const { put } = await prepareMedia(w);
    // Uploaded in parts, so storage names no checksum to compare with later.
    put('v3/hero.webp', 'IMAGE', { etag: `${'1'.repeat(32)}-2` });
    const { mediaMoveRuntime } = await import('../../lib/publishing/media-host-move');
    const client = mediaMoveRuntime.client;
    let damaged = true;
    vi.spyOn(mediaMoveRuntime, 'client').mockImplementation(async bucket => {
      const real = await client(bucket);
      if (bucket.account_id !== B) return real;
      return { listObjects: real.listObjects.bind(real), send: async (command: any) => {
        const answer = await real.send(command);
        if (!damaged || !command.input.Key?.endsWith('hero.webp') || command.input.Body === undefined) return answer;
        // The same size, so only the checksum shows it.
        w.bucket(B, NEW_BUCKET).set(command.input.Key, { body: new TextEncoder().encode('IMAGF'), etag: '0'.repeat(32) });
        return { ETag: `"${'0'.repeat(32)}"` };
      } } as never;
    });
    const created = await propose();
    const id = created.json.transfer.id;
    await action(id, 'accept', 'tadmin', TARGET, { confirm_digest: created.json.transfer.digest, hosting_group_id: 'default' });
    const record = await drain(id, 0, 6);
    expect(record.state).not.toBe('ready');
    expect(record.media!.copied_at).toBeNull();
    damaged = false;
    await domain(id, 'tadmin', TARGET, { action: 'retry' });
    expect((await drain(id, Date.now() + DAY)).state).toBe('ready');
    expect(text(w, B, NEW_BUCKET, 'v3/hero.webp')).toBe('IMAGE');
  });

  it('connects the storage right after activation when Cloudflare refuses it for a pending zone, and says so before', async () => {
    const w = await prepare();
    await prepareMedia(w);
    const id = await accepted();
    await domain(id, 'tadmin', TARGET, { action: 'create_zone' });
    const plan = (await domain(id, 'tadmin', TARGET, { action: 'review_dns' })).json.migration.zone.plan;
    await domain(id, 'tadmin', TARGET, { action: 'apply_dns', plan_digest: plan.digest, acknowledge_manual_items: true });
    w.refuseMediaDomain = true;
    const refused = await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_activation_gap: true });
    expect(refused).toMatchObject({ status: 409, json: { code: 'activation_gap_acceptance_required', details: { after_activation: ['attach_media_domain'] } } });
    expect((await status(id)).json.migration.activation_gap.map((item: any) => item.code)).toContain('attach_media_domain');
    expect((await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_activation_gap: true })).json.migration.state).toBe('armed');
    expect(await visit(w, 'v3/hero.webp')).toBe('IMAGE');
    activate(w);
    // The gap the owner accepted: no storage is connected to the new zone yet.
    expect(await visit(w, 'v3/hero.webp')).toBe('HTTP 530');
    await domain(id, 'owner', SOURCE, { action: 'expect_activation' });
    expect(await drain(id)).toMatchObject({ state: 'attention', error: { code: 'media_domain_refused' } });
    w.refuseMediaDomain = false;
    await domain(id, 'owner', SOURCE, { action: 'check_activation' });
    expect(await drain(id)).toMatchObject({ state: 'proven', after_activation: [] });
    expect(await visit(w, 'v3/hero.webp')).toBe('IMAGE');
  });

  it('waits for Cloudflare\'s confirmation of the media host and never hands over before it serves', async () => {
    const w = await prepare();
    await prepareMedia(w);
    const id = await armed();
    activate(w);
    w.mediaPending = true;
    await domain(id, 'owner', SOURCE, { action: 'expect_activation' });
    const { setHostingMigrationRuntime } = await import('../../lib/publishing/hosting-migration');
    let now = Date.now();
    setHostingMigrationRuntime({ ...worldRuntime(w), now: () => now });
    now += 60_000; await drain(id, now, 3);
    now += 60 * 60_000;
    const waiting = await drain(id, now, 2);
    expect(waiting).toMatchObject({ state: 'validating', error: { code: 'edge_certificate_pending', message: expect.stringContaining(MEDIA_HOST) } });
    expect((await handOver(id)).status).toBe(409);
    w.mediaPending = false;
    now += 60 * 60_000;
    expect((await drain(id, now)).state).toBe('proven');
    // Proven once is not enough: the hand-over proves it again.
    w.mediaPending = true;
    expect(await handOver(id)).toMatchObject({ status: 409, json: { code: 'who_serves_unproven' } });
    expect((await sourceSite())!.transfer ?? null).toBeNull();
  });

  it('is not proven by a host that still answers from the sender\'s storage', async () => {
    const w = await prepare();
    await prepareMedia(w);
    const id = await armed();
    activate(w);
    const { mediaMoveRuntime } = await import('../../lib/publishing/media-host-move');
    // Both buckets hold the same images; only the probe tells them apart.
    vi.spyOn(mediaMoveRuntime, 'fetch').mockImplementation((async (url: string) => { const key = `${MEDIA}${new URL(url).pathname}`, object = w.bucket(A, OLD_BUCKET).get(key); return new Response(object ? 'x' : '<h1>Home</h1>'); }) as never);
    await domain(id, 'owner', SOURCE, { action: 'expect_activation' });
    const record = await drain(id, 0, 3);
    expect(record.state).toBe('validating');
    expect(record.proof!.items.find((item: any) => item.id === `media:${MEDIA_HOST}`)).toMatchObject({ ok: false, message: expect.stringContaining('not served from the receiver\'s storage yet') });
  });

  it('leaves the sender whole when the move is given up: nothing connected, no copies, nothing mirrored', async () => {
    const w = await prepare();
    await prepareMedia(w);
    const before = publicFiles(w, A);
    const id = await armed();
    activate(w);
    // Back in the old account before anything was proven.
    w.publicNs['example.com'] = NS_A;
    w.zones.find(zone => zone.account === A)!.status = 'active';
    w.zones.find(zone => zone.account === B)!.status = 'moved';
    expect((await domain(id, 'owner', SOURCE, { action: 'rollback', confirm_live_domains: true })).json.migration.state).toBe('ready');
    expect(w.mediaDomains.has(`${B}/${NEW_BUCKET}/${MEDIA_HOST}`)).toBe(false);
    // Still mirrored: the move can be approved again.
    await saveSnippet(SOURCE, 'soup');
    expect(text(w, B, NEW_BUCKET, 'live/lunch.json')).toContain('soup');
    expect((await action(id, 'cancel', 'owner', SOURCE)).json.status).toBe('cancelled');
    expect(publicFiles(w, B)).toEqual([]);
    expect(await (await store()).getDoc(`${paths.site(SOURCE, SITE)}/live_files/moving`)).toBeNull();
    expect(publicFiles(w, A)).toEqual([...before, 'live/lunch.json'].sort());
    await saveSnippet(SOURCE, 'fish');
    expect(publicFiles(w, B)).toEqual([]);
    expect(await visit(w, 'live/lunch.json')).toContain('fish');
  });

  it('removes the copies of a move that is given up in the middle of the copy', async () => {
    const w = await prepare();
    await prepareMedia(w);
    w.storageFails = call => call === `PUT ${B}/${NEW_BUCKET}/${MEDIA}/v3/hero.webp`;
    const created = await propose();
    const id = created.json.transfer.id;
    await action(id, 'accept', 'tadmin', TARGET, { confirm_digest: created.json.transfer.digest, hosting_group_id: 'default' });
    await drain(id, 0, 6);
    expect(publicFiles(w, B).length).toBeGreaterThan(0);
    w.storageFails = null;
    expect((await action(id, 'cancel', 'owner', SOURCE)).json.status).toBe('cancelled');
    expect(publicFiles(w, B)).toEqual([]);
  });

  it('writes what was saved but not yet live when the site was handed over', async () => {
    const w = await prepare();
    await prepareMedia(w);
    await saveSnippet(SOURCE, 'soup');
    const id = await proven(w);
    // Saved, and its file reached neither storage before the site was handed over.
    w.storageFails = call => call.startsWith('PUT') && call.endsWith('/live/lunch.json');
    expect((await saveSnippet(SOURCE, 'fish')).live).toMatchObject({ published: false, code: 'write_failed' });
    w.storageFails = null;
    expect(await visit(w, 'live/lunch.json')).toContain('soup');
    await handOver(id);
    expect((await finish(id)).body.status).toBe('completed');
    expect(await visit(w, 'live/lunch.json')).toContain('fish');
  });

  it('moves the addresses of earlier publications and the shared host of a sender with this one site too', async () => {
    const w = await prepare();
    await prepareMedia(w, { host: null, shared: 'files2.example.com', aliases: ['images.example.com'] });
    expect(await visit(w, `${MEDIA}/v3/hero.webp`, 'files2.example.com')).toBe('IMAGE');
    const id = await proven(w);
    expect((await migration(id)).media!.hosts).toEqual([{ host: 'images.example.com', rooted: false }, { host: 'files2.example.com', rooted: true }]);
    expect(await visit(w, `${MEDIA}/v3/hero.webp`, 'files2.example.com')).toBe('IMAGE');
    expect(await visit(w, 'v3/hero.webp', 'images.example.com')).toBe('IMAGE');
    await handOver(id);
    expect((await finish(id)).body.status).toBe('completed');
    const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    // The receiver publishes with its own shared host; the sender's keeps answering what is out there.
    expect(await (await store()).getDoc<any>(siteDomainConfigPath(TARGET, SITE))).toMatchObject({ active: { media_host: null }, media_aliases: [{ media_host: 'images.example.com' }] });
    await saveSnippet(TARGET, 'curry');
    expect(await visit(w, `${MEDIA}/live/lunch.json`, 'files2.example.com')).toContain('curry');
  });
});

describe('what stops the move', () => {
  const blockers = async (mode?: string, group = 'default') => {
    const { checkDomainMove } = await import('../../lib/site-transfer/domain-move');
    const transfer = (await (await import('../../lib/site-transfer/service')).listSiteTransfers(SOURCE))[0] ?? (await propose()).json.transfer;
    return (await checkDomainMove(await stored(transfer.id), SITE, group, mode as never)).blockers.map(item => item.code);
  };
  it('names storage that is not connected, storage in another account, and other sites on the same host', async () => {
    const w = await prepare();
    await prepareMedia(w);
    const s = await store();
    const { connectionPath } = await import('../../lib/publishing/connections');
    const { organizationDomainConfigPath } = await import('../../lib/publishing/domain-config');
    expect(await blockers()).toEqual([]);
    await s.updateDoc(connectionPath(TARGET, 'cloudflare'), { media_ready: false });
    expect(await blockers()).toEqual(['target_media_storage_required']);
    await s.updateDoc(connectionPath(TARGET, 'cloudflare'), { media_ready: true });
    await s.updateDoc(connectionPath(SOURCE, 'cloudflare'), { media_ready: false });
    expect(await blockers()).toEqual(['source_media_storage_unavailable']);
    await s.updateDoc(connectionPath(SOURCE, 'cloudflare'), { media_ready: true });
    // R2 serves a host only from the zone's own account, so a Hosting Group in another account than the media storage cannot take it.
    await s.updateDoc(connectionPath(TARGET, 'cloudflare'), { cloudflare: { ...(await s.getDoc<any>(connectionPath(TARGET, 'cloudflare'))).cloudflare, account_id: 'c'.repeat(32) } });
    await s.setDoc(`${paths.org(TARGET)}/hosting_groups/group-b`, { name: 'Shops', sites_domain: 'sites.shops-host.com', revision: 'g1', created_at: '2026-01-01' });
    await s.setDoc(connectionPath(TARGET, 'cloudflare', 'group-b'), { status: 'connected', revision: 'r3', cloudflare: { account_id: B, account_name: 'New' } });
    expect(await blockers(undefined, 'group-b')).toEqual(['media_account_mismatch']);
    await s.updateDoc(connectionPath(TARGET, 'cloudflare'), { cloudflare: { ...(await s.getDoc<any>(connectionPath(TARGET, 'cloudflare'))).cloudflare, account_id: B } });
    await s.setDoc(paths.site(TARGET, 'twin'), { name: 'Twin', created_at: '2026-01-01', media_id: MEDIA.slice(6) });
    expect(await blockers()).toEqual(['media_prefix_in_use']);
    await s.deleteDoc(paths.site(TARGET, 'twin'));
    // The Organization's shared media host is in the zone, and another of its sites reads images there.
    await s.updateDoc(organizationDomainConfigPath(SOURCE), { media_host: 'files2.example.com' });
    w.mediaDomains.set(`${A}/${OLD_BUCKET}/files2.example.com`, { zoneId: 'zone-a', enabled: true });
    expect(await blockers()).toEqual([]);
    await s.setDoc(paths.site(SOURCE, 'second'), { name: 'Second', created_at: '2026-01-01', hosting_adapter: 'cloudflare' });
    expect(await blockers()).toEqual(['organization_media_host_in_zone']);
    expect(w.calls.filter(item => !item.startsWith('GET'))).toEqual([]);
  });

  it('is an adopted pending zone without the records: the review lists them, and the approval refuses while any is missing', async () => {
    const w = await prepare();
    await prepareMedia(w);
    // Added to the receiving account outside Typeroll, with nothing in it.
    w.zones.push({ id: 'zone-b', name: 'example.com', status: 'pending', account: B, name_servers: NS_B, created_on: new Date(Date.now() - DAY).toISOString(), plan: { legacy_id: 'free' } });
    w.records['zone-b'] = [];
    const id = await accepted();
    let view = (await domain(id, 'tadmin', TARGET, { action: 'create_zone' })).json;
    expect(view).toMatchObject({ next_action: 'review_dns' });
    expect(await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_activation_gap: true })).toMatchObject({ status: 409, json: { code: 'dns_plan_not_applied' } });
    view = (await domain(id, 'tadmin', TARGET, { action: 'review_dns' })).json;
    const plan = view.migration.zone.plan;
    expect(plan.missing).toEqual(expect.arrayContaining([expect.stringContaining('MX example.com'), expect.stringContaining('TXT example.com')]));
    await domain(id, 'tadmin', TARGET, { action: 'apply_dns', plan_digest: plan.digest, acknowledge_manual_items: true });
    // Someone removes the mail record in the new account before the approval.
    w.records['zone-b'] = w.records['zone-b'].filter(record => record.type !== 'MX');
    const refused = await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_activation_gap: true });
    expect(refused).toMatchObject({ status: 409, json: { code: 'target_zone_records_missing', details: { missing: [expect.stringContaining('MX example.com')] } } });
    expect(w.mediaDomains.has(`${B}/${NEW_BUCKET}/${MEDIA_HOST}`)).toBe(false);
    view = (await status(id, 'tadmin', TARGET)).json;
    expect(view).toMatchObject({ next_action: 'review_dns', migration: { state: 'ready' } });
    // Reviewed and copied again: approved.
    const again = (await domain(id, 'tadmin', TARGET, { action: 'review_dns' })).json.migration.zone.plan;
    expect(again.missing).toEqual([expect.stringContaining('MX example.com')]);
    await domain(id, 'tadmin', TARGET, { action: 'apply_dns', plan_digest: again.digest, acknowledge_manual_items: true });
    expect((await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_activation_gap: true })).json.migration.state).toBe('armed');
  });

  it('is a record changed in the current zone after it was copied', async () => {
    const w = await prepare();
    await prepareMedia(w);
    const id = await accepted();
    await domain(id, 'tadmin', TARGET, { action: 'create_zone' });
    const plan = (await domain(id, 'tadmin', TARGET, { action: 'review_dns' })).json.migration.zone.plan;
    await domain(id, 'tadmin', TARGET, { action: 'apply_dns', plan_digest: plan.digest, acknowledge_manual_items: true });
    w.records['zone-a'].find(record => record.type === 'MX')!.content = 'mx2.mail.test';
    expect(await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_activation_gap: true })).toMatchObject({ status: 409, json: { code: 'dns_revision_conflict' } });
    expect((await status(id)).json.next_action).toBe('review_dns');
  });

  it('is another record in the way of the media host in the new zone', async () => {
    const w = await prepare();
    await prepareMedia(w);
    w.zones.push({ id: 'zone-b', name: 'example.com', status: 'pending', account: B, name_servers: NS_B });
    w.records['zone-b'] = [{ id: 'theirs', type: 'A', name: MEDIA_HOST, content: '192.0.2.9', proxied: false, ttl: 1 }];
    const id = await accepted();
    await domain(id, 'tadmin', TARGET, { action: 'create_zone' });
    const plan = (await domain(id, 'tadmin', TARGET, { action: 'review_dns' })).json.migration.zone.plan;
    expect(plan.warnings.join()).toContain(MEDIA_HOST);
    expect(await domain(id, 'tadmin', TARGET, { action: 'apply_dns', plan_digest: plan.digest, acknowledge_manual_items: true })).toMatchObject({ status: 409, json: { code: 'target_zone_records_conflict' } });
  });
});

describe('a subdomain site with a media host of its own', () => {
  it('moves the whole zone when it can, so the address goes on', async () => {
    const w = await prepare({ apex: false });
    await prepareMedia(w);
    const created = await propose();
    const id = created.json.transfer.id;
    expect((await status(id, 'tadmin', TARGET, '?hosting_group_id=default')).json.check).toMatchObject({ mode: 'zone_moves', modes: { zone_moves: true, dns_switch: true } });
    await action(id, 'accept', 'tadmin', TARGET, { confirm_digest: created.json.transfer.digest, hosting_group_id: 'default' });
    expect(await drain(id)).toMatchObject({ state: 'ready', mode: 'zone_moves' });
    await domain(id, 'tadmin', TARGET, { action: 'create_zone' });
    const plan = (await domain(id, 'tadmin', TARGET, { action: 'review_dns' })).json.migration.zone.plan;
    await domain(id, 'tadmin', TARGET, { action: 'apply_dns', plan_digest: plan.digest, acknowledge_manual_items: true });
    await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_activation_gap: true });
    activate(w);
    await domain(id, 'owner', SOURCE, { action: 'expect_activation' });
    expect((await drain(id)).state).toBe('proven');
    await handOver(id);
    expect((await finish(id)).body.status).toBe('completed');
    await saveSnippet(TARGET, 'curry');
    expect(await visit(w, 'live/lunch.json')).toContain('curry');
    expect(text(w, B, NEW_BUCKET, 'live/lunch.json')).toContain('curry');
  });

  it('may move with one record instead: the address stays with the sender, and the receiver\'s saves still reach the pages online until it publishes', async () => {
    const w = await prepare({ apex: false });
    await prepareMedia(w);
    await saveSnippet(SOURCE, 'soup');
    const created = await propose();
    const id = created.json.transfer.id;
    const check = (await status(id, 'tadmin', TARGET, '?hosting_group_id=default&domain_mode=dns_switch')).json.check;
    expect(check).toMatchObject({ ready: true, mode: 'dns_switch', media_hosts: { hosts: [MEDIA_HOST], move: false } });
    expect(check.warnings.find((item: any) => item.code === 'media_host_stays').message).toContain('Move the whole zone instead');
    expect(await action(id, 'accept', 'tadmin', TARGET, { confirm_digest: created.json.transfer.digest, hosting_group_id: 'default', domain_mode: 'other' })).toMatchObject({ status: 400, json: { code: 'invalid_domain_mode' } });
    await action(id, 'accept', 'tadmin', TARGET, { confirm_digest: created.json.transfer.digest, hosting_group_id: 'default', domain_mode: 'dns_switch' });
    expect(await drain(id)).toMatchObject({ state: 'ready', mode: 'dns_switch' });
    expect(publicFiles(w, B)).toEqual([]);
    // What stays behind is accepted by name.
    expect((await status(id)).json.migration.activation_gap).toEqual([expect.objectContaining({ code: 'media_host_stays', hosts: [MEDIA_HOST] })]);
    expect(await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_validation_window: true })).toMatchObject({ status: 409, json: { code: 'activation_gap_acceptance_required' } });
    await domain(id, 'owner', SOURCE, { action: 'approve', confirm_live_domains: true, accept_validation_window: true, accept_activation_gap: true });
    expect((await drain(id)).state).toBe('proven');
    await handOver(id);
    expect((await finish(id)).body.status).toBe('completed');
    // The pages online read the sender's address: the receiver's save is written there.
    expect((await saveSnippet(TARGET, 'curry')).live).toMatchObject({ published: true, url: `https://${MEDIA_HOST}/live/lunch.json` });
    expect(await visit(w, 'live/lunch.json')).toContain('curry');
    // Its own pages will not read there.
    const { liveBaseUrl } = await import('../../lib/publishing/live-files');
    const { organizationDomainConfigPath } = await import('../../lib/publishing/domain-config');
    await (await store()).updateDoc(organizationDomainConfigPath(TARGET), { media_host: 'media.new-host.com' });
    expect(await liveBaseUrl(TARGET, SITE)).toBe(`https://media.new-host.com/${MEDIA}/live`);
    await publishAtReceiver();
    expect(text(w, B, NEW_BUCKET, 'live/lunch.json')).toContain('curry');
    await saveSnippet(TARGET, 'rice');
    expect(text(w, B, NEW_BUCKET, 'live/lunch.json')).toContain('rice');
    expect(text(w, A, OLD_BUCKET, 'live/lunch.json')).toContain('curry');
    // The sender's files are kept: its zone still answers old image addresses.
    const { runSiteTransferUpkeep, siteTransferCleanupRuntime } = await import('../../lib/site-transfer/upkeep');
    const { observeWebsiteHost } = await import('../../lib/publishing/serving-host');
    vi.spyOn(siteTransferCleanupRuntime, 'serving').mockImplementation((host, publication) => observeWebsiteHost(host, publication, worldRuntime(w).servingFetch));
    w.served = 'pub-2';
    const transfer = await runSiteTransferUpkeep(id, { now: Date.now() + 180_000 });
    expect(transfer.cleanup!.items.find(entry => entry.kind === 'public_media')).toMatchObject({ status: 'not_applicable', message: expect.stringContaining(MEDIA_HOST) });
    expect(await visit(w, 'v3/hero.webp')).toBe('IMAGE');
  }, 30_000);

  it('takes the way one person chose for both Organizations', async () => {
    const w = await prepare({ apex: false });
    await prepareMedia(w);
    const reply = await propose('both', { accept: true, hosting_group_id: 'default', domain_mode: 'dns_switch' });
    expect(reply).toMatchObject({ status: 201, json: { step: 'move_domain' } });
    expect((await migration(reply.json.transfer.id)).mode).toBe('dns_switch');
  });

  it('is moved with one record when the zone also serves others, without offering the zone', async () => {
    const w = await prepare({ apex: false });
    await prepareMedia(w);
    const { siteDomainConfigPath } = await import('../../lib/publishing/domain-config');
    const s = await store();
    await s.setDoc(paths.site(SOURCE, 'blog'), { name: 'Blog', created_at: '2026-01-01', hosting_adapter: 'cloudflare', domain: 'blog.example.com' });
    await s.setDoc(siteDomainConfigPath(SOURCE, 'blog'), { revision: 'b', desired: { website_host: 'blog.example.com', media_host: null, media_path_prefix: '' }, active: { website_host: 'blog.example.com', media_host: null, media_path_prefix: '' }, media_aliases: [], dns_mode: 'automatic', state: 'live' });
    const created = await propose();
    const check = (await status(created.json.transfer.id, 'tadmin', TARGET, '?hosting_group_id=default')).json.check;
    expect(check).toMatchObject({ ready: true, mode: 'dns_switch', modes: { zone_moves: false, dns_switch: true } });
    expect(check.warnings.find((item: any) => item.code === 'media_host_stays').message).not.toContain('Move the whole zone instead');
  });
});

describe('a site that reads images from the sender\'s shared host in another domain', () => {
  it('moves without touching its media, and the receiver\'s saves reach the pages online', async () => {
    const w = await prepare();
    await prepareMedia(w, { host: null, shared: 'media.old-host.com' });
    await saveSnippet(SOURCE, 'soup');
    const id = await proven(w);
    expect((await migration(id)).media ?? null).toBeNull();
    expect((await migration(id)).activation_gap!.map((item: any) => item.code)).not.toContain('validate_media_domain');
    await handOver(id);
    expect((await finish(id)).body.status).toBe('completed');
    expect((await saveSnippet(TARGET, 'curry')).live).toMatchObject({ published: true, url: `https://media.old-host.com/${MEDIA}/live/lunch.json` });
    expect(text(w, A, OLD_BUCKET, 'live/lunch.json')).toContain('curry');
    // Images of the next publication are the receiver's own.
    expect(publicFiles(w, B)).toEqual([]);
    // The sender's bucket is not the receiver's to configure.
    const { refreshOrganizationLiveCors } = await import('../../lib/publishing/live-files');
    const provider = vi.fn();
    expect(await refreshOrganizationLiveCors(TARGET, provider as never)).toBe(0);
    expect(provider).not.toHaveBeenCalled();
  });
});
