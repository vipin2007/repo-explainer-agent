from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import quote

import requests

SKIP_DIRS = {
    ".git",
    "target",
    "node_modules",
    ".venv",
    "venv",
    "__pycache__",
    ".idea",
    ".vscode",
    "dist",
    "build",
}
ALLOWED_EXTS = {
    ".java",
    ".py",
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".xml",
    ".yml",
    ".yaml",
    ".properties",
    ".json",
    ".md",
    ".gradle",
    ".sql",
}


class RepoLoadError(Exception):
    """Raised when a local or GitHub repository cannot be loaded."""


@dataclass
class RepoFile:
    path: str
    content: str


def _parse_github_repo(repo_spec: str) -> tuple[str, str] | None:
    cleaned = repo_spec.strip().rstrip("/")
    if cleaned.startswith("https://github.com/"):
        cleaned = cleaned.removeprefix("https://github.com/")
    if cleaned.endswith(".git"):
        cleaned = cleaned[:-4]
    if "/" not in cleaned or cleaned.startswith(("http://", "https://")):
        return None
    parts = cleaned.split("/")
    if len(parts) < 2:
        return None
    return parts[0], parts[1]


def _load_local_repo(repo_path: Path, max_files: int = 120) -> list[RepoFile]:
    files: list[RepoFile] = []
    for root, dirs, filenames in os.walk(repo_path):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for name in sorted(filenames):
            fp = Path(root) / name
            if fp.suffix.lower() not in ALLOWED_EXTS:
                continue
            try:
                if fp.stat().st_size > 200_000:
                    continue
                text = fp.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            rel = fp.relative_to(repo_path).as_posix()
            files.append(RepoFile(path=rel, content=text))
            if len(files) >= max_files:
                return files
    return files


def _github_headers() -> dict[str, str]:
    headers = {"Accept": "application/vnd.github+json"}
    token = os.environ.get("GITHUB_TOKEN", "").strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def _load_github_repo(
    owner: str,
    repo: str,
    ref: str | None = None,
    max_files: int = 60,
) -> list[RepoFile]:
    headers = _github_headers()
    ref_param = f"?ref={quote(ref)}" if ref else ""
    repo_url = f"https://api.github.com/repos/{owner}/{repo}"

    try:
        meta_resp = requests.get(repo_url, headers=headers, timeout=15)
        if meta_resp.status_code != 200:
            raise RepoLoadError(f"GitHub repo lookup failed ({meta_resp.status_code}) for {owner}/{repo}")
        branch = ref or meta_resp.json().get("default_branch", "main")
        tree_url = f"{repo_url}/git/trees/{quote(branch)}?recursive=1"
        tree_resp = requests.get(tree_url, headers=headers, timeout=20)
        if tree_resp.status_code != 200:
            raise RepoLoadError(f"GitHub tree fetch failed ({tree_resp.status_code}) for {owner}/{repo}@{branch}")
        tree_items: list[dict[str, Any]] = tree_resp.json().get("tree", [])
    except RepoLoadError:
        raise
    except Exception as exc:
        raise RepoLoadError(f"Failed to query GitHub API for {owner}/{repo}: {exc}") from exc

    candidates: list[str] = []
    for item in tree_items:
        if item.get("type") != "blob":
            continue
        path = str(item.get("path", ""))
        parts = set(path.split("/"))
        if parts & SKIP_DIRS:
            continue
        ext = Path(path).suffix.lower()
        if ext in ALLOWED_EXTS:
            candidates.append(path)
        if len(candidates) >= max_files:
            break

    files: list[RepoFile] = []
    for path in candidates:
        raw_url = f"https://raw.githubusercontent.com/{owner}/{repo}/{quote(branch)}/{quote(path)}"
        try:
            r = requests.get(raw_url, headers=headers, timeout=12)
            if r.status_code == 200 and len(r.content) <= 200_000:
                files.append(RepoFile(path=path, content=r.text))
        except Exception:
            continue

    if not files:
        raise RepoLoadError(f"No readable source files found in {owner}/{repo}@{branch}{ref_param and ''}")
    return files


def load_repo_files(repo_spec: str, ref: str | None = None) -> list[RepoFile]:
    spec = repo_spec.strip()
    if not spec:
        raise RepoLoadError("Repository path or URL is empty.")

    local_path = Path(spec)
    if local_path.exists() and local_path.is_dir():
        return _load_local_repo(local_path)

    parsed = _parse_github_repo(spec)
    if parsed:
        owner, repo = parsed
        return _load_github_repo(owner, repo, ref=ref)

    raise RepoLoadError(f"Unsupported or missing repository target: {repo_spec}")
