"""Step 2: propose content types, fields and templates from what the pages show.

Groups pages that look like a series and saves qa/migration/model.json. Every
page and every repeated list then needs an answer (decide.py). It creates nothing
in the CMS and never replaces a model with answers (--replace does).
"""
import argparse
from collections import Counter
import difflib
import json
import re
import migration
from inventory import seen

FIELD_LIMIT = 40
SIMILAR = 0.7
TRANSLATE = str.maketrans('åäàáâãéèêëíìîïöóòôõøüúùûñç', 'aaaaaaeeeeiiiioooooouuuunc')


def name_of(text):
    value = re.sub(r'[^a-z0-9]+', '_', text.lower().translate(TRANSLATE)).strip('_')
    return value if re.match(r'[a-z]', value) else 'f_' + value


def parent(path):
    return path.rstrip('/').rsplit('/', 1)[0]


def route(paths):
    """The address pattern most pages of a type share."""
    parents = Counter(parent(path) for path in paths if path.strip('/'))
    if not parents:
        return ''
    best, count = parents.most_common(1)[0]
    return f'{best}/{{slug}}/' if count >= len(paths) * 0.6 else ''


def similar(one, two):
    return difflib.SequenceMatcher(None, one, two, autojunk=False).ratio() >= SIMILAR


def groups(rows):
    """{name: {paths, evidence}}: pages that look like one series."""
    found, left = {}, []
    for row in rows:
        kind = row.get('source_type')
        if kind and kind != 'page':
            found.setdefault(name_of(kind), {'paths': [], 'evidence': f'the public list "{kind}"'})['paths'].append(row['path'])
        else:
            left.append(row)

    def take(name, members, evidence):
        members = [row for row in members if row in left]
        if len(members) < 3:
            return
        while name in found:
            name += '_2'
        found[name] = {'paths': [row['path'] for row in members], 'evidence': evidence}
        for row in members:
            left.remove(row)

    kinds = {}
    for row in left:
        for kind in row['kinds'][:1]:
            kinds.setdefault((kind, parent(row['path'])), []).append(row)
    for (kind, folder), members in sorted(kinds.items()):
        take(name_of(kind), members, f'the pages say they are {kind}, under {folder or "/"}')
    # A list that links to many pages of the same build: staff, cases, events.
    by_url = {row['url']: row for row in rows}
    for row in rows:
        for item in row['lists']:
            members = [by_url[link] for link in item['links'] if link in by_url]
            if len(members) >= 3 and all(similar(members[0]['shape'], other['shape']) for other in members[1:]):
                take(name_of(parent(members[0]['path']) or row['path']) , members, f'linked from one list on {row["path"]}, and built alike')
    folders = {}
    for row in left:
        if row['path'].strip('/'):
            folders.setdefault(parent(row['path']), []).append(row)
    for folder, members in sorted(folders.items()):
        while len(members) >= 3:
            alike = [row for row in members if similar(members[0]['shape'], row['shape'])]
            members = [row for row in members if row not in alike]
            take(name_of(folder or 'series'), alike, f'same folder ({folder or "/"}) and built alike')
    return found


def data_fields(pages, kind):
    """Fields the pages carry as structured data, such as the start date of an event."""
    count = Counter()
    for page in pages:
        item = next((item for item in page['data'] if kind in (item['@type'] if isinstance(item['@type'], list) else [item['@type']])), {})
        count.update(key for key, value in item.items() if isinstance(value, (str, int, float)) and not key.startswith('@')
                     and key not in ('name', 'headline', 'url', 'description', 'datePublished', 'dateModified', 'inLanguage', 'articleBody', 'wordCount'))
    return [key for key, used in count.items() if used >= len(pages) * 0.5]


def guess_body(pages):
    for tag in ('article', 'main'):
        if pages and all(len(re.findall(fr'<{tag}[\s>]', page['html'])) == 1 for page in pages):
            return tag
    return None


