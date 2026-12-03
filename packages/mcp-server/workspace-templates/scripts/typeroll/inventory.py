"""Step 1: list everything on the old site. Reads public pages only.

Saves qa/migration/inventory.json (addresses, types, fields, media, forms and
videos) and the fetched pages under sources/private/migration/. Run it again to
continue: pages already saved are not fetched twice (--refresh fetches again).
"""
import argparse
import hashlib
from html.parser import HTMLParser
import json
import re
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
VIDEO = re.compile(r'(?:youtube(?:-nocookie)?\.com|youtu\.be|vimeo\.com)', re.I)
FILE = re.compile(r'\.(?:jpe?g|png|gif|webp|avif|svg|pdf|mp4|webm|mp3|zip|docx?|xlsx?|pptx?)$', re.I)


class Page(HTMLParser):
    """Links, media, forms and videos of one page."""

    def __init__(self, base):
        super().__init__(convert_charrefs=True)
        self.base, self.links, self.media, self.videos = base, set(), set(), set()
        self.forms, self.h1, self.title, self._title = 0, 0, '', False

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
        if tag == 'iframe' and VIDEO.search(data.get('src') or data.get('data-src') or ''):
            self.videos.add(urllib.parse.urljoin(self.base, data.get('src') or data.get('data-src')))
        if tag in ('video', 'source') and re.search(r'\.(mp4|webm)(\?|$)', data.get('src') or '', re.I):
            self.videos.add(urllib.parse.urljoin(self.base, data['src']))
        if tag == 'form' and 'search' not in (data.get('role') or '') + (data.get('class') or ''):
            self.forms += 1
        self.h1 += tag == 'h1'
        self._title = tag == 'title' and not self.title

    def handle_endtag(self, tag):
        if tag == 'title':
            self._title = False

    def handle_data(self, data):
        if self._title:
            self.title += data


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


def own_records():
    """Records the agent wrote itself, for a source without a REST API."""
    found = {}
    for file in sorted((migration.private() / 'records').glob('*.json')):
        rows = migration.read_json(file)
        if not isinstance(rows, list) or any(not isinstance(row, dict) or 'id' not in row for row in rows):
            raise migration.StepError(f'{file.name} must be a list of records, each with an id')
        if len({row['id'] for row in rows}) != len(rows):
            raise migration.StepError(f'{file.name} has two records with one id')
        found[file.stem] = {'label': file.stem.replace('_', ' ').capitalize(), 'records': rows, 'complete': True}
    return found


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


def builder(html):
    for name, pattern in (('breakdance', r'\bbde-[a-z]'), ('elementor', r'\belementor-(?:element|widget)'), ('divi', r'\bet_pb_'),
                          ('beaver', r'\bfl-(?:row|module)\b'), ('bricks', r'\bbrxe-'), ('oxygen', r'\bct-section\b'), ('wpbakery', r'\bvc_row\b')):
        if re.search(pattern, html):
            return name
    return 'gutenberg' if re.search(r'\bwp-block-', html) else None


def build(base, limit, refresh, get=fetch):
    store = migration.private() / 'html'
    store.mkdir(parents=True, exist_ok=True)
    wp = wordpress(base, get)
    sources_of_types = own_records() if wp is None else wp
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
    for slug, info in sources_of_types.items():
        for record in info['records']:
            if record.get('link'):
                add(record['link'], 'rest')
                owner[normalize(record['link'], base)] = (slug, record['id'])
        types[slug] = {'label': info['label'], 'count': len(info['records']), 'complete': info['complete'], 'fields': record_fields(info['records'])}
        migration.write_json(migration.private() / 'records' / f'{slug}.json', info['records'])
    rows, media, forms, videos, index = [], {}, [], [], 0
    while index < len(queue) and index < limit:
        url = queue[index]
        index += 1
        file = store / f'{page_key(url)}.json'
        saved = None if refresh else migration.read_json(file)
        if saved is None:
            status, location, body = get(url)
            saved = {'url': url, 'status': status, 'location': urllib.parse.urljoin(url, location) if location else None,
                     'html': body.decode('utf8', 'replace') if status == 200 else ''}
            # A failed read is tried again next time instead of being kept.
            if status:
                migration.write_json(file, saved)
        row = {'url': url, 'path': urllib.parse.urlsplit(url).path, 'status': saved['status'], 'found_in': sorted(sources[url])}
        if saved['location']:
            row['redirects_to'] = saved['location']
            add(saved['location'], 'redirect')
        if saved['html']:
            page = Page(url)
            page.feed(saved['html'])
            row.update({'title': page.title.strip(), 'h1': page.h1, 'builder': builder(saved['html'])})
            for link in page.links:
                add(link, 'link')
            for item in page.media:
                media.setdefault(item.split('#')[0], []).append(row['path'])
            if page.forms:
                forms.append({'path': row['path'], 'forms': page.forms})
            if page.videos:
                videos.append({'path': row['path'], 'videos': sorted(page.videos)})
        if url in owner:
            row['type'], row['record'] = owner[url]
        rows.append(row)
    for row in rows:
        row['found_in'] = sorted(sources[row['url']])
    unread = [row['url'] for row in rows if row['status'] == 0 or row['status'] >= 500 or row['status'] in (401, 403, 429)]
    notes = []
    if not sources_of_types:
        notes.append('No public WordPress REST API: write the records yourself (skill typeroll-migrate-other).')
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
