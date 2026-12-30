from __future__ import annotations

import re
from collections import defaultdict, deque
from dataclasses import dataclass, field
from typing import Any

from backend.loader import RepoFile


@dataclass
class ComponentSummary:
    name: str
    kind: str
    summary: str
    files: list[str] = field(default_factory=list)


@dataclass
class EntrypointInfo:
    file: str
    line: int
    kind: str
    symbol: str
    label: str


@dataclass
class FlowEdge:
    source: str
    target: str
    kind: str = "imports"
    detail: str = ""


@dataclass
class TechUsage:
    name: str
    category: str
    status: str  # "used" | "not-used"
    locations: list[dict[str, Any]] = field(default_factory=list)


@dataclass
class RepoIndex:
    repo: str
    source: str
    files: list[RepoFile] = field(default_factory=list)
    components: list[ComponentSummary] = field(default_factory=list)
    files_by_path: dict[str, RepoFile] = field(default_factory=dict)
    entrypoints: list[EntrypointInfo] = field(default_factory=list)
    file_edges: list[FlowEdge] = field(default_factory=list)
    component_edges: list[FlowEdge] = field(default_factory=list)
    tech_radar: list[TechUsage] = field(default_factory=list)
    execution_flow: list[str] = field(default_factory=list)
    stack: str = "generic"


PY_IMPORT_RE = re.compile(r"^\s*(?:from\s+([A-Za-z0-9_.]+)\s+import|import\s+([A-Za-z0-9_.]+))", re.MULTILINE)
JAVA_IMPORT_RE = re.compile(r"^\s*import\s+(?:static\s+)?([A-Za-z0-9_.]+);", re.MULTILINE)
JAVA_FIELD_RE = re.compile(r"\b(?:private|protected|public)?\s*(?:final\s+)?([A-Z][A-Za-z0-9_]*)\s+[a-z_][A-Za-z0-9_]*\s*[;=,)]")
JAVA_CLASS_RE = re.compile(r"\b(?:public\s+)?(?:abstract\s+|final\s+)?(?:class|interface|record|enum)\s+([A-Za-z_][A-Za-z0-9_]*)")
JS_IMPORT_RE = re.compile(r"""(?:import\s+.*?from\s+|require\()\s*['"]([^'"]+)['"]""")
JS_FETCH_RE = re.compile(r"""fetch\(\s*['"](/api/[A-Za-z0-9_/-]+)['"]""")

TECH_PATTERNS: list[tuple[str, str, re.Pattern[str]]] = [
    ("LangGraph", "AI / Orchestration", re.compile(r"\b(langgraph|StateGraph)\b")),
    ("LangChain", "AI / Orchestration", re.compile(r"\b(langchain|langchain_core|langchain_google|ChatGoogleGenerativeAI|ChatBedrock)\b")),
    ("Google Gemini SDK", "LLM Client", re.compile(r"\b(google\.genai|from google import genai|GeminiClientFactory|generate_content)\b")),
    ("Amazon Bedrock", "LLM Client", re.compile(r"\b(bedrock-runtime|BedrockRuntime|ChatBedrock|AgentCore)\b")),
    ("OpenAI SDK", "LLM Client", re.compile(r"\b(from openai import|import openai|ChatOpenAI)\b")),
    ("MCP", "Agent Protocol", re.compile(r"\b(FastMCP|mcp\.server|Model Context Protocol)\b")),
    ("FastAPI", "Python Web", re.compile(r"\bFastAPI\s*\(|from fastapi import")),
    ("Pydantic", "Validation", re.compile(r"\bfrom pydantic import|\bBaseModel\b")),
    ("Pytest", "Testing", re.compile(r"\bimport pytest\b|\bdef test_")),
    ("Spring Boot", "Java / Spring", re.compile(r"@SpringBootApplication|spring-boot-starter")),
    ("Spring Web / REST", "Java / Spring", re.compile(r"@(RestController|Controller|GetMapping|PostMapping|PutMapping|DeleteMapping|RequestMapping)\b")),
    ("Spring Service", "Java / Spring", re.compile(r"@Service\b")),
    ("Spring Data JPA", "Java / Spring", re.compile(r"@(Repository|Entity|Table)\b|JpaRepository|CrudRepository")),
    ("Spring Security", "Java / Spring", re.compile(r"spring-boot-starter-security|SecurityFilterChain|@EnableWebSecurity")),
    ("Kafka", "Messaging", re.compile(r"@KafkaListener|KafkaTemplate|spring-kafka")),
    ("Drools", "Rules Engine", re.compile(r"KieSession|KieContainer|org\.drools")),
    ("JUnit / Mockito", "Testing", re.compile(r"org\.junit|@SpringBootTest|@WebMvcTest|Mockito")),
    ("React", "Frontend", re.compile(r"""from ['"]react['"]|createRoot\(""")),
    ("Mermaid.js", "Visualization", re.compile(r"mermaid\.initialize|mermaid\.render")),
]


