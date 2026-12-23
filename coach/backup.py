"""Streaming ZIP checks shared by restore and the read-only backup preview."""
import json
import re
import shutil
import sqlite3
import stat
import tempfile
import zipfile
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

MAX_SIZE = 30_000_000_000
ID = re.compile('[a-f0-9]{32}')


@dataclass
class Report:
    sessions: int = 0
    reviews: int = 0
    parts: int = 0
    attachments: int = 0
    missing_parts: int = 0
    wrong_sizes: int = 0
    missing_attachments: int = 0
    total_bytes: int = 0

    @property
    def complete(self):
        return not (self.missing_parts or self.wrong_sizes or self.missing_attachments)

    def summary(self):
        return (
            f'연습 {self.sessions}개 · 직접 복기 {self.reviews}개 · 압축 해제 시 {self.total_bytes:,}바이트\n'
            f'녹화 조각 {self.parts}개 중 누락 {self.missing_parts}개 · 크기 불일치 {self.wrong_sizes}개\n'
            f'장면과 분석 자료 {self.attachments}개 중 누락 {self.missing_attachments}개'
        )


def _name(value):
    path = PurePosixPath(value)
    if not path.parts or '..' in path.parts or path.is_absolute() or str(path) != value or any(
        char in value for char in ('\\', ':', '\x00')
    ):
        raise ValueError('백업에 잘못된 경로가 있습니다.')
    return path


def _members(archive):
    seen = set()
    files = set()
    parents = set()
    total = 0
    for info in archive.infolist():
        name = info.filename.removesuffix('/')
        if name.count('/') > 32:
            raise ValueError('백업 폴더가 너무 깊습니다.')
        path = _name(name)
        kind = stat.S_IFMT(info.external_attr >> 16)
        if (info.orig_filename != info.filename or name in seen
                or kind not in (0, stat.S_IFDIR if info.is_dir() else stat.S_IFREG)):
            raise ValueError('중복되거나 지원하지 않는 백업 항목입니다.')
        if name != 'lab.sqlite3' and path.parts[0] != 'sessions':
            raise ValueError('알 수 없는 백업 파일입니다.')
        if (name == 'lab.sqlite3' and info.is_dir()) or (name == 'sessions' and not info.is_dir()):
            raise ValueError('백업 항목의 형식이 다릅니다.')
        if (path in parents and not info.is_dir()) or any(parent in files for parent in path.parents):
            raise ValueError('파일과 폴더 이름이 겹칩니다.')
        parents.update(path.parents)
        if not info.is_dir():
            files.add(path)
        seen.add(name)
        total += info.file_size
        if total > MAX_SIZE:
            raise ValueError('30GB를 초과하는 백업입니다.')
    if 'lab.sqlite3' not in seen:
        raise ValueError('연습 데이터베이스가 없습니다.')
    return total


def _check_state(db, sizes, report):
    # Do not create or migrate tables. The snapshot also supports older labs
    # without retry plans, and is opened without journal or sidecar writes.
    uri = db.resolve().as_uri() + '?mode=ro&immutable=1'
    with closing(sqlite3.connect(uri, uri=True)) as con:
        con.execute('PRAGMA trusted_schema=OFF')
        if con.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
            raise ValueError('백업 DB 무결성 검사 실패')
        ids = set()
        for sid, state in con.execute('SELECT id,state FROM sessions'):
            session = json.loads(state)
            if not ID.fullmatch(sid) or session.get('id') != sid or sid in ids:
                raise ValueError('연습 기록의 ID를 확인하세요.')
            ids.add(sid)
            report.sessions += 1
            report.reviews += int(bool(session.get('self_review')))
            for key, folder in (('frames', 'frames'), ('analysis_inputs', 'analysis')):
                for item in session.get(key, []):
                    if key == 'analysis_inputs' and 'path' not in item:
                        continue
                    path = _name(item['path'])
                    if path.parent.parts != ('sessions', sid, folder):
                        raise ValueError('첨부 자료의 연습 경로가 다릅니다.')
                    report.attachments += 1
                    if not sizes.get(str(path)):
                        report.missing_attachments += 1
        for sid, kind, segment, seq, size in con.execute('SELECT sid,kind,segment,seq,size FROM media'):
            if (sid not in ids or kind not in {'screen', 'voice'} or not ID.fullmatch(segment)
                    or type(seq) is not int or not 0 <= seq < 100000 or type(size) is not int or size < 0):
                raise ValueError('녹화 조각 정보가 올바르지 않습니다.')
            name = f'sessions/{sid}/media/{kind}/{segment}/{seq:06d}.part'
            report.parts += 1
            if name not in sizes:
                report.missing_parts += 1
            elif sizes[name] != size:
                report.wrong_sizes += 1


def read_archive(archive, stage, *, extract):
    with zipfile.ZipFile(archive) as source:
        report = Report(total_bytes=_members(source))
        sizes = {}
        for info in source.infolist():
            if info.is_dir():
                continue
            target = stage / info.filename
            sizes[info.filename] = info.file_size
            with source.open(info) as data:
                if extract or info.filename == 'lab.sqlite3':
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with target.open('xb') as out:
                        shutil.copyfileobj(data, out, length=1024 * 1024)
                else:
                    # Read to EOF to check the CRC without staging large recordings.
                    while data.read(1024 * 1024):
                        pass
        _check_state(stage / 'lab.sqlite3', sizes, report)
        return report


def inspect_archive(archive):
    with tempfile.TemporaryDirectory(prefix='cote-check-') as temp:
        return read_archive(archive, Path(temp), extract=False)


def _session_files(folder):
    if folder.is_symlink():
        raise ValueError('연결된 폴더는 백업할 수 없습니다.')
    for path in folder.iterdir():
        if path.is_symlink():
            raise ValueError('연결된 파일은 백업할 수 없습니다.')
        if path.is_dir():
            yield from _session_files(path)
        elif path.is_file():
            # Replay and joined files can be rebuilt from numbered parts. A
            # temporary file may still be in flight while a backup is made.
            if path.suffix == '.tmp' or re.fullmatch(
                r'(?:joined|replay|replay-tmp)\.(?:webm|mp4|ogg)|replay\.size', path.name
            ):
                continue
            yield path


def make_archive(data, source, folder):
    """Snapshot the DB before walking immutable recording chunks."""
    db = folder / 'lab.sqlite3'
    with closing(sqlite3.connect(db)) as dest:
        source.backup(dest)
    archive = folder / 'cote-lab.zip'
    with zipfile.ZipFile(archive, 'x', compression=zipfile.ZIP_STORED) as out:
        out.write(db, 'lab.sqlite3')
        sessions = data / 'sessions'
        if sessions.exists():
            for path in _session_files(sessions):
                out.write(path, path.relative_to(data).as_posix())
        _members(out)
    return archive
