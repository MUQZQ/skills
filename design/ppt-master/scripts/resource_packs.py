"""只在使用时定位本地素材。核心包不依赖 ccs，也不联网。"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import logging
import os
import sys
import tempfile
import threading
from pathlib import Path
from zipfile import BadZipFile, ZipFile

_UNPACK = threading.Lock()
CORE = Path(__file__).resolve().parents[1]
LEGACY = {
    "gallery": ("references/ai-image-comparison", "rendering/flat.png"),
    "decks": ("templates/decks", "qyf_ppt_html/templates/design_spec.md"),
    "sounds": ("templates/sounds", "bigsoundbank/1797.wav"),
}


class PackUnavailable(RuntimeError):
    """目标包缺失或损坏。调用方只暂停依赖该包的步骤。"""


def _intact(root: Path, files: dict[str, int]) -> bool:
    return root.is_dir() and all(
        (root / path).is_file() and (root / path).stat().st_size == size
        for path, size in files.items()
    )


def _restore(staged: Path, root: Path, cache: Path) -> None:
    """仅修复缓存中缺失或被截断的文件，保留其他项目已引用的路径。"""
    for source in staged.rglob("*"):
        if source.is_file():
            dest = root / source.relative_to(staged)
            if dest.resolve() != dest or not dest.is_relative_to(cache):
                raise PackUnavailable(f"缓存路径存在链接，请检查 {root}")
            if not dest.exists() or dest.stat().st_size != source.stat().st_size:
                dest.parent.mkdir(parents=True, exist_ok=True)
                source.replace(dest)


def _archive_root(name: str, archive: Path) -> Path:
    # 发布时将受信任 ZIP 的长度和摘要写入核心包。只解压与本版配套的资源。
    lock = CORE / "resource-packs.json"
    if not lock.is_file():
        raise PackUnavailable(f"源码安装请将 {archive.name} 解压到 {CORE.parent}")
    spec = json.loads(lock.read_text(encoding="utf-8"))[name]
    digest = spec["sha256"]
    if (
        not isinstance(digest, str)
        or len(digest) != 64
        or not all(c in "0123456789abcdef" for c in digest)
        or not isinstance(spec["files"], dict)
        or not spec["files"]
        or not isinstance(spec["size"], int)
        or spec["size"] <= 0
    ):
        raise PackUnavailable("核心包的资源校验清单无效")
    cache = Path(
        os.environ.get("PPT_MASTER_CACHE") or Path.home() / ".cache" / "ppt-master"
    )
    if not cache.is_absolute():
        raise PackUnavailable("PPT_MASTER_CACHE 需要绝对路径")
    cache = cache.resolve()
    target = cache / digest
    relative = Path("ppt-master-resources") / name
    root = target / relative
    if root.resolve() != root:
        raise PackUnavailable(f"缓存根目录存在链接，请检查 {target}")
    if _intact(root, spec["files"]):
        return root
    with archive.open("rb") as stream:
        data = stream.read(spec["size"] + 1)
    if len(data) != spec["size"] or hashlib.sha256(data).hexdigest() != digest:
        raise PackUnavailable(f"{archive.name} 校验失败，请换用与核心包配套的原始文件")
    cache.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=cache) as tmp:
        staging = Path(tmp) / "unpacked"
        with ZipFile(io.BytesIO(data)) as package:
            package.extractall(staging)
        if not _intact(staging / relative, spec["files"]):
            raise PackUnavailable(f"{archive.name} 缺少资源目录")
        try:
            staging.rename(target)
        except OSError:
            # 另一进程可能已先发布同一份经校验的资源。
            if not target.is_dir():
                raise
            if not _intact(root, spec["files"]):
                _restore(staging / relative, root, cache)
                if not _intact(root, spec["files"]):
                    raise PackUnavailable(f"缓存不完整，请检查 {target} 或更换缓存目录")
    return root


def _source(name: str) -> Path:
    """显式目录隔离默认来源，兼容原版内置素材。"""
    if name not in LEGACY:
        raise ValueError(name)
    override = os.environ.get("PPT_MASTER_RESOURCES")
    base = Path(override) if override else CORE.parent / "ppt-master-resources"
    if not base.is_absolute():
        raise PackUnavailable("PPT_MASTER_RESOURCES 需要绝对路径")
    directory = base / name
    if directory.is_dir():
        return directory
    if not override:
        path, sentinel = LEGACY[name]
        legacy = CORE / path
        if (legacy / sentinel).is_file():
            return legacy
    return (base if override else CORE.parent) / f"ppt-master-{name}.zip"


def available(name: str) -> bool:
    """仅读取路径状态，不打开或解压任何资源包。"""
    try:
        return _source(name).exists()
    except PackUnavailable as exc:
        logging.getLogger(__name__).warning("%s", exc)
        return False


def pack_root(name: str) -> Path:
    """只打开调用方当前需要的包。"""
    archive = _source(name)
    if archive.is_dir():
        return archive
    if archive.is_file():
        try:
            with _UNPACK:
                return _archive_root(name, archive)
        except (OSError, ValueError, KeyError, TypeError, BadZipFile) as exc:
            raise PackUnavailable(
                f"无法读取 {archive.name}，请检查资源包及缓存目录。{exc}"
            ) from exc
    raise PackUnavailable(
        f"缺少 {name} 资源包，请将 {archive.name} 放到 {archive.parent}"
    )


def deck_root(deck_id: str) -> Path:
    """按明确的内置编号返回工作区，外部及用户自建模板仍按原路径使用。"""
    catalog = CORE / "templates/decks/qyf_index.json"
    if deck_id not in json.loads(catalog.read_text(encoding="utf-8")):
        raise PackUnavailable(f"内置模板目录中没有 {deck_id}")
    workspace = pack_root("decks") / deck_id
    if not (workspace / "templates/design_spec.md").is_file():
        raise PackUnavailable(
            f"模板 {deck_id} 缺少 templates/design_spec.md，请检查 decks 包"
        )
    return workspace


def main() -> int:
    from console_encoding import configure_utf8_stdio

    configure_utf8_stdio()
    parser = argparse.ArgumentParser(
        description="按需定位一个 PPT Master 资源包或指定的 QYF 模板"
    )
    parser.add_argument("name", nargs="?", choices=tuple(LEGACY))
    parser.add_argument(
        "--status", action="store_true", help="只检查目录或压缩包是否存在"
    )
    parser.add_argument("deck_id", nargs="?", help="仅 decks 可指定模板编号")
    args = parser.parse_args()
    if args.status:
        if args.name:
            parser.error("--status 不接受资源包参数")
        print(json.dumps({name: available(name) for name in LEGACY}))
        return 0
    if args.name is None:
        parser.error("请指定资源包或 --status")
    if args.deck_id is not None and args.name != "decks":
        parser.error("仅 decks 可指定模板编号")
    try:
        print(
            deck_root(args.deck_id)
            if args.deck_id is not None
            else pack_root(args.name)
        )
    except (PackUnavailable, OSError, ValueError) as exc:
        print(exc, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
