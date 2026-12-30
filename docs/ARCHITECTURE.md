# Architecture — Repo Explainer Agent

This document explains **what exists in the repository**, **how the 5-node pipeline and interactive UI fit together**, and **how LangGraph, LangChain, guardrails, evals, and LLM temperature are implemented**.

## 1. System Overview

The workspace combines two complementary modes over a shared Gemini foundation (`gemini-3.5-flash-lite` by default):

1. **5-Node Documentation Pipeline (`packages/core` + `packages/explainer`)**
   - `packages/core`: Environment config (`CoreConfig`), `GeminiClientFactory` (`google-genai`), SHA-256 response cache, and `TokenTracker`.
   - `packages/explainer`: Deterministic `discover` and `profile` nodes, batched Gemini `summarize` node with file-hash caching, non-destructive `render` node (`OVERVIEW.md`, `ARCHITECTURE.md`, `FLOWS.md`, `CODE_EXPLAINED.md`, `GLOSSARY.md`), and `verify` eval gate.
2. **Interactive Architecture & Code-Flow Explorer (`backend/` + `frontend/`)**
   - `backend/app.py`, `loader.py`, `indexer.py`, `agent.py`: FastAPI server exposing `POST /api/explain`, `POST /api/ask`, and `POST /api/generate-docs`, with `.env` autoloading and in-memory `RepoIndex` caching.
   - `frontend/index.html`, `frontend/app.js`: Single-canvas dark-slate Mermaid studio with stack-aware profiling (**Spring Boot**, **Frontend / MFE**, **Python Service**, **Application**), 3-level in-place drill-down (`High-Level -> Component -> File`), inline **Functioning & Step-by-Step Trace**, click-to-explain code symbol/line inspector, and `localStorage` code-graph caching (`v5`).

```mermaid
flowchart LR
    subgraph Client["User Entrypoints"]
        CLI["CLI: python -m explainer"]
        UI["Web UI: frontend/index.html + app.js"]
    end

    subgraph Pipeline["5-Node LangGraph Pipeline (packages/explainer)"]
        D["1. discover\nWalk & classify layers"]
        P["2. profile (No LLM)\npom.xml, routes, edges, entities"]
        S["3. summarize (Gemini)\nCompact digests + SHA-256 cache"]
        R["4. render\n5 Markdown docs"]
        V["5. verify (Eval Gate)\nMermaid + symbols + gaps"]
        D --> P --> S --> R --> V
    end

    subgraph WebAPI["Interactive FastAPI Backend (backend/)"]
        EX["POST /api/explain\nloader -> indexer -> agent"]
        ASK["POST /api/ask\nScoped component/symbol Q&A"]
        GEN["POST /api/generate-docs\nRuns 5-node pipeline"]
    end

    subgraph Core["Shared LLM & Cache Layer (packages/core)"]
        CFG["CoreConfig (.env / env vars)"]
        GF["GeminiClientFactory (google-genai)\ntemp=0.15 JSON | temp=0.20 text"]
        TT["TokenTracker + .cache/"]
    end

    CLI --> D
    UI --> EX
    UI --> ASK
    GEN --> D
    S --> GF
    EX --> GF
    ASK --> GF
    GF --> CFG
    GF --> TT
```

## 2. How LangGraph & LangChain Work Here

### LangGraph (Orchestration)
- Implemented in `packages/explainer/src/explainer/pipeline.py` (`build_explainer_graph`) and `packages/explainer/src/explainer/langgraph_runner.py` (`build_pipeline_runner`).
- Uses `langgraph.graph.StateGraph` over a typed state contract (`GraphState` `TypedDict` in `pipeline.py`; `ExplainerState` Pydantic model in `langgraph_runner.py`).
- Registers all five nodes (`discover`, `profile`, `summarize`, `render`, `verify`) and wires explicit edges `START -> discover -> profile -> summarize -> render -> verify -> END`, returning `graph.compile()`.
- **Graceful fallback**: If `langgraph` is not installed, `build_explainer_graph` returns a lightweight `_SequentialApp` with the exact same `.invoke(state)` API so CLI and tests run anywhere without dependency friction.

