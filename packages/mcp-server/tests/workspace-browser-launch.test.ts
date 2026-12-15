import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Offline checks of how the starter's browser tools (scripts/typeroll/browser.cjs) choose a browser.
// A fake Playwright browser type stands in; nothing here starts a browser.
const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../workspace-templates/scripts/typeroll');
const qa = createRequire(import.meta.url)(path.join(SCRIPTS, 'browser.cjs'));

describe('browser.cjs launch', () => {
  const missing = (where: string) => new Error(`browserType.launch: Executable doesn't exist at ${where}`);
  it('uses an installed Chrome when Playwright has no browser of its own', async () => {
    const tried: Array<string | undefined> = [];
    const chromium = { launch: async (options: { channel?: string }) => {
      tried.push(options.channel);
      if (!options.channel) throw missing('/cache/chromium');
      return { channel: options.channel };
    } };
    expect(await qa.launch({ headless: true }, chromium)).toEqual({ channel: 'chrome' });
    expect(tried).toEqual([undefined, 'chrome']);
  });

  it('names what it tried when no browser is installed, and does not hide other errors', async () => {
    const none = { launch: async (options: { channel?: string }) => {
      throw options.channel ? new Error(`Chromium distribution '${options.channel}' is not found at /opt/${options.channel}`) : missing('/cache/chromium');
    } };
    await expect(qa.launch({}, none)).rejects.toThrow(/No browser found \(tried Playwright's Chromium, chrome, msedge\)/);
    const broken = { launch: async () => { throw new Error('Target page, context or browser has been closed'); } };
    await expect(qa.launch({}, broken)).rejects.toThrow(/has been closed/);
  });
});
