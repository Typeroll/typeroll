"""Steps 3 and 4: write the pages the agent made, as drafts.

  write_pages.py prototype PATH [PATH ...] [--apply]   the chosen pages
  write_pages.py all [--apply]                         every page file; needs the approved prototype

The agent writes one file per page or record in sources/private/migration/new/:

  {"path": "/about/", "title": "About", "content_type": "page", "template": null,
   "fields": {}, "blocks": [{"type": "core/prose", "data": {"html": {"copy": "#about p"}}}],
   "seo_title": "", "seo_description": "", "og_image": "", "date": ""}

A record without a page of its own has "path": null and an "id". Anywhere in it:
  {"copy": "SELECTOR"}                exact text of the saved page, as clean HTML
  {"copy": "SELECTOR", "as": "text"}  or "image", "alt" or "link"
  {"ref": "/team/kim/"}               the record that is at (or has) this path or id
Files on the old site are copied. Nothing else is done to what the agent wrote:
a part that is not running text is refused, an unknown field is refused. Without
--apply nothing is written. Run it again after an interruption. A page that
somebody changed in the CMS is left alone and reported. It never publishes.

Before writing, every page gets the content check the publication runs: a
linked image without alt text (an Image block with a link, or <a><img></a> in
text) is listed in validation_issues with its page, block and field, together
with what Typeroll reports for the pages it wrote. The pages are written all the
same, but a publication refuses them until each finding is fixed.
"""
import argparse
from html.parser import HTMLParser
import json
import re
import unicodedata
import urllib.parse
import media_fit
import migration
import page_source
import pages as worksheet
import text_pictures
import trlib

PATH = re.compile(r'^/(?:[a-z0-9_-]+(?:/[a-z0-9_-]+)*)?$')
MEDIA = re.compile(r'\.(?:jpe?g|png|gif|webp|avif|svg|pdf|mp4|webm|mp3|zip|docx?|xlsx?|pptx?)$', re.I)
KEYS = {'path', 'id', 'title', 'content_type', 'template', 'fields', 'blocks', 'seo_title', 'seo_description', 'og_image', 'date', 'noindex', 'excerpt', 'slug'}


class Journal:
    """What was written, saved after every batch."""

    def __init__(self):
        self.file = migration.private() / 'journal.json'
        data = migration.read_json(self.file, {})
        config = trlib.workspace()
        self.target = {key: config[key] for key in ('portal', 'organization_id', 'site_id', 'version')}
        if data.get('target') not in (None, self.target):
            raise migration.StepError('sources/private/migration/journal.json belongs to another site or version; move it away first')
        self.pages, self.media = data.get('pages', {}), data.get('media', {})

    def save(self):
        migration.write_json(self.file, {'target': self.target, 'pages': self.pages, 'media': self.media})


def stored(page):
    """The parts of a stored page this import is responsible for."""
    return migration.digest({key: page.get(key) for key in ('title', 'slug', 'path', 'content_type', 'fields', 'blocks', 'excerpt', 'seo_title', 'seo_description')})


def clean_path(path):
    return path.rstrip('/') or '/'


def folder():
    return migration.private() / 'new'


def files():
    """{path or id: page file}. A broken file stops everything: it would be missing without a word."""
    found = {}
    for name in sorted(folder().rglob('*.json')) if folder().is_dir() else []:
        page = migration.read_json(name)
        wrong = [key for key in ('title', 'content_type') if not isinstance(page.get(key), str) or not page[key].strip()] if isinstance(page, dict) else ['not an object']
        wrong += sorted(set(page) - KEYS) if isinstance(page, dict) else []
        if not wrong and not (page.get('path') or page.get('id')):
            wrong = ['path or id']
        if wrong:
            raise migration.StepError(f'{name.name}: check {", ".join(wrong)}')
        key = page.get('path') or page['id']
        if key in found:
            raise migration.StepError(f'Two page files for {key}')
        found[key] = page
    return found


def file_of(path):
    return files().get(path)


def safe_path(path):
    """An address Typeroll takes: lower case, letters without accents, dashes. The old one gets a redirect."""
    text = unicodedata.normalize('NFKD', urllib.parse.unquote(path)).encode('ascii', 'ignore').decode().lower()
    parts = [re.sub(r'[^a-z0-9_-]+', '-', part).strip('-') for part in text.split('/')]
    return clean_path('/' + '/'.join(part for part in parts if part))


