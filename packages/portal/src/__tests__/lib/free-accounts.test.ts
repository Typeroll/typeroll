import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths, type OrganizationServiceAccess } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { assertSiteAppAccess, evaluateOrganizationAccess, initialOrganizationAccess, organizationAccessPolicy,
  organizationRequestRefusal, organizationUploadTtl, permitsOrganizationOperation } from '../../lib/organization-access';
import { signFormToken } from '../../lib/forms-signing';
const policy = { mode: 'free' as const, own_smtp: true, contact_url: 'https://example.invalid/subscribe' };
const expired: OrganizationServiceAccess = { schema_version: 1, initial_period: { starts_at: '2026-01-01T00:00:00Z', ends_at: '2026-01-31T00:00:00Z', read_until: '2026-05-01T00:00:00Z' } };
const request = (path: string, method='POST') => new Request(`https://portal.test${path}`, {method});
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  vi.stubEnv('TYPEROLL_ORGANIZATION_ACCESS_POLICY', JSON.stringify(policy));
  vi.stubEnv('PREVIEW_HMAC_SECRET', 'synthetic-preview-secret-with-more-than-32-characters');
  vi.stubEnv('FORMS_HMAC_SECRET', 'synthetic-forms-secret-with-more-than-32-characters');
  await getStore().setDoc(paths.org('default'), { name: 'Free', service_access: initialOrganizationAccess(policy, new Date()) });
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
describe('free account lifecycle', () => {
  it('creates accounts without deadlines and restores expired trials without activating publishing', () => {
    expect(organizationAccessPolicy()).toEqual(policy);
    const initial = initialOrganizationAccess(policy, new Date('2026-01-01'));
    expect(initial).toEqual({schema_version:1, account_mode:'free'});
    for(const access of [initial,expired]) {
      const view=evaluateOrganizationAccess(access,policy,Date.parse('2030-01-01'));
      expect(view).toMatchObject({state:'free',account_mode:'free',can_read:true,can_write:true,can_publish:false,can_accept_forms:false,own_smtp:true,ends_at:null});
      for(const op of ['read','write','preview'] as const)expect(permitsOrganizationOperation(view,op)).toBe(true);
      for(const op of ['publish','apps','forms'] as const)expect(permitsOrganizationOperation(view,op)).toBe(false);
    }
    expect(evaluateOrganizationAccess(undefined,policy).state).toBe('unrestricted');
    expect(evaluateOrganizationAccess(initial,null).can_publish).toBe(true);
  });
  it('paid access expires into free editing and preview, preserving the old stored deadlines', () => {
    const deadline='2026-12-01T00:00:00Z';
    const paid:OrganizationServiceAccess={...expired,override:{state:'active',ends_at:deadline,read_until:null}};
    expect(evaluateOrganizationAccess(paid,policy,Date.parse(deadline)-1)).toMatchObject({state:'active',can_publish:true,can_use_apps:true,can_accept_forms:true,own_smtp:false});
    for(const state of ['active','paused','cancelled'] as const) {
      expect(evaluateOrganizationAccess({...paid,override:{...paid.override!,state}},policy,Date.parse(deadline))).toMatchObject({state:'free',can_write:true,can_publish:false,ends_at:null});
    }
    expect(paid.initial_period).toEqual(expired.initial_period);
    expect(evaluateOrganizationAccess({...paid,override:{...paid.override!,ends_at:'bad'}},policy).can_write).toBe(false);
  });
  it('enforces publication admission while keeping writes, forecasts and recovery reachable', async () => {
    for(const path of ['/api/sites/s/deploy','/api/v1/sites/s/deploys','/api/v1/sites/s/publishing/prepare','/api/sites/s/publishing/cutover','/api/sites/s/publishing/domains']) {
      expect((await organizationRequestRefusal('default',request(path)))?.status).toBe(403);
    }
    for(const [path,method] of [['/api/v1/sites/s/pages','POST'],['/api/sites/s/preview-link','POST'],['/api/v1/sites/s/export','GET'],['/api/v1/sites/s/publishing/impact','GET'],['/api/v1/sites/s/publishing/domains/release','POST'],['/api/sites/s/publishing/domains/release','POST']]) {
      expect(await organizationRequestRefusal('default',request(path,method))).toBeNull();
    }
    expect(await organizationUploadTtl('default')).toBe(300);
    await getStore().updateDoc(paths.org('default'), {service_access:{schema_version:1,account_mode:'free',override:{state:'active',ends_at:new Date(Date.now()+4500).toISOString(),read_until:null}}});
    expect(await organizationUploadTtl('default')).toBe(300);
  });
  it('keeps manually approved app pilots bound to one owning organization and Site', async () => {
    await expect(assertSiteAppAccess('default','pilot')).rejects.toMatchObject({status:403});
    await getStore().updateDoc(paths.org('default'),{service_access:{schema_version:1,account_mode:'free',app_site_ids:['pilot']}});
    await expect(assertSiteAppAccess('default','pilot')).resolves.toBeUndefined();
    await expect(assertSiteAppAccess('default','other')).rejects.toMatchObject({status:403});
    await getStore().updateDoc(paths.org('default'),{service_access:{schema_version:1,account_mode:'free',app_site_ids:'pilot'}});
    await expect(assertSiteAppAccess('default','pilot')).rejects.toMatchObject({status:403});
  });
});
it('renders inert preview forms on free accounts and refuses actual submissions', async () => {
  const store=getStore();
  await store.setDoc(paths.site('default','s'),{name:'Free Site'});
  await store.setDoc(paths.version('default','s','main'),{name:'Main',kind:'main',created_at:new Date().toISOString()});
  await store.setDoc(`${paths.forms('default','s')}/contact`, {name:'Contact',actions:[],created_at:new Date().toISOString(),steps:[{id:'one',blocks:[{id:'email',type:'form/email',data:{name:'email',label:'Email',required:true}}]}]});
  await store.setDoc(`${paths.pages('default','s','main')}/home`,{title:'Home',slug:'home',status:'published',content_mode:'blocks',blocks:[{id:'form',type:'core/form',data:{form_id:'contact'}}]});
  vi.stubEnv('PORTAL_PUBLIC_URL','https://portal.test');
  const {renderPreview}=await import('../../lib/render-preview');
  const plain=(await renderPreview('default','s','home','main',{allowScripts:true}))!;
  expect(plain).toContain('name="_preview" value="1"');
  expect(plain).toContain('The website’s account needs to be upgraded');
  expect(plain).not.toContain(signFormToken('default','s','contact'));
  const {POST}=await import('../../pages/api/forms/submit');
  const submit=(formToken:string)=>POST({request:new Request('https://portal.test/api/forms/submit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:formToken,data:{email:'synthetic@example.test'}})})} as never) as Promise<Response>;
  const response=await submit(signFormToken('default','s','contact'));
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({code:'form_account_upgrade_required',error:expect.stringContaining('Your form was not sent')});
  expect(await store.listDocs(paths.submissions('default','s'))).toHaveLength(0);
});

it('refuses submissions on a published Site after its subscription ends, in the Site language', async () => {
  const store=getStore();
  await store.setDoc(paths.site('default','live'),{name:'Live Site',domain:'site.example',language:'sv'});
  await store.setDoc(`${paths.forms('default','live')}/contact`,{name:'Contact',actions:[],steps:[{id:'one',blocks:[{id:'email',type:'form/email',data:{name:'email',label:'Email'}}]}]});
  await store.updateDoc(paths.org('default'),{service_access:{schema_version:1,account_mode:'free',override:{state:'cancelled',ends_at:new Date().toISOString(),read_until:null}}});
  const {POST}=await import('../../pages/api/forms/submit');
  const token=signFormToken('default','live','contact');
  for(const html of [false,true]) {
    const body=html?new URLSearchParams({_token:token,email:'synthetic@example.test'}):JSON.stringify({token,data:{email:'synthetic@example.test'}});
    const response=await POST({request:new Request('https://portal.test/api/forms/submit',{method:'POST',headers:{'Content-Type':html?'application/x-www-form-urlencoded':'application/json',Accept:html?'text/html':'application/json','Accept-Language':'en'},body})} as never) as Response;
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('Formuläret har inte skickats. Webbplatsens konto behöver uppgraderas');
  }
  expect(await store.listDocs(paths.submissions('default','live'))).toHaveLength(0);
});


it('returns the upgrade refusal as JSON to the real multipart Forms runtime', async () => {
  const store=getStore();
  await store.setDoc(paths.site('default','live-runtime'),{name:'Runtime Site',language:'sv'});
  await store.updateDoc(paths.org('default'),{service_access:{schema_version:1,account_mode:'free',override:{state:'cancelled',ends_at:new Date().toISOString(),read_until:null}}});
  const {POST}=await import('../../pages/api/forms/submit');
  const data=new FormData();data.set('_token',signFormToken('default','live-runtime','contact'));data.set('_protocol','1');data.set('email','synthetic@example.test');
  const response=await POST({request:new Request('https://forms.test/api/forms/submit',{method:'POST',headers:{Accept:'application/json'},body:data})} as never) as Response;
  expect(response.status).toBe(403);
  expect(response.headers.get('content-type')).toContain('application/json');
  expect(await response.json()).toMatchObject({code:'form_account_upgrade_required',error:expect.stringContaining('Formuläret har inte skickats')});
  expect(await store.listDocs(paths.submissions('default','live-runtime'))).toHaveLength(0);
});
