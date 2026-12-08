"""用隔离的原生浏览器准备收藏夹批次，在浏览器退出后安全写回或撤销。"""

import argparse
import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from folders import lock_batch, metadata, persist


BROWSERS = {
    "chrome": ("chrome.exe", "Google/Chrome", "chrome://bookmarks/"),
    "edge": ("msedge.exe", "Microsoft/Edge", "edge://favorites/"),
}
PROFILE_NAME = re.compile(r"Default|Profile [0-9]+")
ADAPTER = Path(__file__).with_name("bookmarks_native.js")


def profile_bookmarks(browser, profile):
    if (
        browser not in BROWSERS
        or not isinstance(profile, str)
        or not PROFILE_NAME.fullmatch(profile)
    ):
        raise ValueError("浏览器或本地配置目录名不受支持")
    root = Path(os.environ["LOCALAPPDATA"]) / BROWSERS[browser][1] / "User Data"
    target = root / profile / "Bookmarks"
    for path in (root, target.parent, target):
        if metadata(path) is None:
            raise ValueError("找不到所选配置的收藏夹")
    return target


def browser_executable(browser):
    executable, product, _ = BROWSERS[browser]
    for root in ("LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"):
        if os.environ.get(root):
            candidate = Path(os.environ[root]) / product / "Application" / executable
            if candidate.is_file():
                return candidate
    raise ValueError("找不到已安装的目标浏览器")


def browser_running(browser):
    executable = BROWSERS[browser][0]
    result = subprocess.run(
        ["tasklist", "/FI", f"IMAGENAME eq {executable}", "/FO", "CSV", "/NH"],
        check=True,
        timeout=10,
        capture_output=True,
    )
    prefix = f'"{executable.lower()}"'.encode("ascii")
    return any(line.lower().startswith(prefix) for line in result.stdout.splitlines())


def pack(contents):
    return {
        "bytes": base64.b64encode(contents).decode("ascii"),
        "sha256": hashlib.sha256(contents).hexdigest(),
    }


def unpack(record):
    contents = base64.b64decode(record["bytes"], validate=True)
    if hashlib.sha256(contents).hexdigest() != record["sha256"]:
        raise ValueError("批次里的收藏夹快照摘要不符")
    return contents


def bookmark_tree(contents):
    document = json.loads(contents)
    if not isinstance(document, dict):
        raise ValueError("收藏夹文件的结构不受支持")
    # 开着账号同步的配置带有 sync_metadata。隔离浏览器写回时会丢掉它，真正的配置随后会被
    # 浏览器当成一份从没同步过的数据重新合并，所以这种配置不在这里处理。
    if document.get("sync_metadata"):
        raise ValueError(
            "收藏夹带有账号同步元数据，不能用隔离浏览器准备：请改用原地整理，或先关闭书签同步"
        )
    roots = document.get("roots")
    if not isinstance(roots, dict) or not all(
        isinstance(node, dict) for node in roots.values()
    ):
        raise ValueError("收藏夹文件的 roots 结构不受支持")
    result = {}

    def visit(node, parent):
        # 调用方保证 node 是字典：根节点在上面校验过，子节点在递归之前校验。
        identifier = node["id"]
        if identifier in result:
            raise ValueError("收藏夹的节点标识不唯一")
        children = node.get("children", [])
        # 先确认每个子节点都是字典再往下走：否则取 id 时抛出的是原始的 TypeError，报不出原因。
        if not isinstance(children, list) or not all(
            isinstance(child, dict) for child in children
        ):
            raise ValueError("收藏夹的节点结构不受支持")
        result[identifier] = {
            "parent": parent,
            "title": node["name"],
            "url": node.get("url"),
            "guid": node.get("guid"),
            "children": [child["id"] for child in children],
        }
        for child in children:
            visit(child, identifier)

    for root in roots.values():
        visit(root, None)
    return result


def without_root_titles(tree):
    # 根目录的名字由浏览器按界面语言生成，隔离浏览器写出的名字可以与真正的浏览器不同，
    # 所以根名差异既不算预览范围外的变化，也不用它判断方案有没有带来变化。
    # 方案确有改动时写回的是隔离浏览器生成的文件，根名以它写出的为准。
    return {
        identifier: {**node, "title": None} if node["parent"] is None else node
        for identifier, node in tree.items()
    }


