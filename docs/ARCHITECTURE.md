# Architecture — Repo Explainer Agent

This document explains **what exists in the repository**, **why it is split this way**, and **how to talk through the design** in an architecture review or team walkthrough.

## System Overview

The project combines two complementary workflows over a shared Gemini (`gemini-3.5-flash-lite`) foundation:

1. **5-Node Documentation Pipeline (`uv` monorepo)**
   - `packages/core`: Shared configuration, `GeminiClientFactory` (`google-genai`), cache keys, and token/call tracking.
   - `packages/explainer`: Deterministic `Discover` and `Profile` nodes, Gemini-backed `Summarize` node, Markdown `Render` node (`OVERVIEW.md`, `ARCHITECTURE.md`, `FLOWS.md`, `CODE_EXPLAINED.md`, `GLOSSARY.md`), and `Verify` gate (including call-edge grounding checks).
2. **Interactive Drill-Down Explorer (FastAPI + UI)**
   - `backend/` + `frontend/`: Clickable Mermaid flowchart, breadcrumb navigation, recursive depth expansion, and file-scoped `/api/ask` Q&A.

```mermaid
flowchart LR
  Source["Local Folder or GitHub Repo"] --> Discover["1. Discover<br/>Walk & Layer Files"]
  Discover --> Profile["2. Profile (No LLM)<br/>pom.xml, Routes, Edges"]
  Profile --> Summarize["3. Summarize (Gemini)<br/>gemini-3.5-flash-lite + Cache"]
  Summarize --> Render["4. Render<br/>5 Markdown Docs"]
  Render --> Verify["5. Verify<br/>Classes, Endpoints, Edges, Mermaid"]
```

## Key Design Decisions

- **Deterministic profiling before LLM calls:** Reduces hallucinated endpoints/classes and keeps token usage predictable.
- **Gemini over Bedrock for local velocity:** Uses `GEMINI_API_KEY` and `GEMINI_MODEL=gemini-3.5-flash-lite` with zero AWS IAM/profile setup.
- **Private repo support without credential leakage:** `node_discover` passes `GITHUB_TOKEN` per-command via `http.extraHeader` and supports `--ref` branch/tag selection.
- **Commit-scoped caching & verification:** Prevents re-paying for unchanged files and flags ungrounded call edges during `Verify`.
