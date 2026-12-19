from __future__ import annotations

from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path


class FileLayer(StrEnum):
    CONTROLLER = "controller"
    SERVICE = "service"
    REPOSITORY = "repository"
    ENTITY_DTO = "entity-dto"
    CONFIG = "config"
    TEST = "test"
    OTHER = "other"


@dataclass(frozen=True)
class DiscoveredFile:
    relative_path: str
    layer: FileLayer
    size_bytes: int


@dataclass(frozen=True)
class EndpointInfo:
    http_method: str
    path: str
    handler_method: str
    file_path: str


@dataclass(frozen=True)
class CallEdge:
    source_layer: FileLayer
    target_layer: FileLayer
    source_class: str
    target_type: str
    file_path: str


@dataclass(frozen=True)
class EntityInfo:
    name: str
    table_name: str | None
    file_path: str
    db_access_hints: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class MavenProfile:
    group_id: str | None = None
    artifact_id: str | None = None
    java_version: str | None = None
    spring_boot_version: str | None = None
    dependencies: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class ClassSummary:
    file_path: str
    layer: FileLayer
    class_name: str
    role: str
    methods: list[str] = field(default_factory=list)
    file_hash: str = ""


@dataclass(frozen=True)
class LayerSummary:
    layer: FileLayer
    file_count: int
    class_summaries: list[ClassSummary] = field(default_factory=list)


@dataclass(frozen=True)
class GapRecord:
    file_path: str
    layer: FileLayer
    reason: str
    attempts: int


@dataclass
class RepoProfile:
    repo_root: Path
    repo_name: str
    files: list[DiscoveredFile] = field(default_factory=list)
    maven: MavenProfile = field(default_factory=MavenProfile)
    endpoints: list[EndpointInfo] = field(default_factory=list)
    call_edges: list[CallEdge] = field(default_factory=list)
    entities: list[EntityInfo] = field(default_factory=list)
    class_summaries: list[ClassSummary] = field(default_factory=list)
    layer_summaries: list[LayerSummary] = field(default_factory=list)
    gaps: list[GapRecord] = field(default_factory=list)

    def files_by_layer(self, layer: FileLayer | None = None) -> list[DiscoveredFile]:
        if layer is None:
            return list(self.files)
        return [f for f in self.files if f.layer == layer]
