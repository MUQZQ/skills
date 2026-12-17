"""维护可移植的 Skill 词面与向量索引。"""

import argparse
from contextlib import closing
import hashlib
import heapq
import http.client
import json
import logging
import math
import os
from pathlib import Path
import sqlite3
import struct
import sys
import tempfile

from skill_metadata import candidates, terms

DEFAULT_DB = Path.home() / ".cc-switch/cache/skills.db"
REGISTRY = Path(__file__).resolve().parents[2] / "skill-registry/scripts"
BATCH_SIZE = 16
NEIGHBORS = 4
SCHEMA_VERSION = 1
MODEL_ERRORS = (
    OSError,
    http.client.HTTPException,
    ValueError,
    KeyError,
    TypeError,
    OverflowError,
    RecursionError,
)


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def identity():
    gateway = os.getenv("CCS_BASE_URL", "").rstrip("/")
    model = os.getenv("CCS_EMBEDDING_MODEL", "")
    return (digest(gateway) if gateway else "", digest(model) if model else "")


def compatible(saved, configured):
    return all(
        not current or current == stored for stored, current in zip(saved, configured)
    )


def encode(texts, dimensions):
    # 查询脚本也会导入索引模块，延迟加载以共用网关协议。
    sys.path.insert(0, str(REGISTRY))
    try:
        from search_skills import indexed, request_model, unit_vector
    finally:
        sys.path.pop(0)
    result = request_model(
        "embeddings", {"input": texts, "model": os.environ["CCS_EMBEDDING_MODEL"]}
    )
    rows = indexed(result["data"], len(texts), "embedding")
    vectors = [unit_vector(row) for row in rows]
    if any(len(row) != (dimensions or len(vectors[0])) for row in vectors):
        raise ValueError("向量维度不一致")
    return vectors


def unpack(blob, dimensions):
    if not isinstance(blob, bytes) or len(blob) != 4 * dimensions or not dimensions:
        raise ValueError("索引向量维度异常")
    vector = struct.unpack(f"<{dimensions}f", blob)
    if not math.isclose(math.hypot(*vector), 1, abs_tol=1e-5):
        raise ValueError("索引向量未归一化")
    return vector


def neighbors(vectors):
    """全库余弦近邻。批量计算限制峰值内存，纯标准库保留相同排序规则。"""
    paths = list(vectors)
    np = None
    if len(paths) >= 128:
        try:
            import numpy as np
        except ImportError:
            logging.info("使用标准库计算近邻")
    if np is None:
        for path, vector in vectors.items():
            scores = (
                (math.sumprod(vector, other), key)
                for key, other in vectors.items()
                if path != key
            )
            for score, key in heapq.nlargest(NEIGHBORS, scores):
                if score > 0:
                    yield path, key, score
        return
    matrix = np.asarray(list(vectors.values()), dtype=np.float64)
    for start in range(0, len(paths), 256):
        batch = matrix[start : start + 256] @ matrix.T
        for i, scores in enumerate(batch, start):
            scores[i] = -1
            for j in scores.argsort(kind="stable")[::-1][:NEIGHBORS]:
                if scores[j] > 0:
                    yield paths[i], paths[j], float(scores[j])


def initialize(conn):
    conn.execute("CREATE TABLE info(gateway TEXT, model TEXT, dimensions INTEGER)")
    conn.execute("INSERT INTO info VALUES ('', '', 0)")
    conn.execute(
        "CREATE TABLE docs(id INTEGER PRIMARY KEY, path TEXT UNIQUE, hash TEXT, vector BLOB)"
    )
    conn.execute("CREATE VIRTUAL TABLE words USING fts5(tokens)")
    conn.execute(
        "CREATE TABLE related(source TEXT, target TEXT, score REAL, PRIMARY KEY(source,target))"
    )
    conn.execute(f"PRAGMA user_version={SCHEMA_VERSION}")


def metadata(conn):
    if conn.execute("PRAGMA user_version").fetchone()[0] != SCHEMA_VERSION:
        raise ValueError("索引格式不匹配")
    row = conn.execute("SELECT gateway, model, dimensions FROM info").fetchone()
    if row is None or type(row[2]) is not int or row[2] < 0:
        raise ValueError("索引元数据无效")
    return row[:2], row[2]


def readonly(db):
    return sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True)


def tokens(text):
    return " ".join(sorted(terms(text)))


def sync_docs(conn, entries, rebuild):
    existing = {
        path: (rowid, value)
        for rowid, path, value in conn.execute("SELECT rowid,path,hash FROM docs")
    }
    retained = set()
    for path, (rowid, value) in existing.items():
        if not rebuild and path in entries and digest(entries[path]) == value:
            retained.add(path)
            continue
        conn.execute("DELETE FROM words WHERE rowid=?", (rowid,))
        conn.execute("DELETE FROM docs WHERE rowid=?", (rowid,))
    for path, text in entries.items():
        if path in retained:
            continue
        cursor = conn.execute(
            "INSERT INTO docs(path,hash) VALUES (?,?)", (path, digest(text))
        )
        conn.execute(
            "INSERT INTO words(rowid,tokens) VALUES (?,?)",
            (cursor.lastrowid, tokens(text)),
        )
    return len(entries) - len(retained), len(existing.keys() - entries.keys())


