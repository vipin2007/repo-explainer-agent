# Design — 5-Node Repo Explainer Agent

## Pipeline Flow
```mermaid
flowchart LR
    CLI["CLI / LangGraph StateGraph"] --> Discover["1. discover"]
    Discover --> Profile["2. profile (deterministic)"]
    Profile --> Summarize["3. summarize (Gemini + hash cache)"]
    Summarize --> Render["4. render (docs/<repo>/)"]
    Render --> Verify["5. verify (symbols + Mermaid)"]
```

## Guardrails
- **Target repo is read-only:** GitHub clones use shallow temp directories that are deleted in `finally`.
- **No silent overwrites:** `render_docs` skips existing Markdown files unless `--refresh` is passed.
- **Bounded LLM work:** Batched compact digests, SHA-256 caching, and a hard retry cap (`max_retries=2`) recording gaps instead of looping.
