"""Synthetic tests of the starter's migration steps: no network, no CMS."""
import contextlib
import io
import json
import os
import re
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1] / 'packages/mcp-server/workspace-templates/scripts/typeroll'
sys.path.insert(0, str(ROOT))
import convert_text
import css_report
import decide
import import_content
import inventory
import migration
import propose_model
import read_records
import trlib
import verify_migration

BASE = 'https://old.example.com'
CONFIG = {'portal': 'https://cms.example.test', 'organization_id': 'org', 'site_id': 'site', 'version': 'main'}


class Cms:
    """A small CMS that remembers what it was told."""

    def __init__(self):
        self.pages, self.types, self.calls, self.fail_media, self.fail_create = {}, {}, [], set(), set()
        self.others = []

    def __call__(self, tool, args=None):
        args = args or {}
        self.calls.append(tool)
        if tool == 'get_import_readiness':
            return {'ready': True}
        if tool == 'list_content_types':
            return {'content_types': list(self.types.values())}
        if tool == 'list_page_templates':
            return {'templates': [{'id': 'people'}]}
        if tool == 'list_pages':
            return {'pages': [*self.others, *self.pages.values()]}
        if tool == 'create_content_type':
            self.types[args['name']] = args
            return {}
        if tool == 'read_block_type':
            return {'block_type': {'schema': [{'name': name} for name in ('html', 'src', 'alt', 'caption', 'source', 'video_url', 'click_to_load', 'text', 'level')]}}
        if tool == 'upload_media_batch_from_urls':
            return {'results': [{'ok': False} if item['source_url'] in self.fail_media else
                                {'ok': True, 'media_id': item['source_url'][-8:], 'cdn_url': 'https://media.example.test/' + item['source_url'].rsplit('/', 1)[1]} for item in args['items']]}
        if tool == 'batch_read_pages':
            return {'pages_by_id': {name: self.pages[name] for name in args['page_ids'] if name in self.pages}}
        if tool == 'create_page':
            if args['id'] in self.fail_create:
                raise RuntimeError('create_page failed')
            assert args['status'] == 'draft' and args['write_mode'] == 'import'
            self.pages[args['id']] = json.loads(json.dumps(args))
            return {'page': {'id': args['id']}}
        if tool == 'batch_update_pages':
            for item in args['updates']:
                self.pages[item['page_id']].update(item['patch'])
            return {'results': [{'page_id': item['page_id'], 'ok': True} for item in args['updates']]}
        if tool == 'add_migration_urls':
            return {}
        raise AssertionError(tool)


PEOPLE = [{'id': number, 'slug': f'person-{number}', 'date': '2021-02-03T10:00:00', 'title': {'rendered': f'Person &amp; {number}'},
           'content': {'rendered': f'<p>About <strong>{number}</strong></p><figure><img src="{BASE}/wp-content/uploads/p{number}-300x200.jpg" alt="P"></figure>'},
           'excerpt': {'rendered': ''}, 'link': f'{BASE}/people/person-{number}/', 'acf': {'email': f'p{number}@example.com', 'start': '20210203', 'phone': ''}} for number in range(1, 6)]


def site(url, method='GET'):
    path = url.removeprefix(BASE)
    if path == '/robots.txt':
        return 200, None, b'User-agent: *\nSitemap: https://old.example.com/sitemap.xml'
    if path == '/sitemap.xml':
        return 200, None, b'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://old.example.com/about/</loc></url></urlset>'
    if path == '/wp-json/wp/v2/types':
        return 200, None, json.dumps({'people': {'name': 'People', 'rest_base': 'people'}, 'attachment': {'name': 'Media', 'rest_base': 'media'}}).encode()
    if path.startswith('/wp-json/wp/v2/people?'):
        return 200, None, json.dumps(PEOPLE if 'page=1&' in path else []).encode()
    if path == '/':
        return 200, None, b'<h1>Hi</h1>'
    if path == '/old':
        return 301, '/about/', b''
    if path in ('/about/', *(f'/people/person-{n}/' for n in range(1, 6))):
        return 200, None, b'<h1>Page</h1><main><p>Same text here</p></main>'
    return 404, None, b''


