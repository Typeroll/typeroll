import { describe, expect, it } from 'vitest';
import { pagesDomainIssue } from '../../lib/publishing/pages-domain-status';
import { customerDeployError, customerJobStatus, customerPhase, customerPlanNote, customerQueueNotice, customerVerificationNotice, groupPublicationIssues, isAssignedSiteAddress, withoutToolReferences } from '../../lib/publishing/customer-messages';

const project = 'typeroll-1d26113688340fae';
const assigned = 'site-1d26113688340fae.sites.example.com';
const observation = (host: string) => ({ host, status: 'pending', validation_method: null, validation_status: null, error_message: null, checked_at: '2026-12-06T10:00:00Z', retried_at: null, retry: null });
const pendingMessage = (host: string) => `${pagesDomainIssue(observation(host), project)!.message} Public verification will retry automatically.`;

describe('assigned site addresses', () => {
  it('recognises the address Typeroll assigned, also for a Version', () => {
    expect(isAssignedSiteAddress(assigned, project)).toBe(true);
    expect(isAssignedSiteAddress(`v-0123abcd-${assigned}`, project)).toBe(true);
    expect(isAssignedSiteAddress(assigned)).toBe(true);
    expect(isAssignedSiteAddress('site-ffffffffffffffff.sites.example.com', project)).toBe(false);
    expect(isAssignedSiteAddress('www.example.com', project)).toBe(false);
    expect(isAssignedSiteAddress('site.example.com')).toBe(false);
  });
});

describe('verification notices', () => {
  it('replaces operator guidance for an assigned address with a short activation note', () => {
    const job = { status: 'running', phase: `waiting for Cloudflare Pages to validate ${assigned}`, verification_message: pendingMessage(assigned), git_publication: { project } };
    const notice = customerVerificationNotice(job, 'site')!;
    expect(notice.text).toBe(`Your site address ${assigned} is being activated. This usually takes a few minutes; the publication finishes on its own.`);
    expect(notice.href).toBeUndefined();
    expect(JSON.stringify(notice)).not.toMatch(/guide_publishing_domain_change|MyKinsta|CNAME|retry_validation/);
    expect(customerPhase(job)).toBe('Activating your address');
  });

  it('points to Publishing settings for a domain the customer configured', () => {
    const job = { status: 'running', phase: 'waiting for Cloudflare Pages to validate www.example.com', verification_message: pendingMessage('www.example.com'), git_publication: { project } };
    const notice = customerVerificationNotice(job, 'my site')!;
    expect(notice.text).toContain('www.example.com is not active at the hosting provider yet');
    expect(notice.href).toBe('/app/sites/my%20site/settings?section=publishing');
    expect(JSON.stringify(notice)).not.toMatch(/guide_publishing_domain_change|MyKinsta/);
    expect(customerPhase(job)).toBe('Waiting for www.example.com to become active');
  });

  it('says that an address which already shows the site is still being activated', () => {
    const message = (host: string) => `${host} answers with this publication, and Cloudflare is still activating the address: its Pages custom domain is pending, so browsers may not be able to connect over HTTPS until its certificate is issued. The publication is marked live when Cloudflare reports the address active, or after 3 minutes at the latest. Nothing needs to be done.`;
    const own = { status: 'running', phase: `activating ${assigned}`, verification_message: message(assigned), git_publication: { project } };
    expect(customerPhase(own)).toBe('Activating your address');
    expect(customerVerificationNotice(own, 'site')!.text).toBe(`Your site address ${assigned} is being activated. This usually takes a few minutes; the publication finishes on its own.`);
    const custom = { status: 'running', phase: 'activating www.example.com', verification_message: message('www.example.com'), git_publication: { project } };
    expect(customerPhase(custom)).toBe('Activating www.example.com');
    const notice = customerVerificationNotice(custom, 'site')!;
    expect(notice.text).toContain('www.example.com shows the site, and its secure connection is still being activated');
    expect(notice.text).not.toMatch(/Cloudflare|Pages/);
    const finished = { status: 'succeeded', phase: 'live', git_publication: { project },
      verification_message: 'www.example.com answers with this publication, but Cloudflare still reported its Pages custom domain pending, not active, 3 minutes later. If a browser cannot connect over HTTPS yet, the certificate of the address is still being issued: see Cloudflare → Workers & Pages → the project → Custom domains.' };
    expect(customerVerificationNotice(finished, 'site')).toMatchObject({ text: expect.stringContaining('had not confirmed its secure connection'), href: '/app/sites/site/settings?section=publishing' });
    expect(customerJobStatus(finished)).toBe('Published · address not confirmed');
    expect(customerJobStatus({ status: 'succeeded' })).toBe('Published');
  });

  it('keeps other status messages and phases', () => {
    const job = { status: 'running', phase: 'retrying public verification', verification_message: 'https://example.com does not serve this publication yet. Verification continues automatically.' };
    expect(customerVerificationNotice(job, 'site')).toEqual({ text: job.verification_message });
    expect(customerPhase(job)).toBe('retrying public verification');
    expect(customerVerificationNotice({ status: 'running' }, 'site')).toBeNull();
  });
});

