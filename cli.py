from __future__ import annotations

import argparse
import json

from backend.agent import RepoExplainerAgent
from backend.loader import prepare_repo


def main() -> None:
    parser = argparse.ArgumentParser(description="Interactive hierarchical Repo Explainer CLI")
    parser.add_argument("source", help="Local folder path or GitHub URL / owner/repo")
    parser.add_argument("--ref", default=None, help="Optional Git branch or tag")
    parser.add_argument("--node", default="repo:root", help="Starting node ID")
    parser.add_argument("--scope", default="", help="Optional starting directory scope")
    parser.add_argument("--depth", type=int, default=0, help="Starting drill-down depth")
    parser.add_argument("--json", action="store_true", help="Print raw JSON output")
    args = parser.parse_args()

    snap = prepare_repo(args.source, ref=args.ref)
    try:
        agent = RepoExplainerAgent()
        payload = agent.explain(
            repo_id=snap.repo_id,
            commit_sha=snap.commit_sha,
            root=snap.root,
            node_id=args.node,
            scope_path=args.scope,
            depth=args.depth,
        )
        if args.json:
            print(json.dumps(payload.model_dump(), indent=2))
            return

        print(f"=== {payload.title} (depth={payload.depth}, sha={payload.commit_sha}) ===")
        print(payload.summary)
        print("\nStep-by-step flow:")
        for i, step in enumerate(payload.step_by_step, start=1):
            print(f"  {i}. {step}")

        print("\nMermaid diagram:")
        print(payload.mermaid)

        print("\nComponents (drill deeper with --node / --scope):")
        for n in payload.nodes:
            print(f"  - [{n.kind}] {n.id} ({n.label}) scope={n.scope_path!r}: {n.one_line_role}")
    finally:
        snap.cleanup()


if __name__ == "__main__":
    main()
