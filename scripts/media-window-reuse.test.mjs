import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { preparedEntryKey, preparedMediaWindows, prepareMediaBatch } from './fixtures/static-publication/media.mjs';
import { createShareFallbackPlan } from './fixtures/static-publication/share-fallback.mjs';
import { shareCopyTarget } from './fixtures/static-publication/media-recipe.mjs';
import { cachedMediaWindows, materializeMediaBatches, materializationAccessIndices } from '../packages/portal/src/lib/builds/executor.mjs';
const sha=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const copy=value=>structuredClone(value);
function fixture(count=326){
  const entries=Array.from({length:count},(_,i)=>({id:'image-'+i,sha256:sha(String(i)),mime_type:'image/jpeg',size_bytes:1234,
    source_key:'private/media/site/originals/'+i+'.jpg',public_key:'media/site/'+i+'.jpg',public_path:'/'+i+'.jpg',cdn_url:'https://media.site.test/'+i+'.jpg',aliases:[]}));
  const manifest={account_id:'a'.repeat(32),original_bucket:'private',public_bucket:'public',site_prefix:'media/site',delivery:'r2',website_host:'site.test',media_host:'media.site.test',entries};
  const publication={publication_id:'b'.repeat(64),media_manifest:manifest,media:copy(entries),settings:{}};
  const preparedEntries=Object.fromEntries(entries.map(entry=>[preparedEntryKey(publication,manifest,entry),{media:[{...entry,width:100,height:100,variants:[]}],files:[]}]));
  const sourceHash=sha(publication),reusableFiles={};
  return{publication,preparedEntries,reusableFiles,sourceHash,plan(){return{...preparedMediaWindows(publication,{preparedEntries:this.preparedEntries,reusableFiles:this.reusableFiles}),source_sha256:sourceHash};},windows(plan=this.plan()){return cachedMediaWindows(plan,publication,this.preparedEntries,this.reusableFiles,sourceHash);}};
}
test('326 unchanged external images produce identical ordinary output with one offline prepass and no grants',async()=>{
  const f=fixture(),before=globalThis.fetch;globalThis.fetch=()=>assert.fail('metadata-only reuse must not read any object');
  try{
    const ordinary={files:[],media:[],prepared_entries:{},metadata_reused:0};let oldStarts=0,oldGrants=0;
    for(let cursor=0;cursor<326;){oldStarts++;oldGrants++;const batch=await prepareMediaBatch(f.publication,'/unused',cursor,{materialize:true,captureMetadata:true,preparedEntries:f.preparedEntries});ordinary.files.push(...batch.files);ordinary.media.push(...batch.media);Object.assign(ordinary.prepared_entries,batch.prepared_entries);ordinary.metadata_reused+=batch.metadata_reused;cursor=batch.cursor;}
    let newGrants=0;const actual=await materializeMediaBatches(326,f.windows(),async()=>{newGrants++;assert.fail('all windows were verified reusable');});
    assert.deepEqual(actual,ordinary);assert.equal(oldStarts,4);assert.equal(oldGrants,4);assert.equal(newGrants,0);assert.equal(actual.metadata_reused,326);
  }finally{globalThis.fetch=before;}
});
test('v3 animated and rotated metadata stays identical on ordinary and supervisor warm paths when alias proof changes',async()=>{
  for(const animated of [true,false]){
    const f=fixture(1),manifest=f.publication.media_manifest,entry=manifest.entries[0];manifest.media_recipe='v3';
    const cached={...entry,width:100,height:animated?100:200,source_width:animated?100:200,source_height:100,animated,variants:[]};
    f.preparedEntries={[preparedEntryKey(f.publication,manifest,entry)]:{media:[cached],files:[]}};
    const base='https://old.media.test/image.jpg';
    entry.registered_variant_aliases=[base,...['webp','avif'].map(format=>`${base}.v2.original.${entry.sha256.slice(0,16)}.${format}`)];
    const before=globalThis.fetch;globalThis.fetch=()=>assert.fail('warm current-alias proof needs no storage');
    try{
      for(const aliases of [entry.registered_variant_aliases,[]]){
        entry.registered_variant_aliases=aliases;
        const ordinary=await prepareMediaBatch(f.publication,'/unused',0,{materialize:true,captureMetadata:true,preparedEntries:f.preparedEntries});
        const actual=await materializeMediaBatches(1,f.windows(),async()=>assert.fail('whole-window reuse should remain available'));
        assert.deepEqual(actual.media,ordinary.media);assert.deepEqual(actual.prepared_entries,ordinary.prepared_entries);
        assert.equal(actual.media[0].animated,animated);assert.equal(actual.media[0].source_width,cached.source_width);
      }
    }finally{globalThis.fetch=before;}
  }
});
test('installed v2-key supervisors reject v3 cached windows and the current frozen ordinary materializer preserves new metadata',async()=>{
  const f=fixture(1),manifest=f.publication.media_manifest,entry=manifest.entries[0];manifest.media_recipe='v3';
  const cached={...entry,width:100,height:100,source_width:100,source_height:100,animated:true,variants:[]};
  const currentKey=preparedEntryKey(f.publication,manifest,entry);f.preparedEntries={[currentKey]:{media:[cached],files:[]}};
  const plan=f.plan();assert.equal(plan.windows[0].keys[0],currentKey);
  // Installed Core74 has the same v2 scope/receipt/key algorithm, but no
  // manifest version selection. Its prepass catch runs ordinary frozen code.
  const installedKey=preparedEntryKey(f.publication,{...manifest,media_recipe:'v2'},entry,false);
  assert.notEqual(currentKey,installedKey);
  assert.throws(()=>{if(plan.windows[0].keys[0]!==installedKey)throw Error('media_reuse_plan_identity');},/media_reuse_plan_identity/);
  const fourFieldSnapshot={...entry,width:cached.width,height:cached.height,variants:cached.variants};
  const before=globalThis.fetch;globalThis.fetch=()=>assert.fail('ordinary current frozen materializer reuses metadata without image encoding or reads');
  try{
    const ordinary=await prepareMediaBatch(f.publication,'/unused',0,{materialize:true,captureMetadata:true,preparedEntries:f.preparedEntries});
    assert.equal(ordinary.metadata_reused,1);assert.equal(ordinary.media[0].animated,true);assert.equal(ordinary.media[0].source_width,100);
    assert.notDeepEqual(ordinary.media[0],fourFieldSnapshot,'the old lossy snapshot must not be accepted for a v3 window');
  }finally{globalThis.fetch=before;}
});
test('icons in separate windows keep local byte materialization while the other windows skip grants',async()=>{
  const f=fixture();f.publication.settings={favicon:f.publication.media[0].cdn_url,apple_touch_icon:f.publication.media[325].cdn_url};
  const windows=f.windows();assert.deepEqual([...windows.keys()],[100,200]);const calls=[];
  const result=await materializeMediaBatches(326,windows,async(cursor,maximum)=>{calls.push({cursor,maximum});return{cursor:cursor+maximum,total:326,files:[],media:[],prepared_entries:{},metadata_reused:maximum-1};});
  assert.deepEqual(calls,[{cursor:0,maximum:100},{cursor:300,maximum:26}]);assert.equal(result.metadata_reused,324);assert.equal(1+calls.length,3,'one prepass plus two materialization sandboxes instead of four');
});
test('partial time-budget batches never cross a grant window or lose later reusable windows',async()=>{
  const f=fixture();f.publication.settings.favicon=f.publication.media[0].cdn_url;const calls=[];
  const result=await materializeMediaBatches(326,f.windows(),async(cursor,maximum)=>{calls.push([cursor,maximum]);const next=cursor===0?37:cursor+maximum;return{cursor:next,total:326,files:[],media:[],prepared_entries:{},metadata_reused:0};});
  assert.deepEqual(calls,[[0,100],[37,63]]);assert.equal(result.metadata_reused,226);
});
test('cold entries, missing metadata, local-only files and missing exact Pages bytes never skip a window',()=>{
  for(const mutate of [f=>{f.preparedEntries={};},f=>{const key=Object.keys(f.preparedEntries)[5];delete f.preparedEntries[key];},f=>{Object.values(f.preparedEntries)[5].files=[{path:'/5.jpg',sha256:'c'.repeat(64),size:5,local_only:true}];},f=>{Object.values(f.preparedEntries)[5].files=[{path:'/5.jpg',sha256:'c'.repeat(64),size:5}];}]){const f=fixture();mutate(f);assert.equal(f.plan().windows[0].keys,null);}
});
test('source, destination, role and alias drift invalidate the frozen prepass entry key',()=>{
  for(const mutate of [p=>p.media_manifest.entries[3].sha256='d'.repeat(64),p=>p.media_manifest.entries[3].aliases.push({url:'https://old.test/3.jpg',key:'old/3.jpg'}),p=>p.media_manifest.media_host='other.test',p=>p.media_manifest.entries[3].public_path='/new.jpg',p=>p.settings.favicon=p.media[3].cdn_url]){const f=fixture();mutate(f.publication);assert.equal(f.plan().windows[0].keys,null);}
});
test('remote share reuse requires its exact source-bound copy and valid frozen redirect capacity',()=>{
  const f=fixture(1),entry=f.publication.media_manifest.entries[0];entry.share_source=true;entry.size_bytes=400000;
  const manifest=f.publication.media_manifest;manifest.share_fallback=createShareFallbackPlan(manifest,'');const target=shareCopyTarget(manifest,entry);
  const prior={media:[{...entry,width:2400,height:1600,variants:[],share_copy:{kind:target.kind,url:target.url,mime_type:target.mime_type,sha256:'d'.repeat(64),size_bytes:1000,width:1200,height:800}}],files:[]};
  f.preparedEntries={[preparedEntryKey(f.publication,manifest,entry)]:prior};assert(Array.isArray(f.plan().windows[0].keys));
  const original=copy(prior.media[0].share_copy);for(const mutate of [v=>v.url='https://evil.test/image.jpg',v=>v.sha256='bad',v=>v.width=0]){mutate(prior.media[0].share_copy);assert.equal(f.plan().windows[0].keys,null);prior.media[0].share_copy=copy(original);}
  manifest.share_fallback.static_redirects=2000;assert.equal(f.plan().windows[0].keys,null);
});
test('supervisor rejects forged provenance, output bytes and malformed plan/window identities',()=>{
  for(const mutate of [p=>p.publication_id='foreign',p=>p.source_sha256='e'.repeat(64),p=>p.total++,p=>p.windows.pop(),p=>p.windows[1].cursor++,p=>p.windows[0].keys.pop(),p=>p.windows[0].keys[0]='f'.repeat(64),p=>p.windows[0].keys[0]=p.windows[0].keys[1]]){const f=fixture(),plan=f.plan();mutate(plan);assert.throws(()=>f.windows(plan));}
  const f=fixture();const key=Object.keys(f.preparedEntries)[0];f.preparedEntries[key].files=[{path:'/0.jpg',sha256:'c'.repeat(64),size:10,local_only:true}];const plan=f.plan();plan.windows[0].keys=Array.from({length:100},(_,i)=>Object.keys(f.preparedEntries)[i]);assert.throws(()=>f.windows(plan),/media_reuse_plan_identity/);
});
test('materialization rejects empty progress, cross-window jumps, mismatched totals and impossible reuse counts',async()=>{
  for(const invalid of [{cursor:0},{cursor:101},{cursor:1,total:999},{cursor:1,metadata_reused:2},{cursor:1.5}])await assert.rejects(materializeMediaBatches(326,new Map(),async()=>({cursor:1,total:326,files:[],media:[],...invalid})),/media_materialization_scope_mismatch/);
});
test('retained windows preserve their cache descriptors without inserting old media metadata into current output',async()=>{
  const f=fixture(201),original=f.publication.media_manifest;
  f.publication.retained_media_manifests=[{...original,entries:original.entries.slice(0,100)}];
  f.publication.media_manifest={...original,entries:original.entries.slice(100)};
  f.publication.media=copy(f.publication.media_manifest.entries);
  const result=await materializeMediaBatches(201,f.windows(),async()=>assert.fail('all retained/current entries are reusable'));
  assert.equal(result.metadata_reused,201);assert.equal(result.media.length,101);
  assert.deepEqual(result.media.map(m=>m.id),f.publication.media.map(m=>m.id));assert.equal(Object.keys(result.prepared_entries).length,201);
});
test('exact cached Pages descriptors survive the prepass and reject target availability drift',async()=>{
  const f=fixture(1),key=Object.keys(f.preparedEntries)[0],file={path:'/0.jpg',sha256:'c'.repeat(64),size:1234};
  f.preparedEntries[key].files=[file];f.reusableFiles['0.jpg']={sha256:file.sha256,size:file.size};
  const result=await materializeMediaBatches(1,f.windows(),async()=>assert.fail('exact Pages proof is reusable'));
  assert.deepEqual(result.files,[{...file,reused:true}]);
  f.reusableFiles['0.jpg'].size++;assert.equal(f.plan().windows[0].keys,null);
});

