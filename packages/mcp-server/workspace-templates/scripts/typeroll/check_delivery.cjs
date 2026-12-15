// Before delivery: speed, compression, logo and hero picture sizes, and embeds, on the
// published address. Run it after every publication, also on a temporary address.
//
//   node scripts/typeroll/check_delivery.cjs https://PUBLISHED-ADDRESS [/path,/path] [--pages N] [--out DIR]
//
// Without paths it checks the start page and the N heaviest pages of the sitemap (default 2).
// Reads only; paced like the other tools. Every check states its limit and outcome:
//   1. content-encoding on the site's own HTML, CSS and JavaScript (1 kB or more)
//   2. transferred size of the HTML and of the whole page, and LCP on a slow mobile
//      connection (1.6 Mbit/s, 150 ms, 4x slower processor) in Chromium
//   3. which file is chosen for the logo and the hero picture at 390 px (3x screen) and
//      1280 px (1x), compared with the size it is shown at
//   4. every embed (iframe): answer, X-Frame-Options, frame-ancestors, and whether it is blank
//   5. the same pages in Chromium and in WebKit with an iPhone's size
// Exit 0: passed (warnings allowed). 1: a check failed or could not be run (not_checked);
// the site is not ready to deliver. 2: the check itself could not start.
// A failure does not stop a publication to a test address; it stops calling the site done.
const fs = require('node:fs/promises');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const zlib = require('node:zlib');
const qa = require('./browser.cjs');

const LIMITS = {
  encodeFrom: 1024, // bytes; smaller files gain little from compression
  html: 100 * 1024, // transferred HTML of one page
  page: 1600 * 1024, // everything one page transfers on first view, mobile
  lcpWarn: 2500, lcpFail: 4000, // ms, slow mobile connection
  picture: { mobile: 3, desktop: 2 }, // file width / shown width; more is an error
};
const SLOW = { latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8, cpu: 4 };
const TEXT_TYPES = /^(text\/(html|css|javascript|plain|xml)|application\/(javascript|x-javascript|json|xml|manifest\+json)|image\/svg\+xml)/i;
const kb = bytes => `${Math.round(bytes / 1024)} kB`;
const host = url => new URL(url).hostname.toLowerCase();

// ---- Pure rules, exported for tests -------------------------------------------------

function encodingCheck({ url, type, size, encoding }) {
  if (!TEXT_TYPES.test(type || '') || size < LIMITS.encodeFrom) return null;
  const ok = /\b(br|gzip|zstd|deflate)\b/i.test(encoding || '');
  return { check: 'compression', subject: url, value: encoding || 'none', limit: 'br, gzip or zstd', status: ok ? 'pass' : 'fail',
    ...(ok ? {} : { note: `${kb(size)} sent uncompressed` }) };
}

function sizeCheck(kind, subject, bytes) {
  const limit = kind === 'html' ? LIMITS.html : LIMITS.page;
  return { check: kind === 'html' ? 'html size' : 'page size', subject, value: kb(bytes), limit: kb(limit), status: bytes > limit ? 'fail' : 'pass' };
}

function lcpCheck(subject, ms, element) {
  if (ms == null) return { check: 'LCP, slow mobile', subject, value: 'not measured', limit: `${LIMITS.lcpFail} ms`, status: 'not_checked' };
  const status = ms > LIMITS.lcpFail ? 'fail' : ms > LIMITS.lcpWarn ? 'warn' : 'pass';
  return { check: 'LCP, slow mobile', subject, value: `${Math.round(ms)} ms`, limit: `${LIMITS.lcpWarn} ms (fails above ${LIMITS.lcpFail})`, status,
    ...(element ? { note: `largest element: ${element}` } : {}) };
}

