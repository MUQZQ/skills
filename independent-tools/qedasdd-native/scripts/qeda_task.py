#!/usr/bin/env python3
"""QEDASDD task client. Python 3 standard library only; optional bounded presence heartbeat."""
import argparse
import base64
import shutil
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
import threading
import signal
import time
import uuid
import urllib.error
import urllib.parse
import urllib.request


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise RuntimeError('服务器发生重定向，已停止请求；请检查 --server 地址')


def request(server, payload, token=None):
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    req = urllib.request.Request(server + '/qedasdd/local-task',
                                 data=json.dumps(payload).encode(), headers=headers)
    try:
        with urllib.request.build_opener(NoRedirect).open(req, timeout=120) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        try:
            message = json.load(error).get('error', '请求失败')
        except (ValueError, AttributeError):
            message = '服务器未返回有效 JSON'
        raise RuntimeError('HTTP %s: %s' % (error.code, message)) from None


def auth_path(server, task):
    if not re.fullmatch(r'[a-zA-Z0-9-]{1,80}', task):
        raise ValueError('任务编号无效')
    base = Path(os.environ.get('QEDA_TASK_CONFIG_HOME') or Path.home() / '.config' / 'qedasdd')
    directory = base / hashlib.sha256(server.encode()).hexdigest()[:16] / 'tasks'
    # Never follow a symlink when writing credentials.
    for part in [directory, *directory.parents]:
        if part.is_symlink():
            raise RuntimeError('认证目录不能使用符号链接')
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(directory, 0o700)
    path = directory / (task + '.json')
    if path.is_symlink():
        raise RuntimeError('认证文件不能使用符号链接')
    return path