def propose(inventory):
    rows = [row for row in inventory['urls'] if row.get('read')]
    urls = {row['path']: row['url'] for row in rows}
    found, types, suggested = groups(rows), [], {}
    for name, group in sorted(found.items()):
        row_of = {row['path']: row for row in rows}
        pages = [page for page in (seen(urls[path]) for path in group['paths'][:30]) if page]
        info = next((info for slug, info in inventory['types'].items() if name_of(slug) == name), None)
        fields, rules = [], {'title': {'selector': 'h1'}}
        for field in info['fields'] if info else []:
            key = name_of(field['name'])
            fields.append({'name': key, 'label': field['name'].replace('_', ' ').strip().capitalize(), 'type': field['type'], 'used_by': field['used_by']})
            rules[key] = {'record': field['name']}
        kind = next(iter(Counter(kind for path in group['paths'] for kind in row_of[path]['kinds'][:1]).most_common(1)), (None,))[0]
        for key in data_fields(pages, kind) if kind and not fields else []:
            fields.append({'name': name_of(re.sub(r'(?<=[a-z])(?=[A-Z])', '_', key)), 'label': re.sub(r'(?<=[a-z])(?=[A-Z])', ' ', key).capitalize(),
                           'type': 'datetime' if key.endswith('Date') else 'text'})
            rules[fields[-1]['name']] = {'data': f'{kind}.{key}'}
        label = info['label'] if info else name.replace('_', ' ').capitalize()
        undecided = ['Are these fields the ones the pages show? Set read.rules and read.body, then run read_records.py']
        if len(fields) > FIELD_LIMIT:
            undecided.append(f'{len(fields)} fields: keep only those the pages show')
        types.append({'content_type': name, 'label_singular': label, 'label_plural': label, 'route_template': route(group['paths']),
                      'template': name if len(group['paths']) >= 3 else None, 'why': '', 'fields': fields,
                      'read': {'rules': rules, 'body': guess_body(pages), 'ignore': [], 'left_ok': ''},
                      'evidence': [f"{len(group['paths'])} pages: {group['evidence']}"], 'undecided': undecided})
        suggested.update({path: name for path in group['paths']})
    pages = {row['path']: {'suggested': suggested.get(row['path'], 'page'), 'type': None, 'template': None, 'why': ''} for row in rows}
    lists, by_url = {}, {row['url']: row['path'] for row in rows}
    for row in rows:
        for item in row['lists']:
            to = [by_url[link] for link in item['links'] if link in by_url]
            kinds = Counter(suggested[path] for path in to if path in suggested)
            series = suggested.get(row['path'])
            # The same list on every page of a series is one question, and so is a list with the same links.
            key = migration.digest([series, item['selector']] if series else to or [row['path'], item['selector']])[:10]
            lists.setdefault(key, {'path': row['path'], 'paths': [], 'selector': item['selector'], 'count': item['count'], 'parts': item['parts'],
                                   'suggested': kinds.most_common(1)[0][0] if kinds else None, 'linked': len(to) >= item['count'] * 0.6, 'type': None, 'why': ''})['paths'].append(row['path'])
    questions = []
    for slug, info in sorted(inventory['types'].items()):
        if info['count'] and not any(row.get('source_type') == slug for row in rows):
            questions.append({'question': f'The public list "{slug}" has {info["count"]} records, but no page shows them. Are they used anywhere?', 'answer': ''})
    return {'types': types, 'pages': pages, 'lists': lists, 'questions': questions}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--replace', action='store_true', help='Discard the answers and the approval')
    args = parser.parse_args()
    migration.require('model')
    if migration.result('model') and not args.replace:
        raise migration.StepError('qa/migration/model.json exists. Continue with decide.py, or pass --replace to start over')
    model = propose(migration.result('inventory'))
    migration.save('model', True, **model)
    print(json.dumps({'types': [{key: entry[key] for key in ('content_type', 'route_template', 'template', 'evidence')} for entry in model['types']],
                      'pages': len(model['pages']), 'lists': len(model['lists'])}, ensure_ascii=False, indent=2))
    print('These are suggestions. Answer for every page: python3 scripts/typeroll/decide.py next')
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except migration.StepError as error:
        raise SystemExit(str(error))
