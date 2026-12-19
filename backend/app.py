from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from backend.agent import RepoExplainerAgent
from backend.loader import prepare_repo

app = FastAPI(title="Repo Explainer Agent", version="0.1.0")

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"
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
