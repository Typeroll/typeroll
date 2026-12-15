"""Migration steps and their saved results. Read-only towards the CMS.

  migration.py status                   what is done and what comes next
  migration.py approve model "NAME"     record the owner's approval of the content model
  migration.py approve prototype "NAME" record the owner's approval of the prototype pages
  migration.py handover                 read the launch report and write the last result

Every step saves qa/migration/<step>.json. A step refuses to start until the
step before it has a result that passed, and an approval is void when what was
approved changes. Page text and HTML stay in the ignored sources/private/.
"""
import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import tempfile

STEPS = ('inventory', 'model', 'prototype', 'import', 'compare', 'handover')
APPROVED = ('model', 'prototype')
NEXT = {
    'inventory': 'python3 scripts/typeroll/inventory.py https://old-site.example',
    'model': 'python3 scripts/typeroll/pages.py next until every page has an answer (pages.py start makes the worksheet once), then: migration.py approve model "OWNER"',
    'prototype': 'make one page of every kind, python3 scripts/typeroll/write_pages.py prototype PATH ... --apply, let the owner see it, then: migration.py approve prototype "OWNER"',
    'import': 'make the other pages, then: python3 scripts/typeroll/write_pages.py all --apply',
    'compare': 'look at every new page (pages.py checked), then: python3 scripts/typeroll/verify_migration.py https://test-address.example',
    'handover': 'python3 scripts/typeroll/content_changes.py write, read the log and complete it, then: python3 scripts/typeroll/migration.py handover',
}


class StepError(RuntimeError):
    pass


def root():
    for directory in (Path.cwd(), *Path.cwd().parents):
        if (directory / 'typeroll.json').is_file():
            return directory
    raise StepError('Run from a workspace containing typeroll.json')


def folder():
    return root() / 'qa' / 'migration'


def private():
    return root() / 'sources' / 'private' / 'migration'


def write_json(path, value):
    """Whole file or nothing: an interrupted run never leaves half a result."""
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, name = tempfile.mkstemp(dir=path.parent, prefix='.' + path.name)
    with os.fdopen(handle, 'w', encoding='utf8') as file:
        json.dump(value, file, ensure_ascii=False, indent=2, sort_keys=True)
        file.write('\n')
    os.replace(name, path)


def read_json(path, default=None):
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text('utf8'))
    except ValueError:
        raise StepError(f'{path.name} is not valid JSON; restore it before continuing') from None


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def result(step):
    return read_json(folder() / f'{step}.json')


def save(step, ok, **data):
    """Save a step's result, tied to the results of the steps it was built on."""
    before = STEPS[:STEPS.index(step)]
    write_json(folder() / f'{step}.json', {
        'step': step, 'ok': bool(ok), 'finished_at': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'),
        'built_on': {name: subject(name) for name in before if result(name)}, **data})


def subject(step):
    """What a later step depends on. A new date alone changes nothing."""
    value = result(step) or {}
    return digest({key: item for key, item in value.items() if key not in ('finished_at', 'approval', 'built_on')})


def approval_error(step):
    approval = (result(step) or {}).get('approval') or {}
    if not approval.get('by'):
        return f'The {step} is not approved by the owner yet'
    if approval.get('subject') != subject(step):
        return f'The {step} changed after it was approved; ask the owner again'
    return None


def problem(step):
    """Why this step does not count as done, or None."""
    value = result(step)
    if not value:
        return f'{step} has no saved result'
    if not value.get('ok'):
        return f'{step} did not pass'
    for name, stamp in (value.get('built_on') or {}).items():
        if stamp != subject(name):
            return f'{step} is older than the current {name}; run it again'
    return approval_error(step) if step in APPROVED else None


def require(step):
    """Every step before this one must be done."""
    for name in STEPS[:STEPS.index(step)]:
        reason = problem(name)
        if reason:
            raise StepError(f'Not ready for {step}: {reason}. Next: {NEXT[name]}')


def approve(step, by):
    if step not in APPROVED:
        raise StepError('Only the model and the prototype are approved')
    if not by.strip():
        raise StepError('Write the name of the owner who approved it')
    value = result(step)
    if not value or not value.get('ok'):
        raise StepError(f'{step} has no result that passed yet')
    if step == 'model':
        problems = model_problems(value)
        if problems:
            raise StepError('The model cannot be approved yet: ' + '; '.join(problems))
    # A step built on something that has changed cannot be approved either.
    for name, stamp in (value.get('built_on') or {}).items():
        if stamp != subject(name):
            raise StepError(f'{step} is older than the current {name}; run it again')
    value['approval'] = {'by': by.strip(), 'at': datetime.date.today().isoformat(), 'subject': subject(step)}
    write_json(folder() / f'{step}.json', value)


# Every page has these already (PAGE_BUILTIN_FIELDS in Typeroll); a content type cannot add them.
PAGE_FIELDS = {
    'id', 'title', 'slug', 'path', 'parent', 'sort_order', 'template', 'content_type', 'fields', 'body', 'blocks',
    'content_mode', 'html_content', 'status', 'breadcrumb_label', 'seo_title', 'append_seo_suffix', 'footer_spacing', 'seo_description', 'og_title', 'og_description', 'og_image',
    'seo_image_alt', 'canonical_url', 'noindex', 'nofollow', 'alternates', 'lastmod_override', 'json_ld', 'kind', 'schema_type',
    'service', 'author', 'language', 'image_sizes_default', 'old_wp_url', 'ai_generated', 'date_published',
    'date_updated', 'publish_at', 'unpublish_at', 'custom_css', 'own_page',
}


