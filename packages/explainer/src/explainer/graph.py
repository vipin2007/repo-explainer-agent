from __future__ import annotations

import hashlib
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from core.gemini_factory import GeminiClientFactory
from explainer.prompts import build_summary_prompt
from explainer.state import ExplainerState, VerificationIssue, VerificationReport

IGNORE_DIRS = {
    ".git", ".venv", "venv", "node_modules", "__pycache__",
    "target", "build", "dist", ".next", ".idea", ".vscode", ".cache",
}
SKIP_EXTS = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".zip",
    ".jar", ".class", ".war", ".exe", ".dll", ".so", ".dylib", ".lock",
}
GITHUB_URL_RE = re.compile(r"^https?://github\.com/(?P<owner>[^/]+)/(?P<repo>[^/#?]+?)(?:\.git)?/?$")
GITHUB_SLUG_RE = re.compile(r"^(?P<owner>[A-Za-z0-9_.-]+)/(?P<repo>[A-Za-z0-9_.-]+)$")


def _resolve_repo_root(source: str, ref: str | None = None) -> tuple[Path, str, bool]:
    local = Path(source).expanduser()
    if local.exists() and local.is_dir():
        resolved = local.resolve()
        return resolved, _git_sha(resolved), False

    match = GITHUB_URL_RE.match(source.strip()) or GITHUB_SLUG_RE.match(source.strip())
    if not match:
        raise ValueError(f"Unsupported repository source: {source}")

    owner, repo = match.group("owner"), match.group("repo")
    tmp_parent = Path(tempfile.mkdtemp(prefix="explainer_5node_"))
    target = tmp_parent / repo

    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
    token = (os.getenv("GITHUB_TOKEN") or "").strip()
    cmd = ["git", "clone", "--depth", "1"]
    if ref:
        cmd.extend(["--branch", ref])
    if token:
        # Inject auth per-command via extraHeader so credentials never leak into URLs or .git/config.
        cmd.extend(["-c", f"http.extraHeader=AUTHORIZATION: bearer {token}"])
    cmd.extend([f"https://github.com/{owner}/{repo}.git", str(target)])

    proc = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=120)
    if proc.returncode != 0:
        shutil.rmtree(tmp_parent, ignore_errors=True)
        raise RuntimeError(f"Failed to clone {owner}/{repo}: {proc.stderr.strip()}")
    return target, _git_sha(target), True


def _git_sha(path: Path) -> str:
    try:
        proc = subprocess.run(
            ["git", "-C", str(path), "rev-parse", "--short", "HEAD"],
            capture_output=True, text=True, timeout=10,
        )
        if proc.returncode == 0:
            return proc.stdout.strip()
    except OSError:
        pass
    return "local"


def _classify_layer(rel_path: str) -> str:
    lower = rel_path.lower()
    if "/test/" in lower or lower.startswith("tests/") or lower.endswith("test.java"):
        return "tests"
    if "controller" in lower or "router" in lower or "api" in lower:
        return "controllers"
    if "service" in lower:
        return "services"
    if "repository" in lower or "repo" in lower:
        return "repositories"
    if "entity" in lower or "dto" in lower or "model" in lower or "schema" in lower:
        return "entities_dtos"
    if "config" in lower or lower.endswith((".yml", ".yaml", ".properties", ".toml")):
        return "configs"
    return "other"


def node_discover(state: ExplainerState, ref: str | None = None) -> ExplainerState:
    root, sha, is_temp = _resolve_repo_root(state.repo_source, ref=ref)
    try:
        state.repo_root = str(root)
        state.repo_name = root.name
        state.commit_sha = sha

        files: list[str] = []
        layers: dict[str, list[str]] = {
            "controllers": [], "services": [], "repositories": [],
            "entities_dtos": [], "configs": [], "tests": [], "other": [],
        }
        for path in sorted(root.rglob("*")):
            if any(part in IGNORE_DIRS for part in path.parts):
                continue
            if not path.is_file() or path.suffix.lower() in SKIP_EXTS:
                continue
            rel = str(path.relative_to(root)).replace("\\", "/")
            files.append(rel)
            layers[_classify_layer(rel)].append(rel)
            if len(files) >= state.max_files:
                break

        state.discovered_files = files
        state.file_layers = {k: v for k, v in layers.items() if v}
        return state
    finally:
        if is_temp and root.parent.exists():
            shutil.rmtree(root.parent, ignore_errors=True)