def page_id(page):
    if page.get('id'):
        return page['id']
    path = clean_path(page['path'])
    if path == '/':
        return 'home'
    name = re.sub(r'[^a-z0-9]+', '-', path.lower()).strip('-')
    return f"{page['content_type']}-{name}".replace('_', '-')[:100]


VOID = {'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'}


class Fragment(HTMLParser):
    """A small element tree of an HTML fragment, enough to name a link as a browser does."""

    def __init__(self, markup):
        super().__init__(convert_charrefs=True)
        self.root = {'name': None, 'attrs': {}, 'children': []}
        self.open = [self.root]
        self.feed(markup)
        self.close()

    def handle_starttag(self, tag, attrs):
        node = {'name': tag, 'attrs': {key: value or '' for key, value in attrs}, 'children': []}
        self.open[-1]['children'].append(node)
        if tag not in VOID:
            self.open.append(node)

    def handle_startendtag(self, tag, attrs):
        self.open[-1]['children'].append({'name': tag, 'attrs': {key: value or '' for key, value in attrs}, 'children': []})

    def handle_endtag(self, tag):
        for index in range(len(self.open) - 1, 0, -1):
            if self.open[index]['name'] == tag:
                del self.open[index:]
                return

    def handle_data(self, data):
        self.open[-1]['children'].append({'text': data})


def descendants(node):
    for child in node.get('children', []):
        yield child
        yield from descendants(child)


def all_text(node, visible=False):
    if 'text' in node:
        return node['text']
    attrs = node.get('attrs', {})
    if visible and (node.get('name') in ('script', 'style', 'template') or 'hidden' in attrs or attrs.get('aria-hidden') == 'true'):
        return ''
    return ''.join(all_text(child, visible) for child in node.get('children', []))


def unnamed_image_links(markup):
    """Addresses of links that hold an image and have no accessible name, as the publication
    finds them: no aria-label, aria-labelledby text, visible text, image alt or title."""
    every = list(descendants(Fragment(markup).root))
    found = []
    for link in every:
        href = link.get('attrs', {}).get('href') if link.get('name') == 'a' else None
        images = [node for node in descendants(link) if node.get('name') == 'img'] if href else []
        if not images:
            continue
        attrs = link['attrs']
        labelled = ' '.join(all_text(next((node for node in every if node.get('attrs', {}).get('id') == name), {})) for name in attrs.get('aria-labelledby', '').split())
        names = (attrs.get('aria-label', ''), labelled, all_text(link, visible=True), ' '.join(image['attrs'].get('alt', '') for image in images), attrs.get('title', ''))
        if not any(' '.join(name.split()) for name in names):
            found.append(href)
    return found


def content_issues(page, path):
    """What the publication's content check refuses on a page as it is written, in the shape
    Typeroll reports it: linked images without alt text, in Image blocks and in HTML."""
    issues = []

    def add(href, block, field):
        issues.append({'code': 'image_link_unnamed', 'message': f'Image link has no accessible name: {href}', 'page_id': page.get('id'), 'path': path,
                       'block_id': (block or {}).get('id'), 'block_type': (block or {}).get('type'), 'field': field})

    def visit(value, block, field):
        if not value:
            return
        if isinstance(value, str):
            if re.search(r'<a[\s>]', value, re.I) and re.search(r'<img[\s>]', value, re.I):
                for href in unnamed_image_links(value):
                    add(href, block, field)
            return
        if isinstance(value, list):
            for item in value:
                visit(item, block, field)
            return
        if not isinstance(value, dict):
            return
        own = block
        if value is not page and isinstance(value.get('type'), str) and value['type'] and isinstance(value.get('data'), dict):
            own = {'id': value.get('id') if isinstance(value.get('id'), str) and value.get('id') else None, 'type': value['type']}
            if value['type'] == 'core/image' and str(value['data'].get('link') or '').strip() and not str(value['data'].get('alt') or '').strip():
                add(str(value['data']['link']).strip(), own, 'alt')
        for key, item in value.items():
            visit(item, own, key)

    visit(page, None, '')
    return issues


