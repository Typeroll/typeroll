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
import content_changes
import css_report
import inventory
import media_fit
import migration
import page_source
import pages
import text_pictures
import trlib
import verify_migration
import write_pages

BASE = 'https://old.example.com'
CONFIG = {'portal': 'https://cms.example.test', 'organization_id': 'org', 'site_id': 'site', 'version': 'main'}


class Cms:
    """A small CMS that remembers what it was told."""

    def __init__(self):
        self.pages, self.types, self.calls, self.fail_media, self.fail_create = {}, {}, [], set(), set()
        self.others, self.redirects, self.by_hand = [], {}, {}
        self.site = {'id': 'site', 'domain': None, 'urls': {'fallback': 'https://site.pages.example'}}

    def copy(self, url):
        """media_fit.copy without the network: only files listed in by_hand can be copied from here."""
        if url not in self.by_hand:
            raise RuntimeError(f'{url} answered HTTP 404')
        return {'media_id': 'hand', 'url': self.by_hand[url], 'filename': 'x', 'scaled': True}

    def __call__(self, tool, args=None):
        args = args or {}
        self.calls.append(tool)
        if tool == 'get_site':
            return self.site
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
        if tool == 'upsert_redirects':
            results = [{'from_path': rule['from_path'], 'ok': rule['to_path'] != '/bad/', **({} if rule['to_path'] != '/bad/' else {'error': 'loop'})} for rule in args['redirects']]
            if not args.get('dry_run'):
                self.redirects.update({rule['from_path']: rule['to_path'] for rule in args['redirects']})
            return {'results': results}
        if tool == 'read_block_type':
            return {'block_type': {'schema': [{'name': name} for name in ('html', 'src', 'alt', 'link')]}}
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

PEOPLE_PATHS = [f'/people/person-{number}/' for number in range(1, 6)]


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
            'h1': 1, 'forms': 0, 'videos': [], 'links': [], 'outline': [{'kind': 'h1', 'at': 'h1', 'text': title}], 'screens': [], 'html': html, **more}


def look(wanted):
    """What the browser would have saved for these addresses."""
    for item in wanted:
        path = item['url'].removeprefix(BASE)
        if path == '/':
            full = page(item['url'], 'Hi', '<main><h1>Hi</h1><p>Old words</p><iframe src="https://www.youtube.com/embed/abcdef1"></iframe></main>', links=[BASE + '/old'], forms=1,
                        videos=['https://www.youtube.com/embed/abcdef1'], outline=[{'kind': 'h1', 'at': 'h1', 'text': 'Hi'}, {'kind': 'image', 'at': 'img', 'src': BASE + '/a.png'}])
        elif path == '/about/':
            full = page(item['url'], 'Page', '<nav data-tr-chrome="">Menu</nav><main><h1>Page</h1><p>Same text here</p></main>',
                        outside=[{'kind': 'image_map', 'src': BASE + '/map.gif', 'areas': 21}, {'kind': 'img', 'src': 'https://badge.example.net/seal.svg', 'host': 'badge.example.net'}])
        else:
            full = page(item['url'], f'Person & {path[-2]}', f'<main><h1>Person &amp; {path[-2]}</h1><p>About {path[-2]}</p></main>')
        migration.write_json(migration.private() / 'pages' / f"{item['key']}.json", full)


def part(html, **more):
    return {'html': html, 'text': re.sub(r'<[^>]+>', '', html), 'image': '', 'alt': '', 'link': '', **more}


