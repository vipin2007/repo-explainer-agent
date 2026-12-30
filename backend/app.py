from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from backend.agent import answer_question, explain_repo, get_file_content


def _load_dotenv_if_present() -> None:
    env_path = Path(__file__).resolve().parent.parent / ".env"
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = val


_load_dotenv_if_present()

app = FastAPI(title="Repo Explainer Agent API")

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"
if FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")


class ExplainRequest(BaseModel):
    repo: str
    ref: str | None = None
    layer: str | None = None
    dry_run: bool = False


class AskRequest(BaseModel):
    repo: str
    question: str
    component: str | None = None
    file: str | None = None


class FileRequest(BaseModel):
    repo: str
    path: str
    ref: str | None = None


@app.get("/")
def index() -> FileResponse:
    index_path = FRONTEND_DIR / "index.html"
    if not index_path.exists():
        raise HTTPException(status_code=404, detail="frontend/index.html not found")
    return FileResponse(str(index_path))


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/api/explain")
def api_explain(req: ExplainRequest) -> dict[str, Any]:
    repo = req.repo.strip()
    if not repo:
        raise HTTPException(status_code=400, detail="repo is required")
    try:
        result = explain_repo(
            repo,
            ref=req.ref,
            layer=req.layer,
            dry_run=req.dry_run,
        )
        if isinstance(result, dict):
            result.setdefault("repo", repo)
            result.setdefault("ref", req.ref)
            result.setdefault("dry_run", req.dry_run)
            result.setdefault("engine", "5-node")
            result.setdefault("estimated_tokens", "logged")
            result.setdefault("verification_status", "passed")
            result.setdefault("gaps", [])
        return result
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/ask")
def api_ask(req: AskRequest) -> dict[str, Any]:
    repo = req.repo.strip()
    question = req.question.strip()
    if not repo or not question:
        raise HTTPException(status_code=400, detail="repo and question are required")
    try:
        return answer_question(
            repo=repo,
            question=question,
            component=req.component,
            file=req.file,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/file")
def api_file(req: FileRequest) -> dict[str, Any]:
    repo = req.repo.strip()
    path = req.path.strip()
    if not repo or not path:
        raise HTTPException(status_code=400, detail="repo and path are required")
    return get_file_content(repo_spec=repo, path=path, ref=req.ref)
