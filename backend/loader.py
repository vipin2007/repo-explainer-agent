from __future__ import annotations

import hashlib
import os
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

IGNORE_DIRS = {
    ".git",
    ".venv",
    "venv",
    "node_modules",
    "__pycache__",
    "target",
    "build",
    "dist",
    ".next",
    ".idea",
    ".vscode",
    ".cache",
}

BINARY_EXTENSIONS = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".zip",
    ".jar", ".class", ".war", ".exe", ".dll", ".so", ".dylib", ".woff",
    ".woff2", ".ttf", ".lock",
}

GITHUB_URL_RE = re.compile(r"^https?://github\.com/(?P<owner>[^/]+)/(?P<repo>[^/#?]+?)(?:\.git)?/?$")
GITHUB_SLUG_RE = re.compile(r"^(?P<owner>[A-Za-z0-9_.-]+)/(?P<repo>[A-Za-z0-9_.-]+)$")


@dataclass
class RepoSnapshot:
    repo_id: str
    source: str
    root: Path
    commit_sha: str
    is_temp: bool = False

    def cleanup(self) -> None:
        if self.is_temp and self.root.exists():
            shutil.rmtree(self.root, ignore_errors=True)


def parse_github_repo(source: str) -> tuple[str, str] | None:
    s = source.strip()
    m = GITHUB_URL_RE.match(s)
    if m:
        return m.group("owner"), m.group("repo")
    m = GITHUB_SLUG_RE.match(s)
    if m and not Path(s).exists():
        return m.group("owner"), m.group("repo")
    return None


def prepare_repo(source: str, ref: str | None = None) -> RepoSnapshot:
    local_path = Path(source).expanduser()
    if local_path.exists() and local_path.is_dir():
        resolved = local_path.resolve()
        sha = _git_head(resolved) or _dir_fingerprint(resolved)
        repo_id = hashlib.sha256(f"local:{resolved}".encode()).hexdigest()[:12]
        return RepoSnapshot(repo_id=repo_id, source=str(resolved), root=resolved, commit_sha=sha, is_temp=False)

    gh = parse_github_repo(source)
    if not gh:
        raise ValueError(f"Unsupported repository source: {source}")

    owner, repo = gh
    clone_url = f"https://github.com/{owner}/{repo}.git"
    temp_dir = Path(tempfile.mkdtemp(prefix="repo_explainer_"))
    target = temp_dir / repo

    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
    token = os.getenv("GITHUB_TOKEN")
    cmd = ["git", "clone", "--depth", "1"]
    if ref:
        cmd.extend(["--branch", ref])
    if token:
        # Pass auth header per-command without persisting token in URL/config
        cmd.extend(["-c", f"http.extraHeader=AUTHORIZATION: bearer {token}"])
    cmd.extend([clone_url, str(target)])

    proc = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=120)
    if proc.returncode != 0:
        shutil.rmtree(temp_dir, ignore_errors=True)
        raise RuntimeError(f"Failed to clone {clone_url}: {proc.stderr.strip()}")

    sha = _git_head(target) or _dir_fingerprint(target)
    repo_id = hashlib.sha256(f"github:{owner}/{repo}:{ref or 'default'}".encode()).hexdigest()[:12]
    return RepoSnapshot(repo_id=repo_id, source=clone_url, root=target, commit_sha=sha, is_temp=True)


def _git_head(repo_dir: Path) -> str | None:
    try:
        proc = subprocess.run(
            ["git", "-C", str(repo_dir), "rev-parse", "--short", "HEAD"],
            capture_output=True,
            text=True,
            timeout=10,
        )
        if proc.returncode == 0:
            return proc.stdout.strip()
    except OSError:
        return None
    return None


def _dir_fingerprint(repo_dir: Path) -> str:
    h = hashlib.sha256()
    count = 0
    for p in sorted(repo_dir.rglob("*")):
        if any(part in IGNORE_DIRS for part in p.parts):
            continue
        if p.is_file():
            h.update(str(p.relative_to(repo_dir)).encode())
            count += 1
            if count >= 500:
                break
    return h.hexdigest()[:10]


def collect_files(root: Path, scope: str = "", max_files: int = 400) -> list[str]:
    base = (root / scope).resolve() if scope else root.resolve()
    if not base.exists():
        return []
    files: list[str] = []
    for p in sorted(base.rglob("*")):
        if any(part in IGNORE_DIRS for part in p.parts):
            continue
        if not p.is_file():
            continue
        if p.suffix.lower() in BINARY_EXTENSIONS:
            continue
        rel = str(p.relative_to(root)).replace("\\", "/")
        files.append(rel)
        if len(files) >= max_files:
            break
    return files


def read_snippets(root: Path, files: list[str], limit: int = 24, max_chars_per_file: int = 2200) -> dict[str, str]:
    snippets: dict[str, str] = {}
    for rel in files[:limit]:
        fp = root / rel
        if not fp.exists() or not fp.is_file():
            continue
        try:
            if fp.stat().st_size > 80_000:
                continue
            snippets[rel] = fp.read_text(encoding="utf-8", errors="ignore")[:max_chars_per_file]
        except OSError:
            continue
    return snippets
