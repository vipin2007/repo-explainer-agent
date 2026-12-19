from __future__ import annotations

from pathlib import Path

from explainer.models import FileLayer, RepoProfile


def _sanitize_mermaid_id(value: str) -> str:
    cleaned = "".join(ch if ch.isalnum() else "_" for ch in value)
    return cleaned or "Node"


def build_architecture_mermaid(profile: RepoProfile) -> str:
    lines = ["flowchart TD"]
    layers = [
        FileLayer.CONTROLLER,
        FileLayer.SERVICE,
        FileLayer.REPOSITORY,
        FileLayer.ENTITY_DTO,
    ]
    present = [layer for layer in layers if profile.files_by_layer(layer)]
    for layer in present:
        node_id = _sanitize_mermaid_id(layer.value)
        count = len(profile.files_by_layer(layer))
        lines.append(f'    {node_id}["{layer.value} ({count})"]')

    seen_edges: set[tuple[str, str]] = set()
    for edge in profile.call_edges:
        src = _sanitize_mermaid_id(edge.source_layer.value)
        dst = _sanitize_mermaid_id(edge.target_layer.value)
        if src != dst and (src, dst) not in seen_edges:
            seen_edges.add((src, dst))
            lines.append(f"    {src} --> {dst}")

    if len(lines) == 1:
        lines.append('    Repo["Repository"]')
    return "\n".join(lines)


def build_flows_mermaid(profile: RepoProfile) -> str:
    if not profile.endpoints:
        return "sequenceDiagram\n    Client->>App: Request\n    App-->>Client: Response"

    blocks: list[str] = []
    for ep in profile.endpoints[:8]:
        handler_id = _sanitize_mermaid_id(ep.handler_method)
        block = [
            "sequenceDiagram",
            "    autonumber",
            "    actor Client",
            f"    Client->>Controller: {ep.http_method} {ep.path}",
            f"    Controller->>Service: {handler_id}()",
            "    Service-->>Controller: Result",
            "    Controller-->>Client: HTTP Response",
        ]
        blocks.append("\n".join(block))
    return "\n\n".join(blocks)


def render_docs(
    profile: RepoProfile,
    out_root: Path,
    *,
    refresh: bool = False,
    glossary_terms: dict[str, str] | None = None,
) -> list[Path]:
    target_dir = out_root / profile.repo_name
    target_dir.mkdir(parents=True, exist_ok=True)

    arch_diagram = build_architecture_mermaid(profile)
    flows_diagram = build_flows_mermaid(profile)

    summary_by_file = {s.file_path: s for s in profile.class_summaries}
    code_lines = ["# Code Explained", ""]
    for item in profile.files:
        if not item.relative_path.endswith(".java"):
            continue
        summary = summary_by_file.get(item.relative_path)
        class_label = summary.class_name if summary else Path(item.relative_path).stem
        role = summary.role if summary else f"Discovered in `{item.layer.value}` layer."
        code_lines.append(f"## `{class_label}` (`{item.relative_path}`)")
        code_lines.append(f"- Role: {role}")
        if summary and summary.methods:
            for sig in summary.methods:
                code_lines.append(f"- Method: `{sig}`")
        code_lines.append("")

    terms = glossary_terms or {
        "Controller": "HTTP entry layer that maps requests to service calls.",
        "Service": "Business logic layer coordinating transactions and repositories.",
        "Repository": "Persistence boundary abstracting database queries.",
    }
    glossary_lines = ["# Glossary", ""] + [f"- **{k}**: {v}" for k, v in terms.items()]

    artifacts: dict[str, str] = {
        "OVERVIEW.md": "\n".join([
            f"# {profile.repo_name} — Overview",
            "",
            f"- Java version: `{profile.maven.java_version or 'unknown'}`",
            f"- Spring Boot: `{profile.maven.spring_boot_version or 'unknown'}`",
            f"- Endpoints detected: `{len(profile.endpoints)}`",
            f"- Entities detected: `{len(profile.entities)}`",
            f"- Gaps recorded: `{len(profile.gaps)}`",
        ]) + "\n",
        "ARCHITECTURE.md": "\n".join([
            f"# {profile.repo_name} — Architecture",
            "",
            "```mermaid",
            arch_diagram,
            "```",
        ]) + "\n",
        "FLOWS.md": "\n".join([
            f"# {profile.repo_name} — Flows",
            "",
            "```mermaid",
            flows_diagram,
            "```",
        ]) + "\n",
        "CODE_EXPLAINED.md": "\n".join(code_lines),
        "GLOSSARY.md": "\n".join(glossary_lines) + "\n",
    }

    written: list[Path] = []
    for filename, content in artifacts.items():
        dest = target_dir / filename
        if dest.exists() and not refresh:
            continue
        dest.write_text(content, encoding="utf-8")
        written.append(dest)
    return written
