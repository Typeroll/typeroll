import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const runGh = args => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** Add versioned artifacts once; an existing name must have exactly these bytes. */
export function publishPluginAssets({ directory, version, tag, repository, run = runGh }) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !/^core-v\d+\.\d+\.\d+$/.test(tag) || repository !== 'Typeroll/typeroll') {
    throw new Error('Use an exact Typeroll Core release and MCP version');
  }
  const receiptName = `typeroll-plugins-${version}.json`;
  const receiptBytes = readFileSync(path.join(directory, receiptName));
  const receipt = JSON.parse(receiptBytes);
  if (receipt.version !== version || receipt.endpoint !== 'https://app.typeroll.com/api/mcp' || receipt.archives?.length !== 2) {
    throw new Error('Plugin receipt does not match this public release');
  }
  const expectedNames = new Set([`typeroll-agent-plugin-${version}.zip`, `typeroll-claude-plugin-${version}.zip`]);
  const assets = receipt.archives.map(item => {
    if (!expectedNames.delete(item.filename) || !/^[a-f0-9]{64}$/.test(item.sha256)) throw new Error('Invalid plugin artifact identity');
    const bytes = readFileSync(path.join(directory, item.filename));
    if (bytes.length !== item.bytes || digest(bytes) !== item.sha256) throw new Error('Plugin artifact differs from its receipt');
    return { filename: item.filename, sha256: item.sha256 };
  });
  assets.push({ filename: receiptName, sha256: digest(receiptBytes) });
  const existing = new Set(JSON.parse(run(['release', 'view', tag, '--repo', repository, '--json', 'assets'])).assets.map(asset => asset.name));
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'typeroll-published-plugins-'));
  try {
    for (const asset of assets) {
      if (!existing.has(asset.filename)) run(['release', 'upload', tag, path.resolve(directory, asset.filename), '--repo', repository]);
      run(['release', 'download', tag, '--repo', repository, '--pattern', asset.filename, '--dir', scratch]);
      if (digest(readFileSync(path.join(scratch, asset.filename))) !== asset.sha256) {
        throw new Error(`Published plugin bytes differ: ${asset.filename}. Existing release assets were not replaced.`);
      }
    }
    return { tag, version, verified: assets.map(asset => asset.filename) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(publishPluginAssets({ directory: process.argv[2], version: process.env.MCP_VERSION,
    tag: process.env.CORE_TAG, repository: process.env.GITHUB_REPOSITORY })));
}
