"""Pictures with text on the old site, such as a price list, a timetable, a poster,
sales text or a press cutting, and what the owner wants done with them.

  text_pictures.py add PATH SRC KIND ["WHAT IT SAYS"]   a picture you saw on an old page
  text_pictures.py list                                 the list to show the owner
  text_pictures.py choose keep|text|both "OWNER" [--picture SRC]
                                                        the owner's answer, for the whole site or one picture
  text_pictures.py asked "OWNER"                        asked, but no answer: keep applies

KIND is price_list, timetable, poster, sales_text, press_cutting or other. The choices:

  keep  the same file, not cropped; its text is not written out on the page
  text  its text becomes text or a table on the page, and the picture goes
  both  the picture stays, and its text is also written out on the page

Add the pictures while you look at the pages (step 2), and ask the owner once, before
the prototype; write_pages.py waits for that. Without an answer, keep applies. Whatever
the choice, the alt text holds all of the picture's text, and a picture that stays links
to its full size. Write the answer in brief/migration.md, and log every picture whose
text you wrote out with content_changes.py add PATH reformatted. It never reads or
writes the CMS; verify_migration.py compares the new pages with the answer.
"""
import argparse
import datetime
import re
import urllib.parse
import migration

KINDS = ('price_list', 'timetable', 'poster', 'sales_text', 'press_cutting', 'other')
CHOICES = ('keep', 'text', 'both')


def file():
    return migration.folder() / 'text-pictures.json'


def load():
    return migration.read_json(file(), {'pictures': [], 'site': None, 'per_picture': {}, 'asked': None})


def media_key(url):
    """A file's name without folder, size, variant and type, so copies of one picture match."""
    base = urllib.parse.unquote(urllib.parse.urlsplit(str(url or '')).path.rsplit('/', 1)[-1]).lower()
    base = re.sub(r'\.[a-z0-9]{2,5}$', '', base)
    return re.sub(r'(?:-\d+x\d+|-scaled|-e\d{10,}|@\dx|-\d{2,4}w)+$', '', base)


def add(path, src, kind, says=''):
    if not path.startswith('/'):
        raise migration.StepError('PATH is the old address and starts with /')
    if kind not in KINDS:
        raise migration.StepError(f"KIND is one of: {', '.join(KINDS)}")
    if not media_key(src):
        raise migration.StepError('SRC is the address of the picture on the old page')
    data = load()
    if not any(row['path'] == path and media_key(row['src']) == media_key(src) for row in data['pictures']):
        data['pictures'].append({'path': path, 'src': src, 'kind': kind, 'says': says.strip()})
        migration.write_json(file(), data)
    return len(data['pictures'])


def choose(choice, by, picture=None):
    if choice not in CHOICES:
        raise migration.StepError(f"The choice is one of: {', '.join(CHOICES)}")
    if not by.strip():
        raise migration.StepError('Name the owner who answered')
    data = load()
    if picture:
        if not any(media_key(row['src']) == media_key(picture) for row in data['pictures']):
            raise migration.StepError(f'{picture} is not in the list; add it first')
        data['per_picture'][media_key(picture)] = choice
    else:
        data['site'] = choice
    data['asked'] = {'by': by.strip(), 'at': datetime.date.today().isoformat()}
    migration.write_json(file(), data)


def asked(by):
    if not by.strip():
        raise migration.StepError('Name the owner who was asked')
    data = load()
    data['asked'] = {'by': by.strip(), 'at': datetime.date.today().isoformat()}
    migration.write_json(file(), data)


def choice_of(src, data=None):
    """What happens to a picture: its own answer, the answer for the site, otherwise keep."""
    data = data or load()
    return data['per_picture'].get(media_key(src)) or data['site'] or 'keep'


def by_key(data=None):
    """{media key: (picture, choice)} of every listed picture."""
    data = data or load()
    return {media_key(row['src']): (row, choice_of(row['src'], data)) for row in data['pictures']}


def unasked():
    """Why the prototype has to wait, or None."""
    data = load()
    if data['pictures'] and not data['asked']:
        return (f"{len(data['pictures'])} pictures with text are listed, and the owner has not been asked what to do with them: "
                'text_pictures.py list, then text_pictures.py choose (or asked)')
    return None


def table():
    data = load()
    lines = [f"Whole site: {data['site'] or 'not answered (keep applies)'}", '', '| Page | Picture | Kind | What it says | Choice |', '| --- | --- | --- | --- | --- |']
    lines += [f"| {row['path']} | {row['src']} | {row['kind']} | {row['says']} | {choice_of(row['src'], data)} |" for row in data['pictures']]
    return '\n'.join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    new = commands.add_parser('add')
    new.add_argument('path')
    new.add_argument('src')
    new.add_argument('kind', choices=KINDS)
    new.add_argument('says', nargs='?', default='')
    commands.add_parser('list')
    answer = commands.add_parser('choose')
    answer.add_argument('choice', choices=CHOICES)
    answer.add_argument('owner')
    answer.add_argument('--picture')
    commands.add_parser('asked').add_argument('owner')
    args = parser.parse_args()
    if args.command == 'add':
        print(f'{add(args.path, args.src, args.kind, args.says)} pictures with text')
    elif args.command == 'choose':
        choose(args.choice, args.owner, args.picture)
    elif args.command == 'asked':
        asked(args.owner)
    else:
        print(table())
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except migration.StepError as error:
        raise SystemExit(str(error))