def confirm_result(original, candidate, plan):
    expected = bookmark_tree(original)
    actual = bookmark_tree(candidate)
    aliases = {}
    for change in plan.get("renames", []):
        expected[change["id"]]["title"] = change["title"]
    for folder in plan.get("folders", []):
        candidates = [
            identifier
            for identifier, node in actual.items()
            if identifier not in expected
            and node["parent"] == folder["parent"]
            and node["title"] == folder["title"]
            and node["url"] is None
        ]
        if len(candidates) != 1:
            raise ValueError("无法核对新建的收藏夹目录")
        identifier = candidates[0]
        aliases[folder["key"]] = identifier
        expected[identifier] = {
            "parent": folder["parent"],
            "title": folder["title"],
            "url": None,
            "guid": actual[identifier]["guid"],
            "children": [],
        }
        expected[folder["parent"]]["children"].append(identifier)
    for move in plan.get("moves", []):
        node = expected[move["id"]]
        target = aliases.get(move["parent"], move["parent"])
        if node["parent"] != target:
            expected[node["parent"]]["children"].remove(move["id"])
            expected[target]["children"].append(move["id"])
            node["parent"] = target
    if without_root_titles(expected) != without_root_titles(actual):
        raise ValueError("结果包含预览范围外的书签、目录或顺序变化")


def prepare_candidate(browser, original, plan):
    from playwright.sync_api import Error, sync_playwright

    executable = browser_executable(browser)
    url = BROWSERS[browser][2]
    source = ADAPTER.read_text(encoding="utf-8")
    with tempfile.TemporaryDirectory(prefix="workspace-bookmarks-") as temporary:
        profile = Path(temporary)
        source_file = profile / "Default" / "Bookmarks"
        source_file.parent.mkdir()
        source_file.write_bytes(original)
        with sync_playwright() as playwright:
            try:
                context = playwright.chromium.launch_persistent_context(
                    str(profile),
                    executable_path=str(executable),
                    headless=True,
                    timeout=15000,
                    args=["--disable-background-networking"],
                )
                try:
                    tab = context.pages[0]
                    tab.goto(url, timeout=10000)
                    snapshot = tab.evaluate(source, {"action": "inspect"})
                    result = tab.evaluate(
                        source,
                        {
                            **{
                                key: plan.get(key, [])
                                for key in ("renames", "folders", "moves")
                            },
                            "action": "apply",
                            "snapshot": snapshot,
                        },
                    )
                    if "error" in result:
                        # 保留原生整理返回的原因：只说「失败」，调用方无从判断该改方案还是重试。
                        raise ValueError(f"隔离配置中的原生整理失败：{result['error']}")
                finally:
                    context.close()
            except Error as error:
                # Playwright 的错误文本里有管理页抛出的原因，例如同名冲突；把它带出来。
                raise ValueError(
                    f"隔离浏览器启动或原生书签操作失败：{error}"
                ) from error
        candidate = source_file.read_bytes()
    confirm_result(original, candidate, plan)
    if without_root_titles(bookmark_tree(original)) == without_root_titles(
        bookmark_tree(candidate)
    ):
        # 方案没有带来任何变化时交回原文件，不让隔离浏览器的写法（如根名）覆盖真实配置。
        return original
    return candidate


def atomic_write(target, expected, updated, browser):
    with tempfile.NamedTemporaryFile(
        dir=target.parent, prefix="Bookmarks.organizer-", delete=False
    ) as output:
        temporary = Path(output.name)
    try:
        with temporary.open("wb") as output:
            output.write(updated)
            output.flush()
            os.fsync(output.fileno())
        for item in (target.parent.parent, target.parent, target):
            metadata(item)
        if browser_running(browser) or target.read_bytes() != expected:
            raise ValueError("浏览器已启动或收藏夹已变化，停止写入")
        shutil.copymode(target, temporary)
        os.replace(temporary, target)
        if target.read_bytes() != updated:
            raise ValueError("写入后的收藏夹读回不符")
    finally:
        temporary.unlink(missing_ok=True)


