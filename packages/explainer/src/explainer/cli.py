from __future__ import annotations

import argparse
import json

from explainer.graph import run_pipeline


def main() -> None:
    parser = argparse.ArgumentParser(description="5-node Gemini Repo Explainer pipeline")
    parser.add_argument("--repo", required=True, help="Local folder path or GitHub URL / owner/repo")
    parser.add_argument("--ref", default=None, help="Optional Git branch, tag, or ref for GitHub clones")
    parser.add_argument("--out", default="docs", help="Output directory for generated Markdown docs")
    parser.add_argument("--skip-llm", action="store_true", help="Run deterministic Discover/Profile/Render/Verify only")
    parser.add_argument("--json", action="store_true", help="Print verification + summary JSON")
    args = parser.parse_args()

    state = run_pipeline(args.repo, ref=args.ref, out_dir=args.out, skip_llm=args.skip_llm)
    if args.json:
        print(json.dumps({
            "repo_name": state.repo_name,
            "commit_sha": state.commit_sha,
            "rendered_files": state.rendered_files,
            "verification": state.verification.model_dump(),
        }, indent=2))
        return

    print(f"Repo: {state.repo_name} ({state.commit_sha})")
    print(f"Verification passed: {state.verification.passed} | Mermaid valid: {state.verification.mermaid_valid}")
    if state.verification.issues:
        print(f"Verification warnings/issues ({len(state.verification.issues)}):")
        for issue in state.verification.issues[:10]:
            print(f"  - [{issue.severity}] {issue.check}: {issue.message}")
    print("Generated docs:")
    for fp in state.rendered_files:
        print(f"  - {fp}")


if __name__ == "__main__":
    main()
