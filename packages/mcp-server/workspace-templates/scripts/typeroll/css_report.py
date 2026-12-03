"""List the site's CSS and every value outside its design system, with a reason.

Uses the platform's own audit (lint_design_tokens) and saves
qa/migration/css.json. Write why a deviation stays in
qa/migration/css-reasons.json, by place or by value:
{"site": "...", "page:about": "...", "#1a2b3c": "..."}. Changes nothing.
"""
import argparse
import json
import migration
import trlib


def report(reasons):
    settings = trlib.call('read_site_settings')
    css = settings.get('settings', settings).get('custom_css') or ''
    audit = trlib.call('lint_design_tokens')
    grouped = {}
    for finding in [*audit.get('findings', []), *audit.get('css_findings', [])]:
        source = finding.get('source') or 'site'
        key = (source, finding['code'], str(finding.get('value', '')))
        row = grouped.setdefault(key, {'place': source, 'code': finding['code'], 'value': str(finding.get('value', '')),
                                       'suggestions': finding.get('suggestions') or [], 'used': 0,
                                       'reason': reasons.get(source) or reasons.get(str(finding.get('value', ''))) or ''})
        row['used'] += 1
    rows = sorted(grouped.values(), key=lambda row: (bool(row['reason']), row['place'], row['code'], row['value']))
    if css.strip():
        rows.insert(0, {'place': 'site', 'code': 'site_css', 'value': f'{len(css)} characters', 'suggestions': [], 'used': 1, 'reason': reasons.get('site', '')})
    return {'site_css': css, 'rows': rows, 'without_reason': sum(not row['reason'] for row in rows)}


def main():
    argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter).parse_args()
    data = report(migration.read_json(migration.folder() / 'css-reasons.json', {}))
    migration.write_json(migration.folder() / 'css.json', data)
    open_rows = [row for row in data['rows'] if not row['reason']]
    print(json.dumps({'rows': len(data['rows']), 'without_reason': open_rows}, ensure_ascii=False, indent=2))
    return 1 if open_rows else 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except migration.StepError as error:
        raise SystemExit(str(error))