### LangChain (Intentional Minimalism)
- The codebase does **not** depend on `langchain` or `langchain-google-genai` at runtime.
- Instead, `packages/core/src/core/gemini_factory.py` wraps the official `google-genai` SDK behind a narrow `GeminiTextClientProtocol` (`generate_text(prompt, *, temperature=...)`).
- This keeps cold starts fast, gives direct control over `types.GenerateContentConfig`, avoids hidden prompt/retry abstractions, and lets tests inject `FakeGeminiClient` cleanly. Any LangChain `BaseChatModel` can still be adapted to `GeminiTextClientProtocol` if multi-provider routing is added later.

## 3. Guardrails Architecture

- **Read-Only Repository Handling**: Local folders are never modified; remote GitHub repos are cloned with `git clone --depth 1`, `GIT_TERMINAL_PROMPT=0`, and a 120-second timeout into temp directories cleaned up in `finally`.
- **Deterministic Profiling Before Generation**: `discover.py` filters build/vendor directories (`.git`, `node_modules`, `target`, `.venv`, `build`, `dist`); `profile.py` extracts ground-truth Maven coordinates, Spring `@*Mapping` endpoints, `@Entity` tables, and `Controller -> Service -> Repository` call edges before any LLM call.
- **Anti-Hallucination Prompting**: `prompts.py` instructs Gemini strictly not to invent class names, endpoints, or files absent from the deterministic profile.
- **Cost & Loop Bounds**:
  - `digest.py` strips files down to compact class/annotation/signature/javadoc digests.
  - `config.py` bounds batch sizes (`EXPLAINER_MAX_BATCH_FILES=18`, `EXPLAINER_MAX_CHARS_PER_FILE=2200`).
  - `cache.py` hashes `(model_id | prompt_version | file_bytes)` with SHA-256 so unchanged files incur `0` LLM calls.
  - `summarize.py` enforces `max_retries=2` (3 attempts max) and logs failures into `GapRecord` objects instead of infinite retries.
  - `cli.py` supports `--dry-run` (0 LLM calls, 0 writes) and `render.py` refuses to overwrite existing docs unless `--refresh` is passed.
- **Frontend Safety**: `frontend/app.js` escapes HTML (`escapeHtml`), skips caching failed/404 fallback payloads (`isUnavailableData`), and prevents out-of-order async AI responses with a monotonic sequence guard (`state.explainSeq`).

## 4. Verification & Evaluation (Evals)

- **Inline Pipeline Eval Gate (`verify.py` & `graph.py`)**:
  - Checks all 5 expected Markdown files exist.
  - Validates every ` ```mermaid ` code block is non-empty and has a supported header (`flowchart `, `graph `, `sequenceDiagram`).
  - Audits backticked class/symbol tokens in `CODE_EXPLAINED.md` against `_collect_repo_identifiers(profile)` to surface potential hallucinations as warnings.
  - Aggregates `GapRecord` items from failed LLM batches into `DocVerificationReport(passed=not has_errors, findings=...)`.
- **Offline Regression Eval Suite (`tests/test_explainer_phase2.py` – `phase5.py`)**:
  - Evaluates deterministic discovery/profiling accuracy on a Spring Boot fixture repo, SHA-256 cache reuse, retry-cap/gap recording, non-destructive rendering, verification pass criteria, preflight validation, and `--dry-run` token estimates.

## 5. Temperature Strategy

| Workflow | Location | Temperature | Why |
| :--- | :--- | :--- | :--- |
| Batch class JSON summaries | `packages/explainer/src/explainer/summarize.py` | `0.15` | High determinism for strict JSON parsing and faithful symbol citations |
| Structured JSON helper | `packages/core/src/core/gemini_factory.py` (`generate_json`) | `0.15` (default) | Prevents schema drift and broken Mermaid syntax |
| Scoped text explanations | `packages/core/src/core/gemini_factory.py` (`generate_text`) | `0.20` (default) | Natural engineering prose while staying anchored to provided code |
| Interactive `/api/explain` & `/api/ask` | `backend/agent.py` (`_call_gemini`) | Model default (configurable via `GenerateContentConfig`) | Fast interactive summaries and ad-hoc developer Q&A |
