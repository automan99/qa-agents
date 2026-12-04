"""生命周期事务的跨进程文件锁。"""
from __future__ import annotations

import contextlib
import errno
import os
import time
from pathlib import Path
from typing import Iterator

try:  # pragma: no cover - platform selection
    import fcntl
except ImportError:  # pragma: no cover
    fcntl = None


class LockTimeout(RuntimeError):
    """在限定时间内拿不到运行锁时抛出。"""


@contextlib.contextmanager
def run_lock(
    run_dir: Path, timeout: float = 10.0, poll: float = 0.02
) -> Iterator[None]:
    """限定在单个运行目录内的排他建议锁。

    释放后保留锁文件，避免 unlink 竞态。POSIX 上使用内核 ``flock``；其他平台用 ``O_EXCL`` 创建尽力而为的排他锁文件，并在释放时删除。"""
    run_dir = Path(run_dir)
    run_dir.mkdir(parents=True, exist_ok=True)
    lock_path = run_dir / ".lifecycle.lock"
    deadline = time.monotonic() + timeout

    if fcntl is not None:
        descriptor = os.open(str(lock_path), os.O_CREAT | os.O_RDWR, 0o600)
        try:
            while True:
                try:
                    fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except OSError as exc:
                    if exc.errno not in (errno.EACCES, errno.EAGAIN):
                        raise
                    if time.monotonic() >= deadline:
                        raise LockTimeout(
                            f"等待运行锁超时：{lock_path}"
                        ) from exc
                    time.sleep(poll)
            yield
        finally:
            try:
                fcntl.flock(descriptor, fcntl.LOCK_UN)
            finally:
                os.close(descriptor)
        return

    # 可移植回退：创建排他锁文件。
    fallback = run_dir / ".lifecycle.lock.pid"
    while True:
        try:
            descriptor = os.open(
                str(fallback), os.O_CREAT | os.O_EXCL | os.O_RDWR, 0o600
            )
            break
        except FileExistsError:
            if time.monotonic() >= deadline:
                raise LockTimeout(
                    f"等待运行锁超时：{fallback}"
                )
            time.sleep(poll)
    try:
        os.write(descriptor, str(os.getpid()).encode("ascii"))
        yield
    finally:
        os.close(descriptor)
        try:
            fallback.unlink()
        except FileNotFoundError:
            pass
