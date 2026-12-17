"""检索注册表候选。模型仅参与候选排序，最终选择由领域路由负责。"""

import argparse
import http.client
import json
import logging
import math
import os
import re
import sys
from urllib.parse import urlsplit

from registry_view import REGISTRY_NAME, ROOT, load_registry

POOL_SIZE = 16
TIMEOUT = 6
MAX_BYTES = 2_000_000


def candidates():
    for domain, config in load_registry(ROOT / REGISTRY_NAME)["domains"].items():
        yield (
            domain,
            " ".join([domain, config["display_name"], *config.get("intents", [])]),
        )
        routes = {}
        source = ROOT / config["routing_source"]
        if source.suffix == ".yaml":
            text = source.read_text(encoding="utf-8")
            if text.lstrip().startswith("{"):
                routes = json.loads(text)["routes"]
        for name, item in config["skills"].items():
            words = [
                name,
                *item.get("aliases", []),
                *routes.get(name, {}).get("intent", []),
            ]
            yield f"{domain}/{name}", " ".join(words)


def terms(text):
    words = re.findall(r"[a-z0-9]+|[\u3400-\u9fff]+", text.lower())
    result = set(words)
    for word in words:
        if not word.isascii():
            result.update(word[i : i + 2] for i in range(len(word) - 1))
    return result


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


def search(query, offline=False):
    entries = list(candidates())
    for path, _ in entries:
        if query.lower() in (path, path.split("/")[-1]):
            return {"stages": ["exact"], "candidates": [path]}
    tokens = terms(query)

    def relevance(entry):
        text = entry[1].lower()
        return (query.lower() in text, len(tokens & terms(text)))

    matches = [item for item in entries if any(relevance(item))]
    # 缺少词面匹配时让模型从领域入口判断，避免任意截取前几个叶子。
    domains = [item for item in entries if "/" not in item[0]]
    pool = sorted(matches, key=relevance, reverse=True)[:POOL_SIZE]
    pool.extend(item for item in domains if item not in pool)
    pool = pool[:POOL_SIZE]
    stages = ["local"]
    online = not offline and os.getenv("CCS_BASE_URL") and os.getenv("CCS_API_KEY")
    for endpoint, variable in [
        ("embeddings", "CCS_EMBEDDING_MODEL"),
        ("rerank", "CCS_RERANKER_MODEL"),
    ]:
        model = os.getenv(variable)
        if not online or not model:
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
        "--offline", action="store_true", help="仅使用本地注册表和意图映射"
    )
    args = parser.parse_args()
    query = args.query.strip()
    if not 1 <= len(query) <= 512:
        parser.error("请输入 1 到 512 个字符")
    sys.stdout.write(json.dumps(search(query, args.offline)) + "\n")
