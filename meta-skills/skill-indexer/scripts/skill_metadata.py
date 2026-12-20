"""索引与查询共用的检索文本。仅提取声明的发现信息。"""

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "meta-skills/skill-registry/scripts"))
try:
    from registry_view import REGISTRY_NAME, load_registry
finally:
    sys.path.pop(0)


def description(path):
    """只读本仓 frontmatter 的单行及缩进块描述，忽略执行正文。"""
    with path.open(encoding="utf-8-sig") as source:
        if next(source, "").strip() != "---":
            return ""
        for line in source:
            if line.strip() == "---":
                break
            if not line.startswith("description:"):
                continue
            value = line.partition(":")[2].strip()
            if value.rstrip("+-") not in ("", ">", "|"):
                return value.strip("\"'")
            parts = []
            for part in source:
                if part.strip() and not part[0].isspace():
                    break
                parts.append(part.strip())
            return " ".join(parts)
    return ""


def _route_discovery_terms(source):
    """读取域映射声明的发现词，不把专业路由规则当成检索指令。"""
    text = source.read_text(encoding="utf-8")
    if text.lstrip().startswith("{"):
        return {
            name: item.get("intent", [])
            for name, item in json.loads(text)["routes"].items()
        }

    # 只识别 primary_skill/keywords 的轻量行式结构；复杂 YAML 仍由领域入口解释。
    terms_by_skill = {}
    primary = None
    for line in text.splitlines():
        match = re.fullmatch(r"    primary_skill: (.+)", line)
        if match:
            primary = match.group(1).strip().strip("'\"")
            terms_by_skill.setdefault(primary, [])
        elif primary:
            match = re.fullmatch(r"    keywords: \[(.*)\]", line)
            if match:
                terms_by_skill[primary].extend(
                    part.strip().strip("'\"")
                    for part in match.group(1).split(",")
                    if part.strip()
                )
            elif line.strip() and not line.startswith("    "):
                primary = None
    return terms_by_skill


def candidates():
    for domain, config in load_registry(ROOT / REGISTRY_NAME)["domains"].items():
        yield (
            domain,
            " ".join([domain, config["display_name"], *config.get("intents", [])]),
        )
        discovery_terms = _route_discovery_terms(ROOT / config["routing_source"])
        for name, item in config["skills"].items():
            path = f"{domain}/{name}"
            words = [
                name,
                *item.get("aliases", []),
                *discovery_terms.get(name, []),
                description(ROOT / path / "SKILL.md"),
            ]
            yield path, " ".join(words).strip()


def terms(text):
    words = re.findall(r"[a-z0-9]+|[\u3400-\u9fff]+", text.lower())
    result = set(words)
    for word in words:
        if not word.isascii():
            result.update(word[i : i + 2] for i in range(len(word) - 1))
    return result
