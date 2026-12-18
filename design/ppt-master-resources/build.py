"""在仓库内构建独立发行包。只打包 Git 已登记的文件，使用当前工作区内容。"""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent
CORE = ROOT.with_name("ppt-master")


def write_file(package: ZipFile, name: str, data: bytes) -> None:
    # 使用固定元数据，避免时间戳改变同一包的摘要。
    entry = ZipInfo(name)
    entry.create_system = 3
    entry.external_attr = 0o100644 << 16
    package.writestr(entry, data, compress_type=ZIP_DEFLATED)


def write_tree(package: ZipFile, directory: Path) -> None:
    paths = (
        subprocess.check_output(
            ["git", "ls-files", "-z", "--", "."], cwd=directory, timeout=60
        )
        .decode("utf-8")
        .split("\0")
    )
    if not paths[0]:
        raise ValueError(f"没有已登记文件，无法打包 {directory}")
    for name in filter(None, paths):
        path = directory / name
        if path.resolve(strict=True) != path or not path.is_file():
            raise ValueError(f"不能打包链接或特殊文件 {path}")
        write_file(package, path.relative_to(ROOT.parent).as_posix(), path.read_bytes())


def build(output: Path) -> None:
    if output.is_relative_to(CORE) or output.is_relative_to(ROOT):
        raise ValueError("输出目录必须位于核心包与资源包之外")
    output.mkdir(parents=True, exist_ok=False)
    specs = {}
    for name in ("gallery", "decks", "sounds"):
        archive = output / f"ppt-master-{name}.zip"
        with ZipFile(archive, "x") as package:
            write_tree(package, ROOT / name)
            prefix = f"{ROOT.name}/{name}/"
            write_file(package, prefix + "LICENSE", (CORE / "LICENSE").read_bytes())
            if name == "sounds":
                for notice in ("CC0-1.0.txt", "THIRD_PARTY_NOTICES.md"):
                    write_file(
                        package,
                        prefix + notice,
                        (CORE / "templates/sounds" / notice).read_bytes(),
                    )
            files = {
                item.filename[len(prefix) :]: item.file_size
                for item in package.infolist()
            }
        specs[name] = {
            "files": files,
            "size": archive.stat().st_size,
            "sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
        }
    with ZipFile(output / "ppt-master.zip", "x") as package:
        write_tree(package, CORE)
        write_file(
            package,
            "ppt-master/resource-packs.json",
            json.dumps(specs, indent=2).encode(),
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="打包 PPT Master 核心和三份独立资源")
    parser.add_argument("output", type=Path, help="尚不存在的目标目录")
    build(parser.parse_args().output.resolve())
