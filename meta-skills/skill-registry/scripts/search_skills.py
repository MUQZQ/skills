"""检索注册表候选。模型仅参与候选排序，最终选择由领域路由负责。"""

import argparse
import http.client
import json
import logging
import math
import os
import sqlite3
from itertools import zip_longest
from pathlib import Path
import sys
from urllib.parse import urlsplit

INDEX_SCRIPTS = Path(__file__).resolve().parents[2] / "skill-indexer/scripts"
PORTABLE_DB = Path(__file__).resolve().parents[3] / "indexes/skills.db"
sys.path.insert(0, str(INDEX_SCRIPTS))
try:
    from skill_metadata import candidates, terms
finally:
    sys.path.pop(0)

POOL_SIZE = 16
TIMEOUT = 6
MAX_BYTES = 2_000_000


def request_model(endpoint, payload):
    base = urlsplit(os.environ["CCS_BASE_URL"])
    if (
        base.scheme != "https"
        or not base.hostname
        or base.username is not None
        or base.query
        or base.fragment
    ):
        raise ValueError("网关需要 HTTPS 地址")
    conn = http.client.HTTPSConnection(base.hostname, base.port, timeout=TIMEOUT)
    try:
        headers = {
            "Authorization": "Bearer " + os.environ["CCS_API_KEY"],
            "Content-Type": "application/json",
        }
        conn.request(
            "POST",
            base.path.rstrip("/") + "/" + endpoint,
            json.dumps(payload).encode(),
            headers,
        )
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError(f"HTTP {response.status}")
        return json.loads(response.read(MAX_BYTES))
    finally:
        conn.close()


def indexed(rows, count, field):
    if not isinstance(rows, list) or len(rows) != count:
        raise ValueError("结果数量不匹配")
    values = {}
    for row in rows:
        index = row["index"]
        if type(index) is not int or not 0 <= index < count or index in values:
            raise ValueError("无效结果序号")
        values[index] = row[field]
    return [values[i] for i in range(count)]


def unit_vector(vector):
    if not isinstance(vector, list) or not all(math.isfinite(v) for v in vector):
        raise ValueError("向量格式错误")
    norm = math.hypot(*vector)
    if not norm or not math.isfinite(norm):
        raise ValueError("向量长度无效")
    return [value / norm for value in vector]


def model_order(endpoint, model, query, pool):
    docs = [text for _, text in pool]
    if endpoint == "embeddings":
        result = request_model(endpoint, {"model": model, "input": [query, *docs]})
        vectors = indexed(result["data"], len(docs) + 1, "embedding")
        target = unit_vector(vectors[0])
        scores = [math.sumprod(target, unit_vector(v)) for v in vectors[1:]]
    else:
        result = request_model(
            endpoint,
            {"model": model, "query": query, "documents": docs, "top_n": len(docs)},
        )
        scores = indexed(result["results"], len(docs), "relevance_score")
        if not all(math.isfinite(s) for s in scores):
            raise ValueError("重排分数无效")
    return [
        pool[i] for i in sorted(range(len(pool)), key=scores.__getitem__, reverse=True)
    ]


def search(query, offline=False, db=None):
    entries = list(candidates())
    for path, _ in entries:
        if query.lower() in (path, path.split("/")[-1]):
            return {"stages": ["exact"], "candidates": [path]}
    tokens = terms(query)

    def relevance(entry):
        text = entry[1].lower()
        return (query.lower() in text, len(tokens & terms(text)))

    matches = sorted(
        (item for item in entries if any(relevance(item))), key=relevance, reverse=True
    )
    # 缺少词面匹配时让模型从领域入口判断，避免任意截取前几个叶子。
    domains = [item for item in entries if "/" not in item[0]]
    pool = matches[:POOL_SIZE]
    pool.extend(item for item in domains if item not in pool)
    pool = pool[:POOL_SIZE]
    stages = ["local"]
    online = not offline and os.getenv("CCS_BASE_URL") and os.getenv("CCS_API_KEY")
    cache = Path.home() / ".cc-switch/cache/skills.db"
    sources = (
        (cache, PORTABLE_DB)
        if online and os.getenv("CCS_EMBEDDING_MODEL")
        else (PORTABLE_DB, cache)
    )
    embedding_attempted = False
    sys.path.insert(0, str(INDEX_SCRIPTS))
    try:
        from skill_index import lookup_with_attempt
    finally:
        sys.path.pop(0)
    documents = dict(entries)
    for source in (db,) if db is not None else sources:
        try:
            if not source.is_file():
                continue
            paths, used, embedding_attempted = lookup_with_attempt(
                source, query, documents, bool(online)
            )
        except (sqlite3.Error, OSError, ValueError) as error:
            logging.warning("跳过不可用索引（%s）", type(error).__name__)
        else:
            if used:
                stages.extend(used)
                # 注册信息可能比索引新，优先保留完整短语命中的叶子，再交错合并两路结果。
                strong = [
                    p
                    for p, text in matches
                    if "/" in p and query.lower() in text.lower()
                ]
                pairs = zip_longest(
                    paths[:POOL_SIZE], [p for p, _ in matches[:POOL_SIZE]]
                )
                ordered = dict.fromkeys(
                    [*strong[:3], *(p for pair in pairs for p in pair)]
                )
                pool = [(p, documents[p]) for p in ordered if p in documents][
                    :POOL_SIZE
                ]
            break
    for endpoint, variable in [
        ("embeddings", "CCS_EMBEDDING_MODEL"),
        ("rerank", "CCS_RERANKER_MODEL"),
    ]:
        model = os.getenv(variable)
        if not pool or not online or not model:
            continue
        if endpoint == "embeddings" and embedding_attempted:
            continue
        try:
            pool = model_order(endpoint, model, query, pool)
        except (
            OSError,
            http.client.HTTPException,
            ValueError,
            KeyError,
            TypeError,
            OverflowError,
            RecursionError,
        ) as error:
            logging.warning(
                "%s 不可用（%s），沿用已有排序", endpoint, type(error).__name__
            )
            continue
        stages.append(endpoint)
        if endpoint == "embeddings":
            pool = pool[:8]
    if stages == ["local"]:
        pool = [item for item in pool if any(relevance(item))]
    return {"stages": stages, "candidates": [path for path, _ in pool[:5]]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("query", help="检索短语或 Skill 名称")
    parser.add_argument(
        "--offline",
        action="store_true",
        help="仅使用本地注册信息、全文索引及预计算关联",
    )
    parser.add_argument("--db", type=Path, help="读取指定的便携索引")
    args = parser.parse_args()
    query = args.query.strip()
    if not 1 <= len(query) <= 512:
        parser.error("请输入 1 到 512 个字符")
    sys.stdout.write(json.dumps(search(query, args.offline, args.db)) + "\n")
