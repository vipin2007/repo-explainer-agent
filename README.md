# Repo Explainer Agent

Gemini-backed **5-node Repo Explainer Agent** (`uv` monorepo) paired with an **interactive drill-down FastAPI UI** for local folders and GitHub repositories.

## Key Capabilities

- **5-Node Documentation Pipeline (`packages/core`, `packages/explainer`)**: Deterministic `discover` -> `profile` -> Gemini `summarize` (with SHA-256 caching and retry caps) -> `render` (5 Markdown docs) -> `verify` (grounding + Mermaid eval gate).
- **LangGraph Orchestration (with Zero-Dependency Fallback)**: Runs as a compiled LangGraph `StateGraph` when `langgraph` is installed, or falls back seamlessly to an identical sequential runner.
- **Interactive Architecture & Code-Flow Studio (`backend/`, `frontend/`)**:
  - Auto-detects stack profile (**Spring Boot**, **Frontend / MFE**, **Python Service**, or generic **Application**).
  - **3-level in-place drill-down**: High-Level Architecture -> Component Architecture -> File & Symbol Call Flow.
  - **Functioning & Step-by-Step Trace**: Displays inline component details and AI explanations directly under the trace header, with `<- Step` / `Step ->` stepping.
  - **Click-to-Explain Code Explorer**: Extracts functions, methods, endpoints, conditions/loops, and return/call statements from source files (plus clickable source lines) so clicking any element asks the AI agent what it does.
  - **Cached Repo Dropdown (`localStorage` v5)**: `-- New / Custom Repo --` reset option plus instant switching across previously explained repositories and code-graph notes.

## Documentation Map

| Document | What It Covers |
| :--- | :--- |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | System architecture, monorepo layout, LangGraph vs. LangChain design, guardrails, evals, and temperature strategy |
| [`docs/CODE_FLOW.md`](docs/CODE_FLOW.md) | Exact execution order for both the 5-node CLI pipeline and the interactive FastAPI + frontend drill-down flow |
| [`DESIGN.md`](DESIGN.md) | Pipeline state machine, guardrails matrix, verification/eval rules, and LLM temperature settings |
| [`GETTING_STARTED.md`](GETTING_STARTED.md) | Windows/PowerShell setup, `GEMINI_API_KEY` / `GITHUB_TOKEN`, CLI commands, pytest evals, and web UI launch |

## Quick Start (PowerShell)

```powershell
git clone https://github.com/vipin2007/repo-explainer-agent.git
cd repo-explainer-agent

$env:GEMINI_API_KEY = "YOUR_AI_STUDIO_API_KEY"
$env:GEMINI_MODEL = "gemini-3.5-flash-lite"
# Optional: required only for private GitHub repositories
# $env:GITHUB_TOKEN = "YOUR_GITHUB_PAT"

# 1. Run automated eval / unit test suite
pytest -q

# 2. Dry-run the 5-node pipeline (0 LLM calls, 0 files written)
python -m explainer --repo C:\path\to\spring-service --out docs --dry-run

# 3. Generate grounded Markdown docs
python -m explainer --repo vipin2007/springboot-demo-api --out docs

# 4. Launch the interactive architecture & code-flow UI
uvicorn backend.app:app --reload --port 8080
```

Open `http://127.0.0.1:8080`, enter a local folder path or `owner/repo`, and click any box to drill down in place.
## Quick Start (macOS / Linux)

```bash
export GEMINI_API_KEY="YOUR_AI_STUDIO_API_KEY"
export GEMINI_MODEL="gemini-3.5-flash-lite"

# 1. Run automated eval / unit test suite
pytest -q

# 2. Dry-run the 5-node pipeline (0 LLM calls, 0 files written)
python -m explainer --repo /path/to/spring-service --out docs --dry-run

# 3. Launch the interactive architecture & code-flow UI
uvicorn backend.app:app --reload --port 8080
```

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, running tests with `uv run pytest`, and pull request guidelines.

## License

This project is licensed under the MIT License — see [LICENSE](LICENSE) for details.
