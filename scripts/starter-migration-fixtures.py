"""Synthetic tests of the starter's migration steps: no network, no CMS."""
import contextlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1] / 'packages/mcp-server/workspace-templates/scripts/typeroll'
sys.path.insert(0, str(ROOT))
import convert_breakdance
import convert_text
import css_report
import import_content
import inventory
import migration
import propose_model
import trlib
import verify_migration

BASE = 'https://old.example.com'
CONFIG = {'portal': 'https://cms.example.test', 'organization_id': 'org', 'site_id': 'site', 'version': 'main'}


class Cms:
    """A small CMS that remembers what it was told."""

    def __init__(self):
        self.pages, self.types, self.calls, self.fail_media, self.fail_create = {}, {}, [], set(), set()

    def __call__(self, tool, args=None):
        args = args or {}
        self.calls.append(tool)
        if tool == 'get_import_readiness':
            return {'ready': True}
        if tool == 'list_content_types':
            return {'content_types': list(self.types.values())}
        if tool == 'list_page_templates':
            return {'templates': [{'id': 'person'}]}
        if tool == 'create_content_type':
            self.types[args['name']] = args
            return {}
        if tool == 'read_block_type':
            return {'block_type': {'schema': [{'name': name} for name in ('html', 'src', 'alt', 'caption', 'source', 'video_url', 'click_to_load')]}}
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
        return 200, None, b'<title>Home</title><h1>Hi</h1><a href="/old">x</a><img src="/a.png"><form></form><iframe src="https://www.youtube.com/embed/abcdef1"></iframe>'
    if path == '/old':
        return 301, '/about/', b''
    if path in ('/about/', *(f'/people/person-{n}/' for n in range(1, 6))):
        return 200, None, b'<h1>Page</h1><main><p>Same text here</p></main>'
    return 404, None, b''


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
        return inventory.build(BASE, 100, False, get=site)

    def model(self, **changes):
        self.inventory()
        types, loose = propose_model.propose(migration.result('inventory'))
        entry = next(item for item in types if item['source_type'] == 'people')
        entry.update(undecided=[], template='person', **changes)
        migration.save('model', True, types=types, pages_without_type=loose)
        migration.approve('model', 'Owner')
        return entry

    def test_steps_wait_for_the_one_before_and_for_the_owner(self):
        with self.assertRaisesRegex(migration.StepError, 'inventory has no saved result'):
            migration.require('model')
        self.inventory()
        migration.require('model')
        migration.save('model', True, types=[{'source_type': 'people', 'content_type': 'people', 'undecided': ['Skip?']}])
        with self.assertRaisesRegex(migration.StepError, 'not approved'):
            migration.require('prototype')
        with self.assertRaisesRegex(migration.StepError, 'open questions'):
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

    def test_a_skipped_type_needs_a_reason(self):
        self.assertIn('people is skipped without a reason', migration.model_problems({'types': [{'source_type': 'people', 'skip': True}]}))

    def test_inventory_lists_addresses_redirects_types_fields_media_forms_and_videos(self):
        ok, summary = self.inventory()
        self.assertTrue(ok, summary)
        result = migration.result('inventory')
        rows = {row['path']: row for row in result['urls']}
        self.assertEqual(rows['/old']['redirects_to'], BASE + '/about/')
        self.assertEqual(rows['/people/person-1/']['type'], 'people')
        self.assertEqual(result['types']['people']['count'], 5)
        self.assertEqual({field['name']: field['type'] for field in result['types']['people']['fields']}, {'email': 'email', 'start': 'date'})
        self.assertEqual(len(result['videos']), 1)
        self.assertEqual(len(result['forms']), 1)
        self.assertIn(BASE + '/a.png', [item['url'] for item in result['media']])
        # Page text stays out of the committed result.
        self.assertNotIn('Same text', (migration.folder() / 'inventory.json').read_text())

    def test_inventory_does_not_pass_when_something_could_not_be_read(self):
        ok, summary = inventory.build(BASE, 100, False, get=lambda url, method='GET': (503, None, b'') if url.endswith('/about/') else site(url))
        self.assertFalse(ok)
        self.assertIn('1 addresses could not be read.', summary['notes'])
        ok, _ = inventory.build(BASE, 2, False, get=site)
        self.assertFalse(ok)

    def test_a_crawl_is_resumed_without_fetching_again(self):
        self.inventory()
        asked = []
        inventory.build(BASE, 100, False, get=lambda url, method='GET': asked.append(url) or site(url))
        self.assertNotIn(BASE + '/about/', asked)

    def test_the_proposed_model_has_types_routes_and_templates(self):
        self.inventory()
        types, loose = propose_model.propose(migration.result('inventory'))
        people = types[0]
        self.assertEqual((people['content_type'], people['route_template'], people['template'], people['body']), ('people', '/people/{slug}/', 'people', 'text'))
        self.assertEqual(loose, ['/', '/about/'])

    def test_a_source_without_an_api_uses_the_records_the_agent_wrote(self):
        rows = [{'id': 1, 'slug': 'a', 'link': BASE + '/about/', 'title': {'rendered': 'A'}, 'content': {'rendered': '<p>x</p>'}, 'acf': {'start': '2024-05-01'}}]
        migration.write_json(migration.private() / 'records/article.json', rows)
        plain = lambda url, method='GET': (404, None, b'') if '/wp-json/' in url else site(url)
        ok, _ = inventory.build(BASE, 100, False, get=plain)
        result = migration.result('inventory')
        self.assertEqual((ok, result['wordpress'], result['types']['article']['fields'][0]['type']), (True, False, 'date'))
        migration.write_json(migration.private() / 'records/article.json', rows * 2)
        with self.assertRaisesRegex(migration.StepError, 'one id'):
            inventory.build(BASE, 100, False, get=plain)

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
        self.assertEqual(len(cms.pages), 3)
        with self.assertRaisesRegex(migration.StepError, 'prototype is not approved'):
            self.run_import(cms, 'import')
        migration.approve('prototype', 'Owner')
        ok, data = self.run_import(cms, 'import')
        self.assertTrue(ok, data)
        self.assertEqual((data['counts']['created'], data['counts']['unchanged']), (2, 3))
        page = cms.pages['people-1']
        self.assertEqual((page['title'], page['slug'], page['template'], page['date_published']), ('Person & 1', 'person-1', 'person', '2021-02-03T10:00:00'))
        self.assertEqual(page['fields'], {'email': 'p1@example.com', 'start': '2021-02-03'})
        self.assertNotIn('path', page)
        # The original file was copied, not the resized one.
        self.assertEqual(page['blocks'][1]['data']['src'], 'https://media.example.test/p1.jpg')
        ok, data = self.run_import(cms, 'import')
        self.assertEqual(data['counts']['unchanged'], 5)

    def test_import_never_replaces_a_page_changed_in_the_cms_or_made_by_somebody_else(self):
        self.model()
        cms = Cms()
        cms.pages['people-1'] = {'id': 'people-1', 'title': 'Already here'}
        ok, data = self.run_import(cms, 'prototype')
        self.assertFalse(ok)
        self.assertEqual(cms.pages['people-1'], {'id': 'people-1', 'title': 'Already here'})
        self.assertEqual(data['taken'], ['people-1'])
        del cms.pages['people-1']
        self.run_import(cms, 'prototype')
        cms.pages['people-1']['title'] = 'Edited by the owner'
        records = migration.private() / 'records/people.json'
        records.write_text(records.read_text().replace('About', 'New'))
        ok, data = self.run_import(cms, 'prototype')
        self.assertEqual(data['changed_in_cms'], ['people-1'])
        self.assertEqual(cms.pages['people-1']['title'], 'Edited by the owner')
        self.assertEqual(data['counts']['updated'], 2)

    def test_import_continues_after_a_failed_page_and_a_failed_file(self):
        self.model()
        cms = Cms()
        cms.fail_create = {'people-1'}
        cms.fail_media = {BASE + '/wp-content/uploads/p5.jpg', BASE + '/wp-content/uploads/p5-300x200.jpg', BASE + '/wp-content/uploads/p1.jpg'}
        ok, data = self.run_import(cms, 'prototype')
        self.assertFalse(ok)
        self.assertEqual(data['failed'], ['people-1'])
        # p1 has no original without a size: the shown file is used. p5 has neither.
        self.assertEqual(data['failed_media'], [BASE + '/wp-content/uploads/p5-300x200.jpg'])
        cms.fail_create, cms.fail_media = set(), set()
        ok, data = self.run_import(cms, 'prototype')
        self.assertTrue(ok, data)
        self.assertEqual(data['counts']['created'], 1)
        self.assertEqual(cms.pages['people-5']['blocks'][1]['data']['src'], 'https://media.example.test/p5.jpg')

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
        self.assertEqual((data['counts']['created'], data['taken'], len(cms.pages)), (0, [], 3))
        self.assertEqual(cms.pages['people-1']['date_published'], '2021-02-03T10:00:00')

    def test_import_stops_on_an_existing_type_that_differs_and_on_a_missing_template(self):
        self.model()
        cms = Cms()
        cms.types['people'] = {'name': 'people', 'fields': [{'name': 'email', 'type': 'text'}]}
        with self.assertRaisesRegex(migration.StepError, 'another type: email, start'):
            self.run_import(cms, 'prototype')
        self.assertEqual(cms.pages, {})

    def test_a_page_with_something_the_converter_refuses_is_reported(self):
        self.model()
        records = migration.private() / 'records/people.json'
        records.write_text(records.read_text().replace('<p>About', '<script>x()</script><p>[gallery id=1] About'))
        ok, data = self.run_import(Cms(), 'prototype')
        self.assertFalse(ok)
        self.assertEqual(data['by_hand']['people-1'], ['script', 'shortcode gallery'])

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
        for source, expected in (('<form><input></form>', '<form>'), ('<div class="elementor-widget">x</div>', 'layout: elementor'),
                                 ('<iframe src="https://maps.example.com/x"></iframe>', 'embedded maps.example.com'), ('[contact-form-7 id="1"]', 'shortcode contact-form-7'),
                                 ('<p><a href="/x"><img src="/a.jpg"></a></p>', 'image inside a link, list or table'), ('<p onclick="a">x</p><custom-tag>y</custom-tag>', '<custom-tag>')):
            self.assertIn(expected, convert_text.convert(source)[1], source)
        self.assertEqual(convert_text.convert('<p>See [1] and [the note]</p><pre>[code]</pre>')[1], [])

    def test_breakdance_tree_becomes_sections_and_columns(self):
        style = {'background': 'rgb(0, 113, 141)', 'image': 'none', 'align': 'left', 'width': 600}
        tree = [{'type': 'section', 'style': style, 'children': [
            {'type': 'columns', 'style': {}, 'children': [
                {'type': 'column', 'style': {'width': 800}, 'children': [{'type': 'heading', 'tag': 'h1', 'text': 'Hello\nthere', 'style': {'align': 'center'}}]},
                {'type': 'column', 'style': {'width': 400}, 'children': [{'type': 'button', 'text': 'Go', 'href': '/go', 'style': {}}]}]}]},
            {'type': 'section', 'style': {'image': 'url("/bg.jpg")'}, 'children': [{'type': 'heading', 'tag': 'h1', 'text': 'Again', 'style': {}}]},
            {'type': 'accordion', 'style': {}, 'children': []}, {'type': 'heading', 'text': 'Secret', 'style': {'hidden': True}}]
        blocks, problems = convert_breakdance.convert(tree, palette={'#00718d': 'primary'})
        self.assertEqual(blocks[0]['data'], {'background': 'primary'})
        columns = blocks[0]['children'][0]
        self.assertEqual((columns['data']['ratio'], columns['slots'][0][0]['data']['text'], columns['slots'][0][0]['data']['align']), ('2-1', 'Hello there', 'center'))
        self.assertEqual(blocks[1]['children'][0]['data']['background_image'], '/bg.jpg')
        self.assertEqual(blocks[1]['children'][0]['children'][0]['data']['level'], 'h2')
        self.assertEqual(problems, ['accordion', 'hidden heading'])

    def compare(self, old, new, **row):
        answers = {'ok': True, 'hops': [], 'final_url': 'https://new.example.com/about/'}
        row = {'path': '/about/', 'url': BASE + '/about/', 'status': 200, **row}
        with patch.object(verify_migration, 'probe', return_value={**answers, **row.pop('answer', {})}), \
                patch.object(verify_migration, 'fetch', return_value=(200, None, new.encode())):
            return verify_migration.check_page(row, BASE, 'https://new.example.com', old)[0]

    def test_comparison_finds_lost_text_and_ignores_menus(self):
        old = '<header>Menu</header><h1>T</h1><p>One two three four</p><footer>Foot</footer>'
        same = self.compare(old, '<nav>Other</nav><main><h1>T</h1><div>One <b>two</b> three four</div></main><footer>New</footer>')
        self.assertEqual((same['problems'], same['notes']), ([], []))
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
            # The old start page had other words and a video.
            self.assertEqual(summary['pages_with_problems'], 1)
            self.assertIn('/: ', (migration.folder() / 'compare.md').read_text())
            migration.write_json(migration.folder() / 'accepted.json', {'/': ['text missing', 'videos missing']})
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