def merge_issues(*lists):
    """One list, without a finding twice: the local check and Typeroll find the same ones."""
    seen, merged = set(), []
    for issue in (issue for items in lists for issue in items):
        key = tuple(issue.get(name) for name in ('code', 'message', 'page_id', 'block_id', 'field'))
        if key not in seen:
            seen.add(key)
            merged.append(issue)
    return merged


def walk(value, change):
    """The same value with every marked part replaced."""
    if isinstance(value, dict):
        if 'copy' in value and set(value) <= {'copy', 'as'} or set(value) == {'ref'}:
            return change(value)
        return {key: walk(item, change) for key, item in value.items()}
    if isinstance(value, list):
        return [walk(item, change) for item in value]
    return change(value) if isinstance(value, str) else value


class Builder:
    def __init__(self, model, inventory, journal, chosen):
        self.model, self.journal, self.source, self.chosen = model, journal, inventory['source'], chosen
        self.urls = {clean_path(row['path']): row['url'] for row in inventory['urls'] if row.get('read')}
        self.entries = {entry['content_type']: entry for entry in model['types']}
        everything = files()
        self.ids = {key: page_id(page) for key, page in everything.items()} | {page_id(page): page_id(page) for page in everything.values()}
        self.ids |= {clean_path(key): value for key, value in self.ids.items() if key.startswith('/')}
        self.wanted, self.renamed, self.media_why = {}, {}, {}
        wanted = {}
        for page in chosen:
            def collect(value, url=self.urls.get(clean_path(page['path'])) if page.get('path') else None):
                if isinstance(value, dict) and 'copy' in value and url:
                    wanted.setdefault(url, set()).add(value['copy'])
                return value
            walk([page.get('fields'), page.get('blocks'), page.get('og_image')], collect)
        self.parts = page_source.parts(wanted)

    def old_host(self, url):
        strip = lambda value: (urllib.parse.urlsplit(value).hostname or '').lower().removeprefix('www.')
        return strip(url) == strip(self.source)

    def file(self, url):
        # A name like photo-300x200.jpg is a resized copy; the original has no size.
        original = re.sub(r'-\d{2,4}x\d{2,4}(?=\.\w{3,4}$)', '', url.split('?')[0])
        self.wanted.setdefault(original, url)
        return self.journal.media.get(original, {}).get('url') or original

    def link(self, href):
        """Links to the old site become paths, so they work on the new one. Its files are copied."""
        url = urllib.parse.urljoin(self.source + '/', href)
        parts = urllib.parse.urlsplit(url)
        if parts.scheme not in ('http', 'https') or not self.old_host(url):
            return href
        if MEDIA.search(parts.path):
            return self.file(url)
        path = parts.path or '/'
        if not PATH.fullmatch(clean_path(path)):
            path = safe_path(path) + ('/' if path.endswith('/') and safe_path(path) != '/' else '')
        return urllib.parse.urlunsplit(('', '', path, parts.query, parts.fragment))

    def page(self, page):
        """(page as create_page takes it, problems)"""
        problems, kind = [], page['content_type']
        path = clean_path(page['path']) if page.get('path') else None
        url = self.urls.get(path) if path else None
        saved = self.parts.get(url, {})

        def change(value):
            if isinstance(value, str):
                return self.link(value) if re.match(r'https?://\S+$', value) else value
            if 'ref' in value:
                target = self.ids.get(value['ref']) or self.ids.get(clean_path(value['ref']))
                if not target:
                    problems.append(f"{value['ref']} is no page file")
                return target
            found = saved.get(value['copy']) or {'error': 'cannot be read: the page has no saved copy'}
            if found.get('error'):
                problems.append(f"copy {value['copy']} {found['error']}")
                return ''
            how = value.get('as', 'html')
            if how == 'html':
                text, other = page_source.clean(found['html'], self.link)
                if other:
                    problems.append(f"copy {value['copy']} holds {', '.join(other)}: choose a smaller part, and make the rest as blocks")
                return text
            if how not in ('text', 'image', 'alt', 'link'):
                problems.append(f'unknown way to copy: {how}')
                return ''
            # An empty alt marks a decorative picture; it is copied as it is.
            if not found[how] and how != 'alt':
                problems.append(f"copy {value['copy']} has no {how}")
                return ''
            return found[how] if how in ('text', 'alt') else self.link(urllib.parse.urljoin(self.source + '/', found[how]))

        # Text the agent wrote can hold addresses too.
        in_html = lambda value: re.sub(r'((?:href|src)=")([^"]+)"', lambda match: f'{match[1]}{self.link(match[2])}"', value) if isinstance(value, str) and '<' in value else value
        entry = self.entries.get(kind)
        if entry is None and kind != 'page':
            problems.append(f'{kind} is not a content type of the model')
            entry = {}
        entry = entry or {}
        allowed = {field['name'] for field in entry.get('fields') or []}
        for name in sorted(set(page.get('fields') or {}) - allowed):
            problems.append(f'{kind} has no field {name}')
        result = {'id': page_id(page), 'title': page['title'], 'content_type': kind, 'content_mode': 'blocks',
                  'blocks': walk(walk(page.get('blocks') or [], change), in_html), 'fields': walk(walk(page.get('fields') or {}, change), in_html),
                  'status': 'draft', 'write_mode': 'import'}
        if path is None or not entry.get('own_pages', True):
            result.update(slug=page.get('slug') or result['id'], own_page=False)
        else:
            if not PATH.fullmatch(path):
                # Mechanical, like a browser would: the old address redirects to this one.
                self.renamed[page['path']] = safe_path(path) + ('/' if page['path'].endswith('/') else '')
                path = safe_path(path)
            if path == '/' and page['path'] not in ('/', ''):
                problems.append(f"the address {page['path']} has no letters Typeroll can use; give the page file another path")
            result['slug'] = '' if path == '/' else path.rsplit('/', 1)[1]
            expected = clean_path((entry.get('route_template') or '/{slug}').replace('{slug}', result['slug']))
            if path != expected:
                result['path'] = path
        template = page.get('template') or (self.model['pages'].get(page.get('path')) or {}).get('template') or entry.get('template')
        if template:
            result['template'] = template
        for key in ('seo_title', 'seo_description', 'excerpt'):
            if page.get(key):
                result[key] = page[key]
        if page.get('seo_title'):
            result['append_seo_suffix'] = False
        if page.get('og_image'):
            result['og_image'] = walk(page['og_image'], change)
        answer = (self.model['pages'].get(page.get('path')) or {}).get('type')
        if path and url and answer != kind:
            problems.append(f'the note says {answer}, the page file says {kind}')
        return result, problems


