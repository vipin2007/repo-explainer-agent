from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

from explainer.models import DiscoveredFile, FileLayer

IGNORED_DIRS: frozenset[str] = frozenset(
    {".git", ".venv", "venv", "node_modules", "__pycache__", "target", "build", "dist", ".gradle", ".idea", ".vscode", ".cache"}
)
GITHUB_RE = re.compile(r"^(?:https?://github\.com/)?([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?/?$")


def classify_file(rel_path: str) -> FileLayer:
    normalized = rel_path.replace("\\", "/").lower()
    if normalized.startswith("src/test/") or "/test/" in normalized or normalized.endswith("test.java"):
        return FileLayer.TEST
    if "controller" in normalized or "resource" in normalized:
        return FileLayer.CONTROLLER
    if "service" in normalized:
        return FileLayer.SERVICE
    if "repository" in normalized or "repo" in normalized or "dao" in normalized:
        return FileLayer.REPOSITORY
    if any(token in normalized for token in ("entity", "dto", "model", "request", "response")):
        return FileLayer.ENTITY_DTO
    if normalized.endswith((".yml", ".yaml", ".properties")) or "config" in normalized:
        return FileLayer.CONFIG
    return FileLayer.OTHER


def discover_local_files(repo_root: Path) -> list[DiscoveredFile]:
    if not repo_root.exists() or not repo_root.is_dir():
        raise FileNotFoundError(f"Repository path does not exist or is not a directory: {repo_root}")

    discovered: list[DiscoveredFile] = []
    for root, dirs, files in os.walk(repo_root):
        dirs[:] = sorted(d for d in dirs if d not in IGNORED_DIRS)
        root_path = Path(root)
        for filename in sorted(files):
            full_path = root_path / filename
            rel_path = full_path.relative_to(repo_root).as_posix()
            discovered.append(
                DiscoveredFile(
                    relative_path=rel_path,
                    layer=classify_file(rel_path),
                    size_bytes=full_path.stat().st_size,
                )
            )
    return discovered


def clone_github_repo(
    repo_spec: str,
    *,
    github_token: str | None = None,
    ref: str | None = None,
    dest_parent: Path | None = None,
) -> Path:
    match = GITHUB_RE.match(repo_spec.strip())
    if not match:
        raise ValueError(f"Invalid GitHub repository specifier: {repo_spec}")

    owner, repo = match.group(1), match.group(2)
    parent = dest_parent or Path(tempfile.mkdtemp(prefix="repo_explainer_"))
    target_dir = parent / repo
    clone_url = f"https://github.com/{owner}/{repo}.git"

    cmd = ["git", "clone", "--depth", "1"]
    if ref:
        cmd.extend(["--branch", ref])
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
    if github_token:
        cmd.extend(["-c", f"http.extraHeader=AUTHORIZATION: bearer {github_token}"])
    cmd.extend([clone_url, str(target_dir)])

    result = subprocess.run(cmd, env=env, capture_output=True, text=True, check=False, timeout=120)
    if result.returncode != 0:
        shutil.rmtree(target_dir, ignore_errors=True)
        raise RuntimeError(f"GitHub clone failed for {owner}/{repo}: {result.stderr.strip()}")
    return target_dir
