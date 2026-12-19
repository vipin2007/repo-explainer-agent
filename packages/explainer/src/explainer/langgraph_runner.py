from __future__ import annotations

from explainer.graph import (
    node_discover,
    node_profile,
    node_render,
    node_summarize,
    node_verify,
    run_pipeline,
)
from explainer.state import ExplainerState


def build_pipeline_runner():
    """Return a LangGraph StateGraph runner if installed, else the sequential 5-node runner."""
    try:
        from langgraph.graph import END, START, StateGraph  # type: ignore
    except ImportError:
        return run_pipeline

    graph = StateGraph(ExplainerState)
    graph.add_node("discover", node_discover)
    graph.add_node("profile", node_profile)
    graph.add_node("summarize", node_summarize)
    graph.add_node("render", node_render)
    graph.add_node("verify", node_verify)

    graph.add_edge(START, "discover")
    graph.add_edge("discover", "profile")
    graph.add_edge("profile", "summarize")
    graph.add_edge("summarize", "render")
    graph.add_edge("render", "verify")
    graph.add_edge("verify", END)

    compiled = graph.compile()

    def _invoke(repo_source: str, *, ref: str | None = None, out_dir: str = "docs", skip_llm: bool = False) -> ExplainerState:
        initial = ExplainerState(repo_source=repo_source, out_dir=out_dir, skip_llm=skip_llm)
        result = compiled.invoke(initial.model_dump())
        return ExplainerState.model_validate(result)

    return _invoke
