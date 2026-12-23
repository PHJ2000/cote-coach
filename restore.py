"""Inspect a coding lab ZIP or restore it after stopping the local server."""
import argparse
import os
import tempfile
import time
from pathlib import Path

from coach.backup import inspect_archive, read_archive


def _check_destination(destination, replace):
    if destination.is_symlink() or not destination.name:
        raise ValueError('복원 대상은 일반 폴더여야 합니다.')
    if not destination.exists():
        return
    if not destination.is_dir():
        raise ValueError('복원할 폴더 경로를 확인하세요.')
    if any(destination.iterdir()):
        if not replace:
            raise ValueError('대상 폴더가 비어 있지 않습니다. 서버를 종료한 뒤 --replace를 사용하세요.')
        database = destination / 'lab.sqlite3'
        if not database.is_file() or database.is_symlink():
            raise ValueError('기존 연습 기록 폴더만 교체할 수 있습니다. 별도 폴더를 지정하세요.')


def _install(stage, destination):
    """Keep all moves on one filesystem and preserve the original on failure."""
    backup = None
    if destination.exists():
        backup = destination.with_name(destination.name + '.before-restore-' + str(time.time_ns()))
        if os.path.lexists(backup):
            raise FileExistsError('이전 기록을 보관할 이름이 이미 사용 중입니다.')
        destination.rename(backup)
    try:
        stage.rename(destination)
    except BaseException:
        if backup is not None:
            try:
                if os.path.lexists(destination):
                    raise FileExistsError('복원 도중 다른 폴더가 생겼습니다.')
                backup.rename(destination)
            except OSError as exc:
                raise RuntimeError(f'폴더 복구를 중단했습니다. 원래 기록을 보관한 위치는 {backup} 입니다.') from exc
        raise
    return backup


def _restore(archive, destination, replace=False):
    destination = Path(destination).absolute()
    _check_destination(destination, replace)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='cote-restore-', dir=destination.parent) as temp:
        stage = Path(temp) / 'data'
        stage.mkdir(mode=0o700)
        report = read_archive(archive, stage, extract=True)
        _check_destination(destination, replace)
        if report.missing_parts or report.wrong_sizes:
            raise ValueError('녹화 조각이 없거나 크기가 다릅니다. --inspect로 확인하세요.')
        if report.missing_attachments and destination.exists() and any(destination.iterdir()):
            raise ValueError('첨부 자료가 누락되어 기존 기록을 교체하지 않았습니다. 빈 폴더로 복원하세요.')
        return _install(stage, destination), report


def restore(archive, destination, replace=False):
    """Keep the original Python entry point and backup-path return value."""
    backup, _ = _restore(archive, destination, replace)
    return backup


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('--destination', type=Path, help='복원할 폴더, 기본값은 data/lab')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--replace', action='store_true', help='서버를 종료한 뒤 기존 연습 폴더를 보관하고 교체')
    mode.add_argument('--inspect', action='store_true', help='기록 폴더를 변경하지 않고 백업을 점검')
    args = parser.parse_args()
    if args.inspect and args.destination is not None:
        parser.error('--inspect는 --destination과 함께 사용할 수 없습니다.')
    try:
        if args.inspect:
            report = inspect_archive(args.archive)
            print(report.summary())
            if not report.complete:
                parser.exit(2, '백업에 누락되거나 크기가 맞지 않는 자료가 있습니다.\n')
            print('백업 점검 완료. 연습 기록 폴더를 변경하지 않았습니다.')
            return
        destination = args.destination or Path(__file__).resolve().parent / 'data/lab'
        backup, report = _restore(args.archive, destination, args.replace)
        print(report.summary())
        print('복원 완료', destination)
        if backup:
            print('기존 기록 보관', backup)
    except Exception as exc:
        parser.exit(1, str(exc) + '\n')


if __name__ == '__main__':
    main()
