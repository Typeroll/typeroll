// DOM edits behind the rich text field: quotes and pasted text.
//
// A quote in running text is one element everywhere, `<blockquote><p>…</p></blockquote>`:
// what assistants write, what imports bring and what the editor makes. The
// Site's Quote style reaches it through the block part `core/prose.quote`.

const PARAGRAPH = /^(P|H2|H3|H4)$/;
const BLOCK = /^(P|H2|H3|H4|UL|OL|BLOCKQUOTE|PRE)$/;
const isBlock = (node: Node): boolean => node instanceof HTMLElement && BLOCK.test(node.tagName);
const isBreak = (node: Node | undefined): boolean => node instanceof HTMLBRElement;
const isBlank = (node: Node): boolean => node.nodeType === Node.TEXT_NODE && !(node.textContent ?? '').trim();

/** Moving a paragraph drops the selection inside it; put it back on the same text. */
function keepingSelection(change: () => void): void {
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  const { startContainer, startOffset, endContainer, endOffset } = range ?? {};
  change();
  if (!selection || !startContainer?.isConnected || !endContainer?.isConnected) return;
  selection.setBaseAndExtent(startContainer, startOffset!, endContainer, endOffset!);
}

function paragraphFrom(element: HTMLElement): HTMLElement {
  if (element.tagName === 'P') { element.removeAttribute('class'); return element; }
  const paragraph = document.createElement('p');
  paragraph.append(...element.childNodes);
  element.replaceWith(paragraph);
  return paragraph;
}

/** A quote whose text stands directly in it, without a paragraph, gets one. */
function wrapBareQuote(quote: HTMLElement): void {
  if ([...quote.childNodes].some(isBlock)) return;
  const paragraph = document.createElement('p');
  paragraph.append(...quote.childNodes);
  quote.append(paragraph);
}

/** Makes the selected paragraphs a quote; paragraphs after each other share one. */
export function quoteSelection(root: HTMLElement): void {
  const range = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0) : null;
  if (!range) return;
  const selected = [...root.querySelectorAll<HTMLElement>('p, h2, h3, h4')]
    .filter(element => PARAGRAPH.test(element.tagName) && range.intersectsNode(element) && !element.closest('blockquote, li'));
  keepingSelection(() => {
    let quote: HTMLElement | null = null;
    for (const element of selected) {
      let before = element.previousSibling;
      while (before && isBlank(before)) before = before.previousSibling;
      if (!quote || before !== quote) {
        quote = document.createElement('blockquote');
        element.before(quote);
      }
      quote.append(paragraphFrom(element));
    }
  });
}

/** Takes one paragraph out of its quote; what stands after it stays quoted. */
export function liftFromQuote(paragraph: HTMLElement): void {
  const quote = paragraph.parentElement;
  if (quote?.tagName !== 'BLOCKQUOTE') return;
  const after: ChildNode[] = [];
  for (let next = paragraph.nextSibling; next; next = next.nextSibling) after.push(next);
  if (after.some(node => !isBlank(node))) {
    const rest = document.createElement('blockquote');
    rest.append(...after);
    quote.after(rest);
  }
  quote.after(paragraph);
  if (!quote.textContent?.trim()) quote.remove();
}

/** Takes the selected paragraphs out of their quotes. */
export function unquoteSelection(root: HTMLElement): void {
  const range = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0) : null;
  if (!range) return;
  keepingSelection(() => {
    for (const quote of root.querySelectorAll<HTMLElement>('blockquote')) if (range.intersectsNode(quote)) wrapBareQuote(quote);
    const selected = [...root.querySelectorAll<HTMLElement>('blockquote > *')].filter(element => range.intersectsNode(element));
    for (const element of selected.reverse()) liftFromQuote(element);
  });
}

