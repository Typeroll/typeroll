"""A saved page of the old site, for the agent that moves it.

  page_source.py PATH                  pictures, texts in order, links and videos
  page_source.py PATH "SELECTOR"       one part exactly: its text and clean HTML

The selector of a text is printed after it. It can be used in a page file
({"copy": "SELECTOR"}), so that long text is copied and never typed again.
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
VOID = {'br', 'hr', 'img', 'source', 'wbr', 'input'}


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
        raise migration.StepError('The saved pages could not be opened. Install Playwright (scripts/README.md) and run again')
    return {url: found.get(page_key(url), {}) for url in wanted}


def url_of(path):
    row = next((row for row in (migration.result('inventory') or {}).get('urls', []) if row['path'] == path and row.get('read')), None)
    if not row:
        raise migration.StepError(f'{path} is not a page of the inventory')
    return row['url']


def pictures(full):
    folder = migration.private() / 'screens'
    return [str((folder / name).relative_to(migration.root())) for name in full.get('screens') or [] if (folder / name).is_file()]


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
    lines = [line(item) for item in full['outline']]
    return {'path': path, 'url': full['url'], 'look_at': pictures(full), 'title': full['title'], 'description': full['description'], 'share_image': full['share_image'],
            'published': full['published'], 'noindex': full['noindex'], 'videos': full['videos'], 'shows': lines}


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
    print(json.dumps({'text': found['text'], 'html': text, 'also_holds': other, 'image': found['image'], 'alt': found['alt'], 'link': found['link']}, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except migration.StepError as error:
        raise SystemExit(str(error))