def apply_or_undo(batch_path, batch, target, action):
    if batch["status"] not in {"prepared", "applying", "applied", "undoing", "undone"}:
        raise ValueError("批次尚未完成准备")
    browser = batch["browser"]
    original = unpack(batch["original"])
    candidate = unpack(batch["candidate"])
    confirm_result(original, candidate, batch["plan"])
    if action == "apply":
        if batch["status"] in {"undoing", "undone"}:
            raise ValueError("已撤销或正在撤销的批次请重新预览")
        before, after, pending, done = original, candidate, "applying", "applied"
    else:
        if batch["status"] == "prepared":
            raise ValueError("此批次尚未应用")
        before, after, pending, done = candidate, original, "undoing", "undone"
    if browser_running(browser):
        raise ValueError("请正常退出该浏览器及其后台进程，再运行脚本")
    current = target.read_bytes()
    if current != after:
        if current != before:
            raise ValueError("当前收藏夹与批次快照不一致，保留现有文件")
        batch["status"] = pending
        persist(batch_path, batch)
        atomic_write(target, before, after, browser)
    batch["status"] = done
    persist(batch_path, batch)
    return {"状态": done, "浏览器": browser, "配置": batch["profile"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    snapshot = actions.add_parser("snapshot", help="生成原始备份和书签清单")
    snapshot.add_argument("browser", choices=BROWSERS)
    snapshot.add_argument("profile")
    snapshot.add_argument("batch", type=Path)
    for action in ("prepare", "apply", "undo"):
        step = actions.add_parser(action)
        step.add_argument("batch", type=Path)
        if action == "prepare":
            step.add_argument("plan", type=Path)
    args = parser.parse_args()
    try:
        if os.name != "nt":
            raise ValueError("只支持 Windows 的 Chrome 和 Edge 本地配置")
        metadata(args.batch)
        batch_path = args.batch.resolve()
        if args.action == "snapshot":
            target = profile_bookmarks(args.browser, args.profile)
            if target.parent.parent.resolve() in batch_path.parents:
                raise ValueError("批次记录请保存在浏览器配置目录之外")
        with lock_batch(batch_path):
            if args.action == "snapshot":
                original = target.read_bytes()
                tree = bookmark_tree(original)
                backup = pack(original)
                batch = {
                    "version": 1,
                    "browser": args.browser,
                    "profile": args.profile,
                    "original": backup,
                    "status": "snapshot",
                }
                with batch_path.open("x", encoding="utf-8") as record:
                    json.dump(batch, record, ensure_ascii=False)
                output = {
                    "source_sha256": backup["sha256"],
                    "items": {
                        key: {
                            "parent": value["parent"],
                            "title": value["title"],
                            "类型": "书签" if value["url"] is not None else "目录",
                        }
                        for key, value in tree.items()
                    },
                }
            else:
                batch = json.loads(batch_path.read_text(encoding="utf-8"))
                if batch["version"] != 1:
                    raise ValueError("批次记录版本不受支持")
                target = profile_bookmarks(batch["browser"], batch["profile"])
                if target.parent.parent.resolve() in batch_path.parents:
                    raise ValueError("批次记录请保存在浏览器配置目录之外")
                if args.action == "prepare":
                    if batch["status"] not in {"snapshot", "prepared"}:
                        raise ValueError("此批次已执行，请创建新预览")
                    plan = json.loads(args.plan.read_text(encoding="utf-8-sig"))
                    original = unpack(batch["original"])
                    if (
                        not isinstance(plan, dict)
                        or plan.get("source_sha256") != batch["original"]["sha256"]
                    ):
                        raise ValueError("方案的源摘要与预览不符")
                    if target.read_bytes() != original:
                        raise ValueError("收藏夹在预览后发生变化，请重新预览")
                    plan = {
                        key: plan.get(key, [])
                        for key in ("renames", "folders", "moves")
                    }
                    if any(not isinstance(value, list) for value in plan.values()):
                        raise ValueError("改名、新建和移动操作必须是列表")
                    candidate = prepare_candidate(batch["browser"], original, plan)
                    batch.update(
                        candidate=pack(candidate), plan=plan, status="prepared"
                    )
                    persist(batch_path, batch)
                    output = {
                        "状态": "prepared",
                        "改名": len(plan.get("renames", [])),
                        "新建": len(plan.get("folders", [])),
                        "移动": len(plan.get("moves", [])),
                    }
                else:
                    output = apply_or_undo(batch_path, batch, target, args.action)
        print(json.dumps({**output, "批次": str(batch_path)}, ensure_ascii=False))
    except (
        ImportError,
        OSError,
        ValueError,
        KeyError,
        TypeError,
        RecursionError,
        subprocess.SubprocessError,
    ) as error:
        parser.exit(1, f"收藏夹批次失败：{error}\n")


if __name__ == "__main__":
    # 标准输出与错误输出都要按 UTF-8 写：失败原因走 stderr，里面有中文。
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    main()
