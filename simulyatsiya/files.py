"""The simulations' scripts, 3D models and pictures (the ``assets/`` folder).

Django serves these files itself: the project keeps ``static/`` out of git, and a simulation runs
in a sandboxed frame without an origin of its own, so its scripts need a CORS header. The address
holds a fingerprint of all files: browsers may keep a file for good and still get a new version
at once.
"""
import gzip
import hashlib
from functools import lru_cache
from pathlib import Path

from django.conf import settings
from django.urls import reverse

ROOT = Path(__file__).resolve().parent / 'assets'
TYPES = {'.js': 'text/javascript; charset=utf-8', '.webp': 'image/webp'}


@lru_cache(maxsize=2)
def _read(stamp):
    files = {path.relative_to(ROOT).as_posix(): path.read_bytes()
             for path in sorted(ROOT.rglob('*')) if path.suffix in TYPES}
    digest = hashlib.sha256()
    for name, body in files.items():
        digest.update(f'{name}:{len(body)}:'.encode() + body)
    return digest.hexdigest()[:12], files


def _current():
    """(fingerprint, {name: content}); read once per process, or after every change in DEBUG mode."""
    stamp = tuple(path.stat().st_mtime_ns for path in sorted(ROOT.rglob('*'))) if settings.DEBUG else None
    return _read(stamp)


@lru_cache(maxsize=64)
def _packed(version, name):
    return gzip.compress(_current()[1][name], 9, mtime=0)


def version():
    return _current()[0]


def find(name, packed=False):
    """(content, content type) of a file in ``assets/``, or None. Only names from the folder's own list are found."""
    fingerprint, files = _current()
    if name not in files:
        return None
    kind = TYPES[Path(name).suffix]
    return (_packed(fingerprint, name) if packed else files[name]), kind


def base_url():
    """The address of the folder, with the current fingerprint and a slash at the end."""
    return reverse('simulyatsiya:asset', args=[version(), '-'])[:-1]


def picture_url(simulation_id):
    """The address of a simulation's picture for the list page, or '' when it has none."""
    name = f'cards/{simulation_id}.webp'
    return base_url() + name if find(name) else ''
