from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

from explainer.models import DiscoveredFile

JAVADOC_RE = re.compile(r"/\*\*(.*?)\*/", re.DOTALL)
ANNOTATION_RE = re.compile(r"@[A-Za-z_][A-Za-z0-9_]*(?:\([^)]*\))?")
CLASS_DECL_RE = re.compile(r"\b(?:public\s+)?(?:final\s+)?(?:class|interface|record|enum)\s+[A-Za-z0-9_<> extends,]+")
METHOD_SIG_RE = re.compile(
    r"(?:public|protected)\s+(?:static\s+)?[\w<>[\], ?]+\s+[A-Za-z_][A-Za-z0-9_]*\s*\([^)]*\)"
)


@dataclass(frozen=True)
class CompactDigest:
    file_path: str
    layer: str
    class_name: str
    annotations: list[str]
    signatures: list[str]
    javadoc_summary: str

    def to_prompt_dict(self) -> dict[str, object]:
        return {
            "file": self.file_path,
            "layer": self.layer,
            "class": self.class_name,
            "annotations": self.annotations[:8],
            "signatures": self.signatures[:12],
            "javadoc": self.javadoc_summary[:240],
        }


def build_compact_digest(repo_root: Path, item: DiscoveredFile) -> CompactDigest:
    path = repo_root / item.relative_path
    text = path.read_text(encoding="utf-8", errors="replace")

    class_match = CLASS_DECL_RE.search(text)
    class_decl = class_match.group(0).strip() if class_match else path.stem
    class_name = class_decl.split()[-1].split("<")[0]

    javadoc_match = JAVADOC_RE.search(text)
    javadoc_summary = " ".join(javadoc_match.group(1).split()) if javadoc_match else ""

    annotations = list(dict.fromkeys(ANNOTATION_RE.findall(text)))
    signatures = [" ".join(m.group(0).split()) for m in METHOD_SIG_RE.finditer(text)]

    return CompactDigest(
        file_path=item.relative_path,
        layer=item.layer.value,
        class_name=class_name,
        annotations=annotations,
        signatures=signatures,
        javadoc_summary=javadoc_summary,
    )
