// Whether the running app is the signed release Autopilot Sverige AB ships.
// Automatic updates replace the app's own code, so they are allowed only for a
// release whose signature the operating system verifies; any other copy is
// told where to download new versions instead.
import fs from 'node:fs/promises';
import path from 'node:path';
import { execCommand } from './process.mjs';

/** The publisher on the Windows Authenticode certificate and in app-update.yml `publisherName`. */
export const PUBLISHER = 'Autopilot Sverige AB';
/** The Apple Developer ID team that signs and notarizes the macOS app. */
export const APPLE_TEAM_ID = '3P6C9JLJ62';

/** The .app bundle around a macOS executable (…/X.app/Contents/MacOS/X), or null. */
export function macAppBundle(execPath) {
  const bundle = path.resolve(execPath, '../../..');
  return bundle.endsWith('.app') && path.basename(path.dirname(execPath)) === 'MacOS' ? bundle : null;
}

/**
 * macOS: the bundle's signature is valid, made with Autopilot Sverige AB's
 * Developer ID, and Gatekeeper accepts it as notarized. Squirrel.Mac then
 * accepts only updates signed by the same team.
 * @returns {Promise<{ ok: boolean, reason?: string }>}
 */
export async function macSignature(appPath, exec = execCommand) {
  if (!appPath) return { ok: false, reason: 'This copy does not run from an app bundle.' };
  const verify = await exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath], { timeout: 60_000 });
  if (verify.code !== 0) return { ok: false, reason: 'This copy is not signed.' };
  const details = await exec('/usr/bin/codesign', ['--display', '--verbose=2', appPath], { timeout: 30_000 });
  const text = `${details.stdout ?? ''}\n${details.stderr ?? ''}`;
  if (!text.split('\n').includes(`TeamIdentifier=${APPLE_TEAM_ID}`) || !text.split('\n').includes(`Authority=Developer ID Application: ${PUBLISHER} (${APPLE_TEAM_ID})`))
    return { ok: false, reason: `This copy is not signed by ${PUBLISHER}.` };
  const gatekeeper = await exec('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=2', appPath], { timeout: 60_000 });
  if (gatekeeper.code !== 0 || !/source=Notarized Developer ID/.test(`${gatekeeper.stdout ?? ''}\n${gatekeeper.stderr ?? ''}`)) return { ok: false, reason: 'This copy is not notarized by Apple.' };
  return { ok: true };
}

/**
 * The Authenticode check, in PowerShell. The executable's path travels in an
 * environment variable, never inside the command text, so no path can change
 * what runs.
 */
export const AUTHENTICODE_SCRIPT = '$s = Get-AuthenticodeSignature -LiteralPath $env:TYPEROLL_SIGNED_FILE; '
  + '[pscustomobject]@{ status = [string]$s.Status; subject = [string]$s.SignerCertificate.Subject } | ConvertTo-Json -Compress';

/** Whether a certificate subject names the publisher as its common name (CN=Autopilot Sverige AB or CN="Autopilot Sverige AB"). */
export const subjectNamesPublisher = subject => String(subject ?? '').split(/,\s*(?=[A-Z]+=)/).some(part => part === `CN=${PUBLISHER}` || part === `CN="${PUBLISHER}"`);

/** The publisher names electron-updater checks an update's signature against (app-update.yml `publisherName`). */
export function updateConfigPublishers(yaml) {
  const lines = String(yaml ?? '').split(/\r?\n/), names = [];
  const index = lines.findIndex(line => /^publisherName:/.test(line));
  if (index < 0) return names;
  const inline = lines[index].slice('publisherName:'.length).trim();
  if (inline) return [inline.replace(/^['"]|['"]$/g, '')];
  for (const line of lines.slice(index + 1)) {
    const item = /^\s+-\s+(.+)$/.exec(line);
    if (!item) break;
    names.push(item[1].trim().replace(/^['"]|['"]$/g, ''));
  }
  return names;
}

/**
 * Windows: the running executable carries a valid Authenticode signature of
 * Autopilot Sverige AB, and app-update.yml names that publisher, so
 * electron-updater verifies every downloaded installer against it.
 * @returns {Promise<{ ok: boolean, reason?: string }>}
 */
export async function windowsSignature(exePath, { exec = execCommand, readFile = name => fs.readFile(name, 'utf8'), resourcesPath } = {}) {
  const result = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', AUTHENTICODE_SCRIPT], { timeout: 60_000, env: { ...process.env, TYPEROLL_SIGNED_FILE: exePath } });
  let signature = null;
  try { signature = JSON.parse(String(result.stdout ?? '').trim()); } catch { /* Checked below. */ }
  if (result.code !== 0 || signature?.status !== 'Valid') return { ok: false, reason: 'This copy is not signed.' };
  if (!subjectNamesPublisher(signature.subject)) return { ok: false, reason: `This copy is not signed by ${PUBLISHER}.` };
  const config = resourcesPath ? await readFile(path.join(resourcesPath, 'app-update.yml')).catch(() => null) : null;
  if (!updateConfigPublishers(config).includes(PUBLISHER)) return { ok: false, reason: 'This copy cannot verify the publisher of an update.' };
  return { ok: true };
}
