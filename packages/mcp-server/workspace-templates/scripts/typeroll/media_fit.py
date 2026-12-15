"""Copy a file the media library refused from its address: a shorter name, pictures at most
2560 px wide, films under 24 MB. Mechanical only, the same for every site; needs ffmpeg.

  media_fit.py URL     copy one file and print its media_id and address
"""
import hashlib
import json
import mimetypes
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata
import urllib.parse
import urllib.request
from pathlib import Path

import pacing
import trlib

LIMIT = 24 * 1024 * 1024
FETCH_LIMIT = 1024 * 1024 * 1024
TYPES = {'.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
         '.avif': 'image/avif', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm',
         '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.doc': 'application/msword',
         '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
         '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation'}


def short_name(url, limit=60):
    """The file's own name, cut before its extension, so the type stays known."""
    name = urllib.parse.unquote(urllib.parse.urlsplit(url).path.rsplit('/', 1)[-1]) or 'file'
    name = unicodedata.normalize('NFKD', name).encode('ascii', 'ignore').decode()
    stem, dot, extension = name.rpartition('.')
    stem, extension = (stem, extension.lower()) if dot and len(extension) <= 5 else (name, '')
    stem = re.sub(r'[^a-zA-Z0-9_-]+', '-', stem).strip('-')[:limit].rstrip('-') or 'file'
    return f'{stem}.{extension}' if extension else stem


def fetch(url, folder):
    path = Path(folder) / short_name(url)
    request = urllib.request.Request(url, headers={'User-Agent': pacing.user_agent()})
    pacing.pace(url)
    with urllib.request.urlopen(request, timeout=120) as response, path.open('wb') as out:
        size = 0
        while chunk := response.read(1024 * 1024):
            size += len(chunk)
            if size > FETCH_LIMIT:
                raise ValueError(f'{url} is larger than 1 GB')
            out.write(chunk)
    return path


def ffmpeg(*args):
    if not shutil.which('ffmpeg'):
        raise RuntimeError('ffmpeg is not installed; install it (brew install ffmpeg or apt-get install ffmpeg) and run again')
    done = subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', *map(str, args)], capture_output=True, text=True)
    if done.returncode:
        raise RuntimeError('ffmpeg failed: ' + done.stderr.strip()[-300:])


def duration(path):
    done = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', str(path)], capture_output=True, text=True)
    return float(done.stdout.strip() or 0)


def fit(path):
    """The same file, or a smaller copy that fits the library. A picture keeps its proportions."""
    kind = TYPES.get(path.suffix.lower(), '')
    if path.stat().st_size <= LIMIT or kind in ('image/svg+xml', 'application/pdf', 'image/gif'):
        return path
    if kind.startswith('image/'):
        # PNG keeps transparency; every other picture becomes a JPEG.
        for width in (2560, 1920, 1280):
            out = path.with_name(f'{path.stem}-{width}{".png" if kind == "image/png" else ".jpg"}')
            ffmpeg('-i', path, '-vf', f"scale='min({width},iw)':-2", *(() if kind == 'image/png' else ('-q:v', '3')), out)
            if out.stat().st_size <= LIMIT:
                return out
    if kind.startswith('video/'):
        seconds = max(duration(path), 1)
        for width in (1920, 1280):
            out = path.with_name(f'{path.stem}-{width}.mp4')
            rate = int(LIMIT * 8 * 0.92 / seconds) - 128_000
            ffmpeg('-i', path, '-vf', f"scale='min({width},iw)':-2", '-c:v', 'libx264', '-preset', 'slow', '-b:v', max(rate, 300_000),
                   '-maxrate', max(rate, 300_000), '-bufsize', max(rate, 300_000) * 2, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out)
            if out.stat().st_size <= LIMIT:
                return out
    raise ValueError(f'{path.name} is still larger than 24 MB after scaling down')


def upload(path):
    kind = TYPES.get(path.suffix.lower()) or mimetypes.guess_type(path.name)[0] or ''
    if kind not in TYPES.values():
        raise ValueError(f'{path.name}: the media library takes pictures, PDF, Word, Excel and PowerPoint (DOCX, DOC, XLSX, PPTX), MP4 and WebM only')
    data = path.read_bytes()
    grant = trlib.call('create_upload_url', {'filename': path.name, 'content_type': kind, 'size': len(data)})
    request = urllib.request.Request(grant['upload_url'], data=data, method='PUT', headers={'Content-Type': kind, 'Content-Length': str(len(data))})
    with urllib.request.urlopen(request, timeout=300) as response:
        if response.status not in (200, 201):
            raise RuntimeError(f'The upload of {path.name} answered HTTP {response.status}')
    trlib.call('finalize_media', {'media_id': grant['media_id'], 'expected_sha256': hashlib.sha256(data).hexdigest()})
    return {'media_id': grant['media_id'], 'url': grant['cdn_url'], 'filename': grant.get('filename') or path.name}


def copy(url):
    """{media_id, url, filename, scaled} for a file the library refused from its address."""
    with tempfile.TemporaryDirectory() as folder:
        original = fetch(url, folder)
        fitted = fit(original)
        return {**upload(fitted), 'scaled': fitted != original}


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    print(json.dumps(copy(sys.argv[1]), indent=2))