// The file a browser chose for a picture against the width it is shown at.
function pictureCheck(picture, screen, page = '') {
  const subject = `${page ? `${page}: ` : ''}${picture.role} at ${screen.width} px, ${picture.src}`;
  const limit = screen.dpr >= 2 ? LIMITS.picture.mobile : LIMITS.picture.desktop;
  const base = { check: `${picture.role} picture`, subject, limit: `${limit}x the shown width` };
  const notes = [];
  if (picture.role === 'logo' && picture.loading === 'lazy') notes.push('the header logo is loaded lazily; it should load at once');
  if (/\.svg(\?|#|$)/i.test(picture.src) || /^data:image\/svg/i.test(picture.src)) {
    return { ...base, value: 'vector', status: notes.length ? 'warn' : 'pass', ...(notes.length ? { note: notes.join('; ') } : {}) };
  }
  if (!picture.naturalWidth || !picture.cssWidth) return { ...base, value: 'not loaded', status: 'warn', note: [...notes, 'the picture had not loaded'].join('; ') };
  const ratio = picture.naturalWidth / picture.cssWidth;
  const value = `${picture.naturalWidth} px file shown ${picture.cssWidth} px wide (${ratio.toFixed(1)}x)`;
  // About: one step of the picture sizes above the need is allowed.
  if (ratio > limit * 1.1) notes.unshift(`a file of at most about ${Math.ceil(picture.cssWidth * limit)} px is needed`);
  const status = ratio > limit * 1.1 ? 'fail' : notes.length ? 'warn' : 'pass';
  return { ...base, value, status, ...(notes.length ? { note: notes.join('; ') } : {}) };
}

function frameAncestors(csp) {
  const directive = String(csp || '').split(',').flatMap(policy => policy.split(';'))
    .map(part => part.trim().split(/\s+/)).find(words => words[0]?.toLowerCase() === 'frame-ancestors');
  return directive ? directive.slice(1) : null;
}
function sourceAllows(source, origin, frameOrigin) {
  const site = new URL(origin);
  const word = source.toLowerCase();
  if (word === '*') return true;
  if (word === "'none'") return false;
  if (word === "'self'") return site.origin === frameOrigin;
  if (/^[a-z]+:$/.test(word)) return site.protocol === word;
  const match = /^(?:([a-z]+):\/\/)?(\*\.)?([^/:]+)(?::(\d+|\*))?/.exec(word);
  if (!match) return false;
  const [, scheme, wildcard, name, port] = match;
  if (scheme && `${scheme}:` !== site.protocol) return false;
  if (port && port !== '*' && port !== (site.port || (site.protocol === 'https:' ? '443' : '80'))) return false;
  return wildcard ? site.hostname.endsWith(`.${name}`) : site.hostname === name;
}
// Whether the embedded page lets this site show it.
function frameRules(headers, origin, frameUrl) {
  const xfo = String(headers['x-frame-options'] || '').trim();
  const csp = [].concat(headers['content-security-policy'] || []).join(',');
  const ancestors = frameAncestors(csp);
  const frameOrigin = new URL(frameUrl).origin;
  const result = { xfo: xfo || null, frameAncestors: ancestors ? ancestors.join(' ') : null, blocked: null, onlySome: null };
  if (ancestors) {
    const hosts = ancestors.filter(word => !/^'(self|none)'$|^\*$|^[a-z]+:$/i.test(word));
    if (hosts.length && !ancestors.includes('*')) result.onlySome = hosts;
    if (!ancestors.some(word => sourceAllows(word, origin, frameOrigin))) {
      result.blocked = hosts.length ? `frame-ancestors allows only ${hosts.join(', ')}` : `frame-ancestors ${ancestors.join(' ')}`;
    }
    return result; // frame-ancestors replaces X-Frame-Options in current browsers
  }
  if (/^deny$/i.test(xfo)) result.blocked = 'X-Frame-Options DENY';
  else if (/^sameorigin$/i.test(xfo) && new URL(origin).origin !== frameOrigin) result.blocked = 'X-Frame-Options SAMEORIGIN';
  return result;
}

function embedCheck(page, frame, origin) {
  const subject = `${page}: ${frame.src}`;
  if (frame.error) return { check: 'embed answer', subject, value: frame.error, limit: 'HTTP 2xx', status: 'fail' };
  const rules = frameRules(frame.headers, origin, frame.url);
  const value = `HTTP ${frame.status}; X-Frame-Options ${rules.xfo || 'none'}; frame-ancestors ${rules.frameAncestors || 'none'}`;
  const notes = [];
  if (rules.blocked) notes.push(`not shown on ${new URL(origin).host}: ${rules.blocked}`);
  if (rules.onlySome) notes.push(`only allowed on certain domains (${rules.onlySome.join(', ')}); a test address may not show it, and the final domain must be listed`);
  const status = frame.status >= 400 || rules.blocked ? 'fail' : rules.onlySome ? 'warn' : 'pass';
  return { check: 'embed answer', subject, value, limit: 'HTTP 2xx and allowed on this address', status, ...(notes.length ? { note: notes.join('; ') } : {}) };
}

function parseSitemap(xml) {
  return [...String(xml).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map(match => match[1].replace(/&amp;/g, '&'));
}

// The start page first, then the heaviest others.
function pickPages(sizes, count) {
  const home = sizes.find(entry => new URL(entry.url).pathname === '/');
  const rest = sizes.filter(entry => entry !== home).sort((a, b) => b.bytes - a.bytes).slice(0, count);
  return [home, ...rest].filter(Boolean).map(entry => entry.url);
}

function verdict(checks) {
  const counted = checks.filter(check => check.status !== 'manual');
  const failed = counted.filter(check => check.status === 'fail').length;
  const unchecked = counted.filter(check => check.status === 'not_checked').length;
  const warned = counted.filter(check => check.status === 'warn').length;
  return { status: failed || unchecked ? 'not ready' : 'passed', failed, not_checked: unchecked, warnings: warned, exitCode: failed || unchecked ? 1 : 0 };
}

function markdown(origin, checks, summary, when) {
  const cell = value => String(value ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const lines = [`# Delivery check: ${origin}`, '', `${when}. Result: **${summary.status}** (${summary.failed} failed, ${summary.not_checked} not checked, ${summary.warnings} warnings).`, '',
    '| Outcome | Check | Browser | What | Value | Limit | Note |', '| --- | --- | --- | --- | --- | --- | --- |'];
  const order = { fail: 0, not_checked: 1, warn: 2, manual: 3, pass: 4 };
  for (const check of [...checks].sort((a, b) => order[a.status] - order[b.status])) {
    lines.push(`| ${check.status} | ${cell(check.check)} | ${cell(check.browser || '')} | ${cell(check.subject)} | ${cell(check.value)} | ${cell(check.limit)} | ${cell(check.note)} |`);
  }
  return `${lines.join('\n')}\n`;
}

// ---- Network ----------------------------------------------------------------------

// One paced GET that keeps the transferred bytes and headers; the body is decoded for reading.
function rawGet(url, { redirects = 5, accept = 'text/html,*/*' } = {}) {
  return new Promise((resolve, reject) => {
    qa.pace(url).then(() => {
      const target = new URL(url);
      const request = (target.protocol === 'http:' ? http : https).get(target, {
        headers: { 'User-Agent': qa.userAgent(), 'Accept-Encoding': 'br, gzip, deflate', Accept: accept }, timeout: 30000,
      }, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('end', () => {
          const raw = Buffer.concat(chunks);
          const status = response.statusCode;
          if (status >= 300 && status < 400 && response.headers.location && redirects > 0) {
            resolve(rawGet(new URL(response.headers.location, url).href, { redirects: redirects - 1, accept }));
            return;
          }
          const encoding = String(response.headers['content-encoding'] || '').toLowerCase();
          let body = raw;
          try {
            if (encoding === 'br') body = zlib.brotliDecompressSync(raw);
            else if (encoding === 'gzip') body = zlib.gunzipSync(raw);
            else if (encoding === 'deflate') body = zlib.inflateSync(raw);
          } catch { body = Buffer.alloc(0); }
          resolve({ url, status, headers: response.headers, bytes: raw.length, size: body.length, body: body.toString('utf8') });
        });
        response.on('error', reject);
      });
      request.on('timeout', () => request.destroy(Error('no answer within 30 s')));
      request.on('error', reject);
    }, reject);
  });
}

async function sitemapPages(origin, limit = 40) {
  const seen = new Set();
  const queue = [new URL('/sitemap.xml', origin).href, new URL('/sitemap-index.xml', origin).href];
  const pages = [];
  while (queue.length && pages.length < limit) {
    const url = queue.shift();
    if (seen.has(url)) continue;
    seen.add(url);
    let answer;
    try { answer = await rawGet(url, { accept: 'application/xml,text/xml,*/*' }); } catch { continue; }
    if (answer.status !== 200) continue;
    for (const loc of parseSitemap(answer.body)) {
      if (host(loc) !== host(origin)) continue;
      if (/\.xml(\?|$)/i.test(loc)) queue.push(loc);
      else if (!pages.includes(loc)) pages.push(loc);
    }
  }
  return pages.slice(0, limit);
}

// ---- Browsers -----------------------------------------------------------------------

const LCP_SCRIPT = () => {
  window.__lcp = null;
  try {
    new PerformanceObserver(list => {
      const entry = list.getEntries().at(-1);
      const element = entry.element;
      window.__lcp = { time: entry.startTime, element: element ? `${element.tagName.toLowerCase()}${element.currentSrc ? ` ${element.currentSrc}` : ''}`.slice(0, 160) : null };
    }).observe({ type: 'largest-contentful-paint', buffered: true });
  } catch {}
};

// The logo and the hero picture as the page shows them.
const PICTURES_SCRIPT = () => {
  const visible = element => { const box = element.getBoundingClientRect(); return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden'; };
  const describe = (image, role) => image && {
    role, src: image.currentSrc || image.src, naturalWidth: image.naturalWidth, cssWidth: Math.round(image.getBoundingClientRect().width),
    loading: image.getAttribute('loading'), fetchpriority: image.getAttribute('fetchpriority'),
  };
  const logo = [...document.querySelectorAll('[data-block="site-logo"] img, [data-block="site_logo"] img, header a[href="/"] img, header img[alt*="logo" i], header [class*="logo" i] img, [class*="logo" i] img')].find(visible);
  const hero = [...document.querySelectorAll('main img, img')].find(image => image !== logo && visible(image)
    && image.getBoundingClientRect().top < innerHeight && image.getBoundingClientRect().width >= innerWidth * 0.5);
  return [describe(logo, 'logo'), describe(hero, 'hero')].filter(Boolean);
};

const FRAME_CONTENT = () => {
  const body = document.body;
  if (!body) return false;
  return Boolean(body.innerText.trim() || document.querySelector('img, svg, canvas, video, picture, object, embed, iframe'));
};

// Every iframe on the page: its address, height and whether anything shows in it.
async function frames(page) {
  const found = [];
  for (const handle of await page.$$('iframe')) {
    const src = await handle.getAttribute('src');
    if (!src || /^(about:|javascript:|data:)/i.test(src)) continue;
    await handle.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
    const frame = await handle.contentFrame();
    if (frame) await frame.waitForLoadState('load', { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const box = await handle.boundingBox();
    let content = null;
    const url = frame ? frame.url() : '';
    if (frame && url && !/^(about:blank|chrome-error:)/.test(url)) {
      content = await frame.evaluate(FRAME_CONTENT).catch(() => null);
    } else if (frame) content = false;
    found.push({ src: new URL(src, page.url()).href, height: Math.round(box?.height || 0), content });
  }
  return found;
}

function blankCheck(page, frame, browser) {
  const subject = `${page}: ${frame.src}`;
  const base = { check: 'embed shows', browser, subject, limit: 'visible content, a reserved height' };
  if (frame.height < 10) return { ...base, value: `${frame.height} px high`, status: 'fail', note: 'the embed takes no room; visitors see nothing' };
  if (frame.content === false) return { ...base, value: 'blank', status: 'fail', note: 'nothing showed within a few seconds' };
  if (frame.content === null) return { ...base, value: 'not readable', status: 'warn', note: 'its content could not be inspected; look at it yourself and on a real phone' };
  return { ...base, value: `${frame.height} px, content shown`, status: 'pass' };
}

async function openPage(context, url) {
  const page = await context.newPage();
  const response = await qa.navigate(page, url);
  await page.waitForLoadState('load', { timeout: 60000 }).catch(() => {});
  return { page, response };
}

// Chromium on a slow mobile connection: compression, sizes, LCP, pictures, embeds.
async function chromiumMobile(browser, url, origin, checks) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  try {
    await context.addInitScript(LCP_SCRIPT);
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: SLOW.latency, downloadThroughput: SLOW.downloadThroughput, uploadThroughput: SLOW.uploadThroughput });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: SLOW.cpu });
    const requests = new Map();
    cdp.on('Network.responseReceived', ({ requestId, response, type }) => {
      const headers = Object.fromEntries(Object.entries(response.headers).map(([key, value]) => [key.toLowerCase(), value]));
      requests.set(requestId, { url: response.url, type, mime: response.mimeType, encoding: headers['content-encoding'], size: 0, transferred: 0 });
    });
    cdp.on('Network.dataReceived', ({ requestId, dataLength }) => { const entry = requests.get(requestId); if (entry) entry.size += dataLength; });
    cdp.on('Network.loadingFinished', ({ requestId, encodedDataLength }) => { const entry = requests.get(requestId); if (entry) entry.transferred = encodedDataLength; });
    const response = await qa.navigate(page, url, { timeout: 90000 });
    if (!response || response.status() >= 400) {
      checks.push({ check: 'page opens', browser: 'chromium', subject: url, value: response ? `HTTP ${response.status()}` : 'no answer', limit: 'HTTP 2xx', status: 'fail' });
      return;
    }
    await page.waitForLoadState('load', { timeout: 90000 }).catch(() => {});
    await page.waitForTimeout(2000);
    const lcp = await page.evaluate(() => window.__lcp).catch(() => null);
    checks.push({ ...lcpCheck(url, lcp?.time ?? null, lcp?.element), browser: 'chromium' });
    let total = 0;
    for (const entry of requests.values()) {
      total += entry.transferred;
      if (host(entry.url) !== host(origin) || entry.type === 'Document') continue; // the HTML is checked with a plain request
      const check = encodingCheck({ url: entry.url, type: entry.mime, size: entry.size, encoding: entry.encoding });
      if (check && !checks.some(other => other.check === 'compression' && other.subject === entry.url)) checks.push({ ...check, browser: 'chromium' });
    }
    checks.push({ ...sizeCheck('page', url, total), browser: 'chromium', note: `files on first view at 390 px: ${requests.size}` });
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    for (const picture of await page.evaluate(PICTURES_SCRIPT)) checks.push({ ...pictureCheck(picture, { width: 390, dpr: 3 }, url), browser: 'chromium' });
    for (const frame of await frames(page)) checks.push(blankCheck(url, frame, 'chromium, 390 px'));
  } finally { await context.close(); }
}