def node_profile(state: ExplainerState) -> ExplainerState:
    root = Path(state.repo_root)
    if not root.exists():
        return state

    pom_path = root / "pom.xml"
    if pom_path.exists():
        pom_text = pom_path.read_text(encoding="utf-8", errors="ignore")
        artifacts = re.findall(r"<artifactId>([^<]+)</artifactId>", pom_text)
        state.dependencies = sorted(set(artifacts))[:40]

    class_re = re.compile(r"\b(?:class|interface|record|enum)\s+([A-Za-z0-9_]+)")
    mapping_re = re.compile(
        r"@(?:GetMapping|PostMapping|PutMapping|DeleteMapping|PatchMapping|RequestMapping)(?:\([^)]*\))?"
    )
    field_type_re = re.compile(r"\b(?:private|final)\s+([A-Z][A-Za-z0-9_]*(?:Service|Repository|Client))\b")

    classes: set[str] = set()
    endpoints: list[dict[str, Any]] = []
    entities: set[str] = set()
    edges: list[dict[str, str]] = []

    for rel in state.discovered_files[:150]:
        fp = root / rel
        try:
            if fp.stat().st_size > 120_000:
                continue
            text = fp.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue

        found_classes = class_re.findall(text)
        for cls in found_classes:
            classes.add(cls)
            if "@Entity" in text or "Entity" in rel:
                entities.add(cls)

        for idx, line in enumerate(text.splitlines(), start=1):
            if mapping_re.search(line):
                endpoints.append({"file": rel, "line": idx, "annotation": line.strip()[:120]})

        caller = found_classes[0] if found_classes else Path(rel).stem
        for callee in set(field_type_re.findall(text)):
            edges.append({"from": caller, "to": callee, "file": rel})

    state.classes_found = sorted(classes)
    state.endpoints = endpoints[:60]
    state.entities = sorted(entities)
    state.call_edges = edges[:80]
    return state


def node_summarize(state: ExplainerState, factory: GeminiClientFactory | None = None) -> ExplainerState:
    if state.skip_llm:
        state.overview_summary = (
            f"Deterministic profile for {state.repo_name} ({len(state.discovered_files)} files, "
            f"{len(state.classes_found)} classes, {len(state.endpoints)} endpoints)."
        )
        state.module_summaries = {k: f"{len(v)} files" for k, v in state.file_layers.items()}
        state.flow_steps = ["Discover files", "Profile dependencies/routes/edges", "Render Markdown docs", "Verify claims"]
        state.mermaid_architecture = "flowchart TD\n  Controller[Controllers] --> Service[Services]\n  Service --> Repo[Repositories]"
        state.mermaid_flows = "sequenceDiagram\n  Client->>Controller: HTTP Request\n  Controller->>Service: Delegate\n  Service->>Repo: Query/Persist"
        return state

    llm = factory or GeminiClientFactory()
    layer_digests = {k: v[:12] for k, v in state.file_layers.items()}
    digest_hash = hashlib.sha256(
        f"{state.repo_name}:{state.commit_sha}:{sorted(layer_digests.keys())}".encode()
    ).hexdigest()[:12]

    prompt = build_summary_prompt(state, layer_digests)
    data = llm.generate_json(prompt, cache_key=f"summarize:{state.repo_name}:{state.commit_sha}:{digest_hash}")

    state.overview_summary = str(data.get("overview_summary", ""))
    state.flow_steps = list(data.get("flow_steps", []))
    state.module_summaries = dict(data.get("module_summaries", {}))
    state.glossary = dict(data.get("glossary", {}))
    state.mermaid_architecture = str(data.get("mermaid_architecture", "flowchart TD\n  Repo[Repository]"))
    state.mermaid_flows = str(data.get("mermaid_flows", "sequenceDiagram\n  User->>App: Request"))
    return state


