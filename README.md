# Repo Explainer Agent

Gemini-backed **5-node Repo Explainer Agent** (`uv` monorepo) paired with an **interactive drill-down FastAPI UI** for local folders and GitHub repositories.

## What's Inside

- **`packages/core/`** — Config (`GEMINI_API_KEY`, `GEMINI_MODEL=gemini-3.5-flash-lite`), `GeminiClientFactory`, cache digesting, and `TokenTracker`.
- **`packages/explainer/`** — 5-node pipeline (**Discover → Profile → Summarize → Render → Verify**) and `repo-explainer` CLI.
- **`backend/` & `frontend/`** — Interactive web UI with clickable components, breadcrumbs, Mermaid diagrams, and file-scoped Q&A.
- **`docs/ARCHITECTURE.md` & `docs/CODE_FLOW.md`** — Human-friendly architecture and execution walkthroughs for team reviews.

## Quick Start (PowerShell + `uv`)

```powershell
git clone https://github.com/vipin2007/repo-explainer-agent.git
cd repo-explainer-agent

$env:GEMINI_API_KEY = "YOUR_AI_STUDIO_API_KEY"
$env:GEMINI_MODEL = "gemini-3.5-flash-lite"

# 1. Run the 5-node pipeline and generate Markdown docs
uv run repo-explainer --repo vipin2007/springboot-demo-mcp --out docs

# 2. Or run deterministic-only profiling (no LLM calls)
uv run repo-explainer --repo C:\path\to\spring-repo --out docs --skip-llm

# 3. Or start the interactive drill-down UI
uv run uvicorn backend.app:app --reload --port 8080
```
