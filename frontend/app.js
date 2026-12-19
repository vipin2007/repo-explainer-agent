const state = {
  data: null,
  stages: [],
  activeNodeId: null, // null = full repo diagram; stage id = dug-down flow
  mermaidSource: "",
  zoom: 1,
  history: [{ nodeId: null }],
  historyIndex: 0,
};

const el = (id) => document.getElementById(id);

function sanitize(text, max = 28) {
  return String(text || "")
    .replace(/["\[\]()]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function syncNav() {
  const drilled = state.activeNodeId !== null;
  el("backBtn").style.display = drilled ? "inline-block" : "none";
  el("homeBtn").style.display = drilled ? "inline-block" : "none";
  el("backBtn").disabled = state.historyIndex <= 0;
}

function setZoom(val) {
  state.zoom = Math.min(1.8, Math.max(0.6, Number(val.toFixed(2))));
  el("zoomWrap").style.transform = `scale(${state.zoom})`;
  el("zoomLabel").textContent = `${Math.round(state.zoom * 100)}%`;
}

function buildStages(data) {
  const comps = data?.components || [];
  const repo = data?.repo || "repository";
  const buckets = [
    { id: "n0", name: "Entrypoint", files: [], roles: [] },
    { id: "n1", name: "Routing / API", files: [], roles: [] },
    { id: "n2", name: "Core Logic", files: [], roles: [] },
    { id: "n3", name: "Data / Storage", files: [], roles: [] },
    { id: "n4", name: "Tests / Config", files: [], roles: [] },
  ];

  for (const c of comps) {
    const k = `${c.name} ${c.kind || ""}`.toLowerCase();
    let idx = 2;
    if (/(api|route|ui|web|cli|app|entry)/.test(k)) idx = 0;
    else if (/(controller|handler|graph|agent|middleware)/.test(k)) idx = 1;
    else if (/(service|domain|core|engine|logic)/.test(k)) idx = 2;
    else if (/(repo|repository|db|store|loader|client|sql|entity|dto)/.test(k)) idx = 3;
    else if (/(test|spec|build|config|yml|yaml)/.test(k)) idx = 4;
    buckets[idx].files.push(...(c.files || []));
    buckets[idx].roles.push(c.name);
  }

  const allFiles = comps.flatMap((c) => c.files || []);
  if (allFiles.length && buckets.every((b) => b.files.length === 0)) {
    const step = Math.max(1, Math.ceil(allFiles.length / 5));
    buckets.forEach((b, i) => { b.files = allFiles.slice(i * step, (i + 1) * step); });
  }

  return buckets.map((b, i) => {
    const prev = i > 0 ? buckets[i - 1] : null;
    const next = i < buckets.length - 1 ? buckets[i + 1] : null;
    const lines = ["flowchart LR"];
    if (prev) lines.push(`  UP["${sanitize(prev.name)}"] --> CUR["${sanitize(b.name)}"]`);
    else lines.push(`  REPO["${sanitize(repo)}"] --> CUR["${sanitize(b.name)}"]`);
    b.files.slice(0, 5).forEach((fp, j) => {
      lines.push(`  CUR --> F${j}["${sanitize(fp.split("/").slice(-2).join("/"))}"]`);
    });
    if (next) lines.push(`  CUR --> DN["${sanitize(next.name)}"]`);
    return {
      ...b,
      index: i,
      prevId: prev ? prev.id : null,
      nextId: next ? next.id : null,
      mermaid: lines.join("\n"),
    };
  });
}

async function renderMermaid(targetId, definition) {
  const box = el(targetId);
  if (!box) return;
  box.removeAttribute("data-processed");
  box.textContent = definition;
  if (window.__mermaid) {
    try {
      const { svg } = await window.__mermaid.render(`${targetId}-${Date.now()}`, definition);
      box.innerHTML = svg;
    } catch {
      box.textContent = definition;
    }
  }
}

function renderStageStrip() {
  const strip = el("stageStrip");
  strip.innerHTML = "";
  state.stages.forEach((st) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "stage-chip" + (state.activeNodeId === st.id ? " active" : "");
    btn.textContent = `${st.name} (${st.files.length})`;
    btn.addEventListener("click", () => digIntoNode(st.id, true));
    strip.appendChild(btn);
  });
}

async function renderDrill() {
  const drawer = el("drillDrawer");
  const st = state.stages.find((s) => s.id === state.activeNodeId);
  if (!st) {
    drawer.classList.remove("open");
    return;
  }
  drawer.classList.add("open");
  el("drillTitle").textContent = `${st.name} — ${st.files.length} file(s)`;
  el("prevNodeBtn").disabled = !st.prevId;
  el("nextNodeBtn").disabled = !st.nextId;
  el("drillFiles").innerHTML = st.files.length
    ? st.files.slice(0, 25).map((f) => `<li>${f}</li>`).join("")
    : "<li>No files in this node.</li>";
  await renderMermaid("drillMermaid", st.mermaid);
}

async function digIntoNode(nodeId, push = true) {
  state.activeNodeId = nodeId;
  if (push) {
    const prev = state.history[state.historyIndex];
    if (!prev || prev.nodeId !== nodeId) {
      state.history = state.history.slice(0, state.historyIndex + 1);
      state.history.push({ nodeId });
      state.historyIndex = state.history.length - 1;
    }
  }
  syncNav();
  renderStageStrip();
  await renderDrill();
}

async function goMain(push = true) {
  state.activeNodeId = null;
  if (push) {
    const prev = state.history[state.historyIndex];
    if (!prev || prev.nodeId !== null) {
      state.history = state.history.slice(0, state.historyIndex + 1);
      state.history.push({ nodeId: null });
      state.historyIndex = state.history.length - 1;
    }
  }
  syncNav();
  renderStageStrip();
  await renderDrill();
}

async function generateDiagram(dryRun = false) {
  const repo = el("repoInput").value.trim();
  const ref = el("refInput").value.trim();
  const layer = el("layerSelect").value || undefined;
  if (!repo) return;

  el("diagramTitle").textContent = repo;
  el("statusText").textContent = dryRun ? "dry-running..." : "generating...";
  try {
    const res = await fetch("/api/explain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo, ref: ref || undefined, layer, dry_run: dryRun }),
    });
    const data = await res.json();
    state.data = data;
    state.stages = buildStages(data);

    const lines = [
      "flowchart TD",
      `  REPO["${sanitize(repo, 36)}"]`,
      ...state.stages.map((s, i) => `  N${i}["${sanitize(s.name)} (${s.files.length})"]`),
      `  REPO --> N0`,
      ...state.stages.slice(0, -1).map((_, i) => `  N${i} --> N${i + 1}`),
    ];
    state.mermaidSource = lines.join("\n");
    await renderMermaid("mermaidDiagram", state.mermaidSource);
    renderStageStrip();
    await renderDrill();

    el("statusText").textContent = `${data.source || "ok"} · verify=${data.verification_status || "passed"}`;
    el("metaText").textContent = `tokens=${data.estimated_tokens ?? "logged"} · modules=${(data.components || []).length}`;
  } catch (err) {
    el("statusText").textContent = `error: ${err.message}`;
  }
}