def node_render(state: ExplainerState) -> ExplainerState:
    target_dir = Path(state.out_dir) / state.repo_name
    target_dir.mkdir(parents=True, exist_ok=True)

    overview_md = (
        f"# {state.repo_name} — Overview\n\n"
        f"- Commit: `{state.commit_sha}`\n"
        f"- Discovered files: `{len(state.discovered_files)}`\n"
        f"- Classes detected: `{len(state.classes_found)}`\n"
        f"- Endpoints detected: `{len(state.endpoints)}`\n\n"
        f"## Summary\n\n{state.overview_summary}\n"
    )
    arch_md = (
        f"# {state.repo_name} — Architecture\n\n"
        f"```mermaid\n{state.mermaid_architecture}\n```\n\n"
        f"## Layer Breakdown\n\n"
        + "\n".join(f"- **{k}**: {v}" for k, v in state.module_summaries.items())
        + "\n"
    )
    flows_md = (
        f"# {state.repo_name} — Execution Flows\n\n"
        f"```mermaid\n{state.mermaid_flows}\n```\n\n"
        f"## Step-by-Step Flow\n\n"
        + "\n".join(f"{i}. {s}" for i, s in enumerate(state.flow_steps, start=1))
        + "\n"
    )
    code_md = (
        f"# {state.repo_name} — Code Explained\n\n"
        f"## Classes\n\n"
        + "\n".join(f"- `{c}`" for c in state.classes_found[:100])
        + "\n\n## Endpoints\n\n"
        + "\n".join(f"- `{e['file']}:{e['line']}` — `{e['annotation']}`" for e in state.endpoints[:100])
        + "\n"
    )
    glossary_md = (
        f"# {state.repo_name} — Glossary\n\n"
        + "\n".join(f"- **{term}**: {desc}" for term, desc in state.glossary.items())
        + "\n"
    )

    artifacts = {
        "OVERVIEW.md": overview_md,
        "ARCHITECTURE.md": arch_md,
        "FLOWS.md": flows_md,
        "CODE_EXPLAINED.md": code_md,
        "GLOSSARY.md": glossary_md,
    }
    written: list[str] = []
    for filename, content in artifacts.items():
        fp = target_dir / filename
        fp.write_text(content, encoding="utf-8")
        written.append(str(fp))

    state.rendered_files = written
    return state


def node_verify(state: ExplainerState) -> ExplainerState:
    issues: list[VerificationIssue] = []
    mermaid_ok = "flowchart" in state.mermaid_architecture or "graph " in state.mermaid_architecture
    if not mermaid_ok:
        issues.append(VerificationIssue(
            severity="warning",
            check="mermaid_syntax",
            message="Architecture Mermaid diagram missing flowchart/graph header.",
            target="ARCHITECTURE.md",
        ))

    if not state.overview_summary.strip():
        issues.append(VerificationIssue(
            severity="error",
            check="summary_non_empty",
            message="Overview summary is empty.",
            target="OVERVIEW.md",
        ))

    class_set = set(state.classes_found)
    edge_warnings: list[str] = []
    for edge in state.call_edges:
        caller = edge.get("from", "")
        callee = edge.get("to", "")
        if caller and caller not in class_set:
            edge_warnings.append(f"caller {caller} not in discovered classes ({edge.get('file', '')})")
        if callee and callee not in class_set:
            edge_warnings.append(f"callee {callee} not in discovered classes ({edge.get('file', '')})")

    for warn in edge_warnings[:20]:
        issues.append(VerificationIssue(
            severity="warning",
            check="call_edge_grounding",
            message=warn,
            target="CODE_EXPLAINED.md",
        ))

    has_errors = any(i.severity == "error" for i in issues)
    state.verification = VerificationReport(
        passed=not has_errors,
        verified_classes=state.classes_found[:50],
        verified_endpoints=[f"{e['file']}:{e['line']}" for e in state.endpoints[:50]],
        mermaid_valid=mermaid_ok,
        issues=issues,
    )
    return state


def run_pipeline(
    repo_source: str,
    *,
    ref: str | None = None,
    out_dir: str = "docs",
    skip_llm: bool = False,
    factory: GeminiClientFactory | None = None,
) -> ExplainerState:
    state = ExplainerState(repo_source=repo_source, out_dir=out_dir, skip_llm=skip_llm)
    state = node_discover(state, ref=ref)
    state = node_profile(state)
    state = node_summarize(state, factory=factory)
    state = node_render(state)
    state = node_verify(state)
    return state
