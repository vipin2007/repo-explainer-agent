from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from pathlib import Path

from explainer.models import CallEdge, EndpointInfo, EntityInfo, FileLayer, MavenProfile, RepoProfile

MAPPING_RE = re.compile(
    r"@(GetMapping|PostMapping|PutMapping|DeleteMapping|PatchMapping|RequestMapping)\s*(?:\(([^)]*)\))?"
)
METHOD_DEF_RE = re.compile(r"(?:public|protected|private)?\s+[\w<>[\],\s]+\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(")
CLASS_DEF_RE = re.compile(r"\b(?:public\s+)?(?:class|record|interface)\s+([A-Za-z_][A-Za-z0-9_]*)")
FIELD_INJECT_RE = re.compile(r"\b(?:private|protected)?\s*(?:final\s+)?([A-Z][A-Za-z0-9_]*)\s+[a-z_][A-Za-z0-9_]*\s*;")
TABLE_RE = re.compile(r"@Table\s*\([^)]*name\s*=\s*[\"']([^\"']+)[\"']", re.DOTALL)
DB_HINT_RE = re.compile(
    r"\b(JdbcTemplate|NamedParameterJdbcTemplate|EntityManager|JpaRepository|CrudRepository|save|findBy|queryFor)\b"
)


def _strip_ns(tag: str) -> str:
    return tag.split("}", 1)[-1] if "}" in tag else tag


def parse_pom_xml(pom_path: Path) -> MavenProfile:
    if not pom_path.exists():
        return MavenProfile()

    root = ET.fromstring(pom_path.read_text(encoding="utf-8", errors="replace"))
    group_id: str | None = None
    artifact_id: str | None = None
    java_version: str | None = None
    spring_boot_version: str | None = None
    dependencies: list[str] = []

    for child in root:
        tag = _strip_ns(child.tag)
        if tag == "groupId" and child.text:
            group_id = child.text.strip()
        elif tag == "artifactId" and child.text:
            artifact_id = child.text.strip()
        elif tag == "parent":
            parent_artifact = None
            parent_version = None
            for p in child:
                ptag = _strip_ns(p.tag)
                if ptag == "artifactId" and p.text:
                    parent_artifact = p.text.strip()
                elif ptag == "version" and p.text:
                    parent_version = p.text.strip()
            if parent_artifact and "spring-boot" in parent_artifact:
                spring_boot_version = f"{parent_artifact}:{parent_version}" if parent_version else parent_artifact
        elif tag == "properties":
            for prop in child:
                if _strip_ns(prop.tag) in {"java.version", "maven.compiler.release"} and prop.text:
                    java_version = prop.text.strip()
        elif tag == "dependencies":
            for dep in child:
                dep_g = dep_a = None
                for d in dep:
                    dtag = _strip_ns(d.tag)
                    if dtag == "groupId" and d.text:
                        dep_g = d.text.strip()
                    elif dtag == "artifactId" and d.text:
                        dep_a = d.text.strip()
                if dep_g and dep_a:
                    dependencies.append(f"{dep_g}:{dep_a}")

    return MavenProfile(
        group_id=group_id,
        artifact_id=artifact_id,
        java_version=java_version,
        spring_boot_version=spring_boot_version,
        dependencies=dependencies,
    )


def _extract_path_arg(raw_args: str) -> str:
    match = re.search(r"[\"']([^\"']+)[\"']", raw_args)
    return match.group(1) if match else "/"


def _http_method_from_annotation(ann: str, raw_args: str) -> str:
    if ann == "RequestMapping":
        m = re.search(r"RequestMethod\.([A-Z]+)", raw_args)
        return m.group(1) if m else "REQUEST"
    return ann.replace("Mapping", "").upper()


def profile_repository(profile: RepoProfile) -> RepoProfile:
    profile.maven = parse_pom_xml(profile.repo_root / "pom.xml")

    endpoints: list[EndpointInfo] = []
    call_edges: list[CallEdge] = []
    entities: list[EntityInfo] = []

    for item in profile.files:
        if not item.relative_path.endswith(".java"):
            continue
        content = (profile.repo_root / item.relative_path).read_text(encoding="utf-8", errors="replace")
        class_match = CLASS_DEF_RE.search(content)
        class_name = class_match.group(1) if class_match else Path(item.relative_path).stem

        if item.layer == FileLayer.CONTROLLER:
            lines = content.splitlines()
            for idx, line in enumerate(lines):
                m = MAPPING_RE.search(line)
                if not m:
                    continue
                http_method = _http_method_from_annotation(m.group(1), m.group(2) or "")
                path = _extract_path_arg(m.group(2) or "")
                window = "\n".join(lines[idx : idx + 4])
                handler_match = METHOD_DEF_RE.search(window)
                handler = handler_match.group(1) if handler_match else "unknownHandler"
                endpoints.append(
                    EndpointInfo(
                        http_method=http_method,
                        path=path,
                        handler_method=handler,
                        file_path=item.relative_path,
                    )
                )

        if item.layer in {FileLayer.CONTROLLER, FileLayer.SERVICE}:
            target_layer = FileLayer.SERVICE if item.layer == FileLayer.CONTROLLER else FileLayer.REPOSITORY
            for field_match in FIELD_INJECT_RE.finditer(content):
                field_type = field_match.group(1)
                if field_type.endswith(("Service", "Repository", "Dao", "Client")):
                    call_edges.append(
                        CallEdge(
                            source_layer=item.layer,
                            target_layer=target_layer,
                            source_class=class_name,
                            target_type=field_type,
                            file_path=item.relative_path,
                        )
                    )

        if "@Entity" in content or item.layer == FileLayer.ENTITY_DTO:
            table_match = TABLE_RE.search(content)
            hints = sorted(set(DB_HINT_RE.findall(content)))
            if "@Entity" in content or hints:
                entities.append(
                    EntityInfo(
                        name=class_name,
                        table_name=table_match.group(1) if table_match else None,
                        file_path=item.relative_path,
                        db_access_hints=hints,
                    )
                )

    profile.endpoints = endpoints
    profile.call_edges = call_edges
    profile.entities = entities
    return profile
