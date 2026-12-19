from __future__ import annotations

import hashlib
import json
from pathlib import Path

from explainer.models import ClassSummary, FileLayer


def compute_file_hash(file_path: Path, model_id: str, prompt_version: str = "v1-gemini") -> str:
    digest = hashlib.sha256()
    digest.update(model_id.encode("utf-8"))
    digest.update(b"|")
    digest.update(prompt_version.encode("utf-8"))
    digest.update(b"|")
    digest.update(file_path.read_bytes())
    return digest.hexdigest()


class SummaryCache:
    def __init__(self, cache_dir: Path) -> None:
        self.cache_dir = cache_dir
        self.cache_dir.mkdir(parents=True, exist_ok=True)

    def _entry_path(self, cache_key: str) -> Path:
        return self.cache_dir / f"{cache_key}.json"

    def get(self, cache_key: str) -> ClassSummary | None:
        entry = self._entry_path(cache_key)
        if not entry.exists():
            return None
        payload = json.loads(entry.read_text(encoding="utf-8"))
        return ClassSummary(
            file_path=str(payload["file_path"]),
            layer=FileLayer(str(payload["layer"])),
            class_name=str(payload["class_name"]),
            role=str(payload["role"]),
            methods=list(payload.get("methods", [])),
            file_hash=str(payload.get("file_hash", "")),
        )

    def put(self, cache_key: str, summary: ClassSummary) -> None:
        entry = self._entry_path(cache_key)
        payload = {
            "file_path": summary.file_path,
            "layer": summary.layer.value,
            "class_name": summary.class_name,
            "role": summary.role,
            "methods": summary.methods,
            "file_hash": summary.file_hash,
        }
        entry.write_text(json.dumps(payload, indent=2), encoding="utf-8")
