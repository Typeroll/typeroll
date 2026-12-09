// Browser part of verify_migration.py: image sizes on every page, sample pages at two widths, and an
// element-level layout comparison of the sample pages with the old site at four widths.
const qa = require('./browser.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
// A difference counts when it is larger than this, in CSS pixels. Sub-pixel rounding, font hinting and
// scrollbar-free screenshots stay below these; a changed margin, padding, gap or type size does not.
const TOLERANCES = Object.freeze({ position: 4, size: 4, font_size: 1, line_height: 2, gap: 4 });
const PROPERTIES = ['x', 'y', 'width', 'height', 'font_size', 'line_height', 'gap'];
const TOLERANCE_OF = { x: 'position', y: 'position', width: 'size', height: 'size', font_size: 'font_size', line_height: 'line_height', gap: 'gap' };
const MEDIA = new Set(['image', 'video']);
const MAX_BOXES = 2000;
// Screenshots are cut at this height so a side-by-side picture stays within what a browser can capture.
const MAX_SHOT = 15000;
const GUTTER = 24, LABEL = 28;
function images() {
  // Only images that take part in the layout: hidden ones have no boxes by design.
  return [...document.images].flatMap(img => {
    const box = img.getBoundingClientRect(), style = getComputedStyle(img);
    const hidden = !img.checkVisibility?.({ checkOpacity: false, checkVisibilityCSS: true }) || style.display === 'none' || Boolean(img.closest('[hidden], [aria-hidden="true"], details:not([open]), dialog:not([open])'));
    if (hidden) return [];
    const name = new URL(img.currentSrc || img.src, location.href).pathname.split('/').pop();
    if (!img.complete || !img.naturalWidth) return [`an image does not load: ${name}`];
    if (box.width < 2 || box.height < 2) return [`an image has no size: ${name}`];
    const shape = box.width / box.height, real = img.naturalWidth / img.naturalHeight;
    if (style.objectFit === 'fill' && Math.abs(shape / real - 1) > 0.05) return [`an image is stretched: ${name}`];
    return [];
  });
}
// Runs in the page: visible headings, paragraphs, list items, buttons, images and videos of the page content
// (not the site header, footer or menus), in document order, in page coordinates.
function boxes(limit = 2000) {
  const FRAME = 'header, footer, [role="banner"], [role="contentinfo"]';
  const BUTTON = 'button, [role="button"], input[type="submit"], input[type="button"]';
  const main = document.querySelector('main, [role="main"]');
  const round = (value, step = 1) => Math.round(value / step) * step;
  const outside = el => {
    if (el.closest('nav, [role="navigation"]')) return true;
    const frame = el.closest(FRAME);
    return Boolean(frame) && !(main && main.contains(frame));
  };
  const visible = el => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })) return false;
    if (el.closest('[hidden], [aria-hidden="true"], details:not([open]), dialog:not([open])')) return false;
    const x = r.left + scrollX;
    return x + r.width > 0 && x < document.documentElement.scrollWidth;
  };
  const looksLikeButton = el => {
    if (el.matches(BUTTON)) return true;
    if (/(^|[\s_-])(btn|button)([\s_-]|$)/i.test(el.getAttribute('class') || '')) return true;
    const s = getComputedStyle(el);
    const filled = !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(s.backgroundColor);
    const bordered = parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== 'none' && parseFloat(s.borderBottomWidth) > 0;
    return (filled || bordered) && parseFloat(s.paddingLeft) >= 8 && parseFloat(s.paddingTop) >= 4;
  };
  const kindOf = el => {
    const tag = el.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'p') return 'text';
    if (tag === 'li') return el.querySelector('p, h1, h2, h3, h4, h5, h6, li') ? null : 'list';
    if (tag === 'img') return 'image';
    if (tag === 'video') return 'video';
    if (tag === 'iframe') return /youtube|youtu\.be|vimeo/i.test(el.src) ? 'video' : null;
    return looksLikeButton(el) ? 'button' : null;
  };
  const mediaName = el => {
    if (el.tagName === 'IFRAME') {
      const found = el.src.match(/(?:embed\/|v=|youtu\.be\/|shorts\/|video\/|vimeo\.com\/)([\w-]{6,})/);
      return found ? found[1] : el.src;
    }
    const src = el.currentSrc || el.src || el.querySelector?.('source')?.src || el.poster || '';
    try { return decodeURIComponent(new URL(src, location.href).pathname.split('/').pop()); } catch { return src; }
  };
  const textOf = el => (el.innerText || el.value || '').replace(/\s+/g, ' ').trim();
  // A paragraph or list item that only wraps a button is that button: measure it once.
  const wrapsOne = (el, text) => [...el.querySelectorAll(`a, ${BUTTON}`)].some(child => looksLikeButton(child) && textOf(child) === text);
  // Where the text itself is, apart from the box around it: a block heading and a shrink-wrapped one
  // show the same text in the same place.
  const inkOf = el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getBoundingClientRect();
    return r.width >= 1 ? { left: round(r.left + scrollX), right: round(r.right + scrollX) } : null;
  };
  const found = [];
  for (const el of document.querySelectorAll(`h1, h2, h3, h4, h5, h6, p, li, a, img, video, iframe, ${BUTTON}`)) {
    if (found.length >= limit) break;
    const kind = kindOf(el);
    if (!kind || outside(el) || !visible(el)) continue;
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    const box = { kind, tag: el.tagName.toLowerCase(), x: round(r.left + scrollX), y: round(r.top + scrollY), width: round(r.width), height: round(r.height) };
    if (kind === 'image' || kind === 'video') {
      if (r.width < 8 || r.height < 8) continue;
      found.push({ ...box, name: mediaName(el), font_size: null, line_height: null });
      continue;
    }
    const full = textOf(el);
    if (!full || ((kind === 'text' || kind === 'list') && wrapsOne(el, full))) continue;
    const text = full.slice(0, 300);
    const size = parseFloat(s.fontSize);
    // "normal" is about 1.2 times the font size for common fonts.
    const line = s.lineHeight === 'normal' ? size * 1.2 : parseFloat(s.lineHeight);
    const ink = kind === 'button' ? null : inkOf(el);
    const align = /center/.test(s.textAlign) ? 'center' : /right|end/.test(s.textAlign) ? 'right' : 'left';
    found.push({ ...box, text, font_size: round(size, 0.1), line_height: round(line, 0.1), ...(ink && { ink, align }) });
  }
  return found;
}
function normalizeText(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
// The same picture under another size or edit suffix: photo-1024x683.jpg, photo-scaled.webp, photo@2x.png.
function mediaKey(name) {
  let base = String(name ?? '').split(/[?#]/)[0].split('/').pop().toLowerCase();
  try { base = decodeURIComponent(base); } catch { /* keep as is */ }
  return base.replace(/\.[a-z0-9]{2,5}$/, '').replace(/(?:-\d+x\d+|-scaled|-e\d{10,}|@\dx|-\d{2,4}w)+$/g, '');
}
const keyOf = box => MEDIA.has(box.kind) ? `media:${mediaKey(box.name)}` : `text:${normalizeText(box.text).slice(0, 200)}`;
// The same text as the same kind of element: a heading of the same level, a button, a paragraph.
const strictKeyOf = box => `${box.kind === 'heading' ? box.tag : box.kind}|${keyOf(box)}`;
const labelOf = box => MEDIA.has(box.kind) ? String(box.name ?? '') : String(box.text ?? '').slice(0, 60);
const tidy = value => Math.round(value * 10) / 10;
// Longest common subsequence of keys, so repeated texts ("Read more") pair in order and inserted or removed
// elements leave the rest matched. Returns [sourceIndex, targetIndex] pairs.
function align(a, b) {
  const n = a.length, m = b.length, width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  const pairs = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i++;
    else j++;
  }
  return pairs;
}
// Between pairs already made, align what is left by looser keys: a paragraph that became a heading still pairs,
// but never before an element of the same kind and text.
function alignBetween(sourceKeys, targetKeys, pairs) {
  const extra = [];
  const bounds = [[-1, -1], ...pairs, [sourceKeys.length, targetKeys.length]];
  for (let k = 1; k < bounds.length; k++) {
    const [a0, b0] = bounds[k - 1], [a1, b1] = bounds[k];
    const left = sourceKeys.slice(a0 + 1, a1), right = targetKeys.slice(b0 + 1, b1);
    for (const [i, j] of align(left, right)) extra.push([a0 + 1 + i, b0 + 1 + j]);
  }
  return extra;
}
// Media whose file was renamed pair by order between two elements that did match, image with image, video with video.
function pairMediaByOrder(source, target, pairs) {
  const extra = [];
  const bounds = [[-1, -1], ...pairs, [source.length, target.length]];
  for (let k = 1; k < bounds.length; k++) {
    const [a0, b0] = bounds[k - 1], [a1, b1] = bounds[k];
    for (const kind of MEDIA) {
      const left = [], right = [];
      for (let i = a0 + 1; i < a1; i++) if (source[i].kind === kind) left.push(i);
      for (let j = b0 + 1; j < b1; j++) if (target[j].kind === kind) right.push(j);
      for (let p = 0; p < Math.min(left.length, right.length); p++) extra.push([left[p], right[p]]);
    }
  }
  return extra;
}
function measure(box, previous) {
  return {
    x: box.x, y: box.y, width: box.width, height: box.height,
    font_size: box.font_size ?? null, line_height: box.line_height ?? null,
    gap: previous ? box.y - (previous.y + previous.height) : null,
  };
}
// Whether the text itself moved sideways, at the edge or centre its alignment keeps in place; null when
// either side has no text measure. A wider box around text in the same place is no difference.
function inkMoved(left, right, limit) {
  if (!left.ink || !right.ink) return null;
  const anchor = box => box.align === 'center' ? (box.ink.left + box.ink.right) / 2 : box.align === 'right' ? box.ink.right : box.ink.left;
  return Math.abs(anchor(right) - anchor(left)) > limit || Math.abs((right.ink.right - right.ink.left) - (left.ink.right - left.ink.left)) > limit;
}
const usable = box => box && Number.isFinite(box.y) && (MEDIA.has(box.kind) ? true : normalizeText(box.text) !== '');
const brief = box => ({ kind: box.kind, tag: box.tag, label: labelOf(box), x: box.x, y: box.y, width: box.width, height: box.height });
// Pure: match the boxes of the old and the new page and report, per matched element, position, size, type
// metrics and the vertical gap to the previous matched element, with the properties beyond the tolerances.
function compareLayouts(sourceBoxes, targetBoxes, tolerances = TOLERANCES) {
  const limits = { ...TOLERANCES, ...tolerances };
  const source = (sourceBoxes || []).filter(usable), target = (targetBoxes || []).filter(usable);
  const strict = align(source.map(strictKeyOf), target.map(strictKeyOf));
  const exact = [...strict, ...alignBetween(source.map(keyOf), target.map(keyOf), strict)].sort((p, q) => p[0] - q[0]);
  const byOrder = pairMediaByOrder(source, target, exact);
  const ordered = new Set(byOrder.map(([i]) => i));
  const pairs = [...exact, ...byOrder].sort((p, q) => p[0] - q[0]);
  const elements = [];
  const byProperty = Object.fromEntries(PROPERTIES.map(name => [name, 0]));
  let previous = null, firstDrift = null;
  for (const [i, j] of pairs) {
    const left = source[i], right = target[j];
    const before = measure(left, previous && source[previous[0]]), after = measure(right, previous && target[previous[1]]);
    const delta = {}, flags = [];
    const textMoved = inkMoved(left, right, limits.position);
    for (const name of PROPERTIES) {
      if (before[name] == null || after[name] == null) { delta[name] = null; continue; }
      delta[name] = tidy(after[name] - before[name]);
      if ((name === 'x' || name === 'width') && textMoved === false) continue;
      if (Math.abs(delta[name]) > limits[TOLERANCE_OF[name]]) { flags.push(name); byProperty[name] += 1; }
    }
    const element = {
      index: elements.length, kind: left.kind, tag: left.tag, target_tag: right.tag, label: labelOf(left),
      match: ordered.has(i) ? 'order' : MEDIA.has(left.kind) ? 'name' : 'text',
      source: before, target: after, delta, flags,
    };
    if (!firstDrift && flags.includes('y')) firstDrift = { index: element.index, tag: element.tag, label: element.label, y: delta.y };
    elements.push(element);
    previous = [i, j];
  }
  const matchedSource = new Set(pairs.map(([i]) => i)), matchedTarget = new Set(pairs.map(([, j]) => j));
  const unmatched = {
    source: source.filter((_, i) => !matchedSource.has(i)).map(brief),
    target: target.filter((_, j) => !matchedTarget.has(j)).map(brief),
  };
  const size = element => Math.max(...element.flags.map(name => Math.abs(element.delta[name])));
  // Absolute x/y follow from everything above; the largest local differences say where to look.
  const local = element => element.flags.filter(name => name !== 'x' && name !== 'y');
  const largest = elements.filter(element => local(element).length)
    .map(element => ({ element, size: Math.max(...local(element).map(name => Math.abs(element.delta[name]))) }))
    .sort((p, q) => q.size - p.size || p.element.index - q.element.index).slice(0, 5)
    .map(({ element }) => ({ index: element.index, tag: element.tag, label: element.label, changes: Object.fromEntries(local(element).map(name => [name, element.delta[name]])) }));
  const differing = elements.filter(element => element.flags.length);
  return {
    tolerances: limits,
    counts: {
      source: source.length, target: target.length, matched: elements.length, differing: differing.length,
      unmatched_source: unmatched.source.length, unmatched_target: unmatched.target.length,
    },
    by_property: byProperty,
    first_drift: firstDrift,
    largest,
    largest_delta: differing.length ? Math.max(...differing.map(size)) : 0,
    elements,
    unmatched,
  };
}
function shotName(item, width) {
  return (item.replace(/^\/|\/$/g, '').replace(/[^a-z0-9]+/gi, '-') || 'home') + `-${width}.png`;
}
const escapeHtml = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// Pure: the side-by-side picture (old | new) with differing elements outlined in red and unmatched ones dashed.
// left and right are { src, width, height, title }; marks come from compareLayouts.
function sideBySideHtml(left, right, result) {
  const outline = (box, number, style) => `<div class="mark ${style}" style="left:${box.x}px;top:${box.y}px;width:${Math.max(box.width, 2)}px;height:${Math.max(box.height, 2)}px">${number == null ? '' : `<b>${number}</b>`}</div>`;
  const marks = side => [
    ...(result?.elements || []).filter(element => element.flags.length).slice(0, 300).map(element => outline(element[side], element.index, 'differs')),
    ...((result?.unmatched || {})[side] || []).slice(0, 300).map(box => outline(box, null, 'unmatched')),
  ].join('');
  const column = (shot, side) => `<section style="width:${shot.width}px"><h1>${escapeHtml(shot.title)}</h1><div class="shot" style="width:${shot.width}px;height:${shot.height}px"><img src="${escapeHtml(shot.src)}" width="${shot.width}" height="${shot.height}">${marks(side)}</div></section>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;display:flex;gap:${GUTTER}px;align-items:flex-start;background:#d0d0d0;font:13px/1 system-ui,sans-serif}
h1{margin:0;height:${LABEL}px;padding:8px;box-sizing:border-box;font-size:13px;background:#222;color:#fff}
.shot{position:relative;overflow:hidden}.shot img{display:block}
.mark{position:absolute;box-sizing:border-box}.differs{border:2px solid #e00}.unmatched{border:2px dashed #f80}
.mark b{position:absolute;top:-2px;right:-2px;background:#e00;color:#fff;padding:1px 3px;font-size:11px}
</style></head><body>${column(left, 'source')}${column(right, 'target')}</body></html>`;
}
async function capture(page, url) {
  await qa.open(page, url); await qa.settle(page);
  const found = await page.evaluate(boxes, MAX_BOXES);
  const { width } = page.viewportSize();
  const height = Math.max(1, Math.min(await page.evaluate(() => document.documentElement.scrollHeight), MAX_SHOT));
  const png = await page.screenshot({ fullPage: true, clip: { x: 0, y: 0, width, height }, animations: 'disabled' });
  return { boxes: found, shot: { src: `data:image/png;base64,${png.toString('base64')}`, width, height } };
}
async function sideBySide(page, left, right, result, file) {
  await page.setViewportSize({ width: left.width + right.width + GUTTER, height: 900 });
  await page.setContent(sideBySideHtml(left, right, result), { waitUntil: 'load' });
  await fs.mkdir(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file, fullPage: true });
}
// Every sample page at every layout width: the old page, the new page, the comparison and one picture.
async function compareSamples(browser, plan) {
  const { widths, pages, out, result } = plan.layout;
  const entries = [];
  for (const width of widths) {
    const old = await browser.newPage({ viewport: { width, height: 900 } });
    const ours = await browser.newPage({ viewport: { width, height: 900 } });
    const sheet = await browser.newPage();
    try {
      for (const { path: item, source } of pages) {
        const entry = { path: item, width };
        let left = null, right = null;
        try { left = await capture(old, source); } catch { entry.error = 'the old page does not open'; }
        if (left) try { right = await capture(ours, plan.origin + item); } catch { entry.error = 'the new page does not open'; }
        if (left && right) {
          entry.result = compareLayouts(left.boxes, right.boxes);
          entry.screenshot = path.join(path.basename(out), shotName(item, width));
          try {
            await sideBySide(sheet, { ...left.shot, title: `Old site, ${width} px` }, { ...right.shot, title: `Typeroll, ${width} px` }, entry.result, path.join(out, shotName(item, width)));
          } catch { delete entry.screenshot; entry.screenshot_error = 'the side-by-side picture could not be made'; }
        }
        entries.push(entry);
      }
    } finally { await Promise.all([old.close(), ours.close(), sheet.close()]); }
  }
  await fs.writeFile(result, JSON.stringify({ widths, tolerances: TOLERANCES, pages: entries }));
}
async function main() {
  const plan = JSON.parse(await fs.readFile(process.argv[2], 'utf8'));
  const found = Object.fromEntries(plan.paths.map(item => [item, []]));
  const browser = await qa.chromium.launch();
  try {
    for (const width of plan.widths) {
      // The wide view covers every page; the narrow one the samples.
      const wide = width === Math.max(...plan.widths);
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      for (const item of wide ? plan.paths : plan.sample) {
        const note = text => { (found[item] ??= []).includes(text) || found[item].push(text); };
        try {
          await qa.open(page, plan.origin + item); await qa.settle(page);
        } catch { note(`does not open in a browser at ${width} px`); continue; }
        for (const text of await page.evaluate(images)) note(text);
        const result = await qa.inspect(page);
        if (result.overflow) note(`wider than the window at ${width} px`);
        if (plan.sample.includes(item)) await qa.screenshot(page, path.join(plan.out, shotName(item, width)));
      }
      await page.close();
    }
    if (plan.layout) await compareSamples(browser, plan);
  } finally { await browser.close(); }
  await fs.writeFile(plan.result, JSON.stringify(found));
}
if (require.main === module) main().catch(qa.fail);
module.exports = { images, boxes, normalizeText, mediaKey, compareLayouts, sideBySideHtml, shotName, TOLERANCES };
