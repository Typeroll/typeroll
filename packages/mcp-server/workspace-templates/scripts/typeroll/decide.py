"""Step 2: decide the content type and template of every page, one at a time.

  decide.py next                                  the next page, list or question
  decide.py page PATH TYPE [--template ID] [--why TEXT] [--also "/blog/*"]
  decide.py list KEY TYPE|design [--why TEXT]     things repeated on a page
  decide.py type NAME "Singular" "Plural"         add a content type
  decide.py answer NUMBER TEXT                    a question about the source

TYPE is a content type of the model, "page" (one of a kind) or "skip" (not moved;
give a reason and redirect the address). Writes only qa/migration/model.json.
"""
import argparse
import fnmatch
import json
import migration
from inventory import seen

QUESTION = ('Is this one of several of the same kind (article, event, person, service, case, product)? Then give it that content type. '
            'Should it use a template that other pages share? Answer "page" only when it is one of a kind.')
LIST_QUESTION = ('Are these things records that somebody will add more of (staff, events, cases, prices)? Then answer with their content type; '
                 'they can be shown in lists without pages of their own. Answer "design" when they are part of this page only.')


def load():
    model = migration.result('model')
    if not model:
        raise migration.StepError('No model yet. Run propose_model.py')
    return model


def store(model):
    migration.write_json(migration.folder() / 'model.json', model)


def names(model):
    return [entry['content_type'] for entry in model['types']]


def following(model):
    """What to decide next, with what is needed to decide it. None when all is answered."""
    urls = {row['path']: row for row in migration.result('inventory')['urls']}
    for number, item in enumerate(model['questions']):
        if not item['answer'].strip():
            return {'question': item['question'], 'answer_with': f'decide.py answer {number} "..."'}
    used = {}
    for page in model['pages'].values():
        if page['type']:
            used[page['type']] = used.get(page['type'], 0) + 1
    left = [path for path, page in model['pages'].items() if not page['type']]
    if left:
        # Pages of one series come after each other, so that they are compared.
        path = min(left, key=lambda item: (model['pages'][item]['suggested'], item))
        page, full = model['pages'][path], seen(urls[path]['url']) or {}
        entry = next((entry for entry in model['types'] if entry['content_type'] == page['suggested']), None)
        return {'question': QUESTION, 'path': path, 'url': urls[path]['url'], 'title': full.get('title'), 'says_it_is': urls[path].get('kinds') or [],
                'shows': [f"{item['kind']}: {(item.get('text') or item.get('alt') or '')[:90]}".rstrip(': ') for item in full.get('outline', [])[:30]],
                'suggested': page['suggested'], 'because': entry['evidence'] if entry else ['nothing else on the site looks like it'],
                'like_it': [other for other in left if other != path and model['pages'][other]['suggested'] == page['suggested'] and page['suggested'] != 'page'][:20],
                'types': {name: used.get(name, 0) for name in names(model)}, 'left': len(left), 'answer_with': f'decide.py page {path} TYPE'}
    for key, item in sorted(model['lists'].items(), key=lambda pair: pair[1]['path']):
        if not item['type']:
            full = seen(urls[item['path']]['url']) or {}
            samples = next((found['samples'] for found in full.get('repeats', []) if found['selector'] == item['selector']), [])
            return {'question': LIST_QUESTION, 'on': item['path'], 'selector': item['selector'], 'count': item['count'], 'each_has': item['parts'], 'samples': samples,
                    'suggested': item['suggested'] or 'no type yet', 'links_to_own_pages': item['linked'], 'types': {name: used.get(name, 0) for name in names(model)},
                    'left': sum(not other['type'] for other in model['lists'].values()), 'answer_with': f'decide.py list {key} TYPE|design'}
    return None


def check_type(model, value, *own):
    if value not in (*own, *names(model)):
        raise migration.StepError(f'{value} is not a content type of the model. Add it first: decide.py type {value} "Singular" "Plural"')


def decide_page(model, path, value, template='', why='', also=''):
    check_type(model, value, 'page', 'skip')
    if path not in model['pages']:
        raise migration.StepError(f'{path} is not a page of the inventory')
    if value == 'skip' and not why.strip():
        raise migration.StepError('Say why the page is not moved (--why)')
    paths = [path, *(other for other, page in model['pages'].items() if also and not page['type'] and fnmatch.fnmatchcase(other, also))]
    for item in dict.fromkeys(paths):
        model['pages'][item].update(type=value, template=template or None, why=why)
    store(model)
    return len(set(paths))


def decide_list(model, key, value, why=''):
    check_type(model, value, 'design')
    if key not in model['lists']:
        raise migration.StepError(f'{key} is not a list of the model')
    model['lists'][key].update(type=value, why=why)
    store(model)


def add_type(model, name, singular, plural):
    if name in (*names(model), 'page', 'skip', 'design'):
        raise migration.StepError(f'{name} exists already')
    model['types'].append({'content_type': name, 'label_singular': singular, 'label_plural': plural, 'route_template': f'/{name.replace("_", "-")}/{{slug}}/', 'template': name, 'why': '', 'fields': [],
                           'read': {'rules': {'title': {'selector': 'h1'}}, 'body': None, 'ignore': [], 'left_ok': ''}, 'evidence': ['added by hand'],
                           'undecided': ['Check route_template. Set fields, read.rules and read.body, then run read_records.py']})
    store(model)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('next')
    one = commands.add_parser('page')
    one.add_argument('path')
    one.add_argument('type')
    one.add_argument('--template', default='')
    one.add_argument('--why', default='')
    one.add_argument('--also', default='', help='Pattern of unanswered addresses you have looked at and found to be the same')
    one = commands.add_parser('list')
    one.add_argument('key')
    one.add_argument('type')
    one.add_argument('--why', default='')
    one = commands.add_parser('type')
    for name in ('name', 'singular', 'plural'):
        one.add_argument(name)
    one = commands.add_parser('answer')
    one.add_argument('number', type=int)
    one.add_argument('text')
    args = parser.parse_args()
    model = load()
    if args.command == 'page':
        print(f'{decide_page(model, args.path, args.type, args.template, args.why, args.also)} pages answered')
    elif args.command == 'list':
        decide_list(model, args.key, args.type, args.why)
    elif args.command == 'type':
        add_type(model, args.name, args.singular, args.plural)
    elif args.command == 'answer':
        if not 0 <= args.number < len(model['questions']):
            raise migration.StepError('There is no such question')
        model['questions'][args.number]['answer'] = args.text
        store(model)
    item = following(model)
    print(json.dumps(item, ensure_ascii=False, indent=2) if item else 'Everything is answered. Finish types in qa/migration/model.json, then run read_records.py')
    problems = [] if item else migration.model_problems(model)
    if problems:
        print('Left:\n- ' + '\n- '.join(problems))
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except migration.StepError as error:
        raise SystemExit(str(error))