def field_names(found, cache):
    """The fields a block has right now, read from the CMS."""
    if found not in cache:
        try:
            definition = trlib.call('read_block_type', {'type_id': found})
        except RuntimeError as error:
            raise migration.StepError(f'The block {found} could not be read: {error}') from None
        definition = definition.get('block_type', definition)
        cache[found] = {field['name'] for field in definition.get('schema') or []}
    return cache[found]


def unknown_fields(blocks, cache):
    problems = []
    for block in trlib.walk(blocks):
        extra = set(block.get('data') or {}) - field_names(block['type'], cache)
        if extra:
            problems.append(f"{block['type']} has no field {', '.join(sorted(extra))}")
    return problems


def bare_host(value):
    """The host of an address or a domain name, without www and a closing dot."""
    host = urllib.parse.urlsplit(value if '//' in value else '//' + value).hostname or ''
    return host.rstrip('.').removeprefix('www.')


def own_hosts(inventory):
    """The addresses that are this website: the old site's, and the domains and addresses
    the Typeroll site has. Scheme and www do not matter."""
    hosts = {bare_host(inventory['source'])}
    try:
        site = trlib.call('get_site')
    except RuntimeError:
        site = {}
    site = site.get('site', site) if isinstance(site, dict) else {}
    urls = site.get('urls') if isinstance(site.get('urls'), dict) else {}
    for value in (site.get('domain'), site.get('domain_alias'), *urls.values()):
        if isinstance(value, str) and value.strip():
            hosts.add(bare_host(value.strip()))
    return hosts - {''}


