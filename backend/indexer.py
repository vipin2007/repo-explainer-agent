from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any

from backend.loader import RepoFile


@dataclass
class ComponentSummary:
    name: str
    kind: str
    summary: str
    files: list[str] = field(default_factory=list)


@dataclass
class RepoIndex:
    repo: str
    source: str
    files: list[RepoFile] = field(default_factory=list)
    components: list[ComponentSummary] = field(default_factory=list)
    files_by_path: dict[str, RepoFile] = field(default_factory=dict)


def _classify_file(path: str) -> str:
    low = path.lower()
    if low.endswith(".java"):
        if "controller" in low:
            return "controller"
        if "service" in low:
            return "service"
        if "repo" in low or "repository" in low:
            return "repository"
        if "entity" in low or "dto" in low or "model" in low:
            return "entity-dto"
        return "java-module"
    if low.endswith((".py", ".ts", ".tsx", ".js", ".jsx")):
        if "test" in low:
            return "tests"
        if "route" in low or "api" in low or "app" in low:
            return "api"
        return "code"
    if low.endswith(("pom.xml", "build.gradle", "pyproject.toml", "package.json")):
        return "build-config"
    if low.endswith((".md", ".yml", ".yaml", ".properties", ".json")):
        return "config-docs"
    return "other"


def build_repo_index(
    repo: str,
    files: list[RepoFile],
    source: str = "github",
) -> RepoIndex:
    grouped: dict[str, list[str]] = defaultdict(list)
    files_by_path: dict[str, RepoFile] = {}

    for f in files:
        files_by_path[f.path] = f
        kind = _classify_file(f.path)
        grouped[kind].append(f.path)

    components: list[ComponentSummary] = []
    for kind, paths in sorted(grouped.items()):
        components.append(
            ComponentSummary(
                name=kind,
                kind=kind,
                summary=f"{len(paths)} file(s) classified as {kind}",
                files=sorted(paths),
            )
        )

    return RepoIndex(
        repo=repo,
        source=source,
        files=list(files),
        components=components,
        files_by_path=files_by_path,
    )


def index_repository(repo: str, files: list[RepoFile]) -> dict[str, Any]:
    repo_index = build_repo_index(repo, files)
    return {
        "repo": repo_index.repo,
        "file_count": len(repo_index.files),
        "components": [
            {
                "name": c.name,
                "kind": c.kind,
                "summary": c.summary,
                "files": c.files,
            }
            for c in repo_index.components
        ],
    }
