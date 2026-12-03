"""Steps 3 and 4: create the records of the approved model as drafts.

  import_content.py prototype [--apply]   one to three records of every type
  import_content.py all [--apply]         the rest; needs the approved prototype

Without --apply nothing is written. Run it again after an interruption: page
ids are fixed, finished records are skipped, copied media is reused. A page that
somebody changed in the CMS is left alone and reported. It never publishes.
"""
import argparse
import html
import json
import re
import urllib.parse
import convert_text
from inventory import seen
import migration
import read_records
import trlib

PER_TYPE = 3
PATH = re.compile(r'^/(?:[a-z0-9_-]+(?:/[a-z0-9_-]+)*)?$')


# Pages that are one of a kind: the whole page is the body.
ORDINARY = {'content_type': 'page', 'route_template': None, 'template': None, 'fields': []}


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


def media_url(record):
    """The address of an image value: an id alone cannot be resolved here."""
    if isinstance(record, dict):
        return record.get('url') or record.get('source_url')
    return record if isinstance(record, str) and record.startswith('http') else None


class Builder:
    def __init__(self, model, inventory, journal):
        self.model, self.journal, self.source = model, journal, inventory['source']
        self.paths = {row['path'].rstrip('/') or '/': row for row in inventory['urls']}
        self.wanted = {}

    def image(self, url):
        url = urllib.parse.urljoin(self.source + '/', url)
        # A name like photo-300x200.jpg is a resized copy; the original has no size.
        original = re.sub(r'-\d{2,4}x\d{2,4}(?=\.\w{3,4}$)', '', url.split('?')[0])
        self.wanted.setdefault(original, url)
        return self.journal.media.get(original, {}).get('url') or original

    def link(self, href):
        """Links to the old site become paths, so they work on the new one."""
        parts = urllib.parse.urlsplit(urllib.parse.urljoin(self.source + '/', href))
        strip = lambda host: (host or '').lower().removeprefix('www.')
        if parts.scheme not in ('http', 'https') or strip(parts.hostname) != strip(urllib.parse.urlsplit(self.source).hostname):
            return href
        if re.search(r'\.(?:pdf|docx?|xlsx?|pptx?|zip|jpe?g|png|webp)$', parts.path, re.I):
            return self.image(urllib.parse.urlunsplit(parts))
        return urllib.parse.urlunsplit(('', '', parts.path or '/', parts.query, parts.fragment))

    def records(self, entry):
        if entry is ORDINARY:
            for path, page in sorted(self.model['pages'].items()):
                if page['type'] == 'page':
                    full = seen(self.paths[path.rstrip('/') or '/']['url'])
                    title = next((item['text'] for item in full['outline'] if item['kind'] == 'h1'), '') or full['title']
                    yield {'id': 'home' if path == '/' else ('page' + path.rstrip('/').replace('/', '-').replace('_', '-').lower())[:100], 'path': path,
                           'slug': path.rstrip('/').rsplit('/', 1)[-1], 'title': title, 'body': full['html'], 'fields': {}, 'template': page['template'], **read_records.about(full)}
            return
        rows = migration.read_json(migration.private() / 'read' / f"{entry['content_type']}.json")
        if rows is None:
            raise migration.StepError('The records are missing; run read_records.py again')
        for row in rows:
            answer = self.model['pages'].get(row['path']) or {}
            yield {**row, 'template': answer.get('template')}

    def value(self, field, value):
        if value in (None, '', [], {}):
            return None
        if field['type'] in ('image', 'file'):
            url = media_url(value) if not isinstance(value, str) else value
            return self.image(url) if url else ValueError('an image without an address')
        if field['type'] in ('date', 'datetime'):
            text = re.sub(r'^(\d{4})(\d{2})(\d{2})$', r'\1-\2-\3', str(value))
            # A date written in words is never guessed.
            if not re.match(r'\d{4}-\d{2}-\d{2}(?:$|[T ]\d{2}:\d{2})', text):
                return ValueError('not a date like 2026-12-31')
            return text[:10] if field['type'] == 'date' else text
        if field['type'] == 'number':
            try:
                return float(value) if '.' in str(value) else int(value)
            except (TypeError, ValueError):
                return ValueError('not a number')
        if field['type'] in ('text', 'textarea', 'url', 'email', 'select') and not isinstance(value, str):
            return str(value) if isinstance(value, (int, float)) else ValueError('not a text')
        if field['type'] == 'email':
            value = value.removeprefix('mailto:')
        if field['type'] == 'url':
            return self.link(value)
        if field['type'] == 'richtext':
            blocks, problems = convert_text.convert(value, self.image, self.link)
            if problems or any(block['type'] != 'core/prose' for block in blocks):
                return ValueError('text that needs a person')
            return ''.join(block['data']['html'] for block in blocks)
        # Sources can store & as &amp; also in plain text.
        return html.unescape(value) if isinstance(value, str) and field['type'] in ('text', 'textarea') else value

    def page(self, entry, record):
        """(page as create_page takes it, problems)"""
        blocks, problems = convert_text.convert(record['body'], self.image, self.link, heading=entry is ORDINARY and not record['template'])
        if entry is ORDINARY:
            problems += [f"shows a list of {item['type']}: use a list block" for item in self.model['lists'].values()
                         if item['type'] not in ('design', None) and record['path'] in item['paths']]
        fields = {}
        for field in entry['fields']:
            value = self.value(field, record['fields'].get(field['name']))
            if isinstance(value, ValueError):
                problems.append(f"field {field['name']}: {value}")
            elif value is not None:
                fields[field['name']] = value
        path = record['path']
        page = {'id': record['id'], 'title': record['title'], 'content_type': entry['content_type'], 'content_mode': 'blocks', 'blocks': blocks,
                'fields': fields, 'status': 'draft', 'write_mode': 'import'}
        clean = (path or '').rstrip('/') or '/'
        if path is None:
            page.update(slug=record['id'], own_page=False)
        elif not PATH.fullmatch(clean):
            page['slug'] = page['id']
            problems.append(f'the address {path} has characters that need another address and a redirect')
        else:
            page['slug'] = '' if clean == '/' else clean.rsplit('/', 1)[1]
            expected = (entry['route_template'] or '/{slug}').replace('{slug}', page['slug']).rstrip('/') or '/'
            if clean != expected:
                page['path'] = clean
        template = record['template'] or entry['template']
        if template:
            page['template'] = template
        for key in ('seo_title', 'seo_description'):
            if record.get(key):
                page[key] = record[key]
        if record.get('seo_title'):
            page['append_seo_suffix'] = False
        if record.get('og_image'):
            page['og_image'] = self.image(record['og_image'])
        return page, problems


