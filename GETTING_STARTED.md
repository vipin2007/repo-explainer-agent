# Getting Started (Windows, PowerShell, Gemini)

## Prerequisites

- Python `>= 3.13` (and optionally `uv`; set `$env:UV_SYSTEM_CERTS = "true"` if behind corporate TLS inspection)
- A Google AI Studio Gemini API key (`GEMINI_API_KEY`)
- Optional `GITHUB_TOKEN` (classic PAT with `repo` scope or fine-grained PAT with `Contents: Read-only`) when analyzing **private** GitHub repositories

## 1. Environment Setup (PowerShell)

```powershell
# Optional if behind corporate proxy / TLS inspection
$env:UV_SYSTEM_CERTS = "true"

# Required for live Gemini summarization & interactive AI Q&A
$env:GEMINI_API_KEY = "YOUR_GEMINI_API_KEY"
$env:GEMINI_MODEL = "gemini-3.5-flash-lite"

# Optional tuning
$env:EXPLAINER_MAX_BATCH_FILES = "18"
$env:EXPLAINER_MAX_CHARS_PER_FILE = "2200"
# $env:EXPLAINER_CACHE_DIR = ".cache"
# $env:GITHUB_TOKEN = "YOUR_GITHUB_PAT"
```

You can also place `GEMINI_API_KEY`, `GEMINI_MODEL`, and `GITHUB_TOKEN` in a local `.env` file at the repo root—`backend/app.py` loads `.env` automatically on startup.

### Install Dependencies

With `uv`:
```powershell
uv sync
```

Or with standard `.venv` + `pip`:
```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e packages/core -e packages/explainer -e . pytest
```

## 2. Run the Automated Eval & Test Suite

```powershell
pytest -q
# or: uv run pytest -q
```

This runs all offline phase tests (`tests/test_explainer_phase2.py` through `phase5.py`) verifying discovery, profiling, SHA-256 caching, retry/gap guardrails, rendering, Mermaid/symbol verification, and `--dry-run`.

## 3. Run the 5-Node CLI Pipeline

```powershell
# Dry run: estimates files & input tokens, makes 0 LLM calls, writes 0 files
python -m explainer --repo C:\path\to\spring-service --out docs --dry-run

# Generate docs for a local repo (skips existing docs unless --refresh is passed)
python -m explainer --repo C:\path\to\spring-service --out docs

# Scope to a single layer and force overwrite
python -m explainer --repo C:\path\to\spring-service --out docs --layer controller --refresh

# Analyze a GitHub repo on a specific branch/ref
python -m explainer --repo vipin2007/springboot-demo-api --ref main --out docs
```

## 4. Run the Interactive Architecture & Code-Flow Web UI

```powershell
uvicorn backend.app:app --reload --port 8080
```

1. Open `http://127.0.0.1:8080` (press `Ctrl+Shift+R` after pulling UI updates).
2. Enter a local path (e.g., `C:\path\to\Microservices`) or GitHub slug (`vipin2007/springboot-demo-api`), or pick a previously cached repo from the dropdown (`-- New / Custom Repo --` resets inputs).
3. Click any box in the high-level diagram to drill down in place (`High-Level -> Component -> File`).
4. View the automatic detail & AI explanation directly under **Functioning & Step-by-Step Trace**, step through execution with **`<- Step` / `Step ->`**, or click any extracted function, condition, statement, or source line to ask the AI agent.