def own_redirects(inventory, model, hosts=None):
    """The old site's own redirects, aimed at where their target lives now. A redirect to
    the site's own address, with or without https and www, stays on the site."""
    hosts = hosts or {bare_host(inventory['source'])}
    found = []
    for row in inventory['urls']:
        target = row.get('redirects_to')
        if row.get('status') not in (301, 302, 307, 308) or not target or not row.get('path'):
            continue
        parts = urllib.parse.urlsplit(target)
        if parts.hostname and bare_host(target) not in hosts:
            found.append({'from': row['path'], 'to': target})
            continue
        # The target as the new site spells it, so the visitor gets one hop, not two.
        key = next((key for key in (parts.path, parts.path.rstrip('/') + '/') if key in model['pages']), None)
        to = (model['pages'][key].get('to') if key else None) or key or parts.path or '/'
        if clean_path(to) != clean_path(row['path']):
            found.append({'from': row['path'], 'to': to})
    return found


def empty_fields(model, pages):
    """Fields of the model that no page file fills: content that was missed, or a field nobody needs."""
    filled = {}
    for page in pages:
        filled.setdefault(page['content_type'], set()).update(name for name, value in (page.get('fields') or {}).items() if value not in (None, '', [], {}))
    return {entry['content_type']: names for entry in model['types'] if entry['content_type'] in filled
            for names in [[field['name'] for field in entry.get('fields') or [] if field['name'] not in filled[entry['content_type']]]] if names}


def make_redirects(rows, apply):
    """Check every redirect, and with apply create them. Typeroll serves both slash forms itself.
    Returns the problem per old address; nothing is written while one rule has a problem."""
    rules = [{'from_path': row['from'], 'to_path': row['to'], 'status_code': 301} for row in rows if row['to']]
    batches = [rules[start:start + 1000] for start in range(0, len(rules), 1000)]
    problems = {}
    for batch in batches:
        answer = trlib.call('upsert_redirects', {'redirects': batch, 'dry_run': True})
        problems.update({row['from_path']: row.get('error') or 'refused' for row in answer.get('results') or [] if not row.get('ok')})
    if apply and not problems:
        for batch in batches:
            trlib.call('upsert_redirects', {'redirects': batch})
    return problems


def differences(entry, have):
    """How an existing content type differs from the model in what decides its pages: the
    address, the template and the order. Fields are compared on their own."""
    found = []
    route = lambda value: (value or '').rstrip('/')
    if route(entry.get('route_template')) != route(have.get('route_template')):
        found.append(f"route_template is {have.get('route_template') or 'empty'!r}, the model says {entry.get('route_template') or 'empty'!r}")
    if entry.get('template') and entry['template'] != have.get('template'):
        found.append(f"template is {have.get('template') or 'none'!r}, the model says {entry['template']!r}")
    for key in ('sort_field', 'sort_dir'):
        if entry.get(key) and entry[key] != have.get(key):
            found.append(f"{key} is {have.get(key) or 'not set'!r}, the model says {entry[key]!r}")
    return found


