from __future__ import annotations

from explainer.state import ExplainerState

PROMPTS_VERSION = "v1-gemini-3.5-flash-lite"


def build_summary_prompt(state: ExplainerState, layer_digests: dict[str, list[str]]) -> str:
    return f"""
You are a principal software architect generating grounded documentation for repository "{state.repo_name}".
Follow every rule strictly:
- Do NOT invent class names, endpoints, or files that are not in the deterministic profile.
- Produce concise, clear engineering explanations suitable for onboarding and architecture reviews.
- Return STRICT JSON with keys:
  - "overview_summary": string (3-5 sentences)
  - "flow_steps": array of strings (ordered end-to-end request/data flow)
  - "module_summaries": object mapping layer/module name -> concise explanation
  - "glossary": object mapping domain/framework term -> short definition
  - "mermaid_architecture": valid Mermaid `flowchart TD` string (alphanumeric node IDs only)
  - "mermaid_flows": valid Mermaid `sequenceDiagram` string for primary endpoint/call path

Deterministic Profile:
- Dependencies: {state.dependencies[:30]}
- Endpoints: {state.endpoints[:30]}
- Entities: {state.entities[:30]}
- Call edges: {state.call_edges[:40]}
- Classes: {state.classes_found[:60]}
- Layer digests: {layer_digests}
"""
