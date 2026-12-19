from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from core.config import get_config
from core.gemini_factory import GeminiClientFactory
from pydantic import BaseModel, Field

from backend.indexer import build_structural_index
from backend.loader import read_snippets

DEFAULT_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite")


class FlowNode(BaseModel):
    id: str
    label: str
    kind: str = "component"
    one_line_role: str = ""
    summary: str = ""
    step_by_step: list[str] = Field(default_factory=list)
    files: list[str] = Field(default_factory=list)
    can_drill_deeper: bool = True
    scope_path: str = ""


class FlowEdge(BaseModel):
    source: str
    target: str
    label: str = ""


class ExplanationPayload(BaseModel):
    repo_id: str
    commit_sha: str
    node_id: str
    depth: int
    title: str
    summary: str
    step_by_step: list[str] = Field(default_factory=list)
    mermaid: str
    nodes: list[FlowNode] = Field(default_factory=list)
    edges: list[FlowEdge] = Field(default_factory=list)
    citations: list[str] = Field(default_factory=list)


class RepoExplainerAgent:
    def __init__(self, cache_dir: Path | None = None, model: str = DEFAULT_MODEL) -> None:
        base_cfg = get_config()
        resolved_cache = cache_dir or base_cfg.cache_dir
        cfg = base_cfg.__class__(
            gemini_api_key=base_cfg.gemini_api_key,
            gemini_model=model or base_cfg.gemini_model,
            cache_dir=resolved_cache,
            max_batch_files=base_cfg.max_batch_files,
            max_chars_per_file=base_cfg.max_chars_per_file,
        )
        self.model = cfg.gemini_model
        self.cache_dir = cfg.cache_dir
        self.factory = GeminiClientFactory(cfg)

    def explain(
        self,
        repo_id: str,
        commit_sha: str,
        root: Path,
        node_id: str = "repo:root",
        scope_path: str = "",
        depth: int = 0,
        force_refresh: bool = False,
    ) -> ExplanationPayload:
        index = build_structural_index(root, scope=scope_path)
        focused_files = self._select_focus_files(index, scope_path)
        snippets = read_snippets(root, focused_files, limit=18, max_chars_per_file=2000)

        prompt = f"""
You are a principal software architect explaining a codebase in layers.
Current focus node: {node_id}
Current scope path: {scope_path or "."}
Drill-down depth: {depth} (0 = repo overview, 1 = module/layer view, 2+ = file/symbol/flow view)

Rules:
- Ground EVERY node, edge, file citation, and step in the provided index and snippets. Never invent files.
- Produce a clean Mermaid `flowchart TD` diagram using simple alphanumeric IDs without spaces inside IDs.
- Give each node a concise `summary`, ordered `step_by_step` explanation, `files` list, and `can_drill_deeper` flag.
- Return ONLY JSON matching this schema:
{{
  "title": "string",
  "summary": "string",
  "step_by_step": ["string"],
  "mermaid": "flowchart TD\\n  A[Start] --> B[End]",
  "nodes": [
    {{
      "id": "string",
      "label": "string",
      "kind": "module|service|controller|file|symbol|external",
      "one_line_role": "string",
      "summary": "string",
      "step_by_step": ["string"],
      "files": ["relative/path"],
      "can_drill_deeper": true,
      "scope_path": "relative/dir_or_file"
    }}
  ],
  "edges": [{{"source": "id1", "target": "id2", "label": "calls"}}],
  "citations": ["relative/path"]
}}

Structural Index:
{index}

File Snippets:
{snippets}
"""
        cache_key = None if force_refresh else f"explain:{repo_id}:{commit_sha}:{node_id}:d{depth}:{scope_path}"
        raw = self.factory.generate_json(prompt, cache_key=cache_key, temperature=0.15)
        return ExplanationPayload(
            repo_id=repo_id,
            commit_sha=commit_sha,
            node_id=node_id,
            depth=depth,
            title=raw.get("title", node_id),
            summary=raw.get("summary", ""),
            step_by_step=raw.get("step_by_step", []),
            mermaid=raw.get("mermaid", "flowchart TD\n  Root[Repository]"),
            nodes=[FlowNode.model_validate(n) for n in raw.get("nodes", [])],
            edges=[FlowEdge.model_validate(e) for e in raw.get("edges", [])],
            citations=raw.get("citations", focused_files[:10]),
        )

    def ask_component(
        self,
        root: Path,
        node_label: str,
        files: list[str],
        question: str,
    ) -> dict[str, Any]:
        snippets = read_snippets(root, files, limit=8, max_chars_per_file=3000)
        prompt = f"""
Answer the user's question about component "{node_label}" step by step.
Cite exact file paths from the snippets and note any uncertainty clearly.

Question: {question}

Files:
{snippets}
"""
        answer = self.factory.generate_text(prompt, temperature=0.2)
        return {"node": node_label, "files": files, "answer": answer}

    @staticmethod
    def _select_focus_files(index: dict, scope_path: str) -> list[str]:
        if scope_path:
            matching = [f for f in index.get("files_sample", []) if f.startswith(scope_path.rstrip("/"))]
            if matching:
                return matching[:20]
        return index.get("files_sample", [])[:20]
