"""Build the downloadable static game kit from the files used by the live app."""
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

from voice_script import studio_jobs, takes

root = Path(__file__).resolve().parents[1]
paths = [root / name for name in (
    'index.html', 'integration.html', 'desk.css', 'desk.js', 'traffic.js', 'README.md',
    'cast-audition.mp3', 'tools/render_voices.py', 'tools/package_kit.py',
    'tools/voice_script.py', 'tools/render_cpu.py', 'tools/check_readings.py'
)]
# A downloaded kit only needs the banks referenced by its shipped packs.
radio = root / 'radio'
paths.extend(radio.glob('*.js'))
for pack in (radio / 'packs').glob('*.radio.json'):
    paths.append(pack)
    definition = json.loads(pack.read_text(encoding='utf-8'))
    if definition.get('audio'):
        index = pack.parent / definition['audio']['index']
        paths.append(index)
        paths.extend(pack.parent / name for name in json.loads(index.read_text(encoding='utf-8')))
for folder in ('examples', 'tests'):
    paths.extend(p for p in (root / folder).rglob('*') if p.is_file())

def entry(archive, name, data):
    info = ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
    info.compress_type = ZIP_DEFLATED
    info.external_attr = 0o100644 << 16
    archive.writestr(info, data)

with ZipFile(root / 'radio-chatter-kit.zip', 'w') as archive:
    for path in sorted(set(paths)):
        name = path.relative_to(root).as_posix()
        data = path.read_bytes()
        # The portable kit links back to optional public resources.
        if name == 'index.html':
            data = data.replace(b'href="versions/"', b'href="https://actiondaveinri.github.io/radio_chatter_generator/versions/"')
        if name == 'integration.html':
            data = data.replace(b'href="radio-chatter-kit.zip"', b'href="https://actiondaveinri.github.io/radio_chatter_generator/radio-chatter-kit.zip"')
        entry(archive, name, data)
    for job in studio_jobs(takes()):
        entry(archive, 'studio/' + job['name'] + '.json', json.dumps(job, ensure_ascii=False, indent=2) + '\n')
