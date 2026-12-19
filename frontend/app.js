const state = {
  data: null,
  stages: [],
  activeNodeId: null,
  mermaidCode: "",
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

function githubUrl(repoSpec, filePath, ref) {
  const cleaned = String(repoSpec || "").trim().replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "");
  if (!cleaned.includes("/")) return null;
  const branch = (ref || "main").trim();
  return `https://github.com/${cleaned}/blob/${encodeURIComponent(branch)}/${filePath}`;
}

function syncNav() {
  const drilled = state.activeNodeId !== null;
  el("backBtn").style.display = drilled ? "inline-block" : "none";
  el("homeBtn").style.display = drilled ? "inline-block" : "none";
  el("backBtn").disabled = state.historyIndex <= 0;
}

function setZoom(val) {
  state.zoom = Math.min(1.8, Math.max(0.6, Number(val.toFixed(2))));
  el("zoomBox").style.transform = `scale(${state.zoom})`;
  el("zoomLabel").textContent = `${Math.round(state.zoom * 100)}%`;
}

function buildStages(data) {
  const comps = data?.components || [];
  const repo = data?.repo || "repository";
  const buckets = [
    { id: "n0", name: "Entrypoint", files: [] },
    { id: "n1", name: "Routing / API", files: [] },
    { id: "n2", name: "Core Logic", files: [] },
    { id: "n3", name: "Data / Storage", files: [] },
    { id: "n4", name: "Tests / Config", files: [] },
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
    lines.push(
      prev
        ? `  UP["${sanitize(prev.name)}"] --> CUR["${sanitize(b.name)}"]`
        : `  REPO["${sanitize(repo)}"] --> CUR["${sanitize(b.name)}"]`
    );
    b.files.slice(0, 5).forEach((fp, j) => {
      lines.push(`  CUR --> F${j}["${sanitize(fp.split("/").slice(-2).join("/"))}"]`);
    });
    if (next) lines.push(`  CUR --> DN["${sanitize(next.name)}"]`);
    return {
      ...b,
      index: i,
      prevId: prev?.id || null,
      nextId: next?.id || null,
      mermaid: lines.join("\n"),
      clickMap: {
        ...(prev ? { UP: prev.id } : {}),
        ...(next ? { DN: next.id } : {}),
      },
    };
  });
}

function resolveStageFromSvgNode(nodeEl, clickMap = {}) {
  const rawId = nodeEl?.id || "";
  const match = rawId.match(/flowchart-(?:[A-Za-z0-9_]+-)?([A-Za-z0-9_]+)-\d+/);
  const token = match ? match[1] : rawId;

  if (token === "REPO") return null;
  if (/^N(\d+)$/.test(token)) {
    const stage = state.stages[Number(RegExp.$1)];
    return stage ? stage.id : undefined;
  }
  if (Object.prototype.hasOwnProperty.call(clickMap, token)) {
    return clickMap[token];
  }
  return undefined;
}

function bindSvgNodeClicks(containerId, clickMap = {}) {
  const svg = el(containerId)?.querySelector("svg");
  if (!svg) return;

  svg.querySelectorAll("g.node, .node").forEach((nodeEl) => {
    const targetId = resolveStageFromSvgNode(nodeEl, clickMap);
    if (targetId === undefined) return;
    nodeEl.style.cursor = "pointer";
    nodeEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (targetId === null) goFullDiagram(true);
      else openNode(targetId, true);
    });
  });
}

async function renderMermaid(id, def, clickMap = {}) {
  const box = el(id);
  if (!box) return;
  box.removeAttribute("data-processed");
  box.textContent = def;
  if (window.__mermaid) {
    try {
      const { svg } = await window.__mermaid.render(`${id}-${Date.now()}`, def);
      box.innerHTML = svg;
      bindSvgNodeClicks(id, clickMap);
    } catch {
      box.textContent = def;
    }
  }
}

async function renderDrill() {
  const panel = el("drillPanel");
  const st = state.stages.find((s) => s.id === state.activeNodeId);
  if (!st) {
    panel.classList.remove("open");
    return;
  }
  panel.classList.add("open");
  el("drillTitle").textContent = `${st.name} — ${st.files.length} file(s)`;
  el("prevNodeBtn").disabled = !st.prevId;
  el("nextNodeBtn").disabled = !st.nextId;

  const repo = el("repoInput").value.trim();
  const ref = el("refInput").value.trim();
  el("drillFiles").innerHTML = st.files.length
    ? st.files.slice(0, 25).map((f) => {
        const href = githubUrl(repo, f, ref);
        return href ? `<li><a href="${href}" target="_blank" rel="noreferrer">${f}</a></li>` : `<li>${f}</li>`;
      }).join("")
    : "<li>No files in this group.</li>";
  await renderMermaid("drillMermaid", st.mermaid, st.clickMap);
}

