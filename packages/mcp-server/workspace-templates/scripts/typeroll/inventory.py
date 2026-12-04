"""Step 1: list everything on the old site. Reads public pages only.

Finds the addresses, opens every page in a browser and saves what a visitor sees
(read_pages.cjs): pictures at two widths, texts in order, links and media. It does
not judge what a page is; that is the migrating agent's work. Saves
qa/migration/inventory.json and the pages under sources/private/migration/. Run it
again to continue: saved pages are not read twice (--refresh reads again).
"""
import argparse
import hashlib
from html.parser import HTMLParser
import json
import os
import re
import subprocess
from pathlib import Path
import sys
import urllib.parse
import xml.etree.ElementTree as ET
import migration
from check_url_parity import fetch, origin

SKIP_TYPES = {'attachment', 'nav_menu_item', 'wp_block', 'wp_template', 'wp_template_part', 'wp_navigation',
              'wp_global_styles', 'wp_font_family', 'wp_font_face', 'revision'}
VIDEO = re.compile(r'(?:youtube(?:-nocookie)?\.com|youtu\.be|vimeo\.com)', re.I)
FILE = re.compile(r'\.(?:jpe?g|png|gif|webp|avif|svg|pdf|mp4|webm|mp3|zip|docx?|xlsx?|pptx?)$', re.I)


class Page(HTMLParser):
    """Links, media, forms and main headings of one fetched page."""

    def __init__(self, base):
        super().__init__(convert_charrefs=True)
        self.base, self.links, self.media, self.forms, self.h1 = base, set(), set(), 0, 0

    def handle_starttag(self, tag, attrs):
        data = dict(attrs)
        if tag == 'base' and data.get('href'):
            self.base = urllib.parse.urljoin(self.base, data['href'])
        if tag == 'a' and data.get('href'):
            url = urllib.parse.urljoin(self.base, data['href'])
            (self.media if FILE.search(urllib.parse.urlsplit(url).path) else self.links).add(url)
        for value in (data.get('src'), data.get('data-src'), data.get('poster')):
            if value and tag in ('img', 'source', 'video', 'audio') and not value.startswith('data:'):
                self.media.add(urllib.parse.urljoin(self.base, value))
        if tag == 'form' and 'search' not in (data.get('role') or '') + (data.get('class') or ''):
            self.forms += 1
        self.h1 += tag == 'h1'


def page_key(url):
    return hashlib.sha256(url.encode()).hexdigest()[:24]


def normalize(url, base):
    """One spelling per page on the old host; None for other hosts and files."""
    parts = urllib.parse.urlsplit(urllib.parse.urljoin(base, url))
    home = urllib.parse.urlsplit(base)
    strip = lambda host: (host or '').lower().removeprefix('www.')
    if parts.scheme not in ('http', 'https') or strip(parts.hostname) != strip(home.hostname) or FILE.search(parts.path):
        return None
    if re.match(r'^/(wp-admin|wp-login|wp-json|wp-content|xmlrpc|feed)\b', parts.path) or parts.path.rstrip('/').endswith('/feed'):
        return None
    return urllib.parse.urlunsplit((home.scheme, home.netloc, parts.path or '/', '', ''))


def sitemap_urls(base, get):
    queue, seen, found = [base + '/sitemap.xml', base + '/sitemap_index.xml', base + '/wp-sitemap.xml'], set(), set()
    status, _, body = get(base + '/robots.txt')
    if status == 200:
        queue += re.findall(r'(?im)^\s*sitemap:\s*(\S+)', body.decode('utf8', 'replace'))
    while queue and len(seen) < 200:
        url = queue.pop(0)
        if url in seen or not normalize_host(url, base):
            continue
        seen.add(url)
        status, location, body = get(url)
        if status in (301, 302, 307, 308) and location:
            queue.append(urllib.parse.urljoin(url, location))
            continue
        # A document type can define entities; a sitemap has no use for one.
        if status != 200 or b'<!DOCTYPE' in body[:2000] or b'<!ENTITY' in body:
            continue
        try:
            tree = ET.fromstring(body)
        except ET.ParseError:
            continue
        for node in tree:
            loc = next((child.text for child in node if child.tag.endswith('}loc') or child.tag == 'loc'), None)
            if loc:
                (queue.append if node.tag.endswith('sitemap') else found.add)(loc.strip())
    return found