def ensure_types(model, apply):
    """Create the content types of the model that do not exist. Never change one: an existing
    type that differs stops everything, with a question for the owner. Nothing is made while
    one type has a problem."""
    answer = trlib.call('list_content_types')
    rows = answer if isinstance(answer, list) else answer.get('content_types') or []
    existing = {row['name']: row for row in rows}
    answer = trlib.call('list_page_templates')
    rows = answer if isinstance(answer, list) else answer.get('templates') or answer.get('page_templates') or []
    templates = {row['id'] for row in rows}
    problems, made, create = [], [], []
    wanted = {page['template'] for page in model['pages'].values() if page['template']}
    problems += [f'The template {name} does not exist. Create it, or change the note of its pages' for name in sorted(wanted - templates)]
    # Every approved type is made, also one that has no pages yet: its list and its first record need it.
    for entry in model['types']:
        name = entry['content_type']
        # Every key the agent set goes along, list fields with their own fields too; Typeroll checks them.
        fields = [{key: value for key, value in field.items() if key not in ('why', 'note') and value not in (None, '', [])} for field in entry.get('fields') or []]
        # A migration writes as an import; fields refuse imports unless they name it.
        fields = [{**field, 'writable_by': field.get('writable_by') or ['portal', 'agent', 'import']} for field in fields]
        if entry.get('template') and entry['template'] not in templates:
            problems.append(f"The template {entry['template']} of {name} does not exist. Create it, or set template to null in the model")
        if name in existing:
            have = {field['name']: field['type'] for field in existing[name].get('fields') or []}
            wrong = [field['name'] for field in fields if have.get(field['name']) != field['type']]
            if wrong:
                problems.append(f"{name} exists without these fields, or with another type: {', '.join(wrong)}")
            # A type made earlier, for example for a first draft of the site, may have other addresses or another template.
            other = differences(entry, existing[name])
            if other:
                problems.append(f"{name} exists, but its {'; '.join(other)}. Ask the owner which is right, then change the model or the type")
        else:
            made.append(name)
            create.append({'name': name, 'label_singular': entry['label_singular'], 'label_plural': entry['label_plural'],
                           'fields': fields, 'route_template': entry.get('route_template') or '',
                           **({'template': entry['template']} if entry.get('template') else {}),
                           **{key: entry[key] for key in ('sort_field', 'sort_dir') if entry.get(key)}})
    if apply and not problems:
        for item in create:
            trlib.call('create_content_type', item)
    return problems, made


def copy_media(builder, urls):
    """Copy files in batches. One that is still being copied counts as not ready."""
    failed, pending = [], []
    journal = builder.journal

    def by_hand(key, candidates, last=True):
        """The library refused the address. Copy the file from here: a shorter name, and smaller when it is too large."""
        for candidate in candidates:
            try:
                copied = media_fit.copy(candidate)
                journal.media[key] = {'media_id': copied['media_id'], 'url': copied['url']}
                return True
            except Exception as error:  # noqa: BLE001 - the reason goes to the agent
                builder.media_why[candidate] = ' '.join(str(error).split())[:300]
        if last:
            failed.append(candidates[-1])
        return False
    urls = [url for url in sorted(urls) if journal.media.get(url, {}).get('url') is None]
    for start in range(0, len(urls), 50):
        batch = urls[start:start + 50]
        waiting = [url for url in batch if journal.media.get(url, {}).get('media_id')]
        for url in waiting:
            answer = trlib.call('read_media', {'media_id': journal.media[url]['media_id']})
            state, address = (answer.get('import') or {}).get('state'), (answer.get('media') or {}).get('cdn_url')
            if state == 'complete' and address:
                journal.media[url]['url'] = address
            elif state == 'failed':
                del journal.media[url]
                by_hand(url, [url])
            else:
                pending.append(url)
        fresh = [url for url in batch if url not in waiting]
        if fresh:
            answer = trlib.call('upload_media_batch_from_urls', {'items': [{'source_url': url} for url in fresh]})
            for url, row in zip(fresh, answer['results']):
                if row.get('ok') and row.get('cdn_url'):
                    journal.media[url] = {'media_id': row['media_id'], 'url': row['cdn_url']}
                elif row.get('ok') and row.get('media_id'):
                    journal.media[url] = {'media_id': row['media_id'], 'url': None}
                    pending.append(url)
                else:
                    # The original made to fit is better than the smaller copy the page showed.
                    shown = builder.wanted.get(url)
                    if by_hand(url, [url], last=shown in (None, url)):
                        continue
                    again = trlib.call('upload_media_batch_from_urls', {'items': [{'source_url': shown}]})['results'][0]
                    if again.get('ok') and again.get('cdn_url'):
                        journal.media[url] = {'media_id': again['media_id'], 'url': again['cdn_url']}
                    else:
                        by_hand(url, [shown])
        journal.save()
    return failed, pending


def late(record):
    """What can be set only on a page that exists."""
    return {**({'date_published': record['date']} if record.get('date') else {}), **({'noindex': True} if record.get('noindex') else {})}


