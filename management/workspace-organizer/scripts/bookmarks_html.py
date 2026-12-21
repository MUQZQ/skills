"""离线盘点和整理浏览器导出的书签 HTML。"""

import argparse
import hashlib
import json
import sys
from dataclasses import dataclass, field
from html import escape
from html.parser import HTMLParser
from pathlib import Path


@dataclass
class Bookmark:
    title: str
    url: str | None = None
    children: list["Bookmark"] = field(default_factory=list)


class BookmarkParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.root = Bookmark("")
        self.folders = [self.root]
        self.pending_folder = None
        self.current_tag = None
        self.url = None
        self.parts = []
        self.saw_list = False

    def handle_starttag(self, tag, attrs):
        if tag == "dl":
            self.saw_list = True
            self.folders.append(self.pending_folder or self.folders[-1])
            self.pending_folder = None
        elif tag in {"a", "h3"}:
            self.current_tag = tag
            self.url = dict(attrs).get("href") if tag == "a" else None
            self.parts = []
            self.pending_folder = None

    def handle_data(self, data):
        if self.current_tag:
            self.parts.append(data)

    def handle_endtag(self, tag):
        if tag == "dl" and len(self.folders) > 1:
            self.folders.pop()
            self.pending_folder = None
        elif tag == self.current_tag:
            title = "".join(self.parts)
            if tag == "h3" or self.url is not None:
                node = Bookmark(title, self.url)
                self.folders[-1].children.append(node)
                if node.url is None:
                    self.pending_folder = node
            self.current_tag = None


def load_bookmarks(source_bytes):
    parser = BookmarkParser()
    parser.feed(source_bytes.decode("utf-8-sig"))
    parser.close()
    if not parser.saw_list or parser.current_tag is not None:
        raise ValueError("输入缺少完整的书签列表")
    return parser.root


def links(folder, path=()):
    for child in folder.children:
        if child.url is None:
            yield from links(child, (*path, child.title))
        else:
            yield folder, path, child


def destination(root, path):
    folder = root
    for name in path:
        matches = [n for n in folder.children if n.url is None and n.title == name]
        if len(matches) > 1:
            raise ValueError(f"目标文件夹名称不唯一：{name}")
        if not matches:
            matches.append(Bookmark(name))
            folder.children.append(matches[0])
        folder = matches[0]
    return folder


def move_bookmarks(root, items, plan):
    if not isinstance(plan, dict):
        raise ValueError("方案必须是编号到目标目录数组的 JSON 对象")
    for item_id, path in plan.items():
        if (
            not item_id.isascii()
            or not item_id.isdigit()
            or not 1 <= int(item_id) <= len(items)
            or item_id != str(int(item_id))
        ):
            raise ValueError(f"书签编号无效：{item_id}")
        if not isinstance(path, list) or any(
            not isinstance(name, str) or not name.strip() for name in path
        ):
            raise ValueError(f"书签 {item_id} 的目标必须是目录名称数组")
        original, _, item = items[int(item_id) - 1]
        target = destination(root, path)
        if original is not target:
            original.children[:] = [
                child for child in original.children if child is not item
            ]
            target.children.append(item)


def write_tree(folder, target, indent=""):
    target.write(f"{indent}<DL><p>\n")
    for item in folder.children:
        title = escape(item.title)
        if item.url is None:
            target.write(f"{indent}    <DT><H3>{title}</H3>\n")
            write_tree(item, target, indent + "    ")
        else:
            target.write(
                f'{indent}    <DT><A HREF="{escape(item.url, quote=True)}">{title}</A>\n'
            )
    target.write(f"{indent}</DL><p>\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser(
        "inspect", help="输出源文件摘要、书签编号、原目录、标题和链接"
    ).add_argument("source", type=Path)
    export = actions.add_parser("export", help="应用分类方案并生成新的书签 HTML")
    export.add_argument("source", type=Path)
    export.add_argument("output", type=Path)
    export.add_argument(
        "--plan",
        type=Path,
        help='JSON 格式 {"source_sha256":"inspect 返回的摘要","moves":{"1":["工作"]}}',
    )
    args = parser.parse_args()
    try:
        source_bytes = args.source.read_bytes()
        source_sha256 = hashlib.sha256(source_bytes).hexdigest()
        if args.action == "export" and args.plan:
            plan = json.loads(args.plan.read_text(encoding="utf-8-sig"))
            if not isinstance(plan, dict) or not isinstance(
                plan.get("source_sha256"), str
            ):
                raise ValueError("整理方案需要盘点时的源文件摘要")
            if source_sha256 != plan["source_sha256"]:
                raise ValueError("源书签文件已变化，请重新预览")
        else:
            plan = None
        root = load_bookmarks(source_bytes)
        items = list(links(root))
        if args.action == "inspect":
            print(
                json.dumps(
                    {
                        "source_sha256": source_sha256,
                        "items": [
                            {
                                "id": number,
                                "path": path,
                                "title": node.title,
                                "url": node.url,
                            }
                            for number, (_, path, node) in enumerate(items, start=1)
                        ],
                    },
                    ensure_ascii=False,
                    indent=2,
                )
            )
            return
        if plan is not None:
            move_bookmarks(root, items, plan.get("moves"))
        with args.output.open("x", encoding="utf-8", newline="\n") as target:
            target.write(
                "<!DOCTYPE NETSCAPE-Bookmark-file-1>\n"
                '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n'
                "<TITLE>收藏夹</TITLE>\n<H1>收藏夹</H1>\n"
            )
            write_tree(root, target)
        print(
            json.dumps(
                {"书签数": len(items), "输出": str(args.output.resolve())},
                ensure_ascii=False,
            )
        )
    except (OSError, ValueError, RecursionError) as error:
        parser.exit(1, f"收藏夹处理失败：{error}\n")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    main()
