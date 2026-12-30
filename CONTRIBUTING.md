# Contributing to repo-explainer-agent

Thank you for your interest in contributing!

## Local Setup

This project is a Python (>= 3.13) monorepo managed with `uv` (`packages/core` and `packages/explainer`).

1. Fork and clone the repository:
   ```bash
   git clone <your-fork-url>
   cd repo-explainer-agent
   ```
2. Install dependencies across workspace packages:
   ```bash
   uv sync
   ```
3. (Optional) Set `GEMINI_API_KEY` (and `GITHUB_TOKEN` for private/rate-limited repos) in your environment when testing LLM-backed runs.

## Running Tests

Run the test suite with `pytest` via `uv`:

```bash
uv run pytest
```

## Submitting Pull Requests

1. Create a new branch from `main` (`git checkout -b feat/your-change`).
2. Keep changes focused and ensure `uv run pytest` passes.
3. Commit your changes with a clear message and open a Pull Request against `main` describing what changed and how it was tested.
