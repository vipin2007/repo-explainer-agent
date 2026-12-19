from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from google import genai
from google.genai import types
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
        self.model = model
        self.cache_dir = cache_dir or (Path(__file__).resolve().parent.parent / ".cache")
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        api_key = os.getenv("GEMINI_API_KEY")
        if not api_key:
            raise RuntimeError("Missing GEMINI_API_KEY environment variable.")
        self.client = genai.Client(api_key=api_key)

    def _cache_path(self, repo_id: str, commit_sha: str, node_id: str, depth: int) -> Path:
        safe_node = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in node_id)
        return self.cache_dir / f"{repo_id}_{commit_sha}_{safe_node}_d{depth}.json"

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
        cache_file = self._cache_path(repo_id, commit_sha, node_id, depth)
        if not force_refresh and cache_file.exists():
            return ExplanationPayload.model_validate_json(cache_file.read_text(encoding="utf-8"))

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
{json.dumps(index)}

File Snippets:
{json.dumps(snippets)}
"""
        resp = self.client.models.generate_content(
            model=self.model,
            contents=prompt,
            config=types.GenerateContentConfig(
                temperature=0.15,
                response_mime_type="application/json",
            ),
        )
        raw = json.loads(resp.text or "{}")
        payload = ExplanationPayload(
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
        cache_file.write_text(payload.model_dump_json(indent=2), encoding="utf-8")
        return payload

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
{json.dumps(snippets)}
"""
        resp = self.client.models.generate_content(
            model=self.model,
            contents=prompt,
            config=types.GenerateContentConfig(temperature=0.2),
        )
        return {"node": node_label, "files": files, "answer": resp.text or ""}

    @staticmethod
    def _select_focus_files(index: dict, scope_path: str) -> list[str]:
        if scope_path:
            matching = [f for f in index.get("files_sample", []) if f.startswith(scope_path.rstrip("/"))]
            if matching:
                return matching[:20]
        return index.get("files_sample", [])[:20]
