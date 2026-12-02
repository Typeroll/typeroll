import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { cacheSandbox, readCachedSandbox } from '../packages/portal/src/lib/builds/sandbox-cache.mjs';
import { acquireBuildSandbox, uploadBuildOutputs } from '../packages/portal/src/lib/builds/executor.mjs';
import { packDependencies, restoreDependencies } from '../packages/portal/src/lib/builds/dependency-cache.mjs';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const bytes=Buffer.from('whole unchanged pinned package fixture'),digest=sha(bytes),scope='a'.repeat(64);
const cachedFile=root=>path.join(root,'node_modules/.cache/typeroll-sandbox',digest+'.deb');
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'build-startup-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return root;}
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};

test('cold acquisition1 external call becomes warm0 calls through the unchanged actual dependency archive',async t=>{
  const cold=await fixture(t),warm=await fixture(t);let network=0;
  const fetch=async()=>{network++;return new Response(bytes);};
  const first=await acquireBuildSandbox(cold,fetch,['https://upstream.example/file'],digest,()=>{});
  assert.equal(first.cached,false);assert.equal(network,1);assert.deepEqual(first.bytes,bytes);
  await fs.mkdir(path.join(cold,'node_modules'),{recursive:true});await fs.writeFile(path.join(cold,'node_modules','inert.txt'),'locked dependency');
  await cacheSandbox(cold,first.bytes,digest);
  const packed=await packDependencies(cold,scope);
  await restoreDependencies(warm,packed,scope,sha(packed));
  const second=await acquireBuildSandbox(warm,async()=>assert.fail('warm sandbox must not use an external host'),['https://upstream.example/file'],digest,()=>{});
  assert.equal(second.cached,true);assert.deepEqual(second.bytes,first.bytes);assert.equal(network,1);
  assert.equal(await fs.readFile(path.join(warm,'node_modules','inert.txt'),'utf8'),'locked dependency');
  const stat=await fs.lstat(cachedFile(warm));assert.equal(stat.mode&0o111,0);assert.equal(stat.nlink,1);
});
test('older dependency archives without a sandbox retain the upstream-first download and can populate the cache',async t=>{
  const old=await fixture(t),warm=await fixture(t);await fs.mkdir(path.join(old,'node_modules'));await fs.writeFile(path.join(old,'node_modules','old.txt'),'old valid dependency');
  const archive=await packDependencies(old,scope);await restoreDependencies(warm,archive,scope,sha(archive));
  const calls=[];const acquired=await acquireBuildSandbox(warm,async(url)=>{calls.push(url);return url.includes('upstream')?new Response('',{status:503}):new Response(bytes);},['https://upstream.example/file','https://mirror.example/file'],digest,()=>{});
  assert.equal(acquired.cached,false);assert.deepEqual(calls,['https://upstream.example/file','https://mirror.example/file']);
  await cacheSandbox(warm,acquired.bytes,digest);assert.deepEqual(await readCachedSandbox(warm,digest),bytes);
  const next=await packDependencies(warm,scope),restored=await fixture(t);await restoreDependencies(restored,next,scope,sha(next));
  assert.equal((await acquireBuildSandbox(restored,async()=>assert.fail('populated archive must be warm'),[],digest)).cached,true);
});
test('each warm read rehashes the bytes and corruption cannot fall back to a healthy upstream',async t=>{
  const root=await fixture(t);await cacheSandbox(root,bytes,digest);assert.deepEqual(await readCachedSandbox(root,digest),bytes);
  await fs.writeFile(cachedFile(root),Buffer.alloc(bytes.length,0x78));let network=0;
  await assert.rejects(acquireBuildSandbox(root,async()=>{network++;return new Response(bytes);},['https://upstream.example/file'],digest,()=>{}),/integrity_failed/);
  assert.equal(network,0);await assert.rejects(cacheSandbox(root,bytes,digest),/integrity_failed/);
});
for(const kind of ['file_symlink','file_hardlink','file_directory','file_empty','file_oversized','ancestor_symlink','ancestor_file'])test(`rejects cached sandbox ${kind} without network fallback`,async t=>{
  const root=await fixture(t);await cacheSandbox(root,bytes,digest);const target=cachedFile(root);
  if(kind.startsWith('file_'))await fs.rm(target);
  if(kind==='file_symlink'){const external=path.join(root,'other.deb');await fs.writeFile(external,bytes);await fs.symlink(external,target);}
  if(kind==='file_hardlink'){const external=path.join(root,'other.deb');await fs.writeFile(external,bytes);await fs.link(external,target);}
  if(kind==='file_directory')await fs.mkdir(target);
  if(kind==='file_empty')await fs.writeFile(target,'');
  if(kind==='file_oversized')await fs.writeFile(target,Buffer.alloc(100001));
  if(kind.startsWith('ancestor_')){const directory=path.join(root,'node_modules/.cache/typeroll-sandbox');await fs.rm(directory,{recursive:true});if(kind==='ancestor_symlink'){const other=path.join(root,'other');await fs.mkdir(other);await fs.symlink(other,directory);}else await fs.writeFile(directory,'not a directory');}
  await assert.rejects(acquireBuildSandbox(root,async()=>assert.fail('invalid cache must not trigger an online replacement'),[],digest,()=>{}),/integrity_failed/);
});
test('cache admission requires exact pinned bounded bytes and a safe fixed digest path',async t=>{
  const root=await fixture(t);
  for(const [body,pin]of [[Buffer.from('other'),digest],[Buffer.alloc(0),sha(Buffer.alloc(0))],[Buffer.alloc(100001),sha(Buffer.alloc(100001))],[bytes,'../outside']])await assert.rejects(cacheSandbox(root,body,pin),/integrity_failed/);
  await assert.rejects(readCachedSandbox(root,'../outside'),/integrity_failed/);
});
test('a rejected or partially restored dependency archive cannot leave a sandbox candidate behind',async t=>{
  const source=await fixture(t),target=await fixture(t);await cacheSandbox(source,bytes,digest);
  const packed=await packDependencies(source,scope),truncated=packed.subarray(0,packed.length-5);
  await assert.rejects(restoreDependencies(target,truncated,scope,sha(truncated)));
  assert.equal(await readCachedSandbox(target,digest),null);
  let calls=0;assert.equal((await acquireBuildSandbox(target,async()=>{calls++;return new Response(bytes);},['https://upstream.example/file'],digest,()=>{})).cached,false);assert.equal(calls,1);
  await fs.mkdir(path.join(target,'node_modules'));await fs.writeFile(path.join(target,'node_modules','fresh.txt'),'npm ci replacement');
  await cacheSandbox(target,bytes,digest);assert.deepEqual(await readCachedSandbox(target,digest),bytes);
});
test('a substituted downloaded package still stops before mirror fallback or cache admission',async t=>{
  const root=await fixture(t),calls=[];
  await assert.rejects(acquireBuildSandbox(root,async url=>{calls.push(url);return new Response('substituted');},['https://upstream.example/file','https://mirror.example/file'],digest,()=>{}),/integrity_failed/);
  assert.deepEqual(calls,['https://upstream.example/file']);assert.equal(await readCachedSandbox(root,digest),null);
});
test('independent immutable output uploads both start before either completes and completion waits for both',async()=>{
  const required=deferred(),optional=deferred(),startedRequired=deferred(),startedOptional=deferred();let finished=false;
  const result=uploadBuildOutputs(()=>{startedRequired.resolve();return required.promise;},()=>{startedOptional.resolve();return optional.promise;}).then(value=>{finished=true;return value;});
  await Promise.all([startedRequired.promise,startedOptional.promise]);required.resolve('receipt');await Promise.resolve();assert.equal(finished,false);
  optional.resolve('cache-sha');assert.deepEqual(await result,{status:'fulfilled',value:'cache-sha'});
});
test('required upload failure drains a pending cache upload before propagating the original failure',async()=>{
  const required=deferred(),optional=deferred(),startRequired=deferred(),startOptional=deferred(),failure=Error('required_failed');let finished=false;
  const result=uploadBuildOutputs(()=>{startRequired.resolve();return required.promise;},()=>{startOptional.resolve();return optional.promise;});
  const checked=result.then(()=>assert.fail('required failure must reject'),error=>{finished=true;assert.equal(error,failure);});
  await Promise.all([startRequired.promise,startOptional.promise]);required.reject(failure);await Promise.resolve();assert.equal(finished,false);
  optional.resolve('stored');await checked;assert.equal(finished,true);
});
test('optional upload failure stays optional but never permits completion before the required upload',async()=>{
  const required=deferred(),optional=deferred(),startRequired=deferred(),startOptional=deferred(),failure=Error('optional_failed');let finished=false;
  const result=uploadBuildOutputs(()=>{startRequired.resolve();return required.promise;},()=>{startOptional.resolve();return optional.promise;}).then(value=>{finished=true;return value;});
  await Promise.all([startRequired.promise,startOptional.promise]);optional.reject(failure);await Promise.resolve();assert.equal(finished,false);
  required.resolve();assert.deepEqual(await result,{status:'rejected',reason:failure});
});
test('synchronous upload throws still start and drain the other operation; absent optional work is harmless',async()=>{
  const optional=deferred(),started=deferred(),failure=Error('sync');let settled=false;
  const result=uploadBuildOutputs(()=>{throw failure;},()=>{started.resolve();return optional.promise;});
  const check=result.catch(error=>{settled=true;assert.equal(error,failure);});await started.promise;assert.equal(settled,false);optional.resolve();await check;
  assert.deepEqual(await uploadBuildOutputs(async()=>{},null),{status:'fulfilled',value:undefined});
});
test('executor restores inert dependencies before acquisition, captures before source execution, and snapshots cache after final repair',async()=>{
  const source=await fs.readFile(new URL('../packages/portal/src/lib/builds/executor.mjs',import.meta.url),'utf8');
  assert(source.indexOf('await restoreDependencies(work')<source.indexOf('await acquireBuildSandbox(work'));
  assert(source.indexOf('await cacheSandbox(work')<source.indexOf("await fs.mkdir(path.join(work, '.typeroll-runner'))"));
  assert(source.indexOf('await cacheSandbox(work')<source.indexOf('await packDependencies(work'));
  const finalArtifact=source.indexOf('const artifact = encodeArtifact(job.identity, artifactFiles)'),snapshot=source.indexOf('const cached = await fs.readFile(cachePath), hash = sha256(cached)'),uploads=source.indexOf('const cachedOutput = await uploadBuildOutputs(');
  assert(finalArtifact>source.indexOf('await materializePublication({})'));assert(snapshot>finalArtifact&&uploads>snapshot);
  assert(uploads<source.indexOf("const completed = await request('complete'"));
  assert.match(source,/setStage\('dependencies'\)[\s\S]*setStage\('sandbox'\)[\s\S]*setStage\('dependencies'\)/);
});
