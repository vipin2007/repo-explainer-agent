# Code Flow — Step-by-Step Walkthrough

Use this guide to trace the **exact execution order** from CLI invocation or browser click through LangGraph, Gemini, guardrails, verification, and caching.

## 1. 5-Node CLI & LangGraph Pipeline Flow

```mermaid
sequenceDiagram
    autonumber
    actor Dev as Developer / CLI
    participant CLI as explainer/cli.py
    participant LG as pipeline.py (LangGraph StateGraph)
    participant Disc as discover.py
    participant Prof as profile.py
    participant Sum as summarize.py + cache.py
    participant Gem as GeminiClientFactory (temp=0.15)
    participant Ren as render.py
    participant Ver as verify.py (Eval Gate)

    Dev->>CLI: python -m explainer --repo <path|slug> --out docs [--ref] [--layer] [--dry-run] [--refresh]
    CLI->>CLI: run_gemini_preflight() (repo exists, GEMINI_MODEL, GEMINI_API_KEY)
    alt GitHub repo
        CLI->>Disc: clone_github_repo(--depth 1, optional GITHUB_TOKEN)
    end
    alt --dry-run
        CLI->>LG: estimate_dry_run() -> prints file/token estimate, writes nothing
    else Full run
        CLI->>LG: build_explainer_graph(cfg, llm=factory, tracker).invoke(state)
        LG->>Disc: 1. discover_node -> discover_local_files() (skips IGNORED_DIRS)
        LG->>Prof: 2. profile_node -> parse_pom_xml(), endpoints, call_edges, entities
        LG->>Sum: 3. summarize_node -> SHA-256 cache lookup -> build_compact_digest()
        loop Uncached batches (max_batch_files, max_retries=2)
            Sum->>Gem: generate_text(prompt, temperature=0.15)
            Gem-->>Sum: JSON {"items": [...]} (or records GapRecord after 3 attempts)
        end
        LG->>Ren: 4. render_node -> writes 5 Markdown files (skips existing unless --refresh)
        LG->>Ver: 5. verify_node -> checks docs, Mermaid headers, grounded symbols, gaps
        Ver-->>CLI: DocVerificationReport (exit 0 if passed, exit 2 if errors)
    end
    CLI->>CLI: finally: delete temp clone dir
```

### Node-by-Node Code References

1. **Entry & Preflight (`packages/explainer/src/explainer/cli.py`)**
   - Parses `--repo`, `--ref`, `--out`, `--layer`, `--dry-run`, `--refresh`.
   - Calls `run_gemini_preflight()` before cloning or invoking any LLM.
   - Clones remote GitHub repos into a temp directory (`clone_github_repo`) and guarantees cleanup in `finally`.
2. **Node 1 — `discover_node` (`discover.py` -> `pipeline.py`)**
   - Walks the repo while pruning `IGNORED_DIRS` (`.git`, `node_modules`, `target`, `.venv`, `build`, `dist`, etc.).
   - Classifies every file into `FileLayer` (`controller`, `service`, `repository`, `entity-dto`, `config`, `test`, `other`).
3. **Node 2 — `profile_node` (`profile.py`) — 100% Deterministic (No LLM)**
   - Parses `pom.xml` (`parse_pom_xml`) for Java version, Spring Boot parent, and dependencies.
   - Extracts `@GetMapping`/`@PostMapping`/`@RequestMapping` routes (`EndpointInfo`), injected service/repository fields (`CallEdge`), and `@Entity`/`@Table` hints (`EntityInfo`).
4. **Node 3 — `summarize_node` (`summarize.py`, `digest.py`, `cache.py`, `prompts.py`)**
   - Filters non-test `.java` files (and optional `--layer`).
   - Computes `compute_file_hash(file_path, model_id, prompt_version)` (SHA-256). Cache hits increment `tracker.cache_hits` and skip Gemini.
   - Builds compact digests (`build_compact_digest`), chunks them by `config.max_batch_files`, and calls `_invoke_with_retries(llm, prompt, max_retries=2)` at **`temperature=0.15`**.
   - Parses JSON (`_parse_batch_response`), stores `ClassSummary` entries in `SummaryCache`, and logs failures as `GapRecord` items.
5. **Node 4 — `render_node` (`render.py`)**
   - Builds architecture (`flowchart TD`) and endpoint sequence (`sequenceDiagram`) Mermaid diagrams.
   - Writes `OVERVIEW.md`, `ARCHITECTURE.md`, `FLOWS.md`, `CODE_EXPLAINED.md`, and `GLOSSARY.md` under `<out>/<repo_name>/`, preserving existing files unless `--refresh` is set.
6. **Node 5 — `verify_node` (`verify.py`) — Runtime Eval Gate**
   - Verifies all 5 files exist, validates every ` ```mermaid ` fence header, cross-checks backticked symbols in `CODE_EXPLAINED.md` against `_collect_repo_identifiers(profile)`, and attaches `GapRecord` warnings.

---

## 2. Interactive Drill-Down Web Flow (`backend/` + `frontend/`)

```mermaid
sequenceDiagram
    autonumber
    actor User as Browser User
    participant UI as frontend/app.js
    participant API as backend/app.py (FastAPI)
    participant Agent as backend/agent.py + loader/indexer
    participant GH as raw.githubusercontent.com

    User->>UI: Enter repo (or pick Cached Repo) & click Explain Repo
    UI->>API: POST /api/explain {repo, ref, layer, dry_run}
    API->>Agent: explain_repo() -> load_repo_files() -> build_repo_index()
    Agent-->>UI: {overview, components, verification_status, estimated_tokens}
    UI->>UI: detectAppProfile() (Spring Boot / MFE / Python / Generic)
    UI->>UI: Render High-Level Mermaid + save to localStorage (v5, skipped if unavailable/404)

    User->>UI: Click any Component or File box in Mermaid
    UI->>UI: navigate(compId, file) -> replaces canvas diagram in place
    UI->>GH: fetchRawFile() -> extractCodeSymbols() (functions, endpoints, conditions, returns)
    UI->>UI: Build traceSteps & auto-populate detail under Functioning & Step-by-Step Trace
    UI->>API: POST /api/ask {repo, component, question}
    API->>Agent: answer_question() -> grounded snippet context -> Gemini
    Agent-->>UI: {answer, files} -> displayed inline + cached in code-graph notes
```

### Key Interactive Mechanics (`frontend/app.js`)
- **Stack-aware high-level map**: `detectAppProfile()` classifies the selected repo (`spring-boot`, `react-mfe`, `python-api`, `generic`) and orders non-empty backend components cleanly without empty placeholder boxes.
- **3-level in-place navigation**: Clicking a component box renders its files in the same canvas; clicking a file box renders its extracted functions/classes as clickable nodes (`<- Back`, `High-Level Flow`, `<- Prev`, `Next ->`).
- **Inline Functioning & Step-by-Step Trace**: Selecting a component or file renders a local summary immediately and triggers `explainWithAi()` (guarded by `state.explainSeq` against race conditions) directly under **Functioning & Step-by-Step Trace**.
- **Click-to-explain code elements**: Clicking any trace step, extracted symbol/condition/statement (filtered by `All`, `Functions / Methods`, `Classes / Endpoints`, `Conditions / Loops`, `Returns / Calls`), or individual source line sends a focused prompt to `POST /api/ask` and caches the answer in `localStorage` (`repo_explainer_arch_cache_v5`).