test('old frozen sources may continue their original100-entry cursor protocol after partial progress',async()=>{
  const calls=[];
  await materializeMediaBatches(326,new Map(),async(cursor,maximum)=>{
    calls.push([cursor,maximum]);const next=cursor===0?37:Math.min(cursor+100,326);
    return{cursor:next,total:326,files:[],media:[]};
  });
  assert.deepEqual(calls,[[0,100],[37,100],[137,100],[237,89]]);
});

test('supervisor independently rejects a forged old key after manifest, source aliases, role or capacity drift',()=>{
  for(const mutate of [p=>p.media_manifest.media_host='other.test',p=>p.media_manifest.public_bucket='other',p=>p.media_manifest.entries[0].aliases.push({url:'https://old.test/image.jpg',key:'old/key'}),p=>p.settings.favicon=p.media[0].cdn_url,p=>p.pages=[{og_image:p.media[0].cdn_url}],p=>p.media_manifest.share_fallback={format:1,static_redirects:2000,max_copies:1,scope:'f'.repeat(64)}]){
    const f=fixture(1),plan=f.plan(),publication=copy(f.publication);mutate(publication);
    // Bind the forged plan to the actual new publication bytes, while reusing
    // its old receipt key. Source identity alone must not authorize that key.
    const currentHash=sha(publication);plan.source_sha256=currentHash;
    if(publication.media_manifest.share_fallback){publication.media_manifest.entries[0].share_source=true;plan.source_sha256=sha(publication);}
    assert.throws(()=>cachedMediaWindows(plan,publication,f.preparedEntries,f.reusableFiles,plan.source_sha256),/media_reuse_plan_identity/);
  }
});