def _detect_stack(files: list[RepoFile]) -> str:
    joined = " ".join(f.path.lower() for f in files)
    if any(f.path.endswith(".java") for f in files) or "pom.xml" in joined or "build.gradle" in joined:
        return "spring-boot"
    has_py = any(f.path.endswith(".py") for f in files)
    has_fe = any(f.path.endswith((".tsx", ".jsx", ".ts", ".vue")) for f in files) or "package.json" in joined
    if has_py:
        return "python-api"
    if has_fe:
        return "react-mfe"
    return "generic"


def _classify_file(path: str, content: str, stack: str) -> str:
    low = path.lower()
    if low.endswith(".java"):
        if "/test/" in low or low.endswith("test.java") or "@springboottest" in content.lower():
            return "tests"
        if "@springbootapplication" in content.lower() or "public static void main" in content:
            return "bootstrap-entry"
        if "@restcontroller" in content.lower() or "@controller" in content.lower() or "controller" in low:
            return "controllers"
        if "@service" in content.lower() or "service" in low:
            return "services"
        if "@repository" in content.lower() or "repository" in low or "dao" in low:
            return "repositories"
        if "@entity" in content.lower() or any(k in low for k in ("entity", "dto", "model", "domain", "record")):
            return "domain-dto"
        if "@configuration" in content.lower() or "config" in low or "security" in low:
            return "config"
        return "java-core"

    if low.endswith(".py"):
        if low.startswith("tests/") or "/tests/" in low or low.split("/")[-1].startswith("test_"):
            return "tests"
        if "fastapi(" in content.lower() or low.endswith(("app.py", "server.py", "routes.py")):
            return "api-server"
        if low.endswith(("cli.py", "__main__.py")) or 'if __name__ == "__main__"' in content:
            return "entrypoints-cli"
        if any(k in low for k in ("pipeline", "graph", "langgraph", "agent", "discover", "profile", "summarize", "render", "verify", "prompts")):
            return "pipeline-agents"
        if any(k in low for k in ("gemini", "llm", "bedrock", "openai", "config", "cache", "loader", "indexer", "digest", "models", "state")):
            return "core-llm-data"
        return "python-modules"

    if low.endswith((".html", ".css", ".js", ".jsx", ".ts", ".tsx", ".vue")):
        if "test" in low or "spec" in low:
            return "tests"
        if stack == "python-api" or low.startswith("frontend/"):
            return "frontend-ui"
        if any(k in low for k in ("page", "route", "view", "app.")):
            return "pages-routes"
        if any(k in low for k in ("store", "state", "context", "redux")):
            return "state-store"
        if any(k in low for k in ("api", "client", "service", "hook")):
            return "api-client"
        return "ui-components"

    if low.endswith(("pom.xml", "build.gradle", "build.gradle.kts", "pyproject.toml", "package.json", "dockerfile")):
        return "build-config"
    if low.endswith((".md", ".yml", ".yaml", ".properties", ".json", ".toml")):
        return "config-docs"
    return "other"


def _detect_entrypoints(files: list[RepoFile]) -> list[EntrypointInfo]:
    found: list[EntrypointInfo] = []
    seen: set[tuple[str, int]] = set()

    def add(file: str, line: int, kind: str, symbol: str, label: str) -> None:
        if (file, line) in seen:
            return
        seen.add((file, line))
        found.append(EntrypointInfo(file=file, line=line, kind=kind, symbol=symbol, label=label))

    for f in files:
        low = f.path.lower()
        if "/test/" in low or low.startswith("tests/") or low.split("/")[-1].startswith("test_"):
            continue
        lines = f.content.splitlines()
        for idx, raw in enumerate(lines, start=1):
            line = raw.strip()
            if f.path.endswith(".java"):
                if "@SpringBootApplication" in line:
                    add(f.path, idx, "Spring Boot Main", "@SpringBootApplication", f"{f.path.split('/')[-1]} (Spring Boot Entry)")
                elif "public static void main(" in line:
                    add(f.path, idx, "Java Main", "main(String[] args)", f"{f.path.split('/')[-1]}:main()")
                elif re.search(r"@(Get|Post|Put|Delete|Patch)Mapping", line):
                    add(f.path, idx, "REST Endpoint", line[:60], f"{f.path.split('/')[-1]} {line[:40]}")
            elif f.path.endswith(".py"):
                if "FastAPI(" in line:
                    add(f.path, idx, "FastAPI App", line[:60], f"{f.path} (FastAPI Server)")
                elif re.match(r"@app\.(get|post|put|delete|patch)\(", line):
                    add(f.path, idx, "API Route", line[:60], f"{f.path.split('/')[-1]} {line[:40]}")
                elif "StateGraph(" in line:
                    add(f.path, idx, "LangGraph Pipeline", line[:60], f"{f.path.split('/')[-1]} (LangGraph StateGraph)")
                elif 'if __name__ == "__main__"' in line or "if __name__ == '__main__'" in line:
                    add(f.path, idx, "CLI Entrypoint", "__main__", f"{f.path} (CLI Main)")
                elif re.match(r"def\s+main\s*\(", line) and ("cli" in low or "main" in low):
                    add(f.path, idx, "CLI Entrypoint", "main()", f"{f.path}:main()")
            elif f.path.endswith((".js", ".jsx", ".ts", ".tsx")):
                if "createRoot(" in line or "ReactDOM.render" in line:
                    add(f.path, idx, "UI Entrypoint", "createRoot()", f"{f.path} (React Root)")
                elif f.path.endswith("app.js") and "generate(" in line and idx > len(lines) - 10:
                    add(f.path, idx, "UI Boot", line[:50], f"{f.path} (UI Init)")

    # Sort highest-priority entrypoints first
    priority = {
        "Spring Boot Main": 0,
        "Java Main": 1,
        "FastAPI App": 1,
        "CLI Entrypoint": 2,
        "LangGraph Pipeline": 3,
        "UI Entrypoint": 3,
        "UI Boot": 4,
        "REST Endpoint": 5,
        "API Route": 6,
    }
    found.sort(key=lambda e: (priority.get(e.kind, 9), e.file, e.line))
    return found[:16]