def normalize_host(url, base):
    strip = lambda value: (urllib.parse.urlsplit(value).hostname or '').lower().removeprefix('www.')
    return strip(url) == strip(base)


def wordpress(base, get):
    """Types and records of the public REST API; None when there is no such API."""
    status, _, body = get(base + '/wp-json/wp/v2/types')
    if status != 200:
        return None
    try:
        types = json.loads(body)
    except ValueError:
        return None
    result = {}
    for slug, info in types.items():
        if slug in SKIP_TYPES or not isinstance(info, dict) or not info.get('rest_base'):
            continue
        records, page, complete = [], 1, False
        while page <= 100:
            status, _, body = get(f"{base}/wp-json/wp/v2/{info['rest_base']}?per_page=100&page={page}&_embed=wp:featuredmedia,author")
            if status == 400 and page > 1:
                complete = True
                break
            try:
                rows = json.loads(body) if status == 200 else None
            except ValueError:
                rows = None
            if not isinstance(rows, list):
                break
            records += rows
            if len(rows) < 100:
                complete = True
                break
            page += 1
        result[slug] = {'label': info.get('name') or slug, 'records': records, 'complete': complete}
    return result


def picture_name(url):
    """A file name a person can recognise, and that no other page has."""
    path = re.sub(r'[^a-z0-9]+', '-', urllib.parse.unquote(urllib.parse.urlsplit(url).path).lower()).strip('-')[:60]
    return f'{path or "start"}-{page_key(url)[:6]}'


def render(pages):
    """Read pages in a browser. What could not be read has no file afterwards."""
    plan = migration.private() / 'read-plan.json'
    migration.write_json(plan, {'pages': [{**page, 'name': picture_name(page['url'])} for page in pages],
                                'out': str(migration.private() / 'pages'), 'screens': str(migration.private() / 'screens')})
    subprocess.run(['node', str(Path(__file__).with_name('read_pages.cjs')), str(plan)], check=False)
    os.environ['TYPEROLL_PROFILE_SHOWN'] = '1'


def seen(url):
    return migration.read_json(migration.private() / 'pages' / f'{page_key(url)}.json')


