import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const storageRequire = createRequire(require.resolve('@google-cloud/storage'));

test('the storage XML dependency retains entity and attribute parsing', () => {
  const { XMLParser, XMLValidator } = storageRequire('fast-xml-parser');
  const xml = '<ListBucketResult xmlns="https://storage.example.test"><Contents><Key>photos/a&amp;b.jpg</Key><Size>1234</Size></Contents></ListBucketResult>';
  assert.equal(XMLValidator.validate(xml), true);
  const result = new XMLParser({ ignoreAttributes: false, parseTagValue: false }).parse(xml, true);
  assert.equal(result.ListBucketResult['@_xmlns'], 'https://storage.example.test');
  assert.deepEqual(result.ListBucketResult.Contents, { Key: 'photos/a&b.jpg', Size: '1234' });
});

test('the storage XML validator rejects malformed attributes within a bounded subprocess', () => {
  // GHSA-7cfw-w2rf-f3jc: malformed leading attribute whitespace must not be rescanned quadratically.
  const program = `
    const {createRequire}=require('node:module');
    const {XMLParser,XMLValidator}=createRequire(require.resolve('@google-cloud/storage'))('fast-xml-parser');
    const xml='<a '+' '.repeat(200000)+'=>';
    if(XMLValidator.validate(xml)===true)process.exit(2);
    let refused=false;try{new XMLParser().parse(xml,true);}catch{refused=true;}
    if(!refused)process.exit(3);
    process.stdout.write('malformed_xml_rejected');
  `;
  const result = spawnSync(process.execPath, ['-e', program], { encoding: 'utf8', timeout: 5000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, 'both validation entry points must reject the input');
  assert.equal(result.stdout, 'malformed_xml_rejected');
});
