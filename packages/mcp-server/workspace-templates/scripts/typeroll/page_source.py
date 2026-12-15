"""A saved page of the old site, for the agent that moves it.

  page_source.py PATH                  pictures, texts in order, links and videos
  page_source.py PATH "SELECTOR"       one part exactly: its text and clean HTML

The selector of a text is printed after it. It can be used in a page file
({"copy": "SELECTOR"}), so that long text is copied and never typed again.

Empty lines of the old page (line breaks at the end of a text, empty paragraphs)
are listed under empty_lines and marked under the text they follow. A copy does
not always carry them (in_copy), and typed text never does: give the block that
space with its style instead (space_after), so the page keeps its spacing.
"""
import argparse
import html
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import subprocess
import migration
from inventory import page_key, seen

KEEP = {'p', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'strong', 'em', 'a', 'br', 'hr', 'sup', 'sub', 'u', 's',
        'code', 'pre', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption'}
RENAME = {'b': 'strong', 'i': 'em', 'h1': 'h2', 'del': 's', 'strike': 's'}
# Says nothing about the text; its content is kept.
WRAPPERS = {'div', 'section', 'article', 'span', 'main', 'font', 'center', 'small', 'mark', 'time', 'abbr', 'cite', 'q'}
# Have no end tag.
VOID = {'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'}


# A line break run ends at these; inline tags (a, span, strong) do not end it.
BLOCKS = {'address', 'article', 'aside', 'blockquote', 'body', 'caption', 'dd', 'details', 'dialog', 'div', 'dl', 'dt', 'fieldset',
          'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'li', 'main', 'nav',
          'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul'}
# Fill a line as text does.
OBJECTS = {'audio', 'button', 'canvas', 'embed', 'iframe', 'img', 'input', 'object', 'picture', 'select', 'svg', 'textarea', 'video'}
UNSEEN = {'script', 'style', 'noscript', 'template'}


def tail(text, count=12):
    """The last words of a text, enough to find it again."""
    words = text.split()
    return ('… ' if len(words) > count else '') + ' '.join(words[-count:])


class EmptyLines(HTMLParser):
    """Empty lines a visitor sees in running text, read from the HTML alone.

    In a block, 'Text<br><br>' shows one empty line under the text (the last
    <br> only ends the line), and '<p><br></p>' or '<p>&nbsp;</p>' is a whole
    empty line. Parts the reader marked hidden or as header/footer are skipped.
    The site's CSS can still hide or add space, so the result is a lead to check.
    """

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.found, self.skip, self.last = [], 0, ''
        self.start(None)

    def start(self, opened):
        # The run of inline content since the last block edge.
        self.words, self.filled, self.breaks, self.blank, self.opened = '', False, 0, False, opened

    def edge(self, tag=None, closing=False):
        if self.filled:
            lines = self.breaks - 1 + self.blank if self.breaks else 0
            if lines > 0:
                self.found.append({'after': tail(self.words) or 'a picture or another element', 'lines': lines, 'how': 'line breaks at the end of the text'})
            if self.words.strip():
                self.last = tail(self.words)
        elif self.breaks or self.blank:
            how = f'an empty <{tag}>' if closing and tag == self.opened else 'line breaks between the parts'
            self.found.append({'after': self.last, 'lines': self.breaks + self.blank, 'how': how})
        self.start(None if closing else tag)

    def handle_starttag(self, tag, attrs):
        names = {name for name, _ in attrs}
        if self.skip or tag in UNSEEN or names & {'data-tr-hidden', 'data-tr-chrome'}:
            self.skip += tag not in VOID
        elif tag in BLOCKS:
            self.edge(tag)
        elif tag == 'br':
            self.breaks += 1
            self.blank = False
            self.words += ' '
        elif tag in OBJECTS:
            self.filled, self.breaks, self.blank = True, 0, False

    def handle_endtag(self, tag):
        if self.skip:
            self.skip -= tag not in VOID
        elif tag in BLOCKS:
            self.edge(tag, closing=True)

    def handle_data(self, value):
        if self.skip:
            return
        if value.strip(' \t\r\n\f\xa0'):
            self.words += value
            self.filled, self.breaks, self.blank = True, 0, False
        elif '\xa0' in value:
            # A no-break space is kept, so its line is seen even without words.
            self.blank = True

    def close(self):
        super().close()
        self.edge()


def empty_lines(value):
    """[{after: text before the empty lines, lines: count, how}] in document order."""
    parser = EmptyLines()
    parser.feed(value)
    parser.close()
    return parser.found


class Clean(HTMLParser):
    """Running text without classes and scripts. Anything else is named and refused, never dropped."""

    def __init__(self, link):
        super().__init__(convert_charrefs=True)
        self.link, self.out, self.other, self.hidden = link, [], set(), 0

    def handle_starttag(self, tag, attrs):
        data = {key: value or '' for key, value in attrs}
        if self.hidden or 'data-tr-hidden' in data:
            self.hidden += tag not in VOID
            return
        tag = RENAME.get(tag, tag)
        if 'data-tr-bg' in data or 'data-tr-video' in data:
            self.other.add('a background picture' if 'data-tr-bg' in data else 'a video')
        if tag in KEEP:
            extra = ''
            if tag == 'a' and data.get('href'):
                extra = f' href="{html.escape(self.link(data["href"]), quote=True)}"' + (' target="_blank" rel="noopener"' if data.get('target') == '_blank' else '')
            if tag in ('td', 'th'):
                extra = ''.join(f' {key}="{int(data[key])}"' for key in ('colspan', 'rowspan') if data.get(key, '').isdigit())
            self.out.append(f'<{tag}{extra}>')
        elif tag == 'wbr':
            return
        elif tag not in WRAPPERS:
            self.other.add(f'<{tag}>')
        elif tag != 'span':
            self.out.append(' ')

    def handle_endtag(self, tag):
        if self.hidden:
            self.hidden -= tag not in VOID
            return
        tag = RENAME.get(tag, tag)
        if tag in KEEP and tag not in VOID:
            self.out.append(f'</{tag}>')

    def handle_data(self, text):
        if not self.hidden:
            self.out.append(html.escape(re.sub(r'[ \t\r\n]+', ' ', text), quote=False))


def clean(source, link=lambda url: url):
    """(html, what is in it besides running text)"""
    parser = Clean(link)
    parser.feed(source)
    parser.close()
    text = re.sub(r'<p>(?:\s|\xa0|<br>)*</p>', '', re.sub(r' {2,}', ' ', ''.join(parser.out))).strip()
    if text and not re.match(r'<(?:p|h[2-6]|ul|ol|blockquote|pre|table|hr)\b', text):
        text = f'<p>{text}</p>'
    return text, sorted(parser.other)


def parts(wanted):
    """{url: {selector: part}} for {url: selectors}."""
    work = [{'key': page_key(url), 'parts': sorted(selectors)} for url, selectors in wanted.items() if selectors]
    if not work:
        return {}
    plan, answer = migration.private() / 'part-plan.json', migration.private() / 'parts.json'
    answer.unlink(missing_ok=True)
    migration.write_json(plan, {'folder': str(migration.private() / 'pages'), 'result': str(answer), 'pages': work})
    run = subprocess.run(['node', str(Path(__file__).with_name('page_part.cjs')), str(plan)], check=False)
    found = migration.read_json(answer)
    if run.returncode or found is None:
        raise migration.StepError('The saved pages could not be opened in a browser, and nothing was written. Install Playwright, and Google Chrome or its Chromium (scripts/README.md); node scripts/typeroll/browser.cjs --check tests it')
    return {url: found.get(page_key(url), {}) for url in wanted}


def url_of(path):
    row = next((row for row in (migration.result('inventory') or {}).get('urls', []) if row['path'] == path and row.get('read')), None)
    if not row:
        raise migration.StepError(f'{path} is not a page of the inventory')
    return row['url']


def pictures(full):
    folder = migration.private() / 'screens'
    return [str((folder / name).relative_to(migration.root())) for name in full.get('screens') or [] if (folder / name).is_file()]


def spacing(outline, source):
    """Empty lines of the saved page, each with the selector of the outline item it follows, if it can be found."""
    found, start = [], 0
    for entry in empty_lines(source):
        wanted, at = entry['after'].removeprefix('… ').casefold(), ''
        for index in range(start, len(outline) if wanted else 0):
            if ' '.join((outline[index].get('text') or '').split()).casefold().endswith(wanted):
                at, start = outline[index]['at'], index
                break
        found.append({'at': at, **entry})
    return found


def unseen_in(text, source):
    """The empty lines of source that the clean copy text no longer has."""
    kept = [(entry['after'], entry['lines']) for entry in empty_lines(text)]
    found = []
    for entry in empty_lines(source):
        held = (entry['after'], entry['lines']) in kept
        if held:
            kept.remove((entry['after'], entry['lines']))
        found.append({**entry, 'in_copy': held})
    return found


def describe(path):
    full = seen(url_of(path))
    def field(entry):
        if isinstance(entry, str):  # pages read by an older version
            return entry
        return f"{entry.get('label') or entry['name']} ({entry['type']}{', required' if entry.get('required') else ''}" + \
            (f": {' | '.join(entry['choices'])}" if entry.get('choices') else '') + ')'

    def line(item):
        shown = item.get('text') or item.get('alt') or item.get('src') or '; '.join(field(entry) for entry in item.get('fields') or [])
        if item['kind'] == 'image' and item.get('alt'):
            shown += f" ({item['src']})"
        extra = (f" -> {item['href']}" if item.get('href') else '') + (f"; choices: {' | '.join(item['choices'])}" if item.get('choices') else '')
        links = ''.join(f"\n    {link}" for link in item.get('links') or [])
        return f"{item['kind']}: {shown}{extra}   [{item['at']}]{links}"
    gaps = spacing(full['outline'], full.get('html') or '')
    lines = []
    for item in full['outline']:
        shown = line(item)
        for gap in gaps:
            if gap['at'] and gap['at'] == item['at']:
                count = f"{gap['lines']} empty line{'s' if gap['lines'] > 1 else ''}"
                keep = 'an HTML copy of all of it keeps them, otherwise' if gap['how'].startswith('line breaks at the end') else ''
                shown += f"\n    + {count} under it on the old page ({gap['how']}): {keep or 'a copy drops it, so'} give the block that space after it"
        lines.append(shown)
    return {'path': path, 'url': full['url'], 'look_at': pictures(full), 'title': full['title'], 'description': full['description'], 'share_image': full['share_image'],
            'published': full['published'], 'noindex': full['noindex'], 'videos': full['videos'], 'shows': lines,
            **({'empty_lines': gaps} if gaps else {}),
            # A long page is pictured in parts, or only its top; its text under `shows` is complete.
            **({'pictures_cut': full['screen_problems']} if full.get('screen_problems') else {})}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('path')
    parser.add_argument('selector', nargs='?')
    args = parser.parse_args()
    if not args.selector:
        print(json.dumps(describe(args.path), ensure_ascii=False, indent=2))
        return 0
    url = url_of(args.path)
    found = parts({url: {args.selector}})[url][args.selector]
    if found.get('error'):
        raise migration.StepError(f'The selector {found["error"]}')
    text, other = clean(found['html'])
    gaps = unseen_in(text, found['html'])
    print(json.dumps({'text': found['text'], 'html': text, 'also_holds': other, 'image': found['image'], 'alt': found['alt'], 'link': found['link'],
                      **({'empty_lines': gaps} if gaps else {})}, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except migration.StepError as error:
        raise SystemExit(str(error))
