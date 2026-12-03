"""Turn a Breakdance element tree (dump_breakdance.cjs) into blocks.

Takes sections, columns, headings, texts, images, buttons and videos. Colours
become palette names, given as {"#00718d": "primary"}. Anything else is
reported. The result is a first draft of the layout, to be compared with the
old page at two widths before the owner sees it.
"""
import re
import convert_text

GROUPS = {'div', 'container-link', 'globalblock'}


def colour(value, palette):
    parts = re.findall(r'[\d.]+', value or '')
    if len(parts) < 3 or len(parts) > 3 and float(parts[3]) == 0:
        return None
    code = '#%02x%02x%02x' % tuple(int(float(part)) for part in parts[:3])
    return palette.get(code, code)


def background(node, palette):
    found = re.search(r'url\("?([^")]+)"?\)', (node.get('style') or {}).get('image') or '')
    return found.group(1) if found else None, colour((node.get('style') or {}).get('background'), palette)


def convert(tree, image=lambda url: url, link=lambda url: url, palette=None):
    palette = palette or {}
    problems, state = [], {'h1': False}

    def problem(text):
        if text not in problems:
            problems.append(text)

    def styled(node):
        style = node.get('style') or {}
        data = {}
        if style.get('align') in ('center', 'right'):
            data['align'] = style['align']
        return data

    def many(nodes):
        return [block for node in nodes or [] for block in one(node)]

    def text(node):
        blocks, found = convert_text.convert(node.get('html') or '', image, link)
        for item in found:
            problem(item)
        return blocks

    def container(node, kids):
        picture, fill = background(node, palette)
        if not picture and not fill:
            return kids
        return [{'type': 'core/container', 'data': {'gap': 'sm', **({'background': fill} if fill else {}),
                                                  **({'background_image': image(picture)} if picture else {})}, 'children': kids}]

    def one(node):
        kind, style = node['type'], node.get('style') or {}
        # Hidden on the old page: not shown to visitors, so not moved silently either.
        if style.get('hidden'):
            problem(f'hidden {kind}')
            return []
        if kind == 'heading':
            title = re.sub(r'\s+', ' ', node.get('text') or '').strip()
            if not title:
                return []
            level = node.get('tag') if re.fullmatch('h[1-6]', node.get('tag') or '') else 'h2'
            if level == 'h1' and state['h1']:
                level = 'h2'
            state['h1'] = state['h1'] or level == 'h1'
            return [{'type': 'core/heading', 'data': {'text': title, 'level': level, 'size': 'theme', **styled(node)}}]
        if kind in ('text', 'rich-text', 'text-link'):
            if kind == 'text-link' and node.get('href'):
                node = {**node, 'html': f'<p><a href="{node["href"]}">{node.get("text", "")}</a></p>'}
            return text(node)
        if kind in ('image', 'image2'):
            return [{'type': 'core/image', 'data': {'src': image(node['src']), 'alt': node.get('alt') or ''}}] if node.get('src') else []
        if kind == 'button':
            label = re.sub(r'\s+', ' ', node.get('text') or '').strip()
            if not label or not node.get('href'):
                problem('button without text or link')
                return []
            return [{'type': 'core/button', 'data': {'label': label, 'href': link(node['href']), **({'new_tab': True} if node.get('target') == '_blank' else {})}}]
        if kind == 'video':
            if not re.search('youtu|vimeo', node.get('frame') or ''):
                problem('video without a YouTube or Vimeo address')
                return []
            return [convert_text.video(node['frame'])]
        if kind == 'section':
            kids = many(node.get('children'))
            if not kids:
                return []
            picture, fill = background(node, palette)
            # A section has a colour but no picture of its own; a container inside it has.
            if picture:
                return [{'type': 'core/section', 'data': {}, 'children': container(node, kids)}]
            return [{'type': 'core/section', 'data': {'background': fill} if fill else {}, 'children': kids}]
        if kind in ('columns', 'grid'):
            columns = [child for child in node.get('children') or [] if not (child.get('style') or {}).get('hidden')]
            cells = [container(child, many(child.get('children'))) if child.get('children') is not None else one(child) for child in columns]
            if len(cells) == 2 and kind == 'columns':
                wide = [(child.get('style') or {}).get('width') or 1 for child in columns]
                share = wide[0] / max(1, wide[1])
                ratio = '1-1' if .8 < share < 1.25 else '2-1' if share > 1 else '1-2'
                return [{'type': 'core/columns', 'data': {'ratio': ratio, 'gap': 'lg'}, 'slots': cells}]
            return [{'type': 'core/grid', 'data': {'cols': max(1, min(len(cells), 4)), 'gap': 'lg'},
                     'children': [{'type': 'core/container', 'data': {'gap': 'sm'}, 'children': cell} for cell in cells]}] if cells else []
        if kind == 'column' or kind in GROUPS:
            if kind == 'container-link':
                problem('a whole area that is one link')
            return container(node, many(node.get('children')))
        problem(kind)
        return many(node.get('children'))

    return many(tree), problems