def model_problems(model):
    """What the model still lacks before the owner can be asked. Checks, no opinions about content."""
    found, pages = [], model.get('pages') or {}
    entries = {entry['content_type']: entry for entry in model.get('types') or []}
    if not pages:
        found.append('it lists no pages')
    without = sum(1 for page in pages.values() if not page.get('type'))
    if without:
        found.append(f'{without} pages have no answer; run pages.py next')
    for path, page in pages.items():
        if page['type'] not in (None, 'page', 'skip', 'ask', *entries):
            found.append(f"{path} has the unknown type {page['type']}")
        if page['type'] and not page['saw'].strip():
            found.append(f'{path} has an answer but nothing says what was seen')
        if page['type'] == 'ask':
            found.append(f"ask the owner about {path}: {page['saw']}, then note their answer")
        if page['type'] == 'skip' and not page.get('to'):
            found.append(f'{path} is skipped without saying where its address goes; note it again with --to')
    for name, entry in entries.items():
        own = [page for page in pages.values() if page['type'] == name]
        fields = [field.get('name') for field in entry.get('fields') or []]
        if len(fields) != len(set(fields)):
            found.append(f'{name} has two fields with one name')
        found += [f'{name}: {field} is already a field of every page; remove it, or use another name' for field in fields if field in PAGE_FIELDS]
        if own and entry.get('own_pages', True):
            if len(own) >= 3 and not entry.get('template') and not str(entry.get('why') or '').strip():
                found.append(f'{name} has {len(own)} pages and no template; add one, or write why')
            if not entry.get('route_template'):
                found.append(f'{name} has no route_template; set one, or own_pages to false for records without pages')
        found += [f"{name}: {field['name']} points at records, so it needs ref_content_type" for field in entry.get('fields') or []
                  if field.get('type') in ('page_ref', 'page_ref_list') and field.get('ref_content_type') not in entries]
    return found


def status():
    rows = []
    for step in STEPS:
        reason = problem(step)
        rows.append({'step': step, 'done': reason is None, **({'why': reason, 'next': NEXT[step]} if reason else {})})
        if reason:
            break
    return rows


def version_warning():
    """Say so when these files are older than the Typeroll they talk to."""
    import trlib
    ours = (read_json(root() / 'typeroll.lock.json') or {}).get('generator_version')
    if not os.environ.get('TYPEROLL_API_KEY'):
        return 'Versions were not compared: TYPEROLL_API_KEY is not set'
    theirs = trlib.server_version()
    number = lambda value: [int(part) for part in str(value).split('.')[:3] if part.isdigit()]
    if ours and theirs and number(ours) < number(theirs):
        return f'These files are from {ours}, Typeroll is {theirs}. Run: npx @typeroll/mcp-server@{theirs} init . --update'
    return None if ours and theirs else 'The version of these files or of Typeroll is unknown'


def handover():
    import trlib
    import content_changes
    require('handover')
    missing = content_changes.problems()
    if missing:
        raise StepError('; '.join(missing) + '. Next: content_changes.py add')
    content_changes.write()
    report = trlib.call('get_migration_launch_report')
    imported, compared = result('import'), result('compare')
    failed_media = imported.get('failed_media') or []
    ok = bool(report.get('launch_ready')) and not failed_media
    save('handover', ok, launch_ready=bool(report.get('launch_ready')), issues=report.get('issues') or [],
         warnings=report.get('warnings') or [], pages=imported.get('counts') or {}, failed_media=failed_media,
         compare=compared.get('summary') or {})
    lines = ['# Handover', '', f"Launch ready: {'yes' if ok else 'no'}", '', '## Stops launch', '',
             *([f"- {item['id']}: {item['detail']}" for item in report.get('issues') or []] or ['- nothing']),
             *[f'- media not copied: {url}' for url in failed_media], '', '## Worth fixing', '',
             *([f"- {item['id']}: {item['detail']}" for item in report.get('warnings') or []] or ['- nothing']), '',
             'What changed in the content: qa/migration/content-changes.md', '',
             'This report publishes nothing and changes no DNS. Both need the owner\'s approval.', '']
    (folder() / 'handover.md').write_text('\n'.join(lines), 'utf8')
    return ok


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('status')
    commands.add_parser('handover')
    approval = commands.add_parser('approve')
    approval.add_argument('step', choices=APPROVED)
    approval.add_argument('by')
    args = parser.parse_args()
    if args.command == 'approve':
        approve(args.step, args.by)
    if args.command == 'handover':
        ok = handover()
        print('See qa/migration/handover.md')
        return 0 if ok else 1
    print(json.dumps(status(), ensure_ascii=False, indent=2))
    warning = version_warning() if args.command == 'status' else None
    if warning:
        print(warning)
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except StepError as error:
        raise SystemExit(str(error))
