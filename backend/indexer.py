from __future__ import annotations

import re
from collections import defaultdict
from pathlib import Path

from backend.loader import collect_files

IMPORT_RE = re.compile(
    r"^\s*(?:import\s+[\w.*]+|from\s+[\w.]+\s+import\s+[\w*, ]+|import\s+.*?\s+from\s+['\"][^'\"]+['\"])",
    re.MULTILINE,
)
SYMBOL_RE = re.compile(
    r"^\s*(?:public\s+)?(?:class|interface|record|enum|def|async\s+def|function|export\s+(?:async\s+)?function)\s+([A-Za-z0-9_]+)",
    re.MULTILINE,
)
ROUTE_RE = re.compile(
    r"@(?:GetMapping|PostMapping|PutMapping|DeleteMapping|PatchMapping|RequestMapping|app\.(?:get|post|put|delete))\([^)]*\)"
)


def build_structural_index(root: Path, scope: str = "") -> dict:
    files = collect_files(root, scope=scope)
    groups: dict[str, list[str]] = defaultdict(list)

    for rel in files:
        parts = rel.split("/")
        top = parts[0] if len(parts) > 1 else "root"
        groups[top].append(rel)

    modules = []
    for name, member_files in sorted(groups.items(), key=lambda kv: (-len(kv[1]), kv[0])):
        modules.append(
            {
                "id": f"mod:{name}",
                "label": name,
                "kind": "module",
                "file_count": len(member_files),
                "files": member_files[:40],
            }
        )

    symbols_by_file: dict[str, list[str]] = {}
    routes_found: list[dict] = []
    for rel in files[:80]:
        fp = root / rel
        try:
            text = fp.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        syms = SYMBOL_RE.findall(text)
        if syms:
            symbols_by_file[rel] = syms[:15]
        for idx, line in enumerate(text.splitlines(), start=1):
            if ROUTE_RE.search(line):
                routes_found.append({"file": rel, "line": idx, "signature": line.strip()[:140]})

    return {
        "repo_name": root.name,
        "scope": scope or ".",
        "total_files": len(files),
        "modules": modules[:25],
        "files_sample": files[:120],
        "symbols_by_file": dict(list(symbols_by_file.items())[:35]),
        "routes": routes_found[:30],
    }
