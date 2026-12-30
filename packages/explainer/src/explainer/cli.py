from __future__ import annotations

import argparse
import os
import shutil
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

from core.config import get_config
from core.gemini_factory import GeminiClientFactory
from explainer.discover import clone_github_repo
from explainer.models import FileLayer
from explainer.pipeline import build_explainer_graph, estimate_dry_run


@dataclass
class PreflightResult:
    ok: bool
    checks: dict[str, bool] = field(default_factory=dict)
    messages: list[str] = field(default_factory=list)


def run_gemini_preflight(repo_source: str, *, require_api_key: bool = True) -> PreflightResult:
    checks: dict[str, bool] = {}
    messages: list[str] = []

    local_path = Path(repo_source).expanduser()
    is_github = "github.com" in repo_source or (
        repo_source.count("/") == 1
        and not repo_source.startswith(("/", ".", "~"))
        and not local_path.exists()
    )
    if is_github:
        checks["repo_source"] = True
    else:
        exists = local_path.exists() and local_path.is_dir()
        checks["repo_source"] = exists
        if not exists:
            messages.append(f"Repo path not found: {local_path}. Pass a valid --repo folder or GitHub URL.")

    cfg = get_config()
    checks["gemini_model"] = bool(cfg.gemini_model)

    if require_api_key:
        checks["gemini_api_key"] = bool(cfg.gemini_api_key)
        if not cfg.gemini_api_key:
            messages.append(
                "Missing GEMINI_API_KEY. Set it in PowerShell ($env:GEMINI_API_KEY = '...') "
                "or pass --dry-run to inspect without LLM calls."
            )

    return PreflightResult(ok=all(checks.values()), checks=checks, messages=messages)


def _parse_layer(raw: str | None) -> FileLayer | None:
    if not raw:
        return None
    return {
        "controller": FileLayer.CONTROLLER,
        "service": FileLayer.SERVICE,
        "repository": FileLayer.REPOSITORY,
    }[raw.lower()]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="5-node Gemini Repo Explainer Agent CLI")
    parser.add_argument("--repo", required=True, help="Local path or GitHub repo URL/slug")
    parser.add_argument("--ref", default=None, help="Git branch, tag, or ref for GitHub clones")
    parser.add_argument("--out", default="docs", help="Output docs directory (default: docs)")
    parser.add_argument("--layer", choices=["controller", "service", "repository"], default=None)
    parser.add_argument("--dry-run", action="store_true", help="Estimate files/tokens and write nothing")
    parser.add_argument("--refresh", action="store_true", help="Overwrite existing generated docs")
    args = parser.parse_args(argv)

    preflight = run_gemini_preflight(args.repo, require_api_key=not args.dry_run)
    if not preflight.ok:
        for msg in preflight.messages:
            print(f"[preflight-error] {msg}", file=sys.stderr)
        return 1

    out_dir = Path(args.out)
    layer_filter = _parse_layer(args.layer)
    temp_parent: Path | None = None

    try:
        local_candidate = Path(args.repo).expanduser()
        if local_candidate.exists() and local_candidate.is_dir():
            repo_root = local_candidate.resolve()
        else:
            temp_parent = Path(tempfile.mkdtemp(prefix="explainer_cli_"))
            repo_root = clone_github_repo(
                args.repo,
                github_token=(os.getenv("GITHUB_TOKEN") or "").strip() or None,
                ref=args.ref,
                dest_parent=temp_parent,
            )

        if args.dry_run:
            est = estimate_dry_run(repo_root, out_dir=out_dir, layer_filter=layer_filter, refresh=args.refresh)
            print(f"Dry-run for {est.repo_name}:")
            print(f"  Total files: {est.total_files}")
            print(f"  Java files in scope: {est.java_files_in_scope}")
            print(f"  Estimated input tokens: ~{est.estimated_input_tokens}")
            print(f"  Docs that would be written: {', '.join(est.would_write_docs) or 'none'}")
            return 0

        cfg = get_config()
        factory = GeminiClientFactory(cfg)
        app = build_explainer_graph(cfg, llm=factory, tracker=factory.tracker)
        final_state = app.invoke(
            {
                "repo_source": args.repo,
                "repo_root": repo_root,
                "repo_name": repo_root.name,
                "layer_filter": layer_filter,
                "refresh": args.refresh,
                "out_dir": out_dir,
                "tracker": factory.tracker,
            }
        )
        report = final_state["verification"]
        print(
            f"Verification passed: {report.passed} | Calls: {factory.tracker.calls} | "
            f"Cache hits: {factory.tracker.cache_hits}"
        )
        return 0 if report.passed else 2
    finally:
        if temp_parent and temp_parent.exists():
            shutil.rmtree(temp_parent, ignore_errors=True)
