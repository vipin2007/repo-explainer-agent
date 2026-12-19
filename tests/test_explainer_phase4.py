from __future__ import annotations

from pathlib import Path

from explainer.models import ClassSummary, DiscoveredFile, EndpointInfo, FileLayer, MavenProfile, RepoProfile
from explainer.render import render_docs
from explainer.verify import verify_rendered_docs


def test_render_respects_refresh_and_verify_passes(tmp_path: Path) -> None:
    repo_root = tmp_path / "demo-service"
    repo_root.mkdir()
    profile = RepoProfile(
        repo_root=repo_root,
        repo_name="demo-service",
        files=[DiscoveredFile("src/main/java/demo/OrderController.java", FileLayer.CONTROLLER, 120)],
        maven=MavenProfile(java_version="17", spring_boot_version="3.3.4"),
        endpoints=[EndpointInfo("GET", "/orders", "listOrders", "src/main/java/demo/OrderController.java")],
        class_summaries=[
            ClassSummary(
                file_path="src/main/java/demo/OrderController.java",
                layer=FileLayer.CONTROLLER,
                class_name="OrderController",
                role="Handles order HTTP requests.",
                methods=["listOrders()"],
            )
        ],
    )

    out_root = tmp_path / "docs"
    written = render_docs(profile, out_root, refresh=False)
    assert len(written) == 5

    doc_dir = out_root / "demo-service"
    (doc_dir / "OVERVIEW.md").write_text("custom keep", encoding="utf-8")
    skipped = render_docs(profile, out_root, refresh=False)
    assert skipped == []
    assert (doc_dir / "OVERVIEW.md").read_text(encoding="utf-8") == "custom keep"

    report = verify_rendered_docs(profile, doc_dir)
    assert report.passed is True
    assert report.errors == []