/** Never part of a text: code, forms and media that came along with the copy. */
const PASTE_DROPPED = new Set(['SCRIPT', 'STYLE', 'TITLE', 'META', 'LINK', 'NOSCRIPT', 'TEMPLATE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'MATH', 'CANVAS', 'IMG', 'PICTURE', 'VIDEO', 'AUDIO', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'HEAD']);
const PASTE_INLINE = new Set(['A', 'ABBR', 'B', 'BDI', 'BDO', 'BIG', 'CITE', 'CODE', 'DEL', 'DFN', 'EM', 'FONT', 'I', 'INS', 'KBD', 'LABEL', 'MARK', 'Q', 'S', 'SAMP', 'SMALL', 'SPAN', 'STRIKE', 'STRONG', 'SUB', 'SUP', 'TIME', 'TT', 'U', 'VAR', 'WBR']);
const PASTE_HEADINGS: Readonly<Record<string, string>> = { '1': 'h2', '2': 'h2', '3': 'h3', '4': 'h4', '5': 'h4', '6': 'h4' };
const BULLET = /^[•◦▪‣●○·]\s*/;

interface Marks { href?: string; strong?: boolean; em?: boolean; shift?: 'sub' | 'sup' }

const styleOf = (element: Element): string => element.getAttribute('style') ?? '';
const declared = (element: Element, property: string): string => styleOf(element).match(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, 'i'))?.[1]?.trim().toLowerCase() ?? '';

/** What an element adds to the text in it. Editors write bold as a tag, as a style, or as a `<b>` that is not bold. */
function marksIn(element: Element, marks: Marks): Marks {
  const next = { ...marks };
  const tag = element.tagName;
  if (tag === 'B' || tag === 'STRONG') next.strong = true;
  if (tag === 'I' || tag === 'EM') next.em = true;
  if (tag === 'SUB' || tag === 'SUP') next.shift = tag === 'SUB' ? 'sub' : 'sup';
  const weight = declared(element, 'font-weight'), slant = declared(element, 'font-style');
  if (weight) next.strong = /^bold/.test(weight) || Number.parseInt(weight, 10) >= 600;
  if (slant) next.em = /^(italic|oblique)/.test(slant);
  if (tag === 'A') {
    const href = (element.getAttribute('href') ?? '').trim();
    next.href = /^(https?:|mailto:|tel:|\/(?!\/)|#)/i.test(href) ? href : undefined;
  }
  return next;
}

/** Adds text inside the elements its marks ask for, joining the ones it follows. */
function appendMarked(line: HTMLElement, text: string, marks: Marks): void {
  // The space before a bold word is not bold.
  if (/^\s+\S/.test(text)) {
    appendMarked(line, ' ', marks);
    text = text.trimStart();
  }
  const wrappers: Array<[string, string?]> = [
    ...(marks.href ? [['a', marks.href] as [string, string]] : []),
    ...(marks.strong ? [['strong'] as [string]] : []),
    ...(marks.em ? [['em'] as [string]] : []),
    ...(marks.shift ? [[marks.shift] as [string]] : []),
  ];
  let at = line;
  for (const [tag, href] of wrappers) {
    const last = at.lastChild;
    if (last instanceof HTMLElement && last.tagName.toLowerCase() === tag && (last.getAttribute('href') ?? undefined) === href) { at = last; continue; }
    // A space alone is not worth a mark of its own.
    if (!text.trim()) break;
    const element = document.createElement(tag);
    if (href) element.setAttribute('href', href);
    at.append(element);
    at = element;
  }
  at.append(document.createTextNode(text));
}

/** Word writes a list as paragraphs with a drawn bullet or number. Make them lists again. */
function wordLists(root: ParentNode): void {
  const level = (element: Element | null): number => Number(element && /mso-list:\s*l\d+\s+level(\d+)/i.exec(styleOf(element))?.[1]) || 0;
  for (const first of [...root.querySelectorAll('p, div, h1, h2, h3, h4, h5, h6')]) {
    if (!first.parentNode || !level(first) || /^H/.test(first.tagName)) continue;
    const run: Element[] = [];
    for (let next: Element | null = first; next && level(next); next = next.nextElementSibling) run.push(next);
    const open: Array<{ depth: number; list: HTMLElement }> = [];
    const place = document.createElement('div');
    first.before(place);
    for (const paragraph of run) {
      const depth = level(paragraph);
      const marker = [...paragraph.querySelectorAll('span')].find(span => /mso-list:\s*ignore/i.test(styleOf(span)));
      const ordered = /^\(?[\da-z]+[.)]/i.test(marker?.textContent?.trim() ?? '');
      marker?.remove();
      while (open.length && open.at(-1)!.depth > depth) open.pop();
      if (!open.length || open.at(-1)!.depth < depth) {
        const list = document.createElement(ordered ? 'ol' : 'ul');
        (open.at(-1)?.list.lastElementChild ?? place).append(list);
        open.push({ depth, list });
      }
      const item = document.createElement('li');
      item.append(...paragraph.childNodes);
      open.at(-1)!.list.append(item);
      paragraph.remove();
    }
    place.replaceWith(...place.childNodes);
  }
}

/** The blocks or the inline text of copied nodes. `structured` is false for a few words without a block around them. */
function pastedBlocks(nodes: Iterable<Node>, styles: ReadonlySet<string>, marks: Marks = {}): { root: HTMLElement; structured: boolean } {
  const root = document.createElement('div');
  let line = document.createElement('p');
  let structured = false;
  const trim = () => {
    const edge = (side: 'firstChild' | 'lastChild') => {
      for (let node = line[side]; node; node = line[side]) {
        if (isBreak(node) || !(node.textContent ?? '').trim()) { node.remove(); continue; }
        let text: ChildNode = node;
        while (text[side]) text = text[side]!;
        if (text.nodeType === Node.TEXT_NODE) text.textContent = side === 'firstChild' ? text.textContent!.trimStart() : text.textContent!.trimEnd();
        return;
      }
    };
    edge('firstChild'); edge('lastChild');
  };
  const end = () => {
    trim();
    if (line.childNodes.length) root.append(line);
    line = document.createElement('p');
  };
  const list = (source: Element, inherited: Marks): HTMLElement => {
    const result = document.createElement(source.tagName === 'OL' ? 'ol' : 'ul');
    const start = source.tagName === 'OL' ? source.getAttribute('start') ?? '' : '';
    if (/^\d+$/.test(start) && start !== '1') result.setAttribute('start', start);
    for (const child of source.childNodes) {
      // Some editors place an inner list beside the item it belongs to.
      const inner = child instanceof Element && /^(UL|OL)$/.test(child.tagName);
      if (inner && result.lastElementChild) { const nested = list(child, inherited); if (nested.childNodes.length) result.lastElementChild.append(nested); continue; }
      const { root: content } = pastedBlocks(child instanceof Element && child.tagName === 'LI' ? child.childNodes : [child], styles, child instanceof Element ? marksIn(child, inherited) : inherited);
      const item = document.createElement('li');
      for (const block of [...content.children]) {
        if (/^(UL|OL)$/.test(block.tagName)) { item.append(block); continue; }
        if (item.lastChild && !/^(UL|OL)$/.test(item.lastElementChild?.tagName ?? '')) item.append(document.createElement('br'));
        if (block.tagName === 'BLOCKQUOTE') [...block.children].forEach((part, index) => item.append(...(index ? [document.createElement('br')] : []), ...part.childNodes));
        else item.append(...block.childNodes);
      }
      if (item.childNodes.length) result.append(item);
    }
    return result;
  };
  const walk = (node: Node, inherited: Marks, pre: boolean): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const lines = pre ? (node.textContent ?? '').split(/\r?\n/) : [node.textContent ?? ''];
      lines.forEach((part, index) => {
        if (index) line.append(document.createElement('br'));
        // Copied text has hard spaces where an ordinary one stood; one inside a number or a name is meant.
        let text = part.replace(/[ \t\r\n\f]+/g, ' ').replace(/^\u00a0|\u00a0$/g, ' ').replace(/\u00a0(?=[ \u00a0])|(?<=[ \u00a0])\u00a0/g, ' ').replace(/ {2,}/g, ' ');
        if (isBreak(line.lastChild ?? undefined) || /\s$/.test(line.textContent ?? '')) text = text.trimStart();
        if (text) appendMarked(line, text, inherited);
      });
      return;
    }
    if (!(node instanceof Element)) return;
    const tag = node.tagName.toUpperCase();
    if (PASTE_DROPPED.has(tag) || declared(node, 'display') === 'none' || declared(node, 'mso-hide') === 'all') return;
    if (tag === 'BR') {
      if (!isBreak([...line.childNodes].filter(item => !isBlank(item)).at(-1))) { line.append(document.createElement('br')); return; }
      // Two line breaks after each other are an empty line between paragraphs.
      structured = true;
      end();
      return;
    }
    const next = marksIn(node, inherited);
    // Word's own inline elements, such as <o:p>, have a prefix.
    if (PASTE_INLINE.has(tag) || tag.includes(':')) { for (const child of [...node.childNodes]) walk(child, next, pre); return; }
    structured = true;
    end();
    const level = /^H([1-6])$/.exec(tag)?.[1] ?? (node.getAttribute('role') === 'heading' ? node.getAttribute('aria-level') ?? '2' : undefined);
    if (level) {
      const { root: content } = pastedBlocks(node.childNodes, styles, { ...next, strong: false });
      const heading = document.createElement(PASTE_HEADINGS[level] ?? 'h4');
      [...content.children].forEach((part, index) => heading.append(...(index ? [document.createTextNode(' ')] : []), ...part.childNodes));
      // A heading has its own weight.
      for (const strong of [...heading.querySelectorAll('strong')]) strong.replaceWith(...strong.childNodes);
      heading.normalize();
      if (heading.textContent?.trim()) root.append(heading);
    } else if (tag === 'UL' || tag === 'OL') {
      const result = list(node, next);
      if (result.childNodes.length) root.append(result);
    } else if (tag === 'LI') {
      const wrapper = document.createElement('ul');
      wrapper.append(node.cloneNode(true));
      root.append(list(wrapper, inherited));
    } else if (tag === 'BLOCKQUOTE') {
      const { root: content } = pastedBlocks(node.childNodes, styles, next);
      const quote = document.createElement('blockquote');
      for (const block of [...content.children]) {
        if (block.tagName === 'BLOCKQUOTE') quote.append(...block.childNodes);
        else if (/^H/.test(block.tagName)) { const paragraph = document.createElement('p'); paragraph.append(...block.childNodes); quote.append(paragraph); }
        else quote.append(block);
      }
      if (quote.childNodes.length) root.append(quote);
    } else {
      const style = tag === 'P' ? [...node.classList].find(name => styles.has(name)) : undefined;
      if (style) line.className = style;
      for (const child of [...node.childNodes]) walk(child, next, pre || tag === 'PRE');
      end();
    }
  };
  for (const node of [...nodes]) walk(node, marks, false);
  if (!structured) {
    if (line.childNodes.length) root.append(line);
    return { root, structured };
  }
  end();
  return { root, structured };
}

