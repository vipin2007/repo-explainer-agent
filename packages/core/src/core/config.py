from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class CoreConfig:
    gemini_api_key: str | None
    gemini_model: str
    cache_dir: Path
    max_batch_files: int
    max_chars_per_file: int


def get_config(repo_root: Path | None = None) -> CoreConfig:
    base = repo_root or Path(__file__).resolve().parents[4]
    raw_key = os.getenv("GEMINI_API_KEY")
    api_key = raw_key.strip() if raw_key and raw_key.strip() else None
    model = (os.getenv("GEMINI_MODEL") or "gemini-3.5-flash-lite").strip()
    cache_dir = Path(os.getenv("EXPLAINER_CACHE_DIR") or (base / ".cache"))
    return CoreConfig(
        gemini_api_key=api_key,
        gemini_model=model,
        cache_dir=cache_dir,
        max_batch_files=int(os.getenv("EXPLAINER_MAX_BATCH_FILES", "18")),
        max_chars_per_file=int(os.getenv("EXPLAINER_MAX_CHARS_PER_FILE", "2200")),
    )
