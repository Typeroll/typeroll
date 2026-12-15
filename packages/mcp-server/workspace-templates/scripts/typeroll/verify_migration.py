"""Step 5: compare the published test site with the old site. One report.

  verify_migration.py https://test-address.example [--no-browser] [--no-layout] [--strict-layout]

Checks addresses, redirects, texts, main headings, references to the old host
and to private addresses, videos and files of every page, and in a browser the
size of images plus sample pages of every type at two widths. The sample pages
are also compared with the old site element by element at four widths: position,
size, font size, line height and the gap to the element above, with side-by-side
pictures in qa/reports/migration/layout/. Reads only.
Saves qa/migration/compare.json and compare.md; pages are cached privately.
"""
import argparse
import concurrent.futures
import difflib
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import subprocess
import urllib.parse
import check_assets
import inventory as inventory_step
import migration
import pacing
import text_pictures
from check_url_parity import fetch, origin, probe
from compare_text import Text

WIDTHS = ('390', '1280')
# The element-level layout comparison with the old site; tolerances are in verify_migration.cjs.
LAYOUT_WIDTHS = (390, 768, 1024, 1440)
LAYOUT_REPORT = 'qa/reports/migration/layout.json'
LAYOUT_NAMES = {'x': 'left', 'y': 'top', 'width': 'width', 'height': 'height', 'font_size': 'font size', 'line_height': 'line height', 'gap': 'gap above'}
# Addresses that work only for a signed-in editor or for a short while.
PRIVATE = re.compile(r'(?:/api/(?:v1/|media/|preview)|[?&](?:X-Amz-Signature|preview_token|token)=|localhost|127\.0\.0\.1)', re.I)
SKIP_TAGS = {'script', 'style', 'noscript', 'svg', 'template', 'nav', 'form', 'iframe'}
# Part of the page's frame, except inside its main content.
FRAME = {'header', 'footer'}


class Content(Text):
    """The words of a published page: no menu, no site header or footer, no forms."""

    def __init__(self):
        super().__init__()
        self.in_main, self.frame = 0, []

    def handle_starttag(self, tag, attrs):
        if tag == 'main':
            self.in_main += 1
        if tag in FRAME:
            self.frame.append(not self.in_main)
        if tag in SKIP_TAGS or tag in FRAME and not self.in_main:
            self.skip += 1
        self.words.append(' ')

    def handle_endtag(self, tag):
        if tag == 'main':
            self.in_main = max(0, self.in_main - 1)
        if tag in SKIP_TAGS or tag in FRAME and self.frame and self.frame.pop():
            self.skip = max(0, self.skip - 1)
        self.words.append(' ')


class Seen(Text):
    """The words of a saved page as the visitor saw them: marks say what was hidden or frame."""
    VOID = {'area', 'br', 'col', 'embed', 'hr', 'img', 'input', 'source', 'track', 'wbr'}

    def handle_starttag(self, tag, attrs):
        if tag in self.VOID:
            self.words.append(' ')
        elif self.skip or tag in SKIP_TAGS or any(name in ('data-tr-hidden', 'data-tr-chrome') for name, _ in attrs):
            self.skip += 1
        self.words.append(' ')

    def handle_endtag(self, tag):
        if self.skip and tag not in self.VOID:
            self.skip -= 1
        self.words.append(' ')


class Pictures(HTMLParser):
    """The pictures of a published page: file, alt text and the link around them."""

    def __init__(self, base):
        super().__init__(convert_charrefs=True)
        self.base, self.found, self.links = base, [], []

    def handle_starttag(self, tag, attrs):
        data = dict(attrs)
        if tag == 'a':
            self.links.append(data.get('href'))
        if tag == 'source' and data.get('srcset'):
            self.found += [{'src': urllib.parse.urljoin(self.base, item.split()[0]), 'alt': None, 'href': None} for item in data['srcset'].split(',') if item.strip()]
        if tag == 'img':
            src = data.get('src') or data.get('data-src') or ''
            href = next((link for link in reversed(self.links) if link), None)
            self.found.append({'src': urllib.parse.urljoin(self.base, src), 'alt': (data.get('alt') or '').strip(), 'href': href and urllib.parse.urljoin(self.base, href)})

    def handle_endtag(self, tag):
        if tag == 'a' and self.links:
            self.links.pop()


