from __future__ import annotations

from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field


class VerificationIssue(BaseModel):
    severity: str = "warning"  # info | warning | error
    check: str
    message: str
    target: str = ""


class VerificationReport(BaseModel):
    passed: bool = True
    verified_classes: list[str] = Field(default_factory=list)
    verified_endpoints: list[str] = Field(default_factory=list)
    mermaid_valid: bool = True
    issues: list[VerificationIssue] = Field(default_factory=list)


class ExplainerState(BaseModel):
    repo_source: str
    repo_name: str = ""
    repo_root: str = ""
    commit_sha: str = "unknown"
    out_dir: str = "docs"
    max_files: int = 400
    skip_llm: bool = False

    # Node 1: Discover
    discovered_files: list[str] = Field(default_factory=list)
    file_layers: dict[str, list[str]] = Field(default_factory=dict)

    # Node 2: Profile (Deterministic, No LLM)
    dependencies: list[str] = Field(default_factory=list)
    endpoints: list[dict[str, Any]] = Field(default_factory=list)
    entities: list[str] = Field(default_factory=list)
    call_edges: list[dict[str, str]] = Field(default_factory=list)
    classes_found: list[str] = Field(default_factory=list)

    # Node 3: Summarize (Gemini batched digests)
    overview_summary: str = ""
    module_summaries: dict[str, str] = Field(default_factory=dict)
    flow_steps: list[str] = Field(default_factory=list)
    glossary: dict[str, str] = Field(default_factory=dict)
    mermaid_architecture: str = ""
    mermaid_flows: str = ""

    # Node 4: Render (Markdown files)
    rendered_files: list[str] = Field(default_factory=list)

    # Node 5: Verify
    verification: VerificationReport = Field(default_factory=VerificationReport)
