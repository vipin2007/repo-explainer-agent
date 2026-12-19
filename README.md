# Repo Explainer Agent

Hierarchical codebase explainer that loads **local folders** or **GitHub repositories**, generates a general Mermaid flowchart + step-by-step walkthrough using Gemini (`gemini-3.5-flash-lite`), and supports **recursive click-to-drill-down** and scoped Q&A per component.

## Setup (PowerShell)

```powershell
git clone https://github.com/vipin2007/repo-explainer-agent.git
cd repo-explainer-agent
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e .

$env:GEMINI_API_KEY = "YOUR_AI_STUDIO_API_KEY"
$env:GEMINI_MODEL = "gemini-3.5-flash-lite"
```

## Run Interactive Web UI (Clickable Flowchart + Breadcrumbs)

```powershell
uvicorn backend.app:app --reload --port 8080
```

Open `http://127.0.0.1:8080`, enter a local folder path or `owner/repo` (for example `vipin2007/springboot-demo-mcp`), and click any component to drill deeper.

## Run CLI Walkthrough

```powershell
python .\cli.py vipin2007/springboot-demo-mcp
python .\cli.py C:\Users\Vipin\springboot-demo-api --depth 1
```