async function chromiumDesktop(browser, url, checks) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  try {
    const { page, response } = await openPage(context, url);
    if (!response || response.status() >= 400) return;
    await page.waitForTimeout(1000);
    for (const picture of await page.evaluate(PICTURES_SCRIPT)) checks.push({ ...pictureCheck(picture, { width: 1280, dpr: 1 }, url), browser: 'chromium' });
    for (const frame of await frames(page)) checks.push(blankCheck(url, frame, 'chromium, 1280 px'));
  } finally { await context.close(); }
}

async function webkitPhone(webkit, devices, url, checks) {
  const phone = devices['iPhone 13'] || { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
  const context = await webkit.newContext({ ...phone });
  try {
    const { page, response } = await openPage(context, url);
    if (!response || response.status() >= 400) {
      checks.push({ check: 'page opens', browser: 'webkit', subject: url, value: response ? `HTTP ${response.status()}` : 'no answer', limit: 'HTTP 2xx', status: 'fail' });
      return;
    }
    checks.push({ check: 'page opens', browser: 'webkit', subject: url, value: `HTTP ${response.status()}`, limit: 'HTTP 2xx', status: 'pass' });
    await page.waitForTimeout(1000);
    for (const picture of await page.evaluate(PICTURES_SCRIPT)) checks.push({ ...pictureCheck(picture, { width: phone.viewport.width, dpr: phone.deviceScaleFactor }, url), browser: 'webkit' });
    for (const frame of await frames(page)) checks.push(blankCheck(url, frame, 'webkit, iPhone'));
  } finally { await context.close(); }
}

// ---- Run ----------------------------------------------------------------------------

function parseArgs(argv) {
  const args = { pages: 2, out: 'qa/reports/delivery', paths: null, origin: null };
  for (let index = 0; index < argv.length; index++) {
    const word = argv[index];
    if (word === '--pages') args.pages = Number(argv[++index]);
    else if (word === '--out') args.out = argv[++index];
    else if (!args.origin) args.origin = word;
    else args.paths = word.split(',').filter(Boolean);
  }
  if (!args.origin || !/^https?:\/\//i.test(args.origin)) throw Error('Give the published address: check_delivery.cjs https://PUBLISHED-ADDRESS [/path,/path] [--pages N]');
  if (!Number.isInteger(args.pages) || args.pages < 0 || args.pages > 10) throw Error('--pages is a whole number from 0 to 10');
  args.origin = new URL(args.origin).origin;
  return args;
}

async function run(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const { origin } = args;
  const checks = [];
  // 1. The HTML of each page with a plain request: compression and size.
  const candidates = args.paths ? args.paths.map(route => new URL(route, origin).href)
    : [`${origin}/`, ...(await sitemapPages(origin)).filter(url => url !== `${origin}/`)];
  const sizes = [];
  for (const url of candidates) {
    let answer;
    try { answer = await rawGet(url); } catch (error) {
      checks.push({ check: 'page opens', subject: url, value: String(error.message || error), limit: 'HTTP 2xx', status: 'fail' });
      continue;
    }
    if (answer.status >= 400) {
      checks.push({ check: 'page opens', subject: url, value: `HTTP ${answer.status}`, limit: 'HTTP 2xx', status: 'fail' });
      continue;
    }
    sizes.push({ url: answer.url, bytes: answer.bytes });
    const encoding = encodingCheck({ url: answer.url, type: answer.headers['content-type'], size: answer.size, encoding: answer.headers['content-encoding'] });
    if (encoding) checks.push(encoding);
    checks.push(sizeCheck('html', answer.url, answer.bytes));
  }
  if (!sizes.length) {
    console.error(`No page of ${origin} answered; is it published?`);
    return 2;
  }
  const pages = args.paths ? sizes.map(entry => entry.url) : pickPages(sizes, args.pages);
  // 2-4. Chromium: slow mobile, then desktop.
  const chromium = await qa.launch();
  try {
    for (const url of pages) {
      await chromiumMobile(chromium, url, origin, checks);
      await chromiumDesktop(chromium, url, checks);
    }
  } finally { await chromium.close(); }
  // Each embed's own answer, once per address.
  const embeds = new Map();
  for (const check of checks.filter(entry => entry.check === 'embed shows')) {
    const [page, src] = check.subject.split(/: (.+)/);
    if (!embeds.has(src)) embeds.set(src, page);
  }
  for (const [src, page] of embeds) {
    let frame;
    try { const answer = await rawGet(src); frame = { src, url: answer.url, status: answer.status, headers: answer.headers }; }
    catch (error) { frame = { src, url: src, error: String(error.message || error) }; }
    checks.push(embedCheck(page, frame, origin));
  }
  // 5. WebKit with an iPhone's size. Without WebKit the check is not done, and that blocks.
  let webkit;
  try { webkit = await qa.webkit.launch(); } catch (error) {
    checks.push({ check: 'WebKit (Safari engine)', subject: pages.join(', '), value: 'not available', limit: 'opened in WebKit', status: 'not_checked',
      note: `${String(error.message || error).split('\n')[0].slice(0, 120)}; install it with npx playwright install webkit` });
  }
  if (webkit) {
    try { for (const url of pages) await webkitPhone(webkit, require('playwright').devices, url, checks); }
    finally { await webkit.close(); }
  }
  checks.push({ check: 'real phone', subject: pages.join(', '), value: 'by hand', limit: 'Safari on an iPhone and Chrome on Android', status: 'manual',
    note: 'open the pages with embeds, the menu and the forms on a real phone; some faults only show there' });
  const summary = verdict(checks);
  const when = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const name = `${new URL(origin).hostname}-${when.replace(/[-:]/g, '').replace('T', '-').replace('Z', '')}`;
  await fs.mkdir(args.out, { recursive: true });
  const report = markdown(origin, checks, summary, when);
  await fs.writeFile(path.join(args.out, `${name}.md`), report);
  await fs.writeFile(path.join(args.out, `${name}.json`), `${JSON.stringify({ origin, when, limits: LIMITS, slow: SLOW, pages, summary, checks }, null, 2)}\n`);
  console.log(report);
  console.log(`Report: ${path.join(args.out, `${name}.md`)}`);
  return summary.exitCode;
}

module.exports = {
  LIMITS, SLOW, encodingCheck, sizeCheck, lcpCheck, pictureCheck, frameAncestors, frameRules, embedCheck, blankCheck,
  parseSitemap, pickPages, verdict, markdown, parseArgs, rawGet, sitemapPages, run,
};
if (require.main === module) {
  run().then(code => { process.exitCode = code; }, error => {
    console.error(String(error.message || error).split('\n')[0]);
    process.exitCode = 2;
  });
}