def write(rows, journal, apply):
    """Create or update. Returns ids per outcome."""
    outcome = {'created': [], 'updated': [], 'unchanged': [], 'changed_in_cms': [], 'taken': [], 'failed': []}
    why, reported = {}, []
    current = {}
    ids = [page['id'] for page, _ in rows]
    for start in range(0, len(ids), 200):
        current.update(trlib.call('batch_read_pages', {'page_ids': ids[start:start + 200]})['pages_by_id'])
    updates, dates = [], []
    for page, record in rows:
        wanted, have, known = migration.digest(page), current.get(page['id']), journal.pages.get(page['id'])
        if have and not known:
            # Same id, not from this import: never replaced.
            outcome['taken'].append(page['id'])
        elif have and known.get('stored') not in (None, stored(have)):
            outcome['changed_in_cms'].append(page['id'])
        elif have and known.get('wanted') == wanted:
            outcome['unchanged'].append(page['id'])
            if late(record) and not known.get('dated'):
                dates.append((page['id'], late(record)))
        elif have:
            updates.append((page, record, wanted))
        else:
            outcome['created'].append(page['id'])
            if apply:
                # Written down first: after a lost answer the next run still knows the page as ours.
                journal.pages[page['id']] = {'wanted': wanted, 'stored': None}
                journal.save()
                try:
                    answer = trlib.call('create_page', page)
                    reported += (answer or {}).get('validation_issues') or []
                except RuntimeError as error:
                    outcome['created'].pop()
                    outcome['failed'].append(page['id'])
                    why[page['id']] = str(error)
                    continue
                dates.append((page['id'], late(record)))
    for start in range(0, len(updates), 200):
        batch = updates[start:start + 200]
        outcome['updated'] += [page['id'] for page, _, _ in batch]
        if apply:
            skip = ('id', 'status', 'content_mode', 'write_mode', 'content_type')
            answer = trlib.call('batch_update_pages', {'updates': [
                {'page_id': page['id'], 'patch': {key: value for key, value in page.items() if key not in skip}, 'save': True, 'write_mode': 'import'} for page, _, _ in batch]})
            good = {row['page_id'] for row in answer['results'] if row.get('ok')}
            reported += [issue for row in answer['results'] for issue in row.get('validation_issues') or []]
            errors = {row['page_id']: row.get('error') for row in answer['results'] if not row.get('ok')}
            for page, _, wanted in batch:
                if page['id'] in good:
                    journal.pages[page['id']].update(wanted=wanted, stored=None)
                else:
                    outcome['updated'].remove(page['id'])
                    outcome['failed'].append(page['id'])
                    why[page['id']] = str(errors.get(page['id']) or 'no answer for this page')
            journal.save()
    if apply:
        dates = [(name, date) for name, date in dates if date]
        for start in range(0, len(dates), 200):
            answer = trlib.call('batch_update_pages', {'updates': [{'page_id': name, 'patch': date, 'save': True} for name, date in dates[start:start + 200]]})
            for row in answer['results']:
                if row.get('ok'):
                    journal.pages[row['page_id']]['dated'] = True
        # Read back what the CMS stored; that is what a later run compares with.
        fresh = [name for name, row in journal.pages.items() if row.get('stored') is None]
        for start in range(0, len(fresh), 200):
            found = trlib.call('batch_read_pages', {'page_ids': fresh[start:start + 200]})['pages_by_id']
            for name, page in found.items():
                journal.pages[name]['stored'] = stored(page)
        journal.save()
    outcome['why'], outcome['validation_issues'] = why, reported
    return outcome


