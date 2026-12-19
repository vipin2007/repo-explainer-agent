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
    model = os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite").strip() or "gemini-3.5-flash-lite"
    return genai.Client(api_key=api_key), model


def _call_gemini(prompt: str, *, temperature: float = 0.15) -> str | None:
    client_info = _get_gemini_client()
    if client_info is None:
        return None
    client, model = client_info
    try:
        from google.genai import types  # type: ignore

        resp = client.models.generate_content(
            model=model,
            contents=prompt,
            config=types.GenerateContentConfig(temperature=temperature),
        )
        text = getattr(resp, "text", None)
        return text.strip() if isinstance(text, str) and text.strip() else None
    except Exception:
        return None


def _build_mermaid(index: RepoIndex) -> str:
    if not index.components:
        return "flowchart TD\n  Repo[Repository] --> Files[Indexed Files]"

    lines = ["flowchart LR"]
    comp_ids: dict[str, str] = {}
    for i, comp in enumerate(index.components[:10]):
        cid = f"C{i}"
        comp_ids[comp.name] = cid
        safe_name = comp.name.replace('"', "").replace("[", "").replace("]", "")
        lines.append(f'  {cid}["{safe_name} ({len(comp.files)})"]')

    added = False
    for edge in index.component_edges:
        src = comp_ids.get(edge.source)
        dst = comp_ids.get(edge.target)
        if src and dst:
            lines.append(f"  {src} --> {dst}")
            added = True

    if not added:
        ids = list(comp_ids.values())
        for i in range(len(ids) - 1):
            lines.append(f"  {ids[i]} --> {ids[i + 1]}")
    return "\n".join(lines)


def _fallback_overview(index: RepoIndex) -> str:
    ep_text = ", ".join(f"{e.file}:{e.line} ({e.kind})" for e in index.entrypoints[:3])
    tech_text = ", ".join(t.name for t in index.tech_radar if t.status == "used")[:140]
    parts = [
        f"{index.repo} [{index.stack}] has {len(index.files)} indexed files across {len(index.components)} components."
    ]
    if ep_text:
        parts.append(f"Main entrypoints: {ep_text}.")
    if tech_text:
        parts.append(f"Detected stack/frameworks: {tech_text}.")
    return " ".join(parts)


def _fallback_walkthrough(index: RepoIndex) -> list[str]:
    steps: list[str] = []
    if index.entrypoints:
        ep = index.entrypoints[0]
        steps.append(f"Start at {ep.file}:{ep.line} ({ep.kind} — {ep.symbol}).")
    for edge in index.file_edges[:6]:
        steps.append(f"{edge.source} -> {edge.target} ({edge.detail or edge.kind}).")
    if not steps:
        for comp in index.components[:5]:
            steps.append(f"{comp.name}: {comp.summary}")
    return steps


def _get_or_load_index(repo_spec: str, ref: str | None = None) -> RepoIndex | None:
    cache_key = f"{repo_spec}@{ref or ''}"
    index = _INDEX_CACHE.get(cache_key) or _INDEX_CACHE.get(repo_spec)
    if index is not None:
        return index
    try:
        files = load_repo_files(repo_spec, ref=ref)
        index = build_repo_index(repo_spec, files)
        _INDEX_CACHE[cache_key] = index
        _INDEX_CACHE[repo_spec] = index
        return index
    except RepoLoadError:
        return None