def page(url, title, html, **more):
    """A page as read_pages.cjs saves it."""
    return {'url': url, 'title': title + ' | Old', 'lang': 'en', 'description': 'About ' + title, 'share_image': '', 'published': '', 'kind': '', 'noindex': False,
            'h1': 1, 'forms': 0, 'videos': [], 'data': [], 'links': [], 'outline': [{'kind': 'h1', 'text': title}], 'shape': ['h1', 'text'], 'repeats': [], 'html': html, **more}


PEOPLE_LIST = {'selector': 'main > ul > li', 'count': 5, 'parts': ['heading', 'link'], 'links': [f'{BASE}/people/person-{n}/' for n in range(1, 6)], 'samples': ['Person 1']}


def look(pages):
    """What the browser would have saved for these addresses."""
    for item in pages:
        path = item['url'].removeprefix(BASE)
        if path == '/':
            full = page(item['url'], 'Hi', '<main><h1>Hi</h1><p>Old words</p><iframe src="https://www.youtube.com/embed/abcdef1"></iframe></main>', links=[BASE + '/old'], forms=1,
                        videos=['https://www.youtube.com/embed/abcdef1'], outline=[{'kind': 'h1', 'text': 'Hi'}, {'kind': 'image', 'src': BASE + '/a.png'}])
        elif path == '/about/':
            full = page(item['url'], 'Page', '<nav data-tr-chrome="">Menu</nav><main><h1>Page</h1><p>Same text here</p></main>', repeats=[PEOPLE_LIST])
        else:
            number = path[-2]
            full = page(item['url'], f'Person & {number}', f'<main><h1>Person &amp; {number}</h1><p>About {number}</p></main>', published='2021-02-03T10:00:00', shape=['h1', 'text', 'image'])
        migration.write_json(migration.private() / 'pages' / f"{item['key']}.json", full)


def extracted(work):
    """What extract.cjs would have found."""
    return {item['name']: [{'path': found['path'], 'found': [{'fields': {'title': f"Person & {found['path'][-2]}"}, 'problems': [], 'left': ['Contact us'], 'images': [],
            'body': f"<p>About <strong>{found['path'][-2]}</strong></p><figure><img src=\"{BASE}/wp-content/uploads/p{found['path'][-2]}-300x200.jpg\" alt=\"P\"></figure>"}]} for found in item['pages']]
            for item in work}


