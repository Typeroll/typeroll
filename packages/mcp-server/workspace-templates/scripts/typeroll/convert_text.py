"""Turn the body of an article into blocks: text, images and videos.

This is not a general HTML-to-blocks converter. It takes plain running text.
Anything else (forms, columns, background pictures) is reported, so that the
page is rebuilt by hand instead of losing something. The marks that begin with
data-tr- come from read_pages.cjs and say how the part looked on the page.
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


class Body(HTMLParser):
    def __init__(self, image, link, heading=False):
        super().__init__(convert_charrefs=True)
        self.image, self.link, self.heading, self.title = image, link, heading, None
        self.blocks, self.html, self.open, self.problems = [], [], [], []
        self.skip, self.caption, self.last_image, self.button = 0, None, None, None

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
        if 'data-tr-hidden' in data or 'data-tr-chrome' in data:
            self.skip = int(tag not in VOID)
            return
        if tag in DROP:
            if tag == 'script':
                self.problem('script')
            if tag != 'template':
                self.skip = 1
            return
        if 'data-tr-columns' in data:
            self.problem('parts side by side')
        if 'data-tr-bg' in data:
            self.problem('background picture')
        if tag == 'a' and 'data-tr-button' in data and data.get('href') and not self.button:
            if any(name in self.open for name in ('table', 'li')):
                self.problem('button inside a list or table')
            self.split([name for name in self.open if name in ('p', 'blockquote', 'strong', 'em')])
            self.button = {'type': 'core/button', 'data': {'label': '', 'href': self.link(data['href']), **({'new_tab': True} if data.get('target') == '_blank' else {})}}
            return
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
        if tag == 'h1' and self.heading and not self.button:
            self.split([name for name in self.open if name in ('p', 'blockquote')])
            self.heading, self.title = False, {'type': 'core/heading', 'data': {'text': '', 'level': 'h1'}}
            return
        if self.title:
            return
        tag = RENAME.get(tag, tag)
        if tag in VOID:
            if tag in ('br', 'hr'):
                self.html.append(f'<{tag}>')
            return
        if self.button:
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
        if tag == 'h1' and self.title:
            self.title['data']['text'] = re.sub(r'\s+', ' ', self.title['data']['text']).strip()
            if self.title['data']['text']:
                self.blocks.append(self.title)
            self.title = None
            return
        if tag == 'a' and self.button:
            self.button['data']['label'] = re.sub(r'\s+', ' ', self.button['data']['label']).strip()
            self.blocks.append(self.button)
            self.button = None
            return
        tag = RENAME.get(tag, tag)
        if tag in VOID or tag not in self.open:
            return
        if self.button or self.title:
            return
        while self.open:
            last = self.open.pop()
            self.html.append(f'</{last}>')
            if last == tag:
                break

    def handle_data(self, text):
        if self.skip:
            return
        if self.button or self.title:
            data = (self.button or self.title)['data']
            data['label' if self.button else 'text'] += text
            return
        if self.caption is not None:
            self.caption.append(text)
            return
        self.html.append(html.escape(text if 'pre' in self.open else re.sub(r'\s+', ' ', text), quote=False))


def video(src):
    found = re.search(r'(?:youtube(?:-nocookie)?\.com/(?:embed/|watch\?v=|shorts/)|youtu\.be/)([\w-]{6,})', src)
    if found:
        return {'type': 'core/video', 'data': {'source': 'youtube', 'video_url': f'https://www.youtube.com/watch?v={found.group(1)}', 'click_to_load': True}}
    return {'type': 'core/video', 'data': {'source': 'vimeo', 'video_url': src.split('?')[0], 'click_to_load': True}}


def convert(source, image=lambda url: url, link=lambda url: url, heading=False):
    """(blocks, problems). With problems the page needs a person or agent to rebuild it.

    heading=True keeps the first h1 as the page's main heading; without it the
    template shows the title and every h1 becomes an h2."""
    body = Body(image, link, heading)
    body.feed(source or '')
    body.close()
    while body.open:
        body.html.append(f'</{body.open.pop()}>')
    body.flush()
    return body.blocks, body.problems