describe('MCP tool references', () => {
  it('keeps the portal action and drops the tool call', () => {
    expect(withoutToolReferences('Then retry validation (guide_publishing_domain_change with action retry_validation, or Retry validation in Publishing); Typeroll also retries.'))
      .toBe('Then retry validation (Retry validation in Publishing); Typeroll also retries.');
    expect(withoutToolReferences('If it is removed later, retry validation afterwards (guide_publishing_domain_change with action retry_validation).'))
      .toBe('If it is removed later, retry validation afterwards (Retry validation in Publishing).');
    expect(withoutToolReferences('Plain text (with a note).')).toBe('Plain text (with a note).');
  });
});

const brokenLink = (page_id: string | undefined, url: string, target = '/kontakt/') => ({ code: 'internal_target_missing', url,
  source: { file: 'index.html', line: 12, block_id: 'b1', ...(page_id ? { page_id } : {}) },
  message: `Broken internal target: ${target}`, remediation: 'Fix the link or create the intended route.' });

describe('publication validation failures', () => {
  it('names the problem in plain language and links each page to its editor', () => {
    const groups = groupPublicationIssues([
      brokenLink('home', 'https://example.com/'), brokenLink('menu', 'https://example.com/meny/'), brokenLink('home', 'https://example.com/'),
      brokenLink(undefined, 'https://example.com/404.html', '/'),
    ], 'site');
    expect(groups).toEqual([
      { text: 'A link points to /kontakt/, but no published page has that address.', action: 'Change the link, or create and publish a page at that address.',
        pages: [{ path: '/', href: '/app/sites/site/pages/home?block=b1' }, { path: '/meny/', href: '/app/sites/site/pages/menu?block=b1' }], more: 0 },
      { text: 'A link points to /, but no published page has that address.', action: 'Change the link, or create and publish a page at that address.',
        pages: [{ path: '/404.html', href: null }], more: 0 },
    ]);
  });

  it('caps the listed pages per problem', () => {
    const issues = Array.from({ length: 5 }, (_, index) => brokenLink(`p${index}`, `https://example.com/p${index}/`));
    expect(groupPublicationIssues(issues, 'site')[0]).toMatchObject({ more: 2, pages: [{ path: '/p0/' }, { path: '/p1/' }, { path: '/p2/' }] });
  });

  it('summarises a failed validation and keeps the raw message as technical detail', () => {
    const error = 'Publication validation failed: Broken internal target: /kontakt/ (https://example.com/). Fix the link or create the intended route. Build log: Error: publication_validation_failed';
    const result = customerDeployError({ status: 'failed', failure: { code: 'rendering_publication_validation_failed' }, seo_report: { errors: [brokenLink('home', 'https://example.com/')] } }, error, 'site');
    expect(result.text).toBe('The site was not published: one problem needs fixing first. The live site has not changed.');
    expect(result.issues).toHaveLength(1);
    expect(result.technical).toBe(error);
  });

  it('keeps an unrecognised error as it is', () => {
    expect(customerDeployError({ status: 'failed' }, 'Test deployment stopped', 'site')).toEqual({ text: 'Test deployment stopped', issues: [] });
  });

  it('does not show hosting diagnostics for a timed-out assigned address', () => {
    const issue = pagesDomainIssue(observation(assigned), project)!;
    const error = `Publication verification stopped after 45 minutes: the Cloudflare Pages custom domain ${issue.host} is still ${issue.status}, not active, so the website host was not marked live. ${issue.remedy}`;
    const result = customerDeployError({ status: 'failed', failure: { code: 'pages_domain_not_active' }, git_publication: { project } }, error, 'site');
    expect(result).toEqual({ text: `Your site address ${assigned} could not be activated in time. Publish again to retry.`, issues: [] });
  });
});