async function openNode(nodeId, push = true) {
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
  await renderDrill();
}

async function goFullDiagram(push = true) {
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
  await renderDrill();
}

async function generate(dryRun = false) {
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
    state.mermaidCode = lines.join("\n");
    await renderMermaid("mainMermaid", state.mermaidCode);
    await renderDrill();
    el("statusText").textContent = `${data.source || "ok"} · verify=${data.verification_status || "passed"}`;
    el("metaText").textContent = `tokens=${data.estimated_tokens ?? "logged"}`;
  } catch (err) {
    el("statusText").textContent = `error: ${err.message}`;
  }
}

async function showOverview() {
  const repo = el("repoInput").value.trim();
  el("drawer").classList.add("open");
  el("drawerTitle").textContent = `Overview — ${repo}`;
  el("drawerOut").textContent = state.data?.overview || "Generating...";
  try {
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo, question: `Give a concise one-paragraph architecture overview of ${repo}.` }),
    });
    const data = await res.json();
    if (data.answer) el("drawerOut").textContent = data.answer;
  } catch {}
}

async function explainNode() {
  const repo = el("repoInput").value.trim();
  const st = state.stages.find((s) => s.id === state.activeNodeId);
  if (!st) return;
  el("drawer").classList.add("open");
  el("drawerTitle").textContent = `${st.name} — ${repo}`;
  el("drawerOut").textContent = "loading...";
  try {
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo, component: st.name, question: `Explain ${st.name} in ${repo} concisely.` }),
    });
    const data = await res.json();
    el("drawerOut").textContent = data.answer || JSON.stringify(data, null, 2);
  } catch (err) {
    el("drawerOut").textContent = `Error: ${err.message}`;
  }
}

async function ask() {
  const q = el("questionInput").value.trim();
  if (!q) return;
  const repo = el("repoInput").value.trim();
  const st = state.stages.find((s) => s.id === state.activeNodeId);
  el("drawer").classList.add("open");
  el("drawerTitle").textContent = `Ask — ${repo}`;
  el("drawerOut").textContent = "asking...";
  try {
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo, component: st?.name || null, question: q }),
    });
    const data = await res.json();
    el("drawerOut").textContent = data.answer || JSON.stringify(data, null, 2);
  } catch (err) {
    el("drawerOut").textContent = `Error: ${err.message}`;
  }
}

el("repoForm").addEventListener("submit", (e) => { e.preventDefault(); generate(false); });
el("dryRunBtn").addEventListener("click", () => generate(true));

el("zoomInBtn").addEventListener("click", () => setZoom(state.zoom + 0.15));
el("zoomOutBtn").addEventListener("click", () => setZoom(state.zoom - 0.15));
el("zoomResetBtn").addEventListener("click", () => setZoom(1));

el("copyCodeBtn").addEventListener("click", async () => {
  if (!state.mermaidCode) return;
  await navigator.clipboard?.writeText(state.mermaidCode);
  el("statusText").textContent = "mermaid copied";
});
el("downloadSvgBtn").addEventListener("click", () => {
  const svg = el("mainMermaid")?.querySelector("svg");
  if (!svg) return;
  const blob = new Blob([svg.outerHTML], { type: "image/svg+xml" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "diagram.svg";
  a.click();
  URL.revokeObjectURL(url);
});

el("summaryBtn").addEventListener("click", showOverview);
el("mermaidBtn").addEventListener("click", () => {
  el("drawer").classList.add("open");
  el("drawerTitle").textContent = "Mermaid Source";
  el("drawerOut").textContent = state.mermaidCode || "";
});
el("askToggleBtn").addEventListener("click", () => el("drawer").classList.toggle("open"));
el("closeDrawerBtn").addEventListener("click", () => el("drawer").classList.remove("open"));
el("explainNodeBtn").addEventListener("click", explainNode);
el("askBtn").addEventListener("click", ask);

el("homeBtn").addEventListener("click", () => goFullDiagram(true));
el("closeDrillBtn").addEventListener("click", () => goFullDiagram(true));
el("backBtn").addEventListener("click", async () => {
  if (state.historyIndex <= 0) return;
  state.historyIndex -= 1;
  const prev = state.history[state.historyIndex];
  if (prev.nodeId) await openNode(prev.nodeId, false);
  else await goFullDiagram(false);
});
el("prevNodeBtn").addEventListener("click", () => {
  const st = state.stages.find((s) => s.id === state.activeNodeId);
  if (st?.prevId) openNode(st.prevId, true);
});
el("nextNodeBtn").addEventListener("click", () => {
  const st = state.stages.find((s) => s.id === state.activeNodeId);
  if (st?.nextId) openNode(st.nextId, true);
});

syncNav();
generate(false);
