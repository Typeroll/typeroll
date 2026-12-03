"""Step 2: propose content types, fields and templates from the inventory.

Saves qa/migration/model.json for you to edit and the owner to approve. It
creates nothing in the CMS and never replaces an edited model (--replace does).
"""
import argparse
from collections import Counter
import json
import re
import migration

FIELD_LIMIT = 40


def name_of(text):
    value = re.sub(r'[^a-z0-9]+', '_', text.lower().translate(str.maketrans('åäàáâãéèêëíìîïöóòôõøüúùûñç', 'aaaaaaeeeeiiiioooooouuuunc'))).strip('_')
    return value if re.match(r'[a-z]', value) else 'f_' + value


def route(paths):
    """The address pattern most pages of a type share, and the paths outside it."""
    parents = Counter(path.rstrip('/').rsplit('/', 1)[0] for path in paths if path.strip('/'))
    if not parents:
        return '', []
    parent, count = parents.most_common(1)[0]
    if count < len(paths) * 0.6:
        return '', sorted(paths)
    return f'{parent}/{{slug}}/', sorted(path for path in paths if path.rstrip('/').rsplit('/', 1)[0] != parent)


def propose(inventory):
    paths, builders = {}, {}
    for row in inventory['urls']:
        if row.get('type') and row['status'] == 200:
            paths.setdefault(row['type'], []).append(row['path'])
            builders.setdefault(row['type'], Counter())[row.get('builder')] += 1
    types = []
    for slug, info in sorted(inventory['types'].items()):
        if not info['count']:
            types.append({'source_type': slug, 'count': 0, 'skip': True, 'reason': 'No published records'})
            continue
        pattern, outside = route(paths.get(slug, []))
        used = builders.get(slug, Counter()).most_common(1)
        body = used[0][0] if used and used[0][0] in ('breakdance',) else 'text'
        fields = [{'name': name_of(field['name']), 'label': field['name'].replace('_', ' ').strip().capitalize(), 'type': field['type'],
                   'source': field['name'], 'used_by': field['used_by']} for field in info['fields']]
        undecided = []
        if slug == 'page':
            entry = {'source_type': slug, 'content_type': 'page', 'route_template': None, 'template': None}
        else:
            entry = {'source_type': slug, 'content_type': name_of(slug), 'route_template': pattern,
                     'template': name_of(slug) if info['count'] >= 5 else None}
            if not paths.get(slug):
                undecided.append('These records have no pages of their own. Skip them, or use them as data in lists?')
        if used and used[0][0] not in (None, 'gutenberg', 'breakdance'):
            undecided.append(f'Built with {used[0][0]}, which has no converter here. Rebuild the layout by hand from the prototype?')
        if len(fields) > FIELD_LIMIT:
            undecided.append(f'{len(fields)} fields: keep only those the pages show')
        types.append({**entry, 'label_singular': info['label'], 'label_plural': info['label'], 'count': info['count'], 'body': body,
                      'fields': fields, 'paths_outside_route': outside[:20], 'undecided': undecided})
    # Pages that answer but belong to no record, such as archives and landing pages.
    loose = sorted(row['path'] for row in inventory['urls'] if row['status'] == 200 and not row.get('type'))
    return types, loose


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--replace', action='store_true', help='Discard the edited model and its approval')
    args = parser.parse_args()
    migration.require('model')
    if migration.result('model') and not args.replace:
        raise migration.StepError('qa/migration/model.json exists. Edit it, or pass --replace to start over')
    types, loose = propose(migration.result('inventory'))
    migration.save('model', True, types=types, pages_without_type=loose)
    print(json.dumps({'types': [{key: entry.get(key) for key in ('source_type', 'content_type', 'count', 'body', 'template', 'undecided')} for entry in types],
                      'pages_without_type': len(loose)}, ensure_ascii=False, indent=2))
    print('Go through qa/migration/model.json with the owner, empty every "undecided" list, then approve it.')
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except migration.StepError as error:
        raise SystemExit(str(error))