def _build_python_module_map(files: list[RepoFile]) -> dict[str, str]:
    mod_map: dict[str, str] = {}
    for f in files:
        if not f.path.endswith(".py"):
            continue
        p = f.path.replace("\\", "/")
        candidates = [p]
        if "/src/" in p:
            candidates.append(p.split("/src/", 1)[1])
        for cand in candidates:
            no_ext = cand[:-3]
            if no_ext.endswith("/__init__"):
                no_ext = no_ext[:-9]
            dotted = no_ext.replace("/", ".")
            if dotted:
                mod_map[dotted] = f.path
    return mod_map


def _build_java_class_map(files: list[RepoFile]) -> dict[str, str]:
    cls_map: dict[str, str] = {}
    for f in files:
        if not f.path.endswith(".java"):
            continue
        m = JAVA_CLASS_RE.search(f.content)
        cls_name = m.group(1) if m else f.path.split("/")[-1].removesuffix(".java")
        cls_map[cls_name] = f.path
    return cls_map


def _extract_file_edges(files: list[RepoFile]) -> list[FlowEdge]:
    py_mods = _build_python_module_map(files)
    java_classes = _build_java_class_map(files)
    api_server_files = [f.path for f in files if f.path.endswith(".py") and "FastAPI(" in f.content]
    edges: list[FlowEdge] = []
    seen: set[tuple[str, str]] = set()

    def add_edge(src: str, dst: str, kind: str, detail: str) -> None:
        if src == dst or (src, dst) in seen:
            return
        seen.add((src, dst))
        edges.append(FlowEdge(source=src, target=dst, kind=kind, detail=detail))

    for f in files:
        if f.path.endswith(".py"):
            for m in PY_IMPORT_RE.finditer(f.content):
                mod = (m.group(1) or m.group(2) or "").strip()
                if not mod:
                    continue
                target = py_mods.get(mod)
                if not target and "." in mod:
                    target = py_mods.get(mod.rsplit(".", 1)[0])
                if target:
                    add_edge(f.path, target, "imports", f"import {mod}")
        elif f.path.endswith(".java"):
            for m in JAVA_IMPORT_RE.finditer(f.content):
                cls = m.group(1).split(".")[-1]
                if cls in java_classes:
                    add_edge(f.path, java_classes[cls], "imports", f"import {cls}")
            for m in JAVA_FIELD_RE.finditer(f.content):
                cls = m.group(1)
                if cls in java_classes:
                    add_edge(f.path, java_classes[cls], "injects", f"uses {cls}")
        elif f.path.endswith((".js", ".jsx", ".ts", ".tsx")):
            for m in JS_FETCH_RE.finditer(f.content):
                endpoint = m.group(1)
                for srv in api_server_files[:1]:
                    add_edge(f.path, srv, "http_call", f"fetch({endpoint})")

    return edges[:160]