test('supervisor refuses a formerly valid remote-share key after only redirect capacity changes',()=>{
  const f=fixture(1),entry=f.publication.media_manifest.entries[0],manifest=f.publication.media_manifest;
  entry.share_source=true;entry.size_bytes=400000;manifest.share_fallback=createShareFallbackPlan(manifest,'');
  const target=shareCopyTarget(manifest,entry);
  f.preparedEntries={[preparedEntryKey(f.publication,manifest,entry)]:{media:[{...entry,width:2400,height:1600,variants:[],share_copy:{kind:target.kind,url:target.url,mime_type:target.mime_type,sha256:'d'.repeat(64),size_bytes:1000,width:1200,height:800}}],files:[]}};
  const oldPlan=f.plan(),current=copy(f.publication);current.media_manifest.share_fallback.static_redirects=2000;
  oldPlan.source_sha256=sha(current);
  assert.throws(()=>cachedMediaWindows(oldPlan,current,f.preparedEntries,{},oldPlan.source_sha256),/media_reuse_plan_identity/);
});
test('supervisor refuses malformed cached media records without granting any reuse',()=>{
  const f=fixture(1),plan=f.plan();Object.values(f.preparedEntries)[0].media=[null];
  assert.throws(()=>f.windows(plan),/media_reuse_plan_identity/);
});
test('new pure helpers travel in frozen source and participate in renderer identity for older engines',async()=>{
  const fs=await import('node:fs/promises'),os=await import('node:os'),path=await import('node:path');
  const {createStaticPublicationProject}=await import('./lib/static-publication.mjs');
  const {rendererSourceDigest}=await import('../packages/site-template/src/lib/publication-render-identity.mjs');
  const parent=await fs.mkdtemp(path.join(os.tmpdir(),'media-window-frozen-')),destination=path.join(parent,'project');
  try{
    await createStaticPublicationProject({format:'typeroll-static-publication',format_version:2,pages:[],partials:[],media:[]},destination);
    const sources={};
    for(const helper of ['media-prepared','media-roles','media-recipe','media-receipt','share-fallback']){
      const file='scripts/'+helper+'.mjs',source=await fs.readFile(path.join(destination,file),'utf8');
      assert.equal(source,await fs.readFile(new URL('./fixtures/static-publication/'+helper+'.mjs',import.meta.url),'utf8'));
      sources[file]=sha(source);
    }
    const identity=rendererSourceDigest(sources);
    for(const file of Object.keys(sources))assert.notEqual(rendererSourceDigest({...sources,[file]:'changed'}),identity);
  }finally{await fs.rm(parent,{recursive:true,force:true});}
});

