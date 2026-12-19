# Getting Started (Windows, PowerShell, Gemini)

## Prerequisites
- Python `>= 3.13` and `uv` (with `$env:UV_SYSTEM_CERTS = "true"` if behind corporate TLS inspection)
- A Gemini API key (`GEMINI_API_KEY`)
- Optional `GITHUB_TOKEN` for private repositories

## Setup & Commands
```powershell
$env:UV_SYSTEM_CERTS = "true"
$env:GEMINI_API_KEY = "YOUR_GEMINI_API_KEY"
$env:GEMINI_MODEL = "gemini-3.5-flash-lite"

uv sync
uv run pytest -q

# Dry run (no LLM calls, no files written)
uv run python -m explainer --repo C:\path\to\spring-service --out docs --dry-run

# Generate docs (skipping already-existing docs unless --refresh is passed)
uv run python -m explainer --repo C:\path\to\spring-service --out docs --layer controller
```
