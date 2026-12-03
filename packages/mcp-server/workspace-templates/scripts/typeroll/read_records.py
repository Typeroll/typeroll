"""Step 2: try the model's reading rules on the saved pages. No network, no CMS.

Every record gets its fields and body from its saved page. Text that no rule
takes is reported, so nothing is lost unseen. Saves the records under
sources/private/migration/read/ and a summary in qa/migration/reading.json.

A rule is one of, with take = text (default), html, image, link, date or all:
  {"selector": ".role", "take": "text"}   {"after": "Phone"}   {"data": "Event.startDate"}
  {"meta": "image"}   {"record": "name of a field in the public list"}
"""
import argparse
from collections import Counter
import json
from pathlib import Path
import re
import subprocess
import urllib.parse
import migration
from inventory import page_key, seen
from propose_model import TRANSLATE

# Text that most pages of a type share belongs to the template.
SHARED = 0.6


def plain(value):
    return re.sub(r'\s+', ' ', str(value or '')).strip()


def slug_of(text):
    return re.sub(r'[^a-z0-9_-]+', '-', urllib.parse.unquote(text).lower().translate(TRANSLATE)).strip('-')


def plan(model):
    """What to read for every content type: its pages, or the lists that hold its records."""
    types = []
    for entry in model['types']:
        name, rules = entry['content_type'], {key: rule for key, rule in entry['read']['rules'].items() if 'record' not in rule}
        read = {'rules': rules, 'body': entry['read'].get('body'), 'ignore': entry['read'].get('ignore') or []}
        types.append({'name': name, 'read': read, 'items': None, 'paths': sorted(path for path, page in model['pages'].items() if page['type'] == name)})
        for item in model['lists'].values():
            if item['type'] == name and not item['linked']:
                types.append({'name': name, 'read': {**read, 'items': item['selector']}, 'items': item['selector'], 'paths': [item['path']]})
    return [item for item in types if item['paths']]


def run_reader(work):
    folder, answer = migration.private() / 'pages', migration.private() / 'extracted.json'
    answer.unlink(missing_ok=True)
    file = migration.private() / 'extract-plan.json'
    migration.write_json(file, {'types': work, 'folder': str(folder), 'result': str(answer)})
    run = subprocess.run(['node', str(Path(__file__).with_name('extract.cjs')), str(file)], check=False)
    found = migration.read_json(answer)
    if run.returncode or found is None:
        raise migration.StepError('The pages could not be read. Install Playwright (scripts/README.md) and run again')
    return found


def published(page):
    if page.get('published'):
        return page['published']
    return next((item['datePublished'] for item in page['data'] if isinstance(item.get('datePublished'), str)), '')


def about(page):
    """What search engines and sharing see; the same for every kind of page."""
    return {'seo_title': plain(page['title']), 'seo_description': plain(page['description']), 'og_image': page['share_image'], 'noindex': page['noindex'], 'date': published(page)}


def build(model, inventory, reader=run_reader):
    if model['types'] or model['pages']:
        missing = migration.model_problems(model)
        if missing:
            raise migration.StepError('Answer these first: ' + '; '.join(missing))
    rows = {row['path']: row for row in inventory['urls']}
    work = plan(model)
    answers = reader([{'name': str(number), 'read': item['read'], 'pages': [{'key': page_key(rows[path]['url']), 'path': path} for path in item['paths']]}
                      for number, item in enumerate(work)]) if work else {}
    records, problems, left, fields = {}, [], [], {}
    sources = {slug: {record['id']: record for record in migration.read_json(migration.private() / 'records' / f'{slug}.json', [])} for slug in inventory['types']}
    for number, item in enumerate(work):
        entry = next(entry for entry in model['types'] if entry['content_type'] == item['name'])
        wanted = {field['name']: field['type'] for field in entry['fields']}
        texts = Counter(text for answer in answers[str(number)] for text in {text for found in answer['found'] for text in found['left']})
        shared = {text for text, count in texts.items() if len(item['paths']) >= 3 and count >= len(item['paths']) * SHARED}
        for answer in answers[str(number)]:
            row, page = rows[answer['path']], seen(rows[answer['path']]['url'])
            source = sources.get(row.get('source_type'), {}).get(row.get('record'), {}) if not item['items'] else {}
            own = source.get('acf') if isinstance(source.get('acf'), dict) else {}
            if not answer['found']:
                problems.append(f"{item['name']}: {answer['path']} has none of the list")
            for found in answer['found']:
                values = dict(found['fields'])
                for key, rule in entry['read']['rules'].items():
                    if 'record' in rule:
                        value = own.get(rule['record'], source.get(rule['record']))
                        if value not in (None, '', [], {}) and not (value is False and wanted.get(key) != 'boolean'):
                            values[key] = value
                title = plain(values.pop('title', '')) or (plain(page['title']) if not item['items'] else '')
                where = answer['path'] + (f' ({title})' if item['items'] else '')
                problems += [f"{item['name']}: {where}: {text}" for text in found['problems']]
                if not title:
                    problems.append(f"{item['name']}: {where} has no title; set read.rules.title")
                texts = {plain(value) for value in values.values() if isinstance(value, (str, int, float))}
                rest = [text for text in found['left'] if text not in shared and text not in texts]
                if rest and not entry['read'].get('left_ok'):
                    left.append({'type': item['name'], 'path': where, 'words': sum(len(text.split()) for text in rest)})
                fields.setdefault(item['name'], Counter()).update(key for key, value in values.items() if value not in (None, '', []))
                slug = slug_of(title) if item['items'] else slug_of(answer['path'].rstrip('/').rsplit('/', 1)[-1])
                records.setdefault(item['name'], []).append({
                    'slug': slug or 'record', 'path': None if item['items'] else answer['path'], 'title': title, 'body': found['body'],
                    'fields': {key: value for key, value in values.items() if key in wanted}, 'left': rest, **({'date': ''} if item['items'] else about(page))})
    for entry in model['types']:
        name = entry['content_type']
        rows_of = records.setdefault(name, [])
        used = set()
        for record in rows_of:
            # The same order every time, so a second run finds the same record.
            base, number = f"{name}-{record['slug']}".replace('_', '-')[:90], 2
            record['id'] = base
            while record['id'] in used:
                record['id'], number = f'{base}-{number}', number + 1
            used.add(record['id'])
        if rows_of:
            problems += [f"{name}: no page gave a value for {field['name']}" for field in entry['fields'] if not fields[name][field['name']]]
        migration.write_json(migration.private() / 'read' / f'{name}.json', rows_of)
    summary = {name: {'records': len(found), 'fields': dict(fields.get(name, {}))} for name, found in sorted(records.items())}
    ok = not problems and not left
    migration.write_json(migration.folder() / 'reading.json', {'ok': ok, 'model': migration.subject('model'), 'types': summary, 'problems': problems, 'text_left': left})
    return ok, {'types': summary, 'problems': problems[:40], 'text_left': left[:40]}


def main():
    argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter).parse_args()
    model = migration.result('model')
    if not model:
        raise migration.StepError('No model yet. Run propose_model.py')
    ok, summary = build(model, migration.result('inventory'))
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if summary['text_left']:
        print('Text was left over: the pages are listed, the text is under "left" in sources/private/migration/read/. Add a rule or a field, list the part under '
              'read.ignore if it belongs to the template, or say in read.left_ok why it may go.')
    return 0 if ok else 1


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except migration.StepError as error:
        raise SystemExit(str(error))
