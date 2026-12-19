from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import TypedDict

from core.config import CoreConfig
from core.gemini_factory import TokenTracker
from explainer.discover import discover_local_files
from explainer.graph import run_pipeline as run_legacy_pipeline
from explainer.models import FileLayer, RepoProfile
from explainer.profile import profile_repository
from explainer.render import render_docs
from explainer.summarize import GeminiTextClientProtocol, summarize_repository
from explainer.verify import DocVerificationReport, verify_rendered_docs


class GraphState(TypedDict, total=False):
    repo_source: str
    repo_root: Path
    repo_name: str
    layer_filter: FileLayer | None
    refresh: bool
    out_dir: Path
    profile: RepoProfile
    rendered_paths: list[Path]
    verification: DocVerificationReport
    tracker: TokenTracker


@dataclass(frozen=True)
class DryRunEstimate:
    repo_name: str
    total_files: int
    java_files_in_scope: int
    estimated_input_tokens: int
    would_write_docs: list[str]


def estimate_dry_run(
    repo_root: Path,
    *,
    out_dir: Path,
    layer_filter: FileLayer | None = None,
    refresh: bool = False,
) -> DryRunEstimate:
    files = discover_local_files(repo_root)
    profile = RepoProfile(repo_root=repo_root, repo_name=repo_root.name, files=files)
    profile_repository(profile)

    in_scope = [
        f
        for f in files
        if f.relative_path.endswith(".java")
        and f.layer != FileLayer.TEST
        and (layer_filter is None or f.layer == layer_filter)
    ]
    est_tokens = len(in_scope) * 120

    target_dir = out_dir / profile.repo_name
    doc_names = ["OVERVIEW.md", "ARCHITECTURE.md", "FLOWS.md", "CODE_EXPLAINED.md", "GLOSSARY.md"]
    would_write = [name for name in doc_names if refresh or not (target_dir / name).exists()]

    return DryRunEstimate(
        repo_name=profile.repo_name,
        total_files=len(files),
        java_files_in_scope=len(in_scope),
        estimated_input_tokens=est_tokens,
        would_write_docs=would_write,
    )


def build_explainer_graph(
    config: CoreConfig,
    *,
    llm: GeminiTextClientProtocol,
    tracker: TokenTracker,
):
    """Build a 5-node pipeline runner (LangGraph StateGraph if installed, else sequential)."""
    def discover_node(state: GraphState) -> GraphState:
        root = state["repo_root"]
        files = discover_local_files(root)
        profile = RepoProfile(repo_root=root, repo_name=state.get("repo_name") or root.name, files=files)
        return {"profile": profile}

    def profile_node(state: GraphState) -> GraphState:
        return {"profile": profile_repository(state["profile"])}

    def summarize_node(state: GraphState) -> GraphState:
        profile = summarize_repository(
            state["profile"],
            config,
            llm=llm,
            tracker=tracker,
            layer_filter=state.get("layer_filter"),
        )
        return {"profile": profile}

    def render_node(state: GraphState) -> GraphState:
        paths = render_docs(
            state["profile"],
            state["out_dir"],
            refresh=bool(state.get("refresh", False)),
        )
        return {"rendered_paths": paths}

    def verify_node(state: GraphState) -> GraphState:
        doc_dir = state["out_dir"] / state["profile"].repo_name
        return {"verification": verify_rendered_docs(state["profile"], doc_dir)}

    try:
        from langgraph.graph import END, START, StateGraph  # type: ignore

        graph = StateGraph(GraphState)
        graph.add_node("discover", discover_node)
        graph.add_node("profile", profile_node)
        graph.add_node("summarize", summarize_node)
        graph.add_node("render", render_node)
        graph.add_node("verify", verify_node)

        graph.add_edge(START, "discover")
        graph.add_edge("discover", "profile")
        graph.add_edge("profile", "summarize")
        graph.add_edge("summarize", "render")
        graph.add_edge("render", "verify")
        graph.add_edge("verify", END)
        return graph.compile()
    except ImportError:
        class _SequentialApp:
            def invoke(self, state: GraphState) -> GraphState:
                current = dict(state)
                for step in (discover_node, profile_node, summarize_node, render_node, verify_node):
                    current.update(step(current))
                return current

        return _SequentialApp()


__all__ = [
    "DryRunEstimate",
    "GraphState",
    "build_explainer_graph",
    "estimate_dry_run",
    "run_legacy_pipeline",
]