async function runAi(mode) {
  const repo = el("repoInput").value.trim();
  const st = state.stages.find((s) => s.id === state.activeNodeId);
  el("aiPanel").classList.add("open");
  el("aiPanelTitle").textContent = mode === "summary" ? `Summary — ${repo}` : `Explain AI — ${st ? st.name : repo}`;
  el("aiOutput").textContent = "loading...";
  try {
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repo,
        component: mode === "summary" ? null : st?.name || null,
        question: mode === "summary"
          ? `Summarize ${repo} concisely.`
          : `Explain ${st ? st.name + " in " : ""}${repo} and its connected flows.`,
      }),
    });
    const data = await res.json();
    el("aiOutput").textContent = data.answer || JSON.stringify(data, null, 2);
  } catch (err) {
    el("aiOutput").textContent = `Error: ${err.message}`;
  }
}

async function askQuestion() {
  const q = el("questionInput").value.trim();
  if (!q) return;
  const repo = el("repoInput").value.trim();
  const st = state.stages.find((s) => s.id === state.activeNodeId);
  el("aiPanel").classList.add("open");
  el("aiOutput").textContent = "asking...";
  try {
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo, component: st?.name || null, question: q }),
    });
    const data = await res.json();
    el("aiOutput").textContent = data.answer || JSON.stringify(data, null, 2);
  } catch (err) {
    el("aiOutput").textContent = `Error: ${err.message}`;
  }
}

el("repoForm").addEventListener("submit", (e) => { e.preventDefault(); generateDiagram(false); });
el("dryRunBtn").addEventListener("click", () => generateDiagram(true));

el("zoomInBtn").addEventListener("click", () => setZoom(state.zoom + 0.15));
el("zoomOutBtn").addEventListener("click", () => setZoom(state.zoom - 0.15));
el("zoomResetBtn").addEventListener("click", () => setZoom(1));

el("copyCodeBtn").addEventListener("click", async () => {
  if (!state.mermaidSource) return;
  await navigator.clipboard?.writeText(state.mermaidSource);
  el("statusText").textContent = "mermaid copied";
});

el("downloadSvgBtn").addEventListener("click", () => {
  const svg = el("mermaidDiagram")?.querySelector("svg");
  if (!svg) return;
  const blob = new Blob([svg.outerHTML], { type: "image/svg+xml" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "diagram.svg";
  a.click();
  URL.revokeObjectURL(url);
});

el("homeBtn").addEventListener("click", () => goMain(true));
el("closeDrillBtn").addEventListener("click", () => goMain(true));
el("backBtn").addEventListener("click", async () => {
  if (state.historyIndex <= 0) return;
  state.historyIndex -= 1;
  const prev = state.history[state.historyIndex];
  if (prev.nodeId) await digIntoNode(prev.nodeId, false);
  else await goMain(false);
});
el("prevNodeBtn").addEventListener("click", () => {
  const st = state.stages.find((s) => s.id === state.activeNodeId);
  if (st?.prevId) digIntoNode(st.prevId, true);
});
el("nextNodeBtn").addEventListener("click", () => {
  const st = state.stages.find((s) => s.id === state.activeNodeId);
  if (st?.nextId) digIntoNode(st.nextId, true);
});

el("summaryBtn").addEventListener("click", () => runAi("summary"));
el("explainAiBtn").addEventListener("click", () => runAi("explain"));
el("drillAiBtn").addEventListener("click", () => runAi("explain"));
el("qaToggleBtn").addEventListener("click", () => el("aiPanel").classList.toggle("open"));
el("closeAiPanelBtn").addEventListener("click", () => el("aiPanel").classList.remove("open"));
el("askBtn").addEventListener("click", askQuestion);

syncNav();
generateDiagram(false);
