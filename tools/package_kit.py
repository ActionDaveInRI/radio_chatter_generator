"""Build the downloadable static game kit from the files used by the live app."""
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
paths = [root / name for name in (
    'index.html', 'integration.html', 'desk.css', 'desk.js', 'traffic.js', 'README.md',
    'tools/render_voices.py', 'tools/package_kit.py'
)]
for folder in ('radio', 'examples', 'tests'):
    paths.extend(p for p in (root / folder).rglob('*') if p.is_file())

with ZipFile(root / 'radio-chatter-kit.zip', 'w') as archive:
    for path in sorted(paths):
        name = path.relative_to(root).as_posix()
        data = path.read_bytes()
        # The portable kit links back to optional public resources.
        if name == 'index.html':
            data = data.replace(b'href="versions/"', b'href="https://actiondaveinri.github.io/radio_chatter_generator/versions/"')
        if name == 'integration.html':
            data = data.replace(b'href="radio-chatter-kit.zip"', b'href="https://actiondaveinri.github.io/radio_chatter_generator/radio-chatter-kit.zip"')
        info = ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
        info.compress_type = ZIP_DEFLATED
        info.external_attr = 0o100644 << 16
        archive.writestr(info, data)
