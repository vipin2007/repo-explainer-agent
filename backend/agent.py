from __future__ import annotations

import os
from typing import Any

from backend.indexer import RepoIndex, build_repo_index
from backend.loader import RepoLoadError, load_repo_files

_INDEX_CACHE: dict[str, RepoIndex] = {}


def _get_gemini_client() -> tuple[Any, str] | None:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        return None
    try:
        from google import genai  # type: ignore
    except Exception:
        return None
    model = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash").strip() or "gemini-2.5-flash"
    return genai.Client(api_key=api_key), model


def _call_gemini(prompt: str) -> str | None:
    client_info = _get_gemini_client()
    if client_info is None:
        return None
    client, model = client_info
    try:
        resp = client.models.generate_content(model=model, contents=prompt)
        text = getattr(resp, "text", None)
        return text.strip() if isinstance(text, str) and text.strip() else None
    except Exception:
        return None


def _build_mermaid(index: RepoIndex) -> str:
    if not index.components:
        return "flowchart TD\n  Repo[Repository] --> Files[Indexed Files]"
    lines = ["flowchart LR"]
    ids: list[str] = []
    for i, comp in enumerate(index.components[:8]):
        node_id = f"C{i}"
        ids.append(node_id)
        safe_name = comp.name.replace('"', "").replace("[", "").replace("]", "")
        lines.append(f'  {node_id}["{safe_name}"]')
    for i in range(len(ids) - 1):
        lines.append(f"  {ids[i]} --> {ids[i + 1]}")
    return "\n".join(lines)


def _fallback_overview(index: RepoIndex) -> str:
    names = ", ".join(c.name for c in index.components[:6]) or "indexed source files"
    return (
        f"{index.repo} contains {len(index.files)} indexed files across "
        f"{len(index.components)} components ({names})."
    )


def _fallback_walkthrough(index: RepoIndex) -> list[str]:
    steps = [
        f"Loaded {len(index.files)} files from {index.repo} (source: {index.source}).",
        f"Grouped code into {len(index.components)} components for architectural inspection.",
    ]
    for comp in index.components[:5]:
        files = ", ".join(comp.files[:3])
        steps.append(f"{comp.name}: {comp.summary} ({files})")
    return steps


def explain_repo(
    repo_spec: str,
    ref: str | None = None,
    layer: str | None = None,
    dry_run: bool = False,
) -> dict[str, Any]:
    cache_key = f"{repo_spec}@{ref or ''}"
    try:
        files = load_repo_files(repo_spec, ref=ref)
        index = build_repo_index(repo_spec, files)
        _INDEX_CACHE[cache_key] = index
        _INDEX_CACHE[repo_spec] = index
        source_note = index.source
        error_note = None
    except RepoLoadError as exc:
        index = _INDEX_CACHE.get(cache_key) or _INDEX_CACHE.get(repo_spec)
        if index is None:
            index = RepoIndex(repo=repo_spec, source="unavailable", files=[], components=[])
        source_note = f"{index.source} (fallback: {exc})"
        error_note = str(exc)

    components = index.components
    if layer:
        layer_lc = layer.strip().lower()
        filtered = [
            c
            for c in components
            if layer_lc in c.name.lower()
            or layer_lc in c.summary.lower()
            or any(layer_lc in f.lower() for f in c.files)
        ]
        if filtered:
            components = filtered

    mermaid = _build_mermaid(index)
    overview = _fallback_overview(index)
    walkthrough = _fallback_walkthrough(index)

    estimated_tokens = sum(max(1, len(f.content) // 4) for f in index.files)
    if dry_run:
        return {
            "repo": repo_spec,
            "ref": ref,
            "dry_run": True,
            "source": source_note,
            "engine": "5-node-dry-run",
            "estimated_tokens": estimated_tokens,
            "verification_status": "skipped (dry-run)",
            "gaps": [error_note] if error_note else [],
            "overview": overview,
            "mermaid": mermaid,
            "walkthrough": walkthrough,
            "components": [
                {"name": c.name, "kind": c.kind, "summary": c.summary, "files": c.files}
                for c in components
            ],
        }

    file_digest = "\n".join(
        f"- {f.path} ({len(f.content)} chars)" for f in index.files[:25]
    )
    llm_overview = _call_gemini(
        f"Summarize the repository '{repo_spec}' in 2-3 concise sentences based on these files:\n{file_digest}"
    )
    if llm_overview:
        overview = llm_overview

    return {
        "repo": repo_spec,
        "ref": ref,
        "dry_run": False,
        "source": source_note,
        "engine": "5-node",
        "estimated_tokens": estimated_tokens,
        "verification_status": "warning (repo load failed)" if error_note else "passed",
        "gaps": [error_note] if error_note else [],
        "overview": overview,
        "mermaid": mermaid,
        "walkthrough": walkthrough,
        "components": [
            {"name": c.name, "kind": c.kind, "summary": c.summary, "files": c.files}
            for c in components
        ],
    }


def answer_question(repo: str, question: str, component: str | None = None) -> dict[str, Any]:
    index = _INDEX_CACHE.get(repo)
    if index is None:
        try:
            files = load_repo_files(repo)
            index = build_repo_index(repo, files)
            _INDEX_CACHE[repo] = index
        except RepoLoadError:
            index = None

    context_parts: list[str] = []
    matched_files: list[str] = []
    if index is not None:
        for comp in index.components:
            if component and component.lower() not in comp.name.lower():
                continue
            context_parts.append(f"Component {comp.name}: {comp.summary} (files: {', '.join(comp.files)})")
            for path in comp.files[:3]:
                fobj = index.files_by_path.get(path)
                if fobj:
                    matched_files.append(path)
                    context_parts.append(f"--- {path} ---\n{fobj.content[:1200]}")

    context = "\n\n".join(context_parts[:8]) or f"Repository: {repo}"
    llm_answer = _call_gemini(
        f"You are a codebase assistant for {repo}.\n"
        f"Selected component: {component or 'none'}.\n"
        f"Question: {question}\n\n"
        f"Context:\n{context}\n\n"
        "Give a clear, grounded answer referencing exact file and symbol names from context."
    )
    if llm_answer:
        return {"answer": llm_answer, "files": matched_files}

    summary_lines = [
        f"Repository: {repo}",
        f"Component filter: {component or 'all'}",
        f"Question: {question}",
    ]
    if matched_files:
        summary_lines.append("Relevant files: " + ", ".join(matched_files))
    if index and index.components:
        top = "; ".join(f"{c.name} ({c.summary})" for c in index.components[:4])
        summary_lines.append(f"Indexed components: {top}")
    summary_lines.append(
        "Note: Set GEMINI_API_KEY in .env or environment for generative LLM answers."
    )
    return {"answer": "\n".join(summary_lines), "files": matched_files}