def compare_pictures(old, after, final, media):
    """(problems, notes) about the pictures of the old page on the new one.
    media: {'moved': {old key: new key}, 'text': {key: (picture, choice)}} from the journal and text_pictures.py."""
    moved, text = media.get('moved') or {}, media.get('text') or {}
    parser = Pictures(final)
    parser.feed(after)
    new = {}
    for picture in parser.found:
        key = text_pictures.media_key(picture['src'])
        # An <img> says more than a <source> of the same picture: its alt text and link.
        if key not in new or new[key]['alt'] is None:
            new[key] = picture
    problems, missing, kept_missing, done = [], [], [], set()
    for item in old.get('outline') or []:
        src = str(item.get('src') or '')
        key = text_pictures.media_key(src)
        if item.get('kind') not in ('image', 'picture') or not key or src.startswith('data:') or key in done:
            continue
        done.add(key)
        shown = new.get(key) or new.get(moved.get(key))
        listed = text.get(key)
        if listed and listed[1] == 'text':
            if shown:
                problems.append(f'a picture with text is still a picture, though the owner chose text: {src}')
        elif not shown:
            (kept_missing if listed else missing).append(src)
        elif listed:
            if not shown['alt']:
                problems.append(f'a picture with text has no alt text: {src}')
            if not shown['href'] or text_pictures.media_key(shown['href']) not in (key, moved.get(key)):
                problems.append(f'a picture with text does not link to its full size: {src}')
    if kept_missing:
        problems.insert(0, f'{len(kept_missing)} pictures with text missing, which the owner chose to keep, such as {kept_missing[0]}')
    notes = [f'{len(missing)} pictures of the old page are not here, such as {missing[0]}'] if missing else []
    return problems, notes


def seen_words(source):
    parser = Seen()
    parser.feed(source)
    return re.findall(r'\w+', ''.join(parser.words).lower())


def words(source):
    parser = Content()
    parser.feed(source)
    return re.findall(r'\w+', ''.join(parser.words).lower())


def text_difference(before, after):
    """Phrases that disappeared or were added, and the share that is the same."""
    old, new = seen_words(before), words(after)
    matcher = difflib.SequenceMatcher(None, old, new, autojunk=False)
    gone, added = [], []
    for kind, a, b, c, d in matcher.get_opcodes():
        if kind in ('delete', 'replace'):
            gone.append(' '.join(old[a:b]))
        if kind in ('insert', 'replace'):
            added.append(' '.join(new[c:d]))
    kept = sum(block.size for block in matcher.get_matching_blocks())
    return {'words': len(old), 'kept': kept, 'missing': [item for item in gone if item][:20], 'added': [item for item in added if item][:20]}


def host(url):
    return (urllib.parse.urlsplit(url).hostname or '').lower().removeprefix('www.')


def video_id(url):
    found = re.search(r'(?:embed/|v=|youtu\.be/|shorts/|video/|vimeo\.com/)([\w-]{6,})', url)
    return found.group(1) if found else urllib.parse.urlsplit(url).path.rsplit('/', 1)[-1]


