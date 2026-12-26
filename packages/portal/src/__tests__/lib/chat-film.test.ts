// Film attached to a conversation (lib/chat/film.ts): what is accepted, who is
// offered it, and the upload the portal opens with the app as the person.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  installations: [] as any[],
  version: null as any,
  approved: true,
  signed: vi.fn((..._args: any[]) => ({ token: 'synthetic-delegation' })),
  request: vi.fn(async (..._args: any[]): Promise<{ status: number; data: unknown }> => ({ status: 200, data: {} })),
}));
vi.mock('../../lib/app-records/load', () => ({ enabledInstallations: async () => mocks.installations.filter(installation => installation.status === 'enabled') }));
vi.mock('../../lib/extensions/resolution', () => ({ resolveExtensionVersion: async () => ({ version: mocks.version }) }));
vi.mock('../../lib/extensions/native-admin', () => ({ approvedNativeAdmin: async () => mocks.approved }));
vi.mock('../../lib/extensions/auth', async importOriginal => ({ ...await importOriginal<object>(), signDelegatedExtensionToken: mocks.signed, extensionIssuer: () => 'https://cms.example.org' }));
vi.mock('../../lib/extensions/admin-request', async importOriginal => ({ ...await importOriginal<object>(), requestApprovedAdmin: mocks.request }));

import { createHash } from 'node:crypto';
import { FILM_MAX_BYTES, FILM_TYPES, FilmUploadError, filmApp, openFilmUpload, parseFilmUpload } from '../../lib/chat/film';

const installation = (over: Record<string, unknown> = {}) => ({
  id: 'install-ad', status: 'enabled', extension_id: 'com.typeroll.advanced-design', developer_org_id: 'typeroll', owner_org_id: 'org', site_id: 'site',
  granted_scopes: ['content:read', 'content:write'], ...over,
});
const release = (pages: unknown[] = [{ id: 'studio', minimum_permission: 'admin', native: { api_base_url: 'https://apps.example.org/v1' } }]) =>
  ({ version: '2.3.0', manifest: { admin: { pages } } });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.installations = [installation()];
  mocks.version = release();
  mocks.approved = true;
  mocks.request.mockResolvedValue({ status: 200, data: { upload_id: 'up_1', part_size: 8_388_608, parts: 3, part_url: 'https://apps.example.org/v1/upload/up_1/parts', complete_url: 'https://apps.example.org/v1/upload/up_1/complete' } });
});

function refusal(input: unknown): { status: number; code: string } {
  try { parseFilmUpload(input); } catch (error) {
    expect(error).toBeInstanceOf(FilmUploadError);
    return { status: (error as FilmUploadError).status, code: (error as FilmUploadError).code };
  }
  throw new Error('The upload was accepted.');
}

describe('parseFilmUpload', () => {
  it('accepts MP4, MOV and WebM up to 4 GB, and tidies the name and the type', () => {
    expect(FILM_TYPES).toEqual(['video/mp4', 'video/quicktime', 'video/webm']);
    expect(FILM_MAX_BYTES).toBe(4 * 1024 ** 3);
    expect(parseFilmUpload({ filename: '  intro.mp4 ', content_type: ' Video/MP4 ', size: 1 })).toEqual({ filename: 'intro.mp4', content_type: 'video/mp4', size: 1 });
    expect(parseFilmUpload({ filename: 'a.mov', content_type: 'video/quicktime', size: FILM_MAX_BYTES })).toMatchObject({ size: FILM_MAX_BYTES });
    expect(parseFilmUpload({ filename: 'a.webm', content_type: 'video/webm', size: 5_000_000, upload_id: 'ignored' })).toEqual({ filename: 'a.webm', content_type: 'video/webm', size: 5_000_000 });
    expect(parseFilmUpload({ filename: 'n'.repeat(300), content_type: 'video/mp4', size: 1 }).filename).toHaveLength(200);
  });

  it('requires a name', () => {
    for (const filename of [undefined, '', '   ', 7, null]) expect(refusal({ filename, content_type: 'video/mp4', size: 1 }), String(filename)).toEqual({ status: 400, code: 'filename_required' });
    for (const input of [null, undefined, 'film.mp4', 7, []]) expect(refusal(input), String(input)).toEqual({ status: 400, code: 'filename_required' });
  });

  it('refuses anything that is not a film', () => {
    for (const content_type of ['image/png', 'video/x-msvideo', 'application/octet-stream', 'video/mp4; codecs=avc1', 'video', '', undefined, 7]) {
      expect(refusal({ filename: 'a.mp4', content_type, size: 1 }), String(content_type)).toEqual({ status: 415, code: 'unsupported_film_type' });
    }
  });

  it('refuses a size that is missing, not a whole number, empty or above 4 GB', () => {
    for (const size of [undefined, null, '5000', 0, -1, 1.5, NaN, Infinity, FILM_MAX_BYTES + 1]) {
      expect(refusal({ filename: 'a.mp4', content_type: 'video/mp4', size }), String(size)).toEqual({ status: 413, code: 'film_too_large' });
    }
  });
});

