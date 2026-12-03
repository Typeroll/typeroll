"""Turn the body of an article into blocks: text, images and videos.

This is not a general HTML-to-blocks converter. It takes plain running text.
Anything else (forms, scripts, page-builder layout, shortcodes) is reported, so
that the page is rebuilt by hand instead of losing something.
"""
import html
from html.parser import HTMLParser
import re
import urllib.parse

KEEP = {'p', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'strong', 'em', 'a', 'br', 'hr', 'sup', 'sub', 'u', 's',
        'code', 'pre', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption'}
RENAME = {'b': 'strong', 'i': 'em', 'h1': 'h2', 'del': 's', 'strike': 's'}
WRAPPERS = {'div', 'section', 'article', 'span', 'figure', 'picture', 'main', 'font', 'center', 'small', 'mark', 'time', 'abbr', 'cite', 'q', 'noscript'}
BLOCK = {'p', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'blockquote', 'pre', 'table', 'hr'}
VOID = {'br', 'hr', 'img', 'source', 'wbr'}
DROP = {'style', 'script', 'noscript', 'svg', 'template'}
BUILDER = re.compile(r'\b(?:bde-|elementor-|et_pb_|fl-module|brxe-|vc_row|wp-block-(?:columns|cover|group|media-text|buttons|gallery|query))')
# An editor's [note] is text; a name with a hyphen, underscore or settings is a shortcode.
SHORTCODE = re.compile(r'\[(?:/[a-z][\w-]*|[a-z]+[_-][\w-]*[^\]\n]*|[a-z]\w*\s[^\]\n]*=[^\]\n]*|(?:gallery|caption|embed|video|audio|playlist))/?\]')


class Body(HTMLParser):
    def __init__(self, image, link):
        super().__init__(convert_charrefs=True)
        self.image, self.link = image, link
        self.blocks, self.html, self.open, self.problems = [], [], [], []
        self.skip, self.caption, self.last_image = 0, None, None

    def problem(self, text):
        if text not in self.problems:
            self.problems.append(text)

    def flush(self):
        text = ''.join(self.html)
        self.html = []
        text = re.sub(r'<p>(?:\s|\xa0|<br>)*</p>', '', text).strip()
        if not text or not re.search(r'\w', html.unescape(re.sub(r'<[^>]+>', '', text))) and '<hr>' not in text:
            return
        if not re.match(r'<(?:p|h[2-6]|ul|ol|blockquote|pre|table|hr)\b', text):
            text = f'<p>{text}</p>'
        self.blocks.append({'type': 'core/prose', 'data': {'html': text}})

    def split(self, tags):
        """Close what is open, so that a block can stand between two texts."""
        for tag in reversed(tags):
            self.html.append(f'</{tag}>')
        self.flush()
        self.html += [f'<{tag}>' for tag in tags]

    def handle_starttag(self, tag, attrs):
        data = {key: value or '' for key, value in attrs}
        if self.skip:
            self.skip += tag not in VOID
            return
        if tag in DROP:
            if tag == 'script':
                self.problem('script')
            if tag != 'template':
                self.skip = 1
            return
        if BUILDER.search(data.get('class', '')):
            self.problem('layout: ' + BUILDER.search(data['class']).group(0).rstrip('-'))
        if tag == 'img':
            src = data.get('data-src') or data.get('data-lazy-src') or data.get('src', '')
            if any(name in self.open for name in ('a', 'table', 'li')):
                self.problem('image inside a link, list or table')
            if not src or src.startswith('data:'):
                self.problem('image without an address')
                return
            stack = [name for name in self.open if name in ('p', 'blockquote', 'strong', 'em')]
            self.split(stack)
            self.last_image = {'type': 'core/image', 'data': {'src': self.image(src), 'alt': data.get('alt', '')}}
            self.blocks.append(self.last_image)
            return
        if tag == 'iframe':
            src = data.get('src') or data.get('data-src', '')
            if re.search(r'(?:youtube(?:-nocookie)?\.com|youtu\.be|vimeo\.com)', src):
                self.split([name for name in self.open if name in ('p', 'blockquote')])
                self.blocks.append(video(src))
            else:
                self.problem('embedded ' + (urllib.parse.urlsplit(src).hostname or 'frame'))
            self.skip = 1
            return
        if tag == 'figcaption':
            self.caption = []
            return
        tag = RENAME.get(tag, tag)
        if tag in VOID:
            if tag in ('br', 'hr'):
                self.html.append(f'<{tag}>')
            return
        if tag not in KEEP:
            if tag not in WRAPPERS:
                self.problem(f'<{tag}>')
            elif tag in ('div', 'section', 'article') and self.html:
                self.html.append(' ')
            return
        self.open.append(tag)
        extra = ''
        if tag == 'a' and data.get('href'):
            extra = f' href="{html.escape(self.link(data["href"]), quote=True)}"' + (' target="_blank" rel="noopener"' if data.get('target') == '_blank' else '')
        if tag in ('td', 'th'):
            extra = ''.join(f' {key}="{int(data[key])}"' for key in ('colspan', 'rowspan') if data.get(key, '').isdigit())
        self.html.append(f'<{tag}{extra}>')

    def handle_endtag(self, tag):
        if self.skip:
            self.skip -= tag not in VOID
            return
        if tag == 'figcaption' and self.caption is not None:
            text = re.sub(r'\s+', ' ', ''.join(self.caption)).strip()
            if text and self.last_image:
                self.last_image['data']['caption'] = text
            elif text:
                self.problem('caption without an image')
            self.caption = None
            return
        tag = RENAME.get(tag, tag)
        if tag in VOID or tag not in self.open:
            return
        while self.open:
            last = self.open.pop()
            self.html.append(f'</{last}>')
            if last == tag:
                break

    def handle_data(self, text):
        if self.skip:
            return
        if SHORTCODE.search(text) and not {'code', 'pre'} & set(self.open):
            self.problem('shortcode ' + SHORTCODE.search(text).group(0).split()[0].strip('[]/'))
        if self.caption is not None:
            self.caption.append(text)
            return
        self.html.append(html.escape(text if 'pre' in self.open else re.sub(r'\s+', ' ', text), quote=False))


def video(src):
    found = re.search(r'(?:youtube(?:-nocookie)?\.com/(?:embed/|watch\?v=|shorts/)|youtu\.be/)([\w-]{6,})', src)
    if found:
        return {'type': 'core/video', 'data': {'source': 'youtube', 'video_url': f'https://www.youtube.com/watch?v={found.group(1)}', 'click_to_load': True}}
    return {'type': 'core/video', 'data': {'source': 'vimeo', 'video_url': src.split('?')[0], 'click_to_load': True}}


def convert(source, image=lambda url: url, link=lambda url: url):
    """(blocks, problems). With problems the page needs a person or agent to rebuild it."""
    body = Body(image, link)
    body.feed(source or '')
    body.close()
    while body.open:
        body.html.append(f'</{body.open.pop()}>')
    body.flush()
    return body.blocks, body.problems
