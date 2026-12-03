import {createHash} from 'node:crypto';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const mock=vi.hoisted(()=>({guard:vi.fn(),permission:vi.fn(),getDoc:vi.fn(),resolve:vi.fn(),approved:vi.fn(),sign:vi.fn()}));
vi.mock('../../lib/access',()=>({requireSiteAccess:mock.guard,requirePermission:mock.permission,json:(body:unknown,status=200)=>Response.json(body,{status})}));
vi.mock('../../lib/datastore',()=>({getStore:()=>({getDoc:mock.getDoc})}));
vi.mock('../../lib/extensions/resolution',()=>({resolveExtensionVersion:mock.resolve}));
vi.mock('../../lib/extensions/native-admin',()=>({approvedNativeAdmin:mock.approved}));
vi.mock('../../lib/extensions/auth',async load=>({...await load<object>(),signDelegatedExtensionToken:mock.sign,extensionIssuer:()=> 'https://portal.example.test'}));
import {POST} from '../../pages/api/sites/[siteId]/extensions/[installationId]/admin-session';
import {sendAppRequest} from '../../lib/extensions/native-admin-client';
const EMPTY_SHA256='e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const sha256=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
const getBinding={method:'GET',path:'/items',body_sha256:EMPTY_SHA256};
const post=(body:object)=>POST({cookies:{},locals:{},params:{siteId:'site',installationId:'install'},request:new Request('https://portal.example.test/session',{method:'POST',body:JSON.stringify(body)})} as never);
const call=(request:unknown=getBinding)=>post({page_id:'settings',request});
describe('native admin session authorization',()=>{
 beforeEach(()=>{
  vi.resetAllMocks();mock.guard.mockResolvedValue({ok:true,value:{owner_org_id:'owner',site:{id:'site'},session:{userId:'user'},permission:'admin'}});
  mock.permission.mockReturnValue({ok:true});mock.getDoc.mockResolvedValue({id:'install',status:'enabled',extension_id:'app',granted_scopes:['content:read']});
  mock.resolve.mockResolvedValue({version:{version:'1.1.0',manifest:{admin:{pages:[{id:'settings',minimum_permission:'admin',native:{sdk_version:1,api_base_url:'https://app.example/v1'}}]}}}});
  mock.approved.mockResolvedValue(true);mock.sign.mockImplementation(()=>({token:`synthetic-${mock.sign.mock.calls.length}`,claims:{exp:123}}));
 });
 afterEach(()=>vi.unstubAllGlobals());
 it('binds the delegated token to the authenticated user and owner organization',async()=>{
  const response=await call();expect(response.status).toBe(200);expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(mock.sign).toHaveBeenCalledWith(expect.objectContaining({sub:'user',org_id:'owner',site_id:'site',installation_id:'install',aud:'app',token_use:'portal_admin',page_id:'settings',version:'1.1.0',
   method:'GET',path:'/v1/items',body_sha256:EMPTY_SHA256}));
 });
 it('never signs a token for a denied session, disabled app, unapproved release or insufficient role',async()=>{
  mock.guard.mockResolvedValueOnce({ok:false,response:new Response(null,{status:401})});expect((await call()).status).toBe(401);
  mock.getDoc.mockResolvedValueOnce({status:'disabled'});expect((await call()).status).toBe(404);
  mock.approved.mockResolvedValueOnce(false);expect((await call()).status).toBe(403);
  mock.permission.mockReturnValueOnce({ok:false,response:new Response(null,{status:403})});expect((await call()).status).toBe(403);
  expect(mock.sign).not.toHaveBeenCalled();
 });
 it('returns only the app context, without a proof, when no app request is named',async()=>{
  const response=await post({page_id:'settings'});expect(response.status).toBe(200);
  const body=await response.json();expect(body.token).toBeUndefined();expect(body.native.api_base_url).toBe('https://app.example/v1');
  expect(mock.sign).not.toHaveBeenCalled();
 });
 it('binds the proof to the uppercase method, the path with query the app receives and the body hash',async()=>{
  expect((await call({method:'get',path:'/items?q=a b&page=2',body_sha256:EMPTY_SHA256})).status).toBe(200);
  expect(mock.sign).toHaveBeenCalledWith(expect.objectContaining({token_use:'portal_admin',method:'GET',path:'/v1/items?q=a%20b&page=2',body_sha256:EMPTY_SHA256}));
 });
 it('refuses a malformed request binding without signing',async()=>{
  for(const request of [{...getBinding,body_sha256:'A'.repeat(64)},{...getBinding,method:'TRACE'},{...getBinding,path:'//evil.example/items'},{...getBinding,path:'/../steal'},{method:'GET',path:'/items'},'GET /items'])
   expect((await call(request)).status).toBe(400);
  expect(mock.sign).not.toHaveBeenCalled();
 });
 it('mints one proof per browser request, covering the exact bytes the browser sends',async()=>{
  const fetcher=vi.fn(async(_url:string,_init:RequestInit)=>Response.json({ok:true}));vi.stubGlobal('fetch',fetcher);
  const mint=async(request:unknown)=>(await call(request)).json();
  await sendAppRequest({base:'https://app.example/v1',path:'/items?q=a b',options:{method:'get'},mint});
  const body={b:1,a:'å',nested:{z:[1,'x']}};
  await sendAppRequest({base:'https://app.example/v1',path:'/items/save',options:{method:'post',body},mint});
  expect(mock.sign).toHaveBeenCalledTimes(2);expect(fetcher).toHaveBeenCalledTimes(2);
  for(const [index,[url,init]] of fetcher.mock.calls.entries()){
   const claims=mock.sign.mock.calls[index]![0];const target=new URL(url);
   expect(init.method).toBe(claims.method);expect(claims.method).toMatch(/^[A-Z]+$/);
   expect(`${target.pathname}${target.search}`).toBe(claims.path);
   expect((init.headers as Record<string,string>).Authorization).toBe(`Bearer synthetic-${index+1}`);
   expect(claims.body_sha256).toBe(sha256(init.body===undefined?'':init.body as Uint8Array));
  }
  expect(mock.sign.mock.calls[0]![0]).toMatchObject({method:'GET',path:'/v1/items?q=a%20b',body_sha256:EMPTY_SHA256});
  expect(fetcher.mock.calls[0]![1].body).toBeUndefined();
  const sent=fetcher.mock.calls[1]![1].body as Uint8Array;
  expect(new TextDecoder().decode(sent)).toBe(JSON.stringify(body));
  expect(mock.sign.mock.calls[1]![0]).toMatchObject({method:'POST',path:'/v1/items/save',body_sha256:sha256(Buffer.from(JSON.stringify(body),'utf8'))});
 });
});
