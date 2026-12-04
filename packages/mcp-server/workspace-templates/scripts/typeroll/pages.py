"""The migrating agent's worksheet: one line of judgement for every page.

  pages.py start                          make the worksheet from the inventory
  pages.py next                           a page without an answer, with its pictures
  pages.py note PATH TYPE "what you saw"  your answer [--template ID] [--to PATH|gone]
  pages.py type NAME "Singular" "Plural"  add a content type [--no-pages]
  pages.py checked PATH "what you compared"   after you looked at the new page
  pages.py left                           what is not done yet

TYPE is a content type you added, "page" (one of a kind), "skip" (not moved:
say why, and where its address goes with --to /new/path/ or --to gone) or
"ask" (only the owner can decide: write the question). A record without its
own page also needs --to. The script proposes nothing. Open the pictures and
decide. Answers are saved in qa/migration/model.json.
"""
import argparse
import json
import migration
import page_source


def load():
    model = migration.result('model')
    if not model:
        raise migration.StepError('No worksheet yet. Run pages.py start')
    return model


def store(model):
    migration.write_json(migration.folder() / 'model.json', model)


def start():
    migration.require('model')
    old = migration.result('model') or {}
    pages = {row['path']: (old.get('pages') or {}).get(row['path']) or {'type': None, 'template': None, 'saw': ''}
             for row in migration.result('inventory')['urls'] if row.get('read')}
    # Answers are kept when the inventory is read again.
    migration.save('model', True, types=old.get('types') or [], pages=pages)
    return len(pages)


def open_pages(model):
    return sorted(path for path, page in model['pages'].items() if not page['type'])


def following(model):
    left = open_pages(model)
    return {**page_source.describe(left[0]), 'left': len(left)} if left else None


def note(model, path, value, saw, template='', to=''):
    names = [entry['content_type'] for entry in model['types']]
    if value not in ('page', 'skip', 'ask', *names):
        raise migration.StepError(f'{value} is not a content type yet. Add it first: pages.py type {value} "Singular" "Plural"')
    if path not in model['pages']:
        raise migration.StepError(f'{path} is not a page of the inventory')
    if len(saw.split()) < 3:
        raise migration.StepError('Say in a few words what the page shows, or why it is not moved')
    without_page = value == 'skip' or any(entry['content_type'] == value and not entry.get('own_pages', True) for entry in model['types'])
    if without_page and not to:
        raise migration.StepError('Say where the old address goes: --to /new/path/, or --to gone if nothing replaces it')
    if to and to != 'gone' and not (to.startswith('/') and to.endswith('/')):
        raise migration.StepError('--to takes an address on the new site such as /kontakt/, or gone')
    entry = model['pages'][path]
    entry.update(type=value, saw=saw.strip(), template=template or None)
    # Only a real target is stored, so noting a page again with the same answer leaves the approved model as it was.
    if to:
        entry['to'] = to
    else:
        entry.pop('to', None)
    store(model)


def add_type(model, name, singular, plural, own_pages=True):
    if name in ('page', 'skip', 'ask', *(entry['content_type'] for entry in model['types'])):
        raise migration.StepError(f'{name} exists already')
    model['types'].append({'content_type': name, 'label_singular': singular, 'label_plural': plural, 'own_pages': own_pages,
                           'route_template': f'/{name.replace("_", "-")}/{{slug}}/' if own_pages else '', 'template': name if own_pages else None, 'why': '', 'fields': []})
    store(model)


def check(path, compared):
    """The agent's own look at the new page. Void when the page file changes."""
    import write_pages
    file = write_pages.file_of(path)
    if file is None:
        raise migration.StepError(f'{path} has no page file yet')
    if len(compared.split()) < 3:
        raise migration.StepError('Say in a few words what you compared and what you found')
    checked = migration.read_json(migration.folder() / 'checked.json', {})
    checked[path] = {'compared': compared.strip(), 'page': migration.digest(file)}
    migration.write_json(migration.folder() / 'checked.json', checked)


def left(model):
    import write_pages
    files, checked = write_pages.files(), migration.read_json(migration.folder() / 'checked.json', {})
    moved = [path for path, page in sorted(model['pages'].items()) if page['type'] not in (None, 'skip', 'ask')]
    return {'without_answer': open_pages(model), 'for_the_owner': {path: page['saw'] for path, page in sorted(model['pages'].items()) if page['type'] == 'ask'},
            'without_page_file': [path for path in moved if path not in files],
            'not_checked': [path for path in moved if path in files and (checked.get(path) or {}).get('page') != migration.digest(files[path])]}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    for name in ('start', 'next', 'left'):
        commands.add_parser(name)
    one = commands.add_parser('note')
    for name in ('path', 'type', 'saw'):
        one.add_argument(name)
    one.add_argument('--template', default='')
    one.add_argument('--to', default='', help='Where the old address goes when the page is skipped: /new/path/ or gone')
    one = commands.add_parser('type')
    for name in ('name', 'singular', 'plural'):
        one.add_argument(name)
    one.add_argument('--no-pages', action='store_true', help='Records that are only shown in lists')
    one = commands.add_parser('checked')
    one.add_argument('path')
    one.add_argument('compared')
    args = parser.parse_args()
    if args.command == 'start':
        print(f'{start()} pages to look at. Next: pages.py next')
        return 0
    model = load()
    if args.command == 'note':
        note(model, args.path, args.type, args.saw, args.template, args.to)
        print(f'{len(open_pages(model))} pages left')
    elif args.command == 'type':
        add_type(model, args.name, args.singular, args.plural, not args.no_pages)
        print('Set its fields, route_template and template in qa/migration/model.json')
    elif args.command == 'checked':
        check(args.path, args.compared)
    elif args.command == 'left':
        print(json.dumps(left(model), ensure_ascii=False, indent=2))
    else:
        item = following(model)
        if item:
            print(json.dumps(item, ensure_ascii=False, indent=2))
            return 0
        problems = migration.model_problems(model)
        print('Every page has an answer.')
        if problems:
            print('Fix these before the owner is asked:\n- ' + '\n- '.join(problems))
        else:
            print('Next: show the owner the types, the pages of each and your questions (pages.py left), '
                  'then record their approval: migration.py approve model "OWNER"')
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except migration.StepError as error:
        raise SystemExit(str(error))