class Migration(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.before = os.getcwd()
        os.chdir(self.folder.name)
        Path('typeroll.json').write_text(json.dumps(CONFIG))

    def tearDown(self):
        os.chdir(self.before)
        self.folder.cleanup()

    def inventory(self):
        return inventory.build(BASE, 100, False, get=site, reader=look)

    def propose(self):
        self.inventory()
        migration.save('model', True, **propose_model.propose(migration.result('inventory')))
        return migration.result('model')

    def answered(self, home='page'):
        """A model in which the owner's agent has answered everything."""
        model = self.propose()
        model['types'][0]['undecided'] = []
        for path in ('/', '/about/'):
            decide.decide_page(model, path, home if path == '/' else 'page', why='Reason' if home == 'skip' else '')
        decide.decide_page(model, '/people/person-1/', 'people', also='/people/*')
        for key in model['lists']:
            decide.decide_list(model, key, 'design')
        return model

    def read(self, reader=extracted):
        return read_records.build(migration.result('model'), migration.result('inventory'), reader)

    def model(self, **options):
        self.answered(**options)
        self.read()
        migration.approve('model', 'Owner')

    def test_steps_wait_for_the_one_before_and_for_the_owner(self):
        with self.assertRaisesRegex(migration.StepError, 'inventory has no saved result'):
            migration.require('model')
        self.propose()
        with self.assertRaisesRegex(migration.StepError, 'not approved'):
            migration.require('prototype')
        with self.assertRaisesRegex(migration.StepError, '7 pages have no answer.*1 lists have no answer'):
            migration.approve('model', 'Owner')
        self.answered()
        with self.assertRaisesRegex(migration.StepError, 'not tried'):
            migration.approve('model', 'Owner')
        self.model()
        migration.require('prototype')
        # An edit after the approval voids it.
        value = migration.result('model')
        value['types'][0]['label_plural'] = 'Staff'
        migration.write_json(migration.folder() / 'model.json', value)
        with self.assertRaisesRegex(migration.StepError, 'changed after it was approved'):
            migration.require('prototype')

    def test_a_result_is_void_when_what_it_was_built_on_changes(self):
        self.model()
        value = migration.result('inventory')
        value['media'].append({'url': 'x', 'used_on': []})
        migration.write_json(migration.folder() / 'inventory.json', value)
        with self.assertRaisesRegex(migration.StepError, 'older than the current inventory'):
            migration.require('prototype')
        with self.assertRaisesRegex(migration.StepError, 'older than the current inventory'):
            migration.approve('model', 'Owner')

    def test_every_page_is_asked_about_with_its_look_alikes(self):
        model = self.propose()
        item = decide.following(model)
        self.assertEqual((item['path'], item['suggested'], item['left']), ('/', 'page', 7))
        decide.decide_page(model, '/', 'page')
        decide.decide_page(model, '/about/', 'page')
        item = decide.following(model)
        self.assertEqual((item['path'], item['suggested'], len(item['like_it']), item['says_it_is']), ('/people/person-1/', 'people', 4, []))
        self.assertEqual(decide.decide_page(model, '/people/person-1/', 'people', also='/people/*'), 5)
        item = decide.following(model)
        self.assertEqual((item['on'], item['samples'], item['suggested'], item['links_to_own_pages']), ('/about/', ['Person 1'], 'people', True))
        decide.decide_list(model, next(iter(model['lists'])), 'people')
        self.assertIsNone(decide.following(model))

    def test_a_series_is_not_made_ordinary_pages_without_a_reason(self):
        model = self.answered()
        for path in model['pages']:
            decide.decide_page(model, path, 'page')
        self.assertIn('5 pages that look like people are answered as ordinary pages without a reason (--why)', migration.model_problems(model))
        with self.assertRaisesRegex(migration.StepError, 'not a content type of the model'):
            decide.decide_page(model, '/', 'events')
        with self.assertRaisesRegex(migration.StepError, 'Say why'):
            decide.decide_page(model, '/', 'skip')
        model = self.answered()
        model['types'][0].update(template=None, route_template='', fields=[{'name': 'x', 'label': 'X', 'type': 'text'}])
        self.assertEqual(migration.model_problems(model), ['people has 5 pages and no template; add one, or write why', 'people: no reading rule for x', 'people has no route_template'])

    def test_series_are_found_without_an_api(self):
        plain = lambda url, method='GET': (404, None, b'') if '/wp-json/' in url else site(url)
        linked = lambda pages: look(pages) or [migration.write_json(file, {**json.loads(file.read_text()), 'links': PEOPLE_LIST['links']}) for file in [migration.private() / 'pages' / f"{item['key']}.json" for item in pages] if '/about/' in file.read_text()]
        inventory.build(BASE, 100, False, get=plain, reader=linked)
        model = propose_model.propose(migration.result('inventory'))
        entry = model['types'][0]
        self.assertEqual((entry['content_type'], entry['route_template'], len(model['pages'])), ('people', '/people/{slug}/', 7))
        self.assertIn('linked from one list on /about/', entry['evidence'][0])
        row = lambda path, kinds, shape: {'path': path, 'url': BASE + path, 'kinds': kinds, 'shape': shape, 'lists': []}
        found = propose_model.groups([*(row(f'/e/{n}/', ['Event'], ['h1']) for n in range(3)), *(row(f'/s/{n}/', [], ['h1', 'text']) for n in range(3)), row('/x/', [], ['h1'])])
        self.assertEqual({name: len(group['paths']) for name, group in found.items()}, {'event': 3, 's': 3})

    def test_reading_reports_lost_text_missing_values_and_items_without_pages(self):
        model = self.answered()
        ok, summary = self.read()
        # A text that every page has belongs to the template.
        self.assertEqual((ok, summary['text_left'], summary['types']['people']['records']), (True, [], 5))

        def odd(work):
            found = extracted(work)
            found['0'][0]['found'][0]['left'].append('Only here')
            return found
        ok, summary = self.read(odd)
        self.assertEqual((ok, summary['text_left']), (False, [{'type': 'people', 'path': '/people/person-1/', 'words': 2}]))
        with self.assertRaisesRegex(migration.StepError, '1 pages with text that no rule takes'):
            migration.approve('model', 'Owner')
        self.assertNotIn('Only here', (migration.folder() / 'reading.json').read_text())
        model['types'][0]['fields'].append({'name': 'room', 'label': 'Room', 'type': 'text'})
        model['types'][0]['read']['rules']['room'] = {'selector': '.room'}
        ok, summary = read_records.build(model, migration.result('inventory'), extracted)
        self.assertEqual(summary['problems'], ['people: no page gave a value for room'])
        item = next(iter(model['lists'].values()))
        item.update(type='people', linked=False)
        self.assertEqual([work['items'] for work in read_records.plan(model)], [None, 'main > ul > li'])

    def test_inventory_lists_addresses_redirects_types_fields_media_forms_and_videos(self):
        ok, summary = self.inventory()
        self.assertTrue(ok, summary)
        result = migration.result('inventory')
        rows = {row['path']: row for row in result['urls']}
        self.assertEqual(rows['/old']['redirects_to'], BASE + '/about/')
        self.assertEqual(rows['/people/person-1/']['source_type'], 'people')
        self.assertEqual(result['types']['people']['count'], 5)
        self.assertEqual({field['name']: field['type'] for field in result['types']['people']['fields']}, {'email': 'email', 'start': 'date'})
        self.assertEqual(len(result['videos']), 1)
        self.assertEqual(len(result['forms']), 1)
        self.assertIn(BASE + '/a.png', [item['url'] for item in result['media']])
        # Page text stays out of the committed result.
        self.assertNotIn('Same text', (migration.folder() / 'inventory.json').read_text())

    def test_inventory_does_not_pass_when_something_could_not_be_read(self):
        ok, summary = inventory.build(BASE, 100, False, get=lambda url, method='GET': (503, None, b'') if url.endswith('/about/') else site(url), reader=look)
        self.assertFalse(ok)
        self.assertIn('1 addresses could not be read.', summary['notes'])
        ok, _ = inventory.build(BASE, 2, False, get=site, reader=look)
        self.assertFalse(ok)
        # A page the browser could not open counts as unread.
        ok, summary = inventory.build('https://other.example.com', 2, False, get=lambda url, method='GET': (200, None, b'<h1>x</h1>') if url.endswith('com/') else (404, None, b''), reader=lambda pages: None)
        self.assertEqual((ok, summary['notes']), (False, ['1 addresses could not be read.']))

    def test_a_crawl_is_resumed_without_fetching_again(self):
        self.inventory()
        asked = []
        inventory.build(BASE, 100, False, get=lambda url, method='GET': asked.append(url) or site(url), reader=lambda pages: asked.append(pages[0]['url']))
        self.assertNotIn(BASE + '/about/', asked)

    def test_old_files_are_reported(self):
        Path('typeroll.lock.json').write_text(json.dumps({'generator_version': '0.45.9'}))
        with patch.dict(os.environ, {'TYPEROLL_API_KEY': 'x'}), patch.object(trlib, 'server_version', lambda: '0.45.170'):
            self.assertIn('These files are from 0.45.9', migration.version_warning())
        with patch.dict(os.environ, {'TYPEROLL_API_KEY': 'x'}), patch.object(trlib, 'server_version', lambda: '0.45.9'):
            self.assertIsNone(migration.version_warning())

    def run_import(self, cms, step, apply=True):
        with patch.object(trlib, 'call', cms):
            return import_content.run(step, apply)

    def test_import_needs_approvals_writes_drafts_and_can_run_again(self):
        self.model()
        cms = Cms()
        ok, data = self.run_import(cms, 'prototype', apply=False)
        self.assertEqual((cms.pages, cms.types, migration.result('prototype')), ({}, {}, None))
        with self.assertRaisesRegex(migration.StepError, 'prototype has no saved result'):
            self.run_import(cms, 'import')
        ok, data = self.run_import(cms, 'prototype')
        self.assertTrue(ok, data)
        self.assertEqual(sorted(cms.pages), ['home', 'page-about', 'people-person-1', 'people-person-3', 'people-person-5'])
        self.assertEqual([block['type'] for block in cms.pages['home']['blocks']], ['core/heading', 'core/prose', 'core/video'])
        self.assertEqual(cms.pages['page-about']['blocks'][-1]['data'], {'html': '<p>Same text here</p>'})
        with self.assertRaisesRegex(migration.StepError, 'prototype is not approved'):
            self.run_import(cms, 'import')
        migration.approve('prototype', 'Owner')
        ok, data = self.run_import(cms, 'import')
        self.assertTrue(ok, data)
        self.assertEqual((data['counts']['created'], data['counts']['unchanged']), (2, 5))
        page = cms.pages['people-person-1']
        self.assertEqual((page['title'], page['slug'], page['template'], page['date_published']), ('Person & 1', 'person-1', 'people', '2021-02-03T10:00:00'))
        self.assertEqual(page['fields'], {'email': 'p1@example.com', 'start': '2021-02-03'})
        self.assertNotIn('path', page)
        # The original file was copied, not the resized one.
        self.assertEqual(page['blocks'][1]['data']['src'], 'https://media.example.test/p1.jpg')
        ok, data = self.run_import(cms, 'import')
        self.assertEqual(data['counts']['unchanged'], 7)
        self.assertEqual(page['seo_title'], 'Person & 1 | Old')

    def test_import_never_replaces_a_page_changed_in_the_cms_or_made_by_somebody_else(self):
        self.model()
        cms = Cms()
        cms.pages['people-person-1'] = {'id': 'people-person-1', 'title': 'Already here'}
        ok, data = self.run_import(cms, 'prototype')
        self.assertFalse(ok)
        self.assertEqual(cms.pages['people-person-1'], {'id': 'people-person-1', 'title': 'Already here'})
        self.assertEqual(data['taken'], ['people-person-1'])
        del cms.pages['people-person-1']
        self.run_import(cms, 'prototype')
        cms.pages['people-person-1']['title'] = 'Edited by the owner'
        records = migration.private() / 'read/people.json'
        records.write_text(records.read_text().replace('About', 'New'))
        ok, data = self.run_import(cms, 'prototype')
        self.assertEqual(data['changed_in_cms'], ['people-person-1'])
        self.assertEqual(cms.pages['people-person-1']['title'], 'Edited by the owner')
        self.assertEqual(data['counts']['updated'], 2)

    def test_import_continues_after_a_failed_page_and_a_failed_file(self):
        self.model()
        cms = Cms()
        cms.fail_create = {'people-person-1'}
        cms.fail_media = {BASE + '/wp-content/uploads/p5.jpg', BASE + '/wp-content/uploads/p5-300x200.jpg', BASE + '/wp-content/uploads/p1.jpg'}
        ok, data = self.run_import(cms, 'prototype')
        self.assertFalse(ok)
        self.assertEqual(data['failed'], ['people-person-1'])
        # p1 has no original without a size: the shown file is used. p5 has neither.
        self.assertEqual(data['failed_media'], [BASE + '/wp-content/uploads/p5-300x200.jpg'])
        cms.fail_create, cms.fail_media = set(), set()
        ok, data = self.run_import(cms, 'prototype')
        self.assertTrue(ok, data)
        self.assertEqual(data['counts']['created'], 1)
        self.assertEqual(cms.pages['people-person-5']['blocks'][1]['data']['src'], 'https://media.example.test/p5.jpg')

    def test_a_lost_answer_does_not_make_the_page_foreign(self):
        self.model()
        cms = Cms()

        def lose(tool, args=None):
            answer = cms(tool, args)
            if tool == 'create_page':
                raise RuntimeError('MCP HTTP 504')
            return answer
        self.run_import(lose, 'prototype')
        ok, data = self.run_import(cms, 'prototype')
        self.assertTrue(ok, data)
        self.assertEqual((data['counts']['created'], data['taken'], len(cms.pages)), (0, [], 5))
        self.assertEqual(cms.pages['people-person-1']['date_published'], '2021-02-03T10:00:00')

    def test_import_stops_on_an_existing_type_that_differs_and_on_a_missing_template(self):
        self.model()
        cms = Cms()
        cms.types['people'] = {'name': 'people', 'fields': [{'name': 'email', 'type': 'text'}]}
        with self.assertRaisesRegex(migration.StepError, 'another type: email, start'):
            self.run_import(cms, 'prototype')
        self.assertEqual(cms.pages, {})

    def test_a_page_with_something_the_converter_refuses_is_reported(self):
        self.model()
        records = migration.private() / 'read/people.json'
        records.write_text(records.read_text().replace('<p>About', '<script>x()</script><form></form><p>About'))
        ok, data = self.run_import(Cms(), 'prototype')
        self.assertFalse(ok)
        self.assertEqual(data['by_hand']['people-person-1'], ['script', '<form>'])

    def test_a_page_that_cannot_be_converted_is_built_by_hand_and_never_half_made(self):
        self.model()
        file = next(file for file in (migration.private() / 'pages').iterdir() if 'Same text' in file.read_text())
        file.write_text(file.read_text().replace('<p>Same', '<div data-tr-columns=\\"2\\"></div><p>Same'))
        cms = Cms()
        ok, data = self.run_import(cms, 'prototype')
        self.assertEqual((ok, data['build_by_hand'], 'page-about' in cms.pages), (False, [{'path': '/about/', 'because': ['parts side by side']}], False))
        cms.others = [{'id': 'mine', 'path': '/about'}]
        ok, data = self.run_import(cms, 'prototype')
        self.assertEqual((ok, data['build_by_hand'], data['already_there']), (True, [], ['/about/']))

    def test_a_page_with_a_list_of_records_needs_a_list_block(self):
        model = self.answered()
        decide.decide_list(model, next(iter(model['lists'])), 'people')
        self.read()
        migration.approve('model', 'Owner')
        ok, data = self.run_import(Cms(), 'prototype')
        self.assertEqual(data['build_by_hand'], [{'path': '/about/', 'because': ['shows a list of people: use a list block']}])

    def test_items_without_pages_become_records_without_addresses(self):
        self.model()
        builder = import_content.Builder(migration.result('model'), migration.result('inventory'), import_content.Journal())
        entry = {'content_type': 'person', 'route_template': '/person/{slug}/', 'template': None, 'fields': [{'name': name, 'type': kind} for name, kind in (('email', 'email'), ('born', 'date'))]}
        page, problems = builder.page(entry, {'id': 'person-kim', 'path': None, 'title': 'Kim', 'body': '', 'template': None, 'fields': {'email': 'mailto:kim@example.com', 'born': '1 maj 2020'}})
        self.assertEqual((page['own_page'], page['slug'], page['fields'], problems), (False, 'person-kim', {'email': 'kim@example.com'}, ['field born: not a date like 2026-12-31']))

    def test_the_journal_belongs_to_one_site(self):
        self.model()
        self.run_import(Cms(), 'prototype')
        Path('typeroll.json').write_text(json.dumps({**CONFIG, 'site_id': 'other'}))
        with self.assertRaisesRegex(migration.StepError, 'another site'):
            self.run_import(Cms(), 'prototype')

    def test_text_becomes_text_images_and_videos(self):
        blocks, problems = convert_text.convert(
            '<div class="x"><h1>Title</h1><p>One <b>two</b> &amp; <a href="/a" onclick="x()">three</a><br>four</p>'
            '<p><img src="/i.jpg" alt="I"></p><figure><img src="/j.jpg"><figcaption>Cap</figcaption></figure>'
            '<iframe src="https://www.youtube.com/embed/abc_DEF1"></iframe><ul><li>A</li><li>B</li></ul></div>',
            lambda url: 'cdn' + url, lambda url: 'new' + url)
        self.assertEqual(problems, [])
        self.assertEqual([block['type'] for block in blocks], ['core/prose', 'core/image', 'core/image', 'core/video', 'core/prose'])
        self.assertEqual(blocks[0]['data']['html'], '<h2>Title</h2><p>One <strong>two</strong> &amp; <a href="new/a">three</a><br>four</p>')
        self.assertEqual(blocks[2]['data'], {'src': 'cdn/j.jpg', 'alt': '', 'caption': 'Cap'})
        self.assertEqual(blocks[3]['data']['video_url'], 'https://www.youtube.com/watch?v=abc_DEF1')
        self.assertEqual(blocks[4]['data']['html'], '<ul><li>A</li><li>B</li></ul>')

    def test_text_converter_reports_what_it_does_not_know(self):
        for source, expected in (('<form><input></form>', '<form>'), ('<div data-tr-columns="2">x</div>', 'parts side by side'), ('<div data-tr-bg="/a.jpg">x</div>', 'background picture'),
                                 ('<iframe src="https://maps.example.com/x"></iframe>', 'embedded maps.example.com'),
                                 ('<p><a href="/x"><img src="/a.jpg"></a></p>', 'image inside a link, list or table'), ('<p onclick="a">x</p><custom-tag>y</custom-tag>', '<custom-tag>')):
            self.assertIn(expected, convert_text.convert(source)[1], source)
        self.assertEqual(convert_text.convert('<p>See <a data-tr-button href="/x"><span>Go</span></a></p><p data-tr-hidden="">Secret <img src="/s.jpg"></p><nav data-tr-chrome="">Menu</nav><p>End</p>'),
                         ([{'type': 'core/prose', 'data': {'html': '<p>See </p>'}}, {'type': 'core/button', 'data': {'label': 'Go', 'href': '/x'}}, {'type': 'core/prose', 'data': {'html': '<p>End</p>'}}], []))

    def compare(self, old, new, kind=None, **row):
        answers = {'ok': True, 'hops': [], 'final_url': 'https://new.example.com/about/'}
        row = {'path': '/about/', 'url': BASE + '/about/', 'status': 200, **row}
        with patch.object(verify_migration, 'probe', return_value={**answers, **row.pop('answer', {})}), \
                patch.object(verify_migration, 'fetch', return_value=(200, None, new.encode())):
            return verify_migration.check_page(row, BASE, 'https://new.example.com', {'html': old, 'forms': 0, 'videos': re.findall(r'src="(https://www.youtube[^"]+)', old)}, kind)[0]

    def test_comparison_finds_lost_text_and_ignores_menus(self):
        old = '<header data-tr-chrome="">Menu<br></header><p data-tr-hidden="">Gone</p><h1>T</h1><p>One two three four</p><footer data-tr-chrome="">Foot</footer>'
        same = self.compare(old, '<nav>Other</nav><main><h1>T</h1><div>One <b>two</b> three four</div></main><footer>New</footer>')
        self.assertEqual((same['problems'], same['notes']), ([], []))
        inside = self.compare(old, '<header>Site</header><main><article><header><h1>T</h1></header><p>One two three four</p></article></main>')
        self.assertEqual(inside['problems'], [])
        lost = self.compare(old, '<main><h1>T</h1><p>One four</p></main>')
        self.assertEqual((lost['problems'], lost['missing_text']), (['text missing (2 words)'], ['two three']))

    def test_comparison_finds_references_videos_headings_and_unresolved_fields(self):
        old = '<h1>T</h1><iframe src="https://www.youtube.com/embed/abcdef1"></iframe>'
        item = self.compare(old, f'<h2>T</h2><a href="{BASE}/x">a</a><img src="https://new.example.com/api/media/1?token=2">{{{{page.title}}}}')
        text = '; '.join(item['problems'])
        for expected in ('0 main headings', '1 links or files on the old site', '1 addresses visitors cannot open', 'unresolved field', '1 videos missing'):
            self.assertIn(expected, text)
        fine = self.compare(old, '<h1>T</h1><button data-video="https://www.youtube-nocookie.com/embed/abcdef1">Play</button>')
        self.assertNotIn('videos missing', '; '.join(fine['problems']))

    def test_comparison_reports_dead_addresses_and_accepts_redirects(self):
        dead = self.compare('', '', answer={'ok': False, 'status': 404})
        self.assertEqual(dead['problems'], ['answers 404'])
        moved = self.compare('<h1>T</h1><p>Old words</p>', '<h1>Other</h1>', answer={'hops': ['https://new.example.com/new/'], 'final_url': 'https://new.example.com/new/'})
        self.assertEqual((moved['problems'], moved['redirects_to']), ([], '/new/'))
        # A page that is not moved only has to lead somewhere.
        self.assertEqual(self.compare('<h1>T</h1>', '<p>x</p>', kind='skip')['problems'], [])
        away = self.compare('', '', answer={'hops': ['https://elsewhere.example.org/'], 'final_url': 'https://elsewhere.example.org/'})
        self.assertIn('redirects to another site', away['problems'][0])

    def test_whole_comparison_saves_one_report_and_the_owner_can_accept_a_difference(self):
        self.model()
        cms = Cms()
        self.run_import(cms, 'prototype')
        migration.approve('prototype', 'Owner')
        self.run_import(cms, 'import')

        def new(url, method='GET'):
            path = url.removeprefix('https://new.example.com')
            return (301, '/about/', b'') if path == '/old' else (200, None, b'<h1>Page</h1><main><p>Same text here</p></main>')
        quiet = contextlib.redirect_stderr(io.StringIO())
        with quiet, patch('check_url_parity.fetch', new), patch.object(verify_migration, 'fetch', new), patch('check_assets.fetch', new):
            ok, summary = verify_migration.verify('https://new.example.com', browser=False)
            self.assertFalse(ok)
            # The old start page had other words and a video, and so did the people.
            self.assertEqual(summary['pages_with_problems'], 6)
            self.assertIn('/: ', (migration.folder() / 'compare.md').read_text())
            migration.write_json(migration.folder() / 'accepted.json', {'*': ['text missing', 'videos missing']})
            with patch.object(verify_migration, 'browse', return_value={'/about/': []}) as browse:
                ok, summary = verify_migration.verify('https://new.example.com')
            self.assertTrue(ok, summary)
            self.assertIn('/about/', browse.call_args.args[1])
        report = {'launch_ready': True, 'issues': [], 'warnings': [{'id': 'w', 'detail': 'Look'}]}
        with patch.object(trlib, 'call', return_value=report):
            self.assertTrue(migration.handover())
        self.assertIn('- w: Look', (migration.folder() / 'handover.md').read_text())
        self.assertTrue(all(row['done'] for row in migration.status()))

    def test_css_report_groups_findings_and_wants_reasons(self):
        answers = {'read_site_settings': {'settings': {'custom_css': '.a{color:#123456}'}},
                   'lint_design_tokens': {'findings': [{'code': 'hardcoded_color', 'source': 'page:about', 'value': '#123456', 'suggestions': ['primary']}] * 2, 'css_findings': []}}
        with patch.object(trlib, 'call', lambda tool, args=None: answers[tool]):
            data = css_report.report({'#123456': 'Their brand colour'})
        self.assertEqual([(row['place'], row['used'], row['reason']) for row in data['rows']], [('site', 1, ''), ('page:about', 2, 'Their brand colour')])
        self.assertEqual(data['without_reason'], 1)


if __name__ == '__main__':
    unittest.main()
