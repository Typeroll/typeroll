"""The log of what a migration changed in the content, compared with the old site.

  content_changes.py add PATH KIND "WHAT" [--old TEXT] [--new TEXT] [--why TEXT]
  content_changes.py none "WHY"      nothing was changed, and how you know
  content_changes.py remove NUMBER   take back a row that is wrong
  content_changes.py labels          makes qa/migration/content-changes-labels.json to translate
  content_changes.py write           writes qa/migration/content-changes.md for the owner

PATH is the old address, a new page's address, or "*" for the whole site. KIND:

  corrected    a typing error or a wrong fact was put right
  rewritten    the words are new
  left_out     text, a picture, a file, a person or a page is not on the new site
  added        something the old site did not have
  moved        the content is on another page, or a page became another kind
  reformatted  same content in another form, such as a picture of text that became text
  temporary    a stand-in until somebody decides, such as a copy of another site's banner
               whose use has not been allowed yet: say what is missing in --why
  check        kept as it was, but looks wrong or out of date: the owner decides

Write the row when you make the change. The log is for the owner, and for their client:
say what was changed in plain words, in their language. The headings come from
content-changes-labels.json when it exists; translate it once. It never reads or writes the CMS.
"""
import argparse
import datetime
import migration
import text_pictures

KINDS = {
    'check': 'To check: unchanged, but looks wrong or out of date',
    'temporary': 'Temporary solutions: to replace or confirm',
    'corrected': 'Corrected',
    'rewritten': 'Rewritten',
    'left_out': 'Left out',
    'added': 'Added',
    'moved': 'Moved',
    'reformatted': 'Same content in another form',
}


# Every text of the document for the owner, so that it can be written in their language.
LABELS = {
    'title': 'Content changes',
    'intro': 'What differs from the old website. Everything else was moved as it was.',
    'columns': ['No.', 'Page', 'What', 'Old', 'New', 'Why'],
    'whole_site': 'The whole site',
    'nothing': 'Nothing was changed.',
    'kinds': KINDS,
}


def file():
    return migration.folder() / 'content-changes.json'


def labels_file():
    return migration.folder() / 'content-changes-labels.json'


def labels():
    """The texts of the document: the translated file where there is one, English for anything it lacks."""
    found = migration.read_json(labels_file(), {})
    if not isinstance(found, dict):
        raise migration.StepError(f'{labels_file().name} is not an object; make it again with content_changes.py labels')
    chosen = {key: found.get(key) or value for key, value in LABELS.items()}
    chosen['kinds'] = {kind: (found.get('kinds') or {}).get(kind) or title for kind, title in KINDS.items()}
    if not isinstance(chosen['columns'], list) or len(chosen['columns']) != len(LABELS['columns']):
        raise migration.StepError(f"columns in {labels_file().name} has {len(LABELS['columns'])} names")
    return chosen


def start_labels():
    """Write the labels file to translate, once; an existing translation is kept."""
    if not labels_file().is_file():
        migration.write_json(labels_file(), LABELS)
    return labels_file()


def load():
    return migration.read_json(file(), {'changes': [], 'none': None})


def add(path, kind, what, old='', new='', why=''):
    if path != '*' and not path.startswith('/'):
        raise migration.StepError('PATH starts with /, or is * for the whole site')
    if kind not in KINDS:
        raise migration.StepError(f"KIND is one of: {', '.join(KINDS)}")
    if not what.strip():
        raise migration.StepError('Say what was changed')
    log = load()
    row = {'path': path, 'kind': kind, 'what': what.strip(), 'old': old.strip(), 'new': new.strip(), 'why': why.strip()}
    if row in [{key: item[key] for key in row} for item in log['changes']]:
        return len(log['changes'])
    log['changes'].append({**row, 'at': datetime.date.today().isoformat()})
    log['none'] = None
    migration.write_json(file(), log)
    return len(log['changes'])


def none(why):
    log = load()
    if log['changes']:
        raise migration.StepError(f"The log has {len(log['changes'])} changes")
    if not why.strip():
        raise migration.StepError('Say how you know that nothing was changed')
    migration.write_json(file(), {'changes': [], 'none': why.strip()})


def remove(number):
    log = load()
    if not 1 <= number <= len(log['changes']):
        raise migration.StepError(f"The log has {len(log['changes'])} changes")
    log['changes'].pop(number - 1)
    migration.write_json(file(), log)


def problems():
    """What the log still lacks. Checks, no opinions about the changes."""
    log = load()
    if not log['changes'] and not log.get('none'):
        return ['the content change log is empty; add the changes, or say why there are none']
    logged = {row['path'] for row in log['changes']}
    accepted = migration.read_json(migration.folder() / 'accepted.json', {})
    without = [] if '*' in logged else sorted(path for path in accepted if path not in logged)
    found = [f'{path} has an accepted difference that is not in the content change log' for path in without]
    # A picture whose text was written out on the page is content in another form.
    reformatted = {row['path'] for row in log['changes'] if row['kind'] == 'reformatted'}
    pictures = [row for row, choice in text_pictures.by_key().values() if choice in ('text', 'both')]
    found += [f"{row['path']} has a picture whose text was written out ({row['src']}), but no reformatted row"
              for row in pictures if row['path'] not in reformatted and '*' not in reformatted]
    return found


def write():
    text = labels()
    log, lines = load(), [f"# {text['title']}", '', text['intro'], '']
    cell = lambda value: value.replace('|', '\\|').replace('\n', ' ')
    for kind, title in text['kinds'].items():
        rows = [(number, row) for number, row in enumerate(log['changes'], 1) if row['kind'] == kind]
        if rows:
            lines += [f'## {title}', '', '| ' + ' | '.join(text['columns']) + ' |', '| ' + ' | '.join('---' for _ in text['columns']) + ' |']
            lines += [f"| {number} | {text['whole_site'] if row['path'] == '*' else row['path']} | " + ' | '.join(cell(row[key]) for key in ('what', 'old', 'new', 'why')) + ' |' for number, row in rows] + ['']
    if not log['changes']:
        lines += [f"{text['nothing']} {log.get('none') or ''}".strip(), '']
    target = migration.folder() / 'content-changes.md'
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text('\n'.join(lines), 'utf8')
    return target


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    new = commands.add_parser('add')
    new.add_argument('path')
    new.add_argument('kind', choices=KINDS)
    new.add_argument('what')
    for name in ('--old', '--new', '--why'):
        new.add_argument(name, default='')
    commands.add_parser('none').add_argument('why')
    commands.add_parser('remove').add_argument('number', type=int)
    commands.add_parser('labels')
    commands.add_parser('write')
    args = parser.parse_args()
    if args.command == 'add':
        print(f'{add(args.path, args.kind, args.what, args.old, args.new, args.why)} changes')
    elif args.command == 'none':
        none(args.why)
    elif args.command == 'remove':
        remove(args.number)
    elif args.command == 'labels':
        print(f'Translate the texts in {start_labels().relative_to(migration.root())} into the owner\'s language, then run write')
    else:
        print(f'See {write().relative_to(migration.root())}')
        for problem in problems():
            print(f'Missing: {problem}')
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except migration.StepError as error:
        raise SystemExit(str(error))