def field_names(found, cache):
    """The fields a block has right now, read from the CMS."""
    if found not in cache:
        try:
            definition = trlib.call('read_block_type', {'type_id': found})
        except RuntimeError:
            raise migration.StepError(f'The CMS does not know the block {found}. Get newer scripts, or change the converter') from None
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


def ensure_types(model, apply):
    """Create the content types of the model that do not exist. Never change one."""
    answer = trlib.call('list_content_types')
    rows = answer if isinstance(answer, list) else answer.get('content_types') or []
    existing = {row['name']: row for row in rows}
    answer = trlib.call('list_page_templates')
    rows = answer if isinstance(answer, list) else answer.get('templates') or answer.get('page_templates') or []
    templates = {row['id'] for row in rows}
    problems, made = [], []
    used = {row['type'] for row in (*model['pages'].values(), *model['lists'].values())}
    wanted = {page['template'] for page in model['pages'].values() if page['template']}
    problems += [f'The template {name} does not exist. Create it, or change the answer of its pages' for name in sorted(wanted - templates)]
    for entry in model['types']:
        if entry['content_type'] not in used:
            continue
        name = entry['content_type']
        fields = [{key: field[key] for key in ('name', 'label', 'type')} for field in entry.get('fields') or []]
        if entry.get('template') and entry['template'] not in templates:
            problems.append(f"The template {entry['template']} of {name} does not exist. Create it, or set template to null in the model")
        if name in existing:
            have = {field['name']: field['type'] for field in existing[name].get('fields') or []}
            wrong = [field['name'] for field in fields if have.get(field['name']) != field['type']]
            if wrong:
                problems.append(f"{name} exists without these fields, or with another type: {', '.join(wrong)}")
        else:
            made.append(name)
            if apply and not problems:
                trlib.call('create_content_type', {'name': name, 'label_singular': entry['label_singular'], 'label_plural': entry['label_plural'],
                                                   'fields': fields, 'route_template': entry.get('route_template') or '',
                                                   **({'template': entry['template']} if entry.get('template') else {})})
    return problems, made


def copy_media(builder, urls):
    """Copy files in batches. One that is still being copied counts as not ready."""
    failed, pending = [], []
    journal = builder.journal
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
                failed.append(url)
                del journal.media[url]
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
                elif builder.wanted.get(url) not in (None, url):
                    # No original without the size: take the file the page showed.
                    shown = builder.wanted[url]
                    again = trlib.call('upload_media_batch_from_urls', {'items': [{'source_url': shown}]})['results'][0]
                    if again.get('ok') and again.get('cdn_url'):
                        journal.media[url] = {'media_id': again['media_id'], 'url': again['cdn_url']}
                    else:
                        failed.append(shown)
                else:
                    failed.append(url)
        journal.save()
    return failed, pending


