"""Step 5: compare the published test site with the old site. One report.

  verify_migration.py https://test-address.example [--no-browser]

Checks addresses, redirects, texts, main headings, references to the old host
and to private addresses, videos and files of every page, and in a browser the
size of images plus sample pages of every type at two widths. Reads only.
Saves qa/migration/compare.json and compare.md; pages are cached privately.
"""
import argparse
import concurrent.futures
import difflib
import json
from pathlib import Path
import re
import subprocess
import urllib.parse
import check_assets
import inventory as inventory_step
import migration
import pacing
from check_url_parity import fetch, origin, probe
from compare_text import Text

WIDTHS = ('390', '1280')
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


def check_page(row, source, target, old, kind=None):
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


def browse(target, paths, sample):
    out = migration.root() / 'qa' / 'reports' / 'migration'
    out.mkdir(parents=True, exist_ok=True)
    plan = migration.private() / 'browse.json'
    answer = migration.private() / 'browse-result.json'
    answer.unlink(missing_ok=True)
    migration.write_json(plan, {'origin': target, 'paths': paths, 'sample': sample, 'widths': [int(width) for width in WIDTHS], 'out': str(out), 'result': str(answer)})
    run = subprocess.run(['node', str(Path(__file__).with_name('verify_migration.cjs')), str(plan)], check=False)
    found = migration.read_json(answer)
    if run.returncode or found is None:
        raise migration.StepError('The browser check did not finish. Install Playwright (scripts/README.md) and run again')
    return found


def accepted(root):
    """Differences the owner accepted: {"/path": ["part of the problem", ...]} with "*" for every page."""
    return migration.read_json(root / 'qa' / 'migration' / 'accepted.json', {})


def verify(target, browser=True):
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

    def one(row):
        old = inventory_step.seen(row['url']) or {'html': '', 'videos': [], 'forms': 0}
        kind = (model['pages'].get(row['path']) or {}).get('type')
        return check_page(row, source, target, old, 'skip' if kind in without else kind)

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
    if browser:
        paths = [item['path'] for item, found in results if found is not None and not item.get('redirects_to')]
        sample = samples([{**item, 'text_words': (item.get('text') or {}).get('words')} for item in pages])
        seen = browse(target, paths, sample)
        for item in pages:
            item['problems'] += seen.get(item['path'], [])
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
               'words': sum((item.get('text') or {}).get('words', 0) for item in pages), 'words_kept': sum((item.get('text') or {}).get('kept', 0) for item in pages)}
    ok = bool(pages) and not bad and browser
    migration.save('compare', ok, origin=target, summary=summary, pages=[item for item in pages if item['problems'] or item['notes'] or item['accepted']])
    lines = ['# Comparison with the old site', '', f"{len(pages)} addresses, {len(bad)} with problems. {summary['words_kept']} of {summary['words']} words are the same.", '']
    for item in bad:
        lines += [f"- {item['path']}: " + '; '.join(item['problems'])] + [f'  - missing: {text}' for text in item.get('missing_text', [])[:5]]
    if not browser:
        lines += ['', 'The browser check was skipped, so this result does not count as passed.']
    (migration.folder() / 'compare.md').write_text('\n'.join(lines) + '\n', 'utf8')
    return ok, summary


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('origin', type=origin)
    parser.add_argument('--no-browser', action='store_true', help='Faster, but the step does not pass')
    args = parser.parse_args()
    ok, summary = verify(args.origin, not args.no_browser)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    print('Every difference is in qa/migration/compare.md. Look at the screenshots in qa/reports/migration yourself.')
    return 0 if ok else 1


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except migration.StepError as error:
        raise SystemExit(str(error))
