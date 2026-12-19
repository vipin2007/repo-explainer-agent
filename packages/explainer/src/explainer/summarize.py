from __future__ import annotations

import json
import re
from collections.abc import Callable
from typing import Protocol

from core.config import CoreConfig
from core.gemini_factory import TokenTracker
from explainer.cache import SummaryCache, compute_file_hash
from explainer.digest import CompactDigest, build_compact_digest
from explainer.models import ClassSummary, DiscoveredFile, FileLayer, GapRecord, LayerSummary, RepoProfile
from explainer.prompts import build_summary_prompt

JSON_BLOCK_RE = re.compile(r"\{.*\}", re.DOTALL)


class GeminiTextClientProtocol(Protocol):
    def generate_text(self, prompt: str, *, temperature: float = 0.2) -> str: ...


def _estimate_tokens(text: str) -> int:
    return max(1, len(text) // 4)


def _chunk_items(items: list[DiscoveredFile], batch_size: int) -> list[list[DiscoveredFile]]:
    size = max(1, batch_size)
    return [items[i : i + size] for i in range(0, len(items), size)]


def _parse_batch_response(raw_text: str) -> list[dict[str, object]]:
    match = JSON_BLOCK_RE.search(raw_text)
    if not match:
        raise ValueError("Model output did not contain a JSON object.")
    parsed = json.loads(match.group(0))
    items = parsed.get("items")
    if not isinstance(items, list):
        raise ValueError("JSON payload missing 'items' list.")
    return items


def _invoke_with_retries(
    llm: GeminiTextClientProtocol,
    prompt: str,
    max_retries: int,
) -> tuple[str, int]:
    last_err: Exception | None = None
    attempts = 0
    for attempt in range(1, max_retries + 2):
        attempts = attempt
        try:
            text = llm.generate_text(prompt, temperature=0.15)
            return text, attempts
        except Exception as exc:
            last_err = exc
    raise RuntimeError(f"Gemini batch failed after {attempts} attempts: {last_err}") from last_err


def summarize_repository(
    profile: RepoProfile,
    config: CoreConfig,
    *,
    llm: GeminiTextClientProtocol,
    tracker: TokenTracker | None = None,
    layer_filter: FileLayer | None = None,
    cache: SummaryCache | None = None,
    digest_builder: Callable = build_compact_digest,
    max_retries: int = 2,
) -> RepoProfile:
    summary_cache = cache or SummaryCache(config.cache_dir / "summaries")
    token_tracker = tracker or TokenTracker()

    candidates = [
        f
        for f in profile.files
        if f.relative_path.endswith(".java")
        and f.layer != FileLayer.TEST
        and (layer_filter is None or f.layer == layer_filter)
    ]

    cached_by_file: dict[str, ClassSummary] = {}
    uncached_by_layer: dict[FileLayer, list[tuple[DiscoveredFile, str, CompactDigest]]] = {}

    for item in candidates:
        file_hash = compute_file_hash(profile.repo_root / item.relative_path, config.gemini_model)
        cache_key = f"{item.layer.value}_{file_hash[:16]}"
        hit = summary_cache.get(cache_key)
        if hit is not None and hit.file_hash == file_hash:
            cached_by_file[item.relative_path] = hit
            token_tracker.cache_hits += 1
            continue

        digest = digest_builder(profile.repo_root, item)
        uncached_by_layer.setdefault(item.layer, []).append((item, file_hash, digest))

    gaps: list[GapRecord] = list(profile.gaps)

    for layer, entries in uncached_by_layer.items():
        items_only = [e[0] for e in entries]
        hash_map = {e[0].relative_path: e[1] for e in entries}
        digest_map = {e[0].relative_path: e[2] for e in entries}

        for batch in _chunk_items(items_only, config.max_batch_files):
            payload = [digest_map[f.relative_path].to_prompt_dict() for f in batch]
            prompt = build_summary_prompt(
                state=type("StateView", (), {
                    "repo_name": profile.repo_name,
                    "dependencies": profile.maven.dependencies,
                    "endpoints": [e.__dict__ for e in profile.endpoints],
                    "entities": [e.name for e in profile.entities],
                    "call_edges": [e.__dict__ for e in profile.call_edges],
                    "classes_found": [s.class_name for s in cached_by_file.values()] + [d.class_name for d in digest_map.values()],
                })(),
                layer_digests={layer.value: json.dumps(payload)},
            )

            try:
                raw_text, attempts = _invoke_with_retries(llm, prompt, max_retries=max_retries)
                parsed_items = _parse_batch_response(raw_text)
                token_tracker.record_call(config.gemini_model, len(prompt), len(raw_text))
            except Exception as exc:
                for f in batch:
                    gaps.append(
                        GapRecord(
                            file_path=f.relative_path,
                            layer=layer,
                            reason=str(exc),
                            attempts=max_retries + 1,
                        )
                    )
                continue

            by_path = {str(entry.get("file", "")): entry for entry in parsed_items if isinstance(entry, dict)}
            for f in batch:
                row = by_path.get(f.relative_path)
                if not row:
                    gaps.append(
                        GapRecord(
                            file_path=f.relative_path,
                            layer=layer,
                            reason="Missing item in batch Gemini response.",
                            attempts=attempts,
                        )
                    )
                    continue

                methods_raw = row.get("methods", [])
                methods = [str(m) for m in methods_raw] if isinstance(methods_raw, list) else []
                summary = ClassSummary(
                    file_path=f.relative_path,
                    layer=layer,
                    class_name=str(row.get("class_name") or digest_map[f.relative_path].class_name),
                    role=str(row.get("role", "")),
                    methods=methods,
                    file_hash=hash_map[f.relative_path],
                )
                cached_by_file[f.relative_path] = summary
                summary_cache.put(f"{layer.value}_{hash_map[f.relative_path][:16]}", summary)

    all_summaries = [cached_by_file[f.relative_path] for f in candidates if f.relative_path in cached_by_file]
    layers_present = sorted({f.layer for f in candidates}, key=lambda l: l.value)
    layer_summaries = [
        LayerSummary(
            layer=layer,
            file_count=sum(1 for f in candidates if f.layer == layer),
            class_summaries=[s for s in all_summaries if s.layer == layer],
        )
        for layer in layers_present
    ]

    profile.class_summaries = all_summaries
    profile.layer_summaries = layer_summaries
    profile.gaps = gaps
    return profile