def update(db, entries, online, rebuild=False):
    db.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        if not conn.execute("SELECT 1 FROM sqlite_schema LIMIT 1").fetchone():
            initialize(conn)
        saved, dimensions = metadata(conn)
        changed, deleted = sync_docs(conn, entries, rebuild)
        configured = identity()
        can_encode = bool(online and all(configured) and os.getenv("CCS_API_KEY"))
        reset = rebuild or (
            can_encode and dimensions > 0 and not compatible(saved, configured)
        )
        replacing_vectors = reset and dimensions > 0
        if replacing_vectors and not can_encode:
            raise ValueError("已有向量库不能离线重建，请使用 update 或指定新库")
        if reset:
            conn.execute("UPDATE docs SET vector=NULL")
            saved, dimensions = ("", ""), 0
        pending = [
            row[0]
            for row in conn.execute(
                "SELECT path FROM docs WHERE vector IS NULL ORDER BY path"
            )
        ]
        encoded = 0
        failed = False
        if can_encode:
            for start in range(0, len(pending), BATCH_SIZE):
                batch = pending[start : start + BATCH_SIZE]
                try:
                    vectors = encode([entries[path] for path in batch], dimensions)
                except MODEL_ERRORS as error:
                    if replacing_vectors:
                        logging.warning("重建向量失败，保留原索引")
                        raise ValueError("无法替换原向量库") from error
                    logging.warning(
                        "向量批次失败（%s），下次更新续跑", type(error).__name__
                    )
                    failed = True
                    break
                saved, dimensions = configured, len(vectors[0])
                conn.executemany(
                    "UPDATE docs SET vector=? WHERE path=?",
                    [
                        (struct.pack(f"<{dimensions}f", *v), path)
                        for v, path in zip(vectors, batch)
                    ],
                )
                encoded += len(batch)
        if changed or deleted or reset or encoded:
            conn.execute(
                "UPDATE info SET gateway=?, model=?, dimensions=?", (*saved, dimensions)
            )
            conn.execute("DELETE FROM related")
            vectors = {
                path: unpack(blob, dimensions)
                for path, blob in conn.execute(
                    "SELECT path,vector FROM docs WHERE vector IS NOT NULL ORDER BY path"
                )
            }
            conn.executemany("INSERT INTO related VALUES (?,?,?)", neighbors(vectors))
        return dict(
            total=len(entries),
            vectors=len(entries) - len(pending) + encoded,
            changed=changed,
            deleted=deleted,
            encoded=encoded,
            pending=len(pending) - encoded,
            failed=failed,
        )


def lookup(
    db: Path, query: str, entries: dict[str, str], online: bool
) -> tuple[list[str], list[str]]:
    paths, stages, _ = lookup_with_attempt(db, query, entries, online)
    return paths, stages


def lookup_with_attempt(
    db: Path, query: str, entries: dict[str, str], online: bool
) -> tuple[list[str], list[str], bool]:
    """同时返回是否尝试过查询编码，防止超时后携带候选正文重试。"""
    configured = identity()
    with closing(readonly(db)) as conn:
        conn.execute("BEGIN")
        saved, dimensions = metadata(conn)
        valid = {
            path
            for path, value in conn.execute("SELECT path,hash FROM docs")
            if path in entries and digest(entries[path]) == value
        }
        expression = " OR ".join(f'"{word}"' for word in sorted(terms(query)))
        matches = []
        if expression:
            matches = [
                path
                for (path,) in conn.execute(
                    "SELECT path FROM words JOIN docs ON docs.rowid=words.rowid "
                    "WHERE words MATCH ? ORDER BY rank, path",
                    (expression,),
                )
                if path in valid
            ]
        stages = ["fts"] if matches else []
        if not dimensions or not compatible(saved, configured):
            return matches, stages, False
        expanded = []
        for source in matches[:3]:
            for (path,) in conn.execute(
                "SELECT target FROM related WHERE source=? ORDER BY score DESC, target",
                (source,),
            ):
                if path in valid and path not in matches and path not in expanded:
                    expanded.append(path)
        if expanded:
            stages.append("related")
        if not online or not all(configured) or not os.getenv("CCS_API_KEY"):
            return matches + expanded, stages, False
        vectors = {
            path: unpack(blob, dimensions)
            for path, blob in conn.execute(
                "SELECT path,vector FROM docs WHERE vector IS NOT NULL ORDER BY path"
            )
            if path in valid
        }
    if not vectors:
        return matches + expanded, stages, False
    try:
        target = encode([query], dimensions)[0]
    except MODEL_ERRORS as error:
        logging.warning("查询向量不可用（%s），沿用本地排序", type(error).__name__)
        return matches + expanded, stages, True
    semantic = sorted(
        vectors, key=lambda path: math.sumprod(target, vectors[path]), reverse=True
    )
    # 倒数排名融合避免词面分数与余弦相似度的量纲差异。
    scores = {}
    for ranking in (matches + expanded, semantic):
        for i, path in enumerate(ranking):
            scores[path] = scores.get(path, 0) + 1 / (10 + i)
    return sorted(scores, key=scores.get, reverse=True), stages + ["embeddings"], True