def get_file_content(repo_spec: str, path: str, ref: str | None = None) -> dict[str, Any]:
    index = _get_or_load_index(repo_spec, ref=ref)
    if index is None:
        return {"path": path, "content": None, "error": f"Repository not loaded: {repo_spec}"}
    fobj = index.files_by_path.get(path)
    if fobj is None:
        return {"path": path, "content": None, "error": f"File not found in index: {path}"}
    return {"path": fobj.path, "content": fobj.content}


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

    payload: dict[str, Any] = {
        "repo": repo_spec,
        "ref": ref,
        "stack": index.stack,
        "dry_run": dry_run,
        "source": source_note,
        "engine": "5-node-dry-run" if dry_run else "5-node",
        "estimated_tokens": estimated_tokens,
        "verification_status": "skipped (dry-run)" if dry_run else ("warning (repo load failed)" if error_note else "passed"),
        "gaps": [error_note] if error_note else [],
        "overview": overview,
        "mermaid": mermaid,
        "walkthrough": walkthrough,
        "entrypoints": [ep.__dict__ for ep in index.entrypoints],
        "tech_radar": [t.__dict__ for t in index.tech_radar],
        "file_edges": [e.__dict__ for e in index.file_edges],
        "component_edges": [e.__dict__ for e in index.component_edges],
        "execution_flow": index.execution_flow,
        "components": [
            {"name": c.name, "kind": c.kind, "summary": c.summary, "files": c.files}
            for c in components
        ],
    }

    if dry_run or error_note:
        return payload

    ep_lines = "\n".join(f"- {e.file}:{e.line} [{e.kind}] {e.symbol}" for e in index.entrypoints[:8]) or "- none detected"
    edge_lines = "\n".join(f"- {e.source} -> {e.target} ({e.detail or e.kind})" for e in index.file_edges[:15]) or "- none detected"
    tech_lines = "\n".join(
        f"- {t.name} ({t.status})" + (f" @ {t.locations[0]['file']}:{t.locations[0]['line']}" if t.locations else "")
        for t in index.tech_radar
    ) or "- none detected"

    llm_overview = _call_gemini(
        f"You are a principal software architect explaining '{repo_spec}' ({index.stack}).\n"
        f"Using ONLY the grounded analysis below, write a crisp 3-5 sentence explanation covering:\n"
        f"1. Which main file(s) execution starts in.\n"
        f"2. How code flows across files/components step by step.\n"
        f"3. Where key frameworks/LLM libraries (e.g., LangGraph, LangChain, Gemini, Spring Boot, FastAPI) are used or not used.\n\n"
        f"Entrypoints:\n{ep_lines}\n\n"
        f"Real Call/Import Flow:\n{edge_lines}\n\n"
        f"Tech Radar:\n{tech_lines}",
        temperature=0.15,
    )
    if llm_overview:
        payload["overview"] = llm_overview
    return payload


def answer_question(
    repo: str,
    question: str,
    component: str | None = None,
    file: str | None = None,
) -> dict[str, Any]:
    index = _get_or_load_index(repo)
    context_parts: list[str] = []
    matched_files: list[str] = []

    if index is not None:
        if index.entrypoints:
            eps = "; ".join(f"{e.file}:{e.line} ({e.kind})" for e in index.entrypoints[:6])
            context_parts.append(f"Main Entrypoints: {eps}")
        if index.tech_radar:
            tr = "; ".join(
                f"{t.name}={t.status}" + (f"@{t.locations[0]['file']}:{t.locations[0]['line']}" if t.locations else "")
                for t in index.tech_radar
            )
            context_parts.append(f"Tech Radar: {tr}")

        # Prioritize explicitly selected file first
        if file and file in index.files_by_path:
            fobj = index.files_by_path[file]
            matched_files.append(file)
            related_out = [e.target for e in index.file_edges if e.source == file][:6]
            related_in = [e.source for e in index.file_edges if e.target == file][:6]
            context_parts.append(
                f"Selected File: {file}\n"
                f"Called/Imported by: {', '.join(related_in) or 'none detected'}\n"
                f"Calls/Imports: {', '.join(related_out) or 'none detected'}\n"
                f"--- {file} ---\n{fobj.content[:3500]}"
            )

        for comp in index.components:
            if component and component.lower() not in comp.name.lower():
                continue
            context_parts.append(f"Component {comp.name}: {comp.summary} (files: {', '.join(comp.files[:10])})")
            for path in comp.files[:3]:
                if path in matched_files:
                    continue
                fobj = index.files_by_path.get(path)
                if fobj:
                    matched_files.append(path)
                    context_parts.append(f"--- {path} ---\n{fobj.content[:1400]}")

    context = "\n\n".join(context_parts[:10]) or f"Repository: {repo}"
    llm_answer = _call_gemini(
        f"You are a senior codebase guide for {repo}.\n"
        f"Selected component: {component or 'all'} | Selected file: {file or 'none'}.\n"
        f"Question: {question}\n\n"
        f"Grounded Repository Context:\n{context}\n\n"
        "Answer clearly with exact file paths, line/method names, and execution order. "
        "Do not invent files or libraries that are not present in the context.",
        temperature=0.15,
    )
    if llm_answer:
        return {"answer": llm_answer, "files": matched_files}

    summary_lines = [
        f"Repository: {repo}",
        f"Component: {component or 'all'} | File: {file or 'none'}",
    ]
    if index and index.entrypoints:
        summary_lines.append("Main entrypoints: " + ", ".join(f"{e.file}:{e.line}" for e in index.entrypoints[:4]))
    if index and index.tech_radar:
        summary_lines.append(
            "Tech radar: " + ", ".join(f"{t.name} ({t.status})" for t in index.tech_radar[:8])
        )
    if matched_files:
        summary_lines.append("Relevant files: " + ", ".join(matched_files))
    summary_lines.append("Note: Set GEMINI_API_KEY in .env or environment for live AI answers.")
    return {"answer": "\n".join(summary_lines), "files": matched_files}