/** Paragraphs that start with a typed bullet, and lists split into one per item, become one list. */
function joinLists(root: HTMLElement): void {
  for (const block of [...root.children]) {
    const before = block.previousElementSibling;
    if (block.tagName === 'P' && BULLET.test(block.textContent ?? '')) {
      let text: ChildNode = block.firstChild!;
      while (text.firstChild) text = text.firstChild;
      if (!BULLET.test(text.textContent ?? '')) continue;
      text.textContent = text.textContent!.replace(BULLET, '');
      const item = document.createElement('li');
      item.append(...block.childNodes);
      if (before?.tagName === 'UL') { before.append(item); block.remove(); }
      else { const list = document.createElement('ul'); list.append(item); block.replaceWith(list); }
    } else if (block.tagName === before?.tagName && (block.tagName === 'UL' || (block.tagName === 'OL' && Number(block.getAttribute('start')) === Number(before.getAttribute('start') ?? 1) + before.children.length))) {
      before.append(...block.childNodes);
      block.remove();
    }
  }
}

/**
 * What stays of copied text: paragraphs, headings, bullet and numbered lists,
 * quotes, links, bold, italic, and raised or lowered characters. Everything
 * else is the look of the place it came from (fonts, sizes, colours,
 * underlines, boxes, pictures) and is left out, so the Site decides the look.
 * Text without a block of its own stays inline, so a few copied words join the
 * sentence they are pasted into.
 *
 * `styles` are class names of the Site's own text styles, which paragraphs
 * copied within the Site keep.
 */
