"""Synthetic tests of how the starter's migration scripts report empty lines of the source: no network, no CMS."""
import contextlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1] / 'packages/mcp-server/workspace-templates/scripts/typeroll'
sys.path.insert(0, str(ROOT))
import compare_text
import page_source

END = 'line breaks at the end of the text'


class EmptyLinesTest(unittest.TestCase):
    def lines(self, source):
        return [(entry['after'], entry['lines'], entry['how']) for entry in page_source.empty_lines(source)]

    def test_trailing_breaks_are_one_empty_line_fewer_than_breaks(self):
        self.assertEqual(self.lines('<p>Text<br><br></p><h2>Next</h2>'), [('Text', 1, END)])
        self.assertEqual(self.lines('<p>Text<br /><br /><br /></p>'), [('Text', 2, END)])
        # Text followed by the breaks and then the next element, as page builders write it.
        self.assertEqual(self.lines('<div>One<br><br>Two<br><br> </div><div><img src="/a.jpg"></div>'), [('One Two', 1, END)])
        self.assertEqual(self.lines('Text<br><br><h2>Next</h2>'), [('Text', 1, END)])
        # A no-break space after the last break is a line of its own.
        self.assertEqual(self.lines('<p>Text<br>&nbsp;</p>'), [('Text', 1, END)])
        self.assertEqual(self.lines('<p><a href="/a">Read <b>more</b></a><br><br></p>'), [('Read more', 1, END)])

    def test_a_single_break_and_breaks_inside_a_text_are_not_empty_lines_before_the_next_part(self):
        for source in ('<p>Text<br></p><p>Next</p>', '<p>One<br><br>Two</p>', '<p>Text&nbsp;</p>', '<p>Text</p>\n  <p>Next</p>', '<p> </p>'):
            self.assertEqual(self.lines(source), [], source)

    def test_empty_paragraphs_are_empty_lines(self):
        self.assertEqual(self.lines('<p>Intro</p><p><br></p><p>Body</p>'), [('Intro', 1, 'an empty <p>')])
        self.assertEqual(self.lines('<h2>Title</h2><p>&nbsp;</p>'), [('Title', 1, 'an empty <p>')])
        self.assertEqual(self.lines('<p>Intro</p><p><br><br></p>'), [('Intro', 2, 'an empty <p>')])
        self.assertEqual(self.lines('<p>Intro</p><div><br><br><p>Body</p></div>'), [('Intro', 2, 'line breaks between the parts')])

    def test_hidden_parts_and_page_chrome_are_skipped(self):
        source = '<header data-tr-chrome=""><p>Menu<br><br></p></header><div data-tr-hidden=""><p><br></p></div><script>x<br><br></script><p>Shown<br><br></p>'
        self.assertEqual(self.lines(source), [('Shown', 1, END)])

    def test_long_texts_are_named_by_their_last_words(self):
        words = ' '.join(f'w{index}' for index in range(20))
        self.assertEqual(self.lines(f'<p>{words}<br><br></p>')[0][0], '… ' + ' '.join(f'w{index}' for index in range(8, 20)))


class PageSourceTest(unittest.TestCase):
    def test_a_copy_keeps_trailing_breaks_and_says_which_empty_lines_it_drops(self):
        source = '<p>Intro<br><br></p><p><br></p><p>Body</p>'
        text, other = page_source.clean(source)
        self.assertEqual((text, other), ('<p>Intro<br><br></p><p>Body</p>', []))
        self.assertEqual([(entry['after'], entry['in_copy']) for entry in page_source.unseen_in(text, source)], [('Intro', True), ('Intro', False)])

    def test_an_element_without_end_tag_in_a_hidden_part_does_not_hide_the_rest(self):
        self.assertEqual(page_source.clean('<div data-tr-hidden=""><meta content="x"><embed src="/a"></div><p>Shown</p>'), ('<p>Shown</p>', []))
        self.assertEqual(page_source.empty_lines('<div data-tr-hidden=""><meta content="x"></div><p>Shown<br><br></p>'), [{'after': 'Shown', 'lines': 1, 'how': END}])

    def test_the_outline_marks_the_text_an_empty_line_follows(self):
        saved = {
            'url': 'https://old.example.com/care/', 'title': 'Care', 'description': '', 'share_image': '', 'published': '', 'noindex': False, 'videos': [],
            'html': '<section><h2>CARE</h2><div class="text">A chair for everyone.<br><br>It is easy to clean.<br><br> </div></section>'
                    '<section><p>Second</p><p>&nbsp;</p><p>Third</p></section>',
            'outline': [
                {'kind': 'h2', 'text': 'CARE', 'at': 'body > section:nth-of-type(1) > h2'},
                {'kind': 'text', 'text': 'A chair for everyone. It is easy to clean.', 'at': 'body > section:nth-of-type(1) > div'},
                {'kind': 'text', 'text': 'Second', 'at': 'body > section:nth-of-type(2) > p:nth-of-type(1)'},
                {'kind': 'text', 'text': 'Third', 'at': 'body > section:nth-of-type(2) > p:nth-of-type(3)'},
            ],
        }
        with patch.object(page_source, 'url_of', return_value=saved['url']), patch.object(page_source, 'seen', return_value=saved), \
                patch.object(page_source, 'pictures', return_value=[]):
            found = page_source.describe('/care/')
        self.assertEqual(found['empty_lines'], [
            {'at': 'body > section:nth-of-type(1) > div', 'after': 'A chair for everyone. It is easy to clean.', 'lines': 1, 'how': END},
            {'at': 'body > section:nth-of-type(2) > p:nth-of-type(1)', 'after': 'Second', 'lines': 1, 'how': 'an empty <p>'},
        ])
        self.assertNotIn('empty line', found['shows'][0])
        self.assertIn('+ 1 empty line under it on the old page (line breaks at the end of the text): an HTML copy of all of it keeps them, otherwise give the block that space after it', found['shows'][1])
        self.assertIn('+ 1 empty line under it on the old page (an empty <p>): a copy drops it, so give the block that space after it', found['shows'][2])
        self.assertNotIn('empty line', found['shows'][3])

    def test_a_page_without_empty_lines_has_no_extra_key(self):
        saved = {'url': 'u', 'title': '', 'description': '', 'share_image': '', 'published': '', 'noindex': False, 'videos': [],
                 'html': '<p>One</p>', 'outline': [{'kind': 'text', 'text': 'One', 'at': 'body > p'}]}
        with patch.object(page_source, 'url_of', return_value='u'), patch.object(page_source, 'seen', return_value=saved), \
                patch.object(page_source, 'pictures', return_value=[]):
            self.assertNotIn('empty_lines', page_source.describe('/'))


class CompareTextTest(unittest.TestCase):
    def test_empty_lines_are_listed_but_are_no_text_difference(self):
        with tempfile.TemporaryDirectory() as folder:
            source, target = Path(folder) / 'page.html', Path(folder) / 'text.json'
            source.write_text('<p>Intro text<br><br></p><p>Body</p>')
            target.write_text(json.dumps({'text': 'Intro text\nBody', 'images': []}))
            out = io.StringIO()
            with patch.object(sys, 'argv', ['compare_text.py', str(source), str(target)]), contextlib.redirect_stdout(out):
                code = compare_text.main()
        report = json.loads(out.getvalue())
        self.assertEqual((code, report['changes']), (0, []))
        self.assertEqual(report['source_empty_lines'], [{'after': 'Intro text', 'lines': 1, 'how': END}])


if __name__ == '__main__':
    unittest.main()
