"""在 Windows 指定目录内预览、应用和撤销非覆盖式文件整理。"""

import argparse
import json
import os
import re
import stat
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path


GROUPS = {
    "文档": {".txt", ".md", ".doc", ".docx", ".pdf", ".rtf", ".odt"},
    "表格": {".csv", ".xls", ".xlsx", ".ods", ".tsv"},
    "图片": {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg"},
    "音视频": {".mp3", ".wav", ".flac", ".m4a", ".mp4", ".mov", ".mkv", ".webm"},
    "压缩包": {".zip", ".rar", ".7z", ".tar", ".gz"},
    "安装包": {".msi", ".msix", ".exe"},
    "快捷方式": {".lnk", ".url"},
}
NUMBERED = re.compile(r"([0-9]{4})(\D.*)")
PROTECTED = {".git", ".svn", ".hg", ".venv", "node_modules"}


def name_part(text):
    if (
        not isinstance(text, str)
        or not text
        or text in {".", ".."}
        or text[-1] in {" ", "."}
        or any(ord(char) < 32 or char in '<>:"/\\|?*' for char in text)
    ):
        raise ValueError(f"目录或文件名无效：{text!r}")
    return text


def metadata(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError(f"跳过重解析点：{path}")
    return info


def identity(info):
    if info is None:
        return None
    result = [info.st_dev, info.st_ino, stat.S_IFMT(info.st_mode)]
    if stat.S_ISREG(info.st_mode):
        result.extend([info.st_size, info.st_mtime_ns])
    return result


def directory_contents(path):
    return {child.name: identity(child.lstat()) for child in path.iterdir()}


def safe_path(root, parts):
    if not isinstance(parts, list) or not 1 <= len(parts) <= 2:
        raise ValueError("批次路径须为根目录下的一至两层")
    path = root
    for part in parts:
        path = path / name_part(part)
        metadata(path)
    return path


def allocate_groups(dirs, wanted, skipped):
    used, existing = {}, {}
    ambiguous = []
    for name in dirs.values():
        match = NUMBERED.fullmatch(name)
        if match:
            number, group = int(match[1]), match[2]
            if number == 0:
                ambiguous.append(name)
                continue
            used.setdefault(number, []).append(name)
            existing.setdefault(group.casefold(), []).append(name)
        elif name[0].isdecimal():
            ambiguous.append(name)
    conflicts = [name for names in used.values() if len(names) > 1 for name in names]
    next_number = max(used, default=0) + 1
    folders, operations = {}, []
    for name in wanted:
        key = name.casefold()
        matched = existing.get(key, [])
        original = dirs.get(key)
        if len(matched) == 1 and not original and matched[0] not in conflicts:
            folders[key] = matched[0]
            continue
        if matched or conflicts or ambiguous or next_number > 9999:
            skipped.append([name, "编号或同类目录冲突，或四位编号已用尽"])
            continue
        target = f"{next_number:04d}{name}"
        next_number += 1
        folders[key] = target
        if original:
            operations.append(
                {"kind": "rename", "source": [original], "target": [target]}
            )
        else:
            operations.append({"kind": "mkdir", "target": [target]})
    return folders, operations


def make_plan(root, groups, directories):
    entries = sorted(root.iterdir(), key=lambda entry: entry.name.casefold())
    skipped, dirs, files = [], {}, []
    custom = {name_part(name).casefold(): name_part(group) for name, group in groups}
    wanted = {}
    for group in [*GROUPS, *custom.values(), *directories]:
        name_part(group)
        if group.casefold() in PROTECTED or group[0].isdecimal():
            raise ValueError(f"用途名请使用不带编号的普通目录名：{group}")

    suffixes = {
        extension: group
        for group, extensions in GROUPS.items()
        for extension in extensions
    }
    for entry in entries:
        if entry.name.casefold() in PROTECTED:
            skipped.append([entry.name, "目录属于项目或工具内部数据"])
            continue
        try:
            info = metadata(entry)
        except ValueError as error:
            skipped.append([entry.name, str(error)])
            continue
        if info is None:
            skipped.append([entry.name, "盘点中已移走"])
        elif stat.S_ISDIR(info.st_mode):
            dirs[entry.name.casefold()] = entry.name
        elif stat.S_ISREG(info.st_mode):
            group = custom.get(
                entry.name.casefold(), suffixes.get(entry.suffix.casefold())
            )
            if group:
                wanted.setdefault(group.casefold(), group)
                files.append((entry.name, info, group.casefold()))
            else:
                skipped.append([entry.name, "分类不明确"])
    selected_dirs = {
        group.casefold(): group
        for group in [*GROUPS, *custom.values()]
        if group.casefold() in dirs
    }
    for group in directories:
        if group.casefold() in dirs:
            selected_dirs.setdefault(group.casefold(), group)
        else:
            skipped.append([group, "指定的分类目录不存在或不可整理"])
    existing_dirs = {actual: actual for actual in dirs.values()}
    groups_by_name, operations = allocate_groups(
        dirs, list((selected_dirs | wanted).values()), skipped
    )
    existing_dirs.update(
        {
            op["target"][0]: op["source"][0]
            for op in operations
            if op["kind"] == "rename"
        }
    )
    by_target = {op["target"][0]: op for op in operations}
    for source, info, group in files:
        folder = groups_by_name.get(group)
        if folder is None:
            skipped.append([source, "分类目录待确认"])
            continue
        original = existing_dirs.get(folder)
        target = [folder, source]
        if original and os.path.lexists(root / original / source):
            skipped.append([source, "目标已有同名对象"])
            continue
        operation = {
            "kind": "move",
            "source": [source],
            "target": target,
            "before": identity(info),
        }
        if folder in by_target:
            operation["after_operation"] = operations.index(by_target[folder])
        else:
            operation["parent_before"] = identity(metadata(root / folder))
        operations.append(operation)
    for operation in operations:
        if operation["kind"] == "rename":
            original = root / operation["source"][0]
            operation["before"] = identity(metadata(original))
            operation["before_contents"] = directory_contents(original)
        operation["state"] = "pending"
    same_size = {}
    for source, info, _ in files:
        same_size.setdefault(info.st_size, []).append(source)
    return {
        "version": 1,
        "root": str(root),
        "root_identity": identity(metadata(root)),
        "inventory": len(entries),
        "operations": operations,
        "skipped": skipped,
        "possible_duplicates_by_size": [
            names for names in same_size.values() if len(names) > 1
        ],
    }


def persist(record_path, batch):
    with tempfile.NamedTemporaryFile(
        dir=record_path.parent, encoding="utf-8", newline="\n", mode="w", delete=False
    ) as temporary:
        path = Path(temporary.name)
        try:
            json.dump(batch, temporary, ensure_ascii=False, indent=2)
            temporary.write("\n")
            temporary.flush()
            os.fsync(temporary.fileno())
        except OSError:
            temporary.close()
            path.unlink(missing_ok=True)
            raise
    try:
        os.replace(path, record_path)
    finally:
        path.unlink(missing_ok=True)


@contextmanager
def lock_batch(record_path):
    import msvcrt

    lock_path = record_path.with_suffix(record_path.suffix + ".lock")
    metadata(lock_path)
    with lock_path.open("a+b") as handle:
        handle.seek(0)
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        try:
            yield
        finally:
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)


def apply_step(root, operations, op):
    target = safe_path(root, op["target"])
    if os.path.lexists(target):
        raise ValueError("预览后的目标已被占用")
    if op["kind"] == "mkdir":
        target.mkdir()
        return identity(metadata(target))
    source = safe_path(root, op["source"])
    if identity(metadata(source)) != op["before"]:
        raise ValueError("预览后的源项目已变化")
    if op["kind"] == "rename" and directory_contents(source) != op.get(
        "before_contents"
    ):
        raise ValueError("分类目录内容已变化")
    if op["kind"] == "move":
        dependency = op.get("after_operation")
        if dependency is not None:
            parent_op = operations[dependency]
            if parent_op["state"] != "done":
                raise ValueError("分类目录操作尚未完成")
            parent_expected = parent_op["result"]
        else:
            parent_expected = op["parent_before"]
        if identity(metadata(target.parent)) != parent_expected:
            raise ValueError("预览后的目标目录已变化")
    os.rename(source, target)
    return identity(metadata(target))


def undo_step(root, operations, index, op):
    if any(
        child.get("after_operation") == index
        and child["state"] in {"done", "undo_failed"}
        for child in operations
    ):
        raise ValueError("该目录仍有未恢复的文件")
    target = safe_path(root, op["target"])
    if identity(metadata(target)) != op["result"]:
        raise ValueError("当前位置与批次记录不符")
    if op["kind"] == "rename" and directory_contents(target) != op.get(
        "before_contents"
    ):
        raise ValueError("分类目录内容已变化")
    if op["kind"] == "mkdir":
        target.rmdir()
    else:
        original = safe_path(root, op["source"])
        if os.path.lexists(original):
            raise ValueError("原位置已被占用")
        os.rename(target, original)


def execute(record, action):
    with lock_batch(record):
        batch = json.loads(record.read_text(encoding="utf-8"))
        root = Path(batch["root"])
        if batch["version"] != 1 or identity(metadata(root)) != batch["root_identity"]:
            raise ValueError("批次版本不支持或根目录不匹配")
        if root in record.parents:
            raise ValueError("批次记录必须位于整理根目录之外")
        operations = batch["operations"]
        if any(op["state"] in {"applying", "undoing", "unknown"} for op in operations):
            raise ValueError("上一轮中断，请先核对批次文件与实际路径")
        if action == "apply" and any(
            op["state"] in {"undone", "undo_failed"} for op in operations
        ):
            raise ValueError("该批次已进入撤销阶段，请新建预览")
        ordered = range(len(operations))
        if action == "undo":
            ordered = reversed(ordered)
        for index in ordered:
            op = operations[index]
            if action == "apply" and op["state"] == "pending":
                op["state"] = "applying"
                persist(record, batch)
                try:
                    op["result"] = apply_step(root, operations, op)
                    op["state"] = "done"
                except (ValueError, OSError) as error:
                    op.update(state="failed", reason=str(error))
                persist(record, batch)
            if action == "undo" and op["state"] in {"done", "undo_failed"}:
                op["state"] = "undoing"
                persist(record, batch)
                try:
                    undo_step(root, operations, index, op)
                    op["state"] = "undone"
                    op.pop("reason", None)
                except (ValueError, OSError) as error:
                    op.update(state="undo_failed", reason=str(error))
                persist(record, batch)
        return batch


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    preview = actions.add_parser("plan", help="生成只读预览和批次记录")
    preview.add_argument("root", type=Path)
    preview.add_argument("record", type=Path)
    preview.add_argument(
        "--group",
        metavar=("文件名", "用途名"),
        nargs=2,
        action="append",
        default=[],
        help="为指定的顶层文件分配用途",
    )
    preview.add_argument(
        "--directory",
        metavar="已有目录名",
        action="append",
        default=[],
        help="将明确指定的未编号分类目录纳入改名预览",
    )
    for action in ("apply", "undo"):
        actions.add_parser(action).add_argument("record", type=Path)
    args = parser.parse_args()
    try:
        if os.name != "nt":
            raise ValueError("此文件操作脚本需要 Windows 的非覆盖式重命名")
        raw_record = args.record.absolute()
        metadata(raw_record)
        record = raw_record.resolve()
        if args.action == "plan":
            raw_root = args.root.absolute()
            metadata(raw_root)
            root = raw_root.resolve(strict=True)
            if not root.is_dir() or root == record or root in record.parents:
                raise ValueError("需要现有整理目录，且批次记录须在该目录之外")
            batch = make_plan(root, args.group, args.directory)
            with record.open("x", encoding="utf-8", newline="\n") as target:
                json.dump(batch, target, ensure_ascii=False, indent=2)
                target.write("\n")
        else:
            batch = execute(record, args.action)
        print(json.dumps(batch, ensure_ascii=False, indent=2))
        if any(op["state"] in {"failed", "undo_failed"} for op in batch["operations"]):
            sys.exit(2)
    except (OSError, ValueError, KeyError, TypeError, IndexError) as error:
        parser.exit(1, f"文件整理失败：{error}\n")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
