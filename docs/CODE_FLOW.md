# Code Flow — Step-by-Step Walkthrough

Use this guide when explaining **exact execution order** from CLI or HTTP request to final output.

## 1. 5-Node Pipeline (`packages/explainer/src/explainer/graph.py`)

1. **`node_discover(state, ref=None)`**
   - Resolves local paths or clones GitHub repos (`--depth 1`, optional `--ref`, optional `GITHUB_TOKEN` header) into a temp directory (cleaned up in `finally`).
   - Classifies files into `controllers`, `services`, `repositories`, `entities_dtos`, `configs`, `tests`, and `other`.
2. **`node_profile(state)`**
   - Reads `pom.xml` artifact IDs (if Maven/Spring Boot).
   - Extracts classes/records/enums, `@RequestMapping` / `*Mapping` routes, and `Controller -> Service -> Repository` edges using regex heuristics.
3. **`node_summarize(state, factory)`**
   - Builds a compact prompt in `packages/explainer/src/explainer/prompts.py`.
   - Calls `GeminiClientFactory.generate_json(...)` with `response_mime_type="application/json"` and caches by `(repo_name, commit_sha, digest_hash)`.
4. **`node_render(state)`**
   - Writes `OVERVIEW.md`, `ARCHITECTURE.md`, `FLOWS.md`, `CODE_EXPLAINED.md`, and `GLOSSARY.md` under `<out>/<repo_name>/`.
5. **`node_verify(state)`**
   - Checks non-empty summary, basic Mermaid header validity, cross-checks `call_edges` callers/callees against `classes_found`, and records findings in `VerificationReport`.

## 2. Interactive Drill-Down Flow (`backend/app.py` + `frontend/app.js`)

1. User enters a local path or `owner/repo` and clicks **Explain Repo**.
2. `POST /api/explain` snapshots the repo, builds the structural index, and returns `nodes`, `edges`, `step_by_step`, and `mermaid`.
3. Clicking a component pushes a breadcrumb frame and fetches the next `depth` / `scope_path`.
4. Asking a question calls `POST /api/ask` with only the selected component's files.
