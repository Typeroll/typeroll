import fs from 'node:fs/promises';
import path from 'node:path';

/** The trusted static uploader, installed from this engine's package-lock.json. */
export const UPLOADER_ENTRY = 'node_modules/wrangler/bin/wrangler.js';

/**
 * Install the locked uploader next to the executor while the runner claims and
 * builds, instead of before the executor starts.
 *
 * Engines set up before this file existed install it in the trigger's build
 * command, and setup's command still does so for any runner source without
 * this file, so a restored older engine keeps working. When the uploader is
 * already installed, nothing runs. The same lockfile, `npm ci` and
 * `--ignore-scripts` apply; the runner token is not passed to npm.
 *
 * @param {string} root the engine repository checkout, holding package-lock.json
 * @param {(binary: string, args: string[], options: { cwd: string, env: Record<string, string | undefined>, timeout: number, signal: AbortSignal }) => Promise<void>} runStep
 */
export function prepareUploader(root, runStep, { env = process.env, execPath = process.execPath, timeout = 300_000, log = message => console.log(message), exists = fileExists, now = Date.now } = {}) {
  const abort = new AbortController(), started = now();
  const childEnv = Object.fromEntries(Object.entries(env).filter(([name]) => name !== 'TYPEROLL_RUNNER_TOKEN'));
  const install = async () => {
    const runtime = path.dirname(path.dirname(await fs.realpath(execPath)));
    if (abort.signal.aborted) throw Error('uploader_install_cancelled');
    await runStep(execPath, [path.join(runtime, 'lib/node_modules/npm/bin/npm-cli.js'), 'ci', '--ignore-scripts', '--no-audit', '--no-fund'],
      { cwd: root, env: childEnv, timeout, signal: abort.signal });
  };
  const background = (async () => {
    if (await exists(path.join(root, UPLOADER_ENTRY))) return false;
    log('TYPEROLL_UPLOADER installing the locked uploader alongside the build');
    await install();
    return true;
  })();
  background.catch(() => { /* Observed by ready(). */ });
  let ready;
  return {
    /** Resolves once the uploader can run. A failed background install is retried once, in the foreground, so its output is the step's diagnostic. */
    ready() {
      return ready ??= (async () => {
        let installed;
        try { installed = await background; }
        catch (error) {
          if (abort.signal.aborted) throw error;
          log('TYPEROLL_BUILD_RETRY uploader_install attempt=1 next=2');
          await install(); installed = true;
        }
        if (installed) log(`TYPEROLL_UPLOADER ready after ${now() - started} ms`);
      })();
    },
    /** Stop an unfinished install, such as when the runner exits idle. */
    cancel() { abort.abort(); },
  };
}

async function fileExists(name) {
  try { return (await fs.lstat(name)).isFile(); } catch { return false; }
}
