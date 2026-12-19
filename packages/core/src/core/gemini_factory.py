from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from pathlib import Path

from google import genai
from google.genai import types

from core.config import CoreConfig, get_config


@dataclass
class TokenTracker:
    calls: int = 0
    estimated_input_chars: int = 0
    estimated_output_chars: int = 0
    cache_hits: int = 0
    models_used: list[str] = field(default_factory=list)

    def record_call(self, model: str, prompt_chars: int, output_chars: int) -> None:
        self.calls += 1
        self.estimated_input_chars += prompt_chars
        self.estimated_output_chars += output_chars
        if model not in self.models_used:
            self.models_used.append(model)


class GeminiClientFactory:
    def __init__(self, config: CoreConfig | None = None) -> None:
        self.config = config or get_config()
        if not self.config.gemini_api_key:
            raise RuntimeError(
                "Missing GEMINI_API_KEY environment variable. "
                "Set it in your shell before running the explainer."
            )
        self.client = genai.Client(api_key=self.config.gemini_api_key)
        self.config.cache_dir.mkdir(parents=True, exist_ok=True)
        self.tracker = TokenTracker()

    def generate_json(
        self,
        prompt: str,
        *,
        cache_key: str | None = None,
        temperature: float = 0.15,
    ) -> dict:
        cache_file = self._cache_path(cache_key) if cache_key else None
        if cache_file and cache_file.exists():
            self.tracker.cache_hits += 1
            return json.loads(cache_file.read_text(encoding="utf-8"))

        response = self.client.models.generate_content(
            model=self.config.gemini_model,
            contents=prompt,
            config=types.GenerateContentConfig(
                temperature=temperature,
                response_mime_type="application/json",
            ),
        )
        raw_text = response.text or "{}"
        self.tracker.record_call(self.config.gemini_model, len(prompt), len(raw_text))
        parsed = json.loads(raw_text)

        if cache_file:
            cache_file.write_text(json.dumps(parsed, indent=2), encoding="utf-8")
        return parsed

    def generate_text(self, prompt: str, *, temperature: float = 0.2) -> str:
        response = self.client.models.generate_content(
            model=self.config.gemini_model,
            contents=prompt,
            config=types.GenerateContentConfig(temperature=temperature),
        )
        text = response.text or ""
        self.tracker.record_call(self.config.gemini_model, len(prompt), len(text))
        return text

    def _cache_path(self, cache_key: str) -> Path:
        digest = hashlib.sha256(cache_key.encode("utf-8")).hexdigest()[:16]
        return self.config.cache_dir / f"gemini_{digest}.json"