export function cleanPasted(html: string, styles: Iterable<string> = []): string {
  const template = document.createElement('template');
  template.innerHTML = /<!--\s*StartFragment\s*-->([\s\S]*)<!--\s*EndFragment\s*-->/i.exec(html)?.[1] ?? html;
  wordLists(template.content);
  const { root, structured } = pastedBlocks(template.content.childNodes, new Set(styles));
  if (!structured) return root.firstElementChild?.innerHTML ?? '';
  joinLists(root);
  return root.innerHTML;
}

/** Copied plain text: an empty line separates paragraphs, and lines that start with a bullet are a list. */
export function pastedPlainText(text: string): string {
  const root = document.createElement('div');
  for (const part of text.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n\s*/)) {
    let paragraph: HTMLElement | null = null;
    for (const raw of part.split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      if (!paragraph || BULLET.test(line)) { paragraph = document.createElement('p'); root.append(paragraph); } else paragraph.append(document.createElement('br'));
      paragraph.append(document.createTextNode(line));
    }
  }
  joinLists(root);
  return root.innerHTML;
}

/** Holds a space at the edge of inserted text, which WebKit otherwise drops. Never stored. */
const EDGE = '\ue000';

/**
 * Inserts cleaned HTML at the caret with the browser's own editing, so it can
 * be undone, and takes off the look that browsers write into what they insert.
 */
export function insertClean(root: HTMLElement, html: string): void {
  const before = new Set(root.querySelectorAll('[style]'));
  document.execCommand('insertHTML', false, html.replace(/^\s/, `${EDGE} `).replace(/\s$/, ` ${EDGE}`));
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode() as Text | null; node; node = texts.nextNode() as Text | null) {
    for (let at = node.data.indexOf(EDGE); at >= 0; at = node.data.indexOf(EDGE)) node.deleteData(at, 1);
  }
  const added = [...root.querySelectorAll<HTMLElement>('[style]')].filter(element => !before.has(element));
  if (!added.length) return;
  keepingSelection(() => {
    for (const element of added) {
      element.removeAttribute('style');
      if (element.tagName === 'SPAN' && !element.attributes.length) element.replaceWith(...element.childNodes);
    }
  });
}
