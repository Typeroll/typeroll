"""Step 1: list everything on the old site. Reads public pages only.

Finds the addresses, then opens every page in a browser and reads what a visitor
sees (read_pages.cjs), whatever the site is built with. Saves
qa/migration/inventory.json (addresses, kinds, lists, media, forms and videos)
and the pages under sources/private/migration/. Run it again to continue: pages
already saved are not read twice (--refresh reads again).
"""
import argparse
import hashlib
from html.parser import HTMLParser
import json
import re
import subprocess
from pathlib import Path
import urllib.parse
import xml.etree.ElementTree as ET
import migration
from check_url_parity import fetch, origin

SKIP_TYPES = {'attachment', 'nav_menu_item', 'wp_block', 'wp_template', 'wp_template_part', 'wp_navigation',
              'wp_global_styles', 'wp_font_family', 'wp_font_face', 'revision'}
# Fields every WordPress record has; the rest are the site's own.
STANDARD = {'id', 'date', 'date_gmt', 'guid', 'modified', 'modified_gmt', 'slug', 'status', 'type', 'link', 'title',
            'content', 'excerpt', 'author', 'featured_media', 'comment_status', 'ping_status', 'sticky', 'template',
            'format', 'meta', 'categories', 'tags', 'parent', 'menu_order', 'class_list', '_links', '_embedded',
            'yoast_head', 'yoast_head_json', 'acf'}
# Structured data that every page of a site can carry says nothing about its kind.
COMMON = {'WebPage', 'WebSite', 'Organization', 'BreadcrumbList', 'ImageObject', 'SearchAction', 'ListItem', 'CollectionPage', 'LocalBusiness',
          'PostalAddress', 'ContactPoint', 'SiteNavigationElement', 'WPHeader', 'WPFooter', 'ItemList', 'ReadAction', 'EntryPoint'}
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


def field_kind(values):
    """A field type that fits every value seen; text when in doubt."""
    values = [value for value in values if value not in (None, '', [], {}, False)] or values
    if all(isinstance(value, bool) for value in values):
        return 'boolean'
    if all(isinstance(value, (int, float)) and not isinstance(value, bool) for value in values):
        return 'number'
    if all(isinstance(value, list) for value in values):
        return 'array' if any(isinstance(item, dict) for value in values for item in value) else 'list_simple'
    if all(isinstance(value, dict) for value in values):
        return 'image' if all('url' in value and ('sizes' in value or 'mime_type' in value) for value in values) else 'object'
    texts = [str(value) for value in values]
    if all(re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+', text) for text in texts):
        return 'email'
    if all(re.fullmatch(r'\d{4}-?\d{2}-?\d{2}', text) for text in texts):
        return 'date'
    if all(re.fullmatch(r'\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?', text) for text in texts):
        return 'datetime'
    if all(re.fullmatch(r'https?://\S+', text) for text in texts):
        return 'image' if all(re.search(r'\.(jpe?g|png|webp|avif|svg)(\?|$)', text, re.I) for text in texts) else 'url'
    if any(re.search(r'<(p|br|a|ul|ol|strong|em|h\d)\b', text) for text in texts):
        return 'richtext'
    return 'textarea' if any('\n' in text or len(text) > 160 for text in texts) else 'text'


def record_fields(records):
    """The site's own fields with how many records use them."""
    values = {}
    for record in records:
        own = {key: value for key, value in record.items() if key not in STANDARD}
        own.update(record.get('acf') if isinstance(record.get('acf'), dict) else {})
        for key, value in own.items():
            values.setdefault(key, []).append(value)
    filled = lambda value: value not in (None, '', [], {}, False)
    return [{'name': key, 'type': field_kind(seen), 'used_by': sum(map(filled, seen))}
            for key, seen in sorted(values.items()) if any(map(filled, seen))]


def render(pages):
    """Read pages in a browser. What could not be read has no file afterwards."""
    plan = migration.private() / 'read-plan.json'
    migration.write_json(plan, {'pages': pages, 'out': str(migration.private() / 'pages')})
    subprocess.run(['node', str(Path(__file__).with_name('read_pages.cjs')), str(plan)], check=False)


def seen(url):
    return migration.read_json(migration.private() / 'pages' / f'{page_key(url)}.json')


def kinds(data):
    """What the page itself says it is, such as Article or Event."""
    found = []
    for item in data:
        for kind in item['@type'] if isinstance(item['@type'], list) else [item['@type']]:
            if isinstance(kind, str) and kind not in COMMON and kind not in found:
                found.append(kind)
    return found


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
        types[slug] = {'label': info['label'], 'count': len(info['records']), 'complete': info['complete'], 'fields': record_fields(info['records'])}
        migration.write_json(migration.private() / 'records' / f'{slug}.json', info['records'])
    rows, media, forms, videos, index = [], {}, [], [], 0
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
            if not page:
                continue
            row.update({'title': page['title'].strip(), 'h1': page['h1'], 'kinds': kinds(page['data']), 'shape': page['shape'],
                        # The texts in a list may name people; they stay in the private copy.
                        'lists': [{key: item[key] for key in ('selector', 'count', 'parts')} | {'links': sorted(filter(None, (normalize(link, base) for link in item['links'])))} for item in page['repeats']]})
            for link in page['links']:
                if FILE.search(urllib.parse.urlsplit(link).path):
                    media.setdefault(link.split('#')[0], []).append(row['path'])
                else:
                    add(link, 'link')
            for item in page['outline']:
                if item['kind'] in ('image', 'picture') and item.get('src') and not item['src'].startswith('data:'):
                    media.setdefault(item['src'].split('#')[0], []).append(row['path'])
            if page['forms']:
                forms.append({'path': row['path'], 'forms': page['forms']})
            found = sorted({link for link in page['videos'] if VIDEO.search(link) or re.search(r'\.(mp4|webm)(\?|$)', link, re.I)})
            if found:
                videos.append({'path': row['path'], 'videos': found})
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
                   forms=forms, videos=videos, unread=unread, notes=notes)
    return ok, {'urls': len(rows), 'types': {slug: info['count'] for slug, info in types.items()}, 'media': len(media),
                'forms': len(forms), 'videos': len(videos), 'notes': notes}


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
