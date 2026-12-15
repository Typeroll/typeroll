// Isolated QA browser only. Never persist storage state, cookies or signed URLs.
const fs = require('node:fs/promises');
const path = require('node:path');
// Polite pacing: home connections (ISP, router, DNS) can throttle many rapid
// requests, so the local profile is slow. Cloud runners may go faster.
// Override with TYPEROLL_REQUEST_PROFILE=local|cloud and TYPEROLL_REQUEST_CONCURRENCY=N.
const PROFILES = { local: { concurrency: 2, interval: 300 }, cloud: { concurrency: 5, interval: 100 } };
const CLOUD_MARKERS = ['CLAUDE_CODE_REMOTE', 'CODESPACES', 'GITHUB_ACTIONS', 'CI'];
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);
const MAX_RETRIES = 3, MAX_DELAY = 60000;
const isSet = value => !['', '0', 'false', 'no', 'off'].includes(String(value ?? '').trim().toLowerCase());
function selectProfile(env = process.env) {
  const explicit = String(env.TYPEROLL_REQUEST_PROFILE ?? '').trim().toLowerCase();
  if (explicit && !PROFILES[explicit]) throw Error('TYPEROLL_REQUEST_PROFILE must be local or cloud');
  const marker = CLOUD_MARKERS.find(name => isSet(env[name]));
  const name = explicit || (marker ? 'cloud' : 'local');
  const profile = { ...PROFILES[name], name, reason: explicit ? 'TYPEROLL_REQUEST_PROFILE' : marker || 'default' };
  const raw = String(env.TYPEROLL_REQUEST_CONCURRENCY ?? '').trim();
  if (raw) {
    if (!/^\d+$/.test(raw) || +raw < 1 || +raw > 16) throw Error('TYPEROLL_REQUEST_CONCURRENCY must be a whole number from 1 to 16');
    profile.concurrency = +raw;
  }
  return profile;
}
function describeProfile(p) {
  const hint = p.name === 'local' ? 'on a cloud runner set TYPEROLL_REQUEST_PROFILE=cloud' : 'set TYPEROLL_REQUEST_PROFILE=local on your own computer';
  return `Request profile: ${p.name} (${p.reason}; ${p.concurrency} concurrent, ${p.interval} ms between requests per host). To change it, ${hint}; TYPEROLL_REQUEST_CONCURRENCY=N sets concurrency.`;
}
// Milliseconds requested by a Retry-After header (delta seconds or HTTP date), or null.
function retryAfter(value, now = Date.now()) {
  if (value == null) return null;
  const text = String(value).trim();
  if (/^\d+$/.test(text)) return +text * 1000;
  if (!/[a-z]/i.test(text)) return null;
  const when = Date.parse(text);
  return Number.isNaN(when) ? null : Math.max(0, when - now);
}
// Delay before retry attempt+1, or null to stop. status null/undefined means a network error.
function retryDelay(attempt, status, header, now) {
  if (attempt >= MAX_RETRIES || (status != null && !RETRY_STATUSES.has(status))) return null;
  const hinted = retryAfter(header, now);
  const delay = hinted ?? 1000 * 2 ** attempt;
  return delay > MAX_DELAY ? null : delay;
}
let active = null;
const nextStart = new Map();
function requestProfile() {
  if (!active) { active = selectProfile(); if (!isSet(process.env.TYPEROLL_PROFILE_SHOWN)) console.error(describeProfile(active)); }
  return active;
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function pace(url) {
  const host = new URL(url).hostname, now = Date.now();
  const start = Math.max(now, nextStart.get(host) ?? now);
  nextStart.set(host, start + requestProfile().interval);
  if (start > now) await sleep(start - now);
}
// Say honestly what reads the site: the browser's own identity plus ours, or TYPEROLL_USER_AGENT.
const IDENTITY = 'Typeroll-Starter/1.0 (+https://typeroll.com/docs/)';
// The same identity as pacing.py for plain requests outside a browser.
const userAgent = (env = process.env) => String(env.TYPEROLL_USER_AGENT ?? '').trim() || 'Mozilla/5.0 (compatible; Typeroll-Starter/1.0; +https://typeroll.com/docs/)';
const identified = new WeakSet();
async function identify(page, env = process.env) {
  if (identified.has(page) || typeof page.setExtraHTTPHeaders !== 'function') return;
  const own = String(env.TYPEROLL_USER_AGENT ?? '').trim();
  const agent = own || `${await page.evaluate(() => navigator.userAgent)} ${IDENTITY}`;
  await page.setExtraHTTPHeaders({ 'User-Agent': agent });
  identified.add(page);
}
// Paced navigation; a network error, 429 or 5xx is retried a bounded number of times with backoff.
async function navigate(page, url, options = {}) {
  await identify(page);
  for (let attempt = 0; ; attempt++) {
    await pace(url);
    let response, delay;
    try {
      response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000, ...options });
    } catch (error) {
      delay = error.name === 'TimeoutError' ? null : retryDelay(attempt);
      if (delay == null) throw error;
    }
    if (response !== undefined) {
      const status = response?.status();
      delay = status != null && RETRY_STATUSES.has(status) ? retryDelay(attempt, status, response.headers()['retry-after']) : null;
      if (delay == null) return response;
    }
    await sleep(delay);
  }
}
async function open(page, url) {
  await navigate(page, url);
  // Select only Typeroll's own preview, never an arbitrary ad/video iframe.
  const frame = page.locator('iframe[title="Preview"], iframe[title="Site preview"]');
  if (await frame.count() === 1) {
    await page.waitForFunction(() => document.querySelector('iframe[title="Preview"], iframe[title="Site preview"]')?.getAttribute('src'), null, { timeout: 15000 });
    const src = await frame.getAttribute('src');
    if (!src) throw Error('Preview frame has no source');
    const target = new URL(src, page.url());
    if (target.origin !== new URL(page.url()).origin) throw Error('Unexpected preview frame origin');
    await navigate(page, target.href);
  }
  await page.evaluate(() => document.fonts.ready);
}
async function settle(page) {
  // Bounded for infinite-scroll pages; report coverage rather than hanging.
  for (let y = 0; y < 30000; y += 600) {
    await page.evaluate(y => scrollTo(0, y), y);
    await page.waitForTimeout(100);
    if (y + 900 >= await page.evaluate(() => document.documentElement.scrollHeight)) break;
  }
  await page.evaluate(() => scrollTo(0, 0));
  // Fonts and pictures that the scrolling started, at most 5 seconds, so pictures show the finished page.
  await page.evaluate(() => Promise.race([
    Promise.all([document.fonts.ready, ...[...document.images].filter(image => !image.complete).map(image => new Promise(done => { image.onload = image.onerror = done; }))]),
    new Promise(done => setTimeout(done, 5000)),
  ])).catch(() => {});
  await page.waitForTimeout(300);
}
async function inspect(page) {
  return page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth > innerWidth,
    h1: document.querySelectorAll('h1').length,
    title: document.title,
    robots: document.querySelector('meta[name="robots"]')?.content ?? null,
    fonts: { body: getComputedStyle(document.body).fontFamily, heading: getComputedStyle(document.querySelector('h1') || document.body).fontFamily },
    incompleteImages: [...document.images].filter(i => !i.complete || !i.naturalWidth).map(i => new URL(i.currentSrc || i.src, location.href).pathname),
    scrollCoverageComplete: document.documentElement.scrollHeight <= 30000,
  }));
}
// Chromium cannot encode a picture of a very long page ("Unable to encode screenshot"; JPEG
// also stops at 65,535 px), and then nothing is saved. A long page is pictured in parts:
// the first part keeps the file name, the next ones get -2, -3 and so on.
const PART_HEIGHT = 8000, MAX_PARTS = 5;
const partName = (file, index) => index ? file.replace(/(\.[a-z]+)$/i, `-${index + 1}$1`) : file;
async function pictures(page, file, options = {}) {
  const { partHeight = PART_HEIGHT, maxParts = MAX_PARTS, ...shot } = options;
  await fs.mkdir(path.dirname(file), { recursive: true });
  const height = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0));
  const { width } = page.viewportSize();
  const result = { files: [], height, pictured: 0, problems: [] };
  const parts = Math.min(maxParts, Math.max(1, Math.ceil(height / partHeight)));
  for (let index = 0; index < parts; index++) {
    const top = index * partHeight, name = partName(file, index);
    const clip = { x: 0, y: top, width, height: Math.max(1, Math.min(partHeight, height - top)) };
    try {
      // A short page is one picture as before; a long one is cut, never encoded whole.
      await page.screenshot({ animations: 'disabled', ...shot, path: name, fullPage: true, ...(height > partHeight ? { clip } : {}) });
      // Some Chromium builds write an empty file instead of failing.
      if (!(await fs.stat(name)).size) { await fs.rm(name, { force: true }); throw Error('the picture is empty'); }
      result.files.push(name);
      result.pictured = top + clip.height;
    } catch (error) {
      result.problems.push(`${path.basename(name)}: ${String(error.message || error).split('\n')[0].slice(0, 160)}`);
      break;
    }
  }
  if (result.pictured < height && !result.problems.length) result.problems.push(`only the top ${result.pictured} of ${height} px is pictured; the text is complete`);
  return result;
}
async function screenshot(page, file) {
  return pictures(page, file);
}
function widths(args) {
  const values = (args.length ? args : ['390', '480', '640', '768', '900', '1023', '1024', '1280']).map(Number);
  if (values.some(w => !Number.isInteger(w) || w < 240 || w > 4000)) throw Error('Invalid viewport width');
  return values;
}
// Playwright's own Chromium first, then an installed Google Chrome or Microsoft Edge, so a
// computer with only Chrome needs no browser download. Other launch errors are not hidden.
const CHANNELS = [null, 'chrome', 'msedge'];
const missingBrowser = error => /Executable doesn't exist|distribution '[^']+' is not found|is not found at|Looks like Playwright .* was just installed/i.test(String(error?.message || error));
async function launch(options = {}, chromium = require('playwright').chromium) {
  const tried = [];
  for (const channel of CHANNELS) {
    try { return await chromium.launch({ ...options, ...(channel ? { channel } : {}) }); }
    catch (error) {
      if (!missingBrowser(error)) throw error;
      tried.push(channel || "Playwright's Chromium");
    }
  }
  throw Error(`No browser found (tried ${tried.join(', ')}). Install Google Chrome, or run npx playwright install chromium (scripts/README.md).`);
}
// Exit 0 when a browser starts; write_pages.py asks this before it writes anything.
async function check() {
  const browser = await launch();
  const name = `${browser.browserType().name()} ${browser.version()}`;
  await browser.close();
  console.log(name);
}
function fail() { console.error('QA failed; inspect the target privately. URLs and credentials are withheld.'); process.exitCode = 2; }
module.exports = {
  // Loaded on use, so the pacing helpers also work (and test) without Playwright.
  get chromium() { return require('playwright').chromium; },
  get webkit() { return require('playwright').webkit; },
  launch, missingBrowser, check, identify, userAgent, pace, open, navigate, settle, inspect, screenshot, pictures, widths, fail,
  selectProfile, describeProfile, requestProfile, retryAfter, retryDelay,
};
if (require.main === module && process.argv[2] === '--check') check().catch(error => {
  console.error(/Cannot find module/.test(String(error.message)) ? 'Playwright is missing: see scripts/README.md for the install commands.' : String(error.message || error).split('\n')[0]);
  process.exitCode = 2;
});
