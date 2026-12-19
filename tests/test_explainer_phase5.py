from __future__ import annotations

from pathlib import Path

from explainer.cli import main, run_gemini_preflight
from explainer.pipeline import estimate_dry_run


def test_preflight_fails_when_repo_missing(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    res = run_gemini_preflight(str(tmp_path / "does-not-exist"), require_api_key=True)
    assert res.ok is False


def test_dry_run_writes_nothing(monkeypatch, tmp_path: Path, capsys) -> None:
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    repo = tmp_path / "sample-api"
    (repo / "src/main/java/demo/controller").mkdir(parents=True)
    (repo / "src/main/java/demo/controller/PingController.java").write_text(
        'public class PingController { @GetMapping("/ping") public String ping() { return "pong"; } }',
        encoding="utf-8",
    )
    out_dir = tmp_path / "docs"

    est = estimate_dry_run(repo, out_dir=out_dir)
    assert est.java_files_in_scope == 1
    assert est.estimated_input_tokens == 120

    rc = main(["--repo", str(repo), "--out", str(out_dir), "--dry-run"])
    assert rc == 0
    assert not out_dir.exists()
    assert "Dry-run for sample-api" in capsys.readouterr().out
