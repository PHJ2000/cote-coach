"""No local lab data. Real SQLite snapshots, streamed ZIPs and folder moves."""
import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
import zipfile
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from coach.backup import inspect_archive, make_archive
from restore import restore

SID = 'a' * 32
SEGMENT = 'b' * 32
PART = f'sessions/{SID}/media/voice/{SEGMENT}/000001.part'
FRAME = f'sessions/{SID}/frames/10.jpg'
CONTENT = b'original-voice-chunk'


class ArchiveTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='archive-test-')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.live = self.root / 'live'
        self.source = self.root / 'source'
        self.live.mkdir()
        (self.live / 'lab.sqlite3').write_bytes(b'current-lab')
        for key, payload in ((PART, CONTENT), (FRAME, b'frame')):
            path = self.source / key
            path.parent.mkdir(parents=True)
            path.write_bytes(payload)
        for name in ('joined.webm', 'replay.mp4', 'replay-tmp.ogg', 'replay.size', 'joined.ogg', '7.tmp'):
            (self.source / PART).with_name(name).write_bytes(b'cache')
        db = self.source / 'lab.sqlite3'
        with closing(sqlite3.connect(db)) as connection, connection:
            connection.executescript('''
                CREATE TABLE sessions(id,state);
                CREATE TABLE media(sid,kind,segment,seq,size);
            ''')
            state = {'id': SID, 'self_review': {'next_action': 'private'},
                     'frames': [{'path': FRAME}]}
            connection.execute('INSERT INTO sessions VALUES (?,?)', (SID, json.dumps(state)))
            # Segment 0 has not reached the server. Only committed rows belong to the archive.
            connection.execute('INSERT INTO media VALUES (?,?,?,?,?)',
                               (SID, 'voice', SEGMENT, 1, len(CONTENT)))
        with closing(sqlite3.connect(db)) as connection:
            self.archive = make_archive(self.source, connection, self.root)

    def variant(self, **changes):
        dest = self.root / 'changed.zip'
        with zipfile.ZipFile(self.archive) as source, zipfile.ZipFile(dest, 'w') as out:
            items = {name: source.read(name) for name in source.namelist()}
            items.update(changes)
            for name, data in items.items():
                if data is not None:
                    out.writestr(name, data)
        return dest

    def assert_original(self):
        self.assertEqual((self.live / 'lab.sqlite3').read_bytes(), b'current-lab')
        self.assertEqual(list(self.root.glob('live.before-restore-*')), [])

    def cli(self, archive, *args):
        return subprocess.run([sys.executable, str(Path(__file__).resolve().parents[1] / 'restore.py'),
                               str(archive), '--inspect', *args], cwd=self.root,
                              text=True, capture_output=True, timeout=10)

    def test_preview_and_roundtrip(self):
        with zipfile.ZipFile(self.archive) as z:
            self.assertEqual(set(z.namelist()), {'lab.sqlite3', FRAME, PART})
        report = inspect_archive(self.archive)
        self.assertTrue(report.complete)
        self.assertEqual((report.sessions, report.reviews, report.parts, report.attachments), (1, 1, 1, 1))
        preview = self.cli(self.archive)
        self.assertEqual(preview.returncode, 0, preview.stderr)
        self.assertNotIn('private', preview.stdout)
        self.assertNotIn(SID, preview.stdout)
        self.assert_original()
        before = restore(self.archive, self.live, True)
        self.assertEqual((before / 'lab.sqlite3').read_bytes(), b'current-lab')
        self.assertEqual((self.live / PART).read_bytes(), CONTENT)
        self.assertEqual((self.live / FRAME).read_bytes(), b'frame')

    def test_preview_has_no_destination_or_replace(self):
        outside = self.root / 'outside' / 'lab'
        for args in (['--replace'], ['--destination', str(outside)]):
            self.assertNotEqual(self.cli(self.archive, *args).returncode, 0)
        self.assertFalse(outside.parent.exists())
        self.assert_original()

    def test_missing_and_truncated_registered_parts_are_distinct(self):
        for data, field in [(None, 'missing_parts'), (b'short', 'wrong_sizes')]:
            archive = self.variant(**{PART: data})
            self.assertEqual(getattr(inspect_archive(archive), field), 1)
            self.assertEqual(self.cli(archive).returncode, 2)
            with self.assertRaisesRegex(ValueError, '녹화 조각'):
                restore(archive, self.live, True)
            self.assert_original()

    def test_older_archive_with_missing_frame_can_only_go_to_fresh_location(self):
        archive = self.variant(**{FRAME: None})
        self.assertEqual(inspect_archive(archive).missing_attachments, 1)
        with self.assertRaisesRegex(ValueError, '첨부'):
            restore(archive, self.live, True)
        self.assert_original()
        dest = self.root / 'recovered'
        self.assertIsNone(restore(archive, dest))
        self.assertEqual((dest / PART).read_bytes(), CONTENT)

    def test_invalid_directory_or_absent_database_is_rejected(self):
        for changes in ({'lab.sqlite3': None}, {'sessions/../outside': b'not valid'},
                        {'sessions//not-canonical': b'test'}, {'sessions\\nested': b'unusable'}):
            archive = self.variant(**changes)
            with self.assertRaises(ValueError):
                restore(archive, self.live, True)
            self.assert_original()
        with self.assertRaisesRegex(ValueError, '기존 연습'):
            restore(self.archive, self.source / 'sessions', True)

    def test_crc_reaches_end_even_during_preview(self):
        archive = self.root / 'broken.zip'
        archive.write_bytes(self.archive.read_bytes().replace(CONTENT, b'X' * len(CONTENT), 1))
        with self.assertRaises(zipfile.BadZipFile):
            inspect_archive(archive)
        with self.assertRaises(zipfile.BadZipFile):
            restore(archive, self.live, True)
        self.assert_original()

    def test_failed_install_rolls_back_directory(self):
        rename = Path.rename

        def fail_install(path, dest):
            if path.name == 'data':
                raise OSError('synthetic interruption')
            return rename(path, dest)

        with patch.object(Path, 'rename', fail_install), self.assertRaisesRegex(OSError, 'interruption'):
            restore(self.archive, self.live, True)
        self.assert_original()

    def test_occupied_path_during_rollback_preserves_both_directories(self):
        rename = Path.rename

        def occupy(path, dest):
            if path.name == 'data':
                dest.mkdir()
                (dest / 'separate').write_bytes(b'new')
                raise OSError('synthetic interruption')
            return rename(path, dest)

        with patch.object(Path, 'rename', occupy), self.assertRaisesRegex(RuntimeError, 'before-restore'):
            restore(self.archive, self.live, True)
        self.assertEqual((self.live / 'separate').read_bytes(), b'new')
        before, = self.root.glob('live.before-restore-*')
        self.assertEqual((before / 'lab.sqlite3').read_bytes(), b'current-lab')
