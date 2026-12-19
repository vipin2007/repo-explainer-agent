from __future__ import annotations

from pathlib import Path

from explainer.discover import discover_local_files
from explainer.models import FileLayer, RepoProfile
from explainer.profile import profile_repository


def _build_fixture_repo(tmp_path: Path) -> Path:
    (tmp_path / "pom.xml").write_text(
        """<project>
  <groupId>com.example</groupId>
  <artifactId>demo-service</artifactId>
  <parent>
    <artifactId>spring-boot-starter-parent</artifactId>
    <version>3.3.4</version>
  </parent>
  <properties>
    <java.version>17</java.version>
  </properties>
  <dependencies>
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
  </dependencies>
</project>""",
        encoding="utf-8",
    )

    src_main = tmp_path / "src/main/java/com/example/demo"
    (src_main / "controller").mkdir(parents=True)
    (src_main / "service").mkdir(parents=True)
    (src_main / "repository").mkdir(parents=True)
    (src_main / "entity").mkdir(parents=True)
    (tmp_path / "target/classes").mkdir(parents=True)
    (tmp_path / ".git").mkdir(parents=True)
    (tmp_path / "node_modules/pkg").mkdir(parents=True)

    (src_main / "controller/OrderController.java").write_text(
        """package com.example.demo.controller;
public class OrderController {
    private final OrderService orderService;
    @GetMapping("/orders")
    public String listOrders() { return "ok"; }
}""",
        encoding="utf-8",
    )
    (src_main / "service/OrderService.java").write_text(
        """package com.example.demo.service;
public class OrderService {
    private final OrderRepository orderRepository;
}""",
        encoding="utf-8",
    )
    (src_main / "repository/OrderRepository.java").write_text(
        """package com.example.demo.repository;
public interface OrderRepository extends JpaRepository<OrderEntity, Long> {}""",
        encoding="utf-8",
    )
    (src_main / "entity/OrderEntity.java").write_text(
        """package com.example.demo.entity;
@Entity
@Table(name = "orders")
public class OrderEntity {}""",
        encoding="utf-8",
    )
    (tmp_path / "target/classes/Ignored.class").write_text("bin", encoding="utf-8")
    (tmp_path / ".git/HEAD").write_text("ref: refs/heads/main", encoding="utf-8")
    (tmp_path / "node_modules/pkg/index.js").write_text("x", encoding="utf-8")
    return tmp_path


def test_discover_and_profile_fixture_repo(tmp_path: Path) -> None:
    repo = _build_fixture_repo(tmp_path)
    files = discover_local_files(repo)

    paths = {f.relative_path for f in files}
    assert all(not p.startswith(("target/", ".git/", "node_modules/")) for p in paths)

    profile = RepoProfile(repo_root=repo, repo_name=repo.name, files=files)
    profile_repository(profile)

    assert profile.maven.java_version == "17"
    assert profile.maven.spring_boot_version == "spring-boot-starter-parent:3.3.4"
    assert len(profile.endpoints) == 1
    assert profile.endpoints[0].http_method == "GET"
    assert profile.endpoints[0].path == "/orders"
    assert profile.endpoints[0].handler_method == "listOrders"

    edge_pairs = {(e.source_layer, e.target_layer, e.target_type) for e in profile.call_edges}
    assert (FileLayer.CONTROLLER, FileLayer.SERVICE, "OrderService") in edge_pairs
    assert (FileLayer.SERVICE, FileLayer.REPOSITORY, "OrderRepository") in edge_pairs

    assert len(profile.entities) == 1
    assert profile.entities[0].name == "OrderEntity"
    assert profile.entities[0].table_name == "orders"
