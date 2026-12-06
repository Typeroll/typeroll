// Semantic HTML for the Markdown rendition of a published Page (`pageMarkdown`
// in @typeroll/shared), for readers that ask a published page for HTML.
//
// It reads the constructs that rendition writes: headings, paragraphs, line
// breaks, lists, block quotes, tables, code, rules, links, images, strong,
// emphasis and strikethrough. It is not a general Markdown parser. Every text
// run and attribute is escaped, and only http(s), mailto, tel and fragment
// addresses become links or images, so the output carries no markup, script
// or style the publication did not express as words.

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, char => ESCAPES[char]!);
}

function unescapeMarkdown(text: string): string {
  return text.replace(/\\([\\`*_[\]~|])/g, '$1');
}

function safeUrl(raw: string): string | null {
  if (raw.startsWith('#') || /^(?:mailto|tel):/i.test(raw)) return raw;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch { return null; }
}

// Spans are bounded so that unclosed markers cannot make a long text quadratic.
// One balanced level of parentheses, as in `https://example.test/a_(b)`.
const URL_PART = String.raw`((?:[^()\s]|\([^()\s]{0,200}\)){1,2048})`;
const LABEL = String.raw`((?:\\.|[^\]\\]){0,1000})`;
const INLINE = new RegExp([
  String.raw`\\([\\` + '`' + String.raw`*_[\]~|])`, // 1 escaped character
  '`([^`]{0,1000})`', // 2 code
  String.raw`!\[${LABEL}\]\(${URL_PART}\)`, // 3 alt, 4 src
  String.raw`\[${LABEL}\]\(${URL_PART}\)`, // 5 label, 6 href
  // Strong may hold emphasis: `**strong *nested***`.
  String.raw`\*\*((?:\\.|\*(?:\\.|[^*\\]){1,1000}?\*|[^*\\]){1,1000}?)\*\*`, // 7 strong
  String.raw`\*((?:\\.|[^*\\]){1,1000}?)\*`, // 8 emphasis
  String.raw`~~([\s\S]{1,1000}?)~~`, // 9 strikethrough
].join('|'), 'g');

function inline(text: string): string {
  let out = '';
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    out += escapeHtml(text.slice(last, match.index));
    last = match.index! + match[0].length;
    const [, escaped, code, alt, src, label, href, strong, emphasis, strike] = match;
    if (escaped !== undefined) out += escapeHtml(escaped);
    else if (code !== undefined) out += `<code>${escapeHtml(code)}</code>`;
    else if (src !== undefined) {
      const url = safeUrl(src);
      out += url ? `<img src="${escapeHtml(url)}" alt="${escapeHtml(unescapeMarkdown(alt ?? ''))}">` : escapeHtml(unescapeMarkdown(alt ?? ''));
    } else if (href !== undefined) {
      const url = safeUrl(href);
      const content = inline(label ?? '');
      out += url ? `<a href="${escapeHtml(url)}">${content}</a>` : content;
    } else if (strong !== undefined) out += `<strong>${inline(strong)}</strong>`;
    else if (emphasis !== undefined) out += `<em>${inline(emphasis)}</em>`;
    else if (strike !== undefined) out += `<del>${inline(strike)}</del>`;
  }
  return out + escapeHtml(text.slice(last));
}

function paragraph(text: string): string {
  return text.split(/ {2,}\n/).map(part => inline(part.replace(/\n/g, ' ').trim())).join('<br>');
}

const LIST_ITEM = /^(-|\d+\.)\s+(.*)$/;
const TABLE_SEPARATOR = /^:?-{3,}:?$/;

function startsBlock(line: string): boolean {
  return /^(?:#{1,6}\s|>|\||```|-{3,}\s*$)/.test(line) || LIST_ITEM.test(line);
}

function tableCells(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map(cell => cell.trim());
}

function table(lines: string[]): string {
  const rows = lines.map(tableCells);
  const separated = rows.length > 1 && rows[1]!.every(cell => TABLE_SEPARATOR.test(cell));
  const head = separated && rows[0]!.some(Boolean) ? rows[0]! : null;
  const body = separated ? rows.slice(2) : rows;
  const row = (cells: string[], tag: 'th' | 'td') => `<tr>${cells.map(cell => `<${tag}>${inline(cell)}</${tag}>`).join('')}</tr>`;
  return `<table>${head ? `<thead>${row(head, 'th')}</thead>` : ''}${body.length ? `<tbody>${body.map(cells => row(cells, 'td')).join('')}</tbody>` : ''}</table>`;
}

function blocks(lines: string[]): string[] {
  const out: string[] = [];
  let index = 0;
  const take = (accept: (line: string) => boolean) => {
    const taken: string[] = [];
    while (index < lines.length && accept(lines[index]!)) taken.push(lines[index++]!);
    return taken;
  };
  while (index < lines.length) {
    const line = lines[index]!;
    if (!line.trim()) { index++; continue; }
    if (line.startsWith('```')) {
      index++;
      const code = take(next => !/^```\s*$/.test(next));
      index++;
      out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      out.push(`<h${level}>${inline(heading[2]!.trim())}</h${level}>`);
      index++;
      continue;
    }
    if (/^-{3,}\s*$/.test(line)) { out.push('<hr>'); index++; continue; }
    if (line.startsWith('>')) {
      const quoted = take(next => next.startsWith('>')).map(next => next.replace(/^> ?/, ''));
      out.push(`<blockquote>${blocks(quoted).join('')}</blockquote>`);
      continue;
    }
    if (line.startsWith('|')) {
      out.push(table(take(next => next.startsWith('|'))));
      continue;
    }
    const marker = LIST_ITEM.exec(line);
    if (marker) {
      const ordered = marker[1] !== '-';
      const items: string[][] = [];
      while (index < lines.length) {
        const next = lines[index]!;
        const item = LIST_ITEM.exec(next);
        if (item && (item[1] !== '-') === ordered) items.push([item[2]!]);
        // Continuation lines of an item are indented by three spaces.
        else if (items.length && next.startsWith('   ')) items.at(-1)!.push(next.slice(3));
        else if (!next.trim()) {
          // A blank line ends the list unless the list goes on after it.
          let ahead = index;
          while (ahead < lines.length && !lines[ahead]!.trim()) ahead++;
          const following = LIST_ITEM.exec(lines[ahead] ?? '');
          if (!following || (following[1] !== '-') !== ordered) break;
          index = ahead;
          continue;
        } else break;
        index++;
      }
      const tag = ordered ? 'ol' : 'ul';
      const start = ordered ? Number(marker[1]!.slice(0, -1)) : 1;
      const rendered = items.map(item => {
        const parts = blocks(item);
        // A list item's leading paragraph is its text.
        if (parts[0]?.startsWith('<p>')) parts[0] = parts[0].slice(3, -4);
        return `<li>${parts.join('')}</li>`;
      });
      out.push(`<${tag}${ordered && start !== 1 ? ` start="${start}"` : ''}>${rendered.join('')}</${tag}>`);
      continue;
    }
    const text = [line];
    index++;
    text.push(...take(next => Boolean(next.trim()) && !startsBlock(next)));
    out.push(`<p>${paragraph(text.join('\n'))}</p>`);
  }
  return out;
}

/** Escaped, semantic HTML for a published Page's Markdown rendition (or a part of it). */
export function publishedMarkdownToHtml(markdown: string): string {
  return blocks(markdown.replace(/\r\n?/g, '\n').split('\n')).join('\n');
}