def status(conn, entries, check=False):
    saved, dimensions = metadata(conn)
    hashes = {path: digest(text) for path, text in entries.items()}
    current = dict(conn.execute("SELECT path,hash FROM docs"))
    count = conn.execute("SELECT count(vector) FROM docs").fetchone()[0]
    matches = compatible(saved, identity()) or not count
    if check:
        if conn.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("SQLite 完整性检查失败")
        stored = dict(
            conn.execute(
                "SELECT path,tokens FROM docs JOIN words ON docs.rowid=words.rowid"
            )
        )
        if stored != {path: tokens(text) for path, text in entries.items()}:
            raise ValueError("词面索引与当前元数据不一致")
        if count and not all(saved):
            raise ValueError("索引缺少模型标识")
        vectors = {
            path: unpack(blob, dimensions)
            for path, blob in conn.execute(
                "SELECT path,vector FROM docs WHERE vector IS NOT NULL ORDER BY path"
            )
        }
        edges = {
            (a, b): score
            for a, b, score in conn.execute("SELECT source,target,score FROM related")
        }
        for source, target, score in neighbors(vectors):
            actual = edges.pop((source, target), None)
            if not isinstance(actual, (float, int)) or not math.isclose(
                actual, score, abs_tol=1e-9
            ):
                raise ValueError("离线关联缺失或分数无效")
        if edges:
            raise ValueError("离线关联包含无效记录")
    return dict(
        total=len(current),
        vectors=count,
        dimensions=dimensions,
        pending=len(current) - count,
        stale=hashes != current,
        compatible=matches,
    )


def export(conn, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    # 在目标卷生成完整快照。Windows 的重命名已拒绝覆盖，其他平台用排他硬链接发布。
    with tempfile.TemporaryDirectory(dir=target.parent) as directory:
        snapshot = Path(directory) / "skills.db"
        # 重新创建全文索引，避免携带旧分词、空闲页和其他表。
        with closing(sqlite3.connect(snapshot)) as dest, dest:
            initialize(dest)
            saved, dimensions = metadata(conn)
            dest.execute(
                "UPDATE info SET gateway=?,model=?,dimensions=?", (*saved, dimensions)
            )
            dest.executemany(
                "INSERT INTO docs(id,path,hash,vector) VALUES(?,?,?,?)",
                conn.execute("SELECT rowid,path,hash,vector FROM docs"),
            )
            dest.executemany(
                "INSERT INTO words(rowid,tokens) VALUES(?,?)",
                conn.execute(
                    "SELECT d.rowid,w.tokens FROM docs d JOIN words w ON d.rowid=w.rowid"
                ),
            )
            dest.executemany(
                "INSERT INTO related VALUES(?,?,?)",
                conn.execute("SELECT source,target,score FROM related"),
            )
        if os.name == "nt":
            snapshot.rename(target)
        else:
            os.link(snapshot, target)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "command", choices=["update", "rebuild", "status", "check", "export"]
    )
    parser.add_argument("target", nargs="?", type=Path, help="导出到新文件")
    parser.add_argument("--db", type=Path, default=DEFAULT_DB, help="SQLite 索引文件")
    parser.add_argument("--offline", action="store_true", help="仅维护本地索引")
    args = parser.parse_intermixed_args()
    if (args.command == "export") != (args.target is not None):
        parser.error("仅 export 需要目标文件")
    try:
        entries = dict(candidates())
        if args.command in ("update", "rebuild"):
            result = update(
                args.db, entries, not args.offline, args.command == "rebuild"
            )
            failed = result["failed"]
        else:
            with closing(readonly(args.db)) as conn:
                conn.execute("BEGIN")
                result = status(conn, entries, args.command != "status")
                failed = args.command != "status" and (
                    result["stale"] or not result["compatible"]
                )
                if args.command == "export" and not failed:
                    export(conn, args.target)
        result["db"] = str(args.db.resolve())
        sys.stdout.write(json.dumps(result) + "\n")
        return int(failed)
    except (sqlite3.Error, OSError, ValueError, KeyError, TypeError) as error:
        logging.error("索引操作 %s 失败（%s）", args.command, type(error).__name__)
        return 1


if __name__ == "__main__":
    sys.exit(main())