def _detect_tech_radar(files: list[RepoFile], stack: str) -> list[TechUsage]:
    radar: list[TechUsage] = []
    for name, category, pattern in TECH_PATTERNS:
        locations: list[dict[str, Any]] = []
        for f in files:
            if f.path.endswith(".md"):
                continue
            for idx, line in enumerate(f.content.splitlines(), start=1):
                if pattern.search(line):
                    locations.append({
                        "file": f.path,
                        "line": idx,
                        "evidence": line.strip()[:90],
                    })
                    if len(locations) >= 6:
                        break
            if len(locations) >= 6:
                break

        if locations:
            radar.append(TechUsage(name=name, category=category, status="used", locations=locations))
        elif name in {"LangGraph", "LangChain"} and stack == "python-api":
            radar.append(TechUsage(name=name, category=category, status="not-used", locations=[]))

    return radar


def _compute_execution_flow(
    entrypoints: list[EntrypointInfo],
    file_edges: list[FlowEdge],
) -> list[str]:
    adj: dict[str, list[str]] = defaultdict(list)
    for e in file_edges:
        adj[e.source].append(e.target)

    seeds = list(dict.fromkeys(ep.file for ep in entrypoints))
    visited: list[str] = []
    seen: set[str] = set()
    q: deque[str] = deque(seeds)

    while q and len(visited) < 20:
        cur = q.popleft()
        if cur in seen:
            continue
        seen.add(cur)
        visited.append(cur)
        for nxt in adj.get(cur, []):
            if nxt not in seen:
                q.append(nxt)
    return visited


def build_repo_index(
    repo: str,
    files: list[RepoFile],
    source: str = "github",
) -> RepoIndex:
    stack = _detect_stack(files)
    grouped: dict[str, list[str]] = defaultdict(list)
    files_by_path: dict[str, RepoFile] = {}
    file_to_comp: dict[str, str] = {}

    for f in files:
        files_by_path[f.path] = f
        kind = _classify_file(f.path, f.content, stack)
        grouped[kind].append(f.path)
        file_to_comp[f.path] = kind

    comp_order = {
        "bootstrap-entry": 0,
        "entrypoints-cli": 0,
        "frontend-ui": 1,
        "pages-routes": 1,
        "api-server": 2,
        "controllers": 2,
        "pipeline-agents": 3,
        "services": 3,
        "ui-components": 3,
        "core-llm-data": 4,
        "domain-dto": 4,
        "state-store": 4,
        "repositories": 5,
        "api-client": 5,
        "java-core": 5,
        "python-modules": 5,
        "config": 6,
        "build-config": 7,
        "tests": 8,
        "config-docs": 9,
        "other": 10,
    }

    components: list[ComponentSummary] = []
    for kind, paths in sorted(grouped.items(), key=lambda kv: (comp_order.get(kv[0], 99), kv[0])):
        sorted_paths = sorted(paths)
        sample = ", ".join(p.split("/")[-1] for p in sorted_paths[:3])
        components.append(
            ComponentSummary(
                name=kind,
                kind=kind,
                summary=f"{len(sorted_paths)} file(s): {sample}",
                files=sorted_paths,
            )
        )

    entrypoints = _detect_entrypoints(files)
    file_edges = _extract_file_edges(files)
    tech_radar = _detect_tech_radar(files, stack)
    execution_flow = _compute_execution_flow(entrypoints, file_edges)

    comp_edge_map: dict[tuple[str, str], list[str]] = defaultdict(list)
    for edge in file_edges:
        src_c = file_to_comp.get(edge.source)
        dst_c = file_to_comp.get(edge.target)
        if src_c and dst_c and src_c != dst_c:
            label = edge.kind if edge.kind != "imports" else "calls/imports"
            comp_edge_map[(src_c, dst_c)].append(f"{edge.source.split('/')[-1]} -> {edge.target.split('/')[-1]} ({label})")

    component_edges = [
        FlowEdge(
            source=src_c,
            target=dst_c,
            kind="flows_to",
            detail=details[0],
        )
        for (src_c, dst_c), details in sorted(comp_edge_map.items())
    ]

    return RepoIndex(
        repo=repo,
        source=source,
        files=list(files),
        components=components,
        files_by_path=files_by_path,
        entrypoints=entrypoints,
        file_edges=file_edges,
        component_edges=component_edges,
        tech_radar=tech_radar,
        execution_flow=execution_flow,
        stack=stack,
    )


def index_repository(repo: str, files: list[RepoFile]) -> dict[str, Any]:
    repo_index = build_repo_index(repo, files)
    return {
        "repo": repo_index.repo,
        "stack": repo_index.stack,
        "file_count": len(repo_index.files),
        "components": [
            {
                "name": c.name,
                "kind": c.kind,
                "summary": c.summary,
                "files": c.files,
            }
            for c in repo_index.components
        ],
        "entrypoints": [ep.__dict__ for ep in repo_index.entrypoints],
        "file_edges": [e.__dict__ for e in repo_index.file_edges],
        "component_edges": [e.__dict__ for e in repo_index.component_edges],
        "tech_radar": [t.__dict__ for t in repo_index.tech_radar],
        "execution_flow": repo_index.execution_flow,
    }
