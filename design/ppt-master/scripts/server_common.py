#!/usr/bin/env python3
"""
PPT Master - Local Preview Server Helpers

Shared per-project mutual-exclusion (lock) and liveness helpers for the local
Flask preview servers (`svg_editor/server.py`, `confirm_ui/server.py`, `spec_review/server.py`). Each
server keeps its own lock filename and Flask app; this module owns browser dispatch, the
cross-platform process-liveness check and the claim/read/release lock logic so
the servers cannot drift apart.

Usage:
    from server_common import find_free_port, validate_port

Dependencies:
    None (only uses standard library)
"""

import base64
import http.client
import json
import logging
import os
import platform
import re
import secrets
import shutil
import socket
import subprocess
import sys
import time
import webbrowser
from pathlib import Path
from typing import Optional

from workflow_transcript import DISABLE_TRANSCRIPT_ENV


logger = logging.getLogger(__name__)
MIN_PORT = 1
MAX_PORT = 65535


# Windows PowerShell as mounted inside WSL; probed when ``[interop]
# appendWindowsPath=false`` keeps interop but drops Windows dirs from PATH.
WSL_POWERSHELL = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'


def _wsl_powershell() -> Optional[str]:
    """Return the Windows PowerShell path when running under WSL, else ``None``."""
    if 'microsoft' not in platform.release().lower():
        return None
    found = shutil.which('powershell.exe')
    if found:
        return found
    return WSL_POWERSHELL if os.access(WSL_POWERSHELL, os.X_OK) else None


def open_preview_browser(url: str, logger: Optional[logging.Logger] = None) -> bool:
    """Ask the host OS to open a preview URL; this does not verify window visibility.

    ``BROWSER`` keeps its usual ``webbrowser`` meaning everywhere. Without it,
    WSL asks Windows PowerShell for the Windows default browser: WSL's ``gio``
    may exist without an HTTP handler, and ``webbrowser`` reports success as
    soon as that child spawns. Every other host uses ``webbrowser`` unchanged.
    """
    log = logger or logging.getLogger(__name__)
    try:
        powershell = None if os.environ.get('BROWSER') else _wsl_powershell()
        if powershell:
            # Keep the URL as data, including quotes, ampersands and non-ASCII text.
            encoded_url = base64.b64encode(url.encode('utf-8')).decode('ascii')
            script = (
                "$ErrorActionPreference = 'Stop'; "
                "$u = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"
                + encoded_url + "')); Start-Process -FilePath $u"
            )
            command = base64.b64encode(script.encode('utf-16le')).decode('ascii')
            result = subprocess.run(
                [powershell, '-NoProfile', '-NonInteractive', '-EncodedCommand', command],
                capture_output=True, timeout=15, check=False,
            )
            if result.returncode:
                detail = result.stderr.decode('utf-8', errors='replace').strip()
                raise OSError(f'PowerShell exited {result.returncode}: {detail}')
        elif not webbrowser.open(url):
            raise OSError('no browser accepted the URL')
        log.info('browser launch request accepted by OS: %s', url)
        return True
    except (OSError, subprocess.TimeoutExpired, webbrowser.Error) as exc:
        log.warning('browser launch failed: %s; open %s manually', exc, url)
        return False


def validate_port(port: int) -> int:
    """Return a valid TCP port, raising ``ValueError`` outside 1..65535."""
    if isinstance(port, bool) or not isinstance(port, int):
        raise ValueError('port must be an integer between 1 and 65535')
    if not MIN_PORT <= port <= MAX_PORT:
        raise ValueError(f'port must be between {MIN_PORT} and {MAX_PORT}: {port}')
    return port


def find_free_port(preferred: int, host: str = '127.0.0.1', span: int = 50) -> int:
    """Return the first bindable port from ``preferred`` through its scan span.

    The scan remains sequential so callers can keep 5050 as their preferred
    port and advance predictably when it is occupied. Invalid ports fail before
    probing, and an exhausted valid range raises ``RuntimeError`` instead of
    returning a port already known to be unavailable.
    """
    preferred = validate_port(preferred)
    if isinstance(span, bool) or not isinstance(span, int) or span <= 0:
        raise ValueError(f'span must be a positive integer: {span}')

    last_port = min(preferred + span - 1, MAX_PORT)
    for port in range(preferred, last_port + 1):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind((host, port))
                return port
            except OSError:
                continue
    raise RuntimeError(
        f'no free TCP port on {host} in range {preferred}..{last_port}'
    )


_ANSI_SGR = re.compile(r'\x1b\[[0-9;]*m')


