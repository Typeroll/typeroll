"""The log of what a migration changed in the content, compared with the old site.

  content_changes.py add PATH KIND "WHAT" [--old TEXT] [--new TEXT] [--why TEXT]
  content_changes.py none "WHY"      nothing was changed, and how you know
  content_changes.py remove NUMBER   take back a row that is wrong
  content_changes.py write           writes qa/migration/content-changes.md for the owner

PATH is the old address, a new page's address, or "*" for the whole site. KIND:

  corrected    a typing error or a wrong fact was put right
  rewritten    the words are new
  left_out     text, a picture, a file, a person or a page is not on the new site
  added        something the old site did not have
  moved        the content is on another page, or a page became another kind
  reformatted  same content in another form, such as a picture of text that became text
  check        kept as it was, but looks wrong or out of date: the owner decides

Write the row when you make the change. The log is for the owner, and for their client:
say what was changed in plain words. It never reads or writes the CMS.
"""
import argparse
import datetime
import migration

KINDS = {
    'check': 'To check: unchanged, but looks wrong or out of date',
    'corrected': 'Corrected',
    'rewritten': 'Rewritten',
    'left_out': 'Left out',
    'added': 'Added',
    'moved': 'Moved',
    'reformatted': 'Same content in another form',
}


def file():
    return migration.folder() / 'content-changes.json'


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
    return [f'{path} has an accepted difference that is not in the content change log' for path in without]


def write():
    log, lines = load(), ['# Content changes', '', 'What differs from the old website. Everything else was moved as it was.', '']
    cell = lambda text: text.replace('|', '\\|').replace('\n', ' ')
    for kind, title in KINDS.items():
        rows = [(number, row) for number, row in enumerate(log['changes'], 1) if row['kind'] == kind]
        if rows:
            lines += [f'## {title}', '', '| No. | Page | What | Old | New | Why |', '| --- | --- | --- | --- | --- | --- |']
            lines += [f"| {number} | {'The whole site' if row['path'] == '*' else row['path']} | " + ' | '.join(cell(row[key]) for key in ('what', 'old', 'new', 'why')) + ' |' for number, row in rows] + ['']
    if not log['changes']:
        lines += [f"Nothing was changed. {log.get('none') or ''}".strip(), '']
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
    commands.add_parser('write')
    args = parser.parse_args()
    if args.command == 'add':
        print(f'{add(args.path, args.kind, args.what, args.old, args.new, args.why)} changes')
    elif args.command == 'none':
        none(args.why)
    elif args.command == 'remove':
        remove(args.number)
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