def handed_out(wanted):
    """What page_part.cjs would have handed out."""
    answers = {'main p': lambda url: part(f'About <b>{url[-2]}</b> <a href="{BASE}/about/">us</a>'), 'main img': lambda url: part('<img>', image=f'{BASE}/wp-content/uploads/p{url[-2]}-300x200.jpg', alt='P'),
               'main': lambda url: part('<p>a</p><form></form>'), 'none': lambda url: {'error': 'fits 0 places; it must fit one'}}
    return {url: {selector: answers[selector](url) for selector in selectors} for url, selectors in wanted.items()}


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

    def sheet(self):
        self.inventory()
        pages.start()
        return migration.result('model')

    def answered(self, home='page'):
        model = self.sheet()
        pages.add_type(model, 'people', 'Person', 'People')
        model['types'][0].update(template='people', fields=[{'name': 'email', 'label': 'Email', 'type': 'email'}, {'name': 'photo', 'label': 'Photo', 'type': 'image'}, {'name': 'boss', 'label': 'Boss', 'type': 'page_ref', 'ref_content_type': 'people'}])
        for path in list(model['pages']):
            kind = 'people' if path.startswith('/people/') else home if path == '/' else 'page'
            pages.note(model, path, kind, f'I saw {path} there')
        return model

    def write(self, path, **more):
        """A page file as the agent writes it."""
        person = path.startswith('/people/')
        value = {'path': path, 'title': f'Person {path[-2]}' if person else 'Page', 'content_type': 'people' if person else 'page',
                 'blocks': [{'type': 'core/prose', 'data': {'html': {'copy': 'main p'}}}], **more}
        migration.write_json(write_pages.folder() / (path.strip('/').replace('/', '-') + '.json' if path != '/' else 'home.json'), value)

    def files(self):
        for path in migration.result('model')['pages']:
            if migration.result('model')['pages'][path]['type'] != 'skip':
                self.write(path, **({'fields': {'email': 'p@example.com', 'photo': {'copy': 'main img', 'as': 'image'}}, 'date': '2021-02-03T10:00:00'} if 'people' in path else {}))

    def model(self, **options):
        self.answered(**options)
        migration.approve('model', 'Owner')
        self.files()

    PROTOTYPE = ['/', '/people/person-1/']

    def run_import(self, cms, step, apply=True):
        with patch.object(trlib, 'call', cms), patch.object(page_source, 'parts', handed_out):
            with patch.object(media_fit, 'copy', getattr(cms, 'copy', Cms().copy)):
                return write_pages.run(step, self.PROTOTYPE if step == 'prototype' else None, apply)

    def test_steps_wait_for_the_one_before_and_for_the_owner(self):
        with self.assertRaisesRegex(migration.StepError, 'inventory has no saved result'):
            migration.require('model')
        self.sheet()
        with self.assertRaisesRegex(migration.StepError, '7 pages have no answer'):
            migration.approve('model', 'Owner')
        self.answered()
        with self.assertRaisesRegex(migration.StepError, 'not approved'):
            migration.require('prototype')
        migration.approve('model', 'Owner')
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

    def test_the_agent_answers_for_every_page_and_nothing_is_proposed(self):
        model = self.sheet()
        self.assertEqual((model['types'], {page['type'] for page in model['pages'].values()}), ([], {None}))
        (migration.private() / 'screens').mkdir()
        (migration.private() / 'screens/home.jpg').write_text('x')
        file = migration.private() / 'pages' / f"{inventory.page_key(BASE + '/')}.json"
        file.write_text(json.dumps({**json.loads(file.read_text()), 'screens': ['home.jpg']}))
        item = pages.following(model)
        self.assertEqual((item['path'], item['left'], item['look_at'], item['shows'][0]), ('/', 7, ['sources/private/migration/screens/home.jpg'], 'h1: Hi   [h1]'))
        with self.assertRaisesRegex(migration.StepError, 'not a content type yet'):
            pages.note(model, '/', 'events', 'A page with events')
        with self.assertRaisesRegex(migration.StepError, 'Say in a few words'):
            pages.note(model, '/', 'skip', 'no')
        # A skipped page says where its address goes.
        with self.assertRaisesRegex(migration.StepError, 'Say where the old address goes'):
            pages.note(model, '/', 'skip', 'An old empty page')
        with self.assertRaisesRegex(migration.StepError, 'an address on the new site'):
            pages.note(model, '/', 'skip', 'An old empty page', to='kontakt')
        # Only the owner can answer some pages; the question stays until they do.
        pages.note(model, '/', 'ask', 'Should the old price list stay?')
        self.assertIn('ask the owner about /: Should the old price list stay?, then note their answer', migration.model_problems(model))
        self.assertEqual(pages.left(model)['for_the_owner'], {'/': 'Should the old price list stay?'})
        pages.note(model, '/', 'page', 'The start page with news')
        self.assertNotIn('to', model['pages']['/'])
        self.assertEqual(pages.following(model)['path'], '/about/')
        # Reading the inventory again keeps the answers.
        pages.start()
        self.assertEqual(migration.result('model')['pages']['/']['saw'], 'The start page with news')

    def test_the_model_is_checked_before_the_owner_is_asked(self):
        model = self.answered()
        self.assertEqual(migration.model_problems(model), [])
        model['types'][0].update(template=None, route_template='', fields=[{'name': 'x', 'label': 'X', 'type': 'page_ref'}] * 2)
        model['pages']['/about/']['saw'] = ''
        self.assertEqual(migration.model_problems(model), ['/about/ has an answer but nothing says what was seen', 'people has two fields with one name', 'people has 5 pages and no template; add one, or write why',
                                                           'people has no route_template; set one, or own_pages to false for records without pages', *['people: x points at records, so it needs ref_content_type'] * 2])
        model['types'][0].update(own_pages=False, fields=[])
        model['pages']['/about/']['saw'] = 'About the company'
        self.assertEqual(migration.model_problems(model), [])

    def test_inventory_lists_addresses_redirects_types_fields_media_forms_and_videos(self):
        ok, summary = self.inventory()
        self.assertTrue(ok, summary)
        result = migration.result('inventory')
        rows = {row['path']: row for row in result['urls']}
        self.assertEqual(rows['/old']['redirects_to'], BASE + '/about/')
        self.assertEqual(rows['/people/person-1/']['source_type'], 'people')
        self.assertEqual(result['types']['people']['count'], 5)
        self.assertEqual(len(result['videos']), 1)
        self.assertEqual(len(result['forms']), 1)
        # A badge from another site and a picture with clickable regions are listed for a person to decide.
        self.assertEqual([(item['kind'], item['used_on']) for item in result['outside']], [('image_map', ['/about/']), ('img', ['/about/'])])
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
        with patch.dict(os.environ, {'TYPEROLL_API_KEY': 'x'}), patch.object(trlib, 'server_version', lambda: '0.45.169'):
            self.assertIn('These files are from 0.45.9', migration.version_warning())
        with patch.dict(os.environ, {'TYPEROLL_API_KEY': 'x'}), patch.object(trlib, 'server_version', lambda: '0.45.9'):
            self.assertIsNone(migration.version_warning())

    def test_writing_needs_approvals_makes_drafts_and_can_run_again(self):
        self.model()
        cms = Cms()
        self.run_import(cms, 'prototype', apply=False)
        self.assertEqual((cms.pages, cms.types, migration.result('prototype')), ({}, {}, None))
        with self.assertRaisesRegex(migration.StepError, 'prototype has no saved result'):
            self.run_import(cms, 'import')
        ok, data = self.run_import(cms, 'prototype')
        self.assertTrue(ok, data)
        self.assertEqual(sorted(cms.pages), ['home', 'people-people-person-1'])
        with self.assertRaisesRegex(migration.StepError, 'prototype is not approved'):
            self.run_import(cms, 'import')
        migration.approve('prototype', 'Owner')
        ok, data = self.run_import(cms, 'import')
        self.assertTrue(ok, data)
        self.assertEqual((data['counts']['created'], data['counts']['unchanged']), (5, 2))
        # No page names a boss: either the old pages were read too narrowly, or the field is not needed.
        self.assertEqual(data['empty_fields'], {'people': ['boss']})
        person = cms.pages['people-people-person-1']
        self.assertEqual((person['slug'], person['template'], person['date_published'], 'path' in person), ('person-1', 'people', '2021-02-03T10:00:00', False))
        # Exact text, links to the old site as paths, and the original file instead of the resized one.
        self.assertEqual(person['blocks'][0]['data']['html'], '<p>About <strong>1</strong> <a href="/about/">us</a></p>')
        self.assertEqual(person['fields'], {'email': 'p@example.com', 'photo': 'https://media.example.test/p1.jpg'})
        self.assertEqual(self.run_import(cms, 'import')[1]['counts']['unchanged'], 7)

    def test_a_prototype_has_every_kind_and_an_import_has_every_page(self):
        self.model()
        with patch.object(Migration, 'PROTOTYPE', ['/']):
            ok, data = self.run_import(Cms(), 'prototype')
        self.assertEqual((ok, data['missing']), (False, ['people']))
        cms = Cms()
        self.run_import(cms, 'prototype')
        migration.approve('prototype', 'Owner')
        (write_pages.folder() / 'about.json').unlink()
        ok, data = self.run_import(cms, 'import')
        self.assertEqual((ok, data['missing']), (False, ['/about/']))

    def test_what_is_not_plain_is_refused_and_never_half_made(self):
        self.model()
        self.write('/', blocks=[{'type': 'core/prose', 'data': {'html': {'copy': 'main'}}}, {'type': 'core/prose', 'data': {'html': {'copy': 'none'}, 'nothing': 1}}], fields={'x': 1})
        cms = Cms()
        ok, data = self.run_import(cms, 'prototype')
        self.assertEqual((ok, 'home' in cms.pages), (False, False))
        self.assertEqual(data['refused']['/'], ['page has no field x', 'copy main holds <form>: choose a smaller part, and make the rest as blocks', 'copy none fits 0 places; it must fit one', 'core/prose has no field nothing'])
        self.write('/', content_type='people')
        self.assertIn('the note says page, the page file says people', self.run_import(cms, 'prototype')[1]['refused']['/'])
        (write_pages.folder() / 'broken.json').write_text('{"path": "/x/", "titel": "X"}')
        with self.assertRaisesRegex(migration.StepError, 'broken.json: check title, content_type, titel'):
            write_pages.files()

    def test_records_point_at_each_other_and_can_do_without_pages(self):
        model = self.answered()
        model['types'][0]['own_pages'] = False
        model['pages']['/people/person-1/']['to'] = '/people/'
        pages.store(model)
        migration.approve('model', 'Owner')
        self.files()
        self.write('/people/person-1/', fields={'boss': {'ref': '/people/person-2/'}})
        migration.write_json(write_pages.folder() / 'kim.json', {'path': None, 'id': 'kim', 'title': 'Kim', 'content_type': 'people', 'fields': {'boss': {'ref': 'nobody'}}})
        cms = Cms()
        with patch.object(Migration, 'PROTOTYPE', [*self.PROTOTYPE, 'kim']):
            ok, data = self.run_import(cms, 'prototype')
        # The old site's own redirect comes along, and is not listed twice.
        self.assertEqual((data['refused'], data['redirects']), ({'kim': ['nobody is no page file']}, [{'from': '/people/person-1/', 'to': '/people/'}, {'from': '/old', 'to': '/about/'}]))
        person = cms.pages['people-people-person-1']
        self.assertEqual((person['fields'], person['own_page'], person['slug']), ({'boss': 'people-people-person-2'}, False, 'people-people-person-1'))

    def test_the_import_makes_every_redirect_and_a_bad_one_stops_it(self):
        model = self.answered()
        pages.store(model)
        migration.approve('model', 'Owner')
        self.files()
        self.write('/Om oss/', title='Om oss', blocks=[{'type': 'core/prose', 'data': {'html': '<p>Hej</p>'}}])
        model['pages']['/people/person-3/'].update(type='skip', to='gone')
        (write_pages.folder() / 'people-person-3.json').unlink()
        pages.store(model)
        migration.approve('model', 'Owner')
        cms = Cms()
        with patch.object(Migration, 'PROTOTYPE', [*self.PROTOTYPE, '/Om oss/']):
            ok, data = self.run_import(cms, 'prototype')
        # The prototype only checks; an address Typeroll cannot take gets a safe one and a redirect.
        self.assertEqual((ok, cms.redirects, data['redirect_problems']), (True, {}, {}), data)
        self.assertIn({'from': '/Om oss/', 'to': '/om-oss/'}, data['redirects'])
        self.assertNotIn('/people/person-3/', [row['from'] for row in data['redirects']])
        self.assertEqual(cms.pages['page-om-oss']['slug'], 'om-oss')
        migration.approve('prototype', 'Owner')
        ok, data = self.run_import(cms, 'import')
        self.assertTrue(ok, data)
        self.assertEqual((cms.redirects['/old'], cms.redirects['/Om oss/']), ('/about/', '/om-oss/'))
        self.assertEqual(write_pages.own_redirects({'source': BASE, 'urls': [{'path': '/x', 'status': 302, 'redirects_to': BASE + '/about'}]}, model), [{'from': '/x', 'to': '/about/'}])
        cms.redirects.clear()
        with patch.object(write_pages, 'own_redirects', lambda inventory, model, hosts: [{'from': '/x/', 'to': '/bad/'}]):
            ok, data = self.run_import(cms, 'import')
        self.assertEqual((ok, cms.redirects, data['redirect_problems']), (False, {}, {'/x/': 'loop'}))

    def test_a_redirect_to_the_sites_own_address_stays_on_the_site(self):
        model = self.answered()
        # The old site sends old addresses to its own domain over http, with or without www.
        rows = [{'path': '/a', 'status': 301, 'redirects_to': 'http://Site.example.org/about'},
                {'path': '/b', 'status': 301, 'redirects_to': 'https://www.site.example.org'},
                {'path': '/c', 'status': 301, 'redirects_to': 'https://elsewhere.example.net/x'}]
        inventory = {'source': 'https://old.example.com', 'urls': rows}
        cms = Cms()
        cms.site.update(domain='www.site.example.org', urls={'production': 'https://site.example.org/', 'nested': {'ignored': True}})
        with patch.object(trlib, 'call', cms):
            hosts = write_pages.own_hosts(inventory)
        self.assertEqual(hosts, {'old.example.com', 'site.example.org'})
        self.assertEqual(write_pages.own_redirects(inventory, model, hosts), [
            {'from': '/a', 'to': '/about/'}, {'from': '/b', 'to': '/'}, {'from': '/c', 'to': 'https://elsewhere.example.net/x'}])
        # Without the site's addresses only the old host counts, as before.
        self.assertEqual(write_pages.own_redirects(inventory, model)[0], {'from': '/a', 'to': 'http://Site.example.org/about'})
        # A site the CMS cannot describe still has the old host.
        with patch.object(trlib, 'call', side_effect=RuntimeError('HTTP 500')):
            self.assertEqual(write_pages.own_hosts(inventory), {'old.example.com'})

    def test_an_approved_type_without_pages_is_made_too(self):
        model = self.answered()
        pages.add_type(model, 'events', 'Event', 'Events')
        model['types'][-1]['template'] = None
        pages.store(model)
        migration.approve('model', 'Owner')
        self.files()
        cms = Cms()
        ok, data = self.run_import(cms, 'prototype')
        self.assertTrue(ok, data)
        self.assertEqual((sorted(cms.types), sorted(data['content_types_created'])), (['events', 'people'], ['events', 'people']))

    def test_a_page_changed_in_the_cms_or_made_by_somebody_else_is_never_replaced(self):
        self.model()
        cms = Cms()
        cms.pages['home'] = {'id': 'home', 'title': 'Already here'}
        ok, data = self.run_import(cms, 'prototype')
        self.assertEqual((ok, cms.pages['home'], data['taken']), (False, {'id': 'home', 'title': 'Already here'}, ['home']))
        del cms.pages['home']
        self.run_import(cms, 'prototype')
        cms.pages['people-people-person-1']['title'] = 'Edited by the owner'
        for path in self.PROTOTYPE:
            self.write(path, seo_title='New')
        ok, data = self.run_import(cms, 'prototype')
        self.assertEqual((data['changed_in_cms'], cms.pages['people-people-person-1']['title'], data['counts']['updated']), (['people-people-person-1'], 'Edited by the owner', 1))

    def test_writing_continues_after_a_failed_page_and_a_failed_file(self):
        self.model()
        cms = Cms()
        cms.fail_create = {'home'}
        cms.fail_media = {BASE + '/wp-content/uploads/p1.jpg', BASE + '/wp-content/uploads/p1-300x200.jpg'}
        ok, data = self.run_import(cms, 'prototype')
        self.assertEqual((ok, data['failed'], data['failed_media']), (False, ['home'], [BASE + '/wp-content/uploads/p1-300x200.jpg']))
        # The reason comes with the page, so nobody has to send it again by hand to find out.
        self.assertEqual(data['why'], {'home': 'create_page failed'})
        self.assertEqual(data['media_why'], {BASE + '/wp-content/uploads/p1-300x200.jpg': BASE + '/wp-content/uploads/p1-300x200.jpg answered HTTP 404'})
        # A migration writes as an import, so its new fields accept imports.
        self.assertTrue(all('import' in field['writable_by'] for entry in cms.types.values() for field in entry['fields']))
        # Without an original the file that was shown is used.
        cms.fail_create, cms.fail_media = set(), {BASE + '/wp-content/uploads/p1.jpg'}
        ok, data = self.run_import(cms, 'prototype')
        self.assertTrue(ok, data)
        self.assertEqual(data['counts']['created'], 1)

    def test_a_refused_file_is_copied_from_here_made_to_fit(self):
        self.model()
        cms = Cms()
        cms.fail_media = {BASE + '/wp-content/uploads/p1.jpg'}
        cms.by_hand = {BASE + '/wp-content/uploads/p1.jpg': 'https://media.example.test/p1-2560.jpg'}
        ok, data = self.run_import(cms, 'prototype')
        self.assertTrue(ok, data)
        self.assertEqual(cms.pages['people-people-person-1']['fields']['photo'], 'https://media.example.test/p1-2560.jpg')

    def test_a_file_name_keeps_its_type_and_a_large_file_is_made_smaller(self):
        long = 'https://old.example.com/4269-specification-sheet-nordic-sensi-chair-hospital-se-a4-sep2022_final_print.pdf'
        self.assertEqual(media_fit.short_name(long), '4269-specification-sheet-nordic-sensi-chair-hospital-se-a4-s.pdf')
        self.assertEqual(media_fit.short_name('https://x.test/a/B%C3%A5t%20bild.JPG'), 'Bat-bild.jpg')
        if not media_fit.shutil.which('ffmpeg'):
            self.skipTest('ffmpeg is not installed')
        folder = Path(tempfile.mkdtemp())
        picture = folder / 'big.png'
        media_fit.ffmpeg('-f', 'lavfi', '-i', 'testsrc=size=3200x1800:rate=1', '-frames:v', '1', picture)
        with patch.object(media_fit, 'LIMIT', picture.stat().st_size - 1):
            fitted = media_fit.fit(picture)
        self.assertEqual((fitted.suffix, fitted.stat().st_size < picture.stat().st_size), ('.png', True))
        self.assertIs(media_fit.fit(picture), picture)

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
        self.assertEqual((data['counts']['created'], data['taken'], len(cms.pages)), (0, [], 2))

    def test_writing_stops_on_an_existing_type_that_differs(self):
        self.model()
        cms = Cms()
        cms.types['people'] = {'name': 'people', 'fields': [{'name': 'email', 'type': 'text'}]}
        with self.assertRaisesRegex(migration.StepError, 'another type: email, photo, boss'):
            self.run_import(cms, 'prototype')
        self.assertEqual(cms.pages, {})

    def test_linked_images_without_alt_text_are_listed_before_writing_and_still_written(self):
        self.model()
        self.write('/', blocks=[{'id': 'logo', 'type': 'core/image', 'data': {'src': '/logo.png', 'link': '/partner/', 'alt': ''}},
                                {'id': 'copy', 'type': 'core/prose', 'data': {'html': '<p><a href="/offer/"><img src="/o.png" alt=""></a> <a href="/named/"><img src="/n.png" alt="Named"></a></p>'}}])

        class Reporting(Cms):
            """Typeroll lists what its own check finds on the pages it creates."""
            def __call__(self, tool, args=None):
                answer = super().__call__(tool, args)
                if tool == 'create_page' and args['id'] == 'people-people-person-1':
                    answer['validation_issues'] = [{'code': 'image_link_unnamed', 'message': 'Image link has no accessible name: /elsewhere', 'page_id': args['id'],
                                                    'path': '/people/person-1', 'block_id': 'b1', 'block_type': 'core/prose', 'field': 'html'}]
                return answer
        cms = Reporting()
        _, dry = self.run_import(cms, 'prototype', apply=False)
        self.assertEqual(cms.pages, {})
        self.assertEqual([(issue['page_id'], issue['path'], issue['block_id'], issue['block_type'], issue['field'], issue['message']) for issue in dry['validation_issues']], [
            ('home', '/', 'logo', 'core/image', 'alt', 'Image link has no accessible name: /partner/'),
            ('home', '/', 'copy', 'core/prose', 'html', 'Image link has no accessible name: /offer/')])
        self.assertIn('a publication refuses them', dry['validation_note'])
        # Reported, not refused: the pages are written, with what Typeroll found added once.
        ok, data = self.run_import(cms, 'prototype')
        self.assertTrue(ok, data)
        self.assertIn('home', cms.pages)
        self.assertEqual([issue['message'].rsplit(' ', 1)[1] for issue in data['validation_issues']], ['/partner/', '/offer/', '/elsewhere'])

    def test_an_image_link_is_named_as_the_publication_names_it(self):
        found = write_pages.unnamed_image_links('<a href="/a"><img src="/a.png" alt=""></a><a href="/b"><img src="/b.png" alt="B"></a><a href="/c" aria-label="C"><img src="/c.png"></a>'
                                                '<a href="/d"><img src="/d.png"> Text</a><a href="/e"><span hidden>Hidden</span><span aria-hidden="true">x</span><img src="/e.png"/></a>'
                                                '<a href="/f" aria-labelledby="t"><img src="/f.png"></a><span id="t">Label</span><a href="/g" title="G"><img src="/g.png"></a><a href="/h">No image</a>')
        self.assertEqual(found, ['/a', '/e'])
        self.assertEqual(write_pages.content_issues({'id': 'x', 'fields': {'bio': '<a href="/y"><img src="/y.png"></a>'}, 'blocks': [{'type': 'core/image', 'data': {'link': '/z', 'alt': 'Z'}}]}, '/x/'),
                         [{'code': 'image_link_unnamed', 'message': 'Image link has no accessible name: /y', 'page_id': 'x', 'path': '/x/', 'block_id': None, 'block_type': None, 'field': 'bio'}])

    def test_the_journal_belongs_to_one_site(self):
        self.model()
        self.run_import(Cms(), 'prototype')
        Path('typeroll.json').write_text(json.dumps({**CONFIG, 'site_id': 'other'}))
        with self.assertRaisesRegex(migration.StepError, 'another site'):
            self.run_import(Cms(), 'prototype')

    def test_without_a_browser_nothing_is_written(self):
        self.model()
        cms = Cms()
        def no_browser(wanted):
            raise migration.StepError('The saved pages could not be opened in a browser, and nothing was written')
        with patch.object(trlib, 'call', cms), patch.object(page_source, 'parts', no_browser):
            with self.assertRaisesRegex(migration.StepError, 'nothing was written'):
                write_pages.run('prototype', self.PROTOTYPE, True)
        self.assertEqual((cms.types, cms.pages), ({}, {}))
        self.assertNotIn('create_content_type', cms.calls)

    def test_an_existing_type_with_other_addresses_or_template_stops_with_a_question(self):
        self.model()
        model = migration.result('model')
        model['types'][0]['sort_field'] = 'title'
        pages.store(model)
        migration.approve('model', 'Owner')
        fields = [{'name': 'email', 'type': 'email'}, {'name': 'photo', 'type': 'image'}, {'name': 'boss', 'type': 'page_ref'}]
        cms = Cms()
        # Made earlier, for example for a first draft: the same fields, another address and template.
        cms.types['people'] = {'name': 'people', 'fields': fields, 'route_template': '/team/{slug}', 'template': 'page'}
        with self.assertRaises(migration.StepError) as stop:
            self.run_import(cms, 'prototype')
        message = str(stop.exception)
        self.assertIn("people exists, but its route_template is '/team/{slug}', the model says '/people/{slug}/'", message)
        self.assertIn("template is 'page', the model says 'people'", message)
        self.assertIn("sort_field is 'not set', the model says 'title'", message)
        self.assertIn('Ask the owner which is right', message)
        self.assertNotIn('create_content_type', cms.calls)
        self.assertEqual(cms.pages, {})
        # The same type, spelled with or without the closing slash, passes.
        cms.types['people'].update(route_template='/people/{slug}', template='people', sort_field='title')
        ok, data = self.run_import(cms, 'prototype')
        self.assertTrue(ok, data)

    def test_a_field_every_page_has_is_found_before_the_owner_is_asked(self):
        model = self.answered()
        model['types'][0]['fields'].append({'name': 'body', 'label': 'Body', 'type': 'richtext'})
        self.assertIn('people: body is already a field of every page; remove it, or use another name', migration.model_problems(model))
        # The list follows Typeroll's own.
        source = (Path(__file__).resolve().parents[1] / 'packages/shared/src/page-content-model.ts').read_text()
        listed = source.split('PAGE_BUILTIN_FIELDS = new Set([', 1)[1].split(']);', 1)[0]
        self.assertEqual(migration.PAGE_FIELDS, set(re.findall(r"'([a-z_]+)'", listed)))

    def test_copied_text_is_exact_and_clean(self):
        text, other = page_source.clean('<div class="x"><h1>Title</h1><p>One <b>two</b> &amp; <a href="/a" onclick="x()">three</a><br>four</p><p data-tr-hidden="">Secret <img src="/s.jpg"></p><p> </p></div>', lambda url: 'new' + url)
        self.assertEqual((text, other), ('<h2>Title</h2><p>One <strong>two</strong> &amp; <a href="new/a">three</a><br>four</p>', []))
        for source, expected in (('<img src="/a.jpg">', '<img>'), ('<form></form>', '<form>'), ('<div data-tr-bg="/a.jpg">x</div>', 'a background picture'), ('<custom-tag>x</custom-tag>', '<custom-tag>'), ('<iframe></iframe>', '<iframe>')):
            self.assertEqual(page_source.clean(source)[1], [expected], source)

    def test_a_long_page_says_which_pictures_were_cut(self):
        self.inventory()
        file = migration.private() / 'pages' / f"{inventory.page_key(BASE + '/about/')}.json"
        migration.write_json(file, {**migration.read_json(file), 'screen_problems': ['390 px: only the top 40000 of 90000 px is pictured; the text is complete']})
        shown = page_source.describe('/about/')
        self.assertEqual(shown['pictures_cut'], ['390 px: only the top 40000 of 90000 px is pictured; the text is complete'])
        self.assertIn('h1: Page', shown['shows'][0])
        self.assertNotIn('pictures_cut', page_source.describe('/'))

    def test_a_failed_call_says_why_without_addresses(self):
        client = trlib.Client(CONFIG)
        client.tools = {'x': {'inputSchema': {}}}
        with patch.object(client, 'rpc', return_value={'isError': True, 'content': [{'type': 'text', 'text': 'Unknown field a, see https://signed.example.test/?token=1'}]}), self.assertRaisesRegex(RuntimeError, r'^x failed \(no retry\): Unknown field a, see \(address\)$'):
            client.invoke('x', {})

    def test_the_journal_belongs_to_one_site(self):
        self.model()
        self.run_import(Cms(), 'prototype')
        Path('typeroll.json').write_text(json.dumps({**CONFIG, 'site_id': 'other'}))
        with self.assertRaisesRegex(migration.StepError, 'another site'):
            self.run_import(Cms(), 'prototype')

    def compare(self, old, new, kind=None, outline=(), media=None, **row):
        answers = {'ok': True, 'hops': [], 'final_url': 'https://new.example.com/about/'}
        row = {'path': '/about/', 'url': BASE + '/about/', 'status': 200, **row}
        with patch.object(verify_migration, 'probe', return_value={**answers, **row.pop('answer', {})}), \
                patch.object(verify_migration, 'fetch', return_value=(200, None, new.encode())):
            saved = {'html': old, 'forms': 0, 'videos': re.findall(r'src="(https://www.youtube[^"]+)', old), 'outline': list(outline)}
            return verify_migration.check_page(row, BASE, 'https://new.example.com', saved, kind, media)[0]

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

    def test_pictures_with_text_wait_for_the_owner_and_are_compared_with_the_answer(self):
        self.model()
        prices, poster = BASE + '/wp-content/uploads/prices-1024x768.jpg', BASE + '/poster.png'
        self.assertEqual(text_pictures.add('/about/', prices, 'price_list', 'Prices 2026'), 1)
        self.assertEqual(text_pictures.add('/about/', BASE + '/wp-content/uploads/prices.jpg', 'price_list'), 1)
        text_pictures.add('/about/', poster, 'poster')
        with self.assertRaisesRegex(migration.StepError, 'KIND is one of'):
            text_pictures.add('/about/', poster, 'unknown')
        # The prototype waits until the owner has been asked.
        cms = Cms()
        with self.assertRaisesRegex(migration.StepError, '2 pictures with text are listed, and the owner has not been asked'):
            self.run_import(cms, 'prototype')
        self.assertEqual(cms.calls, ['get_import_readiness'])
        text_pictures.asked('Owner')
        self.assertEqual((text_pictures.choice_of(prices), text_pictures.choice_of(poster)), ('keep', 'keep'))
        text_pictures.choose('text', 'Owner', picture=prices)
        self.assertEqual(text_pictures.choice_of(BASE + '/prices-300x200.jpg'), 'text')
        with self.assertRaisesRegex(migration.StepError, 'not in the list'):
            text_pictures.choose('both', 'Owner', picture=BASE + '/other.jpg')
        self.assertIn('| /about/ | ' + prices + ' | price_list | Prices 2026 | text |', text_pictures.table())
        ok, data = self.run_import(Cms(), 'prototype')
        self.assertTrue(ok, data)
        # A picture whose text was written out needs its row in the content change log.
        content_changes.add('/people/person-1/', 'corrected', 'A name')
        self.assertEqual(content_changes.problems(), [f'/about/ has a picture whose text was written out ({prices}), but no reformatted row'])
        content_changes.add('/about/', 'reformatted', 'The price list is a table now')
        self.assertEqual(content_changes.problems(), [])
        # The comparison checks the new page against the answer.
        outline = [{'kind': 'image', 'src': prices}, {'kind': 'image', 'src': poster}, {'kind': 'image', 'src': BASE + '/team.jpg'}]
        media = {'moved': {'poster': 'poster-copy'}, 'text': text_pictures.by_key()}
        right = self.compare('<h1>T</h1>', '<h1>T</h1><a href="/media/poster-copy.png"><img src="/media/poster-copy-640w.webp" alt="Summer party, 1 June"></a>'
                             '<img src="/media/team.jpg" alt="">', outline=outline, media=media)
        self.assertEqual((right['problems'], right['notes']), ([], []))
        wrong = self.compare('<h1>T</h1>', '<h1>T</h1><img src="/media/prices.jpg" alt=""><img src="/media/poster-copy.png" alt="">',
                             outline=outline, media=media)
        self.assertEqual(wrong['problems'], [f'a picture with text is still a picture, though the owner chose text: {prices}',
                                             f'a picture with text has no alt text: {poster}', f'a picture with text does not link to its full size: {poster}'])
        self.assertEqual(wrong['notes'], [f'1 pictures of the old page are not here, such as {BASE}/team.jpg'])
        gone = self.compare('<h1>T</h1>', '<h1>T</h1>', outline=outline, media=media)
        self.assertEqual(gone['problems'], [f'1 pictures with text missing, which the owner chose to keep, such as {poster}'])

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
        with self.assertRaisesRegex(migration.StepError, '7 new pages have not been looked at'):
            verify_migration.verify('https://new.example.com')
        for path in migration.result('model')['pages']:
            pages.check(path, 'Same texts and pictures')
        # A page file that changes has to be looked at again.
        self.write('/about/', seo_title='Other')
        self.assertEqual(pages.left(migration.result('model'))['not_checked'], ['/about/'])
        pages.check('/about/', 'Same texts and pictures')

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
            with patch.object(verify_migration, 'browse', return_value=({'/about/': []}, None)) as browse:
                ok, summary = verify_migration.verify('https://new.example.com')
            self.assertTrue(ok, summary)
            self.assertIn('/about/', browse.call_args.args[1])
        report = {'launch_ready': True, 'issues': [], 'warnings': [{'id': 'w', 'detail': 'Look'}]}
        with patch.object(trlib, 'call', return_value=report):
            with self.assertRaisesRegex(migration.StepError, 'content change log is empty'):
                migration.handover()
            content_changes.add('/about/', 'corrected', 'A typing error', 'Abuot', 'About')
            # An accepted difference on every page needs a row for the whole site.
            with self.assertRaisesRegex(migration.StepError, r'\* has an accepted difference'):
                migration.handover()
            content_changes.add('*', 'left_out', 'The old videos', why='The owner asked for it')
            self.assertTrue(migration.handover())
        self.assertIn('| 1 | /about/ | A typing error | Abuot | About |  |', (migration.folder() / 'content-changes.md').read_text())
        self.assertIn('- w: Look', (migration.folder() / 'handover.md').read_text())
        self.assertTrue(all(row['done'] for row in migration.status()))

    def test_content_change_log_keeps_rows_and_names_what_is_missing(self):
        self.assertEqual(len(content_changes.problems()), 1)
        content_changes.none('Compared word for word')
        self.assertEqual(content_changes.problems(), [])
        self.assertIn('Nothing was changed. Compared word for word', content_changes.write().read_text())
        self.assertEqual(content_changes.add('/a/', 'check', 'Old price | 2019'), 1)
        self.assertEqual(content_changes.add('/a/', 'check', 'Old price | 2019'), 1)
        self.assertIn('Old price \\| 2019', content_changes.write().read_text())
        with self.assertRaisesRegex(migration.StepError, 'The log has 1 changes'):
            content_changes.none('Nothing')
        migration.write_json(migration.folder() / 'accepted.json', {'/b/': ['text missing'], '/a/': ['images']})
        self.assertEqual(content_changes.problems(), ['/b/ has an accepted difference that is not in the content change log'])
        for bad in (('a', 'check', 'x'), ('/a/', 'other', 'x'), ('/a/', 'check', ' ')):
            with self.assertRaises(migration.StepError):
                content_changes.add(*bad)
        content_changes.remove(1)
        self.assertEqual(len(content_changes.load()['changes']), 0)

    def test_content_change_log_is_written_in_the_owners_language_with_temporary_solutions(self):
        content_changes.add('*', 'temporary', 'A copy of the league table banner', why='Its sender has not allowed the copy yet')
        content_changes.add('/a/', 'check', 'Opening hours from 2019')
        english = content_changes.write().read_text()
        self.assertIn('## Temporary solutions: to replace or confirm', english)
        self.assertIn('| 1 | The whole site | A copy of the league table banner |  |  | Its sender has not allowed the copy yet |', english)
        self.assertLess(english.index('## To check'), english.index('## Temporary'))
        path = content_changes.start_labels()
        labels = migration.read_json(path)
        labels.update(title='Innehållsändringar', whole_site='Hela webbplatsen', columns=['Nr', 'Sida', 'Vad', 'Förut', 'Nu', 'Varför'])
        labels['kinds']['temporary'] = 'Tillfälliga lösningar'
        del labels['kinds']['check']
        migration.write_json(path, labels)
        # A second call keeps the translation.
        content_changes.start_labels()
        written = content_changes.write().read_text()
        self.assertTrue(written.startswith('# Innehållsändringar\n'))
        self.assertIn('## Tillfälliga lösningar\n\n| Nr | Sida | Vad | Förut | Nu | Varför |', written)
        self.assertIn('| 1 | Hela webbplatsen |', written)
        # What the translation lacks stays in English rather than disappearing.
        self.assertIn('## To check: unchanged, but looks wrong or out of date', written)
        migration.write_json(path, {**labels, 'columns': ['Nr']})
        with self.assertRaisesRegex(migration.StepError, 'columns in content-changes-labels.json has 6 names'):
            content_changes.write()

    def test_css_report_groups_findings_and_wants_reasons(self):
        answers = {'read_site_settings': {'settings': {'custom_css': '.a{color:#123456}'}},
                   'lint_design_tokens': {'findings': [{'code': 'hardcoded_color', 'source': 'page:about', 'value': '#123456', 'suggestions': ['primary']}] * 2, 'css_findings': []}}
        with patch.object(trlib, 'call', lambda tool, args=None: answers[tool]):
            data = css_report.report({'#123456': 'Their brand colour'})
        self.assertEqual([(row['place'], row['used'], row['reason']) for row in data['rows']], [('site', 1, ''), ('page:about', 2, 'Their brand colour')])
        self.assertEqual(data['without_reason'], 1)


if __name__ == '__main__':
    unittest.main()