def build(base, limit, refresh, get=fetch, reader=render):
    store = migration.private() / 'html'
    store.mkdir(parents=True, exist_ok=True)
    wp = wordpress(base, get)
    queue, sources = [], {}

    def add(url, source):
        clean = normalize(url, base)
        if clean and clean not in sources:
            queue.append(clean)
        if clean:
            sources.setdefault(clean, set()).add(source)

    add(base + '/', 'start')
    for url in sitemap_urls(base, get):
        add(url, 'sitemap')
    types, owner = {}, {}
    for slug, info in (wp or {}).items():
        for record in info['records']:
            if record.get('link'):
                add(record['link'], 'rest')
                owner[normalize(record['link'], base)] = (slug, record['id'])
        types[slug] = {'label': info['label'], 'count': len(info['records']), 'complete': info['complete']}
        migration.write_json(migration.private() / 'records' / f'{slug}.json', info['records'])
    rows, media, forms, videos, outside, index = [], {}, [], [], {}, 0
    while index < len(queue) and index < limit:
        # Addresses first, then the pages among them; pages can show new addresses.
        batch, waiting = queue[index:limit], []
        index += len(batch)
        for url in batch:
            file = store / f'{page_key(url)}.json'
            saved = None if refresh else migration.read_json(file)
            if saved is None:
                status, location, body = get(url)
                saved = {'url': url, 'status': status, 'location': urllib.parse.urljoin(url, location) if location else None,
                         'page': status == 200 and b'<' in body[:1000]}
                # A failed read is tried again next time instead of being kept.
                if status:
                    migration.write_json(file, saved)
                if len(rows) % 50 == 49:
                    print(f'{len(rows) + 1} addresses asked', file=sys.stderr)
            row = {'url': url, 'path': urllib.parse.urlsplit(url).path, 'status': saved['status'], 'page': saved['page']}
            if saved['location']:
                row['redirects_to'] = saved['location']
                add(saved['location'], 'redirect')
            if url in owner:
                row['source_type'], row['record'] = owner[url]
            rows.append(row)
            if saved['page'] and (refresh or not (migration.private() / 'pages' / f'{page_key(url)}.json').is_file()):
                waiting.append({'url': url, 'key': page_key(url)})
        if waiting:
            reader(waiting)
        for row in rows[-len(batch):]:
            page = seen(row['url']) if row['page'] else None
            row['read'] = page is not None
            for link in page['links'] if page else []:
                if not FILE.search(urllib.parse.urlsplit(link).path):
                    add(link, 'link')
    for row in rows:
        page = seen(row['url']) if row['read'] else None
        if not page:
            continue
        row.update({'title': page['title'].strip(), 'h1': page['h1']})
        for link in page['links']:
            if FILE.search(urllib.parse.urlsplit(link).path):
                media.setdefault(link.split('#')[0], []).append(row['path'])
        for item in page['outline']:
            if item['kind'] in ('image', 'picture') and item.get('src') and not item['src'].startswith('data:'):
                media.setdefault(item['src'].split('#')[0], []).append(row['path'])
        if page['forms']:
            forms.append({'path': row['path'], 'forms': page['forms']})
        found = sorted({link for link in page['videos'] if VIDEO.search(link) or re.search(r'\.(mp4|webm)(\?|$)', link, re.I)})
        if found:
            videos.append({'path': row['path'], 'videos': found})
        for item in page.get('outside') or []:
            # Pictures from another site are grouped per site; a badge in the footer shows once.
            key = (item['kind'], item['host'] if item['kind'] == 'img' else item['src'])
            outside.setdefault(key, {**item, 'used_on': []})['used_on'].append(row['path'])
    for row in rows:
        row['found_in'] = sorted(sources[row['url']])
    unread = [row['url'] for row in rows if row['status'] == 0 or row['status'] >= 500 or row['status'] in (401, 403, 429) or row['page'] and not row['read']]
    notes = []
    notes += [f'The list of {slug} is not complete.' for slug, info in types.items() if not info['complete']]
    if index < len(queue):
        notes.append(f'{len(queue) - index} addresses were not read. Run again with a higher --limit.')
    if unread:
        notes.append(f'{len(unread)} addresses could not be read.')
    ok = index >= len(queue) and not unread and all(info['complete'] for info in types.values())
    migration.save('inventory', ok, source=base, wordpress=wp is not None, urls=sorted(rows, key=lambda row: row['path']), types=types,
                   media=[{'url': url, 'used_on': sorted(set(where))[:5]} for url, where in sorted(media.items())],
                   forms=forms, videos=videos, unread=unread, notes=notes,
                   outside=[{**item, 'pages': len(item['used_on']), 'used_on': sorted(set(item['used_on']))[:5]} for item in sorted(outside.values(), key=lambda item: -len(item['used_on']))])
    return ok, {'urls': len(rows), 'types': {slug: info['count'] for slug, info in types.items()}, 'media': len(media),
                'forms': len(forms), 'videos': len(videos), 'outside': len(outside), 'notes': notes}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('source', type=origin)
    parser.add_argument('--limit', type=int, default=3000)
    parser.add_argument('--refresh', action='store_true')
    args = parser.parse_args()
    ok, summary = build(args.source, args.limit, args.refresh)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0 if ok else 1


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except migration.StepError as error:
        raise SystemExit(str(error))