const frozenReuseCapability = 'export function preparedMediaWindows(';
const accessIndices = (f, cursor = 0, maximum = Math.min(100, f.publication.media_manifest.entries.length), job = {}) =>
  materializationAccessIndices({media_total:f.publication.media_manifest.entries.length,media_access_subset:true,...job}, f.publication, f.preparedEntries, f.reusableFiles, cursor, maximum, frozenReuseCapability);
test('one uncached icon among100 entries narrows signing targets from100 to1 without changing its window',()=>{
  const f=fixture(100);f.publication.settings.favicon=f.publication.media[53].cdn_url;
  assert.deepEqual(accessIndices(f),[53]);
  assert.equal(accessIndices(f).length,1);assert.equal(f.publication.media_manifest.entries.length,100);
});
test('sparse access is explicitly negotiated and old runtime, old source, cold and empty windows retain full grants',()=>{
  const f=fixture(100);f.publication.settings.favicon=f.publication.media[53].cdn_url;
  for(const flag of [undefined,false,1,'true'])assert.equal(accessIndices(f,0,100,{media_access_subset:flag}),undefined);
  assert.equal(materializationAccessIndices({media_total:100,media_access_subset:true},f.publication,f.preparedEntries,{},0,100,'export async function prepareMediaBatch(){}'),undefined);
  assert.equal(materializationAccessIndices({media_total:100,media_access_subset:true},f.publication,{}, {},0,100,frozenReuseCapability),undefined);
  assert.equal(accessIndices(fixture(100)),undefined,'whole-window skip must be separately validated');
  const cold=fixture(100);cold.preparedEntries={};assert.equal(accessIndices(cold),undefined);
});
test('sparse access respects partial windows and retained manifest absolute indices',()=>{
  const f=fixture(201);f.publication.settings.favicon=f.publication.media[53].cdn_url;
  assert.deepEqual(accessIndices(f,37,63),[53]);
  const manifest=f.publication.media_manifest;
  f.publication.retained_media_manifests=[{...manifest,entries:manifest.entries.slice(0,30)}];
  f.publication.media_manifest={...manifest,entries:manifest.entries.slice(30)};
  f.publication.media=f.publication.media.slice(30);
  assert.deepEqual(materializationAccessIndices({media_total:201,media_access_subset:true},f.publication,f.preparedEntries,{},10,100,frozenReuseCapability),[53]);
});
test('sparse access never omits changed source, aliases, host, bucket, role or corrupt metadata entries',()=>{
  for(const mutate of [f=>f.publication.media_manifest.entries[3].sha256='f'.repeat(64),f=>f.publication.media_manifest.entries[3].aliases.push({url:'https://old.test/a',key:'old/a'}),f=>f.publication.settings.favicon=f.publication.media[3].cdn_url,f=>{Object.values(f.preparedEntries)[3].media[0].public_path='/wrong.jpg';},f=>{Object.values(f.preparedEntries)[3].files=[{path:'/3.jpg',sha256:'bad',size:1}];},f=>{delete f.preparedEntries[Object.keys(f.preparedEntries)[3]];}]){
    const f=fixture(100);mutate(f);assert.deepEqual(accessIndices(f),[3]);
  }
  for(const mutate of [f=>f.publication.media_manifest.media_host='other.test',f=>f.publication.media_manifest.public_bucket='other']){
    const f=fixture(100);mutate(f);assert.equal(accessIndices(f),undefined,'every changed target entry needs its ordinary grant');
  }
  const f=fixture(100);Object.values(f.preparedEntries)[3].media=[null];assert.equal(accessIndices(f),undefined,'malformed proof falls back to the full window');
  for(const [cursor,maximum]of [[-1,100],[0,101],[37,100],[0,0],[0,1.5]])assert.equal(accessIndices(f,cursor,maximum),undefined);
});
test('sparse access requires exact Pages availability and valid source-bound remote-share capacity',()=>{
  const f=fixture(100),entry=f.publication.media_manifest.entries[3],key=preparedEntryKey(f.publication,f.publication.media_manifest,entry);
  const file={path:'/3.jpg',sha256:'c'.repeat(64),size:5};f.preparedEntries[key].files=[file];
  f.reusableFiles['3.jpg']={sha256:file.sha256,size:5};
  f.publication.settings.favicon=f.publication.media[53].cdn_url;
  assert.deepEqual(accessIndices(f),[53]);
  for(const proof of [undefined,{sha256:'d'.repeat(64),size:5},{sha256:file.sha256,size:6}]){
    f.reusableFiles['3.jpg']=proof;assert.deepEqual(accessIndices(f),[3,53]);
  }
  const g=fixture(100),manifest=g.publication.media_manifest,share=manifest.entries[3];
  share.share_source=true;share.size_bytes=400000;manifest.share_fallback=createShareFallbackPlan(manifest,'');
  g.preparedEntries=Object.fromEntries(manifest.entries.map(e=>[preparedEntryKey(g.publication,manifest,e),{media:[{...e,width:100,height:100,variants:[]}],files:[]}]));
  const prior=g.preparedEntries[preparedEntryKey(g.publication,manifest,share)].media[0],target=shareCopyTarget(manifest,share);
  Object.assign(prior,{width:2400,height:1600,share_copy:{kind:target.kind,url:target.url,mime_type:target.mime_type,sha256:'d'.repeat(64),size_bytes:1000,width:1200,height:800}});
  g.publication.settings.favicon=g.publication.media[53].cdn_url;
  assert.deepEqual(accessIndices(g),[53]);
  prior.share_copy.sha256='bad';assert.deepEqual(accessIndices(g),[3,53]);
  manifest.share_fallback.static_redirects=2000;assert.equal(accessIndices(g),undefined,'invalid global fallback capacity must not omit grants');
});
test('sparse and full grants materialize the exact same100-entry output with only the cold source read',async()=>{
  const f=fixture(100),entry=f.publication.media_manifest.entries[53],bytes=Buffer.from('%PDF-1.7 offline media fixture');
  Object.assign(entry,{mime_type:'application/pdf',size_bytes:bytes.length,sha256:sha(bytes.toString())});
  f.publication.media[53]=copy(entry);
  const indices=accessIndices(f);assert.deepEqual(indices,[53]);
  const original=globalThis.fetch,reads=[];
  globalThis.fetch=async url=>{reads.push(String(url));assert.equal(new URL(url).pathname,'/original/53');return new Response(bytes);};
  const credentials=selected=>({account_id:f.publication.media_manifest.account_id,original_bucket:'private',public_bucket:'public',publication_id:f.publication.publication_id,expires_at:Date.now()+60000,objects:{},originals:Object.fromEntries(selected.map(i=>[f.publication.media_manifest.entries[i].source_key,`https://${f.publication.media_manifest.account_id}.r2.cloudflarestorage.com/original/${i}`]))});
  try{
    const full=credentials(Array.from({length:100},(_,i)=>i)),sparse=credentials(indices);
    assert.equal(Object.keys(full.originals).length,100);assert.equal(Object.keys(sparse.originals).length,1);
    const options={materialize:true,captureMetadata:true,preparedEntries:f.preparedEntries};
    const before=await prepareMediaBatch(f.publication,'/unused',0,{...options,access:{credentials:full}});
    const after=await prepareMediaBatch(f.publication,'/unused',0,{...options,access:{credentials:sparse}});
    assert.deepEqual(after,before);assert.equal(after.cursor,100);assert.equal(after.metadata_reused,99);assert.equal(reads.length,2);
  }finally{globalThis.fetch=original;}
});
test('a cache miss omitted from a grant fails materialization before any cursor can advance',async()=>{
  const f=fixture(2),entry=f.publication.media_manifest.entries[1];delete f.preparedEntries[preparedEntryKey(f.publication,f.publication.media_manifest,entry)];
  const credentials={account_id:f.publication.media_manifest.account_id,original_bucket:'private',public_bucket:'public',publication_id:f.publication.publication_id,expires_at:Date.now()+60000,objects:{},originals:{}};
  const before=globalThis.fetch;globalThis.fetch=()=>assert.fail('an ungranted cache miss must fail before network access');
  try{await assert.rejects(prepareMediaBatch(f.publication,'/unused',0,{materialize:true,captureMetadata:true,preparedEntries:f.preparedEntries,access:{credentials}}),/outside the publication grant/);}finally{globalThis.fetch=before;}
});
