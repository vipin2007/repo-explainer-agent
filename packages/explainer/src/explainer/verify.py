from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path

from explainer.models import RepoProfile

BACKTICK_SYMBOL_RE = re.compile(r"`([A-Za-z_][A-Za-z0-9_]*(?:\(\))?)`")
MERMAID_BLOCK_RE = re.compile(r"```mermaid\s*(.*?)```", re.DOTALL)


@dataclass
class VerificationFinding:
    doc_name: str
    severity: str  # "error" | "warning"
    message: str


@dataclass
class DocVerificationReport:
    passed: bool
    findings: list[VerificationFinding] = field(default_factory=list)

    @property
    def errors(self) -> list[VerificationFinding]:
        return [f for f in self.findings if f.severity == "error"]


def _collect_repo_identifiers(profile: RepoProfile) -> set[str]:
    known: set[str] = {profile.repo_name}
    for f in profile.files:
        known.add(Path(f.relative_path).stem)
    for ep in profile.endpoints:
        known.add(ep.handler_method)
    for edge in profile.call_edges:
        known.add(edge.source_class)
        known.add(edge.target_type)
    for ent in profile.entities:
        known.add(ent.name)
    for s in profile.class_summaries:
        known.add(s.class_name)
    return {k for k in known if k}


def _validate_mermaid_blocks(text: str, doc_name: str, findings: list[VerificationFinding]) -> None:
    for block in MERMAID_BLOCK_RE.findall(text):
        stripped = block.strip()
        if not stripped:
            findings.append(VerificationFinding(doc_name, "error", "Empty Mermaid block."))
            continue
        first_line = stripped.splitlines()[0].strip()
        if not first_line.startswith(("flowchart ", "graph ", "sequenceDiagram")):
            findings.append(
                VerificationFinding(doc_name, "error", f"Unsupported Mermaid header: {first_line}")
            )


def verify_rendered_docs(profile: RepoProfile, doc_dir: Path) -> DocVerificationReport:
    findings: list[VerificationFinding] = []
    known_ids = _collect_repo_identifiers(profile)

    expected = [
        "OVERVIEW.md",
        "ARCHITECTURE.md",
        "FLOWS.md",
        "CODE_EXPLAINED.md",
        "GLOSSARY.md",
    ]
    for name in expected:
        path = doc_dir / name
        if not path.exists():
            findings.append(VerificationFinding(name, "error", f"Missing generated doc: {name}"))
            continue
        content = path.read_text(encoding="utf-8")
        _validate_mermaid_blocks(content, name, findings)

        if name == "CODE_EXPLAINED.md":
            for match in BACKTICK_SYMBOL_RE.finditer(content):
                token = match.group(1).removesuffix("()")
                if token.endswith(".java") or "/" in token:
                    continue
                if token[:1].isupper() and token not in known_ids:
                    findings.append(
                        VerificationFinding(
                            name,
                            "warning",
                            f"Class/symbol '{token}' not found in deterministic repo index.",
                        )
                    )

    if profile.gaps:
        for gap in profile.gaps:
            findings.append(
                VerificationFinding(
                    "CODE_EXPLAINED.md",
                    "warning",
                    f"Summarization gap on {gap.file_path}: {gap.reason}",
                )
            )

    has_errors = any(f.severity == "error" for f in findings)
    return DocVerificationReport(passed=not has_errors, findings=findings)
