import { spawn } from 'node:child_process';

/**
 * Run a command without a shell and collect its output.
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string, error?: string }>}
 */
export function execCommand(binary, args, { input, timeout = 30_000, env = process.env } = {}) {
  return new Promise(resolve => {
    let stdout = '', stderr = '', done = false;
    let child;
    try { child = spawn(binary, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); }
    catch (error) { resolve({ code: null, stdout, stderr, error: error.code ?? error.message }); return; }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* Exited. */ } }, timeout);
    const finish = result => { if (done) return; done = true; clearTimeout(timer); resolve(result); };
    child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-1024 * 1024); });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-256 * 1024); });
    child.once('error', error => finish({ code: null, stdout, stderr, error: error.code ?? error.message }));
    child.once('close', code => finish({ code, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}