describe('publication plan notes', () => {
  it('explains a stopped background image preparation and keeps its code apart', () => {
    expect(customerPlanNote({ code: 'media_preparation_stopped', message: 'Background image preparation stopped (media_build_process_exit_1); the publication prepares the remaining images itself, which takes longer.' }))
      .toEqual({ text: 'Image preparation in the background stopped, so this publication prepares the remaining images itself. That takes longer; there is nothing you need to do.', technical: 'media_build_process_exit_1' });
    expect(customerPlanNote({ code: 'media_preparation_stopped', message: 'Background image preparation stopped (unknown); …' }).technical).toBeUndefined();
    expect(customerPlanNote({ code: 'other', message: 'As is.' })).toEqual({ text: 'As is.' });
  });
});

describe('queued publications', () => {
  it('labels a wait for other builds briefly and explains the shared queue', () => {
    const job = { status: 'queued', phase: 'waiting for 1 other build in this organization (queued 1 min)',
      build_progress: { queue: { state: 'waiting_for_other_builds', message: 'waiting for 1 other build in this organization (queued 1 min)', queued_for_seconds: 75, provider: 'cloudflare', ahead: 1 } } };
    expect(customerPhase(job)).toBe('Waiting for 1 other build');
    expect(customerQueueNotice(job)).toBe('The sites of your organization share one build queue, and 1 other build is ahead of this one, possibly for another site. It has waited 1 min. It starts on its own; you can keep working or leave this page.');
  });

  it('reads the wait from the phase when the job has no queue details', () => {
    const job = { status: 'running', phase: 'waiting for 3 other builds in this organization (queued less than a minute)' };
    expect(customerPhase(job)).toBe('Waiting for 3 other builds');
    expect(customerQueueNotice(job)).toContain('3 other builds are ahead of this one');
  });

  it('names the provider that has not started the build yet', () => {
    const job = { status: 'running', phase: 'waiting for Cloudflare to start the verification build (queued 2 min; Cloudflare starts it when this account has build capacity)',
      build_progress: { queue: { state: 'waiting_for_provider', queued_for_seconds: 130, provider: 'cloudflare' } } };
    expect(customerPhase(job)).toBe('Waiting to start');
    expect(customerQueueNotice(job)).toBe('Waiting for Cloudflare to start the build. It has waited 2 min. It starts on its own; you can keep working or leave this page.');
  });

  it('says nothing about a queue that is not there or a finished job', () => {
    expect(customerQueueNotice({ status: 'running', phase: 'building' })).toBeNull();
    expect(customerQueueNotice({ status: 'succeeded', phase: 'waiting for 1 other build in this organization (queued 1 min)' })).toBeNull();
    expect(customerPhase({ status: 'running', phase: 'building' })).toBe('building');
  });
});
