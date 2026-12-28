// ORGANIZATION_CREATION: open (default) or invited (only the installation's first Organization).
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
const mocks = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock('../../lib/auth', () => ({ getSession: mocks.session }));
import { getStore } from '../../lib/datastore';
import { organizationCreationMode, organizationCreationOpen } from '../../lib/organization-creation';
import { POST as createOrg } from '../../pages/api/orgs/create';
import { POST as joinOrg } from '../../pages/api/orgs/invite/join';
import { createInviteUrl } from '../../lib/invite';

const cookies = { set: vi.fn(), delete: vi.fn(), get: vi.fn() };
const person = (userId: string) => ({ userId, email: `${userId}@example.invalid`, orgId: undefined });
const post = (path: string, body: unknown) => ({ cookies, url: new URL(`https://portal.test${path}`), clientAddress: '203.0.113.9', request: new Request(`https://portal.test${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://portal.test' }, body: JSON.stringify(body),
}) }) as never;
const create = async (name: string) => createOrg(post('/api/orgs/create', { name })) as Promise<Response>;

beforeEach(async () => { vi.clearAllMocks(); makeTmpFixtures(); await resetDatastore(); mocks.session.mockResolvedValue(person('operator')); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('the setting', () => {
  it('is open unless set to invited, and closes on a value it does not know', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(organizationCreationMode({})).toBe('open');
    expect(organizationCreationMode({ ORGANIZATION_CREATION: ' Open ' })).toBe('open');
    expect(organizationCreationMode({ ORGANIZATION_CREATION: 'invited' })).toBe('invited');
    expect(organizationCreationMode({ ORGANIZATION_CREATION: 'invite-only' })).toBe('invited');
    vi.restoreAllMocks();
  });
});

describe('creating an Organization', () => {
  it('stays open to everyone by default', async () => {
    expect((await create('First')).status).toBe(200);
    mocks.session.mockResolvedValue(person('visitor'));
    expect((await create('Second')).status).toBe(200);
  });

  it('by invitation, allows the first Organization and refuses every later one', async () => {
    vi.stubEnv('ORGANIZATION_CREATION', 'invited');
    expect(await organizationCreationOpen()).toBe(true);
    expect((await create('First')).status).toBe(200);
    expect(await organizationCreationOpen()).toBe(false);

    mocks.session.mockResolvedValue(person('visitor'));
    const refused = await create('Second');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'organization_creation_by_invitation' });
    expect(await getStore().getDoc(paths.org('second'))).toBeNull();
    // Its owner cannot add another either.
    mocks.session.mockResolvedValue({ ...person('operator'), orgId: 'first' });
    expect((await create('Third')).status).toBe(403);
    expect(await getStore().listDocs('organizations')).toHaveLength(1);
  });

  it('by invitation, still lets an invited person join', async () => {
    vi.stubEnv('ORGANIZATION_CREATION', 'invited');
    vi.stubEnv('FORMS_HMAC_SECRET', 'synthetic-invite-signing-secret-32-characters');
    await create('First');
    const invite = await createInviteUrl('first', 7, { id: 'operator' });
    const token = new URL(invite.inviteUrl, 'https://portal.test').searchParams.get('invite')!;
    mocks.session.mockResolvedValue(person('invited'));
    const joined = await joinOrg(post('/api/orgs/invite/join', { token })) as Response;
    expect(joined.status).toBe(200);
    expect(await getStore().getDoc(`${paths.members('first')}/invited`)).not.toBeNull();
  });
});

describe('the onboarding page', () => {
  const page = readFileSync(new URL('../../pages/onboarding.astro', import.meta.url), 'utf8');
  it('offers only joining when the installation is by invitation', () => {
    const byInvitation = page.slice(page.indexOf('byInvitation ? ('), page.lastIndexOf(') : ('));
    expect(byInvitation).toContain("t('core.onboarding.invitation_heading')");
    expect(byInvitation).toContain('<OnboardingForm client:load next={next} joinOnly labels={formLabels} />');
    expect(page).toContain('const byInvitation = !managed && !await organizationCreationOpen();');
  });
});