def store_auth(path, data):
    fd, temp = tempfile.mkstemp(prefix='.auth-', dir=str(path.parent))
    try:
        os.chmod(temp, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as output:
            json.dump(data, output)
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def save_skill(result, output):
    destination = Path(output).absolute()
    for part in [destination, *destination.parents]:
        if part.is_symlink():
            raise ValueError('Skill 输出路径不能包含符号链接')
    if destination.exists():
        raise ValueError('Skill 输出目录已存在，请选择新目录')
    files = result.get('files', [])
    if not files or len(files) > 500:
        raise ValueError('Skill 文件清单无效')
    decoded, seen, size = [], set(), 0
    for entry in files:
        name = entry['path']
        if not isinstance(name, str) or not name or name.startswith('/') or '\\' in name or ':' in name or any(p in ['', '.', '..'] for p in name.split('/')) or name in seen:
            raise ValueError('Skill 文件路径无效')
        seen.add(name)
        data = base64.b64decode(entry['data'], validate=True)
        size += len(data)
        if size > 10 * 1024 * 1024:
            raise ValueError('Skill 超过 10 MB')
        decoded.append((name, data))
    if 'SKILL.md' not in seen:
        raise ValueError('Skill 缺少 SKILL.md')
    destination.mkdir(parents=True, exist_ok=False)
    try:
        for name, data in decoded:
            target = destination / name
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open('xb') as file:
                file.write(data)
    except Exception:
        shutil.rmtree(destination)
        raise
    return {'name': result['name'], 'version': result.get('version'), 'output': str(destination), 'files': [name for name, _ in decoded]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--server', required=True, help='HTTPS 服务器地址')
    parser.add_argument('--task', required=True, help='提示词中的任务编号')
    sub = parser.add_subparsers(dest='command', required=True)
    connect = sub.add_parser('connect', help='一次性连接，保存长期凭据')
    connect.add_argument('--code', required=True)
    presence = sub.add_parser('presence', help='前台心跳；工作结束用 Ctrl+C 停止，异常退出45秒后离线')
    presence.add_argument('--state', choices=['idle', 'working'], default='idle')
    presence.add_argument('--duration', type=int, default=900, help='持续秒数，1至900；长任务需主动续接')
    sub.add_parser('disconnect', help='撤销长期凭据并删除本地认证文件')
    for name in ['task', 'list', 'status', 'validate', 'apply']:
        sub.add_parser(name)
    sub.add_parser('skills', help='读取当前角色可用的 Skill 清单')
    skill_read = sub.add_parser('skill-read', help='读取 Skill 指令')
    skill_read.add_argument('--name', required=True)
    skill_download = sub.add_parser('skill-download', help='下载 Skill 到一个新目录，不自动执行')
    skill_download.add_argument('--name', required=True)
    skill_download.add_argument('--output', required=True)
    report = sub.add_parser('review-result', help='独立复核会话提交逐文件结论')
    report.add_argument('--file', required=True)
    check = sub.add_parser('check', help='服务器校验并启动独立复核，使用 status 查看结果')
    check.add_argument('--path', help='仅复核本角色的指定文件；省略则复核本角色全部已上传文件')
    create = sub.add_parser('create', help='提交待确认变更卡片（不立即创建），用 task 查询用户确认结果')
    create.add_argument('--file', required=True)
    record = sub.add_parser('record', help='为指定版本添加验证记录或接收交接')
    for flag in ('--path', '--version', '--file'):
        record.add_argument(flag, required=True)
    read = sub.add_parser('read')
    read.add_argument('--path', required=True)
    read.add_argument('--output', help='把正文保存到本地文件；JSON 仍返回文件版本')
    write = sub.add_parser('write')
    write.add_argument('--path', required=True)
    write.add_argument('--file', required=True)
    write.add_argument('--version', help='覆盖已有文件时必须带上读取到的版本')
    instructions = sub.add_parser('instructions')
    instructions.add_argument('--artifact', required=True)
    instructions.add_argument('--repository')
    templates = sub.add_parser('templates')
    templates.add_argument('--repository')
    args = parser.parse_args()
    if args.command == 'write' and args.version is not None and not re.fullmatch(r'[0-9a-f]{64}', args.version):
        raise ValueError('--version 需要 read 返回的完整 64 位小写 SHA-256。请从 read 的 JSON 中提取 version 后提交。')
    server = args.server.rstrip('/')
    parsed = urllib.parse.urlsplit(server)
    if parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path:
        raise ValueError('--server 必须是无路径、无凭据的服务器地址')
    if parsed.scheme != 'https' and not (parsed.scheme == 'http' and parsed.hostname in ['localhost', '127.0.0.1']):
        raise ValueError('仅允许 HTTPS；本机测试可用 localhost HTTP')
    path = auth_path(server, args.task)
    if args.command == 'connect' and not path.exists():
        result = request(server, {'action': 'connect', 'taskId': args.task, 'code': args.code})
        store_auth(path, {**result, 'server': server})
        return {'connected': True, 'taskId': args.task, 'role': result['role'], 'expiresAt': None,
                'credentialsFile': str(path)}
    if not path.exists():
        raise RuntimeError('尚未连接此任务，请先执行 connect')
    if os.name != 'nt' and stat.S_IMODE(path.stat().st_mode) & 0o077:
        raise RuntimeError('认证文件权限过宽，请设置为 600')
    auth = json.loads(path.read_text(encoding='utf-8'))
    if auth.get('server') != server or auth.get('id') != args.task:
        raise RuntimeError('认证文件与任务不匹配')
    if args.command == 'connect':
        # A previous invocation may have connected before a later command failed.
        request(server, {'taskId': args.task, 'action': 'task'}, auth['token'])
        return {'connected': True, 'resumed': True, 'taskId': args.task, 'role': auth['role'],
                'expiresAt': None, 'credentialsFile': str(path)}
    if args.command == 'presence':
        if not 1 <= args.duration <= 900:
            raise ValueError('--duration 必须在1至900秒之间')
        stop = threading.Event()
        for sig in [signal.SIGINT, signal.SIGTERM]:
            signal.signal(sig, lambda *_: stop.set())
        payload = {'taskId': args.task, 'action': 'presence', 'connection': str(uuid.uuid4()), 'state': args.state}
        deadline = time.monotonic() + args.duration
        try:
            while not stop.is_set() and time.monotonic() < deadline:
                request(server, payload, auth['token'])
                stop.wait(min(15, max(0, deadline - time.monotonic())))
        finally:
            try:
                request(server, {**payload, 'state': 'offline'}, auth['token'])
            except (OSError, RuntimeError):
                pass  # Server expires a lost heartbeat after 45 seconds.
        return {'online': False, 'taskId': args.task}
    body = {'taskId': args.task, 'action': 'files'}
    if args.command in ['task', 'disconnect', 'skills', 'skill-read', 'skill-download']:
        body['action'] = args.command
        if hasattr(args, 'name'):
            body['name'] = args.name
    elif args.command == 'create':
        body['action'] = 'create'
        file = Path(args.file)
        if file.stat().st_size > 100000:
            raise ValueError('创建参数文件过大')
        body['args'] = json.loads(file.read_text(encoding='utf-8'))
    else:
        body['args'] = {'action': args.command}
        for key in ['path', 'version', 'artifact', 'repository']:
            value = getattr(args, key, None)
            if value is not None:
                body['args'][key] = value
        if args.command in ['write', 'record', 'review-result']:
            file = Path(args.file)
            if file.stat().st_size > 1024 * 1024:
                raise ValueError('文件最大 1 MB')
            body['args']['text'] = file.read_text(encoding='utf-8')
    result = request(server, body, auth['token'])
    if args.command == 'skill-download':
        result = save_skill(result, args.output)
    if args.command == 'disconnect':
        path.unlink()
    if args.command == 'read' and args.output:
        Path(args.output).write_text(result.get('source') or result.get('text', ''), encoding='utf-8')
        result = {k: v for k, v in result.items() if k not in ['text', 'source', 'html', 'content']}
        result['output'] = args.output
    return result


if __name__ == '__main__':
    try:
        result = main()
        print(json.dumps(result, ensure_ascii=False, indent=2))
        # A completed HTTP call is not proof that OpenSpec validation passed.
        if isinstance(result, dict) and (result.get('exitCode', 0) != 0 or result.get('completion', {}).get('ready') is False):
            sys.exit(2)
    except (OSError, ValueError, RuntimeError, KeyError) as error:
        print(json.dumps({'error': str(error)}, ensure_ascii=False), file=sys.stderr)
        sys.exit(1)