def check_page(row, source, target, old, kind=None, media=None):
    """Everything about one old address, without a browser."""
    url = target + row['path']
    answer = probe(url, expected_page=False)
    item = {'path': row['path'], 'type': kind, 'problems': [], 'notes': []}
    if not answer.get('ok'):
        item['problems'].append(f"answers {answer.get('status') or answer.get('error')}")
        return item, None
    final = answer['final_url']
    if host(final) != host(target):
        item['problems'].append('redirects to another site: ' + final)
        return item, None
    if answer['hops']:
        item['redirects_to'] = urllib.parse.urlsplit(final).path
    if kind == 'skip':
        return item, None
    if row['status'] in (301, 302, 307, 308):
        if not answer['hops']:
            item['notes'].append('was a redirect, is now a page')
        return item, None
    status, _, body = fetch(final)
    if status != 200:
        item['problems'].append(f'answers {status}')
        return item, None
    after = body.decode('utf8', 'replace')
    page = inventory_step.Page(final)
    page.feed(after)
    if page.h1 != 1:
        item['problems'].append(f'{page.h1} main headings (h1)')
    links = page.links | page.media
    old_links = sorted(link for link in links if host(link) == host(source) != host(target))
    if old_links:
        item['problems'].append(f'{len(old_links)} links or files on the old site, such as {old_links[0]}')
    private = sorted(link for link in links if PRIVATE.search(link))
    if private:
        item['problems'].append(f'{len(private)} addresses visitors cannot open')
    if re.search(r'\{\{\s*(?:page|item|props|content_type)\.', after):
        item['problems'].append('shows an unresolved field')
    # A video can wait for a click, so the published page is searched as text.
    lost = [video for video in sorted(old['videos']) if video_id(video) not in after]
    if lost:
        item['problems'].append(f'{len(lost)} videos missing, such as {lost[0]}')
    if not item.get('redirects_to') and old['html']:
        difference = text_difference(old['html'], after)
        item['text'] = {'words': difference['words'], 'kept': difference['kept']}
        if difference['missing']:
            item['problems'].append(f"text missing ({difference['words'] - difference['kept']} words)")
            item['missing_text'] = difference['missing']
        if difference['added']:
            item['notes'].append('text added')
            item['added_text'] = difference['added']
    if old['forms'] > page.forms:
        item['notes'].append('fewer forms than before')
    if not item.get('redirects_to'):
        problems, notes = compare_pictures(old, after, final, media or {})
        item['problems'] += problems
        item['notes'] += notes
    parser = check_assets.Assets(final)
    parser.feed(after)
    return item, parser.urls


def samples(rows):
    """Two pages of every type: the ones with most and least text."""
    chosen = {}
    for row in rows:
        if row['text_words'] is not None:
            chosen.setdefault(row['type'] or 'other', []).append(row)
    picked = []
    for found in chosen.values():
        found.sort(key=lambda row: row['text_words'])
        picked += {row['path']: row for row in (found[0], found[-1])}.values()
    return sorted(row['path'] for row in picked)


def browse(target, paths, sample, layout_pages=None):
    """Problems per path, and the layout comparison of layout_pages ([{path, source}]) or None."""
    out = migration.root() / 'qa' / 'reports' / 'migration'
    out.mkdir(parents=True, exist_ok=True)
    plan = migration.private() / 'browse.json'
    answer = migration.private() / 'browse-result.json'
    layout_file = migration.root() / LAYOUT_REPORT
    for stale in (answer, layout_file):
        stale.unlink(missing_ok=True)
    layout = None if layout_pages is None else {'widths': list(LAYOUT_WIDTHS), 'pages': layout_pages, 'out': str(out / 'layout'), 'result': str(layout_file)}
    migration.write_json(plan, {'origin': target, 'paths': paths, 'sample': sample, 'widths': [int(width) for width in WIDTHS], 'out': str(out), 'result': str(answer), 'layout': layout})
    run = subprocess.run(['node', str(Path(__file__).with_name('verify_migration.cjs')), str(plan)], check=False)
    found = migration.read_json(answer)
    compared = None if layout is None else migration.read_json(layout_file)
    if run.returncode or found is None or layout is not None and compared is None:
        raise migration.StepError('The browser check did not finish. Install Playwright (scripts/README.md) and run again')
    return found, compared


def describe_element(element):
    changes = element.get('changes') or {name: element['delta'][name] for name in element.get('flags', [])}
    shown = ', '.join(f"{LAYOUT_NAMES.get(name, name)} {value:+g} px" for name, value in changes.items())
    return f"{element['tag']} \"{element['label'][:40]}\" ({shown})"


