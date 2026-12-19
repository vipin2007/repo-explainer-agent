from __future__ import annotations

import ast
import json
from pathlib import Path

from core.config import CoreConfig
from core.gemini_factory import TokenTracker
from explainer.cache import SummaryCache
from explainer.discover import discover_local_files
from explainer.models import FileLayer, RepoProfile
from explainer.summarize import summarize_repository


class FakeGeminiClient:
    def __init__(self, fail_times: int = 0) -> None:
        self.calls = 0
        self.fail_times = fail_times

    def generate_text(self, prompt: str, *, temperature: float = 0.2) -> str:
        self.calls += 1
        if self.calls <= self.fail_times:
            raise TimeoutError("simulated Gemini timeout")
        marker = "- Layer digests: "
        raw_section = prompt.split(marker, 1)[1].splitlines()[0]
        layer_map = ast.literal_eval(raw_section)
        first_json = next(iter(layer_map.values()))
        digests = json.loads(first_json)
        items = [
            {
                "file": d["file"],
                "class_name": d["class"],
                "role": f"Handles {d['layer']} logic.",
                "methods": d["signatures"][:2],
            }
            for d in digests
        ]
        return json.dumps({"items": items})


def _make_config(tmp_path: Path, max_batch_files: int = 2) -> CoreConfig:
    return CoreConfig(
        gemini_api_key="test-key",
        gemini_model="gemini-3.5-flash-lite",
        cache_dir=tmp_path / "cache",
        max_batch_files=max_batch_files,
        max_chars_per_file=2000,
    )


def test_summarize_caches_unchanged_files(tmp_path: Path) -> None:
    src = tmp_path / "src/main/java/demo/service"
    src.mkdir(parents=True)
    (src / "OrderService.java").write_text(
        "/** Order business logic. */\npublic class OrderService {\n  public String find() { return \"ok\"; }\n}\n",
        encoding="utf-8",
    )

    files = discover_local_files(tmp_path)
    profile = RepoProfile(repo_root=tmp_path, repo_name="demo", files=files)
    cfg = _make_config(tmp_path)
    cache = SummaryCache(cfg.cache_dir / "summaries")
    tracker = TokenTracker()
    llm = FakeGeminiClient()

    summarize_repository(profile, cfg, llm=llm, tracker=tracker, cache=cache)
    assert llm.calls == 1
    assert len(profile.gaps) == 0
    assert len(profile.class_summaries) == 1

    profile_2 = RepoProfile(repo_root=tmp_path, repo_name="demo", files=files)
    summarize_repository(profile_2, cfg, llm=llm, tracker=tracker, cache=cache)
    assert llm.calls == 1
    assert tracker.cache_hits == 1


def test_summarize_records_gaps_after_max_retries(tmp_path: Path) -> None:
    src = tmp_path / "src/main/java/demo/controller"
    src.mkdir(parents=True)
    (src / "OrderController.java").write_text(
        "public class OrderController {\n  public String ok() { return \"ok\"; }\n}\n",
        encoding="utf-8",
    )

    files = discover_local_files(tmp_path)
    profile = RepoProfile(repo_root=tmp_path, repo_name="demo", files=files)
    cfg = _make_config(tmp_path)
    cache = SummaryCache(cfg.cache_dir / "summaries")
    llm = FakeGeminiClient(fail_times=10)

    summarize_repository(profile, cfg, llm=llm, cache=cache, max_retries=2)
    assert llm.calls == 3
    assert len(profile.class_summaries) == 0
    assert len(profile.gaps) == 1
    assert profile.gaps[0].layer == FileLayer.CONTROLLER