class _PlainRequestLog(logging.Filter):
    """Strip werkzeug's ANSI request styling from log arguments."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple):
            record.args = tuple(
                _ANSI_SGR.sub('', arg) if isinstance(arg, str) else arg
                for arg in record.args
            )
        return True


def plain_request_log() -> None:
    """Keep request lines free of terminal colour when stderr is not a terminal.

    werkzeug styles request lines unconditionally on POSIX; a detached server
    writes them to its component ``server.log``, where the escapes are noise.
    """
    if not sys.stderr.isatty():
        logging.getLogger('werkzeug').addFilter(_PlainRequestLog())


def popen_detached(
    args: list[str],
    *,
    logger: Optional[logging.Logger] = None,
    **kwargs: object,
) -> subprocess.Popen:
    """Start a long-running child process detached from the caller.

    Windows hosts such as terminal sandboxes may place child processes in the
    caller's Job Object. ``CREATE_BREAKAWAY_FROM_JOB`` lets the local UI server
    survive after the launcher command returns; when that flag is forbidden, the
    function falls back to the previous detached-process flags.

    Detached service output remains in its component log, so the child receives
    the shared workflow-transcript opt-out environment flag.
    """
    supplied_env = kwargs.get('env')
    child_env = dict(os.environ if supplied_env is None else supplied_env)
    child_env[DISABLE_TRANSCRIPT_ENV] = '1'
    kwargs['env'] = child_env

    if os.name != 'nt':
        return subprocess.Popen(args, start_new_session=True, **kwargs)

    base_flags = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS
    breakaway_flag = getattr(subprocess, 'CREATE_BREAKAWAY_FROM_JOB', 0x01000000)
    try:
        return subprocess.Popen(
            args,
            creationflags=base_flags | breakaway_flag,
            **kwargs,
        )
    except OSError as exc:
        if logger is not None:
            logger.warning(
                'Windows process breakaway failed; falling back to detached '
                'process-group launch (%s)',
                exc,
            )
        return subprocess.Popen(args, creationflags=base_flags, **kwargs)


def process_alive(pid: object) -> bool:
    """Return True if a process with this pid is reachable.

    On POSIX, ``os.kill(pid, 0)`` succeeds when the process exists even without
    permission to signal it; ``PermissionError`` therefore still counts as
    alive. On Windows there is no ``os.kill(pid, 0)`` equivalent, so probe via
    ``OpenProcess`` + ``WaitForSingleObject``.
    """
    try:
        pid_int = int(pid)
    except (TypeError, ValueError):
        return False
    if pid_int <= 0:
        return False
    if os.name == 'nt':
        import ctypes
        import ctypes.wintypes

        kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
        kernel32.OpenProcess.argtypes = [
            ctypes.wintypes.DWORD,
            ctypes.wintypes.BOOL,
            ctypes.wintypes.DWORD,
        ]
        kernel32.OpenProcess.restype = ctypes.wintypes.HANDLE
        kernel32.WaitForSingleObject.argtypes = [
            ctypes.wintypes.HANDLE,
            ctypes.wintypes.DWORD,
        ]
        kernel32.WaitForSingleObject.restype = ctypes.wintypes.DWORD
        kernel32.CloseHandle.argtypes = [ctypes.wintypes.HANDLE]
        kernel32.CloseHandle.restype = ctypes.wintypes.BOOL

        process_query_limited_information = 0x1000
        synchronize = 0x00100000
        wait_timeout = 0x00000102
        wait_object_0 = 0x00000000
        wait_failed = 0xFFFFFFFF

        handle = kernel32.OpenProcess(
            process_query_limited_information | synchronize,
            False,
            pid_int,
        )
        if not handle:
            return ctypes.get_last_error() == 5  # ERROR_ACCESS_DENIED
        try:
            result = kernel32.WaitForSingleObject(handle, 0)
            if result == wait_timeout:
                return True
            if result in (wait_object_0, wait_failed):
                return False
            return False
        finally:
            kernel32.CloseHandle(handle)

    try:
        os.kill(pid_int, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def read_lock(lock_file: Path) -> Optional[dict]:
    """Read a lock file, returning the lock dict or None if absent/corrupt."""
    try:
        data = json.loads(lock_file.read_text(encoding='utf-8'))
        return data if isinstance(data, dict) else None
    except (OSError, json.JSONDecodeError):
        return None


def lock_pid(lock: Optional[dict]) -> int:
    """Return a valid pid from a lock dict, or 0 if absent/corrupt."""
    if not lock:
        return 0
    raw_pid = lock.get('pid', 0)
    if isinstance(raw_pid, bool):
        return 0
    if isinstance(raw_pid, int):
        return raw_pid if raw_pid > 0 else 0
    if isinstance(raw_pid, str) and raw_pid.strip().isdigit():
        return int(raw_pid.strip())
    return 0


def claim_lock(lock_file: Path, port: int) -> Optional[dict]:
    """Serialize stale recovery and publish a complete lock in one rename."""
    guard = lock_file.with_name(lock_file.name + '.claim')
    try:
        guard.mkdir()
    except FileExistsError:
        return {'busy': True}
    tmp = guard / 'owner'
    try:
        existing = read_lock(lock_file)
        if existing and process_alive(lock_pid(existing)):
            return existing
        tmp.write_text(json.dumps({
            'pid': os.getpid(), 'port': port, 'instance': secrets.token_hex(24),
        }), encoding='utf-8')
        os.replace(tmp, lock_file)
        return None
    finally:
        tmp.unlink(missing_ok=True)
        guard.rmdir()


def protect_preview(app, service: str, lock_file: Optional[Path]) -> dict:
    """Limit the UI to same-origin loopback requests and identify each launch."""
    from flask import abort, request

    lock = read_lock(lock_file) if lock_file else None
    identity = {
        'service': service,
        'pid': os.getpid(),
        'instance': (lock or {}).get('instance') or secrets.token_hex(24),
    }

    @app.before_request
    def check_local_request():
        host = request.host
        port = request.environ['SERVER_PORT']
        if host not in {f'127.0.0.1:{port}', f'localhost:{port}'}:
            if port != '80' or host not in {'localhost', '127.0.0.1'}:
                abort(403)
        if request.headers.get('Origin', 'http://' + host) != 'http://' + host:
            abort(403)
        if request.headers.get('Sec-Fetch-Site') == 'cross-site':
            abort(403)
        if request.method not in {'GET', 'HEAD'}:
            if request.headers.get('X-PPT-Master') != identity['instance']:
                abort(403)

    @app.after_request
    def set_headers(response):
        response.headers['X-Frame-Options'] = 'DENY'
        response.headers['X-Content-Type-Options'] = 'nosniff'
        return response

    return identity


def matches_server(lock: Optional[dict], project: Path, service: str,
                   pid: Optional[int] = None, port: Optional[int] = None) -> bool:
    if not lock or not lock.get('instance') or not lock_pid(lock):
        return False
    target = lock.get('port')
    if type(target) is not int or not 0 < target <= 65535:
        return False
    if (pid is not None and lock_pid(lock) != pid) or (port is not None and target != port):
        return False
    conn = http.client.HTTPConnection('127.0.0.1', target, timeout=1)
    try:
        conn.request('GET', '/api/health')
        response = conn.getresponse()
        if response.status != 200:
            return False
        info = json.loads(response.read(65536))
        return (isinstance(info, dict) and info.get('status') == 'ok'
                and info.get('service') == service and info.get('project') == str(project.resolve())
                and info.get('pid') == lock_pid(lock) and info.get('instance') == lock['instance'])
    except (OSError, ValueError, http.client.HTTPException):
        return False
    finally:
        conn.close()


def shutdown_preview(lock_file: Path, project: Path, service: str) -> int:
    """Never signal an unverified PID, even if the server is unresponsive."""
    lock = read_lock(lock_file)
    if not lock or not process_alive(lock_pid(lock)):
        return 0
    if not matches_server(lock, project, service):
        logger.error('Cannot confirm the identity of the running preview')
        return 1
    conn = http.client.HTTPConnection('127.0.0.1', lock['port'], timeout=3)
    try:
        conn.request('POST', '/api/shutdown', '{"reason":"cli"}', {
            'Content-Type': 'application/json', 'X-PPT-Master': lock['instance'],
        })
        if conn.getresponse().status != 200:
            return 1
    except (OSError, http.client.HTTPException) as exc:
        logger.error('Cannot stop preview: %s', exc)
        return 1
    finally:
        conn.close()
    for _ in range(40):
        if read_lock(lock_file) != lock:
            return 0
        time.sleep(0.1)
    logger.error('Preview did not release its lock')
    return 1


def release_lock(lock_file: Path) -> None:
    """Best-effort cleanup: only delete the lock if it still names *us*."""
    try:
        current = read_lock(lock_file)
        if lock_pid(current) == os.getpid():
            lock_file.unlink(missing_ok=True)
    except OSError:
        pass


def clear_lock(lock_file: Path) -> None:
    """Best-effort cleanup for a lock already proven stale by the caller."""
    try:
        lock_file.unlink(missing_ok=True)
    except OSError:
        pass