def layout_findings(layout, strict=False):
    """Turn the element-level layout comparison into notes, or problems when strict, per path,
    plus a summary for compare.json and lines for compare.md. A page that was not compared
    is never counted as matching: it is a note, and a problem when strict."""
    per_path, lines = {}, []
    summary = {'widths': layout.get('widths') or [], 'tolerances': layout.get('tolerances') or {}, 'strict': bool(strict),
               'compared': 0, 'not_compared': 0, 'with_differences': 0, 'matched': 0, 'differing': 0,
               'unmatched_source': 0, 'unmatched_target': 0, 'by_property': {}, 'report': LAYOUT_REPORT}
    for entry in layout.get('pages') or []:
        found = per_path.setdefault(entry['path'], {'problems': [], 'notes': []})
        target = found['problems'] if strict else found['notes']
        where = f"{entry['path']} at {entry['width']} px"
        result = entry.get('result')
        if not result:
            summary['not_compared'] += 1
            reason = entry.get('error') or 'no result'
            target.append(f"layout not compared ({entry['width']} px: {reason})")
            lines.append(f'- {where}: not compared, {reason}')
            continue
        counts = result['counts']
        summary['compared'] += 1
        for name in ('matched', 'differing', 'unmatched_source', 'unmatched_target'):
            summary[name] += counts[name]
        for name, value in (result.get('by_property') or {}).items():
            summary['by_property'][name] = summary['by_property'].get(name, 0) + value
        line = f"- {where}: {counts['matched']} of {counts['source']} elements matched"
        if not counts['differing'] and not counts['unmatched_source'] and not counts['unmatched_target']:
            lines.append(line + ', no differences beyond the tolerances')
            continue
        summary['with_differences'] += 1
        if counts['differing']:
            flagged = ', '.join(f"{LAYOUT_NAMES.get(name, name)} {value}" for name, value in result['by_property'].items() if value)
            line += f"; {counts['differing']} differ ({flagged})"
            example = (result.get('largest') or [None])[0]
            drift = result.get('first_drift')
            text = f"layout differs from the old site ({entry['width']} px: {counts['differing']} elements"
            text += f", such as {describe_element(example)})" if example else ')'
            target.append(text)
            if drift:
                line += f"; first moves at {drift['tag']} \"{drift['label'][:40]}\" (top {drift['y']:+g} px)"
            if example:
                line += '; largest: ' + '; '.join(describe_element(item) for item in result['largest'][:3])
        if counts['unmatched_source']:
            first = result['unmatched']['source'][0]
            target.append(f"old page elements not found ({entry['width']} px: {counts['unmatched_source']}, such as {first['tag']} \"{first['label'][:40]}\")")
            line += f"; {counts['unmatched_source']} old elements not found"
        if counts['unmatched_target']:
            line += f"; {counts['unmatched_target']} new elements not on the old page"
        if entry.get('screenshot'):
            line += f"; picture: qa/reports/migration/{entry['screenshot']}"
        lines.append(line)
    return per_path, summary, lines


def accepted(root):
    """Differences the owner accepted: {"/path": ["part of the problem", ...]} with "*" for every page."""
    return migration.read_json(root / 'qa' / 'migration' / 'accepted.json', {})


