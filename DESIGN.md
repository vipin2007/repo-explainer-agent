# Design — 5-Node Repo Explainer Agent

## 1. End-to-End Pipeline Flow

```mermaid
flowchart LR
    Entry["CLI / FastAPI"] --> Discover["1. discover\nWalk & classify files"]
    Discover --> Profile["2. profile (No LLM)\npom.xml, endpoints, edges, entities"]
    Profile --> Summarize["3. summarize (Gemini)\nDigests + SHA-256 cache + retries"]
    Summarize --> Render["4. render\n5 Markdown docs (no silent overwrite)"]
    Render --> Verify["5. verify (Eval Gate)\nMermaid syntax + symbol grounding + gaps"]
```

## 2. LangGraph & LangChain Design

- **LangGraph (`packages/explainer/src/explainer/pipeline.py`, `langgraph_runner.py`)**:
  - `build_explainer_graph()` constructs a typed `StateGraph(GraphState)` with five nodes (`discover`, `profile`, `summarize`, `render`, `verify`) connected linearly from `START` to `END` and compiled via `graph.compile()`.
  - `build_pipeline_runner()` provides the same `StateGraph(ExplainerState)` wrapper for the legacy/FastAPI doc-generation runner.
  - If `langgraph` is not installed in a minimal local environment, both functions automatically fall back to a sequential runner exposing the same `.invoke(state)` interface.
- **Why Direct `google-genai` Instead of LangChain Wrappers**:
  - Rather than pulling in `langchain` / `langchain-google-genai`, LLM calls go through a lightweight `GeminiClientFactory` (`packages/core/src/core/gemini_factory.py`) implementing `GeminiTextClientProtocol`.
  - Benefits: direct access to `google.genai.types.GenerateContentConfig` (`temperature`, `response_mime_type="application/json"`), deterministic SHA-256 caching, zero-overhead token tracking (`TokenTracker`), and easy protocol-based mocking (`FakeGeminiClient`) in tests.
  - Because `summarize_repository` depends only on `GeminiTextClientProtocol`, a LangChain `ChatGoogleGenerativeAI` adapter can be plugged in without modifying any pipeline node.

## 3. Guardrails

| Guardrail | Where Enforced | Behavior |
| :--- | :--- | :--- |
| **Read-only target repos** | `discover.py`, `cli.py`, `graph.py` | Local repos are never mutated; GitHub clones use `git clone --depth 1` with `GIT_TERMINAL_PROMPT=0` and a 120s timeout in a temp folder removed in `finally`. |
| **Noise filtering** | `discover.py` (`IGNORED_DIRS`), `graph.py` (`SKIP_EXTS`) | Skips `.git`, `.venv`, `node_modules`, `target`, `build`, `dist`, `.gradle`, binary artifacts, and lockfiles. |
| **Deterministic grounding first** | `profile.py`, `prompts.py` | Extracts real classes, `@*Mapping` routes, `@Entity` tables, and `Controller -> Service -> Repository` edges before calling Gemini; prompt forbids inventing unindexed symbols. |
| **Bounded tokens & batching** | `digest.py`, `config.py`, `summarize.py` | Sends compact class digests (capped annotations/signatures/javadoc) batched by `EXPLAINER_MAX_BATCH_FILES` (default `18`) and `EXPLAINER_MAX_CHARS_PER_FILE` (default `2200`). |
| **SHA-256 content caching** | `cache.py`, `gemini_factory.py` | Keys cached summaries by `sha256(model_id | prompt_version | file_bytes)` so unchanged files trigger `0` LLM calls. |
| **Hard retry cap + gap logging** | `summarize.py` (`_invoke_with_retries`) | Caps retries at `max_retries=2` (3 total attempts). Failed batches record structured `GapRecord` entries instead of looping indefinitely. |
| **No silent overwrites** | `render.py` | `render_docs(..., refresh=False)` skips existing Markdown files unless `--refresh` is explicitly passed. |
| **Dry-run cost preview** | `pipeline.py` (`estimate_dry_run`), `cli.py` | `--dry-run` estimates files and input tokens (`~120` tokens per Java file) with zero LLM calls and zero disk writes. |
| **UI XSS, cache & race safety** | `frontend/app.js` | Escapes rendered source/symbols (`escapeHtml`), refuses to cache `unavailable` / 404 fallback payloads (`isUnavailableData`), and drops stale async AI responses via `state.explainSeq`. |

## 4. Verification & Eval Strategy

1. **Runtime Eval Gate (`packages/explainer/src/explainer/verify.py`)**:
   - **Completeness check**: Verifies all 5 artifacts exist (`OVERVIEW.md`, `ARCHITECTURE.md`, `FLOWS.md`, `CODE_EXPLAINED.md`, `GLOSSARY.md`).
   - **Mermaid syntax check**: Ensures every ` ```mermaid ` fence is non-empty and begins with `flowchart `, `graph `, or `sequenceDiagram`.
   - **Symbol grounding check**: Cross-checks backticked symbols in `CODE_EXPLAINED.md` against `_collect_repo_identifiers(profile)` and flags ungrounded symbols as warnings.
   - **Gap propagation**: Attaches any `GapRecord` failures from `summarize` to `DocVerificationReport`. CLI returns exit code `0` if `report.passed` (no `"error"` findings), or `2` otherwise.
2. **Offline Pytest Eval Suite (`tests/test_explainer_phase2.py` – `phase5.py`)**:
   - Deterministic fixture tests covering discovery/profiling accuracy, SHA-256 cache hit behavior, retry-cap gap recording with `FakeGeminiClient`, non-destructive rendering + verification pass gates, and preflight / `--dry-run` checks.

## 5. Temperature Configuration

Low temperatures are used intentionally so architectural summaries, JSON payloads, and code explanations remain deterministic and grounded in actual source symbols:

| Call Site | File | Temperature | Response Mode | Rationale |
| :--- | :--- | :--- | :--- | :--- |
| Batch class summarization | `packages/explainer/src/explainer/summarize.py` (`_invoke_with_retries`) | `0.15` | Structured JSON (`{"items": [...]}`) | Minimizes hallucinated method/class names and malformed JSON |
| Structured JSON generation | `packages/core/src/core/gemini_factory.py` (`generate_json`) | `0.15` (default) | `response_mime_type="application/json"` | Consistent schema adherence and Mermaid syntax |
| Free-text Q&A / explanations | `packages/core/src/core/gemini_factory.py` (`generate_text`) | `0.20` (default) | Plain text / Markdown | Slight phrasing flexibility while staying grounded in code snippets |
| Interactive `/api/explain` & `/api/ask` | `backend/agent.py` (`_call_gemini`) | Model default (pass `GenerateContentConfig(temperature=...)` to override) | Plain text | Fast interactive overview and component Q&A |
