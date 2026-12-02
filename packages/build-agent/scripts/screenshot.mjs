// Capture the window with mocked data: node scripts/screenshot.mjs [output.png] [--signed-out]
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const signedOut = process.argv.includes('--signed-out'), containerSandbox = process.argv.includes('--container-sandbox'), setup = process.argv.includes('--setup');
const output = path.resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? `/tmp/claude-perf/agent-ui-${new Date().toISOString().replace(/[:.]/g, '-')}.png`);
const electron = createRequire(import.meta.url)('electron');
const result = spawnSync(electron, [pkg, '--mock', ...(signedOut ? ['--mock-signed-out'] : []), ...(containerSandbox ? ['--mock-container-sandbox'] : []), ...(setup ? ['--mock-setup'] : []), `--screenshot=${output}`], { stdio: 'inherit', env: { ...process.env, ELECTRON_ENABLE_LOGGING: '0' } });
process.exit(result.status ?? 1);
