from __future__ import annotations

import os
import sys
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

ROOT_DIR = Path(__file__).resolve().parent.parent
for pkg_src in (ROOT_DIR / "packages" / "core" / "src", ROOT_DIR / "packages" / "explainer" / "src"):
    if pkg_src.exists() and str(pkg_src) not in sys.path:
        sys.path.insert(0, str(pkg_src))


def _load_dotenv_if_present() -> None:
    env_file = ROOT_DIR / ".env"
    if not env_file.exists():
        return
    for line in env_file.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, value = stripped.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_dotenv_if_present()

from backend.agent import RepoExplainerAgent  # noqa: E402
from backend.loader import prepare_repo  # noqa: E402
from explainer.graph import run_pipeline  # noqa: E402

app = FastAPI(title="Repo Explainer Agent", version="0.2.0")

FRONTEND_DIR = ROOT_DIR / "frontend"
if FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")

_snapshots: dict[str, object] = {}


class ExplainRequest(BaseModel):
    source: str
    ref: str | None = None
    node_id: str = "repo:root"
    scope_path: str = ""
    depth: int = 0
    force_refresh: bool = False


class AskRequest(BaseModel):
    repo_id: str
    node_label: str
    files: list[str] = []
    question: str


class GenerateDocsRequest(BaseModel):
    source: str
    ref: str | None = None
    out_dir: str = "docs"
    skip_llm: bool = False


@app.get("/")
def index_page():
    return FileResponse(FRONTEND_DIR / "index.html")


@app.post("/api/explain")
def explain_repo(req: ExplainRequest):
    try:
        snap = prepare_repo(req.source, ref=req.ref)
        _snapshots[snap.repo_id] = snap
        agent = RepoExplainerAgent()
        payload = agent.explain(
            repo_id=snap.repo_id,
            commit_sha=snap.commit_sha,
            root=snap.root,
            node_id=req.node_id,
            scope_path=req.scope_path,
            depth=req.depth,
            force_refresh=req.force_refresh,
        )
        return payload.model_dump()
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/ask")
def ask_component(req: AskRequest):
    snap = _snapshots.get(req.repo_id)
    if not snap:
        raise HTTPException(status_code=404, detail="Repository snapshot not found; explain it first.")
    try:
        agent = RepoExplainerAgent()
        return agent.ask_component(
            root=snap.root,
            node_label=req.node_label,
            files=req.files,
            question=req.question,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/generate-docs")
def generate_docs(req: GenerateDocsRequest):
    try:
        state = run_pipeline(req.source, ref=req.ref, out_dir=req.out_dir, skip_llm=req.skip_llm)
        return {
            "repo_name": state.repo_name,
            "commit_sha": state.commit_sha,
            "rendered_files": state.rendered_files,
            "verification": state.verification.model_dump(),
        }
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