def verify(target, browser=True, layout=True, strict_layout=False):
    migration.require('compare')
    import pages as worksheet
    left = worksheet.left(migration.result('model'))['not_checked']
    if left:
        # A script cannot see that a page looks wrong.
        raise migration.StepError(f'{len(left)} new pages have not been looked at (pages.py checked), such as {", ".join(left[:5])}')
    inventory = migration.result('inventory')
    source = inventory['source']
    model = migration.result('model')
    rows = [row for row in inventory['urls'] if row['status'] in (200, 301, 302, 307, 308)]
    workers = pacing.profile()['concurrency']
    # Records without pages of their own: the old address only has to lead somewhere.
    without = {entry['content_type'] for entry in model['types'] if not entry.get('own_pages', True)}

    # Where every copied file went, and what the owner chose for pictures with text.
    journal = migration.read_json(migration.private() / 'journal.json', {}).get('media', {})
    media = {'moved': {text_pictures.media_key(url): text_pictures.media_key(row['url']) for url, row in journal.items() if row.get('url')},
             'text': text_pictures.by_key()}

    def one(row):
        old = inventory_step.seen(row['url']) or {'html': '', 'videos': [], 'forms': 0}
        kind = (model['pages'].get(row['path']) or {}).get('type')
        return check_page(row, source, target, old, 'skip' if kind in without else kind, media)

    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        results = list(pool.map(one, rows))
        assets = sorted(set().union(*(found for _, found in results if found)))
        answers = list(pool.map(check_assets.check, assets))
    pages = [item for item, _ in results]
    broken = {answer['url']: answer['status'] for answer in answers if not answer['ok']}
    for item, found in results:
        lost = sorted(url for url in found or () if url in broken)
        if lost:
            item['problems'].append(f'{len(lost)} files do not open, such as {lost[0]}')
    layout_summary, layout_lines = {'compared': 0, 'skipped': 'no browser' if not browser else 'no layout'}, []
    if browser:
        paths = [item['path'] for item, found in results if found is not None and not item.get('redirects_to')]
        sample = samples([{**item, 'text_words': (item.get('text') or {}).get('words')} for item in pages])
        sources = {row['path']: row['url'] for row in rows}
        layout_pages = [{'path': path, 'source': sources[path]} for path in sample if path in sources] if layout else None
        seen, compared = browse(target, paths, sample, layout_pages)
        for item in pages:
            item['problems'] += seen.get(item['path'], [])
        if compared is not None:
            per_path, layout_summary, layout_lines = layout_findings(compared, strict_layout)
            for item in pages:
                found = per_path.get(item['path']) or {}
                item['problems'] += found.get('problems', [])
                item['notes'] += found.get('notes', [])
    allowed = accepted(migration.root())
    for item in pages:
        fine = allowed.get('*', []) + allowed.get(item['path'], [])
        item['accepted'] = [problem for problem in item['problems'] if any(part in problem for part in fine)]
        item['problems'] = [problem for problem in item['problems'] if problem not in item['accepted']]
    kinds = {}
    for item in pages:
        for problem in item['problems']:
            kind = re.sub(r'\s*\(.*|, such as.*|:.*', '', re.sub(r'^\d+ ', '', problem))
            kinds[kind] = kinds.get(kind, 0) + 1
    bad = [item for item in pages if item['problems']]
    summary = {'pages': len(pages), 'pages_with_problems': len(bad), 'problems': kinds, 'files': len(assets), 'browser': browser,
               'words': sum((item.get('text') or {}).get('words', 0) for item in pages), 'words_kept': sum((item.get('text') or {}).get('kept', 0) for item in pages),
               'layout': layout_summary}
    ok = bool(pages) and not bad and browser
    migration.save('compare', ok, origin=target, summary=summary, pages=[item for item in pages if item['problems'] or item['notes'] or item['accepted']])
    lines = ['# Comparison with the old site', '', f"{len(pages)} addresses, {len(bad)} with problems. {summary['words_kept']} of {summary['words']} words are the same.", '']
    for item in bad:
        lines += [f"- {item['path']}: " + '; '.join(item['problems'])] + [f'  - missing: {text}' for text in item.get('missing_text', [])[:5]]
    if not browser:
        lines += ['', 'The browser check was skipped, so this result does not count as passed.']
    lines += ['', '## Layout against the old site', '']
    if layout_summary.get('skipped'):
        lines += ['Not compared (--no-browser or --no-layout).']
    else:
        tolerances = layout_summary['tolerances']
        lines += [f"Sample pages at {', '.join(str(width) for width in layout_summary['widths'])} px: {layout_summary['compared']} compared, "
                  f"{layout_summary['not_compared']} not compared, {layout_summary['with_differences']} with differences. "
                  f"Tolerances: position {tolerances.get('position')} px, size {tolerances.get('size')} px, font size {tolerances.get('font_size')} px, "
                  f"line height {tolerances.get('line_height')} px, gap {tolerances.get('gap')} px. "
                  + ('Differences count as problems (--strict-layout).' if strict_layout else 'Differences are reported, not counted as problems; --strict-layout counts them.'),
                  f"Every element: {LAYOUT_REPORT}. Side by side (old | new): qa/reports/migration/layout/.", ''] + layout_lines
    (migration.folder() / 'compare.md').write_text('\n'.join(lines) + '\n', 'utf8')
    return ok, summary


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('origin', type=origin)
    parser.add_argument('--no-browser', action='store_true', help='Faster, but the step does not pass')
    parser.add_argument('--no-layout', action='store_true', help='Skip the element-level layout comparison with the old site')
    parser.add_argument('--strict-layout', action='store_true', help='Count layout differences and pages not compared as problems')
    args = parser.parse_args()
    if args.strict_layout and (args.no_layout or args.no_browser):
        parser.error('--strict-layout needs the browser and the layout comparison')
    ok, summary = verify(args.origin, not args.no_browser, not args.no_layout, args.strict_layout)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    print('Every difference is in qa/migration/compare.md. Look at the screenshots in qa/reports/migration yourself,\n'
          'including the side-by-side layout pictures in qa/reports/migration/layout/.')
    return 0 if ok else 1


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except migration.StepError as error:
        raise SystemExit(str(error))