def run(step, chosen, apply):
    migration.require(step)
    model, inventory = migration.result('model'), migration.result('inventory')
    if trlib.workspace()['version'] != 'main':
        # Files belong to the whole site, and trlib does not write them from another version.
        raise migration.StepError('Write to version main of a site that is not live yet; everything is created as drafts')
    if not trlib.call('get_import_readiness').get('ready', True):
        raise migration.StepError('The site is not ready for import; see get_import_readiness')
    everything = files()
    unknown = [path for path in chosen or [] if path not in everything]
    if unknown:
        raise migration.StepError('No page file for ' + ', '.join(unknown))
    selected = [everything[path] for path in chosen] if chosen else list(everything.values())
    if not selected:
        raise migration.StepError('There are no page files in sources/private/migration/new/ yet')
    missing = worksheet.left(model)['without_page_file'] if step == 'import' else []
    if step == 'prototype':
        # One page of every kind, so that the owner sees every layout before the rest is made.
        kinds = {page['type'] for page in model['pages'].values()} - {None, 'skip'}
        missing = sorted(kinds - {page['content_type'] for page in selected})
    waiting = text_pictures.unasked()
    if waiting:
        raise migration.StepError(waiting)
    journal = Journal()
    # The saved pages are opened in a browser first: without one, nothing has been written yet.
    builder = Builder(model, inventory, journal, selected)
    problems, made = ensure_types(model, apply)
    if problems:
        raise migration.StepError('\n'.join(problems))
    # First pass finds the files; the second builds the pages with the new addresses.
    for page in selected:
        builder.page(page)
    failed_media, pending = copy_media(builder, builder.wanted) if apply else ([], [])
    cache, rows, refused = {}, [], {}
    for page in selected:
        built, found = builder.page(page)
        found += unknown_fields(built['blocks'], cache)
        if found:
            refused[page.get('path') or page['id']] = found
        else:
            rows.append((built, page))
    # The publication's content check, before anything is written; Typeroll adds what it finds on the pages it writes.
    checked = [issue for built, page in rows for issue in content_issues(built, page.get('path') or built['id'])]
    outcome = write(rows, journal, apply)
    validation_issues = merge_issues(checked, outcome['validation_issues'])
    # A page that is gone answers 404 on the new site, so it gets no redirect.
    skipped = [{'from': path, 'to': page['to']} for path, page in sorted(model['pages'].items()) if page['type'] == 'skip' and page.get('to') not in (None, '', 'gone')]
    without = {entry['content_type'] for entry in model['types'] if not entry.get('own_pages', True)}
    moved = [{'from': page['path'], 'to': (model['pages'].get(page['path']) or {}).get('to') or ''}
             for page in selected if page.get('path') and page['content_type'] in without]
    redirects = [*skipped, *moved, *({'from': old, 'to': new} for old, new in sorted(builder.renamed.items()))]
    redirects += [row for row in own_redirects(inventory, model, own_hosts(inventory)) if row['from'] not in {known['from'] for known in redirects}]
    ok = apply and not (refused or missing or failed_media or pending or outcome['failed'] or outcome['taken'])
    # The import makes every redirect itself; the prototype only checks them, so a problem shows early.
    redirect_problems = make_redirects(redirects, ok and step == 'import') if redirects and apply else {}
    ok = ok and not (step == 'import' and redirect_problems)
    data = {'counts': {key: len(value) for key, value in outcome.items() if key not in ('why', 'validation_issues')}, 'refused': refused, 'missing': missing, 'failed_media': failed_media, 'media_why': {url: builder.media_why[url] for url in failed_media if url in builder.media_why}, 'pending_media': pending,
            'media': len(builder.wanted), 'pages': [built['id'] for built, _ in rows], 'content_types_created': made, 'redirects': redirects, 'redirect_problems': redirect_problems,
            **({'empty_fields': empty_fields(model, everything.values())} if step == 'import' else {}),
            **{key: outcome[key] for key in ('changed_in_cms', 'taken', 'failed', 'why')}, 'validation_issues': validation_issues,
            **({'validation_note': f'{len(validation_issues)} linked images have no alt text and no link text. The pages are written, but a publication '
                'refuses them until each has meaningful alt text or link text: fix the page files (or the pages) and run again.'} if validation_issues else {})}
    if apply:
        migration.save(step, ok, **data)
        if step == 'import':
            trlib.call('add_migration_urls', {'source_origin': inventory['source'], 'urls': [{'url': row['url'], 'source': 'crawl'} for row in inventory['urls'] if row['status'] in (200, 301, 302, 307, 308)][:2000]})
    return ok, data


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('step', choices=('prototype', 'all'))
    parser.add_argument('paths', nargs='*')
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if (args.step == 'prototype') != bool(args.paths):
        raise migration.StepError('Name the prototype pages; "all" takes none')
    ok, data = run('prototype' if args.step == 'prototype' else 'import', args.paths, args.apply)
    print(json.dumps(data, ensure_ascii=False, indent=2))
    if not args.apply:
        print('Nothing was written. Add --apply to write drafts.')
        return 0
    return 0 if ok else 1


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except migration.StepError as error:
        raise SystemExit(str(error))