describe('filmApp', () => {
  it('is the enabled Advanced Design app with its approved native admin page, for a site administrator', async () => {
    expect(await filmApp('org', 'site', 'admin')).toEqual({
      installation: mocks.installations[0], pageId: 'studio', apiBase: 'https://apps.example.org/v1', version: '2.3.0', open: '/admin/advanced-design/upload',
    });
  });

  it('is nothing for a person who is not a site administrator', async () => {
    expect(await filmApp('org', 'site', 'write')).toBeNull();
    expect(await filmApp('org', 'site', 'read')).toBeNull();
  });

  it('is nothing on a site without the app, or with it disabled', async () => {
    mocks.installations = [];
    expect(await filmApp('org', 'site', 'admin')).toBeNull();
    mocks.installations = [installation({ extension_id: 'com.example.other' })];
    expect(await filmApp('org', 'site', 'admin')).toBeNull();
    mocks.installations = [installation({ status: 'disabled' })];
    expect(await filmApp('org', 'site', 'admin')).toBeNull();
  });

  it('is nothing when the app\'s release cannot be resolved, is not approved, or has no native page for administrators', async () => {
    mocks.approved = false;
    expect(await filmApp('org', 'site', 'admin')).toBeNull();
    mocks.approved = true;
    mocks.version = null;
    expect(await filmApp('org', 'site', 'admin')).toBeNull();
    for (const pages of [[], [{ id: 'studio', minimum_permission: 'admin' }], [{ id: 'studio', minimum_permission: 'write', native: { api_base_url: 'https://apps.example.org/v1' } }]]) {
      mocks.version = release(pages);
      expect(await filmApp('org', 'site', 'admin'), JSON.stringify(pages)).toBeNull();
    }
    mocks.version = { version: '2.3.0', manifest: {} };
    expect(await filmApp('org', 'site', 'admin')).toBeNull();
  });
});

describe('openFilmUpload', () => {
  const person = { userId: 'user-1', orgId: 'org', siteId: 'site', permission: 'admin' as const };
  const input = { filename: 'intro.mp4', content_type: 'video/mp4', size: 20_000_000 };

  it('opens the upload with the app as the person, and answers with the app\'s own addresses', async () => {
    const app = (await filmApp('org', 'site', 'admin'))!;
    const opened = await openFilmUpload(app, person, input);
    expect(opened).toEqual({
      installation_id: 'install-ad', page_id: 'studio',
      upload: { upload_id: 'up_1', part_size: 8_388_608, parts: 3, part_url: 'https://apps.example.org/v1/upload/up_1/parts', complete_url: 'https://apps.example.org/v1/upload/up_1/complete' },
    });
    expect(mocks.request).toHaveBeenCalledTimes(1);
    const [url, request, token, issuer] = mocks.request.mock.calls[0]!;
    expect(String(url)).toBe('https://apps.example.org/v1/admin/advanced-design/upload');
    expect(request).toMatchObject({ page_id: 'studio', method: 'POST', path: '/admin/advanced-design/upload', body: input, bodyJson: JSON.stringify(input) });
    expect(token).toBe('synthetic-delegation');
    expect(issuer).toBe('https://cms.example.org');
    // The delegation names the person, not a key, and is bound to exactly the bytes that are sent.
    expect(mocks.signed).toHaveBeenCalledWith(expect.objectContaining({
      token_use: 'portal_admin', page_id: 'studio', version: '2.3.0', aud: 'com.typeroll.advanced-design', sub: 'user-1',
      org_id: 'org', site_id: 'site', developer_org_id: 'typeroll', installation_id: 'install-ad', permission: 'admin',
      method: 'POST', path: '/v1/admin/advanced-design/upload', body_sha256: createHash('sha256').update(JSON.stringify(input)).digest('hex'),
    }));
  });

  it('passes on the app\'s refusal with its own words and status', async () => {
    const app = (await filmApp('org', 'site', 'admin'))!;
    mocks.request.mockResolvedValue({ status: 409, data: { error: 'Another upload is in progress.' } });
    await expect(openFilmUpload(app, person, input)).rejects.toMatchObject({ name: 'FilmUploadError', status: 409, code: 'film_upload_refused', message: 'Another upload is in progress.' });
  });

  it('answers 502 when the app fails or answers without an upload', async () => {
    const app = (await filmApp('org', 'site', 'admin'))!;
    for (const answer of [{ status: 500, data: { error: 'Internal error' } }, { status: 503, data: null }, { status: 200, data: { ok: true } }, { status: 200, data: 'up_1' }, { status: 200, data: { upload_id: 7 } }]) {
      mocks.request.mockResolvedValue(answer);
      await expect(openFilmUpload(app, person, input), JSON.stringify(answer)).rejects.toMatchObject({ status: 502, code: 'film_upload_refused' });
    }
    mocks.request.mockResolvedValue({ status: 200, data: { ok: true } });
    await expect(openFilmUpload(app, person, input)).rejects.toThrow('The app could not take the film now.');
  });
});
