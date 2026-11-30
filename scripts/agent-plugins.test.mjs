import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { publishPluginAssets } from './publish-plugin-assets.mjs';

const script = 'packages/mcp-server/scripts/build-plugins.mjs';
test('packages the same editing recipe for two clients with a self-hosted OAuth endpoint', async () => {
  const output = mkdtempSync(path.join(os.tmpdir(), 'typeroll-plugin-test-'));
  try {
    execFileSync(process.execPath, [script, output, 'https://cms.example.test/api/mcp']);
    const skill = readFileSync('packages/mcp-server/skills/tr-edit-site.md', 'utf8');
    for (const client of ['openai', 'claude']) {
      const zip = await JSZip.loadAsync(readFileSync(path.join(output, `typeroll-${client}.zip`)));
      assert.equal(await zip.file('skills/tr-edit-site/SKILL.md').async('string'), skill + '\n');
      const server = JSON.parse(await zip.file(client === 'openai' ? 'mcp.json' : '.mcp.json').async('string'));
      assert.deepEqual(Object.keys(server.mcpServers), ['typeroll']);
      assert.equal(server.mcpServers.typeroll.url, 'https://cms.example.test/api/mcp');
      assert.equal(server.mcpServers.typeroll.headers, undefined);
      const manifest = JSON.parse(await zip.file(client === 'openai' ? 'plugin.json' : '.claude-plugin/plugin.json').async('string'));
      assert.equal(manifest.version, JSON.parse(readFileSync('packages/mcp-server/package.json', 'utf8')).version);
      assert.equal(Object.keys(zip.files).some(file => /hooks|app-directory|app-attribution/.test(file)), false);
    }
  } finally { rmSync(output, { recursive: true, force: true }); }
});
test('refuses a plugin endpoint carrying credentials or an insecure scheme', () => {
  for (const endpoint of ['http://cms.example.test/api/mcp', 'https://user:secret@cms.example.test/api/mcp', 'https://cms.example.test/api/mcp?token=test']) {
    assert.throws(() => execFileSync(process.execPath, [script, '/tmp/unused-typeroll-plugin', endpoint], { stdio: 'pipe' }), /HTTPS/);
  }
});

test('builds reproducible archives with a matching versioned checksum receipt', async () => {
  const output = mkdtempSync(path.join(os.tmpdir(), 'typeroll-plugin-reproducibility-'));
  try {
    execFileSync(process.execPath, [script, output]);
    const version = JSON.parse(readFileSync('packages/mcp-server/package.json', 'utf8')).version;
    const first = readFileSync(path.join(output, `typeroll-plugins-${version}.json`));
    const receipt = JSON.parse(first);
    const archives = receipt.archives.map(asset => readFileSync(path.join(output, asset.filename)));
    execFileSync(process.execPath, [script, output]);
    assert.deepEqual(readFileSync(path.join(output, `typeroll-plugins-${version}.json`)), first);
    for (const [index, asset] of receipt.archives.entries()) {
      assert.deepEqual(readFileSync(path.join(output, asset.filename)), archives[index]);
      const zip = await JSZip.loadAsync(archives[index]);
      assert.equal(Object.values(zip.files).some(file => file.dir), false);
    }
  } finally { rmSync(output, { recursive: true, force: true }); }
});

test('publishes once, verifies reruns and refuses substituted public plugin bytes', () => {
  const output = mkdtempSync(path.join(os.tmpdir(), 'typeroll-plugin-publication-'));
  try {
    execFileSync(process.execPath, [script, output]);
    const version = JSON.parse(readFileSync('packages/mcp-server/package.json', 'utf8')).version;
    const remote = new Map(), uploads = [];
    const run = args => {
      if (args[1] === 'view') return JSON.stringify({ assets: [...remote.keys()].map(name => ({ name })) });
      if (args[1] === 'upload') {
        assert.equal(args.includes('--clobber'), false);
        const name = path.basename(args[3]);
        assert.equal(remote.has(name), false);
        remote.set(name, readFileSync(args[3])); uploads.push(name); return '';
      }
      assert.equal(args[1], 'download');
      const name = args[args.indexOf('--pattern') + 1];
      writeFileSync(path.join(args[args.indexOf('--dir') + 1], name), remote.get(name)); return '';
    };
    const options = { directory: output, version, tag: 'core-v9.9.9', repository: 'Typeroll/typeroll', run };
    assert.equal(publishPluginAssets(options).verified.length, 3);
    assert.equal(uploads.length, 3);
    assert.equal(publishPluginAssets(options).verified.length, 3);
    assert.equal(uploads.length, 3);
    const archive = `typeroll-agent-plugin-${version}.zip`;
    remote.set(archive, Buffer.from('substituted bytes'));
    assert.throws(() => publishPluginAssets(options), /Published plugin bytes differ/);
    assert.equal(uploads.length, 3);
    assert.equal(remote.get(archive).toString(), 'substituted bytes');
  } finally { rmSync(output, { recursive: true, force: true }); }
});