def late(record):
    """What can be set only on a page that exists."""
    return {**({'date_published': record['date']} if record.get('date') else {}), **({'noindex': True} if record.get('noindex') else {})}


def write_pages(rows, journal, apply):
    """Create or update. Returns ids per outcome."""
    outcome = {'created': [], 'updated': [], 'unchanged': [], 'changed_in_cms': [], 'taken': [], 'failed': []}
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
                    trlib.call('create_page', page)
                except RuntimeError:
                    outcome['created'].pop()
                    outcome['failed'].append(page['id'])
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
            for page, _, wanted in batch:
                if page['id'] in good:
                    journal.pages[page['id']].update(wanted=wanted, stored=None)
                else:
                    outcome['updated'].remove(page['id'])
                    outcome['failed'].append(page['id'])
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
    return outcome


def sample(records):
    """Records that differ most: the longest, the shortest and the one in the middle."""
    ordered = sorted(records, key=lambda record: len(json.dumps(record, ensure_ascii=False)))
    if len(ordered) <= PER_TYPE:
        return ordered
    return [ordered[0], ordered[len(ordered) // 2], ordered[-1]]


def run(step, apply):
    migration.require('prototype' if step == 'prototype' else 'import')
    model, inventory = migration.result('model'), migration.result('inventory')
    if trlib.workspace()['version'] != 'main':
        # Files belong to the whole site, and trlib does not write them from another version.
        raise migration.StepError('Import into version main of a site that is not live yet; everything is created as drafts')
    if not trlib.call('get_import_readiness').get('ready', True):
        raise migration.StepError('The site is not ready for import; see get_import_readiness')
    journal = Journal()
    builder = Builder(model, inventory, journal)
    problems, made = ensure_types(model, apply)
    if problems:
        raise migration.StepError('\n'.join(problems))
    reading = migration.read_json(migration.folder() / 'reading.json') or {}
    if reading.get('model') != migration.subject('model'):
        raise migration.StepError('The records were read with another model; run read_records.py again')
    used = {row['type'] for row in (*model['pages'].values(), *model['lists'].values())}
    entries = [entry for entry in model['types'] if entry['content_type'] in used] + [ORDINARY]
    chosen = []
    for entry in entries:
        records = list(builder.records(entry))
        chosen += [(entry, record) for record in (sample(records) if step == 'prototype' else records)]
    # First pass finds the files; the second builds the pages with the new addresses.
    for entry, record in chosen:
        builder.page(entry, record)
    failed_media, pending = copy_media(builder, builder.wanted) if apply else ([], [])
    cache, rows, by_hand, build, there = {}, [], {}, [], []
    # Addresses that have a page already, whoever built it.
    taken = {((page.get('path') or '/' + (page.get('slug') or '')).rstrip('/') or '/') for page in trlib.all_pages()}
    for entry, record in chosen:
        page, found = builder.page(entry, record)
        found += unknown_fields(page['blocks'], cache)
        if entry is ORDINARY and page['id'] not in journal.pages:
            if (record['path'].rstrip('/') or '/') in taken:
                there.append(record['path'])
                continue
            if found:
                # Half a page is worse than none: it is built with blocks, from the saved page.
                build.append({'path': record['path'], 'because': found})
                continue
        if found:
            by_hand[page['id']] = found
        # A record with problems is created too: its fields and address exist, and the report says what is left.
        rows.append((page, record))
    outcome = write_pages(rows, journal, apply)
    counts = {key: len(value) for key, value in outcome.items()}
    left = [name for name in by_hand if name not in outcome['changed_in_cms']]
    ok = apply and not outcome['failed'] and not outcome['taken'] and not failed_media and not pending and (step == 'import' or bool(rows) or not build)
    data = {'counts': counts, 'failed_media': failed_media, 'pending_media': pending, 'media': len(builder.wanted), 'by_hand': {name: by_hand[name] for name in left}, 'build_by_hand': build, 'already_there': there,
            'pages': [page['id'] for page, _ in rows], 'content_types_created': made, **{key: outcome[key] for key in ('changed_in_cms', 'taken', 'failed')}}
    # Only the pages finished by hand stand between the import and a pass.
    ok = ok and not left and not build
    if apply:
        migration.save(step, ok, **data)
        if step == 'import':
            trlib.call('add_migration_urls', {'source_origin': inventory['source'], 'urls': [{'url': row['url'], 'source': 'crawl'} for row in inventory['urls'] if row['status'] in (200, 301, 302, 307, 308)][:2000]})
    return ok, data


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('step', choices=('prototype', 'all'))
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    ok, data = run('prototype' if args.step == 'prototype' else 'import', args.apply)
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
