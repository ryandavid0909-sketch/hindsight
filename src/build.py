import base64
import json
from pathlib import Path
import subprocess
import sys

folder = Path(__file__).resolve().parent
release = folder.name == 'src'
clips = folder.parent / 'samples' if release else folder / 'clips'
destination = folder.parent / 'index.html' if release else folder.parent.parent / 'outputs' / 'SecondLook.html'
samples = {}
notes_file = folder / 'sample-notes.json'
notes = json.loads(notes_file.read_text(encoding='utf-8')) if notes_file.exists() else {}
for key, title in [('transit', 'Midday ridership'), ('water', 'Water levels')]:
    source = clips / f'{key}.webm'
    movie = clips / f'{key}.mp4'
    if source.exists() and (not movie.exists() or "--transcode" in sys.argv):
        import imageio_ffmpeg
        subprocess.run([
            imageio_ffmpeg.get_ffmpeg_exe(), '-hide_banner', '-loglevel', 'error', '-y', '-i', str(source),
            '-vf', 'fps=25', '-c:v', 'libx264', '-crf', '23', '-pix_fmt', 'yuv420p',
            '-movflags', '+faststart', '-an', str(movie)
        ], check=True)
    samples[key] = {
        'title': title,
        'captions': (clips / f'{key}.vtt').read_text(encoding='utf-8'),
        'notes': notes.get(key),
        'video': base64.b64encode(movie.read_bytes()).decode('ascii')
    }

# A third, generated lesson: a geometry slide with a red course badge that stays on screen (WebM, no author labels).
geometry = (folder.parent / 'samples' / 'geometry.webm') if release else (folder / 'fresh' / 'geometry.webm')
if geometry.exists():
    samples['geometry'] = {
        'title': 'Angles in a triangle',
        'captions': geometry.with_suffix('.vtt').read_text(encoding='utf-8'),
        'notes': None,
        'type': 'video/webm',
        'meta': 'Generated example · silent · red badge stays on the slide · no author labels',
        'video': base64.b64encode(geometry.read_bytes()).decode('ascii')
    }

# The page embeds detector-candidate.js when present (the working copy, where detector.js is an older reference
# kept for comparison). The published repository has only src/detector.js, which is then used.
detector_file = 'detector.js' if '--frozen-detector' in sys.argv or not (folder / 'detector-candidate.js').exists() else 'detector-candidate.js'
page = (folder / 'template.html').read_text(encoding='utf-8')
for token, text in [
    ('__SAMPLES__', json.dumps(samples, ensure_ascii=False).replace('<', '\\u003c')),
    ('__DETECTOR__', (folder / detector_file).read_text(encoding='utf-8')),
    ('__PLAYER__', (folder / 'player.js').read_text(encoding='utf-8')),
]:
    assert page.count(token) == 1
    page = page.replace(token, text)
with open(destination, 'w', encoding='utf-8', newline='\n') as out:   # works on Python 3.9
    out.write(page)
print(f'Built {destination.name} with {detector_file} ({len(page):,} characters).')
