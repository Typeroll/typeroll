import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { preparedEntryKey, preparedMediaWindows, prepareMediaBatch } from './fixtures/static-publication/media.mjs';
import { createShareFallbackPlan } from './fixtures/static-publication/share-fallback.mjs';
import { shareCopyTarget } from './fixtures/static-publication/media-recipe.mjs';
import { cachedMediaWindows, materializeMediaBatches } from '../packages/portal/src/lib/builds/executor.mjs';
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
